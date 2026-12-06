# AGY Codex Bridge Rules

1. **Always pass `anchors` and `verify_cmd` on `codex_dispatch`**: Locate the relevant files and line ranges first, then hand Codex exact `anchors` so it does not waste quota rescanning the repo. Provide `verify_cmd` for write dispatches so the bridge runs local zero-token verification and up to 1 local auto-heal round before returning (`verify_cmd` is optional/on-demand for read-only reviews).
2. **Trust L0 digest cards first**: `codex_dispatch` and `codex_whip` return a compact L0 summary card (`<= 3000` chars) with `changes` (`numstat`), `verify` status, and `[artifacts]` paths. If `verify` passed and `numstat` matches expectations, conclude without reading full logs. Only inspect `.codex-runs/...` patches/logs on demand using built-in `read_file(StartLine, EndLine)`.
3. **Respect `[quota]` guard states and avoid polling**:
   - `YELLOW`: expect effort downgrades (`ultra -> high`, `high -> medium`), serial execution (`worktree` concurrency capped at 1), and max 1 whip round.
   - `RED`: circuit is open (`circuit_open`). Do not retry writes; present the reset time and `[takeover]` command to the user.
   - For `async: true` jobs, use `codex_status` with `action: "wait"` (server-side blocking) instead of loop-polling with `"peek"`.
4. **Dispatch policy**. Follow the user's explicit routing choice over the configured policy. Before applying the policy or preferences, call `codex_quota` (zero model tokens, 20s quota cache) and read `policy=auto|all_code|review_only|off`, `effort=auto|low|medium|high`, and `worktree=ON|OFF`.

   - With `policy=off` or `guard=RED`, edit directly in Antigravity.
   - With `policy=auto`, keep small local edits in Antigravity, including straightforward 1–2 file changes, copy, CSS, and configuration. Delegate medium or complex coding, such as changes to 3 or more files, a new feature or module, refactors, non-trivial logic or concurrency, and multi-case tests with `verify_cmd`. Under `YELLOW`, delegate only heavy coding tasks.
   - With `policy=all_code`, delegate all code and test writing or editing, including single-file changes. Keep pure Q&A and non-code documentation in Antigravity.
   - With `policy=review_only`, edit directly in Antigravity. After non-trivial changes, automatically request a review using `codex_dispatch` with `sandbox: "read-only"` and anchors for the changed code.
   - Pass the configured `effort` on dispatches when it is other than `auto`, unless the user specifies an effort. When `effort=auto`, choose `effort` by task complexity (`low` for single-point reads/mechanical fixes, `medium` for standard implementation/reviews, `high` for complex refactors/concurrency/root-cause debugging, `ultra` only for high-risk uncertain work under `GREEN`). Prefer `codex_whip` on the existing thread for follow-up rework instead of starting a new `codex_dispatch`. When `worktree=ON`, pass `worktree: true` on write dispatches and honor the `YELLOW` serial worktree limit.
   - For delegated tasks expected to take more than 2 minutes, set `async: true` and wait with `codex_status(action="wait", timeout_sec=150)`.
