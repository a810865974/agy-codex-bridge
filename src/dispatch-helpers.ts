import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { CodexModel } from "./codex-rpc.js";
import type { EffortLevel, FileAnchor, SandboxMode, TokenUsage } from "./types.js";

export const PROMPT_WARN_CHARS = 8000;
export const PROMPT_MAX_CHARS = 12000;

let ripgrepAvailable: boolean | undefined;

export function hasRipgrep(): boolean {
  return ripgrepAvailable ??= spawnSync(process.platform === "win32" ? "where" : "which", ["rg"], {
    stdio: "ignore",
  }).status === 0;
}

const EFFORT_LEVELS: EffortLevel[] = ["low", "medium", "high", "ultra"];
const titleSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function normalizeRunTitle(raw?: string): string | undefined {
  const title = raw?.trim().replace(/\s+/g, " ");
  if (!title) return undefined;

  let count = 0;
  let normalized = "";
  for (const { segment } of titleSegmenter.segment(title)) {
    if (count === 24) break;
    normalized += segment;
    count++;
  }
  return normalized.trimEnd();
}

export function diffTokenUsage(curr?: TokenUsage, prev?: TokenUsage): TokenUsage | undefined {
  if (!curr || !prev) return curr;
  return {
    inputTokens: Math.max(0, curr.inputTokens - prev.inputTokens),
    cachedInputTokens: Math.max(0, curr.cachedInputTokens - prev.cachedInputTokens),
    outputTokens: Math.max(0, curr.outputTokens - prev.outputTokens),
    ...(curr.reasoningOutputTokens !== undefined && {
      reasoningOutputTokens: Math.max(0, curr.reasoningOutputTokens - (prev.reasoningOutputTokens ?? 0)),
    }),
    totalTokens: Math.max(0, curr.totalTokens - prev.totalTokens),
  };
}

function parseAnchorRange(lines?: string): { start: number; end: number } | undefined {
  const match = /^(\d+)(?:-(\d+))?$/.exec(lines ?? "");
  if (!match) return undefined;
  const start = Number(match[1]);
  const end = Number(match[2] ?? match[1]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) return undefined;
  return { start, end };
}

export function normalizeAnchors(anchors: FileAnchor[] = []): FileAnchor[] {
  const files = new Map<string, FileAnchor[]>();
  const seen = new Set<string>();
  for (const anchor of anchors) {
    const path = anchor.path.replace(/\\/g, "/");
    const key = JSON.stringify([path, anchor.lines, anchor.note]);
    if (seen.has(key)) continue;
    seen.add(key);
    const fileAnchors = files.get(path) ?? [];
    fileAnchors.push(anchor);
    files.set(path, fileAnchors);
  }

  const normalized: FileAnchor[] = [];
  for (const fileAnchors of files.values()) {
    const ranges: { path: string; start: number; end: number; notes: Set<string> }[] = [];
    const otherAnchors: FileAnchor[] = [];
    for (const anchor of fileAnchors) {
      const range = parseAnchorRange(anchor.lines);
      if (!range) {
        otherAnchors.push(anchor);
        continue;
      }
      const note = anchor.note?.trim();
      ranges.push({ path: anchor.path, ...range, notes: new Set(note ? [note] : []) });
    }

    ranges.sort((a, b) => a.start - b.start || a.end - b.end);
    const merged: typeof ranges = [];
    for (const range of ranges) {
      const previous = merged.at(-1);
      if (previous && range.start <= previous.end + 1) {
        previous.end = Math.max(previous.end, range.end);
        for (const note of range.notes) previous.notes.add(note);
      } else {
        merged.push(range);
      }
    }
    for (const { path, start, end, notes } of merged) {
      const lines = start === end ? String(start) : `${start}-${end}`;
      normalized.push({ path, lines, ...(notes.size > 0 && { note: [...notes].join("; ") }) });
    }
    normalized.push(...otherAnchors);
  }
  return normalized;
}

interface PromptOptions {
  platform?: NodeJS.Platform;
  sandbox?: SandboxMode;
  cwd?: string;
  hasRg?: boolean;
  verifyCmds?: string[];
}

