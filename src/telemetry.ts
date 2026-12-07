import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeRunTitle } from "./dispatch-helpers.js";
import type { TelemetryEntry, TokenUsage } from "./types.js";

const HOUR_MS = 60 * 60 * 1000;
const RETENTION_MS = 7 * 24 * HOUR_MS;

interface TelemetrySnapshot {
  mtimeMs: number;
  size: number;
  rows: { line: string; ts?: number }[];
  entries: TelemetryEntry[];
}

function isTokenUsage(usage: TokenUsage | null): usage is TokenUsage {
  return Boolean(usage && typeof usage === "object" && !Array.isArray(usage) &&
    [usage.inputTokens, usage.cachedInputTokens, usage.outputTokens, usage.totalTokens].every(Number.isFinite) &&
    (usage.reasoningOutputTokens === undefined || Number.isFinite(usage.reasoningOutputTokens)));
}

/** Appends local JSONL telemetry and computes 24h usage pacing metrics. */
export class TelemetryStore {
  readonly filePath: string;
  private readonly legacyPath?: string;
  private readonly archiveDir: string;
  private lastArchiveCheckMs?: number;
  private cache?: TelemetrySnapshot;

  constructor(filePath?: string) {
    const configDir = path.join(os.homedir(), ".gemini", "config");
    this.filePath = filePath ?? path.join(configDir, "codex-bridge-logs", "active", "telemetry.jsonl");
    if (filePath === undefined) this.legacyPath = path.join(configDir, "codex-bridge-telemetry.jsonl");
    const parent = path.dirname(this.filePath);
    this.archiveDir = path.join(path.basename(parent) === "active" ? path.dirname(parent) : parent, "archive");
  }

  record(entry: TelemetryEntry): void {
    try {
      this.migrateLegacy();
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const { task, resultSummary } = entry;
      fs.appendFileSync(this.filePath, `${JSON.stringify({
        ...entry,
        title: normalizeRunTitle(entry.title),
        task: task?.slice(0, 2000),
        resultSummary: resultSummary?.slice(0, 2000),
      })}\n`, "utf8");
      this.cache = undefined;
    } catch {
      // Telemetry failures must never break task execution.
    }
    this.maybeArchiveOldEntries();
  }

  /** Moves expired rows into UTC monthly archives and atomically replaces the active file. */
  archiveOldEntries(nowMs = Date.now(), retentionMs = RETENTION_MS): number {
    try {
      const migrated = this.migrateLegacy(nowMs - retentionMs);
      if (migrated !== undefined) return migrated;
      const snapshot = this.readSnapshot(this.filePath);
      return snapshot ? this.archiveSnapshot(snapshot, nowMs - retentionMs) : 0;
    } catch {
      // Retention is best effort and must not interrupt telemetry readers or writers.
      return 0;
    }
  }

  private maybeArchiveOldEntries(): void {
    const nowMs = Date.now();
    if (this.lastArchiveCheckMs !== undefined && nowMs - this.lastArchiveCheckMs < HOUR_MS) return;
    this.lastArchiveCheckMs = nowMs;
    this.archiveOldEntries(nowMs);
  }

  private migrateLegacy(cutoff = Date.now() - RETENTION_MS): number | undefined {
    if (!this.legacyPath || fs.existsSync(this.filePath)) return undefined;
    const legacy = this.readSnapshot(this.legacyPath);
    return legacy ? this.archiveSnapshot(legacy, cutoff, true) : undefined;
  }

