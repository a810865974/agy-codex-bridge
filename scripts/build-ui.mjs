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
          <h2 id="quota-title">Codex 调度台</h2>
        </header>
        <div class="quota-hero">
          <div class="quota-ring">
            <svg viewBox="0 0 100 100" fill="none" stroke-width="8" aria-hidden="true">
              <circle class="quota-ring-track" cx="50" cy="50" r="42"></circle>
              <circle id="quota-ring-fill" cx="50" cy="50" r="42" stroke-linecap="round"
                pathLength="100" transform="rotate(-90 50 50)"></circle>
            </svg>
            <div class="quota-ring-text">
              <strong id="quota-percent"></strong>
              <span id="quota-window-label"></span>
            </div>
          </div>
          <dl class="quota-facts">
            <div>
              <dt id="plan-label">套餐类型</dt>
              <dd class="quota-plan"><span id="plan"></span></dd>
            </div>
            <div>
              <dt id="credits-label">重置券</dt>
              <dd id="credits"></dd>
            </div>
            <div class="quota-reset">
              <dt id="quota-reset-label">下次周期刷新</dt>
              <dd id="quota-reset"></dd>
            </div>
          </dl>
        </div>
        <div id="secondary-window" class="quota-secondary" hidden></div>
        <div class="dispatch-policy">
          <div id="dispatch-mode-field" class="dispatch-field">
            <label id="dispatch-mode-label" for="dispatch-mode-select">派发策略</label>
            <div class="custom-select" data-select="dispatch-mode">
              <button id="dispatch-mode-select" type="button" class="select-trigger" aria-haspopup="listbox" aria-expanded="false">
                <span class="select-value">智能自动</span>
              </button>
              <ul id="dispatch-mode-menu" class="select-menu" role="listbox" aria-labelledby="dispatch-mode-label" hidden></ul>
            </div>
          </div>
          <div class="dispatch-split">
            <div class="dispatch-field">
              <label id="codex-model-label" for="codex-model-trigger">Codex 模型</label>
              <div class="custom-select" data-select="codex-model">
                <button id="codex-model-trigger" type="button" class="select-trigger" aria-haspopup="listbox" aria-expanded="false" aria-controls="codex-model-menu" disabled>
                  <span class="select-value">默认</span>
                </button>
                <ul id="codex-model-menu" class="select-menu" role="listbox" aria-labelledby="codex-model-label" hidden></ul>
              </div>
            </div>
            <div class="dispatch-field">
              <label id="default-effort-label" for="default-effort-trigger">推理强度</label>
              <div class="custom-select" data-select="default-effort">
                <button id="default-effort-trigger" type="button" class="select-trigger" aria-haspopup="listbox" aria-expanded="false" aria-controls="default-effort-menu">
                  <span class="select-value">自动</span>
                </button>
                <ul id="default-effort-menu" class="select-menu" role="listbox" aria-labelledby="default-effort-label" hidden></ul>
              </div>
            </div>
          </div>
          <label id="worktree-setting-row" class="worktree-setting" for="isolate-worktree-toggle">
            <span id="isolate-worktree-label">Worktree 隔离</span>
            <div class="worktree-control">
              <span id="isolate-worktree-state" class="muted" aria-hidden="true">已关闭</span>
              <input id="isolate-worktree-toggle" type="checkbox" role="switch" aria-labelledby="isolate-worktree-label">
            </div>
          </label>
          <label id="write-sandbox-setting-row" class="worktree-setting" for="write-sandbox-toggle">
            <span id="write-sandbox-label">写入沙箱</span>
            <div class="worktree-control">
              <span id="write-sandbox-state" class="muted" aria-hidden="true">工作区沙箱</span>
              <input id="write-sandbox-toggle" type="checkbox" role="switch" aria-labelledby="write-sandbox-label">
            </div>
          </label>
        </div>
      </section>
      <section class="panel telemetry" aria-labelledby="recent-runs-title">
        <header class="section-header">
          <h2 id="recent-runs-title">运行记录</h2>
          <div class="header-meta">
            <span id="completed-runs-count" class="count-pill"></span>
            <span id="telemetry-drop" class="muted-pill"></span>
          </div>
        </header>
        <div id="recent-runs" class="scroll-box runs-scroll"></div>
      </section>
    </div>
  </main>
  <div id="ui-tooltip" class="ui-tooltip" role="tooltip" hidden></div>
  <script>${script}</script>
</body>
</html>
`;

await mkdir(new URL("dist/", root), { recursive: true });
await writeFile(new URL("dist/monitor.html", root), html);
