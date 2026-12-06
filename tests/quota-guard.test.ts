import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { QuotaGuard } from "../src/quota-guard.js";
import { TelemetryStore } from "../src/telemetry.js";
import type { RateLimitsPayload } from "../src/types.js";

test("handles real single-weekly-window payload (primary=10080, secondary=null)", async () => {
  const payload: RateLimitsPayload = {
    ordinaryUsageAllowed: true,
    rateLimits: {
      limitId: "codex",
      primary: { usedPercent: 1, windowDurationMins: 10080, resetsAt: 1797138266 },
      secondary: null,
      spendControlReached: false,
      planType: "plus",
      rateLimitReachedType: null,
    },
    rateLimitResetCredits: { availableCount: 0, credits: [] },
  };

  const guard = new QuotaGuard({ readRateLimits: async () => payload });
  const { snapshot, decision } = await guard.evaluateDispatch({ task: "test", effort: "ultra" }, 0);

  assert.equal(snapshot.level, "GREEN");
  assert.equal(snapshot.windows.length, 1);
  assert.equal(snapshot.windows[0].label, "week");
  assert.equal(snapshot.windows[0].remainingPercent, 99);
  assert.equal(decision.allowed, true);
  assert.equal(decision.effectiveEffort, "ultra");
  assert.match(guard.formatHeader(snapshot, decision), /week=99%.*guard=GREEN/);
});

test("handles dual-window payload (300 + 10080) and YELLOW effort downgrade + concurrency cap", async () => {
  const payload: RateLimitsPayload = {
    ordinaryUsageAllowed: true,
    rateLimits: {
      primary: { usedPercent: 75, windowDurationMins: 300, resetsAt: 1797138266 },
      secondary: { usedPercent: 20, windowDurationMins: 10080, resetsAt: 1797600000 },
      spendControlReached: false,
      rateLimitReachedType: null,
    },
  };

  const guard = new QuotaGuard({ readRateLimits: async () => payload });
  const serial = await guard.evaluateDispatch({ task: "test", effort: "ultra" }, 0);
  assert.equal(serial.snapshot.level, "YELLOW");
  assert.equal(serial.decision.allowed, true);
  assert.equal(serial.decision.effectiveEffort, "high");
  assert.equal(serial.decision.downgradedFrom, "ultra");
  assert.equal(serial.decision.maxWhips, 1);

  const parallel = await guard.evaluateDispatch({ task: "test", worktree: true }, 1);
  assert.equal(parallel.decision.allowed, false);
});

test("opens RED circuit when ordinaryUsageAllowed is false and allows read-only force whip", async () => {
  const payload: RateLimitsPayload = {
    ordinaryUsageAllowed: false,
    rateLimits: {
      primary: { usedPercent: 95, windowDurationMins: 10080, resetsAt: 1797138266 },
      secondary: null,
      spendControlReached: false,
      rateLimitReachedType: "weekly",
    },
  };

  const guard = new QuotaGuard({ readRateLimits: async () => payload });
  const dispatch = await guard.evaluateDispatch({ task: "edit" }, 0);
  assert.equal(dispatch.snapshot.level, "RED");
  assert.equal(dispatch.decision.allowed, false);

  const blockedWhip = await guard.evaluateWhip(
    { thread_id: "thr_1", feedback: "fix", force: true },
    1,
    2,
    "workspace-write"
  );
  assert.equal(blockedWhip.decision.allowed, false);

  const allowedReadOnly = await guard.evaluateWhip(
    { thread_id: "thr_1", feedback: "review", force: true },
    1,
    2,
    "read-only"
  );
  assert.equal(allowedReadOnly.decision.allowed, true);
});

test("triggers YELLOW pacing warning on >=40% 24h drop in single-weekly mode", async () => {
  const tmpFile = path.join(os.tmpdir(), `codex-telemetry-${Date.now()}.jsonl`);
  const store = new TelemetryStore(tmpFile);
  const now = Date.now();
  store.record({
    ts: now - 3600_000,
    event: "dispatch",
    effort: "high",
    sandbox: "workspace-write",
    durationMs: 1000,
    status: "completed",
    autoHealCount: 0,
    minRemainingPercent: 90,
  });
  store.record({
    ts: now - 60_000,
    event: "dispatch",
    effort: "high",
    sandbox: "workspace-write",
    durationMs: 1000,
    status: "completed",
    autoHealCount: 0,
    minRemainingPercent: 45,
  });

  const payload: RateLimitsPayload = {
    ordinaryUsageAllowed: true,
    rateLimits: {
      primary: { usedPercent: 55, windowDurationMins: 10080, resetsAt: 1797138266 },
      secondary: null,
    },
  };

  const guard = new QuotaGuard({ readRateLimits: async () => payload }, store);
  const snap = await guard.getSnapshot(true);
  assert.equal(snap.level, "YELLOW");
  assert.equal(snap.pacingWarning, "24h-burn=45%");
  fs.rmSync(tmpFile, { force: true });
});

