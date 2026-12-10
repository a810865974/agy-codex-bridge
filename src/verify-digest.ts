import { exec, execFile, type ExecFileException } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DispatchMode } from "./settings.js";
import type { GuardLevel, L0DigestCard, VerifyResult } from "./types.js";

const L0_MAX_CHARS = 3000;
const VERIFY_EXCERPT_MAX_CHARS = 800;
const SHELL_INVOCATION_ERROR = /\bMissing script:|is not recognized as (?:an internal or external command|the name of a cmdlet)|\bcommand not found\b|The syntax of the command is incorrect|was unexpected at this time/i;
const POWERSHELL_SYNTAX = /\$env:|\$LASTEXITCODE|\bGet-Content\b|\bSelect-Object\b|;/i;
const CODEX_LOG_HEADER = /^\[[a-z][\w:-]*\](?:\s|$)/i;
const DIAGNOSTIC_LOCATION = /\S+\.[a-zA-Z0-9]+:\d+|\(\d+,\d+\)|\bTS\d{4}\b/;
const DIAGNOSTIC_MARKER = /(?:^|\s)(?:FAIL|ERROR|AssertionError|TypeError|SyntaxError|ReferenceError|not ok\b|✖|×)/i;

/** Strips ANSI escape sequences and carriage-return progress overwrites. */
export function stripAnsiAndProgress(text: string): string {
  const withoutAnsi = text.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, "");
  return withoutAnsi
    .split(/\r?\n/)
    .map((line) => {
      const segments = line.split("\r");
      return segments[segments.length - 1] ?? "";
    })
    .join("\n");
}

/** Compacts failure output around the first diagnostic and its following context. */
export function formatFailureExcerpt(rawOutput: string): string {
  const clean = stripAnsiAndProgress(rawOutput).trim();
  if (!clean) return "(no output)";

  const groups: { line: string; count: number }[] = [];
  for (const line of clean.split("\n")) {
    const previous = groups.at(-1);
    if (previous?.line === line) previous.count++;
    else groups.push({ line, count: 1 });
  }
  const lines = groups
    .filter(({ line }) => line.trim().length > 0)
    .map(({ line, count }) => count === 1 ? line : `${line} (x${count})`);

  let selected = lines;
  if (lines.length > 20) {
    const diagnosticStart = lines.findIndex((line) => DIAGNOSTIC_LOCATION.test(line) || DIAGNOSTIC_MARKER.test(line));
    const ranges = [[0, 3], [lines.length - 5, lines.length]];
    if (diagnosticStart !== -1) ranges.push([diagnosticStart, diagnosticStart + 10]);
    ranges.sort(([a], [b]) => a - b);

    selected = [];
    let end = 0;
    for (const [start, stop] of ranges) {
      if (start > end) selected.push(`... (${start - end} lines omitted) ...`);
      selected.push(...lines.slice(Math.max(start, end), stop));
      end = Math.max(end, stop);
    }
  }

  const excerpt = selected.join("\n");
  if (excerpt.length <= VERIFY_EXCERPT_MAX_CHARS) return excerpt;

  // Budget space for every selected line so long preambles cannot hide the diagnostic or tail.
  const lineBudget = Math.floor((VERIFY_EXCERPT_MAX_CHARS + 1) / selected.length) - 1;
  return selected.map((line) => compactText(line, lineBudget)).join("\n");
}

