import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeRunTitle } from "./dispatch-helpers.js";
import type { TelemetryEntry, TokenUsage } from "./types.js";

const DEFAULT_TELEMETRY_PATH = path.join(
  os.homedir(),
  ".gemini",
  "config",
  "codex-bridge-telemetry.jsonl"
);

function isTokenUsage(usage: TokenUsage | null): usage is TokenUsage {
  return Boolean(usage && typeof usage === "object" && !Array.isArray(usage) &&
    [usage.inputTokens, usage.cachedInputTokens, usage.outputTokens, usage.totalTokens].every(Number.isFinite) &&
    (usage.reasoningOutputTokens === undefined || Number.isFinite(usage.reasoningOutputTokens)));
}

/** Appends local JSONL telemetry and computes 24h usage pacing metrics. */
export class TelemetryStore {
  readonly filePath: string;

  constructor(filePath: string = DEFAULT_TELEMETRY_PATH) {
    this.filePath = filePath;
  }

  record(entry: TelemetryEntry): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const { task, resultSummary } = entry;
      fs.appendFileSync(this.filePath, `${JSON.stringify({
        ...entry,
        title: normalizeRunTitle(entry.title),
        task: task?.slice(0, 2000),
        resultSummary: resultSummary?.slice(0, 2000),
      })}\n`, "utf8");
    } catch {
      // Telemetry failures must never break task execution.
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
      items: entries.reverse().sort((a, b) => b.ts - a.ts).slice(start, start + size),
      total: entries.length,
      completedCount: entries.filter((entry) => entry.status === "completed").length,
      hasMore: start + size < entries.length,
    };
  }

  private readEntries(): TelemetryEntry[] {
    try {
      const entries: TelemetryEntry[] = [];
      for (const line of fs.readFileSync(this.filePath, "utf8").split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const entry = JSON.parse(line) as Partial<TelemetryEntry> | null;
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
      return entries;
    } catch {
      return [];
    }
  }

  /**
   * Reads entries within the last `windowMs` (default 24h) and returns the
   * observed drop in `minRemainingPercent` (oldest - latest) if available.
   */
  getRollingConsumption(nowMs: number = Date.now(), windowMs: number = 24 * 60 * 60 * 1000): {
    runCount: number;
    percentDrop: number;
  } {
    if (!fs.existsSync(this.filePath)) {
      return { runCount: 0, percentDrop: 0 };
    }

    try {
      const lines = fs.readFileSync(this.filePath, "utf8").split(/\r?\n/).filter(Boolean);
      const cutoff = nowMs - windowMs;
      const recent: TelemetryEntry[] = [];

      for (const line of lines) {
        try {
          const parsed = JSON.parse(line) as TelemetryEntry;
          if (parsed.ts >= cutoff) {
            recent.push(parsed);
          }
        } catch {
          // Skip malformed lines.
        }
      }

      const withQuota = recent.filter((e) => typeof e.minRemainingPercent === "number");
      if (withQuota.length < 2) {
        return { runCount: recent.length, percentDrop: 0 };
      }

      const first = withQuota[0].minRemainingPercent!;
      const last = withQuota[withQuota.length - 1].minRemainingPercent!;
      return {
        runCount: recent.length,
        percentDrop: Math.max(0, first - last),
      };
    } catch {
      return { runCount: 0, percentDrop: 0 };
    }
  }
}
