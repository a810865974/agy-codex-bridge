import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import { z } from "zod/v4";
import type { MonitorPayload } from "../mcp-server.js";
import type { BridgeSettings, DefaultEffortSetting, DispatchMode } from "../settings.js";

type Locale = "zh" | "en";
type StatusKey =
  | "connecting"
  | "loading"
  | "refreshing"
  | "cancelling"
  | "savingSettings"
  | "settingsSaved"
  | "connectError"
  | "loadError"
  | "updateError"
  | "updateRetryError"
  | "fileViewerUnavailable"
  | "artifactOpenError";

const MESSAGES = {
  zh: {
    htmlLang: "zh-CN",
    appTitle: "Codex 监控面板",
    langToggle: "EN",
    langToggleAria: "Switch to English",
    refresh: "刷新",
    quotaTitle: "额度熔断器",
    dispatchModeLabel: "派发策略",
    dispatchModes: {
      auto: { label: "智能自动", hint: "小改由 Antigravity 完成，中等及复杂编码交给 Codex。" },
      all_code: { label: "全编程交给 Codex", hint: "所有代码和测试修改都交给 Codex。" },
      review_only: { label: "仅只读审查", hint: "Antigravity 修改代码，Codex 只读审查非简单改动。" },
      off: { label: "关闭自动（仅手动）", hint: "Antigravity 直接处理，仅在你明确要求时派发。" },
    },
    defaultEffortLabel: "Codex 推理强度",
    effortOptions: { auto: "自动", low: "低 (省额度)", medium: "中", high: "高" },
    isolateWorktreeLabel: "Worktree 隔离",
    isolateWorktreeHint: "写任务在独立 Git worktree 中执行",
    isolateWorktreeOn: "已开启",
    isolateWorktreeOff: "已关闭",
    planLabel: "套餐类型",
    creditsLabel: "重置券",
    jobsTitle: "活动与近期任务",
    telemetryTitle: "24 小时遥测",
    runsLabel: "运行次数",
    dropLabel: "额度消耗",
    recentRunsTitle: "近期运行记录",
    recentRunsAria: "近期 Codex 运行记录",
    connecting: "正在连接 Codex 监控面板…",
    loading: "正在加载监控面板…",
    refreshing: "正在刷新…",
    cancelling: "正在取消任务…",
    savingSettings: "正在保存设置…",
    settingsSaved: "设置已保存。",
    connectError: "无法连接到 MCP Apps 宿主。",
    loadError: "无法加载监控面板，请点击“刷新”重试。",
    updateError: "无法更新监控面板。",
    updateRetryError: "无法更新监控面板，请重试。",
    fileViewerUnavailable: "当前视图不支持打开文件预览。",
    artifactOpenError: "无法打开该工件文件。",
    unknown: "未知",
    quotaUnavailable: "当前无法获取额度信息。",
    noWindows: "未返回速率限制窗口。",
    resetUnavailable: "重置时间不可用",
    windowLabels: { week: "周额度", "5h": "5 小时" } as Record<string, string>,
    guardLabels: {
      GREEN: "GREEN 正常",
      YELLOW: "YELLOW 降档",
      RED: "RED 熔断",
      UNKNOWN: "UNKNOWN 未知",
    } as Record<string, string>,
    formatWindowLabel: (label: string) => label,
    formatResetAt: (time: string) => `${time} 重置`,
    formatPacing: (warning: string) => `24 小时消耗预警 · ${warning}`,
    noJobs: "当前桥接会话暂无任务。",
    cancel: "取消",
    cancelJobAria: (jobId: string) => `取消任务 ${jobId}`,
    threadPrefix: "线程 ",
    pending: "等待中",
    verifyNone: "未校验",
    verifyPassed: "校验通过",
    verifyFailed: (code: number | null) => `校验失败${code === null ? "" : ` (${code})`}`,
    formatJobMeta: (round: number, effort: string, sandbox: string, verify: string) =>
      `第 ${round} 轮 · ${effort} · ${sandbox} · ${verify}`,
    jobStatuses: {
      running: "运行中",
      completed: "已完成",
      failed: "失败",
      cancelled: "已取消",
      circuit_open: "熔断拦截",
      max_rounds_reached: "已达轮次上限",
    } as Record<string, string>,
    artifactLabels: {
      diff: "差异 Diff",
      verifyLog: "验证日志",
      codexLog: "Codex 日志",
    },
    noRuns: "暂无运行记录。",
    tableHeaders: ["时间", "事件", "耗时", "额度"] as const,
    events: {
      dispatch: "派发任务",
      whip: "追问返修",
      circuit_open: "熔断拦截",
    } as Record<string, string>,
  },
  en: {
    htmlLang: "en",
    appTitle: "Codex Monitor",
    langToggle: "中文",
    langToggleAria: "切换到中文",
    refresh: "Refresh",
    quotaTitle: "Quota Guard",
    dispatchModeLabel: "Dispatch policy",
    dispatchModes: {
      auto: { label: "Auto (by complexity)", hint: "Antigravity handles small edits. Codex handles larger coding tasks." },
      all_code: { label: "All coding to Codex", hint: "Codex handles all code and test edits." },
      review_only: { label: "Review only (read-only)", hint: "Antigravity edits. Codex reviews non-trivial changes in read-only mode." },
      off: { label: "Off (manual only)", hint: "Antigravity handles edits. Codex runs when you ask." },
    },
    defaultEffortLabel: "Codex reasoning effort",
    effortOptions: { auto: "Auto", low: "Low (save quota)", medium: "Medium", high: "High" },
    isolateWorktreeLabel: "Worktree isolation",
    isolateWorktreeHint: "Run write tasks in an isolated Git worktree",
    isolateWorktreeOn: "ON",
    isolateWorktreeOff: "OFF",
    planLabel: "Plan",
    creditsLabel: "Reset credits",
    jobsTitle: "Active & recent jobs",
    telemetryTitle: "24h telemetry",
    runsLabel: "Runs",
    dropLabel: "Quota drop",
    recentRunsTitle: "Recent runs",
    recentRunsAria: "Recent Codex runs",
    connecting: "Connecting to Codex Monitor…",
    loading: "Loading monitor…",
    refreshing: "Refreshing…",
    cancelling: "Cancelling job…",
    savingSettings: "Saving settings…",
    settingsSaved: "Settings saved.",
    connectError: "Could not connect to the MCP Apps host.",
    loadError: "Could not load the monitor. Try Refresh.",
    updateError: "Could not update the monitor.",
    updateRetryError: "Could not update the monitor. Try again.",
    fileViewerUnavailable: "The file viewer is unavailable in this view.",
    artifactOpenError: "Could not open the artifact.",
    unknown: "Unknown",
    quotaUnavailable: "Quota is currently unavailable.",
    noWindows: "No rate-limit windows reported.",
    resetUnavailable: "Reset time unavailable",
    windowLabels: {} as Record<string, string>,
    guardLabels: {
      GREEN: "GREEN",
      YELLOW: "YELLOW",
      RED: "RED",
      UNKNOWN: "UNKNOWN",
    } as Record<string, string>,
    formatWindowLabel: (label: string) => `${label} window`,
    formatResetAt: (time: string) => `Resets ${time}`,
    formatPacing: (warning: string) => `24h pacing alert · ${warning}`,
    noJobs: "No jobs in this bridge session.",
    cancel: "Cancel",
    cancelJobAria: (jobId: string) => `Cancel job ${jobId}`,
    threadPrefix: "Thread ",
    pending: "Pending",
    verifyNone: "Verify —",
    verifyPassed: "Verify passed",
    verifyFailed: (code: number | null) => `Verify failed${code === null ? "" : ` (${code})`}`,
    formatJobMeta: (round: number, effort: string, sandbox: string, verify: string) =>
      `Round ${round} · ${effort} · ${sandbox} · ${verify}`,
    jobStatuses: {
      running: "running",
      completed: "completed",
      failed: "failed",
      cancelled: "cancelled",
      circuit_open: "circuit_open",
      max_rounds_reached: "max_rounds_reached",
    } as Record<string, string>,
    artifactLabels: {
      diff: "Diff",
      verifyLog: "Verify log",
      codexLog: "Codex log",
    },
    noRuns: "No runs recorded yet.",
    tableHeaders: ["Time", "Run", "Duration", "Quota"] as const,
    events: {} as Record<string, string>,
  },
} as const;

