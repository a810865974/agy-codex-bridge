import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { SettingsStore } from "../src/settings.js";

function tempSettingsDir(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-bridge-settings-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("defaults to automatic dispatch when the settings file is missing", (t) => {
  const store = new SettingsStore(path.join(tempSettingsDir(t), "settings.json"));
  assert.deepEqual(store.get(), { autoDispatch: true });
});

test("persists disabling and re-enabling automatic dispatch", (t) => {
  const filePath = path.join(tempSettingsDir(t), "config", "settings.json");
  const store = new SettingsStore(filePath);

  assert.deepEqual(store.update({ autoDispatch: false }), { autoDispatch: false });
  assert.deepEqual(new SettingsStore(filePath).get(), { autoDispatch: false });
  assert.deepEqual(store.update({}), { autoDispatch: false });

  assert.deepEqual(store.update({ autoDispatch: true }), { autoDispatch: true });
  assert.deepEqual(new SettingsStore(filePath).get(), { autoDispatch: true });
});

test("defaults to automatic dispatch when the settings are invalid", (t) => {
  const filePath = path.join(tempSettingsDir(t), "settings.json");
  const store = new SettingsStore(filePath);

  for (const invalid of ["{", "null", '{"autoDispatch":"false"}']) {
    fs.writeFileSync(filePath, invalid, "utf8");
    assert.deepEqual(store.get(), { autoDispatch: true });
  }
});
