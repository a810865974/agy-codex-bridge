# AGY Codex Bridge Rules

## Check quota and policy before planning or editing

Before planning any code or test implementation (including Plan Mode / Orchestrator) or calling a local code or test editing tool, apply the current dispatch policy and guard. Call `codex_quota` only on the first turn of a session, when more than 5 minutes have elapsed since the last L0 card, or immediately after switching policy. The call uses zero model tokens and has a 20-second cache. Read `policy`, `guard`, `effort`, `worktree`, and `write_sandbox`. For consecutive dispatches, reuse `[quota]` and `[directive]` from the latest L0 card while it is fresh.

## Route by policy

Follow the user's explicit routing choice over the configured policy. The RED guard takes precedence over policy. Keep pure Q&A and non-code documentation in Antigravity.

- **`all_code`** with a non-RED guard. MUST delegate every code and test edit via `codex_dispatch`, including one-line changes. Direct code or test edits are forbidden unless the user explicitly requests direct editing. Plan Mode must specify this delegation.
- **`auto`**. Use the routing table and mandatory escalation rules below.
- **`review_only`**. Edit directly in Antigravity. After any non-trivial change, automatically request a `codex_dispatch` review with `sandbox: "read-only"` and anchors for the changed code.
- **`off`**. Edit directly in Antigravity and skip automatic Codex dispatches and reviews.

### Auto routing

Judge complexity before size. Small edits are tightly scoped, usually to one or two files. Large mechanical edits or tests typically exceed 80–100 changed lines. Treat new features or modules, non-trivial logic, refactors, and multi-case tests as complex when they require implementation judgment.

| Complexity | Small change | Large change |
| --- | --- | --- |
| Low | Antigravity edits directly, including copy, CSS tweaks, single-point config, and obvious typo or type fixes. | Delegate mechanical edits or boilerplate, including tests, to Codex with `effort: "low"`. |
| High | Delegate to Codex with `effort: "high"`, even for one line. | Delegate to Codex with `effort: "high"`. |

Under YELLOW, delegate only heavy coding tasks in `auto` mode. Keep routine mechanical work local and apply the mandatory escalation rules below.

1. **Upgrade on any high-complexity trigger.** Concurrency or async races, locks and timeouts, state machine or circuit breaker boundaries, security, sandbox or path handling, regex boundaries, and bugs with an unlocated root cause MUST be delegated to Codex with `effort: "high"`, regardless of line count.
2. **Escalate after one local failure.** If an Antigravity direct edit fails local verification once or the original issue persists, stop local retries and immediately delegate to Codex.
3. **Get a blind first-round review.** For architecture, data-structure, concurrency, or UI tradeoffs, or after two failed root-cause rounds, have Antigravity form its own view and dispatch Codex with `sandbox: "read-only"` and `effort: "medium"`. Share the problem, constraints, and anchors while withholding Antigravity's proposed design. Synthesize both views before coding.

## Provide dispatch inputs

- Locate the relevant files and exact line ranges first. Always pass those `anchors` on `codex_dispatch`.
- Always pass a `title` of exactly 2–4 CJK characters on `codex_dispatch` and `codex_whip` for the Monitor Runs list. Examples include `环形额度`, `沙箱配置`, `修复点击`, and `只读审阅`.
- Provide local verification for write dispatches and write whips. Use `verify_cmd` for one command or `verify_cmds` for sequential commands that stop on the first failure. `verify_cmds` takes precedence when supplied. The bridge verifies locally at zero model-token cost and may run one auto-heal round before returning. Verification is optional for read-only reviews.
- Use the effort specified by the user, an explicit Auto routing rule, or the configured `effort`, in that order. When the configured effort is `auto`, use `low` for simple reads or mechanical work, `medium` for standard implementation or review, and `high` for complex refactors, concurrency, or root-cause debugging. Reserve `ultra` for high-risk, uncertain work under GREEN.
- When `worktree=ON`, pass `worktree: true` for write dispatches. Omit `sandbox` for write dispatches so the configured `write_sandbox` applies. Use `sandbox: "read-only"` for reviews.
- For dispatches expected to take more than two minutes, set `async: true` and use `codex_status(action="wait", timeout_sec=150)`. Use server-side `wait` for async jobs and avoid polling with `peek`.

## Respect the guard and reuse L0 cards

- **GREEN** allows up to three `codex_whip` rounds on the same thread (`maxWhips=3`). Prefer whipping the existing thread for follow-up rework while the guard allows it.
- **YELLOW** allows at most one whip and one active worktree. Expect effort downgrades from `ultra` to `high` and from `high` to `medium`.
- **RED** opens the circuit (`circuit_open`) and sets `maxWhips=0`. Edit directly in Antigravity. Do not retry Codex writes. If a run is blocked, show the quota reset time and any `[takeover]` command to the user.

Read the L0 card first (at most 3000 characters). If verification passed and the `[changes]` numstat matches expectations, conclude. Inspect the paths under `[artifacts]` only as needed with `read_file(StartLine, EndLine)`.
