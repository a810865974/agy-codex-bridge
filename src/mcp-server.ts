import crypto from "node:crypto";
import fs from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { discoverCodexBinary } from "./binary-discovery.js";
import { CodexConfigStore, type CodexEffort } from "./codex-config.js";
import { CodexRpcClient, type CodexModel } from "./codex-rpc.js";
import {
  buildAnchoredPrompt,
  diffTokenUsage,
  downgradeHealEffort,
  normalizeRunTitle,
  PROMPT_MAX_CHARS,
  PROMPT_WARN_CHARS,
  resolveSupportedEffort,
} from "./dispatch-helpers.js";
import { QuotaGuard, YELLOW_WORKTREE_BLOCK_REASON } from "./quota-guard.js";
import { SettingsStore, type DefaultEffortSetting } from "./settings.js";
import { TelemetryStore } from "./telemetry.js";
import type {
  DispatchInput,
  EffortLevel,
  JobActivity,
  JobRecord,
  L0DigestCard,
  TelemetryEntry,
  TokenUsage,
  WhipInput,
} from "./types.js";
import {
  archiveOldArtifacts,
  formatL0Card,
  formatPolicyDirective,
  runVerifyCommands,
  writeArtifacts,
} from "./verify-digest.js";
import {
  captureGitTree,
  cleanupWorktree,
  computeDeltaDiff,
  prepareWorktree,
  pruneExpiredWorktrees,
} from "./workspace-runner.js";

const jobs = new Map<string, JobRecord>();
const threadToJob = new Map<string, JobRecord>();
const threadsToResume = new Set<string>();
const lastArtifactArchiveChecks = new Map<string, number>();
const sessionsPath = process.env.CODEX_BRIDGE_SESSIONS_PATH ??
  path.join(os.homedir(), ".gemini", "config", "codex-bridge-logs", "active", "sessions-index.json");
const sessionLimit = 30;
const sessionSchema = z.object({
  threadId: z.string().min(1),
  jobId: z.string().min(1),
  cwd: z.string().min(1),
  worktreePath: z.string().min(1).optional(),
  lastTreeHash: z.string().optional(),
  round: z.number().int().positive(),
  maxWhips: z.number().int().nonnegative(),
  sandbox: z.enum(["read-only", "workspace-write", "full-access"]),
  model: z.string().nullable(),
  title: z.string().optional(),
  lastCard: z.string().optional(),
  finishedAt: z.number().finite(),
});
type SessionEntry = z.infer<typeof sessionSchema>;
const sessions = new Map<string, SessionEntry>();

function restoreSessions(): void {
  try {
    const entries: unknown = JSON.parse(fs.readFileSync(sessionsPath, "utf8"));
    if (!Array.isArray(entries)) return;
    const valid = entries.flatMap((entry) => {
      const parsed = sessionSchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    });
    for (const entry of valid.sort((a, b) => b.finishedAt - a.finishedAt).slice(0, sessionLimit)) {
      if (threadToJob.has(entry.threadId) || jobs.has(entry.jobId)) continue;
      const { lastCard, ...fields } = entry;
      const status = lastCard?.startsWith("[codex] status=completed") ? "completed" :
        lastCard?.startsWith("[codex] status=cancelled") ? "cancelled" : "failed";
      const job: JobRecord = {
        ...fields,
        event: entry.round === 1 ? "dispatch" : "whip",
        task: "",
        effort: "medium",
        status,
        startedAt: entry.finishedAt,
      };
      jobs.set(entry.jobId, job);
      threadToJob.set(entry.threadId, job);
      threadsToResume.add(entry.threadId);
      sessions.set(entry.threadId, entry);
    }
  } catch {
    // A missing or unreadable index leaves the bridge usable for new jobs.
  }
}

