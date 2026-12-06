import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import { z } from "zod/v4";
import type { CodexEffort } from "../codex-config.js";
import type { MonitorPayload } from "../mcp-server.js";
import type { BridgeSettings, DispatchMode } from "../settings.js";

type SettingsPatch = Partial<BridgeSettings> & { codexModel?: string; codexEffort?: CodexEffort };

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
    codexModelLabel: "Codex 模型",
    defaultModel: "默认",
    defaultEffortLabel: "推理强度",
    effortOptions: { low: "低", medium: "中", high: "高", xhigh: "极高" },
    isolateWorktreeLabel: "Worktree 隔离",
    isolateWorktreeHint: "写任务在独立 Git worktree 中执行",
    isolateWorktreeOn: "已开启",
    isolateWorktreeOff: "已关闭",
    planLabel: "套餐类型",
    creditsLabel: "重置券",
    jobsTitle: "活动与近期任务",
    recentRunsTitle: "24 小时运行记录",
    formatQuotaDrop: (pct: string) => `消耗 ${pct}%`,
    formatRecentRunsCount: (count: string) => `次数 ${count}`,
    recentRunsAria: "24 小时 Codex 运行记录",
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
    codexModelLabel: "Codex model",
    defaultModel: "Default",
    defaultEffortLabel: "Reasoning",
    effortOptions: { low: "Low", medium: "Medium", high: "High", xhigh: "Extra High" },
    isolateWorktreeLabel: "Worktree isolation",
    isolateWorktreeHint: "Run write tasks in an isolated Git worktree",
    isolateWorktreeOn: "ON",
    isolateWorktreeOff: "OFF",
    planLabel: "Plan",
    creditsLabel: "Reset credits",
    jobsTitle: "Active & recent jobs",
    recentRunsTitle: "24h runs",
    formatQuotaDrop: (pct: string) => `Drop ${pct}%`,
    formatRecentRunsCount: (count: string) => `Runs ${count}`,
    recentRunsAria: "24h Codex runs",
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
const dispatchModeLabel = document.getElementById("dispatch-mode-label")!;
const dispatchModeTrigger = document.querySelector<HTMLButtonElement>("#dispatch-mode-select")!;
const dispatchModeMenu = document.querySelector<HTMLUListElement>("#dispatch-mode-menu")!;
const codexModelTrigger = document.querySelector<HTMLButtonElement>("#codex-model-trigger")!;
const codexModelMenu = document.querySelector<HTMLUListElement>("#codex-model-menu")!;
const defaultEffortTrigger = document.querySelector<HTMLButtonElement>("#default-effort-trigger")!;
const defaultEffortMenu = document.querySelector<HTMLUListElement>("#default-effort-menu")!;
const worktreeSettingRow = document.getElementById("worktree-setting-row")!;
const isolateWorktreeToggle = document.querySelector<HTMLInputElement>("#isolate-worktree-toggle")!;
const tooltip = document.getElementById("ui-tooltip")!;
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
let tooltipAnchor: HTMLElement | null = null;

interface SelectOptionItem {
  value: string;
  label: string;
  hint?: string;
}

interface CustomSelectController {
  readonly value: string;
  setOptions(items: SelectOptionItem[]): void;
  setValue(value: string): void;
  setDisabled(disabled: boolean): void;
  close(): void;
  isOpen(): boolean;
}

const customSelects: CustomSelectController[] = [];

function positionTooltip(anchor: HTMLElement) {
  const rect = anchor.getBoundingClientRect();
  const tipRect = tooltip.getBoundingClientRect();
  const margin = 8;
  const gap = 6;
  const left = Math.min(
    Math.max(margin, rect.left),
    Math.max(margin, window.innerWidth - tipRect.width - margin)
  );
  const fitsBelow = rect.bottom + gap + tipRect.height <= window.innerHeight - margin;
  const top = fitsBelow
    ? rect.bottom + gap
    : Math.max(margin, rect.top - gap - tipRect.height);
  tooltip.style.left = `${left}px`;
  tooltip.style.top = `${top}px`;
}