export function buildAnchoredPrompt(
  task: string,
  anchors?: FileAnchor[],
  verifyCmd?: string,
  platformOrOptions?: string | PromptOptions
): string {
  const options = typeof platformOrOptions === "string" ? {} : platformOrOptions ?? {};
  const platform = typeof platformOrOptions === "string" ? platformOrOptions : options.platform ?? process.platform;
  const { sandbox, cwd, verifyCmds } = options;
  const parts = [task];
  const normalized = normalizeAnchors(anchors);
  if (normalized.length > 0) {
    const anchorLines = normalized.map(
      (a) => `- ${a.path}${a.lines ? `#L${a.lines}` : ""}${a.note ? `: ${a.note}` : ""}`
    );
    parts.push("Target file anchors (read these directly instead of rescanning the repo):", ...anchorLines);
  }
  const commands = verifyCmds?.length ? verifyCmds : verifyCmd ? [verifyCmd] : [];
  if (commands.length > 0) {
    if (normalized.length > 0 && sandbox !== "read-only") {
      parts.push("Edit directly from the anchored ranges. Keep reads focused and let the bridge run the full verification command locally.");
    }
    parts.push(
      `Acceptance check: ${commands.map((command) => `\`${command}\``).join(", ")}.`,
      "Do NOT run the full verification suite yourself; the bridge executes verify_cmd locally at zero token cost immediately after your turn and runs 1 auto-heal round if needed. Only run a targeted single-file check when strictly necessary."
    );
  }
  if (platform === "win32") {
    parts.push("Windows: Read file ranges with Get-Content -Encoding UTF8 <path> | Select-Object -Skip <n> -First <m>. In PowerShell ConstrainedLanguage mode, avoid .NET static calls like [Math]::Min.");
    if (!(options.hasRg ?? hasRipgrep())) {
      parts.push("rg is unavailable on this machine; use git grep or Select-String instead of rg.");
    }
  }
  if (sandbox === "read-only") {
    parts.push("Read-only sandbox: Do not run disk-writing build, typecheck, or test commands to avoid EPERM. Budget 8–10 read-only tool calls at most. Prioritize structured conclusions with path:line evidence and counter-risks.");
  }
  const prompt = parts.join("\n\n");
  if (sandbox === "read-only" && cwd && prompt.length < PROMPT_MAX_CHARS) {
    return inlineAnchorSlices(prompt, normalized, cwd);
  }
  return prompt;
}

function inlineAnchorSlices(prompt: string, anchors: FileAnchor[], cwd: string): string {
  const ranges = anchors.flatMap((anchor) => {
    const range = parseAnchorRange(anchor.lines);
    return range ? [{ anchor, ...range }] : [];
  });
  if (ranges.reduce((total, { start, end }) => total + end - start + 1, 0) > 100) return prompt;

  let result = prompt;
  let separator = "\n\nAnchored file excerpts (source text with line numbers):\n\n";
  for (const { anchor, start, end } of ranges) {
    try {
      const filename = path.resolve(cwd, anchor.path);
      if (!statSync(filename).isFile()) continue;
      const lines = readFileSync(filename, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/);
      if (lines.at(-1) === "") lines.pop();
      const slice = lines.slice(start - 1, end);
      if (slice.length === 0) continue;
      const excerpt = [`${anchor.path}#L${anchor.lines}`, ...slice.map((line, i) => `${start + i}: ${line}`)].join("\n");
      if (result.length + separator.length + excerpt.length > PROMPT_MAX_CHARS) continue;
      result += separator + excerpt;
      separator = "\n\n";
    } catch {
      // Unavailable excerpts still have their original anchors in the prompt.
    }
  }
  return result;
}

export function downgradeHealEffort(effort: EffortLevel): EffortLevel {
  if (effort === "ultra") return "high";
  if (effort === "high") return "medium";
  return effort;
}

export function resolveSupportedEffort(
  requested: EffortLevel,
  modelId: string | undefined,
  models: CodexModel[]
): { effort: EffortLevel; adjustedFrom?: EffortLevel } {
  const model = models.find((model) => modelId === undefined ? model.isDefault : model.id === modelId);
  const supported = model?.supportedEfforts.map((effort) => effort === "xhigh" ? "ultra" : effort);
  const requestedIndex = EFFORT_LEVELS.indexOf(requested);
  let closest = requested;
  let closestDistance = Infinity;
  for (const [index, effort] of EFFORT_LEVELS.entries()) {
    const distance = Math.abs(index - requestedIndex);
    if (supported?.includes(effort) && distance < closestDistance) {
      closest = effort;
      closestDistance = distance;
    }
  }
  return closest === requested ? { effort: requested } : { effort: closest, adjustedFrom: requested };
}
