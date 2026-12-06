import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  computeErrorHash,
  formatFailureExcerpt,
  formatL0Card,
  runVerifyCommand,
  stripAnsiAndProgress,
} from "../src/verify-digest.js";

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
    const result = await runNode("process.exit(7)");
    assert.equal(result.failureKind, "exit");
    assert.equal(result.exitCode, 7);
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
    artifacts: { diffPath: "C:/repo/.codex-runs/thr_abc/r1.delta.patch" },
  });

  assert.ok(card.length <= 3000);
});
