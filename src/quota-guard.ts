import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type {
  DispatchInput,
  EffortLevel,
  GuardDecision,
  GuardLevel,
  NormalizedWindow,
  QuotaSnapshot,
  RateLimitBucket,
  RateLimitsPayload,
  RateLimitWindow,
  WhipInput,
} from "./types.js";
import type { TelemetryStore } from "./telemetry.js";

export interface RateLimitReader {
  readRateLimits(): Promise<RateLimitsPayload>;
}

const DEFAULT_CACHE_TTL_MS = 20_000;
const cooldownSchema = z.object({
  resetsAt: z.number().finite(),
  reason: z.string().min(1),
  fetchedAt: z.number().finite(),
  windows: z.array(z.object({
    slot: z.enum(["primary", "secondary"]),
    label: z.string(),
    usedPercent: z.number().finite(),
    remainingPercent: z.number().finite(),
    windowDurationMins: z.number().finite(),
    resetsAt: z.number().finite(),
  })),
  ordinaryUsageAllowed: z.boolean().default(false),
  spendControlReached: z.boolean().default(false),
  rateLimitReachedType: z.string().nullable().default(null),
  resetCreditsAvailable: z.number().finite().default(0),
  planType: z.string().nullable().default(null),
  pacingWarning: z.string().nullable().default(null),
});
type Cooldown = z.infer<typeof cooldownSchema>;

export const YELLOW_WORKTREE_BLOCK_REASON = "Quota guard is YELLOW: parallel worktree dispatch is paused (run serially).";

/**
 * Window-agnostic quota monitor and 4-state circuit breaker.
 * Adapts to both single-weekly-window accounts (`primary: 10080, secondary: null`)
 * and dual-window accounts (`300 + 10080`).
 */
export class QuotaGuard {
  private readonly reader: RateLimitReader;
  private readonly telemetry?: TelemetryStore;
  private readonly cacheTtlMs: number;
  private readonly errorRetryTtlMs: number;
  private cached: { snapshot: QuotaSnapshot; expiresAt: number; sequence: number; resetsAt?: number } | null = null;
  private inFlight: Promise<QuotaSnapshot> | null = null;
  private refreshSequence = 0;

  constructor(
    reader: RateLimitReader,
    telemetry?: TelemetryStore,
    cacheTtlMs: number = DEFAULT_CACHE_TTL_MS,
    errorRetryTtlMs: number = Math.min(5_000, Math.floor(cacheTtlMs / 4)),
    private readonly cooldownPath: string = process.env.CODEX_BRIDGE_COOLDOWN_PATH ??
      path.join(os.homedir(), ".gemini", "config", "codex-bridge-cooldown.json")
  ) {
    this.reader = reader;
    this.telemetry = telemetry;
    this.cacheTtlMs = cacheTtlMs;
    this.errorRetryTtlMs = errorRetryTtlMs;
  }

  /** Fetches (or returns cached) normalized quota snapshot without spending model tokens. */
  async getSnapshot(forceRefresh = false): Promise<QuotaSnapshot> {
    const now = Date.now();
    const cooldown = this.readCooldown(now);
    if (!forceRefresh) {
      if (cooldown) return this.cooldownSnapshot(cooldown);
      if (this.cached && now < this.cached.expiresAt) {
        return this.cached.snapshot;
      }
      if (this.inFlight) {
        return this.inFlight;
      }
    }

    const refresh = this.refreshSnapshot(now, ++this.refreshSequence).finally(() => {
      if (this.inFlight === refresh) {
        this.inFlight = null;
      }
    });
    this.inFlight = refresh;
    return refresh;
  }

  private readCooldown(now: number): Cooldown | undefined {
    try {
      const cooldown = cooldownSchema.parse(JSON.parse(fs.readFileSync(this.cooldownPath, "utf8")));
      if (cooldown.resetsAt * 1000 > now) return cooldown;
      this.clearCooldown();
    } catch {
      // Missing, invalid, or unreadable cooldowns use the live quota check.
    }
  }

  private cooldownSnapshot(cooldown: Cooldown): QuotaSnapshot {
    const { resetsAt, reason, ...snapshot } = cooldown;
    return { ...snapshot, level: "RED" };
  }