test("falls back safely to UNKNOWN on RPC failure", async () => {
  const guard = new QuotaGuard({
    readRateLimits: async () => {
      throw new Error("socket closed");
    },
  });
  const { snapshot, decision } = await guard.evaluateDispatch({ task: "test" }, 0);
  assert.equal(snapshot.level, "UNKNOWN");
  assert.equal(decision.allowed, true);
  assert.match(guard.formatHeader(snapshot, decision), /guard=UNKNOWN/);
});

const greenPayload: RateLimitsPayload = {
  rateLimits: {
    primary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: 1797138266 },
    secondary: null,
  },
};

const redPayload: RateLimitsPayload = {
  ordinaryUsageAllowed: false,
  rateLimits: {
    primary: { usedPercent: 95, windowDurationMins: 10080, resetsAt: 1797138266 },
    secondary: null,
    spendControlReached: true,
    rateLimitReachedType: "weekly",
  },
};

test("coalesces concurrent reads and keeps a newer forced refresh in the cache", async () => {
  const resolveReads: Array<(payload: RateLimitsPayload) => void> = [];
  const guard = new QuotaGuard({
    readRateLimits: () => new Promise((resolve) => resolveReads.push(resolve)),
  });

  const olderRead = guard.getSnapshot();
  const coalescedRead = guard.getSnapshot();
  assert.equal(resolveReads.length, 1);

  const forcedRead = guard.getSnapshot(true);
  assert.equal(resolveReads.length, 2);
  resolveReads[1](redPayload);
  const newerSnapshot = await forcedRead;
  assert.equal(newerSnapshot.level, "RED");

  resolveReads[0](greenPayload);
  assert.equal(await olderRead, newerSnapshot);
  assert.equal(await coalescedRead, newerSnapshot);
  assert.equal(await guard.getSnapshot(), newerSnapshot);
  assert.equal(resolveReads.length, 2);
});

test("retries a failed RED refresh early and preserves RED only within its retention window", async (t) => {
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  let reads = 0;
  const guard = new QuotaGuard({
    readRateLimits: async () => {
      if (++reads === 1) return redPayload;
      throw new Error("socket closed");
    },
  }, undefined, 100);

  const red = await guard.getSnapshot();
  assert.equal(red.level, "RED");
  now = 1_100;
  const { snapshot, decision } = await guard.evaluateDispatch({ task: "test" }, 0);
  assert.deepEqual(snapshot, { ...red, error: "socket closed" });
  assert.equal(decision.allowed, false);
  assert.equal(reads, 2);

  now = 1_124;
  assert.equal(await guard.getSnapshot(), snapshot);
  assert.equal(reads, 2);

  now = 1_125;
  assert.deepEqual(await guard.getSnapshot(), snapshot);
  assert.equal(reads, 3);

  now = 1_199;
  assert.deepEqual(await guard.getSnapshot(), snapshot);
  assert.equal(reads, 4);

  now = 1_200;
  assert.equal((await guard.getSnapshot()).level, "UNKNOWN");
  assert.equal(reads, 5);
});

test("returns UNKNOWN after a failed GREEN refresh and honors the configured retry TTL", async (t) => {
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  let reads = 0;
  const guard = new QuotaGuard({
    readRateLimits: async () => {
      if (++reads === 2) throw new Error("socket closed");
      return greenPayload;
    },
  }, undefined, 100, 7);

  assert.equal((await guard.getSnapshot()).level, "GREEN");
  now = 1_100;
  const unknown = await guard.getSnapshot();
  assert.equal(unknown.level, "UNKNOWN");
  assert.equal(unknown.error, "socket closed");

  now = 1_106;
  assert.equal(await guard.getSnapshot(), unknown);
  assert.equal(reads, 2);

  now = 1_107;
  const recovered = await guard.getSnapshot();
  assert.equal(recovered.level, "GREEN");
  assert.equal(recovered.error, undefined);
  assert.equal(reads, 3);
});
