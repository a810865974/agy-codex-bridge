/** Supported reasoning effort levels exposed by the bridge. */
export type EffortLevel = "low" | "medium" | "high" | "ultra";

/** Supported sandbox levels exposed by the bridge. */
export type SandboxMode = "read-only" | "workspace-write" | "full-access";

/** Single rolling rate-limit window returned by Codex app-server. */
export interface RateLimitWindow {
  usedPercent: number;
  windowDurationMins: number;
  resetsAt: number;
}

/** Normalized window with derived label and remaining percent. */
export interface NormalizedWindow {
  slot: "primary" | "secondary";
  label: string;
  usedPercent: number;
  remainingPercent: number;
  windowDurationMins: number;
  resetsAt: number;
}

/** Bucket-level rate limit snapshot inside `account/rateLimits/read`. */
export interface RateLimitBucket {
  limitId?: string | null;
  limitName?: string | null;
  primary: RateLimitWindow | null;
  secondary: RateLimitWindow | null;
  credits?: {
    hasCredits: boolean;
    unlimited: boolean;
    balance: string;
  } | null;
  spendControlReached?: boolean;
  planType?: string | null;
  rateLimitReachedType?: string | null;
}

/** Full payload returned by `account/rateLimits/read`. */
export interface RateLimitsPayload {
  ordinaryUsageAllowed?: boolean;
  rateLimits?: RateLimitBucket | null;
  rateLimitsByLimitId?: Record<string, RateLimitBucket> | null;
  rateLimitResetCredits?: {
    availableCount: number;
    credits?: unknown[];
  } | null;
}

/** Four-state circuit breaker level. */
export type GuardLevel = "GREEN" | "YELLOW" | "RED" | "UNKNOWN";

/** Computed quota snapshot used by QuotaGuard and L0 headers. */
export interface QuotaSnapshot {
  fetchedAt: number;
  level: GuardLevel;
  windows: NormalizedWindow[];
  ordinaryUsageAllowed: boolean;
  spendControlReached: boolean;
  rateLimitReachedType: string | null;
  resetCreditsAvailable: number;
  planType: string | null;
  pacingWarning: string | null;
  error?: string;
}

/** Enforcement decision returned before dispatching or whipping. */
export interface GuardDecision {
  allowed: boolean;
  level: GuardLevel;
  effectiveEffort: EffortLevel;
  downgradedFrom?: EffortLevel;
  maxWhips: number;
  allowParallelWorktree: boolean;
  reason?: string;
}

/** File anchor passed by Antigravity so Codex avoids rescanning the repo. */
export interface FileAnchor {
  path: string;
  lines?: string;
  note?: string;
}

/** Input schema shape for `codex_dispatch`. */
export interface DispatchInput {
  task: string;
  title?: string;
  cwd?: string;
  anchors?: FileAnchor[];
  verify_cmd?: string;
  verify_cmds?: string[];
  auto_heal?: 0 | 1;
  effort?: EffortLevel;
  sandbox?: SandboxMode;
  worktree?: boolean;
  async?: boolean;
  timeout_sec?: number;
  model?: string;
}

/** Input schema shape for `codex_whip`. */
export interface WhipInput {
  thread_id: string;
  feedback: string;
  title?: string;
  verify_cmd?: string;
  verify_cmds?: string[];
  effort?: EffortLevel;
  force?: boolean;
  timeout_sec?: number;
}

/** Input schema shape for `codex_status`. */
export interface StatusInput {
  job_ids: string[];
  action?: "wait" | "peek" | "cancel";
  timeout_sec?: number;
}

/** Result of running a local verification command. */
export interface VerifyResult {
  command: string;
  passed: boolean;
  failureKind?: "exit" | "timeout" | "spawn" | "buffer" | "env";
  exitCode: number | null;
  durationMs: number;
  excerpt: string;
  fullOutput: string;
  errorHash: string | null;
}

/** Git diff summary and filtered file list between two tree snapshots. */
export interface DeltaChanges {
  numstatLines: string[];
  filteredSummary: string[];
  patchText: string;
}

/** Compact L0 digest card returned to Antigravity (capped <= 3000 chars). */
export interface L0DigestCard {
  status: "completed" | "failed" | "timeout" | "circuit_open" | "max_rounds_reached" | "cancelled";
  sandbox?: SandboxMode;
  directive: string;
  round: number;
  maxRounds: number;
  threadId: string;
  durationSec: number;
  quotaHeader: string;
  summary: string;
  changesLabel: string;
  changes?: DeltaChanges;
  verify?: VerifyResult;
  autoHealCount: number;
  artifacts: {
    diffPath?: string;
    verifyLogPath?: string;
    codexLogPath?: string;
  };
  takeoverCommand?: string;
  note?: string;
}

export interface TokenUsage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens?: number;
  totalTokens: number;
}

export interface JobActivity {
  kind: "reasoning" | "command" | "file" | "message" | "verify" | "heal";
  detail?: string;
}

/** In-memory tracking record for active/completed jobs and threads. */
export interface JobRecord {
  jobId: string;
  threadId: string;
  event: "dispatch" | "whip";
  model: string | null;
  task: string;
  title?: string;
  turnId?: string;
  cwd: string;
  worktreePath?: string;
  worktreeRequested?: boolean;
  round: number;
  maxWhips: number;
  lastTreeHash?: string;
  sandbox: SandboxMode;
  effort: EffortLevel;
  status: "running" | "completed" | "failed" | "cancelled";
  startedAt: number;
  finishedAt?: number;
  card?: L0DigestCard;
  promise?: Promise<L0DigestCard>;
  cancelRequested?: boolean;
  currentActivity?: JobActivity;
  liveTokenUsage?: TokenUsage;
  threadTotalTokens?: TokenUsage;
}

/** Local JSONL telemetry entry. */
export interface TelemetryEntry {
  ts: number;
  event: "dispatch" | "whip" | "circuit_open";
  threadId?: string;
  effort: EffortLevel;
  sandbox: SandboxMode;
  durationMs: number;
  status: string;
  autoHealCount: number;
  minRemainingPercent: number | null;
  jobId?: string;
  model?: string | null;
  task?: string;
  title?: string;
  resultSummary?: string;
  verifyPassed?: boolean | null;
  tokenUsage?: TokenUsage;
  artifacts?: { diff?: string | null; verifyLog?: string | null; codexLog?: string | null };
}