function saveSession(job: JobRecord): void {
  const { finishedAt } = job;
  if (!job.threadId || finishedAt === undefined) return;
  const { threadId, jobId, cwd, worktreePath, lastTreeHash, round, maxWhips, sandbox, model, title } = job;
  sessions.set(threadId, {
    threadId, jobId, cwd, worktreePath, lastTreeHash, round, maxWhips, sandbox, model, title, finishedAt,
    lastCard: job.card ? formatL0Card(job.card) : sessions.get(threadId)?.lastCard,
  });
  const ordered = [...sessions.values()].sort((a, b) => b.finishedAt - a.finishedAt);
  for (const entry of ordered.slice(sessionLimit)) sessions.delete(entry.threadId);

  const tempPath = `${sessionsPath}.${crypto.randomUUID()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(sessionsPath), { recursive: true });
    fs.writeFileSync(tempPath, JSON.stringify(ordered.slice(0, sessionLimit)), "utf8");
    fs.renameSync(tempPath, sessionsPath);
  } catch {
    // Keep serving from memory if the index cannot be written.
  } finally {
    try { fs.rmSync(tempPath, { force: true }); } catch { /* Best-effort cleanup. */ }
  }
}

restoreSessions();

function oversizedPromptError(prompt: string) {
  return {
    isError: true,
    content: [{
      type: "text" as const,
      text: `[codex] status=failed\nPrompt is ${prompt.length} characters and exceeds the ${PROMPT_MAX_CHARS} character limit. Pass file ranges via anchors instead of pasting files. For codex_whip, refer to path:line ranges in feedback.`,
    }],
  };
}

function promptLengthNote(prompt: string): string | undefined {
  if (prompt.length <= PROMPT_WARN_CHARS) return undefined;
  return `Prompt length ${prompt.length} characters exceeds the ${PROMPT_WARN_CHARS} character warning threshold.`;
}

function maybeArchiveRunArtifacts(baseCwd: string, worktreePath?: string): void {
  const nowMs = Date.now();
  const activeIds = new Set<string>();
  for (const job of jobs.values()) {
    // Cancellation changes the status before the executing round has finished.
    if (job.status !== "running" && job.finishedAt !== undefined) continue;
    activeIds.add(job.jobId);
    if (job.threadId) activeIds.add(job.threadId);
  }
  for (const cwd of new Set(worktreePath ? [baseCwd, worktreePath] : [baseCwd])) {
    const key = process.platform === "win32" ? cwd.toLowerCase() : cwd;
    const lastCheck = lastArtifactArchiveChecks.get(key);
    if (lastCheck !== undefined && nowMs - lastCheck < 60 * 60 * 1000) continue;
    lastArtifactArchiveChecks.set(key, nowMs);
    archiveOldArtifacts(cwd, activeIds, nowMs);
    pruneExpiredWorktrees(cwd, activeIds, nowMs);
  }
}

function countActiveWorktrees(): number {
  return Array.from(jobs.values()).filter(
    (job) => job.status === "running" && Boolean(job.worktreePath || job.worktreeRequested)
  ).length;
}

const telemetry = new TelemetryStore();
const settingsStore = new SettingsStore();
const codexConfig = new CodexConfigStore();
const binaryPath = discoverCodexBinary();
const rpcClient = new CodexRpcClient(binaryPath);
const quotaGuard = new QuotaGuard(rpcClient, telemetry);

const server = new McpServer({
  name: "agy-codex-bridge",
  version: "0.1.0",
});

const MONITOR_APP_URI = "ui://codex-monitor/app.html";
const MONITOR_MIME_TYPE = "text/html;profile=mcp-app";

server.registerResource(
  "codex_monitor_app",
  MONITOR_APP_URI,
  { mimeType: MONITOR_MIME_TYPE, _meta: { ui: { prefersBorder: false } } },
  async () => {
    const htmlPath = process.env.CODEX_MONITOR_HTML ||
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), "monitor.html");
    const html = await readFile(htmlPath, "utf8");
    return { contents: [{ uri: MONITOR_APP_URI, mimeType: MONITOR_MIME_TYPE, text: html }] };
  }
);

function monitorArtifactUri(filePath: string | null | undefined): string | null {
  if (!filePath) return null;
  const uri = pathToFileURL(filePath).href;
  return uri.length <= 4096 ? uri : null;
}

const MODEL_LIST_TTL_MS = 5 * 60_000;
const MODEL_LIST_RETRY_MS = 5_000;
let cachedModels: CodexModel[] = [];
let modelListExpiresAt = 0;
let modelListRequest: Promise<CodexModel[]> | null = null;

async function getModels(): Promise<CodexModel[]> {
  if (Date.now() < modelListExpiresAt) return cachedModels;
  modelListRequest ??= rpcClient.listModels().then(
    (models) => {
      cachedModels = models;
      modelListExpiresAt = Date.now() + MODEL_LIST_TTL_MS;
      return cachedModels;
    },
    () => {
      modelListExpiresAt = Date.now() + MODEL_LIST_RETRY_MS;
      return cachedModels;
    }
  ).finally(() => {
    modelListRequest = null;
  });
  return modelListRequest;
}

function toEffortLevel(effort: CodexEffort | null): EffortLevel {
  return effort === "xhigh" ? "ultra" : effort ?? "medium";
}

function currentEffort(preference: DefaultEffortSetting, liveEffort: CodexEffort | null): DefaultEffortSetting {
  return preference === "auto" ? "auto" : liveEffort ?? preference;
}

function monitorRunsPage(offset?: number, limit?: number) {
  const page = telemetry.getEntriesPage(offset, limit);
  return {
    ...page,
    items: page.items.map((entry): TelemetryEntry => ({
      ...entry,
      threadId: entry.threadId?.slice(0, 256),
      status: entry.status.slice(0, 128),
      task: entry.task?.slice(0, 2000),
      resultSummary: entry.resultSummary?.slice(0, 2000),
      artifacts: entry.artifacts && {
        diff: monitorArtifactUri(entry.artifacts.diff),
        verifyLog: monitorArtifactUri(entry.artifacts.verifyLog),
        codexLog: monitorArtifactUri(entry.artifacts.codexLog),
      },
    })),
  };
}

async function buildMonitorPayload(forceRefresh = false) {
  const [snapshot, models] = await Promise.all([quotaGuard.getSnapshot(forceRefresh), getModels()]);
  const live = codexConfig.read();
  const effectiveModel = live.model ?? models.find((model) => model.isDefault)?.id ?? null;
  const settings = settingsStore.get();
  const effectiveEffort = currentEffort(settings.defaultEffort, live.reasoningEffort);
  const availableModels = live.model !== null && !models.some((model) => model.id === live.model)
    ? [...models, { id: live.model, displayName: live.model, isDefault: false, supportedEfforts: [] }]
    : models;
  const quota = {
    ...snapshot,
    planType: snapshot.planType?.slice(0, 128) ?? null,
    rateLimitReachedType: snapshot.rateLimitReachedType?.slice(0, 128) ?? null,
    error: snapshot.error?.slice(0, 512),
  };
  const runningJobs = Array.from(jobs.values())
    .filter((job) => job.status === "running")
    .sort((a, b) => b.startedAt - a.startedAt)
    .map(({ jobId, threadId, startedAt, event, model, effort, sandbox, round, task, title, currentActivity, liveTokenUsage }) => ({
      jobId, threadId: threadId.slice(0, 256), startedAt, event, model, effort, sandbox, round, task, title,
      currentActivity, tokenUsage: liveTokenUsage,
    }));
  const page = monitorRunsPage();

  return {
    quota,
    quotaHeader: quotaGuard.formatHeader(quota),
    settings,
    codexConfig: { model: effectiveModel, reasoningEffort: effectiveEffort, models: availableModels },
    runningJobs,
    telemetry: {
      rolling24h: telemetry.getRollingConsumption(),
      recentRuns: page.items,
      totalRuns: page.total,
      completedCount: page.completedCount,
      hasMore: page.hasMore,
    },
  };
}

export type MonitorPayload = Awaited<ReturnType<typeof buildMonitorPayload>>;

async function cancelJob(job: JobRecord): Promise<void> {
  job.cancelRequested = true;
  job.status = "cancelled";
  if (job.threadId && job.turnId) {
    await rpcClient.interruptTurn(job.threadId, job.turnId).catch(() => undefined);
  }
}

function trackJobTurn(job: JobRecord, turnId: string): void {
  job.turnId = turnId;
  if (job.cancelRequested) {
    void rpcClient.interruptTurn(job.threadId, turnId).catch(() => undefined);
  }
}

server.registerTool(
  "open_codex_monitor",
  {
    title: "Codex Monitor",
    description: "Open the Codex quota, active jobs, and 24h telemetry monitor panel.",
    inputSchema: { refresh: z.boolean().optional() },
    _meta: {
      ui: { resourceUri: MONITOR_APP_URI },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "Codex Monitor" },
          { type: "global", title: "Codex Monitor" },
        ],
      },
    },
  },
  async (input) => {
    const payload = await buildMonitorPayload(Boolean(input.refresh));
    const running = payload.runningJobs.length;
    return {
      content: [{ type: "text", text: `${payload.quotaHeader}\n${running} running · ${payload.telemetry.rolling24h.runCount} runs in 24h` }],
      structuredContent: payload,
    };
  }
);

server.registerTool(
  "codex_monitor_refresh",
  {
    description: "Refresh the Codex Monitor snapshot.",
    inputSchema: { refresh: z.boolean().optional() },
    _meta: { ui: { visibility: ["app"] } },
  },
  async (input) => ({ content: [], structuredContent: await buildMonitorPayload(Boolean(input.refresh)) })
);

server.registerTool(
  "codex_monitor_load_runs",
  {
    description: "Load a page of Codex Monitor run history.",
    inputSchema: { offset: z.number().int().min(0), limit: z.number().int().min(1).max(50).optional() },
    _meta: { ui: { visibility: ["app"] } },
  },
  async ({ offset, limit }) => ({ content: [], structuredContent: monitorRunsPage(offset, limit) })
);

server.registerTool(
  "codex_monitor_set_settings",
  {
    description: "Save Codex Monitor settings and return the updated snapshot.",
    inputSchema: {
      dispatchMode: z.enum(["auto", "all_code", "review_only", "off"]).optional(),
      defaultEffort: z.enum(["auto", "low", "medium", "high", "xhigh"]).optional(),
      codexModel: z.string().min(1).optional(),
      codexEffort: z.enum(["auto", "low", "medium", "high", "xhigh"]).optional(),
      isolateWorktree: z.boolean().optional(),
      writeSandbox: z.enum(["workspace-write", "full-access"]).optional(),
      autoDispatch: z.boolean().optional(),
    },
    _meta: { ui: { visibility: ["app"] } },
  },
  async (input) => {
    const { codexModel, codexEffort, ...settings } = input;
    const reasoningEffort = codexEffort === "auto" ? undefined : codexEffort;
    if (codexModel !== undefined || reasoningEffort !== undefined) {
      codexConfig.update({ model: codexModel, reasoningEffort });
    }
    if (codexEffort !== undefined) settings.defaultEffort = codexEffort;
    if (Object.keys(settings).length) settingsStore.update(settings);
    return {
      content: [{ type: "text", text: "Settings saved." }],
      structuredContent: await buildMonitorPayload(false),
    };
  }
);

server.registerTool(
  "codex_monitor_cancel_job",
  {
    description: "Cancel a running Codex job and update the monitor.",
    inputSchema: { job_id: z.string().min(1) },
    _meta: { ui: { visibility: ["app"] } },
  },
  async (input) => {
    const job = jobs.get(input.job_id);
    const running = job?.status === "running";
    if (running) await cancelJob(job);
    const message = running ? "Cancellation requested." : "This job is no longer running.";
    return {
      content: [{ type: "text", text: message }],
      structuredContent: await buildMonitorPayload(),
    };
  }
);

server.tool(
  "codex_dispatch",
  "Delegate a structured coding or review task to local OpenAI Codex with file anchors, optional local verify auto-heal, and quota circuit breaking.",
  {
    task: z.string().min(1),
    title: z.string().optional().describe("严格 2–4 个汉字的简短任务名，严禁写长句或编号（例：环形额度、修复点击、只读审阅）"),
    cwd: z.string().optional(),
    anchors: z
      .array(
        z.object({
          path: z.string(),
          lines: z.string().optional(),
          note: z.string().optional(),
        })
      )
      .optional(),
    verify_cmd: z.string().optional().describe("本地验收命令（Windows 下自动识别 PowerShell 语法）"),
    verify_cmds: z.array(z.string().min(1)).optional().describe("按顺序执行的本地验收命令，首次失败即停止，优先于 verify_cmd"),
    auto_heal: z.union([z.literal(0), z.literal(1)]).optional(),
    effort: z.enum(["low", "medium", "high", "ultra"]).optional(),
    sandbox: z.enum(["read-only", "workspace-write", "full-access"]).optional(),
    worktree: z.boolean().optional(),
    async: z.boolean().optional(),
    timeout_sec: z.number().int().positive().max(1800).optional(),
    model: z.string().optional(),
  },
  async (input) => {
    const live = codexConfig.read();
    const settings = settingsStore.get();
    const preference = currentEffort(settings.defaultEffort, live.reasoningEffort);
    const resolvedSandbox = input.sandbox === "read-only" ? "read-only"
      : input.sandbox === "full-access" ? "full-access" : settings.writeSandbox;
    const baseCwd = path.resolve(input.cwd ?? process.cwd());
    const verifyCmds = input.verify_cmds ?? (input.verify_cmd ? [input.verify_cmd] : []);
    const prompt = buildAnchoredPrompt(input.task, input.anchors, undefined, {
      sandbox: resolvedSandbox,
      cwd: input.worktree ? undefined : baseCwd,
      verifyCmds,
    });
    if (prompt.length > PROMPT_MAX_CHARS) return oversizedPromptError(prompt);

    const model = input.model ?? live.model ?? undefined;
    const requestedEffort = input.effort ?? (preference === "auto" ? "medium" : toEffortLevel(preference));
    const { effort: supportedEffort } = resolveSupportedEffort(requestedEffort, model, await getModels());
    const dispatch: DispatchInput = {
      ...input,
      model,
      effort: supportedEffort,
      sandbox: resolvedSandbox,
    };
    const worktreeRequested = Boolean(input.worktree);
    const { snapshot, decision } = await quotaGuard.evaluateDispatch(dispatch, countActiveWorktrees());
    // Keep the YELLOW recheck and job registration in the same synchronous turn.
    const parallelWorktreeBlocked =
      decision.level === "YELLOW" && worktreeRequested && countActiveWorktrees() >= 1;
    const routing = {
      quotaHeader: quotaGuard.formatHeader(snapshot, decision),
      directive: formatPolicyDirective(settings.dispatchMode, snapshot.level),
    };

    if (!decision.allowed || parallelWorktreeBlocked) {
      const summary = decision.reason ?? (
        parallelWorktreeBlocked ? YELLOW_WORKTREE_BLOCK_REASON : "Blocked by quota guard."
      );
      telemetry.record({
        ts: Date.now(),
        event: "circuit_open",
        model: dispatch.model ?? cachedModels.find((model) => model.isDefault)?.id ?? null,
        task: dispatch.task,
        title: dispatch.title,
        resultSummary: summary,
        effort: dispatch.effort ?? "medium",
        sandbox: resolvedSandbox,
        durationMs: 0,
        status: "circuit_open",
        autoHealCount: 0,
        minRemainingPercent: snapshot.windows[0]?.remainingPercent ?? null,
      });

      const blockedCard = formatL0Card({
        status: "circuit_open",
        sandbox: resolvedSandbox,
        round: 0,
        maxRounds: decision.maxWhips,
        threadId: "none",
        durationSec: 0,
        ...routing,
        summary,
        changesLabel: "none",
        autoHealCount: 0,
        artifacts: {},
      });
      return { content: [{ type: "text", text: blockedCard }] };
    }

    const jobId = `job_${crypto.randomBytes(4).toString("hex")}`;
    const effort: EffortLevel = decision.effectiveEffort;

    const record: JobRecord = {
      jobId,
      threadId: "",
      event: "dispatch",
      model: dispatch.model ?? cachedModels.find((model) => model.isDefault)?.id ?? null,
      task: dispatch.task,
      title: normalizeRunTitle(dispatch.title),
      cwd: baseCwd,
      worktreeRequested,
      round: 1,
      maxWhips: decision.maxWhips,
      sandbox: resolvedSandbox,
      effort,
      status: "running",
      startedAt: Date.now(),
    };
    jobs.set(jobId, record);

    const execPromise = executeDispatchJob(record, dispatch, prompt, verifyCmds, routing, snapshot.windows[0]?.remainingPercent ?? null);
    record.promise = execPromise;

    if (input.async) {
      return {
        content: [
          {
            type: "text",
            text: `[codex] status=running | job_id=${jobId}\n${routing.quotaHeader}\n${routing.directive}\nUse codex_status(job_ids=["${jobId}"], action="wait") to collect completion.`,
          },
        ],
      };
    }

    const card = await execPromise;
    return { content: [{ type: "text", text: formatL0Card(card) }] };
  }
);

server.tool(
  "codex_whip",
  "Send review feedback or rework instructions onto an existing Codex thread (bounded by max whip rounds and quota guard).",
  {
    thread_id: z.string().min(1),
    feedback: z.string().min(1),
    title: z.string().optional().describe("严格 2–4 个汉字的简短任务名，严禁写长句或编号（例：环形额度、修复点击、只读审阅）"),
    verify_cmd: z.string().optional().describe("本地验收命令（Windows 下自动识别 PowerShell 语法）"),
    verify_cmds: z.array(z.string().min(1)).optional().describe("按顺序执行的本地验收命令，首次失败即停止，优先于 verify_cmd"),
    effort: z.enum(["low", "medium", "high", "ultra"]).optional(),
    force: z.boolean().optional(),
    timeout_sec: z.number().int().positive().max(1800).optional(),
  },
  async (input) => {
    const job = threadToJob.get(input.thread_id);
    if (!job) {
      return {
        content: [
          {
            type: "text",
            text: `[codex] status=failed | thread=${input.thread_id}\nUnknown thread_id in current bridge session. Use \`codex resume ${input.thread_id}\` to take over in terminal.`,
          },
        ],
      };
    }

    const verifyCmds = input.verify_cmds ?? (input.verify_cmd ? [input.verify_cmd] : []);
    const prompt = buildAnchoredPrompt(input.feedback, undefined, undefined, { sandbox: job.sandbox, verifyCmds });
    if (prompt.length > PROMPT_MAX_CHARS) return oversizedPromptError(prompt);

    const nextRound = job.round + 1;
    const whipIndex = nextRound - 1;
    const { snapshot, decision } = await quotaGuard.evaluateWhip(
      input,
      whipIndex,
      job.maxWhips,
      job.sandbox
    );
    const routing = {
      quotaHeader: quotaGuard.formatHeader(snapshot, decision),
      directive: formatPolicyDirective(settingsStore.get().dispatchMode, snapshot.level),
    };

    if (job.finishedAt === undefined) {
      return { content: [{ type: "text", text: `[codex] status=still_running | thread=${job.threadId}` }] };
    }
    if (job.round + 1 !== nextRound) {
      return { content: [{ type: "text", text: `[codex] status=round_changed | thread=${job.threadId}` }] };
    }

    if (!decision.allowed) {
      const maxWhips = decision.level === "YELLOW" ? decision.maxWhips : job.maxWhips;
      const status = whipIndex > maxWhips ? "max_rounds_reached" : "circuit_open";
      return {
        content: [
          {
            type: "text",
            text: formatL0Card({
              status,
              sandbox: job.sandbox,
              round: job.round,
              maxRounds: job.maxWhips + 1,
              threadId: job.threadId,
              durationSec: 0,
              ...routing,
              summary: decision.reason ?? "Whip blocked.",
              changesLabel: "none",
              autoHealCount: 0,
              artifacts: {},
              takeoverCommand: `cd "${job.worktreePath ?? job.cwd}" && codex resume ${job.threadId}`,
            }),
          },
        ],
      };
    }

    job.round = nextRound;
    job.event = "whip";
    job.task = input.feedback;
    job.title = normalizeRunTitle(input.title);
    job.startedAt = Date.now();
    job.effort = decision.effectiveEffort;
    job.status = "running";
    job.cancelRequested = false;
    job.turnId = undefined;
    saveSession(job);
    job.finishedAt = undefined;
    job.currentActivity = undefined;
    job.liveTokenUsage = undefined;
    const minRemainingPercent = snapshot.windows[0]?.remainingPercent ?? null;
    job.promise = executeWhipRound(job, input, prompt, verifyCmds, routing, minRemainingPercent)
      .catch((error: unknown) => {
        job.status = job.cancelRequested ? "cancelled" : "failed";
        recordRun(job, {
          status: job.status,
          summary: error instanceof Error ? error.message : String(error),
          autoHealCount: 0,
          artifacts: {},
        }, minRemainingPercent);
        throw error;
      })
      .finally(() => {
        job.turnId = undefined;
        job.finishedAt ??= Date.now();
        saveSession(job);
        maybeArchiveRunArtifacts(job.cwd, job.worktreePath);
      });
    const card = await job.promise;
    return { content: [{ type: "text", text: formatL0Card(card) }] };
  }
);

