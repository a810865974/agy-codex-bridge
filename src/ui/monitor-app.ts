import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import { z } from "zod/v4";
import type { MonitorPayload } from "../mcp-server.js";
import type { BridgeSettings, DispatchMode } from "../settings.js";
import type { JobActivity, TokenUsage } from "../types.js";

type SettingsPatch = Partial<BridgeSettings> & { codexModel?: string; codexEffort?: BridgeSettings["defaultEffort"] };

type Locale = "zh" | "en";
type RunsColumns = [number, number, number, number];
type RunsColumnState = { lang: Locale; width: number; cols: RunsColumns };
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
    quotaTitle: "Codex 调度台",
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
    effortOptions: { auto: "自动", low: "低", medium: "中", high: "高", xhigh: "极高" },
    isolateWorktreeLabel: "Worktree 隔离",
    isolateWorktreeHint: "写任务在独立 Git worktree 中执行",
    isolateWorktreeOn: "已开启",
    isolateWorktreeOff: "已关闭",
    writeSandboxLabel: "写入沙箱",
    writeSandboxHint: "完全访问可避免 Windows 沙箱权限报错；只读审阅始终锁定只读",
    writeSandboxFull: "完全访问",
    writeSandboxWorkspace: "工作区沙箱",
    planLabel: "套餐类型",
    creditsLabel: "重置券",
    resetLabel: "周额度重置",
    recentRunsTitle: "运行记录",
    formatQuotaDrop: (pct: string) => `消耗 ${pct}%`,
    completedCount: (count: string) => `已完成 ${count}`,
    recentRunsAria: "Codex 运行记录",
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
    resetUnavailable: "重置时间不可用",
    windowLabels: { week: "周额度", "5h": "5 小时" } as Record<string, string>,
    formatResetAt: (time: string) => `${time} 重置`,
    cancel: "取消任务",
    close: "关闭详情",
    running: "运行中",
    runningDuration: "活跃",
    elapsed: (seconds: string) => `已运行 ${seconds}s`,
    duration: (seconds: string) => `耗时 ${seconds}s`,
    earlierRun: "早期记录（无任务详情）",
    detailHint: "点击查看完整详情",
    detailFields: { event: "事件", model: "模型", effort: "推理强度", sandbox: "沙箱", duration: "耗时", quota: "剩余额度", token: "Token", step: "当前步骤", task: "任务", result: "执行结果" },
    cached: (percent: number) => `缓存 ${percent}%`,
    tokenBreakdown: (input: string, output: string) => `输入 ${input} / 输出 ${output}`,
    activity: {
      reasoning: () => "正在推理…",
      command: (detail?: string) => detail ? `执行命令：${detail}` : "执行命令…",
      file: (detail?: string) => detail ? `编辑文件：${detail}` : "编辑文件…",
      message: () => "输出总结…",
      verify: (detail?: string) => detail ? `本地验证：${detail}` : "本地验证…",
      heal: () => "自动修复中…",
    },
    verifyPassed: "验证通过",
    verifyFailed: "验证失败",
    jobStatuses: {
      running: "运行中",
      completed: "已完成",
      failed: "失败",
      timeout: "超时",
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
    quotaTitle: "Codex Console",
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
    effortOptions: { auto: "Auto", low: "Low", medium: "Medium", high: "High", xhigh: "Extra High" },
    isolateWorktreeLabel: "Worktree isolation",
    isolateWorktreeHint: "Run write tasks in an isolated Git worktree",
    isolateWorktreeOn: "ON",
    isolateWorktreeOff: "OFF",
    writeSandboxLabel: "Write sandbox",
    writeSandboxHint: "Full access avoids Windows sandbox ACL errors; read-only reviews always stay read-only",
    writeSandboxFull: "Full access",
    writeSandboxWorkspace: "Workspace",
    planLabel: "Plan",
    creditsLabel: "Reset credits",
    resetLabel: "Weekly reset",
    recentRunsTitle: "Runs",
    formatQuotaDrop: (pct: string) => `Drop ${pct}%`,
    completedCount: (count: string) => `${count} done`,
    recentRunsAria: "Codex runs",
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
    resetUnavailable: "Reset time unavailable",
    windowLabels: { week: "Week" } as Record<string, string>,
    formatResetAt: (time: string) => `Resets ${time}`,
    cancel: "Cancel job",
    close: "Close details",
    running: "Running",
    runningDuration: "Act",
    elapsed: (seconds: string) => `Running ${seconds}s`,
    duration: (seconds: string) => `Duration ${seconds}s`,
    earlierRun: "Earlier run (no details)",
    detailHint: "Click for full details",
    detailFields: { event: "Event", model: "Model", effort: "Reasoning effort", sandbox: "Sandbox", duration: "Duration", quota: "Quota left", token: "Token", step: "Current step", task: "Task", result: "Result" },
    cached: (percent: number) => `${percent}% cached`,
    tokenBreakdown: (input: string, output: string) => `In ${input} / Out ${output}`,
    activity: {
      reasoning: () => "Reasoning…",
      command: (detail?: string) => detail ? `Running command: ${detail}` : "Running command…",
      file: (detail?: string) => detail ? `Editing file: ${detail}` : "Editing file…",
      message: () => "Writing summary…",
      verify: (detail?: string) => detail ? `Verifying locally: ${detail}` : "Verifying locally…",
      heal: () => "Auto-healing…",
    },
    verifyPassed: "Verify passed",
    verifyFailed: "Verify failed",
    jobStatuses: {
      running: "Running",
      completed: "completed",
      failed: "failed",
      timeout: "timed out",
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
    tableHeaders: ["Time", "Run", "Dur", "Left"] as const,
    events: { dispatch: "Dispatch", whip: "Whip", circuit_open: "Blocked" } as Record<string, string>,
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
const writeSandboxLabel = document.getElementById("write-sandbox-label")!;
const writeSandboxToggle = document.querySelector<HTMLInputElement>("#write-sandbox-toggle")!;
const tooltip = document.getElementById("ui-tooltip")!;
const dashboard = document.getElementById("dashboard")!;
const message = document.getElementById("message")!;
const quotaRingFill = document.getElementById("quota-ring-fill")!;
const secondaryWindow = document.getElementById("secondary-window")!;
const recentRuns = document.getElementById("recent-runs")!;
const fileViewResult = z.object({ isError: z.boolean().optional() });

const numberFormatters: Record<Locale, Intl.NumberFormat> = {
  zh: new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 }),
  en: new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }),
};