function showTooltip(anchor: HTMLElement, text?: string) {
  if (!text) {
    hideTooltip(anchor);
    return;
  }
  tooltipAnchor = anchor;
  tooltip.textContent = text;
  tooltip.hidden = false;
  positionTooltip(anchor);
}

function hideTooltip(anchor?: HTMLElement) {
  if (anchor && tooltipAnchor !== anchor) return;
  tooltipAnchor = null;
  tooltip.hidden = true;
}

function bindTooltip(target: HTMLElement, getText: () => string | undefined) {
  target.addEventListener("pointerenter", () => showTooltip(target, getText()));
  target.addEventListener("pointerleave", () => hideTooltip(target));
  target.addEventListener("focus", () => showTooltip(target, getText()));
  target.addEventListener("blur", () => hideTooltip(target));
}

function closeAllSelects(except?: CustomSelectController) {
  for (const select of customSelects) {
    if (select !== except) select.close();
  }
}

function createCustomSelect(
  trigger: HTMLButtonElement,
  menu: HTMLUListElement,
  initialValue: string,
  onChange: (value: string) => void,
  placeholder = () => ""
): CustomSelectController {
  const valueEl = trigger.querySelector<HTMLSpanElement>(".select-value")!;
  let currentValue = initialValue;
  let items: SelectOptionItem[] = [];

  const syncSelection = () => {
    const selected = items.find((item) => item.value === currentValue);
    valueEl.textContent = selected?.label ?? placeholder();
    for (const option of menu.querySelectorAll<HTMLLIElement>(".select-option")) {
      option.setAttribute("aria-selected", String(option.dataset.value === currentValue));
    }
  };

  const close = () => {
    if (menu.hidden) return;
    menu.hidden = true;
    menu.classList.remove("open-up");
    trigger.setAttribute("aria-expanded", "false");
    hideTooltip();
  };

  const open = () => {
    if (trigger.disabled) return;
    closeAllSelects(controller);
    hideTooltip();
    menu.hidden = false;
    menu.classList.remove("open-up");
    const triggerRect = trigger.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    if (triggerRect.bottom + 4 + menuRect.height > window.innerHeight - 8 && triggerRect.top - 4 - menuRect.height >= 8) {
      menu.classList.add("open-up");
    }
    trigger.setAttribute("aria-expanded", "true");
  };

  const selectOption = (value: string) => {
    const changed = value !== currentValue;
    currentValue = value;
    syncSelection();
    close();
    trigger.focus();
    if (changed) onChange(value);
  };

  const getOptionNodes = () => Array.from(menu.querySelectorAll<HTMLLIElement>(".select-option"));

  trigger.addEventListener("click", () => {
    if (menu.hidden) open();
    else close();
  });

  trigger.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (menu.hidden) open();
      const options = getOptionNodes();
      const currentIndex = options.findIndex((opt) => opt.dataset.value === currentValue);
      const target = options[currentIndex >= 0 ? currentIndex : 0];
      target?.focus();
    } else if (event.key === "Escape") {
      close();
    }
  });

  menu.addEventListener("keydown", (event) => {
    const options = getOptionNodes();
    const activeIndex = options.indexOf(document.activeElement as HTMLLIElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      options[(activeIndex + 1) % options.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      options[(activeIndex - 1 + options.length) % options.length]?.focus();
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const active = options[activeIndex];
      if (active?.dataset.value) selectOption(active.dataset.value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
      trigger.focus();
    }
  });

  const controller: CustomSelectController = {
    get value() {
      return currentValue;
    },
    setOptions(nextItems: SelectOptionItem[]) {
      items = nextItems;
      menu.replaceChildren();
      for (const item of items) {
        const option = element("li", item.label, "select-option");
        option.setAttribute("role", "option");
        option.tabIndex = -1;
        option.dataset.value = item.value;
        option.addEventListener("click", () => selectOption(item.value));
        option.addEventListener("pointerenter", () => showTooltip(option, item.hint));
        option.addEventListener("pointerleave", () => hideTooltip(option));
        option.addEventListener("focus", () => showTooltip(option, item.hint));
        option.addEventListener("blur", () => hideTooltip(option));
        menu.append(option);
      }
      syncSelection();
    },
    setValue(value: string) {
      currentValue = value;
      syncSelection();
    },
    setDisabled(disabled: boolean) {
      trigger.disabled = disabled;
      if (disabled) close();
    },
    close,
    isOpen() {
      return !menu.hidden;
    },
  };

  customSelects.push(controller);
  return controller;
}

const dispatchModeSelect = createCustomSelect(dispatchModeTrigger, dispatchModeMenu, "auto", (value) => {
  void saveSettings({ dispatchMode: value as DispatchMode });
});

const codexModelSelect = createCustomSelect(codexModelTrigger, codexModelMenu, "", (value) => {
  void saveSettings({ codexModel: value });
}, () => t().defaultModel);

const defaultEffortSelect = createCustomSelect(defaultEffortTrigger, defaultEffortMenu, "medium", (value) => {
  void saveSettings({ codexEffort: value as CodexEffort });
});

bindTooltip(dispatchModeLabel, () => t().dispatchModes[dispatchModeSelect.value as DispatchMode].hint);
bindTooltip(dispatchModeTrigger, () =>
  dispatchModeSelect.isOpen() ? undefined : t().dispatchModes[dispatchModeSelect.value as DispatchMode].hint
);
bindTooltip(worktreeSettingRow, () => t().isolateWorktreeHint);

document.addEventListener("pointerdown", (event) => {
  const target = event.target as HTMLElement | null;
  if (!target?.closest(".custom-select")) {
    closeAllSelects();
    hideTooltip();
  }
});
window.addEventListener("resize", () => {
  closeAllSelects();
  hideTooltip();
});
window.addEventListener("scroll", () => hideTooltip(), true);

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
  const planType = quota.planType?.trim();
  setText("plan", planType ? planType.charAt(0).toUpperCase() + planType.slice(1) : strings.unknown);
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
  low: "L",
  medium: "M",
  high: "H",
  ultra: "U",
};

