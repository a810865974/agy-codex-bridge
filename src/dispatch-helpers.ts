import type { CodexModel } from "./codex-rpc.js";
import type { EffortLevel, FileAnchor, TokenUsage } from "./types.js";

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
      const match = /^(\d+)(?:-(\d+))?$/.exec(anchor.lines ?? "");
      const start = Number(match?.[1]);
      const end = Number(match?.[2] ?? match?.[1]);
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) {
        otherAnchors.push(anchor);
        continue;
      }
      const note = anchor.note?.trim();
      ranges.push({ path: anchor.path, start, end, notes: new Set(note ? [note] : []) });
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

export function buildAnchoredPrompt(
  task: string,
  anchors?: FileAnchor[],
  verifyCmd?: string,
  platform = process.platform
): string {
  const parts = [task];
  const normalized = normalizeAnchors(anchors);
  if (normalized.length > 0) {
    const anchorLines = normalized.map(
      (a) => `- ${a.path}${a.lines ? `#L${a.lines}` : ""}${a.note ? `: ${a.note}` : ""}`
    );
    parts.push("Target file anchors (read these directly instead of rescanning the repo):", ...anchorLines);
  }
  if (verifyCmd) {
    if (normalized.length > 0) {
      parts.push("Edit directly from the anchored ranges. Keep reads focused and let the bridge run the full verification command locally.");
    }
    parts.push(
      `Acceptance check: \`${verifyCmd}\`. The bridge runs this full check locally at zero token cost after edits. Avoid re-running the full suite repeatedly. Run targeted checks as needed.`
    );
  }
  if (platform === "win32") {
    parts.push("Windows: In PowerShell ConstrainedLanguage mode, avoid .NET static calls like [Math]::Min. Use Get-Content with Select-Object -Skip/-First to read a line range.");
  }
  return parts.join("\n\n");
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
