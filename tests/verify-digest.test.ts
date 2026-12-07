import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import {
  archiveOldArtifacts,
  computeErrorHash,
  formatFailureExcerpt,
  formatL0Card,
  runVerifyCommand,
  stripAnsiAndProgress,
  writeArtifacts,
} from "../src/verify-digest.js";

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
    const result = await runNode("console.error('src/file.ts:42 TS2322'); process.exit(7)");
    assert.equal(result.failureKind, "exit");
    assert.equal(result.exitCode, 7);
  });

  await t.test("shell and CLI invocation errors", async () => {
    for (const message of ["Missing script: build", "tool is not recognized as an internal or external command",
      "command not found", "The syntax of the command is incorrect", "tool was unexpected at this time"]) {
      const result = await runNode(`console.error('${message}'); process.exit(1)`);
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

test("writes full verification artifacts to the sanitized active run directory", (t) => {
  const cwd = tempCwd(t);
  const dir = path.join(cwd, ".codex-runs", "active", "thread_1");
  const artifacts = writeArtifacts(cwd, "thread/1", 2, { patchText: "patch", verifyLog: "verify", codexLog: "codex" });
  assert.deepEqual(artifacts, {
    diffPath: path.join(dir, "r2.delta.patch"),
    verifyLogPath: path.join(dir, "r2.verify.log"),
    codexLogPath: path.join(dir, "r2.codex.log"),
  });
  assert.equal(fs.readFileSync(artifacts.diffPath!, "utf8"), "patch");
  assert.equal(fs.readFileSync(artifacts.verifyLogPath!, "utf8"), "verify");
  assert.equal(fs.readFileSync(artifacts.codexLogPath!, "utf8"), "codex");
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

  const activeIds = new Set(["thread/1", "job_1"]);
  assert.equal(archiveOldArtifacts(cwd, activeIds, now), 2);
  assert.equal(archiveOldArtifacts(cwd, activeIds, now), 0);
  for (const dir of [running, runningLegacy, boundary, recent]) assert.ok(fs.existsSync(dir));
  for (const dir of [expired, legacy]) assert.equal(fs.existsSync(dir), false);
  assert.equal(fs.readFileSync(path.join(existing, "run.log"), "utf8"), "existing archive");
  assert.deepEqual(fs.readdirSync(archive).map((name) => fs.readFileSync(path.join(archive, name, "run.log"), "utf8")).sort(),
    ["active run", "existing archive", "legacy run"]);
});

test("computes identical error hashes when only timings or line numbers differ", () => {
  const a = computeErrorHash("FAIL in 120ms at line 42: expected 1 to equal 2");
  const b = computeErrorHash("FAIL in 980ms at line 99: expected 1 to equal 2");
  assert.equal(a, b);
});

test("enforces <= 3000 character hard cap on L0 digest card", () => {
  const hugeFiles = Array.from({ length: 50 }, (_, i) => `+10 -2 src/module_${i}/very_long_file_name_${i}.ts`);
  const card = formatL0Card({
    status: "completed",
    round: 1,
    maxRounds: 3,
    threadId: "thr_abc",
    durationSec: 12,
    quotaHeader: "[quota] week=99% (reset 12-13 11:44) | guard=GREEN",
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
});
