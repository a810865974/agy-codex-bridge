import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { CodexModel } from "../src/codex-rpc.js";
import {
  buildAnchoredPrompt,
  diffTokenUsage,
  downgradeHealEffort,
  normalizeAnchors,
  normalizeRunTitle,
  PROMPT_MAX_CHARS,
  PROMPT_WARN_CHARS,
  resolveSupportedEffort,
} from "../src/dispatch-helpers.js";
import type { FileAnchor, TokenUsage } from "../src/types.js";

test("preserves CJK titles up to 24 grapheme clusters", () => {
  assert.equal(normalizeRunTitle("环形额度"), "环形额度");
  assert.equal(normalizeRunTitle("重置券对齐"), "重置券对齐");
  const title = "圆环排版讨论".repeat(4);
  assert.equal(normalizeRunTitle(title), title);
  assert.equal(normalizeRunTitle(`${title}稿`), title);
});

test("trims run titles and collapses internal whitespace", () => {
  assert.equal(normalizeRunTitle(" \tUI \n 修复  "), "UI 修复");
  const prefix = "a".repeat(23);
  assert.equal(normalizeRunTitle(`${prefix}   修复`), prefix);
});

test("preserves whole grapheme clusters when truncating run titles", () => {
  const prefix = "a".repeat(22);
  const title = `${prefix}👩‍💻e\u0301`;
  assert.equal(normalizeRunTitle(`${title}X`), title);
  assert.equal(normalizeRunTitle("abcdefghijklmnopqrstuvwxyz"), "abcdefghijklmnopqrstuvwx");
});

test("omits missing or blank run titles", () => {
  assert.equal(normalizeRunTitle(), undefined);
  assert.equal(normalizeRunTitle(""), undefined);
  assert.equal(normalizeRunTitle(" \t\n "), undefined);
});

const priorUsage: TokenUsage = {
  inputTokens: 120, cachedInputTokens: 40, outputTokens: 30, reasoningOutputTokens: 10, totalTokens: 150,
};

test("uses the current token usage when a round has no baseline", () => {
  assert.deepEqual(diffTokenUsage(priorUsage), priorUsage);
  assert.equal(diffTokenUsage(undefined, priorUsage), undefined);
});

test("subtracts cumulative token usage field by field", () => {
  const current = {
    inputTokens: 200, cachedInputTokens: 100, outputTokens: 60, reasoningOutputTokens: 13, totalTokens: 260,
  };
  assert.deepEqual(diffTokenUsage(current, priorUsage), {
    inputTokens: 80, cachedInputTokens: 60, outputTokens: 30, reasoningOutputTokens: 3, totalTokens: 110,
  });
});

test("clamps regressing token counts and preserves optional reasoning counts", () => {
  const current = { inputTokens: 20, cachedInputTokens: 5, outputTokens: 2, totalTokens: 22 };
  const zero = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, totalTokens: 0 };
  assert.deepEqual(diffTokenUsage(current, priorUsage), zero);
  assert.deepEqual(diffTokenUsage({ ...current, reasoningOutputTokens: 1 }, priorUsage), {
    ...zero, reasoningOutputTokens: 0,
  });
  assert.deepEqual(diffTokenUsage({ ...current, reasoningOutputTokens: 1 }, current), {
    ...zero, reasoningOutputTokens: 1,
  });
});

test("sorts and merges overlapping or adjacent anchors across slash styles", () => {
  const anchors: FileAnchor[] = [
    { path: "src/index.ts", lines: "19" },
    { path: "src\\index.ts", lines: "12-15", note: "check exports" },
    { path: "src/index.ts", lines: "10-11", note: "entry point" },
    { path: "src/index.ts", lines: "13-14", note: "check exports" },
    { path: "src/index.ts", lines: "15-17", note: " " },
    { path: "src/other.ts", lines: "11-12" },
  ];
  assert.deepEqual(normalizeAnchors(anchors), [
    { path: "src/index.ts", lines: "10-17", note: "entry point; check exports" },
    { path: "src/index.ts", lines: "19" },
    { path: "src/other.ts", lines: "11-12" },
  ]);
  assert.equal(anchors[2].lines, "10-11");
});

test("preserves distinct nonnumeric and empty anchors and removes duplicates", () => {
  const anchors: FileAnchor[] = [
    { path: "src/test.ts", lines: "", note: "empty range" },
    { path: "src/test.ts", note: "entire file" },
    { path: "src/test.ts", lines: "setup" },
    { path: "src/test.ts", lines: "9-2" },
  ];
  assert.deepEqual(normalizeAnchors([...anchors, ...anchors, { path: "src\\test.ts", lines: "setup" }]), anchors);
  assert.deepEqual(normalizeAnchors(), []);
});

