import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  archiveOldArtifacts,
  compactCodexLog,
  computeErrorHash,
  formatFailureExcerpt,
  formatL0Card,
  formatPolicyDirective,
  runVerifyCommand,
  runVerifyCommands,
  stripAnsiAndProgress,
  writeArtifacts,
} from "../src/verify-digest.js";
import type { L0DigestCard } from "../src/types.js";
import { prepareWorktree, pruneExpiredWorktrees } from "../src/workspace-runner.js";

function tempCwd(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-bridge-runs-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("strips ANSI codes and carriage-return progress noise", () => {
  const dirty = "\x1B[31mError:\x1B[0m failed\r\nDownloading 10%\rDownloading 100%\nDone";
  assert.equal(stripAnsiAndProgress(dirty), "Error: failed\nDownloading 100%\nDone");
});

test("keeps the first diagnostic cluster between the head and tail in original order", () => {
  for (const diagnostic of ["src/file.ts:42", "src/file.ts(42,8)", "TS2322", "not ok 4", "✖ broken"]) {
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
    lines[15] = diagnostic;
    assert.equal(formatFailureExcerpt(lines.join("\n")), [
      ...lines.slice(0, 3),
      "... (12 lines omitted) ...",
      ...lines.slice(15, 25),
      "... (10 lines omitted) ...",
      ...lines.slice(-5),
    ].join("\n"));
  }
});

test("keeps all five tail lines when a diagnostic occurs at the end", () => {
  const lines = Array.from({ length: 24 }, (_, i) => `line ${i + 1}`);
  lines[23] = "ERROR: verification failed";
  assert.equal(formatFailureExcerpt(lines.join("\n")), [
    ...lines.slice(0, 3),
    "... (16 lines omitted) ...",
    ...lines.slice(-5),
  ].join("\n"));
});

test("caps long excerpts at 800 characters while retaining diagnostics and the tail", () => {
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i + 1}: ${"x".repeat(500)}`);
  lines[15] = "TypeError: unexpected value";
  const excerpt = formatFailureExcerpt(lines.join("\n"));
  assert.ok(excerpt.length <= 800);
  assert.match(excerpt, /TypeError: unexpected value/);
  assert.match(excerpt, /line 40:/);
});

test("collapses consecutive duplicate lines and keeps repetitions separated by other lines", () => {
  const raw = ["FAIL", "FAIL", "checking", "FAIL", "FAIL", "FAIL", "", "FAIL"].join("\n");
  assert.equal(formatFailureExcerpt(raw), "FAIL (x2)\nchecking\nFAIL (x3)\nFAIL");
});

test("classifies verification command failures and leaves successful runs unclassified", async (t) => {
  const runNode = (code: string, cwd = process.cwd(), timeoutSec?: number) =>
    runVerifyCommand(`"${process.execPath}" -e "${code}"`, cwd, timeoutSec);

  await t.test("success", async () => {
    const result = await runNode("process.exit(0)");
    assert.equal(result.passed, true);
    assert.equal(result.failureKind, undefined);
  });
  await t.test("nonzero exit", async () => {
    const result = await runNode("console.error('src/file.ts:42 TS2322'), process.exit(7)");
    assert.equal(result.failureKind, "exit");
    assert.equal(result.exitCode, 7);
  });

  await t.test("shell and CLI invocation errors", async () => {
    for (const message of ["Missing script: build", "tool is not recognized as an internal or external command",
      "command not found", "The syntax of the command is incorrect", "tool was unexpected at this time"]) {
      const result = await runNode(`console.error('${message}'), process.exit(1)`);
      assert.equal(result.failureKind, "env", message);
      assert.equal(result.passed, false);
    }
  });
  await t.test("timeout", async () => {
    const result = await runNode("setTimeout(() => {}, 300)", process.cwd(), 0.03);
    assert.equal(result.failureKind, "timeout");
  });
  await t.test("spawn error", async () => {
    const result = await runNode("process.exit(0)", path.join(process.execPath, "missing-cwd"));
    assert.equal(result.failureKind, "spawn");
  });
  await t.test("buffer overflow", async () => {
    const result = await runNode("process.stdout.write('x'.repeat(6 * 1024 * 1024))");
    assert.equal(result.failureKind, "buffer");
  });
});

test("routes Windows PowerShell syntax through PowerShell and honors explicit exit codes", { skip: process.platform !== "win32" }, async (t) => {
  const cwd = tempCwd(t);
  fs.writeFileSync(path.join(cwd, "verify.txt"), "skip\nselected\n");
  const result = await runVerifyCommand("Get-Content -Encoding UTF8 verify.txt | Select-Object -Skip 1 -First 1", cwd);
  assert.equal(result.passed, true, result.fullOutput);
  assert.equal(result.fullOutput, "selected");

  const failure = await runVerifyCommand("$env:BRIDGE_VERIFY = 'configured'; Write-Output $env:BRIDGE_VERIFY; $LASTEXITCODE = 7; exit $LASTEXITCODE", cwd);
  assert.equal(failure.exitCode, 7, failure.fullOutput);
  assert.equal(failure.failureKind, "exit");
  assert.equal(failure.fullOutput, "configured");
});

test("runs verification commands in order and stops at the first failure", async (t) => {
  const cwd = tempCwd(t);
  const runNode = (code: string) => `"${process.execPath}" -e "${code}"`;
  const first = runNode("require('node:fs').writeFileSync('marker', 'first command')");
  const second = runNode("console.log(require('node:fs').readFileSync('marker', 'utf8'))");
  const fail = runNode("console.error('failed verification'), process.exit(7)");
  const mustSkip = runNode("require('node:fs').writeFileSync('skipped', '')");

  const success = await runVerifyCommands([first, second], cwd);
  assert.equal(success.passed, true);
  assert.equal(success.command, `${first} && ${second}`);
  assert.match(success.fullOutput, /\nfirst command$/);

  const failure = await runVerifyCommands([first, second, fail, mustSkip], cwd);
  assert.equal(failure.passed, false);
  assert.equal(failure.command, fail);
  assert.equal(failure.exitCode, 7);
  assert.equal(failure.failureKind, "exit");
  assert.equal(failure.excerpt, "failed verification");
  assert.match(failure.fullOutput, /\nfirst command\n\n[^\n]*\nfailed verification$/);
  assert.equal(fs.existsSync(path.join(cwd, "skipped")), false);
});

test("folds long Codex output blocks independently and preserves log headers", () => {
  const lines = Array.from({ length: 201 }, (_, i) => `line ${i + 1}`);
  const folded = [...lines.slice(0, 80), "... (81 lines omitted) ...", ...lines.slice(-40)].join("\n");
  const raw = ["[item:commandExecution]", lines.join("\n"), "[auto_heal_1]", lines.join("\n"), "[assistant] done"].join("\n");
  assert.equal(compactCodexLog(raw), ["[item:commandExecution]", folded, "[auto_heal_1]", folded, "[assistant] done"].join("\n"));
  const short = lines.slice(0, 200).join("\n") + "\n";
  assert.equal(compactCodexLog(short), short);
  assert.equal(compactCodexLog("a\r\n\r\n\r\nb"), "a\n\nb");
});

test("writes full verification artifacts to the sanitized active run directory", (t) => {
  const cwd = tempCwd(t);
  const dir = path.join(cwd, ".codex-runs", "active", "thread_1");
  const artifacts = writeArtifacts(cwd, "thread/1", 2, { patchText: "patch", verifyLog: "verify", codexLog: "codex\n\n\n[assistant] done" });
  assert.deepEqual(artifacts, {
    diffPath: path.join(dir, "r2.delta.patch"),
    verifyLogPath: path.join(dir, "r2.verify.log"),
    codexLogPath: path.join(dir, "r2.codex.log"),
  });
  assert.equal(fs.readFileSync(artifacts.diffPath!, "utf8"), "patch");
  assert.equal(fs.readFileSync(artifacts.verifyLogPath!, "utf8"), "verify");
  assert.equal(fs.readFileSync(artifacts.codexLogPath!, "utf8"), "codex\n\n[assistant] done");
});

test("archives expired active and legacy runs while protecting running and recent runs", (t) => {
  const cwd = tempCwd(t);
  const root = path.join(cwd, ".codex-runs");
  const active = path.join(root, "active");
  const archive = path.join(root, "archive");
  const now = Date.UTC(2026, 1, 9);
  const cutoff = now - 7 * 24 * 60 * 60 * 1000;
  const runDir = (parent: string, name: string, content: string, mtime: number) => {
    const dir = path.join(parent, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "run.log"), content);
    fs.utimesSync(dir, new Date(mtime), new Date(mtime));
    return dir;
  };
  const expired = runDir(active, "old", "active run", cutoff - 1000);
  const legacy = runDir(root, "old", "legacy run", cutoff - 1000);
  const existing = runDir(archive, "old", "existing archive", cutoff - 1000);
  const running = runDir(active, "thread_1", "running", cutoff - 1000);
  const runningLegacy = runDir(root, "job_1", "running legacy", cutoff - 1000);
  const boundary = runDir(active, "boundary", "cutoff", cutoff);
  const recent = runDir(active, "recent", "recent", now);
  const worktrees = runDir(root, "worktrees", "worktree data", cutoff - 1000);

  const activeIds = new Set(["thread/1", "job_1"]);
  assert.equal(archiveOldArtifacts(cwd, activeIds, now), 2);
  assert.equal(archiveOldArtifacts(cwd, activeIds, now), 0);
  for (const dir of [running, runningLegacy, boundary, recent, worktrees]) assert.ok(fs.existsSync(dir));
  for (const dir of [expired, legacy]) assert.equal(fs.existsSync(dir), false);
  assert.equal(fs.readFileSync(path.join(existing, "run.log"), "utf8"), "existing archive");
  assert.deepEqual(fs.readdirSync(archive).map((name) => fs.readFileSync(path.join(archive, name, "run.log"), "utf8")).sort(),
    ["active run", "existing archive", "legacy run"]);
});

test("prunes expired Git worktrees and skips active, recent, and unregistered directories", (t) => {
  const cwd = tempCwd(t);
  const git = (...args: string[]) => execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  git("init", "--quiet");
  git("-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false",
    "commit", "--quiet", "--allow-empty", "-m", "Initial commit");
  const expired = prepareWorktree(cwd, "expired");
  const active = prepareWorktree(cwd, "active");
  const recent = prepareWorktree(cwd, "recent");
  const unregistered = path.join(path.dirname(expired), "unregistered");
  fs.mkdirSync(unregistered);
  fs.writeFileSync(path.join(expired, "untracked.txt"), "expired worktree data");
  const now = Date.now();
  const old = new Date(now - 2_000);
  for (const dir of [expired, active, unregistered]) fs.utimesSync(dir, old, old);
  fs.utimesSync(recent, new Date(now), new Date(now));

  assert.equal(pruneExpiredWorktrees(cwd, new Set(["active"]), now, 1_000), 1);
  assert.equal(fs.existsSync(expired), false);
  assert.equal(git("worktree", "list", "--porcelain").includes("/worktrees/expired"), false);
  for (const dir of [active, recent, unregistered]) assert.ok(fs.existsSync(dir));
  assert.equal(pruneExpiredWorktrees(cwd, new Set(["active"]), now, 1_000), 0);
});

test("computes identical error hashes when only timings or line numbers differ", () => {
  const a = computeErrorHash("FAIL in 120ms at line 42: expected 1 to equal 2");
  const b = computeErrorHash("FAIL in 980ms at line 99: expected 1 to equal 2");
  assert.equal(a, b);
});

test("formats one-line directives for each policy and lets RED override delegation", () => {
  const allCode = "[directive] policy=all_code | MUST delegate ALL code/test edits via codex_dispatch; direct code edits are FORBIDDEN.";
  assert.equal(formatPolicyDirective("all_code", "GREEN"), allCode);
  assert.equal(formatPolicyDirective("all_code", "YELLOW"), allCode);
  assert.match(formatPolicyDirective("auto", "GREEN"), /policy=auto.*large mechanical edits \(low\).*complex edits \(high\)/);
  assert.match(formatPolicyDirective("auto", "YELLOW"), /policy=auto.*delegate only heavy coding/);
  assert.match(formatPolicyDirective("review_only", "GREEN"), /policy=review_only.*read-only review after non-trivial changes/);
  assert.match(formatPolicyDirective("off", "GREEN"), /policy=off.*Skip automatic Codex dispatches and reviews/);
  for (const policy of ["all_code", "auto", "review_only", "off"] as const) {
    const directive = formatPolicyDirective(policy, "RED");
    assert.ok(directive.startsWith(`[directive] policy=${policy} | guard=RED.`));
    assert.match(directive, /Edit directly in Antigravity/);
    assert.equal(directive.split("\n").length, 1);
  }
});

test("caps summaries according to verification, status, and sandbox", () => {
  const card: L0DigestCard = {
    status: "completed",
    round: 1,
    maxRounds: 3,
    threadId: "thr_abc",
    durationSec: 12,
    quotaHeader: "[quota]",
    directive: formatPolicyDirective("auto", "GREEN"),
    summary: "x".repeat(1600),
    changesLabel: "none",
    autoHealCount: 0,
    artifacts: {},
  };
  const verify = {
    command: "check",
    passed: true,
    exitCode: 0,
    durationMs: 12,
    excerpt: "PASS",
    fullOutput: "",
    errorHash: null,
  };
  const summaryLength = (data: L0DigestCard) => {
    const lines = formatL0Card(data).split("\n");
    return lines[lines.indexOf("[summary]") + 1].length;
  };
  assert.equal(summaryLength({ ...card, sandbox: "read-only", verify }), 300);
  assert.equal(summaryLength({ ...card, sandbox: "read-only" }), 1200);
  assert.equal(summaryLength({ ...card, sandbox: "read-only", status: "failed", verify }), 1200);
  assert.equal(summaryLength(card), 700);
});

test("enforces <= 3000 character hard cap on L0 digest card", () => {
  const hugeFiles = Array.from({ length: 50 }, (_, i) => `+10 -2 src/module_${i}/very_long_file_name_${i}.ts`);
  const quotaHeader = "[quota] week=99% (reset 12-13 11:44) | guard=GREEN";
  const directive = formatPolicyDirective("all_code", "GREEN");
  const card = formatL0Card({
    status: "completed",
    round: 1,
    maxRounds: 3,
    threadId: "thr_abc",
    durationSec: 12,
    quotaHeader,
    directive,
    note: "x".repeat(3000),
    summary: "x".repeat(2500),
    changesLabel: "round0->round1",
    changes: {
      numstatLines: hugeFiles,
      filteredSummary: ["+100 -50 package-lock.json"],
      patchText: "",
    },
    autoHealCount: 0,
    artifacts: { diffPath: "C:/repo/.codex-runs/active/thr_abc/r1.delta.patch" },
  });

  assert.ok(card.length <= 3000);
  assert.ok(card.endsWith("...(L0 card capped)"));
  assert.deepEqual(card.split("\n").slice(1, 3), [quotaHeader, directive]);
});