let currentLang: Locale = "zh";
let busy = false;
let lastPayload: MonitorPayload | null = null;
let stateVersion = 0;
let lastRunsSignature = "";
let pendingRunsPayload: MonitorPayload | null = null;
let runsColState: RunsColumnState | null = null;
let timeAnimTimer: number | undefined;
let cachedRunsBounds: { table: HTMLTableElement; lang: Locale; minW: RunsColumns; fullW: RunsColumns } | null = null;
const activePillWidths: Partial<Record<Locale, number>> = {};
let runsMeasureContext: CanvasRenderingContext2D | null | undefined;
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
const popupExits = new WeakMap<HTMLElement, () => void>();
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

function showPopup(popup: HTMLElement) {
  popupExits.get(popup)?.();
  // Commit the positioned, closed state before transitioning on the first open.
  void popup.offsetWidth;
  popup.dataset.open = "true";
}

function hidePopup(popup: HTMLElement) {
  if (popup.dataset.open !== "true") return;
  delete popup.dataset.open;
  if (reducedMotion.matches) {
    popup.hidden = true;
    return;
  }

  const finish = () => {
    cancel();
    popup.hidden = true;
  };
  const onTransitionEnd = (event: TransitionEvent) => {
    if (event.target === popup && event.propertyName === "opacity") finish();
  };
  const timeout = window.setTimeout(finish, 220);
  const cancel = () => {
    window.clearTimeout(timeout);
    popup.removeEventListener("transitionend", onTransitionEnd);
    popupExits.delete(popup);
  };
  popupExits.set(popup, cancel);
  popup.addEventListener("transitionend", onTransitionEnd);
}

function positionTooltip(anchor: HTMLElement) {
  const rect = anchor.getBoundingClientRect();
  const width = tooltip.offsetWidth;
  const height = tooltip.offsetHeight;
  const margin = 8;
  const gap = 6;
  const left = Math.min(
    Math.max(margin, rect.left),
    Math.max(margin, window.innerWidth - width - margin)
  );
  const fitsBelow = rect.bottom + gap + height <= window.innerHeight - margin;
  const top = fitsBelow
    ? rect.bottom + gap
    : Math.max(margin, rect.top - gap - height);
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
  showPopup(tooltip);
}