server.tool(
  "codex_status",
  "Wait for, peek at, or cancel async Codex jobs, or list recent Codex summaries.",
  {
    job_ids: z.array(z.string()).optional(),
    action: z.enum(["wait", "peek", "cancel", "recent"]).optional(),
    timeout_sec: z.number().int().positive().max(1800).optional(),
  },
  async (input) => {
    const action = input.action ?? "wait";
    if (action === "recent") {
      const cards = [...sessions.values()]
        .sort((a, b) => b.finishedAt - a.finishedAt)
        .flatMap((session) => session.lastCard ? [session.lastCard] : [])
        .slice(0, 3);
      return { content: [{ type: "text", text: cards.join("\n---\n") || "No recent Codex sessions." }] };
    }
    if (!input.job_ids?.length) {
      return { isError: true, content: [{ type: "text", text: `Provide at least one job ID in job_ids for action=${action}.` }] };
    }
    const outputs: string[] = [];

    for (const id of input.job_ids) {
      const job = jobs.get(id);
      if (!job) {
        outputs.push(`[codex] job_id=${id} | status=not_found`);
        continue;
      }

      const lastCard = job.card ? formatL0Card(job.card) : sessions.get(job.threadId)?.lastCard;
      const statusText = `[codex] job_id=${id} | status=${job.status} | thread=${job.threadId || "pending"}`;
      if (action === "cancel") {
        await cancelJob(job);
        outputs.push(`[codex] job_id=${id} | status=cancelled | thread=${job.threadId || "none"}`);
      } else if (action === "peek") {
        outputs.push(lastCard ?? statusText);
      } else {
        if (job.promise) {
          const card = await Promise.race([
            job.promise,
            new Promise<L0DigestCard | null>((resolve) =>
              setTimeout(() => resolve(null), (input.timeout_sec ?? 600) * 1000)
            ),
          ]);
          if (card) {
            outputs.push(formatL0Card(card));
          } else {
            outputs.push(`[codex] job_id=${id} | status=still_running | thread=${job.threadId}`);
          }
        } else {
          outputs.push(lastCard ?? statusText);
        }
      }
    }

    return { content: [{ type: "text", text: outputs.join("\n---\n") }] };
  }
);

