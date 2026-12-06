import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { CodexConfigStore } from "../src/codex-config.js";

const unset = { model: null, reasoningEffort: null };

function tempStore(t: TestContext, source?: string): CodexConfigStore {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-bridge-config-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new CodexConfigStore(path.join(dir, "config.toml"));
  if (source !== undefined) fs.writeFileSync(store.filePath, source, "utf8");
  return store;
}

test("reads the current top-level model and extra-high reasoning effort", (t) => {
  const store = tempStore(t, [
    '# model = "commented-out"',
    '  model = "custom\\u0023model" # environment override',
    'model_reasoning_effort = "xhigh"',
    '[profiles.dev]',
    'model = "profile-model"',
    'model_reasoning_effort = "low"',
  ].join("\n"));

  assert.deepEqual(store.read(), { model: "custom#model", reasoningEffort: "xhigh" });
  fs.writeFileSync(store.filePath, "model = 'external-model'\nmodel_reasoning_effort = \"unsupported\"\n");
  assert.deepEqual(store.read(), { model: "external-model", reasoningEffort: null });
});

test("updates settings in place and keeps comments, Windows paths, line endings, and sections verbatim", (t) => {
  const source = [
    "\uFEFF# User settings",
    '  model  =  "old"  # chosen model',
    'notify = ["C:\\\\Program Files\\\\My Tools\\\\notify.exe", "[#]"]',
    'model_reasoning_effort="high" # effort comment',
    "",
    '[mcp_servers."tools"] # keep this',
    "command = 'C:\\Program Files\\My Tools\\server.exe'",
    'model = "nested-model"',
    'model_reasoning_effort = "low"',
  ].join("\r\n");
  const store = tempStore(t, source);

  assert.deepEqual(store.update({ model: 'custom"model\\stable', reasoningEffort: "xhigh" }), {
    model: 'custom"model\\stable',
    reasoningEffort: "xhigh",
  });
  assert.equal(fs.readFileSync(store.filePath, "utf8"), source
    .replace('"old"', '"custom\\"model\\\\stable"')
    .replace('"high"', '"xhigh"'));
  assert.deepEqual(fs.readdirSync(path.dirname(store.filePath)), ["config.toml"]);
});

test("inserts missing root keys before the first section and ignores matching section keys", (t) => {
  const root = '# Header\nnotify = ["notify.exe"]\n\n';
  const sections = '  [[profiles.dev]]\nmodel = "nested"\nmodel_reasoning_effort = "low"\n';
  const store = tempStore(t, root + sections);
  assert.deepEqual(store.read(), unset);

  assert.deepEqual(store.update({ model: "custom", reasoningEffort: "medium" }), {
    model: "custom",
    reasoningEffort: "medium",
  });
  assert.equal(fs.readFileSync(store.filePath, "utf8"),
    root + 'model = "custom"\nmodel_reasoning_effort = "medium"\n' + sections);
});

test("ignores assignment and header lookalikes inside multiline top-level values", (t) => {
  const root = [
    'instructions = """',
    'model = "ignored"',
    "[not-a-section]",
    '"""',
    "notify = [",
    '  "notify.exe", # [comment]',
    "]",
    "",
  ].join("\n");
  const section = '[profiles.dev]\nmodel_reasoning_effort = "low"\n';
  const store = tempStore(t, root + 'model = "custom"\n' + section);

  assert.deepEqual(store.read(), { model: "custom", reasoningEffort: null });
  assert.deepEqual(store.update({ reasoningEffort: "high" }), { model: "custom", reasoningEffort: "high" });
  assert.equal(fs.readFileSync(store.filePath, "utf8"),
    root + 'model = "custom"\nmodel_reasoning_effort = "high"\n' + section);
});

test("appends a missing key after the last top-level line without a trailing newline", (t) => {
  const store = tempStore(t, 'model = "keep-this"');
  assert.deepEqual(store.update({ reasoningEffort: "low" }), { model: "keep-this", reasoningEffort: "low" });
  assert.equal(fs.readFileSync(store.filePath, "utf8"), 'model = "keep-this"\nmodel_reasoning_effort = "low"\n');
});

test("reads missing files without throwing and creates parent directories on update", (t) => {
  const filePath = path.join(path.dirname(tempStore(t).filePath), ".codex", "config.toml");
  const store = new CodexConfigStore(filePath);
  assert.deepEqual(store.read(), unset);
  assert.deepEqual(store.update({}), unset);
  assert.equal(fs.existsSync(filePath), false);

  assert.deepEqual(store.update({ reasoningEffort: "xhigh" }), { model: null, reasoningEffort: "xhigh" });
  assert.equal(fs.readFileSync(filePath, "utf8"), 'model_reasoning_effort = "xhigh"\n');
});

test("resolves config paths from CODEX_CONFIG_PATH, CODEX_HOME, or the home directory", (t) => {
  const override = process.env.CODEX_CONFIG_PATH;
  const codexHome = process.env.CODEX_HOME;
  t.after(() => {
    if (override === undefined) delete process.env.CODEX_CONFIG_PATH;
    else process.env.CODEX_CONFIG_PATH = override;
    if (codexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = codexHome;
  });

  const { filePath } = tempStore(t);
  process.env.CODEX_HOME = path.dirname(filePath);
  process.env.CODEX_CONFIG_PATH = path.join(process.env.CODEX_HOME, "override.toml");
  assert.equal(new CodexConfigStore().filePath, process.env.CODEX_CONFIG_PATH);
  delete process.env.CODEX_CONFIG_PATH;
  assert.equal(new CodexConfigStore().filePath, filePath);
  delete process.env.CODEX_HOME;
  assert.equal(new CodexConfigStore().filePath, path.join(os.homedir(), ".codex", "config.toml"));
});
