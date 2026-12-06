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
export function cleanupWorktree(cwd: string, worktreePath: string): void {
  try {
    execFileSync("git", ["worktree", "remove", "--force", worktreePath], {
      cwd,
      stdio: "ignore",
      timeout: 15000,
    });
  } catch {
    // Best-effort cleanup.
  }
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