server.tool(
  "codex_quota",
  "Read local Codex rate limits, circuit breaker state, and dispatch policy preferences with zero model tokens.",
  {
    refresh: z.boolean().optional(),
  },
  async (input) => {
    const snapshot = await quotaGuard.getSnapshot(Boolean(input.refresh));
    const header = quotaGuard.formatHeader(snapshot);
    const s = settingsStore.get();
    const live = codexConfig.read();
    const directive = formatPolicyDirective(s.dispatchMode, snapshot.level);
    return {
      content: [
        {
          type: "text",
          text: `${header}\nplan=${snapshot.planType ?? "unknown"} | reset_credits=${snapshot.resetCreditsAvailable} | policy=${s.dispatchMode} | model=${live.model ?? "default"} | effort=${currentEffort(s.defaultEffort, live.reasoningEffort)} | worktree=${s.isolateWorktree ? "ON" : "OFF"} | write_sandbox=${s.writeSandbox}\n${directive}`,
        },
      ],
    };
  }
);

async function readPostRunRemainingPercent(fallback: number | null): Promise<number | null> {
  try {
    const snap = await quotaGuard.getSnapshot(true);
    if (snap.level !== "UNKNOWN") {
      return snap.windows[0]?.remainingPercent ?? fallback;
    }
  } catch {
    // Fall back to pre-run quota if post-run refresh fails.
  }
  return fallback;
}

