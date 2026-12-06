# AGY Codex Bridge Rules

1. **Always pass `anchors` and `verify_cmd` on `codex_dispatch`**: Locate the relevant files and line ranges first, then hand Codex exact `anchors` so it does not waste quota rescanning the repo. Provide `verify_cmd` so the bridge runs local zero-token verification and up to 1 local auto-heal round before returning.
2. **Trust L0 digest cards first**: `codex_dispatch` and `codex_whip` return a compact L0 summary card (`<= 3000` chars) with `changes` (`numstat`), `verify` status, and `[artifacts]` paths. If `verify` passed and `numstat` matches expectations, conclude without reading full logs. Only inspect `.codex-runs/...` patches/logs on demand using built-in `read_file(StartLine, EndLine)`.
3. **Respect `[quota]` guard states and avoid polling**:
   - `YELLOW`: expect effort downgrades (`ultra -> high`, `high -> medium`), serial execution (`worktree` concurrency capped at 1), and max 1 whip round.
   - `RED`: circuit is open (`circuit_open`). Do not retry writes; present the reset time and `[takeover]` command to the user.
   - For `async: true` jobs, use `codex_status` with `action: "wait"` (server-side blocking) instead of loop-polling with `"peek"`.