function renderTelemetry(telemetry: MonitorPayload["telemetry"]) {
  const strings = t();
  setText("telemetry-drop", strings.formatQuotaDrop(formatNumber(telemetry.rolling24h.percentDrop)));
  const recentRunsCountPill = document.getElementById("recent-runs-count")!;
  recentRunsCountPill.hidden = telemetry.recentRuns.length === 0;
  recentRunsCountPill.textContent = telemetry.recentRuns.length > 0
    ? strings.formatRecentRunsCount(formatNumber(telemetry.recentRuns.length))
    : "";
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
    const effortShort = EFFORT_SHORT[run.effort] ?? run.effort.toUpperCase();
    const cell = element("div", undefined, "run-cell");
    cell.append(
      element("span", eventLabel, run.status === "failed" ? "run-event run-failed" : "run-event"),
      element("span", effortShort, "run-effort")
    );
    details.append(cell);
    row.insertCell().textContent = `${Math.round(run.durationMs / 1000)}s`;
    row.insertCell().textContent = run.minRemainingPercent === null ? "—" : `${formatNumber(run.minRemainingPercent)}%`;
  }
  recentRuns.append(table);
}

function renderSettingsDetails() {
  const strings = t();
  setText("isolate-worktree-state", isolateWorktreeToggle.checked ? strings.isolateWorktreeOn : strings.isolateWorktreeOff);
}

function renderSettings(payload: MonitorPayload | null) {
  const settings = payload?.settings;
  const config = payload?.codexConfig;
  dispatchModeSelect.setValue(settings?.dispatchMode ?? (settings?.autoDispatch === false ? "off" : "auto"));
  codexModelSelect.setOptions((config?.models ?? []).map(({ id, displayName }) => ({
    value: id,
    label: displayName || id,
  })));
  codexModelSelect.setValue(config?.model ?? "");
  codexModelSelect.setDisabled(busy || !config?.models.length);
  defaultEffortSelect.setValue(config?.reasoningEffort ?? "medium");
  isolateWorktreeToggle.checked = settings?.isolateWorktree ?? false;
  renderSettingsDetails();
}