function recordRun(
  job: JobRecord,
  card: Pick<L0DigestCard, "status" | "summary" | "autoHealCount" | "verify" | "artifacts">,
  minRemainingPercent: number | null
) {
  const ts = Date.now();
  telemetry.record({
    ts,
    event: job.event,
    jobId: job.jobId,
    threadId: job.threadId || undefined,
    model: job.model,
    task: job.task,
    title: job.title,
    effort: job.effort,
    sandbox: job.sandbox,
    durationMs: ts - job.startedAt,
    status: card.status,
    autoHealCount: card.autoHealCount,
    minRemainingPercent,
    resultSummary: card.summary,
    verifyPassed: card.verify?.passed ?? null,
    tokenUsage: job.liveTokenUsage,
    artifacts: {
      diff: card.artifacts.diffPath ?? null,
      verifyLog: card.artifacts.verifyLogPath ?? null,
      codexLog: card.artifacts.codexLogPath ?? null,
    },
  });
}

async function executeDispatchJob(
  record: JobRecord,
  input: DispatchInput,
  prompt: string,
  verifyCmds: string[],
  routing: Pick<L0DigestCard, "quotaHeader" | "directive">,
  minRemainingPercent: number | null
): Promise<L0DigestCard> {
  const startedAt = Date.now();
  const baseCwd = record.cwd;
  let workCwd = baseCwd;

  try {
    if (input.worktree) {
      workCwd = prepareWorktree(baseCwd, record.jobId);
      record.worktreePath = workCwd;
      if (record.sandbox === "read-only") {
        prompt = buildAnchoredPrompt(input.task, input.anchors, undefined, {
          sandbox: record.sandbox,
          cwd: workCwd,
          verifyCmds,
        });
      }
    }

    const { threadId } = await rpcClient.startThread({
      cwd: workCwd,
      sandbox: record.sandbox,
      model: input.model,
    });
    record.threadId = threadId;
    threadToJob.set(threadId, record);
    if (record.cancelRequested) throw new Error("Job cancelled before the turn started.");

    const prevTree = captureGitTree(
      workCwd,
      path.join(workCwd, ".codex-runs", "active", record.jobId, "tree0.idx")
    );

    const { turnResult, verifyResult, autoHealCount, extraLog, healSummary } = await runJobRound({
      record,
      prompt,
      verifyCmds,
      autoHeal: input.auto_heal ?? 1,
      cwd: workCwd,
      timeoutSec: input.timeout_sec ?? 600,
    });

    const currTree = captureGitTree(
      workCwd,
      path.join(workCwd, ".codex-runs", "active", record.jobId, "tree1.idx")
    );
    if (currTree) {
      record.lastTreeHash = currTree;
    }

    const delta =
      prevTree && currTree ? computeDeltaDiff(workCwd, prevTree, currTree) : undefined;

    const artifacts = writeArtifacts(workCwd, threadId, record.round, {
      patchText: delta?.patchText,
      verifyLog: verifyResult?.fullOutput,
      codexLog: [turnResult.rawLog, extraLog].filter(Boolean).join("\n\n"),
    });

    const durationSec = Math.round((Date.now() - startedAt) / 1000);
    const cardStatus = resolveCardStatus(record.cancelRequested, turnResult.status, verifyResult?.passed);

    const card: L0DigestCard = {
      status: cardStatus,
      sandbox: record.sandbox,
      note: promptLengthNote(prompt),
      round: record.round,
      maxRounds: record.maxWhips + 1,
      threadId,
      durationSec,
      ...routing,
      summary: autoHealCount > 0 && healSummary
        ? healSummary
        : turnResult.assistantText || turnResult.errorMessage || "Done.",
      changesLabel: "round0->round1",
      changes: delta,
      verify: verifyResult,
      autoHealCount,
      artifacts,
      takeoverCommand:
        cardStatus !== "completed" || (verifyResult && !verifyResult.passed)
          ? `cd "${workCwd}" && codex resume ${threadId}`
          : undefined,
    };

    const postRunPercent = await readPostRunRemainingPercent(minRemainingPercent);
    record.card = card;
    recordRun(record, card, postRunPercent);
    record.status = cardStatus;
    record.finishedAt = Date.now();

    return card;
  } catch (err) {
    const failedStatus = record.cancelRequested ? "cancelled" : "failed";
    record.turnId = undefined;
    if (record.worktreePath) {
      cleanupWorktree(baseCwd, record.worktreePath);
    }
    const card: L0DigestCard = {
      status: failedStatus,
      sandbox: record.sandbox,
      note: promptLengthNote(prompt),
      round: record.round,
      maxRounds: record.maxWhips + 1,
      threadId: record.threadId || "none",
      durationSec: Math.round((Date.now() - startedAt) / 1000),
      ...routing,
      summary: err instanceof Error ? err.message : String(err),
      changesLabel: "none",
      autoHealCount: 0,
      artifacts: {},
    };
    const postRunPercent = await readPostRunRemainingPercent(minRemainingPercent);
    record.card = card;
    recordRun(record, card, postRunPercent);
    record.status = failedStatus;
    record.finishedAt = Date.now();
    return card;
  } finally {
    saveSession(record);
    maybeArchiveRunArtifacts(baseCwd, record.worktreePath);
  }
}