const app = new App({ name: "Codex Monitor", version: "1.0.0" });
const refresh = document.querySelector<HTMLButtonElement>("#refresh")!;
const langToggle = document.querySelector<HTMLButtonElement>("#lang-toggle")!;
const dispatchModeSelect = document.querySelector<HTMLSelectElement>("#dispatch-mode-select")!;
const defaultEffortSelect = document.querySelector<HTMLSelectElement>("#default-effort-select")!;
const isolateWorktreeToggle = document.querySelector<HTMLInputElement>("#isolate-worktree-toggle")!;
const dashboard = document.getElementById("dashboard")!;
const message = document.getElementById("message")!;
const jobs = document.getElementById("jobs")!;
const windows = document.getElementById("windows")!;
const recentRuns = document.getElementById("recent-runs")!;
const fileViewResult = z.object({ isError: z.boolean().optional() });

const numberFormatters: Record<Locale, Intl.NumberFormat> = {
  zh: new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 }),
  en: new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }),
};

let currentLang: Locale = "zh";
let busy = false;
let lastPayload: MonitorPayload | null = null;
let lastStatusKey: StatusKey | null = "connecting";

function t() {
  return MESSAGES[currentLang];
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function setText(id: string, text: string) {
  document.getElementById(id)!.textContent = text;
}

function showMessage(text: string, key: StatusKey | null = null) {
  lastStatusKey = key;
  message.textContent = text;
}

function showStatus(key: StatusKey) {
  showMessage(t()[key], key);
}

function formatDate(ms: number) {
  const date = new Date(ms);
  if (!Number.isFinite(date.getTime())) return t().unknown;
  const yy = String(date.getFullYear()).slice(-2);
  const m = date.getMonth() + 1;
  const d = date.getDate();
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${yy}/${m}/${d} ${hh}:${mm}`;
}

function formatNumber(value: number) {
  return numberFormatters[currentLang].format(value);
}

function renderQuota(quota: MonitorPayload["quota"]) {
  const strings = t();
  const guard = document.getElementById("guard")!;
  guard.textContent = strings.guardLabels[quota.level] ?? quota.level;
  guard.dataset.state = quota.level.toLowerCase();
  setText("plan", quota.planType ?? strings.unknown);
  setText("credits", quota.level === "UNKNOWN" ? "—" : formatNumber(quota.resetCreditsAvailable));
  windows.replaceChildren();

  for (const window of quota.windows) {
    const remaining = formatNumber(window.remainingPercent);
    const windowName = strings.windowLabels[window.label] ?? window.label;
    const label = element("label", strings.formatWindowLabel(windowName));
    const pct = element("span", `${remaining}%`, "window-pct");
    const head = element("div", undefined, "window-head");
    const progress = element("progress");
    progress.id = `quota-${window.slot}`;
    progress.max = 100;
    progress.value = Math.min(100, Math.max(0, window.remainingPercent));
    progress.dataset.level = window.remainingPercent < 20 ? "low" : window.remainingPercent < 50 ? "medium" : "high";
    label.htmlFor = progress.id;
    head.append(label, pct);

    const row = element("div", undefined, "window");
    const reset = window.resetsAt > 0
      ? strings.formatResetAt(formatDate(window.resetsAt * 1000))
      : strings.resetUnavailable;
    row.append(head, progress, element("p", reset, "muted"));
    windows.append(row);
  }
  if (quota.windows.length === 0) {
    const text = quota.level === "UNKNOWN" ? strings.quotaUnavailable : strings.noWindows;
    windows.append(element("p", text, "muted"));
  }
  const pacing = document.getElementById("pacing")!;
  pacing.hidden = !quota.pacingWarning;
  pacing.textContent = quota.pacingWarning ? strings.formatPacing(quota.pacingWarning) : "";
}

async function openArtifact(uri: string) {
  try {
    const request = {
      method: "com.google.antigravity/toggle-aux-pane",
      params: { tabType: "fileView", uri },
    };
    const host = app as App & {
      request(input: typeof request, schema: typeof fileViewResult): Promise<z.infer<typeof fileViewResult>>;
    };
    const result = await host.request(request, fileViewResult);
    if (result.isError) showStatus("fileViewerUnavailable");
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === -32601) {
      showStatus("fileViewerUnavailable");
      return;
    }
    showStatus("artifactOpenError");
  }
}

function setCountPill(id: string, count: number) {
  const pill = document.getElementById(id)!;
  pill.hidden = count === 0;
  pill.textContent = count > 0 ? formatNumber(count) : "";
}

function renderJobs(sessionJobs: MonitorPayload["jobs"]) {
  const strings = t();
  setCountPill("jobs-count", sessionJobs.length);
  jobs.replaceChildren();
  if (sessionJobs.length === 0) {
    jobs.append(element("p", strings.noJobs, "muted"));
    return;
  }
  const list = element("ul", undefined, "job-list");
  for (const job of sessionJobs) {
    const item = element("li", undefined, "job");
    const header = element("div", undefined, "job-header");
    const badge = element("span", strings.jobStatuses[job.status] ?? job.status, "badge");
    badge.dataset.state = job.status;
    header.append(element("code", job.jobId), badge);

    if (job.status === "running") {
      const cancel = element("button", strings.cancel, "compact");
      cancel.type = "button";
      cancel.setAttribute("aria-label", strings.cancelJobAria(job.jobId));
      cancel.dataset.cancelJob = "";
      cancel.disabled = busy;
      cancel.onclick = () => void updateMonitor("codex_monitor_cancel_job", { job_id: job.jobId }, "cancelling");
      header.append(cancel);
    }
    const thread = element("p", undefined, "thread muted");
    thread.append(strings.threadPrefix, element("code", job.threadId || strings.pending));
    let verify: string = strings.verifyNone;
    if (job.verify) {
      verify = job.verify.passed ? strings.verifyPassed : strings.verifyFailed(job.verify.exitCode);
    }
    item.append(header, thread, element("p", strings.formatJobMeta(job.round, job.effort, job.sandbox, verify), "muted"));

    const links = element("div", undefined, "artifact-links");
    const artifacts = [
      [strings.artifactLabels.diff, job.artifacts.diff],
      [strings.artifactLabels.verifyLog, job.artifacts.verifyLog],
      [strings.artifactLabels.codexLog, job.artifacts.codexLog],
    ] as const;
    for (const [label, uri] of artifacts) {
      if (!uri?.startsWith("file://")) continue;
      const link = element("a", label);
      link.href = uri;
      link.onclick = (event) => {
        event.preventDefault();
        void openArtifact(uri);
      };
      links.append(link);
    }
    if (links.childElementCount) item.append(links);
    list.append(item);
  }
  jobs.append(list);
}

const EFFORT_SHORT: Record<string, string> = {
  low: "l",
  medium: "m",
  high: "h",
  ultra: "u",
};

function renderTelemetry(telemetry: MonitorPayload["telemetry"]) {
  const strings = t();
  setText("run-count", formatNumber(telemetry.rolling24h.runCount));
  setText("percent-drop", `${formatNumber(telemetry.rolling24h.percentDrop)}%`);
  setCountPill("recent-runs-count", telemetry.recentRuns.length);
  recentRuns.replaceChildren();
  if (telemetry.recentRuns.length === 0) {
    recentRuns.append(element("p", strings.noRuns, "muted"));
    return;
  }
  const table = element("table");
  table.setAttribute("aria-label", strings.recentRunsAria);
  const headers = table.createTHead().insertRow();
  for (const label of strings.tableHeaders) {
    const th = element("th", label);
    th.scope = "col";
    headers.append(th);
  }
  const body = table.createTBody();
  for (const run of telemetry.recentRuns) {
    const row = body.insertRow();
    row.insertCell().textContent = formatDate(run.ts);
    const details = row.insertCell();
    const eventLabel = strings.events[run.event] ?? run.event.replace(/_/g, " ");
    const effortShort = EFFORT_SHORT[run.effort] ?? run.effort;
    const cell = element("div", undefined, "run-cell");
    cell.append(
      element("span", eventLabel, run.status === "failed" ? "run-event run-failed" : "run-event"),
      element("span", effortShort, "run-effort")
    );
    details.append(cell);
    row.insertCell().textContent = `${formatNumber(run.durationMs / 1000)}s`;
    row.insertCell().textContent = run.minRemainingPercent === null ? "—" : `${formatNumber(run.minRemainingPercent)}%`;
  }
  recentRuns.append(table);
}

function renderSettingsDetails() {
  const strings = t();
  const mode = dispatchModeSelect.value as DispatchMode;
  setText("dispatch-mode-hint", strings.dispatchModes[mode].hint);
  setText("isolate-worktree-state", isolateWorktreeToggle.checked ? strings.isolateWorktreeOn : strings.isolateWorktreeOff);
}

function renderSettings(settings?: BridgeSettings) {
  dispatchModeSelect.value = settings?.dispatchMode ?? (settings?.autoDispatch === false ? "off" : "auto");
  defaultEffortSelect.value = settings?.defaultEffort ?? "auto";
  isolateWorktreeToggle.checked = settings?.isolateWorktree ?? false;
  renderSettingsDetails();
}

function renderDashboard(payload: MonitorPayload) {
  renderQuota(payload.quota);
  renderJobs(payload.jobs);
  renderTelemetry(payload.telemetry);
  dashboard.hidden = false;
}

function render(payload: MonitorPayload) {
  lastPayload = payload;
  renderSettings(payload.settings);
  renderDashboard(payload);
}

function applyLocale() {
  const strings = t();
  document.documentElement.lang = strings.htmlLang;
  document.title = strings.appTitle;
  setText("app-title", strings.appTitle);
  langToggle.textContent = strings.langToggle;
  langToggle.setAttribute("aria-label", strings.langToggleAria);
  refresh.textContent = strings.refresh;
  setText("quota-title", strings.quotaTitle);
  setText("dispatch-mode-label", strings.dispatchModeLabel);
  setText("default-effort-label", strings.defaultEffortLabel);
  setText("isolate-worktree-label", strings.isolateWorktreeLabel);
  setText("isolate-worktree-hint", strings.isolateWorktreeHint);
  for (const option of dispatchModeSelect.options) {
    option.textContent = strings.dispatchModes[option.value as DispatchMode].label;
  }
  for (const option of defaultEffortSelect.options) {
    option.textContent = strings.effortOptions[option.value as DefaultEffortSetting];
  }
  renderSettingsDetails();
  setText("plan-label", strings.planLabel);
  setText("credits-label", strings.creditsLabel);
  setText("jobs-title", strings.jobsTitle);
  setText("telemetry-title", strings.telemetryTitle);
  setText("runs-label", strings.runsLabel);
  setText("drop-label", strings.dropLabel);
  setText("recent-runs-title", strings.recentRunsTitle);
  if (lastStatusKey) {
    showStatus(lastStatusKey);
  }
  if (lastPayload) {
    renderDashboard(lastPayload);
  }
}

function setBusy(value: boolean) {
  busy = value;
  refresh.disabled = value;
  dispatchModeSelect.disabled = value;
  defaultEffortSelect.disabled = value;
  isolateWorktreeToggle.disabled = value;
  for (const button of jobs.querySelectorAll<HTMLButtonElement>("[data-cancel-job]")) {
    button.disabled = value;
  }
}

async function updateMonitor(name: string, args: Record<string, unknown>, progressKey: StatusKey) {
  if (busy) return;
  setBusy(true);
  showStatus(progressKey);
  try {
    const result = await app.callServerTool({ name, arguments: args });
    const text = result.content.find((part) => part.type === "text")?.text;
    if (result.isError || !result.structuredContent) {
      if (text) {
        showMessage(text);
      } else {
        showStatus("updateError");
      }
      return;
    }
    render(result.structuredContent as MonitorPayload);
    if (progressKey === "savingSettings") {
      showStatus("settingsSaved");
    } else {
      showMessage(text ?? "");
    }
  } catch {
    showStatus("updateRetryError");
  } finally {
    setBusy(false);
  }
}

async function saveSettings(patch: Partial<BridgeSettings>) {
  renderSettingsDetails();
  await updateMonitor("codex_monitor_set_settings", patch, "savingSettings");
  renderSettings(lastPayload?.settings);
}

function applyContext(context: ReturnType<App["getHostContext"]>) {
  if (context?.theme) applyDocumentTheme(context.theme);
  if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
  if (context?.safeAreaInsets) {
    for (const [edge, inset] of Object.entries(context.safeAreaInsets)) {
      document.documentElement.style.setProperty(`--safe-${edge}`, `${inset}px`);
    }
  }
}

app.ontoolinput = () => showStatus("loading");
app.ontoolresult = (result) => {
  if (result.isError || !result.structuredContent) {
    showStatus("loadError");
    return;
  }
  render(result.structuredContent as MonitorPayload);
  showMessage("");
};
app.onhostcontextchanged = (context) => applyContext(context);
refresh.onclick = () => void updateMonitor("codex_monitor_refresh", { refresh: true }, "refreshing");
dispatchModeSelect.onchange = () => void saveSettings({ dispatchMode: dispatchModeSelect.value as DispatchMode });
defaultEffortSelect.onchange = () => void saveSettings({ defaultEffort: defaultEffortSelect.value as DefaultEffortSetting });
isolateWorktreeToggle.onchange = () => void saveSettings({ isolateWorktree: isolateWorktreeToggle.checked });
langToggle.onclick = () => {
  currentLang = currentLang === "zh" ? "en" : "zh";
  applyLocale();
};

applyLocale();

async function connect() {
  try {
    await app.connect();
    applyContext(app.getHostContext());
    refresh.disabled = false;
    if (dashboard.hidden && lastStatusKey === "connecting") {
      showStatus("loading");
    }
  } catch {
    showStatus("connectError");
  }
}

void connect();
