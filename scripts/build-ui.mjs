import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = new URL("../", import.meta.url);
const [bundle, css] = await Promise.all([
  build({
    absWorkingDir: fileURLToPath(root),
    entryPoints: ["src/ui/monitor-app.ts"],
    bundle: true,
    format: "iife",
    platform: "browser",
    minify: true,
    legalComments: "inline",
    write: false,
  }),
  readFile(new URL("src/ui/monitor.css", root), "utf8"),
]);

const script = bundle.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const html = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Codex 监控面板</title>
  <style>${css}</style>
</head>
<body>
  <main>
    <header class="toolbar">
      <h1 id="app-title">Codex 监控面板</h1>
      <div class="toolbar-actions">
        <button id="lang-toggle" type="button" class="compact" aria-label="Switch to English">EN</button>
        <button id="refresh" type="button" disabled>刷新</button>
      </div>
    </header>
    <p id="message" class="message" role="status">正在连接 Codex 监控面板…</p>
    <div id="dashboard" class="dashboard" hidden>
      <section class="panel" aria-labelledby="quota-title">
        <header class="section-header">
          <h2 id="quota-title">额度熔断器</h2>
          <span id="guard" class="badge"></span>
        </header>
        <dl class="facts">
          <div><dt id="plan-label">套餐类型</dt><dd id="plan"></dd></div>
          <div><dt id="credits-label">重置券</dt><dd id="credits"></dd></div>
        </dl>
        <div id="windows" class="windows"></div>
        <p id="pacing" class="pacing" hidden></p>
        <div class="dispatch-policy">
          <div class="dispatch-field">
            <label id="dispatch-mode-label" for="dispatch-mode-select">派发策略</label>
            <select id="dispatch-mode-select" aria-describedby="dispatch-mode-hint">
              <option value="auto">智能自动</option>
              <option value="all_code">全编程交给 Codex</option>
              <option value="review_only">仅只读审查</option>
              <option value="off">关闭自动（仅手动）</option>
            </select>
            <p id="dispatch-mode-hint" class="muted" aria-live="polite"></p>
          </div>
          <div class="dispatch-field">
            <label id="default-effort-label" for="default-effort-select">Codex 推理强度</label>
            <select id="default-effort-select">
              <option value="auto">自动</option>
              <option value="low">低 (省额度)</option>
              <option value="medium">中</option>
              <option value="high">高</option>
            </select>
          </div>
          <label class="worktree-setting" for="isolate-worktree-toggle">
            <div class="worktree-copy">
              <span id="isolate-worktree-label">Worktree 隔离</span>
              <span id="isolate-worktree-hint" class="muted">写任务在独立 Git worktree 中执行</span>
            </div>
            <div class="worktree-control">
              <span id="isolate-worktree-state" class="muted" aria-hidden="true">已关闭</span>
              <input id="isolate-worktree-toggle" type="checkbox" role="switch" aria-labelledby="isolate-worktree-label">
            </div>
          </label>
        </div>
      </section>
      <section class="panel" aria-labelledby="jobs-title">
        <header class="section-header">
          <h2 id="jobs-title">活动与近期任务</h2>
          <span id="jobs-count" class="count-pill" hidden></span>
        </header>
        <div id="jobs" class="scroll-box jobs-scroll"></div>
      </section>
      <section class="panel telemetry" aria-labelledby="telemetry-title">
        <h2 id="telemetry-title">24 小时遥测</h2>
        <dl class="facts">
          <div><dt id="runs-label">运行次数</dt><dd id="run-count"></dd></div>
          <div><dt id="drop-label">额度消耗</dt><dd id="percent-drop"></dd></div>
        </dl>
        <div class="subsection-header">
          <h3 id="recent-runs-title">近期运行记录</h3>
          <span id="recent-runs-count" class="count-pill" hidden></span>
        </div>
        <div id="recent-runs" class="scroll-box runs-scroll"></div>
      </section>
    </div>
  </main>
  <script>${script}</script>
</body>
</html>
`;

await mkdir(new URL("dist/", root), { recursive: true });
await writeFile(new URL("dist/monitor.html", root), html);
