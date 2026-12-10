import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import readline from "node:readline";
import type { EffortLevel, JobActivity, RateLimitsPayload, SandboxMode, TokenUsage } from "./types.js";

interface JsonRpcResponse {
  id?: number;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
  method?: string;
  params?: Record<string, unknown>;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export interface TurnExecutionResult {
  threadId: string;
  turnId: string;
  status: "completed" | "interrupted" | "failed";
  assistantText: string;
  commandOutputs: string[];
  errorMessage?: string;
  rawLog: string;
  tokenUsage?: TokenUsage;
}

export interface CodexModel {
  id: string;
  displayName: string;
  isDefault: boolean;
  supportedEfforts: string[];
}

/**
 * Persistent JSON-RPC 2.0 client over `codex app-server --stdio`.
 */
export class CodexRpcClient {
  private readonly binaryPath: string;
  private proc: ChildProcessWithoutNullStreams | null = null;
  private nextId = 1;
  private initialized = false;
  private initialization: Promise<void> | null = null;
  private pending = new Map<number, PendingRequest>();
  private notificationListeners = new Set<(method: string, params: Record<string, unknown>) => void>();

  constructor(binaryPath: string) {
    this.binaryPath = binaryPath;
  }

  /** Spawns `codex app-server --stdio` and completes the initialize handshake. */
  async ensureInitialized(): Promise<void> {
    if (this.initialized && this.proc && !this.proc.killed) {
      return;
    }

    this.initialization ??= this.initialize().finally(() => {
      this.initialization = null;
    });
    await this.initialization;
  }

