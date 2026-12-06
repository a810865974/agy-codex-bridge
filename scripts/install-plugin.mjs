import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const targetDir = path.join(os.homedir(), ".gemini", "config", "plugins", "agy-codex-bridge");
const linkDeps = process.argv.includes("--link-deps");

const requiredDist = ["mcp-server.mjs", "monitor.html"].map((f) => path.join(root, "dist", f));
for (const file of requiredDist) {
  if (!fs.existsSync(file)) {
    console.error(`Missing build artifact: ${file}\nPlease run "npm run build" first.`);
    process.exit(1);
  }
}

// Antigravity's plugin scanner skips top-level Windows junctions/symlinks,
// so always ensure the plugin root is a real directory.
if (fs.existsSync(targetDir)) {
  const stat = fs.lstatSync(targetDir);
  if (stat.isSymbolicLink()) {
    fs.rmSync(targetDir, { recursive: true, force: true });
  }
}
fs.mkdirSync(targetDir, { recursive: true });

for (const file of ["plugin.json", "mcp_config.json", "package.json", "package-lock.json", "README.md"]) {
  const src = path.join(root, file);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(targetDir, file));
  }
}

for (const dir of ["rules", "dist"]) {
  const src = path.join(root, dir);
  const dest = path.join(targetDir, dir);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(src, dest, { recursive: true });
}

const targetNodeModules = path.join(targetDir, "node_modules");
const sourceNodeModules = path.join(root, "node_modules");

if (linkDeps) {
  if (!fs.existsSync(sourceNodeModules)) {
    console.error("Missing repo node_modules. Run `npm install` before `--link-deps`.");
    process.exit(1);
  }
  fs.rmSync(targetNodeModules, { recursive: true, force: true });
  fs.symlinkSync(sourceNodeModules, targetNodeModules, process.platform === "win32" ? "junction" : "dir");
  console.log(`Linked node_modules -> ${sourceNodeModules}`);
} else {
  if (fs.existsSync(targetNodeModules) && fs.lstatSync(targetNodeModules).isSymbolicLink()) {
    fs.rmSync(targetNodeModules, { recursive: true, force: true });
  }
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  console.log("Installing runtime dependencies in plugin directory...");
  execFileSync(npmCmd, ["install", "--omit=dev", "--no-audit", "--no-fund"], {
    cwd: targetDir,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
}

console.log(`\nInstalled agy-codex-bridge to: ${targetDir}`);
console.log("Restart or refresh MCP servers in Antigravity if an older version is already running.");