/** Computes a normalized SHA-256 hash of a failure excerpt for auto-heal deduplication. */
export function computeErrorHash(excerpt: string): string {
  const normalized = excerpt
    .replace(/\d+ms|\d+\.\d+s/g, "<time>")
    .replace(/line \d+/gi, "line <n>")
    .trim();
  return crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

/** Runs `verify_cmd` locally with zero model tokens. */
export function runVerifyCommand(command: string, cwd: string, timeoutSec = 120): Promise<VerifyResult> {
  const startedAt = Date.now();
  return new Promise((resolve) => {
    const options = { cwd, timeout: timeoutSec * 1000, maxBuffer: 5 * 1024 * 1024, windowsHide: true };
    const complete = (error: ExecFileException | null, stdout: string, stderr: string) => {
      const durationMs = Date.now() - startedAt;
      const fullOutput = stripAnsiAndProgress(`${stdout ?? ""}\n${stderr ?? ""}`).trim();
      const passed = !error;
      const code = error?.code;
      let failureKind: VerifyResult["failureKind"];
      if (error) {
        if (error.killed) failureKind = "timeout";
        else if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") failureKind = "buffer";
        else if (typeof code === "string") failureKind = "spawn";
        else failureKind = SHELL_INVOCATION_ERROR.test(fullOutput) ? "env" : "exit";
      }
      const exitCode = typeof code === "number" ? code : passed ? 0 : 1;
      const excerpt = passed ? `PASS (${(durationMs / 1000).toFixed(1)}s)` : formatFailureExcerpt(fullOutput);

      resolve({
        command,
        passed,
        ...(failureKind && { failureKind }),
        exitCode,
        durationMs,
        excerpt,
        fullOutput,
        errorHash: passed ? null : computeErrorHash(excerpt),
      });
    };
    if (process.platform === "win32" && POWERSHELL_SYNTAX.test(command)) {
      execFile("powershell.exe", ["-NoProfile", "-Command", command], options, complete);
    } else {
      exec(command, options, complete);
    }
  });
}

/** Runs each command in order with its own timeout and keeps the first failure's diagnostics. */
export async function runVerifyCommands(commands: string[], cwd: string, timeoutSec = 120): Promise<VerifyResult> {
  if (commands.length === 1) return runVerifyCommand(commands[0], cwd, timeoutSec);

  const startedAt = Date.now();
  const outputs: string[] = [];
  for (const command of commands) {
    const result = await runVerifyCommand(command, cwd, timeoutSec);
    outputs.push(result.fullOutput ? `$ ${command}\n${result.fullOutput}` : `$ ${command}`);
    if (!result.passed) {
      return { ...result, durationMs: Date.now() - startedAt, fullOutput: outputs.join("\n\n") };
    }
  }

  const durationMs = Date.now() - startedAt;
  return {
    command: commands.join(" && "),
    passed: true,
    exitCode: 0,
    durationMs,
    excerpt: `PASS (${(durationMs / 1000).toFixed(1)}s)`,
    fullOutput: outputs.join("\n\n"),
    errorHash: null,
  };
}

export function compactCodexLog(raw: string): string {
  const lines = raw.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").split("\n");
  const trailingNewline = lines.at(-1) === "";
  if (trailingNewline) lines.pop();
  const compacted: string[] = [];
  let start = 0;
  for (let i = 0; i <= lines.length; i++) {
    if (i < lines.length && !CODEX_LOG_HEADER.test(lines[i])) continue;
    const length = i - start;
    if (length > 200) {
      compacted.push(...lines.slice(start, start + 80), `... (${length - 120} lines omitted) ...`, ...lines.slice(i - 40, i));
    } else {
      compacted.push(...lines.slice(start, i));
    }
    if (i < lines.length) compacted.push(lines[i]);
    start = i + 1;
  }
  if (trailingNewline) compacted.push("");
  return compacted.join("\n");
}

/** Writes diff, verification, and compact Codex logs for on-demand `read_file`. */
export function writeArtifacts(
  cwd: string,
  threadId: string,
  round: number,
  data: { patchText?: string; verifyLog?: string; codexLog?: string }
): { diffPath?: string; verifyLogPath?: string; codexLogPath?: string } {
  const dir = path.join(cwd, ".codex-runs", "active", sanitizeId(threadId));
  fs.mkdirSync(dir, { recursive: true });

  const artifacts: { diffPath?: string; verifyLogPath?: string; codexLogPath?: string } = {};

  if (data.patchText) {
    const diffPath = path.join(dir, `r${round}.delta.patch`);
    fs.writeFileSync(diffPath, data.patchText, "utf8");
    artifacts.diffPath = diffPath;
  }
  if (data.verifyLog) {
    const verifyLogPath = path.join(dir, `r${round}.verify.log`);
    fs.writeFileSync(verifyLogPath, data.verifyLog, "utf8");
    artifacts.verifyLogPath = verifyLogPath;
  }
  if (data.codexLog) {
    const codexLogPath = path.join(dir, `r${round}.codex.log`);
    fs.writeFileSync(codexLogPath, compactCodexLog(data.codexLog), "utf8");
    artifacts.codexLogPath = codexLogPath;
  }

  return artifacts;
}

/** Moves expired run directories out of active storage, including legacy runs. */
export function archiveOldArtifacts(
  cwd: string,
  activeIds?: ReadonlySet<string>,
  nowMs = Date.now(),
  retentionMs = 7 * 24 * 60 * 60 * 1000
): number {
  const root = path.join(cwd, ".codex-runs");
  const archive = path.join(root, "archive");
  const nameKey = (name: string) => process.platform === "win32" ? name.toLowerCase() : name;
  const protectedNames = new Set(Array.from(activeIds ?? [], (id) => nameKey(sanitizeId(id))));
  const cutoff = nowMs - retentionMs;
  let count = 0;

  for (const parent of [path.join(root, "active"), root]) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(parent, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const name = nameKey(entry.name);
      if (!entry.isDirectory() || name === "worktrees" || protectedNames.has(name) ||
        (parent === root && (name === "active" || name === "archive"))) continue;

      const source = path.join(parent, entry.name);
      try {
        if (fs.statSync(source).mtimeMs >= cutoff) continue;
        fs.mkdirSync(archive, { recursive: true });
        let destination = path.join(archive, entry.name);
        while (fs.lstatSync(destination, { throwIfNoEntry: false })) {
          destination = path.join(archive, `${entry.name}-${crypto.randomUUID()}`);
        }
        fs.renameSync(source, destination);
        count++;
      } catch {
        // A missing or locked run can be skipped and retried on a later sweep.
      }
    }
  }
  return count;
}

