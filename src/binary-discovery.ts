import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface DiscoveryEnv {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  whichResolver?: () => string[];
}

/**
 * Discovers the runnable local `codex` binary in priority order:
 * 1. `CODEX_BINARY_PATH` environment variable
 * 2. `codex` found on `PATH` (skipping inaccessible WindowsApps stubs)
 * 3. Windows Codex Desktop unpacked binary under `%LOCALAPPDATA%\OpenAI\Codex\bin\*\codex.exe`
 */
export function discoverCodexBinary(options: DiscoveryEnv = {}): string {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;

  const explicit = env.CODEX_BINARY_PATH?.trim();
  if (explicit) {
    if (isRunnableFile(explicit)) {
      return explicit;
    }
    throw new Error(`CODEX_BINARY_PATH is set to "${explicit}", but the file does not exist.`);
  }

  const fromPath = options.whichResolver
    ? options.whichResolver()
    : resolveFromPath(platform, env);

  for (const candidate of fromPath) {
    if (platform === "win32" && isInaccessibleWindowsAppsPath(candidate)) {
      continue;
    }
    if (isRunnableFile(candidate)) {
      return candidate;
    }
  }

  if (platform === "win32") {
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData) {
      const desktopBin = findLatestWindowsDesktopCodex(localAppData);
      if (desktopBin) {
        return desktopBin;
      }
    }
  }

  throw new Error(
    "Could not locate a runnable `codex` binary. Install OpenAI Codex CLI/Desktop or set CODEX_BINARY_PATH."
  );
}

/** Scans `%LOCALAPPDATA%\OpenAI\Codex\bin\*\codex.exe` and picks the newest binary by mtime. */
export function findLatestWindowsDesktopCodex(localAppData: string): string | null {
  const binRoot = path.join(localAppData, "OpenAI", "Codex", "bin");
  if (!fs.existsSync(binRoot)) {
    return null;
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(binRoot, { withFileTypes: true });
  } catch {
    return null;
  }

  const candidates: Array<{ filePath: string; mtimeMs: number }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const exePath = path.join(binRoot, entry.name, "codex.exe");
    try {
      const stat = fs.statSync(exePath);
      if (stat.isFile()) {
        candidates.push({ filePath: exePath, mtimeMs: stat.mtimeMs });
      }
    } catch {
      // Ignore unreadable entries.
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates[0]?.filePath ?? null;
}

function resolveFromPath(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  try {
    const cmd = platform === "win32" ? "where.exe" : "which";
    const out = execFileSync(cmd, ["codex"], {
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    });
    return out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function isInaccessibleWindowsAppsPath(filePath: string): boolean {
  return /\\Program Files\\WindowsApps\\OpenAI\.Codex_/i.test(filePath);
}

function isRunnableFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}