function renderDashboard(payload: MonitorPayload) {
  renderQuota(payload.quota);
  renderJobs(payload.jobs);
  renderTelemetry(payload.telemetry);
  dashboard.hidden = false;
}

const ACTIVE_POLL_MS = 2_500;
const IDLE_POLL_MS = 6_000;

let connected = false;
let silentRefreshing = false;
let pollTimer: number | null = null;

function clearAutoRefresh() {
  if (pollTimer !== null) {
    window.clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function scheduleAutoRefresh() {
  clearAutoRefresh();
  if (!connected || document.hidden) return;
  const hasRunning = Boolean(lastPayload?.jobs.some((job) => job.status === "running"));
  pollTimer = window.setTimeout(() => void runSilentRefresh(), hasRunning ? ACTIVE_POLL_MS : IDLE_POLL_MS);
}

async function runSilentRefresh() {
  if (silentRefreshing) return;
  if (
    !connected ||
    document.hidden ||
    busy ||
    customSelects.some((select) => select.isOpen())
  ) {
    scheduleAutoRefresh();
    return;
  }
  clearAutoRefresh();
  silentRefreshing = true;
  const previousPayload = lastPayload;
  try {
    const result = await app.callServerTool({ name: "codex_monitor_refresh", arguments: { refresh: false } });
    if (
      !busy &&
      !customSelects.some((select) => select.isOpen()) &&
      lastPayload === previousPayload &&
      !result.isError &&
      result.structuredContent
    ) {
      render(result.structuredContent as MonitorPayload);
    }
  } catch {
    // Ignore transient errors during background polling.
  } finally {
    silentRefreshing = false;
    scheduleAutoRefresh();
  }
}

function render(payload: MonitorPayload) {
  lastPayload = payload;
  renderSettings(payload);
  renderDashboard(payload);
  scheduleAutoRefresh();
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
  setText("codex-model-label", strings.codexModelLabel);
  setText("default-effort-label", strings.defaultEffortLabel);
  setText("isolate-worktree-label", strings.isolateWorktreeLabel);
  dispatchModeSelect.setOptions(
    (Object.keys(strings.dispatchModes) as DispatchMode[]).map((value) => ({
      value,
      label: strings.dispatchModes[value].label,
      hint: strings.dispatchModes[value].hint,
    }))
  );
  defaultEffortSelect.setOptions(
    Object.entries(strings.effortOptions).map(([value, label]) => ({
      value,
      label,
    }))
  );
  codexModelSelect.setValue(codexModelSelect.value);
  renderSettingsDetails();
  setText("plan-label", strings.planLabel);
  setText("credits-label", strings.creditsLabel);
  setText("jobs-title", strings.jobsTitle);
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
  dispatchModeSelect.setDisabled(value);
  codexModelSelect.setDisabled(value || !lastPayload?.codexConfig.models.length);
  defaultEffortSelect.setDisabled(value);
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

async function saveSettings(patch: SettingsPatch) {
  renderSettingsDetails();
  await updateMonitor("codex_monitor_set_settings", patch, "savingSettings");
  renderSettings(lastPayload);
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
isolateWorktreeToggle.onchange = () => void saveSettings({ isolateWorktree: isolateWorktreeToggle.checked });
langToggle.onclick = () => {
  currentLang = currentLang === "zh" ? "en" : "zh";
  applyLocale();
};

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    clearAutoRefresh();
  } else if (connected) {
    void runSilentRefresh();
  }
});
window.addEventListener("focus", () => void runSilentRefresh());

applyLocale();

async function connect() {
  try {
    await app.connect();
    connected = true;
    applyContext(app.getHostContext());
    refresh.disabled = false;
    if (dashboard.hidden && lastStatusKey === "connecting") {
      showStatus("loading");
    }
    scheduleAutoRefresh();
  } catch {
    showStatus("connectError");
  }
}

void connect();
