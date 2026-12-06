import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TelemetryEntry } from "./types.js";

const DEFAULT_TELEMETRY_PATH = path.join(
  os.homedir(),
  ".gemini",
  "config",
  "codex-bridge-telemetry.jsonl"
);

/** Appends local JSONL telemetry and computes 24h usage pacing metrics. */
export class TelemetryStore {
  readonly filePath: string;

  constructor(filePath: string = DEFAULT_TELEMETRY_PATH) {
    this.filePath = filePath;
  }

  record(entry: TelemetryEntry): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, "utf8");
    } catch {
      // Telemetry failures must never break task execution.
    }
  }

  getRecentEntries(limit = 15): TelemetryEntry[] {
    if (!Number.isFinite(limit) || limit < 1) return [];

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
            (entry.threadId === undefined || typeof entry.threadId === "string")
          ) {
            entries.push(entry as TelemetryEntry);
          }
        } catch {
          // Skip malformed or partially written lines.
        }
      }
      return entries.reverse().sort((a, b) => b.ts - a.ts).slice(0, limit);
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