function hideTooltip(anchor?: HTMLElement) {
  if (anchor && tooltipAnchor !== anchor) return;
  tooltipAnchor = null;
  hidePopup(tooltip);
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

const defaultEffortSelect = createCustomSelect(defaultEffortTrigger, defaultEffortMenu, "auto", (value) => {
  void saveSettings({ codexEffort: value as BridgeSettings["defaultEffort"] });
});

bindTooltip(dispatchModeLabel, () => t().dispatchModes[dispatchModeSelect.value as DispatchMode].hint);
bindTooltip(dispatchModeTrigger, () =>
  dispatchModeSelect.isOpen() ? undefined : t().dispatchModes[dispatchModeSelect.value as DispatchMode].hint
);
bindTooltip(worktreeSettingRow, () => t().isolateWorktreeHint);
bindTooltip(writeSandboxLabel, () => t().writeSandboxHint);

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

function formatDateParts(ms: number): { date: string; time: string; full: string } | null {
  const timestamp = new Date(ms);
  if (!Number.isFinite(timestamp.getTime())) return null;
  const yy = String(timestamp.getFullYear()).slice(-2);
  const m = timestamp.getMonth() + 1;
  const d = timestamp.getDate();
  const hh = String(timestamp.getHours()).padStart(2, "0");
  const mm = String(timestamp.getMinutes()).padStart(2, "0");
  const date = `${yy}/${m}/${d}`;
  const time = `${hh}:${mm}`;
  return { date, time, full: `${date} ${time}` };
}

function formatDate(ms: number) {
  return formatDateParts(ms)?.full ?? t().unknown;
}

function formatNumber(value: number) {
  return numberFormatters[currentLang].format(value);
}

function renderQuota(quota: MonitorPayload["quota"]) {
  const strings = t();
  const planType = quota.planType?.trim();
  setText("plan", planType ? planType.charAt(0).toUpperCase() + planType.slice(1) : strings.unknown);
  setText("credits", quota.level === "UNKNOWN" ? "—" : formatNumber(quota.resetCreditsAvailable));
  const [primary, secondary] = quota.level === "UNKNOWN" ? [] : quota.windows;
  const level = (remaining: number) => {
    if (quota.level === "RED" || remaining < 20) return "low";
    return remaining < 50 ? "medium" : "high";
  };
  const windowLabel = (label: string) => strings.windowLabels[label] ?? label;
  const clampPercent = (remaining: number) => Math.min(100, Math.max(0, remaining));

  const remaining = primary ? clampPercent(primary.remainingPercent) : 0;
  quotaRingFill.dataset.level = primary ? level(remaining) : "neutral";
  quotaRingFill.style.strokeDashoffset = String(100 - remaining);
  setText("quota-percent", primary ? `${formatNumber(remaining)}%` : "—");
  setText("quota-reset", primary && primary.resetsAt > 0
    ? formatDate(primary.resetsAt * 1000)
    : strings.resetUnavailable);

  secondaryWindow.hidden = !secondary;
  if (!secondary) {
    secondaryWindow.replaceChildren();
    return;
  }
  const head = element("div", undefined, "window-head");
  const label = element("label", windowLabel(secondary.label));
  const progress = element("progress");
  progress.id = "quota-secondary-progress";
  progress.max = 100;
  progress.value = clampPercent(secondary.remainingPercent);
  progress.dataset.level = level(progress.value);
  label.htmlFor = progress.id;
  head.append(label, element("span", `${formatNumber(progress.value)}%`, "window-pct"));
  const reset = secondary.resetsAt > 0
    ? strings.formatResetAt(formatDate(secondary.resetsAt * 1000))
    : strings.resetUnavailable;
  secondaryWindow.replaceChildren(head, progress, element("p", reset, "muted"));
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

type RunningJob = MonitorPayload["runningJobs"][number];
type HistoryRun = MonitorPayload["telemetry"]["recentRuns"][number];
type Run = RunningJob | HistoryRun;
type RunsPage = { items: HistoryRun[]; total: number; completedCount: number; hasMore: boolean };

const RUNS_PAGE_SIZE = 15;
const briefCard = element("div", undefined, "ui-tooltip run-brief");
const detailCard = element("section", undefined, "run-detail");
briefCard.setAttribute("role", "tooltip");
detailCard.setAttribute("role", "dialog");
detailCard.setAttribute("aria-labelledby", "run-detail-title");
briefCard.hidden = detailCard.hidden = true;
document.body.append(briefCard, detailCard);

let loadedRuns: HistoryRun[] = [];
let historyTotal = 0;
let hasMore = false;
let loadingMore = false;
let briefAnchor: HTMLTableRowElement | null = null;
let detailAnchor: HTMLTableRowElement | null = null;
let detailLeaveTimer: number | undefined;
let detailLeavePending = false;
let runtimeTimer: number | undefined;

function isRunning(run: Run): run is RunningJob {
  return "startedAt" in run;
}

function latestRunningJob(anchor: HTMLTableRowElement, payload = lastPayload): RunningJob | undefined {
  return payload?.runningJobs.find((run) =>
    run.jobId === anchor.dataset.jobId && String(run.startedAt) === anchor.dataset.startedAt);
}

function formatTokenCount(count: number): string {
  if (count < 1000) return String(Math.round(count));
  const [divisor, suffix] = count >= 1_000_000 ? [1_000_000, "M"] as const : [1000, "k"] as const;
  return `${(count / divisor).toFixed(1).replace(/\.0$/, "")}${suffix}`;
}

function formatCacheHit(usage: TokenUsage): string {
  const { inputTokens, cachedInputTokens } = usage;
  return inputTokens > 0 && cachedInputTokens > 0
    ? t().cached(Math.round(cachedInputTokens / inputTokens * 100))
    : "";
}

function formatTokensCompact(usage?: TokenUsage): string {
  if (!usage) return "";
  const total = `${formatTokenCount(usage.totalTokens)} tok`;
  const cache = formatCacheHit(usage);
  if (!cache) return total;
  return currentLang === "zh" ? `${total}（${cache}）` : `${total} (${cache})`;
}

function formatTokensDetail(usage: TokenUsage): string {
  const input = formatTokenCount(usage.inputTokens);
  const cache = formatCacheHit(usage);
  return t().tokenBreakdown(cache ? `${input} (${cache})` : input, formatTokenCount(usage.outputTokens));
}

function formatActivity(activity?: JobActivity): string {
  return activity ? t().activity[activity.kind](activity.detail) : "";
}

function runEvent(run: Run) {
  return t().events[run.event] ?? run.event;
}

function runLabel(run: Run): string {
  return currentLang === "en" ? runEvent(run) : run.title?.trim() || runEvent(run);
}

function runDuration(run: Run) {
  const ms = isRunning(run) ? Date.now() - run.startedAt : run.durationMs;
  return formatNumber(Math.max(0, Math.round(ms / 1000)));
}

function quotaLeft(run: Run, payload: MonitorPayload) {
  const quota = isRunning(run) ? payload.quota.windows[0]?.remainingPercent : run.minRemainingPercent;
  return quota == null ? "\u2014" : `${formatNumber(quota)}%`;
}

function positionRunCard(card: HTMLElement, anchor: HTMLElement) {
  const margin = 8;
  const gap = 6;
  const row = anchor.getBoundingClientRect();
  const viewportWidth = document.documentElement.clientWidth;
  const viewportHeight = document.documentElement.clientHeight;
  card.style.removeProperty("max-height");
  const width = card.offsetWidth;
  const naturalHeight = card.offsetHeight;
  const below = Math.min(viewportHeight - 2 * margin, viewportHeight - margin - row.bottom - gap);
  const above = Math.min(viewportHeight - 2 * margin, row.top - gap - margin);
  const opensUp = naturalHeight > below && above > 0 && (card === detailCard || above > below);
  const available = opensUp ? above : below;
  if (card === detailCard) {
    card.style.maxHeight = `${Math.min(naturalHeight, Math.max(Math.min(90, viewportHeight - 2 * margin), available))}px`;
  }
  const height = card.offsetHeight;
  const top = opensUp ? row.top - gap - height : row.bottom + gap;
  card.style.top = `${Math.max(margin, Math.min(top, viewportHeight - height - margin))}px`;
  card.style.left = `${Math.max(margin, Math.min(row.left, viewportWidth - width - margin))}px`;
}

function setDetailOrigin(origin?: DOMRect) {
  if (!origin || !detailCard.offsetWidth || !detailCard.offsetHeight) {
    detailCard.style.removeProperty("--popup-origin");
    return;
  }
  const x = origin.left - detailCard.offsetLeft;
  const y = origin.top - detailCard.offsetTop;
  const scaleX = origin.width / detailCard.offsetWidth;
  const scaleY = origin.height / detailCard.offsetHeight;
  detailCard.style.setProperty("--popup-origin", `translate(${x}px, ${y}px) scale(${scaleX}, ${scaleY})`);
}

function stopRunClock() {
  window.clearInterval(runtimeTimer);
  runtimeTimer = undefined;
}

function showRunRuntime(run: Run, target: HTMLElement, brief: boolean) {
  stopRunClock();
  const tick = () => {
    const seconds = runDuration(run);
    target.textContent = isRunning(run) ? t().elapsed(seconds) : brief ? t().duration(seconds) : `${seconds}s`;
  };
  tick();
  if (isRunning(run)) runtimeTimer = window.setInterval(tick, 1000);
}

function hideRunBrief(anchor?: HTMLTableRowElement) {
  if (!briefAnchor || (anchor && anchor !== briefAnchor)) return;
  briefAnchor = null;
  hidePopup(briefCard);
  stopRunClock();
  flushPendingRuns();
}

function runEffortLabel(effort: Run["effort"]) {
  return t().effortOptions[effort === "ultra" ? "xhigh" : effort];
}

function updateRunBrief(run: Run) {
  const tokenSummary = formatTokensCompact(run.tokenUsage);
  briefCard.querySelector(".run-token-summary")!.textContent = tokenSummary ? ` · ${tokenSummary}` : "";
  const activity = briefCard.querySelector<HTMLDivElement>(".run-activity")!;
  activity.textContent = formatActivity(isRunning(run) ? run.currentActivity : undefined);
  activity.hidden = !activity.textContent;
}

function showRunBrief(anchor: HTMLTableRowElement, run: Run) {
  if (detailAnchor || customSelects.some((select) => select.isOpen())) return;
  run = latestRunningJob(anchor) ?? run;
  briefAnchor = anchor;
  const runtime = element("div", undefined, "muted");
  const duration = element("span");
  showRunRuntime(run, duration, true);
  runtime.append(duration, element("span", undefined, "run-token-summary"));
  briefCard.replaceChildren(
    element("strong", `${run.model || t().unknown} · ${runEffortLabel(run.effort)}`),
    runtime,
    element("div", undefined, "run-activity"),
    element("p", run.task?.trim() || t().earlierRun, "run-snippet"),
    element("small", t().detailHint, "muted")
  );
  updateRunBrief(run);
  briefCard.hidden = false;
  positionRunCard(briefCard, anchor);
  showPopup(briefCard);
}

function cancelDetailLeave() {
  window.clearTimeout(detailLeaveTimer);
  detailLeaveTimer = undefined;
  detailLeavePending = false;
}

function detailHasSelection() {
  const selection = window.getSelection();
  return Boolean(selection?.toString() && selection.rangeCount && selection.getRangeAt(0).intersectsNode(detailCard));
}

function scheduleDetailLeave() {
  if (!detailAnchor || detailLeaveTimer !== undefined) return;
  detailLeavePending = true;
  detailLeaveTimer = window.setTimeout(() => {
    detailLeaveTimer = undefined;
    if (!detailAnchor || detailAnchor.matches(":hover") || detailCard.matches(":hover")) {
      cancelDetailLeave();
    } else if (!pointerActive && !detailHasSelection()) {
      closeRunDetail();
    }
  }, 220);
}

function resumeDetailLeave() {
  if (detailLeavePending && !pointerActive && !detailHasSelection()) scheduleDetailLeave();
}

function closeRunDetail(restoreFocus = false, briefRun?: Run) {
  const anchor = detailAnchor;
  if (!anchor) return;
  cancelDetailLeave();
  if (restoreFocus) anchor.querySelector("button")?.focus({ preventScroll: true });
  detailAnchor = null;
  detailCard.inert = true;
  stopRunClock();
  if (briefRun && anchor.isConnected) showRunBrief(anchor, briefRun);
  setDetailOrigin(briefRun && briefAnchor === anchor
    ? new DOMRect(briefCard.offsetLeft, briefCard.offsetTop, briefCard.offsetWidth, briefCard.offsetHeight)
    : undefined);
  hidePopup(detailCard);
  scheduleAutoRefresh();
  flushPendingRuns();
}

function updateRunDetail(run: Run) {
  for (const [selector, text] of [
    [".run-detail-tokens", run.tokenUsage ? formatTokensDetail(run.tokenUsage) : ""],
    [".run-detail-activity", formatActivity(isRunning(run) ? run.currentActivity : undefined)],
  ]) {
    const field = detailCard.querySelector<HTMLElement>(selector)!;
    field.textContent = text;
    field.hidden = !text;
    (field.previousElementSibling as HTMLElement).hidden = !text;
  }
}

function openRunDetail(anchor: HTMLTableRowElement, initialRun: Run, payload: MonitorPayload) {
  if (detailAnchor === anchor) {
    closeRunDetail(true, initialRun);
    return;
  }
  const origin = briefAnchor === anchor ? briefCard.getBoundingClientRect() : undefined;
  const run = latestRunningJob(anchor) ?? initialRun;
  cancelDetailLeave();
  detailAnchor = anchor;
  hideRunBrief();
  hideTooltip();
  const strings = t();
  const fields = strings.detailFields;
  const running = isRunning(run);
  const status = running ? "running" : run.status;
  const title = element("h3", runLabel(run));
  title.id = "run-detail-title";
  const badge = element("span", strings.jobStatuses[status] ?? status, "badge");
  badge.dataset.state = status;
  const close = element("button", "\u00d7", "compact run-detail-close");
  close.type = "button";
  close.setAttribute("aria-label", strings.close);
  close.onclick = () => closeRunDetail(true);
  const header = element("header", undefined, "run-detail-header");
  header.append(title, badge, close);

  const metadata = element("dl", undefined, "run-detail-fields");
  if (run.title?.trim()) {
    metadata.append(element("dt", fields.event), element("dd", runEvent(run)));
  }
  const runtime = element("dd");
  showRunRuntime(run, runtime, false);
  for (const [label, value] of [
    [fields.model, run.model || strings.unknown],
    [fields.effort, runEffortLabel(run.effort)],
    [fields.sandbox, run.sandbox],
    [fields.duration, runtime],
    [fields.quota, quotaLeft(run, payload)],
    [fields.token, element("dd", undefined, "run-detail-tokens")],
    [fields.step, element("dd", undefined, "run-detail-activity")],
  ] as const) {
    metadata.append(element("dt", label), typeof value === "string" ? element("dd", value) : value);
  }

  detailCard.replaceChildren(header, metadata);
  updateRunDetail(run);
  detailCard.append(element("h4", fields.task), element("p", run.task || strings.earlierRun, "run-full-text"));
  detailCard.append(
    element("h4", fields.result),
    element("p", running ? strings.running : run.resultSummary || "\u2014", "run-full-text")
  );

  if (running) {
    const cancel = element("button", strings.cancel, "compact");
    cancel.type = "button";
    cancel.dataset.cancelJob = "";
    cancel.disabled = busy;
    cancel.onclick = () => void updateMonitor("codex_monitor_cancel_job", { job_id: run.jobId }, "cancelling");
    detailCard.append(cancel);
  } else {
    if (run.verifyPassed != null) {
      detailCard.append(element("p", run.verifyPassed ? strings.verifyPassed : strings.verifyFailed, "muted"));
    }
    const links = element("div", undefined, "artifact-links");
    for (const key of ["diff", "verifyLog", "codexLog"] as const) {
      const uri = run.artifacts?.[key];
      if (!uri?.startsWith("file://")) continue;
      const link = element("a", strings.artifactLabels[key]);
      link.href = uri;
      link.onclick = (event) => {
        event.preventDefault();
        void openArtifact(uri);
      };
      links.append(link);
    }
    if (links.childElementCount) detailCard.append(links);
  }

  detailCard.scrollTop = 0;
  detailCard.hidden = false;
  positionRunCard(detailCard, anchor);
  setDetailOrigin(origin);
  detailCard.inert = false;
  showPopup(detailCard);
  close.focus({ preventScroll: true });
}

function startRunTitleMarquee(button: HTMLButtonElement) {
  const text = button.querySelector(".run-trigger-text");
  if (!text) return;
  const overflow = Math.ceil(text.scrollWidth - button.clientWidth);
  if (overflow > 1) {
    button.style.setProperty("--marquee-shift", `-${overflow + 2}px`);
    button.style.setProperty("--marquee-duration", `${Math.max(0.6, (overflow + 2) / 36).toFixed(2)}s`);
    button.dataset.marquee = "true";
  } else {
    delete button.dataset.marquee;
  }
}

function stopRunTitleMarquee(button: HTMLButtonElement) {
  delete button.dataset.marquee;
}

function appendRunRow(body: HTMLTableSectionElement, run: Run, payload: MonitorPayload) {
  const running = isRunning(run);
  const row = body.insertRow();
  row.dataset.runKey = running
    ? JSON.stringify([run.jobId, run.startedAt])
    : JSON.stringify([run.jobId, run.threadId, run.ts, run.event, run.status, run.durationMs]);
  const timeCell = row.insertCell();
  const parts = formatDateParts(running ? run.startedAt : run.ts);
  if (parts) {
    timeCell.dataset.fullTime = parts.full;
    const time = element("span", undefined, "run-time");
    time.append(element("span", parts.date, "run-date"), element("span", parts.time, "run-clock"));
    timeCell.append(time);
  } else {
    timeCell.textContent = t().unknown;
  }
  const button = element("button", undefined, "run-trigger");
  button.type = "button";
  button.setAttribute("aria-haspopup", "dialog");
  button.append(element("span", runLabel(run), "run-trigger-text"));
  if (!running && run.status === "failed") button.classList.add("run-failed");
  row.insertCell().append(button);
  const duration = row.insertCell();
  if (running) {
    row.dataset.jobId = run.jobId;
    row.dataset.startedAt = String(run.startedAt);
    duration.append(element("span", t().runningDuration, "active-pill"));
  } else {
    duration.textContent = `${runDuration(run)}s`;
  }
  row.insertCell().textContent = running ? "\u2014" : quotaLeft(run, payload);
  row.onclick = () => openRunDetail(row, run, payload);
  row.onpointerenter = (event) => {
    if (event.pointerType === "touch") return;
    startRunTitleMarquee(button);
    if (detailAnchor === row) cancelDetailLeave();
    else showRunBrief(row, run);
  };
  row.onpointerleave = (event) => {
    stopRunTitleMarquee(button);
    if (event.pointerType !== "touch" && detailAnchor === row) scheduleDetailLeave();
    hideRunBrief(row);
  };
  button.onfocus = () => {
    startRunTitleMarquee(button);
    showRunBrief(row, run);
  };
  button.onblur = () => {
    stopRunTitleMarquee(button);
    hideRunBrief(row);
  };
}

function measureRunsBounds(table: HTMLTableElement) {
  const firstHeader = table.querySelector("th");
  const headerStyle = firstHeader && getComputedStyle(firstHeader);
  const cellPad = headerStyle
    ? Number.parseFloat(headerStyle.paddingLeft) + Number.parseFloat(headerStyle.paddingRight)
    : NaN;
  const cellExtra = (Number.isFinite(cellPad) ? cellPad : 16) + 2;
  const tableStyle = getComputedStyle(table);
  if (runsMeasureContext === undefined) runsMeasureContext = element("canvas").getContext("2d");
  const context = runsMeasureContext;
  if (context) {
    context.font = tableStyle.font || `${tableStyle.fontWeight} ${tableStyle.fontSize} ${tableStyle.fontFamily}`;
  }
  const measure = (value: string) => context?.measureText(value).width ?? value.length * 12;

  const strings = t();
  const headers = strings.tableHeaders;
  let activePillWidth = activePillWidths[currentLang];
  if (activePillWidth === undefined) {
    const activePill = table.querySelector(".active-pill");
    if (activePill) {
      activePillWidth = activePill.getBoundingClientRect().width;
    } else {
      const probe = element("span", strings.runningDuration, "active-pill");
      probe.style.position = "absolute";
      probe.style.visibility = "hidden";
      recentRuns.append(probe);
      activePillWidth = probe.getBoundingClientRect().width;
      probe.remove();
    }
    activePillWidths[currentLang] = activePillWidth;
  }

  const minW: RunsColumns = [
    Math.max(measure(headers[0]), measure("26/12/31")) + cellExtra,
    Math.max(measure(headers[1]), measure("汉字汉字")) + cellExtra,
    Math.max(measure(headers[2]), activePillWidth) + cellExtra,
    Math.max(measure(headers[3]), measure("99%")) + cellExtra,
  ];
  const fullW: RunsColumns = [...minW];
  for (const cell of table.querySelectorAll<HTMLTableCellElement>("tbody td:nth-child(1)")) {
    fullW[0] = Math.max(fullW[0], measure(cell.dataset.fullTime ?? cell.textContent ?? "") + cellExtra);
    const dateText = cell.querySelector(".run-date")?.textContent ?? "";
    if (dateText && !cell.style.getPropertyValue("--date-shift")) {
      cell.style.setProperty("--date-shift", `-${Math.round(measure(dateText) + 4)}px`);
    }
  }
  for (const title of table.querySelectorAll(".run-trigger-text")) {
    fullW[1] = Math.max(fullW[1], measure(title.textContent ?? "") + cellExtra);
  }
  for (const cell of table.querySelectorAll("tbody td:nth-child(3)")) {
    if (!cell.firstElementChild) {
      fullW[2] = Math.max(fullW[2], measure(cell.textContent ?? "") + cellExtra);
    }
  }
  return { minW, fullW };
}

const runsColumnIndices = [0, 1, 2, 3] as const;
const runsTextColumns = [0, 1] as const;

function growColumns(cols: RunsColumns, delta: number, fullW: RunsColumns) {
  for (const i of runsTextColumns) {
    const add = Math.min(delta, Math.max(0, fullW[i] - cols[i]));
    cols[i] += add;
    delta -= add;
  }
  if (delta > 0) {
    for (const i of runsColumnIndices) cols[i] += delta / runsColumnIndices.length;
  }
}

function computeRunsColumns(
  totalWidth: number,
  minW: RunsColumns,
  fullW: RunsColumns,
  prev: RunsColumnState | null,
  lang: Locale,
): RunsColumns {
  if (!prev || prev.lang !== lang) {
    const cols: RunsColumns = [...minW];
    const minWidth = minW.reduce((sum, width) => sum + width, 0);
    if (totalWidth <= minWidth) {
      for (const i of runsColumnIndices) cols[i] *= totalWidth / minWidth;
    } else {
      growColumns(cols, totalWidth - minWidth, fullW);
    }
    return cols;
  }

  const cols: RunsColumns = [...prev.cols];
  const delta = totalWidth - prev.width;
  if (Math.abs(delta) < 1) return cols;
  if (delta > 0) {
    growColumns(cols, delta, fullW);
    return cols;
  }

  let rem = -delta;
  while (rem > 0.01) {
    const shrinkable = runsColumnIndices.filter((i) => cols[i] > fullW[i] + 0.01);
    if (!shrinkable.length) break;
    const share = rem / shrinkable.length;
    for (const i of shrinkable) {
      const sub = Math.min(cols[i] - fullW[i], share);
      cols[i] -= sub;
      rem -= sub;
    }
  }
  for (const i of [1, 0] as const) {
    const sub = Math.min(Math.max(0, rem), Math.max(0, cols[i] - minW[i]));
    cols[i] -= sub;
    rem -= sub;
  }
  if (rem > 0.01) {
    const spare = cols.map((width) => Math.max(0, width - 24));
    const available = spare.reduce((sum, width) => sum + width, 0);
    const reclaim = Math.min(rem, available);
    if (reclaim > 0) {
      for (const i of runsColumnIndices) cols[i] -= reclaim * spare[i] / available;
    }
    if (rem > available) {
      const width = cols.reduce((sum, column) => sum + column, 0);
      for (const i of runsColumnIndices) cols[i] *= totalWidth / width;
    }
  }
  return cols;
}

function layoutRunsTable(reset = false, measuredWidth?: number) {
  const table = recentRuns.querySelector("table");
  if (!table) return;
  const columns = table.querySelectorAll<HTMLTableColElement>("colgroup > col");
  const totalWidth = measuredWidth ?? recentRuns.clientWidth;
  if (columns.length !== 4 || totalWidth <= 0) return;

  if (!cachedRunsBounds || cachedRunsBounds.table !== table || cachedRunsBounds.lang !== currentLang || reset) {
    cachedRunsBounds = { table, lang: currentLang, ...measureRunsBounds(table) };
  }
  const { minW, fullW } = cachedRunsBounds;
  const cols = computeRunsColumns(totalWidth, minW, fullW, reset ? null : runsColState, currentLang);
  const w0 = Math.round(cols[0]);
  const w1 = Math.round(cols[1]);
  const w2 = Math.round(cols[2]);
  const w3 = Math.max(0, totalWidth - w0 - w1 - w2);
  const widths = [w0, w1, w2, w3];
  const compactTime = cols[0] < fullW[0] - 0.5;
  const compactValue = String(compactTime);
  if (compactValue !== table.dataset.compactTime) {
    const visibleRows: HTMLTableRowElement[] = [];
    if (!reset && runsColState && table.dataset.compactTime !== undefined) {
      const viewportTop = recentRuns.scrollTop;
      const viewportBottom = viewportTop + recentRuns.clientHeight;
      for (const row of table.querySelectorAll<HTMLTableRowElement>("tbody tr")) {
        const top = row.offsetTop;
        if (top >= viewportBottom) break;
        if (top + row.offsetHeight > viewportTop) visibleRows.push(row);
      }
    }
    window.clearTimeout(timeAnimTimer);
    timeAnimTimer = undefined;
    for (const row of table.querySelectorAll("tr.time-anim")) row.classList.remove("time-anim");
    for (const row of visibleRows) row.classList.add("time-anim");
    table.dataset.compactTime = compactValue;
    if (visibleRows.length) {
      timeAnimTimer = window.setTimeout(() => {
        for (const row of visibleRows) row.classList.remove("time-anim");
        timeAnimTimer = undefined;
      }, 200);
    }
  }
  columns.forEach((col, i) => {
    const width = `${widths[i]}px`;
    if (col.style.width !== width) col.style.width = width;
  });
  runsColState = { lang: currentLang, width: totalWidth, cols };
  for (const button of table.querySelectorAll<HTMLButtonElement>(".run-trigger[data-marquee='true']")) {
    startRunTitleMarquee(button);
  }
}

function renderRuns(payload: MonitorPayload) {
  cachedRunsBounds = null;
  const strings = t();
  const { telemetry, runningJobs } = payload;
  setText("completed-runs-count", strings.completedCount(formatNumber(telemetry.completedCount)));
  setText("telemetry-drop", strings.formatQuotaDrop(formatNumber(telemetry.rolling24h.percentDrop)));

  const scrollTop = recentRuns.scrollTop;
  const headerBottom = recentRuns.querySelector("thead")?.querySelector("th")?.getBoundingClientRect().bottom ?? 0;
  const visibleRow = scrollTop > 0
    ? Array.from(recentRuns.querySelectorAll("tbody tr")).find((row) => row.getBoundingClientRect().bottom > headerBottom)
    : undefined;
  const visibleTop = visibleRow?.getBoundingClientRect().top;
  const visibleKey = (visibleRow as HTMLTableRowElement | undefined)?.dataset.runKey;
  if (!runningJobs.length && !loadedRuns.length) {
    recentRuns.replaceChildren(element("p", strings.noRuns, "muted"));
    return;
  }
  const table = element("table");
  table.setAttribute("aria-label", strings.recentRunsAria);
  const colgroup = element("colgroup");
  colgroup.append(...runsColumnIndices.map(() => element("col")));
  table.append(colgroup);
  const headers = table.createTHead().insertRow();
  for (const label of strings.tableHeaders) {
    const th = element("th", label);
    th.scope = "col";
    headers.append(th);
  }
  const body = table.createTBody();
  for (const run of runningJobs) appendRunRow(body, run, payload);
  for (const run of loadedRuns) appendRunRow(body, run, payload);
  recentRuns.replaceChildren(table);
  layoutRunsTable(false);
  recentRuns.scrollTop = scrollTop;
  if (visibleKey && visibleTop !== undefined) {
    const row = Array.from(body.rows).find((row) => row.dataset.runKey === visibleKey);
    if (row) recentRuns.scrollTop += row.getBoundingClientRect().top - visibleTop;
  }
}

function mergeRunHistory(telemetry: MonitorPayload["telemetry"]) {
  const added = telemetry.totalRuns - historyTotal;
  const top = telemetry.recentRuns;
  // JSONL history grows at the head of the sorted list as new runs finish.
  const overlap = top.length - added;
  const tail = added >= 0 && overlap >= 0 ? loadedRuns.slice(overlap) : [];
  loadedRuns = [...top, ...tail];
  historyTotal = telemetry.totalRuns;
  hasMore = telemetry.hasMore && loadedRuns.length < historyTotal;
}

function runsSignature(payload: MonitorPayload): string {
  const { runningJobs, telemetry } = payload;
  const newest = telemetry.recentRuns[0];
  return JSON.stringify([
    runningJobs.map(({ jobId, startedAt, event, effort, model }) => [jobId, startedAt, event, effort, model]),
    telemetry.totalRuns,
    telemetry.completedCount,
    telemetry.rolling24h.percentDrop,
    newest && [newest.jobId, newest.threadId, newest.ts, newest.status, newest.durationMs, newest.minRemainingPercent],
  ]);
}

function flushPendingRuns() {
  if (!pendingRunsPayload || detailAnchor || briefAnchor || pointerActive || loadingMore || busy) return;
  const payload = pendingRunsPayload;
  pendingRunsPayload = null;
  mergeRunHistory(payload.telemetry);
  lastPayload = payload;
  lastRunsSignature = runsSignature(payload);
  renderRuns(payload);
}

async function readRunsPage(offset: number, limit: number): Promise<RunsPage> {
  const result = await app.callServerTool({ name: "codex_monitor_load_runs", arguments: { offset, limit } });
  if (result.isError || !result.structuredContent) throw new Error("Could not load Codex runs.");
  return result.structuredContent as RunsPage;
}

async function fillRunHistoryGap(payload: MonitorPayload): Promise<MonitorPayload | null> {
  const { telemetry } = payload;
  const added = telemetry.totalRuns - historyTotal;
  if (!loadedRuns.length || added <= telemetry.recentRuns.length) return payload;

  // Fill the gap before combining a new snapshot with previously loaded pages.
  const recentRuns = [...telemetry.recentRuns];
  while (recentRuns.length < added) {
    const page = await readRunsPage(recentRuns.length, Math.min(50, added - recentRuns.length));
    if (page.total !== telemetry.totalRuns || !page.items.length) return null;
    recentRuns.push(...page.items);
  }
  return { ...payload, telemetry: { ...telemetry, recentRuns } };
}

async function loadMoreRuns() {
  if (!lastPayload || !hasMore || loadingMore || busy || silentRefreshing || detailAnchor ||
      recentRuns.scrollTop + recentRuns.clientHeight < recentRuns.scrollHeight - 24) return;
  const payload = lastPayload;
  const version = stateVersion;
  let refreshHistory = false;
  loadingMore = true;
  try {
    const page = await readRunsPage(loadedRuns.length, RUNS_PAGE_SIZE);
    if (version !== stateVersion) return;
    if (page.total !== historyTotal) {
      // A new head shifts every offset. Refresh it before requesting this page again.
      refreshHistory = true;
      return;
    }
    loadedRuns.push(...page.items);
    hasMore = page.hasMore;
    const body = recentRuns.querySelector("tbody");
    if (body) {
      for (const run of page.items) appendRunRow(body, run, payload);
      if (page.items.length) cachedRunsBounds = null;
    } else if (!detailAnchor) {
      renderRuns(payload);
    }
  } catch {
    showStatus("updateRetryError");
  } finally {
    loadingMore = false;
    flushPendingRuns();
    if (refreshHistory) void runSilentRefresh();
  }
}

recentRuns.addEventListener("scroll", () => {
  hideRunBrief();
  void loadMoreRuns();
}, { passive: true });

if (typeof ResizeObserver !== "undefined") {
  let resizeRaf = 0;
  const observer = new ResizeObserver(() => {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      const width = recentRuns.clientWidth;
      if (Math.abs(width - (runsColState?.width ?? -1)) < 1) return;
      layoutRunsTable(false, width);
    });
  });
  observer.observe(recentRuns);
}