  private clearCooldown(): void {
    try {
      fs.rmSync(this.cooldownPath, { force: true });
    } catch {
      // A store failure must not prevent a live quota check.
    }
  }

  private writeCooldown(cooldown: Cooldown): void {
    const tempPath = `${this.cooldownPath}.${randomUUID()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.cooldownPath), { recursive: true });
      fs.writeFileSync(tempPath, JSON.stringify(cooldown), "utf8");
      fs.renameSync(tempPath, this.cooldownPath);
    } catch {
      // The in-memory guard still works when the store is unavailable.
    } finally {
      try { fs.rmSync(tempPath, { force: true }); } catch { /* Best-effort cleanup. */ }
    }
  }

  private async refreshSnapshot(now: number, sequence: number): Promise<QuotaSnapshot> {
    let snapshot: QuotaSnapshot;
    let cooldown: Cooldown | undefined;
    let fresh = false;
    let expiresAt = now + this.cacheTtlMs;
    try {
      const payload = await this.reader.readRateLimits();
      snapshot = this.normalizePayload(payload, now);
      fresh = true;
    } catch (err) {
      const failedAt = Date.now();
      const error = err instanceof Error ? err.message : String(err);
      const previous = this.cached?.snapshot;
      expiresAt = failedAt + this.errorRetryTtlMs;
      cooldown = this.readCooldown(failedAt);
      if (cooldown) {
        snapshot = { ...this.cooldownSnapshot(cooldown), error };
      } else if (previous?.level === "RED" && this.cached?.resetsAt === undefined &&
        failedAt - previous.fetchedAt < 2 * this.cacheTtlMs) {
        snapshot = { ...previous, error };
        expiresAt = Math.min(expiresAt, previous.fetchedAt + 2 * this.cacheTtlMs);
      } else {
        snapshot = {
          fetchedAt: failedAt,
          level: "UNKNOWN",
          windows: [],
          ordinaryUsageAllowed: true,
          spendControlReached: false,
          rateLimitReachedType: null,
          resetCreditsAvailable: 0,
          planType: null,
          pacingWarning: null,
          error,
        };
      }
    }

    if (this.cached && this.cached.sequence > sequence) {
      return this.cached.snapshot;
    }
    if (fresh) {
      const checkedAt = Date.now();
      cooldown = redCooldown(snapshot, checkedAt);
      if (cooldown) this.writeCooldown(cooldown);
      else if (snapshot.level !== "RED") this.clearCooldown();
      else cooldown = this.readCooldown(checkedAt);
    }
    const resetsAt = cooldown?.resetsAt;
    if (resetsAt !== undefined) expiresAt = Math.min(expiresAt, resetsAt * 1000);
    this.cached = { snapshot, expiresAt, sequence, resetsAt };
    return snapshot;
  }

  /** Evaluates whether a new `codex_dispatch` is allowed and what constraints apply. */
  async evaluateDispatch(input: DispatchInput, activeWorktreeCount: number): Promise<{
    snapshot: QuotaSnapshot;
    decision: GuardDecision;
  }> {
    const snapshot = await this.getSnapshot(false);
    const requestedEffort = input.effort ?? "medium";
    const sandbox = input.sandbox ?? "workspace-write";

    if (snapshot.level === "RED") {
      return {
        snapshot,
        decision: {
          allowed: false,
          level: "RED",
          effectiveEffort: requestedEffort,
          maxWhips: 0,
          allowParallelWorktree: false,
          reason: "Quota circuit is RED. Dispatch blocked to protect remaining Codex allowance.",
        },
      };
    }

    if (snapshot.level === "YELLOW") {
      const downgraded = downgradeEffort(requestedEffort);
      const parallelBlocked = Boolean(input.worktree) && activeWorktreeCount >= 1;
      if (parallelBlocked) {
        return {
          snapshot,
          decision: {
            allowed: false,
            level: "YELLOW",
            effectiveEffort: downgraded,
            downgradedFrom: downgraded !== requestedEffort ? requestedEffort : undefined,
            maxWhips: 1,
            allowParallelWorktree: false,
            reason: YELLOW_WORKTREE_BLOCK_REASON,
          },
        };
      }
      return {
        snapshot,
        decision: {
          allowed: true,
          level: "YELLOW",
          effectiveEffort: downgraded,
          downgradedFrom: downgraded !== requestedEffort ? requestedEffort : undefined,
          maxWhips: 1,
          allowParallelWorktree: false,
        },
      };
    }

    return {
      snapshot,
      decision: {
        allowed: true,
        level: snapshot.level,
        effectiveEffort: requestedEffort,
        maxWhips: snapshot.level === "GREEN" ? 3 : 2,
        allowParallelWorktree: sandbox !== "read-only" ? activeWorktreeCount < 3 : true,
      },
    };
  }

  /** Evaluates whether a `codex_whip` rework round is allowed. */
  async evaluateWhip(
    input: WhipInput,
    currentRound: number,
    maxWhipsForJob: number,
    sandbox: "read-only" | "workspace-write" | "full-access"
  ): Promise<{ snapshot: QuotaSnapshot; decision: GuardDecision }> {
    const snapshot = await this.getSnapshot(false);
    const requestedEffort = input.effort ?? "medium";

    const maxWhips = snapshot.level === "YELLOW" ? Math.min(1, maxWhipsForJob) : maxWhipsForJob;
    if (currentRound > maxWhips) {
      return {
        snapshot,
        decision: {
          allowed: false,
          level: snapshot.level,
          effectiveEffort: requestedEffort,
          maxWhips,
          allowParallelWorktree: false,
          reason: `Max whip rounds (${maxWhips}) reached for thread ${input.thread_id}.`,
        },
      };
    }

    if (snapshot.level === "RED") {
      const allowReadOnlyForce = Boolean(input.force) && sandbox === "read-only";
      if (!allowReadOnlyForce) {
        return {
          snapshot,
          decision: {
            allowed: false,
            level: "RED",
            effectiveEffort: requestedEffort,
            maxWhips: 0,
            allowParallelWorktree: false,
            reason: "Quota circuit is RED. Rework blocked (only read-only with force=true is permitted).",
          },
        };
      }
    }

    if (snapshot.level === "YELLOW") {
      const downgraded = downgradeEffort(requestedEffort);
      return {
        snapshot,
        decision: {
          allowed: true,
          level: "YELLOW",
          effectiveEffort: downgraded,
          downgradedFrom: downgraded !== requestedEffort ? requestedEffort : undefined,
          maxWhips: 1,
          allowParallelWorktree: false,
        },
      };
    }

    return {
      snapshot,
      decision: {
        allowed: true,
        level: snapshot.level,
        effectiveEffort: requestedEffort,
        maxWhips: maxWhipsForJob,
        allowParallelWorktree: true,
      },
    };
  }

  /** Formats the 1-line `[quota]` header embedded in every L0 digest card. */
  formatHeader(snapshot: QuotaSnapshot, decision?: GuardDecision): string {
    if (snapshot.level === "UNKNOWN") {
      return `[quota] unavailable (${snapshot.error ?? "rpc error"}) | guard=UNKNOWN`;
    }

    const parts = snapshot.windows.map((w) => {
      const resetStr = formatResetTime(w.resetsAt);
      return `${w.label}=${w.remainingPercent}% (reset ${resetStr})`;
    });
    const windowSummary = parts.length > 0 ? parts.join(" | ") : "no-window";
    const downgradeNote = decision?.downgradedFrom
      ? ` [effort ${decision.downgradedFrom}->${decision.effectiveEffort}]`
      : "";
    const pacingNote = snapshot.pacingWarning ? ` [${snapshot.pacingWarning}]` : "";
    return `[quota] ${windowSummary} | guard=${snapshot.level}${downgradeNote}${pacingNote}`;
  }

  private normalizePayload(payload: RateLimitsPayload, nowMs: number): QuotaSnapshot {
    const bucket: RateLimitBucket | null =
      payload.rateLimits ?? payload.rateLimitsByLimitId?.codex ?? null;

    if (!bucket) {
      throw new Error("Missing rateLimits bucket in account/rateLimits/read response");
    }

    const windows: NormalizedWindow[] = [];
    if (bucket.primary) {
      windows.push(normalizeWindow("primary", bucket.primary));
    }
    if (bucket.secondary) {
      windows.push(normalizeWindow("secondary", bucket.secondary));
    }

    const ordinaryUsageAllowed = payload.ordinaryUsageAllowed ?? true;
    const spendControlReached = Boolean(bucket.spendControlReached);
    const rateLimitReachedType = bucket.rateLimitReachedType ?? null;
    const resetCreditsAvailable = payload.rateLimitResetCredits?.availableCount ?? 0;

    let pacingWarning: string | null = null;
    if (windows.length === 1 && windows[0].windowDurationMins >= 7200 && this.telemetry) {
      const consumption = this.telemetry.getRollingConsumption(nowMs);
      if (consumption.percentDrop >= 40) {
        pacingWarning = `24h-burn=${consumption.percentDrop}%`;
      }
    }

    const level = computeGuardLevel({
      windows,
      ordinaryUsageAllowed,
      spendControlReached,
      rateLimitReachedType,
      hasPacingWarning: Boolean(pacingWarning),
    });

    return {
      fetchedAt: nowMs,
      level,
      windows,
      ordinaryUsageAllowed,
      spendControlReached,
      rateLimitReachedType,
      resetCreditsAvailable,
      planType: bucket.planType ?? null,
      pacingWarning,
    };
  }
}

function normalizeWindow(slot: "primary" | "secondary", win: RateLimitWindow): NormalizedWindow {
  const remainingPercent = Math.max(0, 100 - win.usedPercent);
  return {
    slot,
    label: labelForWindow(win.windowDurationMins),
    usedPercent: win.usedPercent,
    remainingPercent,
    windowDurationMins: win.windowDurationMins,
    resetsAt: win.resetsAt,
  };
}

function labelForWindow(mins: number): string {
  if (mins <= 360) return `${Math.round(mins / 60)}h`;
  if (mins >= 7200) return "week";
  return `${mins}m`;
}

function isRedWindow(window: NormalizedWindow): boolean {
  return window.remainingPercent < (window.windowDurationMins <= 360 ? 15 : 10);
}

function redCooldown(snapshot: QuotaSnapshot, now: number): Cooldown | undefined {
  if (snapshot.level !== "RED") return;
  const futureWindows = snapshot.windows.filter((window) => window.resetsAt * 1000 > now);
  const limitingWindows = futureWindows.filter(isRedWindow);
  const reason = snapshot.rateLimitReachedType ||
    (snapshot.spendControlReached ? "spend_control" :
      snapshot.ordinaryUsageAllowed ? "low_remaining_quota" : "ordinary_usage_disabled");
  // Wait for all low windows to reset. For an account-wide signal, recheck at the next reset.
  const resetsAt = limitingWindows.length
    ? Math.max(...limitingWindows.map((window) => window.resetsAt))
    : reason === "low_remaining_quota" ? Infinity : Math.min(...futureWindows.map((window) => window.resetsAt));
  if (Number.isFinite(resetsAt)) return { ...snapshot, resetsAt, reason };
}

function computeGuardLevel(args: {
  windows: NormalizedWindow[];
  ordinaryUsageAllowed: boolean;
  spendControlReached: boolean;
  rateLimitReachedType: string | null;
  hasPacingWarning: boolean;
}): GuardLevel {
  if (!args.ordinaryUsageAllowed || args.spendControlReached || args.rateLimitReachedType !== null) {
    return "RED";
  }

  if (args.windows.some(isRedWindow)) return "RED";

  for (const w of args.windows) {
    const isShort = w.windowDurationMins <= 360;
    if (w.remainingPercent < (isShort ? 30 : 20)) {
      return "YELLOW";
    }
  }

  if (args.hasPacingWarning) {
    return "YELLOW";
  }

  return "GREEN";
}

function downgradeEffort(effort: EffortLevel): EffortLevel {
  if (effort === "ultra") return "high";
  if (effort === "high") return "medium";
  return effort;
}

function formatResetTime(unixSeconds: number): string {
  const d = new Date(unixSeconds * 1000);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${min}`;
}
