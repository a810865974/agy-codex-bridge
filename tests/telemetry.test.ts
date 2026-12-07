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

const TEST_START = Date.now() - 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function run(offset: number, status = "completed"): TelemetryEntry {
  return entryAt(TEST_START + offset, status);
}

function entryAt(ts: number, status = "completed"): TelemetryEntry {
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

test("archives expired telemetry by UTC month and keeps the cutoff in active reads", (t) => {
  const store = tempStore(t);
  const now = Date.UTC(2026, 1, 9);
  const oldJanuary = entryAt(Date.UTC(2026, 0, 31));
  const oldFebruary = entryAt(now - 7 * DAY_MS - 1);
  const boundary = { ...entryAt(now - 7 * DAY_MS), minRemainingPercent: 80 };
  const recent = { ...entryAt(now), minRemainingPercent: 72 };
  const archived = entryAt(Date.UTC(2026, 0, 1));
  const jsonl = (...entries: TelemetryEntry[]) => entries.map((entry) => `${JSON.stringify(entry)}\n`).join("");
  const archiveDir = path.join(path.dirname(store.filePath), "archive");
  fs.mkdirSync(archiveDir);
  fs.writeFileSync(path.join(archiveDir, "telemetry-2026-01.jsonl"), JSON.stringify(archived));
  fs.writeFileSync(store.filePath, jsonl(oldJanuary, boundary, oldFebruary, recent));

  t.mock.method(Date, "now", () => now);
  assert.equal(store.archiveOldEntries(), 2);
  assert.equal(store.archiveOldEntries(), 0);
  assert.equal(fs.readFileSync(path.join(archiveDir, "telemetry-2026-01.jsonl"), "utf8"), jsonl(archived, oldJanuary));
  assert.equal(fs.readFileSync(path.join(archiveDir, "telemetry-2026-02.jsonl"), "utf8"), jsonl(oldFebruary));
  assert.equal(fs.readFileSync(store.filePath, "utf8"), jsonl(boundary, recent));
  assert.deepEqual(store.getRecentEntries(), [recent, boundary]);
  assert.deepEqual(store.getRollingConsumption(now, 90 * DAY_MS), { runCount: 2, percentDrop: 8 });
});

test("migrates the default legacy log once and archives from the sibling directory", (t) => {
  const home = path.dirname(tempStore(t).filePath);
  t.mock.method(os, "homedir", () => home);
  const config = path.join(home, ".gemini", "config");
  const legacy = path.join(config, "codex-bridge-telemetry.jsonl");
  const old = entryAt(Date.UTC(2000, 0, 1));
  const recent = run(1);
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(legacy, `${JSON.stringify(old)}\n${JSON.stringify(recent)}\n`);

  const root = path.join(config, "codex-bridge-logs");
  const active = path.join(root, "active", "telemetry.jsonl");
  assert.deepEqual(new TelemetryStore(active).getRecentEntries(), []);
  assert.equal(fs.existsSync(active), false);

  const store = new TelemetryStore();
  assert.equal(store.filePath, active);
  assert.deepEqual(store.getRecentEntries(), [recent]);
  assert.deepEqual(new TelemetryStore().getRecentEntries(), [recent]);
  assert.equal(fs.readFileSync(path.join(root, "archive", "telemetry-2000-01.jsonl"), "utf8"), `${JSON.stringify(old)}\n`);
});

test("checks retention on record and throttles subsequent checks for an hour", (t) => {
  const store = tempStore(t);
  const hour = 60 * 60 * 1000;
  let now = Date.UTC(2026, 1, 9);
  t.mock.method(Date, "now", () => now);
  const first = entryAt(now - 7 * DAY_MS - 1);
  const second = entryAt(now - 7 * DAY_MS - 2);
  const recent = entryAt(now);
  const archived = path.join(path.dirname(store.filePath), "archive", "telemetry-2026-02.jsonl");

  store.record(first);
  assert.equal(fs.readFileSync(store.filePath, "utf8"), "");
  store.record(second);
  now += hour - 1;
  assert.deepEqual(store.getRecentEntries(), [second]);
  now++;
  store.record(recent);
  assert.deepEqual(store.getRecentEntries(), [recent]);
  assert.equal(fs.readFileSync(archived, "utf8"), `${JSON.stringify(first)}\n${JSON.stringify(second)}\n`);
});

test("reuses cached active telemetry until mtime or size changes", (t) => {
  const store = tempStore(t);
  const now = TEST_START + 1000;
  const initialMtime = new Date(now - 2000);
  fs.writeFileSync(store.filePath, `${JSON.stringify(run(1))}\n`);
  fs.utimesSync(store.filePath, initialMtime, initialMtime);

  const read = t.mock.method(fs, "readFileSync");
  const parse = t.mock.method(JSON, "parse");
  assert.deepEqual(store.getRecentEntries(), [run(1)]);
  assert.deepEqual(store.getRollingConsumption(now), { runCount: 1, percentDrop: 0 });
  assert.deepEqual(store.getRecentEntries(), [run(1)]);
  assert.equal(read.mock.callCount(), 1);
  assert.equal(parse.mock.callCount(), 1);

  fs.appendFileSync(store.filePath, `${JSON.stringify(run(2))}\n`);
  fs.utimesSync(store.filePath, initialMtime, initialMtime);
  assert.deepEqual(store.getRecentEntries(), [run(2), run(1)]);
  assert.equal(read.mock.callCount(), 2);

  fs.writeFileSync(store.filePath, `${JSON.stringify(run(1))}\n${JSON.stringify(run(3))}\n`);
  fs.utimesSync(store.filePath, new Date(now), new Date(now));
  assert.deepEqual(store.getRecentEntries(), [run(3), run(1)]);
  assert.equal(read.mock.callCount(), 3);
  assert.equal(parse.mock.callCount(), 5);
});