async function executeWhipRound(
  record: JobRecord,
  input: WhipInput,
  prompt: string,
  verifyCmds: string[],
  routing: Pick<L0DigestCard, "quotaHeader" | "directive">,
  minRemainingPercent: number | null
): Promise<L0DigestCard> {
  const startedAt = Date.now();
  const workCwd = record.worktreePath ?? record.cwd;
  const prevTree = record.lastTreeHash ?? null;

  if (record.worktreePath && !fs.existsSync(record.worktreePath)) {
    throw new Error(`Worktree is no longer available: ${record.worktreePath}`);
  }
  if (threadsToResume.has(record.threadId)) {
    await rpcClient.resumeThread({ threadId: record.threadId, cwd: workCwd, sandbox: record.sandbox, model: record.model });
    threadsToResume.delete(record.threadId);
    if (record.cancelRequested) throw new Error("Job cancelled before the turn started.");
  }

  const { turnResult, verifyResult, autoHealCount, extraLog, healSummary } = await runJobRound({
    record,
    prompt,
    verifyCmds,
    autoHeal: 1,
    cwd: workCwd,
    timeoutSec: input.timeout_sec ?? 600,
  });

  const currTree = captureGitTree(
    workCwd,
    path.join(workCwd, ".codex-runs", "active", record.jobId, `tree${record.round}.idx`)
  );
  if (currTree) {
    record.lastTreeHash = currTree;
  }

  const delta =
    prevTree && currTree ? computeDeltaDiff(workCwd, prevTree, currTree) : undefined;

  const artifacts = writeArtifacts(workCwd, record.threadId, record.round, {
    patchText: delta?.patchText,
    verifyLog: verifyResult?.fullOutput,
    codexLog: [turnResult.rawLog, extraLog].filter(Boolean).join("\n\n"),
  });

  const cardStatus = resolveCardStatus(record.cancelRequested, turnResult.status, verifyResult?.passed);
  const card: L0DigestCard = {
    status: cardStatus,
    sandbox: record.sandbox,
    note: promptLengthNote(prompt),
    round: record.round,
    maxRounds: record.maxWhips + 1,
    threadId: record.threadId,
    durationSec: Math.round((Date.now() - startedAt) / 1000),
    ...routing,
    summary: autoHealCount > 0 && healSummary
      ? healSummary
      : turnResult.assistantText || turnResult.errorMessage || "Done.",
    changesLabel: `delta round${record.round - 1}->round${record.round}`,
    changes: delta,
    verify: verifyResult,
    autoHealCount,
    artifacts,
    takeoverCommand:
      cardStatus !== "completed" || (verifyResult && !verifyResult.passed)
        ? `cd "${workCwd}" && codex resume ${record.threadId}`
        : undefined,
  };

  const postRunPercent = await readPostRunRemainingPercent(minRemainingPercent);
  record.card = card;
  recordRun(record, card, postRunPercent);
  record.status = cardStatus;
  record.finishedAt = Date.now();
  return card;
}

