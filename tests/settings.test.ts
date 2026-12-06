import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { SettingsStore } from "../src/settings.js";

const defaults = {
  dispatchMode: "auto",
  defaultEffort: "auto",
  isolateWorktree: false,
  writeSandbox: "workspace-write",
  autoDispatch: true,
};

function tempSettingsDir(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-bridge-settings-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("defaults to automatic dispatch and uses the platform write sandbox when the settings file is missing", (t) => {
  const filePath = path.join(tempSettingsDir(t), "settings.json");
  assert.deepEqual(new SettingsStore(filePath, "linux").get(), defaults);
  assert.deepEqual(new SettingsStore(filePath, "win32").get(), { ...defaults, writeSandbox: "full-access" });
});

test("persists the dispatch mode, effort, worktree, and write sandbox preferences", (t) => {
  const filePath = path.join(tempSettingsDir(t), "config", "settings.json");
  const store = new SettingsStore(filePath, "linux");
  const patch = { dispatchMode: "review_only", defaultEffort: "high", isolateWorktree: true, writeSandbox: "full-access" } as const;
  const updated = { ...patch, autoDispatch: true };

  assert.deepEqual(store.update(patch), updated);
  assert.deepEqual(new SettingsStore(filePath, "linux").get(), updated);
  assert.deepEqual(store.update({ defaultEffort: "medium" }), { ...updated, defaultEffort: "medium" });
  assert.deepEqual(store.update({ defaultEffort: "xhigh" }), { ...updated, defaultEffort: "xhigh" });
  assert.deepEqual(new SettingsStore(filePath, "linux").get(), { ...updated, defaultEffort: "xhigh" });
  assert.deepEqual(store.update({ defaultEffort: "auto" }), { ...updated, defaultEffort: "auto" });
  store.update({ writeSandbox: "workspace-write" });
  assert.equal(new SettingsStore(filePath, "win32").get().writeSandbox, "workspace-write");
});

test("fills in and persists the platform write sandbox for legacy settings", (t) => {
  const filePath = path.join(tempSettingsDir(t), "settings.json");
  for (const [platform, writeSandbox] of [["win32", "full-access"], ["linux", "workspace-write"]] as const) {
    fs.writeFileSync(filePath, '{"isolateWorktree":true}', "utf8");
    const store = new SettingsStore(filePath, platform);
    const migrated = { ...defaults, isolateWorktree: true, writeSandbox };
    assert.deepEqual(store.get(), migrated);
    assert.deepEqual(store.update({}), migrated);
    assert.equal(JSON.parse(fs.readFileSync(filePath, "utf8")).writeSandbox, writeSandbox);
  }
});

test("migrates legacy settings and keeps legacy updates compatible", (t) => {
  const filePath = path.join(tempSettingsDir(t), "settings.json");
  const store = new SettingsStore(filePath, "linux");
  const disabled = { ...defaults, dispatchMode: "off", autoDispatch: false };
  fs.writeFileSync(filePath, '{"autoDispatch":false}', "utf8");

  assert.deepEqual(store.get(), disabled);
  assert.deepEqual(store.update({}), disabled);
  assert.deepEqual(store.update({ autoDispatch: true }), defaults);
  const allCode = { ...defaults, dispatchMode: "all_code" };
  assert.deepEqual(store.update({ dispatchMode: "all_code", autoDispatch: false }), allCode);
  assert.deepEqual(store.update({ autoDispatch: true }), allCode);
  assert.deepEqual(store.update({ autoDispatch: false }), disabled);
  assert.deepEqual(new SettingsStore(filePath, "linux").get(), disabled);
});

test("migrates legacy ultra reasoning effort to xhigh", (t) => {
  const filePath = path.join(tempSettingsDir(t), "settings.json");
  const store = new SettingsStore(filePath, "linux");
  fs.writeFileSync(filePath, '{"defaultEffort":"ultra"}', "utf8");

  const migrated = { ...defaults, defaultEffort: "xhigh" };
  assert.deepEqual(store.get(), migrated);
  assert.deepEqual(store.update({}), migrated);
  assert.equal(JSON.parse(fs.readFileSync(filePath, "utf8")).defaultEffort, "xhigh");
});

test("defaults to automatic dispatch when the settings are invalid", (t) => {
  const filePath = path.join(tempSettingsDir(t), "settings.json");
  const store = new SettingsStore(filePath, "linux");

  for (const invalid of [
    "{",
    "null",
    '{"autoDispatch":"false"}',
    '{"dispatchMode":"manual","defaultEffort":"invalid","isolateWorktree":"true"}',
    '{"writeSandbox":"read-only"}',
  ]) {
    fs.writeFileSync(filePath, invalid, "utf8");
    assert.deepEqual(store.get(), defaults);
  }

  fs.writeFileSync(filePath, '{"dispatchMode":"manual","autoDispatch":false,"defaultEffort":"low","isolateWorktree":true}', "utf8");
  assert.deepEqual(store.get(), { ...defaults, dispatchMode: "off", defaultEffort: "low", isolateWorktree: true, autoDispatch: false });

  fs.writeFileSync(filePath, '{"dispatchMode":"off","autoDispatch":true}', "utf8");
  assert.deepEqual(store.get(), { ...defaults, dispatchMode: "off", autoDispatch: false });
});