export function formatPolicyDirective(policy: DispatchMode, guardLevel: GuardLevel): string {
  const prefix = `[directive] policy=${policy} |`;
  if (guardLevel === "RED") {
    return `${prefix} guard=RED. Edit directly in Antigravity. Do not dispatch or retry Codex writes.`;
  }

  switch (policy) {
    case "all_code":
      return `${prefix} MUST delegate ALL code/test edits via codex_dispatch; direct code edits are FORBIDDEN.`;
    case "auto":
      return `${prefix} Edit small routine changes directly; ${guardLevel === "YELLOW" ? "delegate only heavy coding" : "delegate large mechanical edits (low) and complex edits (high)"}; apply all three escalation rules.`;
    case "review_only":
      return `${prefix} Edit directly in Antigravity. MUST dispatch a read-only review after non-trivial changes.`;
    case "off":
      return `${prefix} Edit directly in Antigravity. Skip automatic Codex dispatches and reviews.`;
  }
}

/** Formats the L0 digest card returned to Antigravity, strictly capped at `<= 3000` chars. */
export function formatL0Card(card: L0DigestCard): string {
  const lines: string[] = [
    `[codex] status=${card.status} | round=${card.round}/${card.maxRounds} | thread=${card.threadId} | duration=${card.durationSec}s`,
    card.quotaHeader,
    card.directive,
  ];

  if (card.note) {
    lines.push(`[note] ${card.note}`);
  }

  const summaryCap = card.status === "completed" && card.verify?.passed === true
    ? 300
    : card.sandbox === "read-only" ? 1200 : 700;
  lines.push("[summary]", compactText(card.summary.trim() || "(no summary)", summaryCap));

  if (card.changes) {
    lines.push(`[changes: ${card.changesLabel}]`);
    const statLines = card.changes.numstatLines.slice(0, 20);
    if (statLines.length > 0) {
      lines.push(...statLines);
      if (card.changes.numstatLines.length > 20) {
        lines.push(`... (+${card.changes.numstatLines.length - 20} more files)`);
      }
    } else {
      lines.push("(no file changes)");
    }
    if (card.changes.filteredSummary.length > 0) {
      lines.push(`(filtered: ${card.changes.filteredSummary.slice(0, 5).join(", ")})`);
    }
  }

  if (card.verify) {
    lines.push(`[verify] \`${card.verify.command}\` -> ${card.verify.passed ? card.verify.excerpt : `FAIL (exit ${card.verify.exitCode})`} [auto_heal=${card.autoHealCount}]`);
    if (!card.verify.passed) {
      lines.push(card.verify.excerpt);
    }
  }

  const artifactLines: string[] = [];
  if (card.artifacts.diffPath) artifactLines.push(`diff: ${card.artifacts.diffPath}`);
  if (card.artifacts.verifyLogPath) artifactLines.push(`verify: ${card.artifacts.verifyLogPath}`);
  if (card.artifacts.codexLogPath) artifactLines.push(`log: ${card.artifacts.codexLogPath}`);
  if (artifactLines.length > 0) {
    lines.push("[artifacts]", ...artifactLines);
  }

  if (card.takeoverCommand) {
    lines.push(`[takeover] ${card.takeoverCommand}`);
  }

  const full = lines.join("\n");
  if (full.length <= L0_MAX_CHARS) {
    return full;
  }

  return `${full.slice(0, L0_MAX_CHARS - 20)}\n...(L0 card capped)`;
}

function compactText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars - 14)}...(truncated)`;
}

function sanitizeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, "_");
}
