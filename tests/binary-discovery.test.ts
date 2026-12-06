import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { discoverCodexBinary, findLatestWindowsDesktopCodex } from "../src/binary-discovery.js";

test("respects CODEX_BINARY_PATH override when file exists", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-bin-test-"));
  const fakeExe = path.join(tmpDir, "codex.exe");
  fs.writeFileSync(fakeExe, "stub");

  try {
    const resolved = discoverCodexBinary({
      env: { CODEX_BINARY_PATH: fakeExe },
      platform: "win32",
      whichResolver: () => [],
    });
    assert.equal(resolved, fakeExe);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("skips WindowsApps stub and selects newest unpacked Codex Desktop binary", () => {
  const tmpLocal = fs.mkdtempSync(path.join(os.tmpdir(), "codex-localappdata-"));
  const oldDir = path.join(tmpLocal, "OpenAI", "Codex", "bin", "hash_old");
  const newDir = path.join(tmpLocal, "OpenAI", "Codex", "bin", "hash_new");
  fs.mkdirSync(oldDir, { recursive: true });
  fs.mkdirSync(newDir, { recursive: true });

  const oldExe = path.join(oldDir, "codex.exe");
  const newExe = path.join(newDir, "codex.exe");
  fs.writeFileSync(oldExe, "old");
  fs.writeFileSync(newExe, "new");
  fs.utimesSync(oldExe, new Date(1000), new Date(1000));
  fs.utimesSync(newExe, new Date(2000), new Date(2000));

  try {
    assert.equal(findLatestWindowsDesktopCodex(tmpLocal), newExe);

    const resolved = discoverCodexBinary({
      env: { LOCALAPPDATA: tmpLocal },
      platform: "win32",
      whichResolver: () => [
        "C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1201.5006.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe",
      ],
    });
    assert.equal(resolved, newExe);
  } finally {
    fs.rmSync(tmpLocal, { recursive: true, force: true });
  }
});
