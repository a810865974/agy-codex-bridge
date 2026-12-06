import assert from "node:assert/strict";
import test from "node:test";
import {
  computeErrorHash,
  formatFailureExcerpt,
  formatL0Card,
  stripAnsiAndProgress,
} from "../src/verify-digest.js";

test("strips ANSI codes and carriage-return progress noise", () => {
  const dirty = "\x1B[31mError:\x1B[0m failed\r\nDownloading 10%\rDownloading 100%\nDone";
  assert.equal(stripAnsiAndProgress(dirty), "Error: failed\nDownloading 100%\nDone");
});

test("truncates failure output to head-5 + tail-15 and <= 800 chars", () => {
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i + 1}: assertion check`);
  const excerpt = formatFailureExcerpt(lines.join("\n"));
  assert.match(excerpt, /line 1:/);
  assert.match(excerpt, /line 5:/);
  assert.match(excerpt, /\(20 lines omitted\)/);
  assert.match(excerpt, /line 40:/);
  assert.ok(excerpt.length <= 800);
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