let pointerActive = false;
detailCard.addEventListener("pointerenter", (event) => {
  if (event.pointerType !== "touch") cancelDetailLeave();
});
detailCard.addEventListener("pointerleave", (event) => {
  if (event.pointerType !== "touch") scheduleDetailLeave();
});
document.addEventListener("selectionchange", resumeDetailLeave);
document.addEventListener("pointerdown", () => {
  pointerActive = true;
}, { capture: true });
window.addEventListener("pointerup", () => {
  pointerActive = false;
  resumeDetailLeave();
  // Let a row click open its detail before replacing the table.
  if (pendingRunsPayload) window.setTimeout(flushPendingRuns, 0);
}, { capture: true });
window.addEventListener("pointercancel", () => {
  pointerActive = false;
  resumeDetailLeave();
  flushPendingRuns();
}, { capture: true });

document.addEventListener("pointerdown", (event) => {
  if (
    detailAnchor &&
    event.target instanceof Node &&
    !detailCard.contains(event.target) &&
    !detailAnchor.contains(event.target)
  ) {
    closeRunDetail();
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && detailAnchor) {
    event.preventDefault();
    closeRunDetail(true);
  }
});
function repositionRunCards(event: Event) {
  if (detailAnchor && event.target !== detailCard) positionRunCard(detailCard, detailAnchor);
  if (briefAnchor) positionRunCard(briefCard, briefAnchor);
}
window.addEventListener("resize", repositionRunCards);
document.addEventListener("scroll", repositionRunCards, { capture: true, passive: true });