  private async initialize(): Promise<void> {
    const proc = spawn(this.binaryPath, ["app-server", "--stdio"], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.proc = proc;

    const rl = readline.createInterface({ input: proc.stdout });
    rl.on("line", (line) => this.handleLine(line));

    const fail = (error: Error) => {
      if (this.proc !== proc) return;
      for (const [id, req] of this.pending.entries()) {
        clearTimeout(req.timer);
        req.reject(error);
        this.pending.delete(id);
      }
      this.close();
    };
    proc.on("error", fail);
    proc.stdin.on("error", fail);
    proc.on("exit", (code) => fail(new Error(`Codex app-server exited unexpectedly (code=${code ?? "null"})`)));

    try {
      await this.request("initialize", {
        clientInfo: { name: "agy-codex-bridge", version: "0.1.0" },
      });
      this.notify("initialized", {});
      this.initialized = true;
    } catch (error) {
      if (this.proc === proc) this.close();
      throw error;
    }
  }

  /** Reads account rate limits directly via official RPC (zero model tokens). */
  async readRateLimits(): Promise<RateLimitsPayload> {
    await this.ensureInitialized();
    return (await this.request("account/rateLimits/read", {})) as RateLimitsPayload;
  }

  async listModels(): Promise<CodexModel[]> {
    await this.ensureInitialized();
    const result = (await this.request("model/list", {})) as {
      data: Array<Omit<CodexModel, "supportedEfforts"> & {
        hidden?: boolean;
        supportedReasoningEfforts: Array<{ reasoningEffort: string }>;
      }>;
    };
    return result.data.filter((model) => !model.hidden).map((model) => ({
      id: model.id,
      displayName: model.displayName,
      isDefault: model.isDefault,
      supportedEfforts: model.supportedReasoningEfforts.map((effort) => effort.reasoningEffort),
    }));
  }

  /** Starts a new Codex thread configured for non-interactive bridge execution. */
  async startThread(params: {
    cwd: string;
    sandbox: SandboxMode;
    model?: string;
  }): Promise<{ threadId: string }> {
    await this.ensureInitialized();
    const res = (await this.request("thread/start", {
      cwd: params.cwd,
      approvalPolicy: "never",
      sandbox: mapThreadSandbox(params.sandbox),
      ...(params.model ? { model: params.model } : {}),
    })) as { thread: { id: string } };

    return { threadId: res.thread.id };
  }

  async resumeThread(params: {
    threadId: string;
    cwd: string;
    sandbox: SandboxMode;
    model: string | null;
  }): Promise<void> {
    await this.ensureInitialized();
    await this.request("thread/resume", {
      threadId: params.threadId,
      cwd: params.cwd,
      approvalPolicy: "never",
      sandbox: mapThreadSandbox(params.sandbox),
      ...(params.model ? { model: params.model } : {}),
    });
  }

  /** Starts a turn on `threadId` and waits for `turn/completed`. */
  async runTurn(params: {
    threadId: string;
    prompt: string;
    cwd: string;
    sandbox: SandboxMode;
    effort: EffortLevel;
    timeoutSec: number;
    onTurnStarted?: (turnId: string) => void;
    onActivity?: (activity: JobActivity) => void;
    onTokenUsage?: (usage: TokenUsage) => void;
  }): Promise<TurnExecutionResult> {
    await this.ensureInitialized();

    let activeTurnId = "";
    let deltaText = "";
    const completedMessages: string[] = [];
    const commandOutputs: string[] = [];
    const rawLogs: string[] = [];
    let tokenUsage: TokenUsage | undefined;

    return await new Promise<TurnExecutionResult>((resolve, reject) => {
      let settled = false;

      const cleanup = () => {
        clearTimeout(timeoutHandle);
        this.notificationListeners.delete(listener);
      };

      const timeoutHandle = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        if (activeTurnId) {
          void this.interruptTurn(params.threadId, activeTurnId).catch(() => undefined);
        }
        resolve({
          threadId: params.threadId,
          turnId: activeTurnId,
          status: "failed",
          assistantText: completedMessages.join("\n\n") || deltaText,
          commandOutputs,
          errorMessage: `Turn timed out after ${params.timeoutSec}s`,
          rawLog: rawLogs.join("\n"),
          tokenUsage,
        });
      }, params.timeoutSec * 1000);

      const listener = (method: string, notif: Record<string, unknown>) => {
        if (notif.threadId !== params.threadId) return;
        if (activeTurnId && typeof notif.turnId === "string" && notif.turnId !== activeTurnId) return;

        if (method === "thread/tokenUsage/updated") {
          const usage = notif.tokenUsage as { total?: unknown; last?: unknown } | undefined;
          const update = parseTokenUsage(usage?.total) ?? parseTokenUsage(usage?.last);
          if (update) {
            tokenUsage = update;
            params.onTokenUsage?.(update);
          }
        } else if (method === "item/started" || method === "item/updated") {
          const activity = parseItemActivity(notif.item);
          if (activity) params.onActivity?.(activity);
        } else if (method === "item/agentMessage/delta") {
          if (typeof notif.delta === "string") {
            deltaText += notif.delta;
          }
        } else if (method === "item/commandExecution/outputDelta") {
          if (typeof notif.delta === "string") {
            commandOutputs.push(notif.delta);
            rawLogs.push(notif.delta);
          }
        } else if (method === "item/completed") {
          const item = notif.item as Record<string, unknown> | undefined;
          if (item?.type === "agentMessage" && typeof item.text === "string") {
            completedMessages.push(item.text);
            rawLogs.push(`[assistant] ${item.text}`);
          } else if (item) {
            rawLogs.push(`[item:${String(item.type ?? "unknown")}]`);
          }
        } else if (method === "turn/completed") {
          const turn = notif.turn as {
            id?: string;
            status?: "completed" | "interrupted" | "failed";
            error?: { message?: string } | null;
          } | undefined;
          if (settled || (activeTurnId && turn?.id && turn.id !== activeTurnId)) return;
          settled = true;
          cleanup();
          const finalStatus = turn?.status ?? "completed";
          resolve({
            threadId: params.threadId,
            turnId: turn?.id ?? activeTurnId,
            status: finalStatus,
            assistantText: completedMessages.join("\n\n") || deltaText,
            commandOutputs,
            errorMessage: turn?.error?.message,
            rawLog: rawLogs.join("\n"),
            tokenUsage,
          });
        }
      };

      this.notificationListeners.add(listener);

      this.request("turn/start", {
        threadId: params.threadId,
        input: [{ type: "text", text: params.prompt, text_elements: [] }],
        cwd: params.cwd,
        approvalPolicy: "never",
        sandboxPolicy: mapTurnSandboxPolicy(params.sandbox, params.cwd),
        effort: mapEffort(params.effort),
      })
        .then((res) => {
          const turnRes = res as { turn?: { id?: string } };
          if (turnRes.turn?.id) {
            activeTurnId = turnRes.turn.id;
            params.onTurnStarted?.(activeTurnId);
          }
        })
        .catch((err: unknown) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err instanceof Error ? err : new Error(String(err)));
        });
    });
  }

  /** Requests interruption of a running turn. */
  async interruptTurn(threadId: string, turnId: string): Promise<void> {
    if (!this.initialized || !this.proc || this.proc.killed) return;
    await this.request("turn/interrupt", { threadId, turnId }, 5000);
  }

  /** Terminates the spawned `codex app-server` process cleanly. */
  close(): void {
    this.initialized = false;
    for (const [id, req] of this.pending.entries()) {
      clearTimeout(req.timer);
      req.reject(new Error("CodexRpcClient closed"));
      this.pending.delete(id);
    }
    if (!this.proc) return;
    const pid = this.proc.pid;
    try {
      this.proc.stdin.end();
      this.proc.kill();
    } catch {
      // Ignore already-exited errors.
    }
    if (process.platform === "win32" && pid) {
      try {
        spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
      } catch {
        // Ignore if process already exited.
      }
    }
    this.proc = null;
  }

  private request(method: string, params: Record<string, unknown>, timeoutMs = 15000): Promise<unknown> {
    if (!this.proc || !this.proc.stdin.writable) {
      return Promise.reject(new Error("Codex app-server stdin is not writable"));
    }

    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex RPC timeout (${timeoutMs}ms) on ${method}`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params });
      this.proc!.stdin.write(`${payload}\n`);
    });
  }

  private notify(method: string, params: Record<string, unknown>): void {
    if (!this.proc || !this.proc.stdin.writable) return;
    const payload = JSON.stringify({ jsonrpc: "2.0", method, params });
    this.proc.stdin.write(`${payload}\n`);
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;

    let msg: JsonRpcResponse;
    try {
      msg = JSON.parse(trimmed) as JsonRpcResponse;
    } catch {
      return;
    }

    if (typeof msg.id === "number") {
      const req = this.pending.get(msg.id);
      if (!req) return;
      this.pending.delete(msg.id);
      clearTimeout(req.timer);
      if (msg.error) {
        req.reject(new Error(msg.error.message ?? `RPC error ${msg.error.code ?? "unknown"}`));
      } else {
        req.resolve(msg.result);
      }
      return;
    }

    if (msg.method) {
      const params = msg.params ?? {};
      for (const listener of this.notificationListeners) {
        listener(msg.method, params);
      }
    }
  }
}

function parseTokenUsage(value: unknown): TokenUsage | undefined {
  if (!value || typeof value !== "object") return;
  const { inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens, totalTokens } =
    value as Partial<TokenUsage>;
  if (
    typeof inputTokens !== "number" || !Number.isFinite(inputTokens) ||
    typeof cachedInputTokens !== "number" || !Number.isFinite(cachedInputTokens) ||
    typeof outputTokens !== "number" || !Number.isFinite(outputTokens)
  ) return;
  const total = totalTokens === undefined ? inputTokens + outputTokens : totalTokens;
  if (!Number.isFinite(total)) return;
  return {
    inputTokens,
    cachedInputTokens,
    outputTokens,
    ...(Number.isFinite(reasoningOutputTokens) && { reasoningOutputTokens }),
    totalTokens: total,
  };
}

function parseItemActivity(value: unknown): JobActivity | undefined {
  if (!value || typeof value !== "object") return;
  const item = value as Record<string, unknown>;
  switch (item.type) {
    case "commandExecution": {
      const command = Array.isArray(item.command) && item.command.every((part) => typeof part === "string")
        ? item.command.join(" ")
        : item.command;
      const detail = typeof command === "string" ? command.replace(/\s+/g, " ").trim().slice(0, 140) : "";
      return { kind: "command", ...(detail && { detail }) };
    }
    case "fileChange": {
      const changes = Array.isArray(item.changes) ? item.changes as Array<{ path?: unknown } | null> : [];
      const detail = changes.find((change) => typeof change?.path === "string" && change.path)?.path ?? item.path;
      return { kind: "file", ...(typeof detail === "string" && detail && { detail }) };
    }
    case "reasoning":
      return { kind: "reasoning" };
    case "agentMessage":
      return { kind: "message" };
  }
}

function mapThreadSandbox(sandbox: SandboxMode): "read-only" | "workspace-write" | "danger-full-access" {
  return sandbox === "full-access" ? "danger-full-access" : sandbox;
}

function mapTurnSandboxPolicy(sandbox: SandboxMode, cwd: string): Record<string, unknown> {
  if (sandbox === "read-only") {
    return { type: "readOnly", networkAccess: false };
  }
  if (sandbox === "full-access") {
    return { type: "dangerFullAccess" };
  }
  return {
    type: "workspaceWrite",
    writableRoots: [cwd],
    networkAccess: false,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false,
  };
}

function mapEffort(effort: EffortLevel): string {
  return effort === "ultra" ? "xhigh" : effort;
}