  private archiveSnapshot(snapshot: TelemetrySnapshot, cutoff: number, migrating = false): number {
    const active: string[] = [];
    const monthly = new Map<string, string[]>();
    let count = 0;
    for (const { line, ts } of snapshot.rows) {
      if (ts === undefined || ts >= cutoff) {
        active.push(line);
        continue;
      }
      const month = new Date(ts).toISOString().slice(0, 7);
      const lines = monthly.get(month) ?? [];
      lines.push(line);
      monthly.set(month, lines);
      count++;
    }
    if (count === 0 && !migrating) return 0;

    const temp = `${this.filePath}.${randomUUID()}.tmp`;
    const appended: { file: string; size: number; end: number }[] = [];
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(temp, active.length ? `${active.join("\n")}\n` : "", { flag: "wx" });
      if (count > 0) fs.mkdirSync(this.archiveDir, { recursive: true });
      for (const [month, lines] of monthly) {
        const file = path.join(this.archiveDir, `telemetry-${month}.jsonl`);
        const fd = fs.openSync(file, "a+");
        try {
          const { size } = fs.fstatSync(fd);
          const tail = Buffer.alloc(1, 10);
          if (size > 0) fs.readSync(fd, tail, 0, 1, size - 1);
          const data = `${tail[0] === 10 ? "" : "\n"}${lines.join("\n")}\n`;
          appended.push({ file, size, end: size + Buffer.byteLength(data) });
          fs.appendFileSync(fd, data, "utf8");
        } finally {
          fs.closeSync(fd);
        }
      }
      const current = fs.statSync(this.filePath, { throwIfNoEntry: false });
      if (migrating ? current !== undefined :
        current?.mtimeMs !== snapshot.mtimeMs || current.size !== snapshot.size) {
        throw new Error("Active telemetry changed during archiving");
      }
      fs.renameSync(temp, this.filePath);
      this.cache = undefined;
      return count;
    } catch (error) {
      // Keep the active file authoritative if publishing its replacement fails.
      for (const { file, size, end } of appended) {
        try {
          const currentSize = fs.statSync(file).size;
          if (currentSize > size && currentSize <= end) fs.truncateSync(file, size);
        } catch { /* Best-effort rollback. */ }
      }
      throw error;
    } finally {
      try { fs.unlinkSync(temp); } catch { /* Already renamed or unavailable. */ }
    }
  }

  getRecentEntries(limit = 15): TelemetryEntry[] {
    if (!Number.isFinite(limit) || limit < 1) return [];
    return this.getEntriesPage(0, Math.trunc(limit)).items;
  }

  getEntriesPage(offset = 0, limit = 15): {
    items: TelemetryEntry[];
    total: number;
    completedCount: number;
    hasMore: boolean;
  } {
    const start = Number.isFinite(offset) ? Math.max(0, Math.trunc(offset)) : 0;
    const size = Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : 15;
    const entries = this.readEntries();
    return {
      items: structuredClone(entries.slice().reverse().sort((a, b) => b.ts - a.ts).slice(start, start + size)),
      total: entries.length,
      completedCount: entries.filter((entry) => entry.status === "completed").length,
      hasMore: start + size < entries.length,
    };
  }

  private readEntries(): TelemetryEntry[] {
    this.maybeArchiveOldEntries();
    try {
      return this.readSnapshot(this.filePath)?.entries ?? [];
    } catch {
      return [];
    }
  }

  private readSnapshot(filePath: string): TelemetrySnapshot | undefined {
    const stat = fs.statSync(filePath, { throwIfNoEntry: false });
    if (!stat) {
      if (filePath === this.filePath) this.cache = undefined;
      return undefined;
    }
    const { mtimeMs, size } = stat;
    if (filePath === this.filePath && this.cache?.mtimeMs === mtimeMs && this.cache.size === size) {
      return this.cache;
    }

    const rows: TelemetrySnapshot["rows"] = [];
    const entries: TelemetryEntry[] = [];
    for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
      if (!line.trim()) continue;
      const row: TelemetrySnapshot["rows"][number] = { line };
      rows.push(row);
      try {
        const entry = JSON.parse(line) as Partial<TelemetryEntry> | null;
        if (typeof entry?.ts === "number" && Number.isFinite(new Date(entry.ts).getTime())) row.ts = entry.ts;
        if (
          entry &&
          typeof entry.ts === "number" && Number.isFinite(entry.ts) &&
          (entry.event === "dispatch" || entry.event === "whip" || entry.event === "circuit_open") &&
          (entry.effort === "low" || entry.effort === "medium" || entry.effort === "high" || entry.effort === "ultra") &&
          (entry.sandbox === "read-only" || entry.sandbox === "workspace-write" || entry.sandbox === "full-access") &&
          typeof entry.status === "string" &&
          typeof entry.durationMs === "number" && Number.isFinite(entry.durationMs) &&
          typeof entry.autoHealCount === "number" && Number.isFinite(entry.autoHealCount) &&
          (entry.minRemainingPercent === null ||
            (typeof entry.minRemainingPercent === "number" && Number.isFinite(entry.minRemainingPercent))) &&
          (entry.threadId === undefined || typeof entry.threadId === "string") &&
          (entry.jobId === undefined || typeof entry.jobId === "string") &&
          (entry.model == null || typeof entry.model === "string") &&
          (entry.task === undefined || typeof entry.task === "string") &&
          (entry.title === undefined || typeof entry.title === "string") &&
          (entry.resultSummary === undefined || typeof entry.resultSummary === "string") &&
          (entry.verifyPassed == null || typeof entry.verifyPassed === "boolean") &&
          (entry.tokenUsage === undefined || isTokenUsage(entry.tokenUsage)) &&
          (entry.artifacts === undefined || (entry.artifacts &&
            typeof entry.artifacts === "object" && !Array.isArray(entry.artifacts) &&
            [entry.artifacts.diff, entry.artifacts.verifyLog, entry.artifacts.codexLog]
              .every((value) => value == null || typeof value === "string")))
        ) {
          entries.push(entry as TelemetryEntry);
        }
      } catch {
        // Skip malformed or partially written lines.
      }
    }
    const snapshot = { mtimeMs, size, rows, entries };
    if (filePath === this.filePath) this.cache = snapshot;
    return snapshot;
  }

  /**
   * Reads entries within the last `windowMs` (default 24h) and returns the
   * observed drop in `minRemainingPercent` (oldest - latest) if available.
   */
  getRollingConsumption(nowMs: number = Date.now(), windowMs: number = 24 * 60 * 60 * 1000): {
    runCount: number;
    percentDrop: number;
  } {
    const cutoff = nowMs - windowMs;
    const recent = this.readEntries().filter((entry) => entry.ts >= cutoff);
    const withQuota = recent.filter((entry) => entry.minRemainingPercent !== null);
    if (withQuota.length < 2) return { runCount: recent.length, percentDrop: 0 };

    const first = withQuota[0].minRemainingPercent!;
    const last = withQuota[withQuota.length - 1].minRemainingPercent!;
    return { runCount: recent.length, percentDrop: Math.max(0, first - last) };
  }
}
