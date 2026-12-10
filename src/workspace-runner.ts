import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { DeltaChanges } from "./types.js";

const NOISE_PATTERNS: RegExp[] = [
  /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb|Cargo\.lock|poetry\.lock)$/i,
  /\.min\.(js|css)$/i,
  /(^|\/)(dist|build|coverage)\//i,
];

/**
 * Captures a Git tree hash using an isolated temporary `GIT_INDEX_FILE`
 * so the user's real staging area and `HEAD` remain untouched.
 */
export function captureGitTree(cwd: string, tmpIndexPath: string): string | null {
  try {
    fs.mkdirSync(path.dirname(tmpIndexPath), { recursive: true });
    const env = { ...process.env, GIT_INDEX_FILE: tmpIndexPath };
    execFileSync("git", ["add", "-A"], { cwd, env, stdio: "ignore", timeout: 15000 });
    const treeHash = execFileSync("git", ["write-tree"], {
      cwd,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 15000,
    }).trim();
    return treeHash || null;
  } catch {
    return null;
  }
}

/**
 * Computes dehydrated `numstat` + `-U1 -w` patch between two Git tree hashes,
 * filtering noisy lockfiles and minified/build outputs into `filteredSummary`.
 */
export function computeDeltaDiff(cwd: string, prevTree: string, currTree: string): DeltaChanges {
  if (!prevTree || !currTree || prevTree === currTree) {
    return { numstatLines: [], filteredSummary: [], patchText: "" };
  }

  let rawNumstat = "";
  try {
    rawNumstat = execFileSync("git", ["diff", "--numstat", prevTree, currTree], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 15000,
    });
  } catch {
    rawNumstat = "";
  }

  const numstatLines: string[] = [];
  const filteredSummary: string[] = [];
  const includePaths: string[] = [];

  for (const line of rawNumstat.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\t+/);
    if (parts.length < 3) continue;
    const [added, deleted, ...rest] = parts;
    const filePath = rest.join("\t");
    const formatted = `+${added} -${deleted} ${filePath}`;
    if (isNoisyFile(filePath)) {
      filteredSummary.push(formatted);
    } else {
      numstatLines.push(formatted);
      includePaths.push(filePath);
    }
  }

  let patchText = "";
  if (includePaths.length > 0) {
    try {
      patchText = execFileSync(
        "git",
        ["diff", "-U1", "-w", prevTree, currTree, "--", ...includePaths],
        {
          cwd,
          encoding: "utf8",
          maxBuffer: 10 * 1024 * 1024,
          stdio: ["ignore", "pipe", "ignore"],
          timeout: 15000,
        }
      );
    } catch {
      patchText = "";
    }
  }

  return { numstatLines, filteredSummary, patchText };
}

/**
 * Creates a detached Git worktree for parallel jobs and links optional
 * `.codex-worktree.json` paths (e.g. `.env`, `node_modules`) using junctions on Windows.
 */
export function prepareWorktree(cwd: string, jobId: string): string {
  const worktreePath = path.join(cwd, ".codex-runs", "worktrees", jobId);
  fs.mkdirSync(path.dirname(worktreePath), { recursive: true });
  execFileSync("git", ["worktree", "add", "--detach", worktreePath], {
    cwd,
    stdio: "ignore",
    timeout: 20000,
  });

  const configPath = path.join(cwd, ".codex-worktree.json");
  if (fs.existsSync(configPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(configPath, "utf8")) as { links?: string[] };
      for (const rel of raw.links ?? []) {
        linkWorkspaceEntry(cwd, worktreePath, rel);
      }
    } catch {
      // Ignore malformed optional worktree link config.
    }
  }

  return worktreePath;
}

/** Removes a detached worktree created by `prepareWorktree`. */
export function cleanupWorktree(cwd: string, worktreePath: string): boolean {
  try {
    execFileSync("git", ["worktree", "remove", "--force", worktreePath], {
      cwd,
      stdio: "ignore",
      timeout: 15000,
    });
    return true;
  } catch {
    return false;
  }
}

/** Removes expired bridge worktrees through Git, leaving active jobs alone. */
export function pruneExpiredWorktrees(
  cwd: string,
  activeJobIds?: ReadonlySet<string>,
  nowMs = Date.now(),
  retentionMs = 7 * 24 * 60 * 60 * 1000
): number {
  const runs = path.resolve(cwd, ".codex-runs");
  const root = path.join(runs, "worktrees");
  let entries: fs.Dirent[];
  try {
    if (!fs.lstatSync(runs).isDirectory() || !fs.lstatSync(root).isDirectory()) return 0;
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return 0;
  }

  const nameKey = (name: string) => process.platform === "win32" ? name.toLowerCase() : name;
  const activeNames = new Set(Array.from(activeJobIds ?? [], nameKey));
  const cutoff = nowMs - retentionMs;
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || activeNames.has(nameKey(entry.name))) continue;
    const worktreePath = path.join(root, entry.name);
    try {
      const stat = fs.lstatSync(worktreePath);
      if (stat.isDirectory() && stat.mtimeMs < cutoff && cleanupWorktree(cwd, worktreePath)) removed++;
    } catch {
      // A missing or inaccessible worktree can be skipped.
    }
  }

  try {
    execFileSync("git", ["worktree", "prune"], { cwd, stdio: "ignore", timeout: 15000 });
  } catch {
    // Git maintenance is best-effort.
  }
  return removed;
}

function linkWorkspaceEntry(sourceRoot: string, targetRoot: string, relPath: string): void {
  const src = path.resolve(sourceRoot, relPath);
  const dst = path.resolve(targetRoot, relPath);
  if (!fs.existsSync(src) || fs.existsSync(dst)) return;

  try {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    const stat = fs.statSync(src);
    if (stat.isDirectory()) {
      fs.symlinkSync(src, dst, process.platform === "win32" ? "junction" : "dir");
    } else {
      fs.symlinkSync(src, dst, "file");
    }
  } catch {
    // Ignore symlink permission errors.
  }
}

function isNoisyFile(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/");
  return NOISE_PATTERNS.some((re) => re.test(normalized));
}
