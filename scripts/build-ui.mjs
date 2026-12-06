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
        <label class="auto-dispatch" for="auto-dispatch-toggle">
          <span class="auto-dispatch-copy">
            <span id="auto-dispatch-label">自动派发 Codex（按复杂度）</span>
            <span id="auto-dispatch-hint" class="muted">中/复杂代码任务自动派给 Codex；简单小改由 Antigravity 直接完成</span>
          </span>
          <span class="auto-dispatch-control">
            <input id="auto-dispatch-toggle" type="checkbox" role="switch" aria-labelledby="auto-dispatch-label" aria-describedby="auto-dispatch-hint" checked>
            <span id="auto-dispatch-state" class="muted" aria-hidden="true">已开启</span>
          </span>
        </label>
      </section>
      <section class="panel" aria-labelledby="jobs-title">
        <h2 id="jobs-title">活动与近期任务</h2>
        <div id="jobs"></div>
      </section>
      <section class="panel telemetry" aria-labelledby="telemetry-title">
        <h2 id="telemetry-title">24 小时遥测</h2>
        <dl class="facts">
          <div><dt id="runs-label">运行次数</dt><dd id="run-count"></dd></div>
          <div><dt id="drop-label">额度消耗</dt><dd id="percent-drop"></dd></div>
        </dl>
        <h3 id="recent-runs-title">近期运行记录</h3>
        <div id="recent-runs"></div>
      </section>
    </div>
  </main>
  <script>${script}</script>
</body>
</html>
`;

await mkdir(new URL("dist/", root), { recursive: true });
await writeFile(new URL("dist/monitor.html", root), html);
