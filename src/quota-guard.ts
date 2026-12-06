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
  private cached: { snapshot: QuotaSnapshot; expiresAt: number; sequence: number } | null = null;
  private inFlight: Promise<QuotaSnapshot> | null = null;
  private refreshSequence = 0;

  constructor(
    reader: RateLimitReader,
    telemetry?: TelemetryStore,
    cacheTtlMs: number = DEFAULT_CACHE_TTL_MS,
    errorRetryTtlMs: number = Math.min(5_000, Math.floor(cacheTtlMs / 4))
  ) {
    this.reader = reader;
    this.telemetry = telemetry;
    this.cacheTtlMs = cacheTtlMs;
    this.errorRetryTtlMs = errorRetryTtlMs;
  }

  /** Fetches (or returns cached) normalized quota snapshot without spending model tokens. */
  async getSnapshot(forceRefresh = false): Promise<QuotaSnapshot> {
    const now = Date.now();
    if (!forceRefresh) {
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

  private async refreshSnapshot(now: number, sequence: number): Promise<QuotaSnapshot> {
    let snapshot: QuotaSnapshot;
    let expiresAt = now + this.cacheTtlMs;
    try {
      const payload = await this.reader.readRateLimits();
      snapshot = this.normalizePayload(payload, now);
    } catch (err) {
      const failedAt = Date.now();
      const error = err instanceof Error ? err.message : String(err);
      const previous = this.cached?.snapshot;
      expiresAt = failedAt + this.errorRetryTtlMs;
      if (previous?.level === "RED" && failedAt - previous.fetchedAt < 2 * this.cacheTtlMs) {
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
    this.cached = { snapshot, expiresAt, sequence };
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
        maxWhips: 2,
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

    if (currentRound > maxWhipsForJob) {
      return {
        snapshot,
        decision: {
          allowed: false,
          level: snapshot.level,
          effectiveEffort: requestedEffort,
          maxWhips: maxWhipsForJob,
          allowParallelWorktree: false,
          reason: `Max whip rounds (${maxWhipsForJob}) reached for thread ${input.thread_id}.`,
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

  for (const w of args.windows) {
    const isShort = w.windowDurationMins <= 360;
    if (w.remainingPercent < (isShort ? 15 : 10)) {
      return "RED";
    }
  }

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