function renderSettingsDetails() {
  const strings = t();
  setText("isolate-worktree-state", isolateWorktreeToggle.checked ? strings.isolateWorktreeOn : strings.isolateWorktreeOff);
  setText("write-sandbox-state", writeSandboxToggle.checked ? strings.writeSandboxFull : strings.writeSandboxWorkspace);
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
  defaultEffortSelect.setValue(config?.reasoningEffort ?? "auto");
  isolateWorktreeToggle.checked = settings?.isolateWorktree ?? false;
  writeSandboxToggle.checked = settings?.writeSandbox === "full-access";
  renderSettingsDetails();
}

function renderDashboard(payload: MonitorPayload) {
  renderQuota(payload.quota);
  dashboard.hidden = false;
  renderRuns(payload);
}

const ACTIVE_POLL_MS = 2_500;
const IDLE_POLL_MS = 6_000;

let connected = false;
let silentRefreshing = false;
let pollTimer: number | null = null;
let focusTimer: number | null = null;

function clearAutoRefresh() {
  if (pollTimer !== null) {
    window.clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function scheduleAutoRefresh() {
  clearAutoRefresh();
  if (!connected || document.hidden) return;
  const hasRunning = Boolean(lastPayload?.runningJobs.length);
  pollTimer = window.setTimeout(() => void runSilentRefresh(), hasRunning ? ACTIVE_POLL_MS : IDLE_POLL_MS);
}

async function runSilentRefresh() {
  if (silentRefreshing) return;
  if (!connected || document.hidden || busy) {
    scheduleAutoRefresh();
    return;
  }
  clearAutoRefresh();
  silentRefreshing = true;
  const version = stateVersion;
  try {
    const result = await app.callServerTool({ name: "codex_monitor_refresh", arguments: { refresh: false } });
    if (version !== stateVersion || busy) return;
    if (result.isError || !result.structuredContent) return;
    const payload = result.structuredContent as MonitorPayload;
    renderQuota(payload.quota);
    if (!customSelects.some((select) => select.isOpen())) renderSettings(payload);
    dashboard.hidden = false;

    lastPayload = payload;
    if (briefAnchor) {
      const run = latestRunningJob(briefAnchor, payload);
      if (run) {
        updateRunBrief(run);
        positionRunCard(briefCard, briefAnchor);
      }
    }
    if (detailAnchor) {
      const run = latestRunningJob(detailAnchor, payload);
      if (run) {
        updateRunDetail(run);
        positionRunCard(detailCard, detailAnchor);
      }
    }

    const nextSig = runsSignature(payload);
    pendingRunsPayload = null;
    if (nextSig === lastRunsSignature) return;

    const withHistory = await fillRunHistoryGap(payload);
    if (version !== stateVersion || busy || !withHistory) return;
    pendingRunsPayload = withHistory;
    flushPendingRuns();
  } catch {
    // Ignore transient errors during background polling.
  } finally {
    silentRefreshing = false;
    scheduleAutoRefresh();
    if (version === stateVersion && recentRuns.scrollTop > 0) void loadMoreRuns();
  }
}

function render(payload: MonitorPayload, syncHistory = true) {
  stateVersion++;
  pendingRunsPayload = null;
  closeRunDetail();
  hideRunBrief();
  if (syncHistory) mergeRunHistory(payload.telemetry);
  lastPayload = payload;
  lastRunsSignature = runsSignature(payload);
  renderSettings(payload);
  renderDashboard(payload);
  scheduleAutoRefresh();
}

function applyLocale() {
  runsColState = null;
  cachedRunsBounds = null;
  closeRunDetail();
  hideRunBrief();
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
  writeSandboxLabel.textContent = strings.writeSandboxLabel;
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
  setText("quota-reset-label", strings.resetLabel);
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
  writeSandboxToggle.disabled = value;
  for (const button of detailCard.querySelectorAll<HTMLButtonElement>("[data-cancel-job]")) {
    button.disabled = value;
  }
}

async function updateMonitor(name: string, args: Record<string, unknown>, progressKey: StatusKey) {
  if (busy) return;
  stateVersion++;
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
    const payload = result.structuredContent as MonitorPayload;
    const withHistory = await fillRunHistoryGap(payload).catch(() => null);
    render(withHistory ?? payload, withHistory !== null);
    if (progressKey === "savingSettings") {
      showStatus("settingsSaved");
    } else {
      showMessage(text ?? "");
    }
  } catch {
    showStatus("updateRetryError");
  } finally {
    setBusy(false);
    flushPendingRuns();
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
writeSandboxToggle.onchange = () => void saveSettings({
  writeSandbox: writeSandboxToggle.checked ? "full-access" : "workspace-write",
});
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
window.addEventListener("focus", () => {
  if (focusTimer !== null) window.clearTimeout(focusTimer);
  focusTimer = window.setTimeout(() => {
    focusTimer = null;
    void runSilentRefresh();
  }, 150);
});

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
