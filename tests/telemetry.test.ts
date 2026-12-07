import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { TelemetryStore } from "../src/telemetry.js";
import type { TelemetryEntry } from "../src/types.js";

function tempStore(t: TestContext): TelemetryStore {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-bridge-telemetry-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return new TelemetryStore(path.join(dir, "telemetry.jsonl"));
}

function run(ts: number, status = "completed"): TelemetryEntry {
  return { ts, status, event: "dispatch", effort: "medium", sandbox: "read-only", durationMs: 50,
    autoHealCount: 0, minRemainingPercent: null };
}

test("paginates newest first and counts completed entries across the history", (t) => {
  const store = tempStore(t);
  for (const entry of [run(30), run(10), run(40, "cancelled"), run(20, "failed")]) store.record(entry);

  assert.deepEqual(store.getEntriesPage(0, 2), {
    items: [run(40, "cancelled"), run(30)], total: 4, completedCount: 2, hasMore: true,
  });
  assert.deepEqual(store.getEntriesPage(2, 2), {
    items: [run(20, "failed"), run(10)], total: 4, completedCount: 2, hasMore: false,
  });
  assert.deepEqual(store.getEntriesPage(5), { items: [], total: 4, completedCount: 2, hasMore: false });
});

test("handles missing, empty, and malformed telemetry and keeps legacy entries", (t) => {
  const store = tempStore(t);
  const empty = { items: [], total: 0, completedCount: 0, hasMore: false };
  assert.deepEqual(store.getEntriesPage(), empty);
  fs.writeFileSync(store.filePath, "\n", "utf8");
  assert.deepEqual(store.getEntriesPage(), empty);

  const legacy = run(10);
  fs.writeFileSync(store.filePath, `\nnot json\nnull\n{"ts":2}\n${JSON.stringify(legacy)}\n{"ts":`, "utf8");
  assert.deepEqual(store.getEntriesPage(), { items: [legacy], total: 1, completedCount: 1, hasMore: false });
});

test("round-trips trimmed and capped titles alongside legacy runs", (t) => {
  const store = tempStore(t);
  const legacy = run(10);
  const title = "配额优化检查";
  const longTitle = "abcdefghijklmnopqrstuvwxyz";
  fs.writeFileSync(store.filePath, `${JSON.stringify(legacy)}\n`, "utf8");
  store.record({ ...run(20), title: `  ${title}  ` });
  store.record({ ...run(30), title: `  ${longTitle}  ` });
  fs.appendFileSync(store.filePath, `${JSON.stringify({ ...run(40), title: 123 })}\n`, "utf8");

  assert.deepEqual(new TelemetryStore(store.filePath).getRecentEntries(), [
    { ...run(30), title: "abcdefghijklmnopqrstuvwx" },
    { ...run(20), title },
    legacy,
  ]);
});

test("round-trips token usage alongside legacy runs and rejects invalid usage", (t) => {
  const store = tempStore(t);
  const legacy = run(10);
  const usage = { inputTokens: 200, cachedInputTokens: 144, outputTokens: 30, totalTokens: 230 };
  const withoutReasoning = { ...run(20), tokenUsage: usage };
  const withReasoning = { ...run(30), tokenUsage: { ...usage, reasoningOutputTokens: 12 } };
  for (const entry of [legacy, withoutReasoning, withReasoning]) store.record(entry);

  for (const tokenUsage of [null, [], { ...usage, cachedInputTokens: "144" },
    { ...usage, reasoningOutputTokens: null }, { ...usage, totalTokens: undefined }]) {
    fs.appendFileSync(store.filePath, `${JSON.stringify({ ...run(40), tokenUsage })}\n`, "utf8");
  }
  // JSON.parse produces Infinity for a numeric literal outside the finite range.
  fs.appendFileSync(store.filePath,
    `${JSON.stringify({ ...run(50), tokenUsage: usage }).replace('"totalTokens":230', '"totalTokens":1e999')}\n`,
    "utf8");

  assert.deepEqual(new TelemetryStore(store.filePath).getRecentEntries(), [withReasoning, withoutReasoning, legacy]);
});

test("uses a 15-run default page and caps the saved task and summary", (t) => {
  const store = tempStore(t);
  for (let ts = 0; ts < 15; ts++) store.record(run(ts));
  const entry: TelemetryEntry = {
    ...run(15), jobId: "job_1", model: null, task: "a".repeat(2100), resultSummary: "b".repeat(2100),
    verifyPassed: false, artifacts: { diff: "changes.patch", verifyLog: null },
  };
  store.record(entry);

  const page = store.getEntriesPage();
  assert.equal(page.items.length, 15);
  assert.equal(page.hasMore, true);
  assert.deepEqual(page.items[0], { ...entry, task: "a".repeat(2000), resultSummary: "b".repeat(2000) });
  assert.deepEqual(store.getEntriesPage(15).items, [run(0)]);
});