test("builds prompts with normalized anchors and local verification guidance", () => {
  const prompt = buildAnchoredPrompt("Update the entry point.", [
    { path: "src/index.ts", lines: "5" },
    { path: "src/index.ts", lines: "6-9" },
  ], "npm.cmd test", "win32");
  assert.ok(prompt.startsWith("Update the entry point."));
  assert.match(prompt, /- src\/index\.ts#L5-9/);
  assert.match(prompt, /`npm\.cmd test`/);
  assert.ok(prompt.includes("Do NOT run the full verification suite yourself; the bridge executes verify_cmd locally at zero token cost immediately after your turn and runs 1 auto-heal round if needed. Only run a targeted single-file check when strictly necessary."));
  assert.ok(prompt.includes("Get-Content -Encoding UTF8 <path> | Select-Object -Skip <n> -First <m>"));
  assert.equal(buildAnchoredPrompt("Task only", undefined, undefined, "linux"), "Task only");
  assert.match(buildAnchoredPrompt("Windows task", undefined, undefined, "win32"), /ConstrainedLanguage/);
});

test("uses the Windows search fallback only when ripgrep is unavailable", () => {
  const fallback = "rg is unavailable on this machine; use git grep or Select-String instead of rg.";
  assert.ok(buildAnchoredPrompt("Task", undefined, undefined, { platform: "win32", hasRg: false }).includes(fallback));
  assert.ok(!buildAnchoredPrompt("Task", undefined, undefined, { platform: "win32", hasRg: true }).includes(fallback));
  assert.ok(!buildAnchoredPrompt("Task", undefined, undefined, { platform: "linux", hasRg: false }).includes(fallback));
});

test("uses the verification list ahead of the legacy command", () => {
  const prompt = buildAnchoredPrompt("Task", undefined, "legacy", { platform: "linux", verifyCmds: ["first", "second"] });
  assert.match(prompt, /Acceptance check: `first`, `second`/);
  assert.doesNotMatch(prompt, /legacy/);
  assert.match(prompt, /Only run a targeted single-file check/);
  assert.match(buildAnchoredPrompt("Task", undefined, "legacy", { platform: "linux", verifyCmds: [] }), /`legacy`/);
});

test("inlines numbered UTF-8 slices for read-only prompts within both budgets", (t) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "codex-bridge-prompt-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  fs.writeFileSync(path.join(cwd, "sample.txt"), "\uFEFF" +
    Array.from({ length: 101 }, (_, i) => `第${i + 1}行`).join("\r\n") + "\r\n");
  const options = { platform: "linux", sandbox: "read-only", cwd } as const;
  const anchors = [
    { path: "sample.txt", lines: "1-70" },
    { path: "sample.txt", lines: "60-100" },
    { path: "sample.txt", note: "general context" },
  ];
  const prompt = buildAnchoredPrompt("Review", anchors, undefined, options);
  assert.match(prompt, /disk-writing build, typecheck, or test commands/);
  assert.match(prompt, /8–10 read-only tool calls/);
  assert.match(prompt, /path:line evidence and counter-risks/);
  assert.match(prompt, /sample\.txt#L1-100\n1: 第1行\n2: 第2行/);
  assert.match(prompt, /\n100: 第100行$/);
  assert.doesNotMatch(buildAnchoredPrompt("Review", [...anchors, { path: "sample.txt", lines: "101" }], undefined, options), /Anchored file excerpts/);
  assert.doesNotMatch(buildAnchoredPrompt("Review", anchors, undefined, { ...options, sandbox: "workspace-write" }), /Anchored file excerpts/);

  const base = buildAnchoredPrompt("Review", anchors, undefined, { ...options, cwd: undefined });
  const padded = "x".repeat(PROMPT_MAX_CHARS - prompt.length);
  assert.equal(buildAnchoredPrompt(padded + "Review", anchors, undefined, options).length, PROMPT_MAX_CHARS);
  assert.equal(buildAnchoredPrompt(padded + "xReview", anchors, undefined, options), padded + "x" + base);
  assert.equal(PROMPT_WARN_CHARS, 8000);
  assert.equal(PROMPT_MAX_CHARS, 12000);
});

test("downgrades only high and ultra reasoning efforts for healing", () => {
  assert.equal(downgradeHealEffort("ultra"), "high");
  assert.equal(downgradeHealEffort("high"), "medium");
  assert.equal(downgradeHealEffort("medium"), "medium");
  assert.equal(downgradeHealEffort("low"), "low");
});

test("resolves effort against the explicit model or the default, preferring lower ties", () => {
  const models: CodexModel[] = [
    { id: "other", displayName: "Other", isDefault: false, supportedEfforts: ["high", "low"] },
    { id: "default", displayName: "Default", isDefault: true, supportedEfforts: ["medium", "xhigh"] },
    { id: "empty", displayName: "Empty", isDefault: false, supportedEfforts: [] },
    { id: "unknown-effort", displayName: "Unknown", isDefault: false, supportedEfforts: ["minimal"] },
  ];
  assert.deepEqual(resolveSupportedEffort("ultra", undefined, models), { effort: "ultra" });
  assert.deepEqual(resolveSupportedEffort("high", undefined, models), { effort: "medium", adjustedFrom: "high" });
  assert.deepEqual(resolveSupportedEffort("medium", "other", models), { effort: "low", adjustedFrom: "medium" });
  assert.deepEqual(resolveSupportedEffort("ultra", "other", models), { effort: "high", adjustedFrom: "ultra" });
  for (const model of ["missing", "empty", "unknown-effort"]) {
    assert.deepEqual(resolveSupportedEffort("ultra", model, models), { effort: "ultra" });
  }
  assert.deepEqual(resolveSupportedEffort("high", undefined, []), { effort: "high" });
});
