# AGY Codex Bridge Rules

1. **Always pass `anchors` and `verify_cmd` on `codex_dispatch`**: Locate the relevant files and line ranges first, then hand Codex exact `anchors` so it does not waste quota rescanning the repo. Provide `verify_cmd` so the bridge runs local zero-token verification and up to 1 local auto-heal round before returning.
2. **Trust L0 digest cards first**: `codex_dispatch` and `codex_whip` return a compact L0 summary card (`<= 3000` chars) with `changes` (`numstat`), `verify` status, and `[artifacts]` paths. If `verify` passed and `numstat` matches expectations, conclude without reading full logs. Only inspect `.codex-runs/...` patches/logs on demand using built-in `read_file(StartLine, EndLine)`.
3. **Respect `[quota]` guard states and avoid polling**:
   - `YELLOW`: expect effort downgrades (`ultra -> high`, `high -> medium`), serial execution (`worktree` concurrency capped at 1), and max 1 whip round.
   - `RED`: circuit is open (`circuit_open`). Do not retry writes; present the reset time and `[takeover]` command to the user.
   - For `async: true` jobs, use `codex_status` with `action: "wait"` (server-side blocking) instead of loop-polling with `"peek"`.
4. **Automatic Complexity Routing**:
   - Follow the user's explicit choice of who should edit. That choice overrides the auto-dispatch setting.
   - Edit small local changes directly in Antigravity, such as simple changes to 1–2 files, copy, CSS, or configuration.
   - For medium or complex coding tasks with no explicit editor, call `codex_quota` first (zero model tokens, 20s quota cache). Examples include changes across 3 or more files, a new feature or module, a refactor, non-trivial logic or concurrency, and multi-case tests with `verify_cmd`.
   - If `auto_dispatch=ON` and `guard != RED`, locate the relevant `anchors` and delegate with `codex_dispatch` and `verify_cmd`. Under `YELLOW`, delegate only heavy coding tasks and handle the rest directly in Antigravity.
   - If `auto_dispatch=OFF` or `guard=RED`, edit directly in Antigravity. For delegated tasks expected to take more than 2 minutes, set `async: true` and wait with `codex_status(action="wait", timeout_sec=150)`.