interface VerifyOptions {
  record: JobRecord;
  verifyCmds: string[];
  autoHeal: 0 | 1;
  cwd: string;
  timeoutSec: number;
}

async function runJobRound(args: VerifyOptions & { prompt: string }) {
  const { record, prompt, cwd, timeoutSec } = args;
  const baselineTokens = record.event === "whip" ? record.threadTotalTokens : undefined;
  let latestUsage: TokenUsage | undefined;
  const callbacks = {
    onTurnStarted: (turnId: string) => trackJobTurn(record, turnId),
    onActivity: (activity: JobActivity) => { record.currentActivity = activity; },
    onTokenUsage: (usage: TokenUsage) => {
      latestUsage = usage;
      record.liveTokenUsage = diffTokenUsage(usage, baselineTokens);
    },
  };

  try {
    const turnResult = await rpcClient.runTurn({
      threadId: record.threadId,
      prompt,
      cwd,
      sandbox: record.sandbox,
      effort: record.effort,
      timeoutSec,
      ...callbacks,
    });
    record.turnId = undefined;
    const verification = await runVerifyWithAutoHeal(args, callbacks);
    return { turnResult, ...verification };
  } finally {
    if (latestUsage) record.threadTotalTokens = latestUsage;
  }
}

async function runVerifyWithAutoHeal(
  args: VerifyOptions,
  callbacks: Pick<Parameters<CodexRpcClient["runTurn"]>[0], "onTurnStarted" | "onActivity" | "onTokenUsage">
): Promise<{
  verifyResult?: Awaited<ReturnType<typeof runVerifyCommands>>;
  autoHealCount: number;
  extraLog: string;
  healSummary?: string;
}> {
  const { record, verifyCmds } = args;
  if (verifyCmds.length === 0 || record.cancelRequested) {
    return { autoHealCount: 0, extraLog: "" };
  }

  const verifyActivity = { kind: "verify", detail: verifyCmds.join(" && ") } as const;
  record.currentActivity = verifyActivity;
  let verifyResult = await runVerifyCommands(verifyCmds, args.cwd);
  let autoHealCount = 0;
  let extraLog = "";
  let healSummary: string | undefined;

  if (!verifyResult.passed && args.autoHeal === 1 && record.sandbox !== "read-only" && !record.cancelRequested) {
    const { failureKind } = verifyResult;
    if (failureKind === "timeout" || failureKind === "spawn" || failureKind === "buffer" || failureKind === "env") {
      return {
        verifyResult,
        autoHealCount,
        extraLog: `[auto_heal_skipped] non-code verify failure (${failureKind}); skipping auto-heal.`,
      };
    }

    const firstHash = verifyResult.errorHash;
    const healPrompt = [
      `Verification command \`${verifyResult.command}\` failed (exit ${verifyResult.exitCode}).`,
      "Fix the failure directly and keep changes minimal:",
      verifyResult.excerpt,
    ].join("\n\n");

    record.currentActivity = { kind: "heal" };
    const healTurn = await rpcClient.runTurn({
      threadId: record.threadId,
      prompt: healPrompt,
      cwd: args.cwd,
      sandbox: record.sandbox,
      effort: downgradeHealEffort(record.effort),
      timeoutSec: args.timeoutSec,
      ...callbacks,
    });
    record.turnId = undefined;
    autoHealCount = 1;
    extraLog = `[auto_heal_1]\n${healTurn.rawLog}`;
    healSummary = healTurn.assistantText || healTurn.errorMessage;
    if (record.cancelRequested) return { verifyResult, autoHealCount, extraLog, healSummary };

    record.currentActivity = verifyActivity;
    const secondVerify = await runVerifyCommands(verifyCmds, args.cwd);
    if (secondVerify.errorHash && secondVerify.errorHash === firstHash) {
      extraLog += "\n[auto_heal_dedup] identical failure hash detected; stopping auto-heal.";
    }
    verifyResult = secondVerify;
  }

  return { verifyResult, autoHealCount, extraLog, healSummary };
}

function resolveCardStatus(
  cancelRequested: boolean | undefined,
  turnStatus: string,
  verifyPassed: boolean | undefined
): "cancelled" | "completed" | "failed" {
  if (cancelRequested) return "cancelled";
  if (verifyPassed !== undefined) return verifyPassed ? "completed" : "failed";
  return turnStatus === "completed" ? "completed" : "failed";
}

function shutdown(): void {
  rpcClient.close();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

const transport = new StdioServerTransport();
await server.connect(transport);
