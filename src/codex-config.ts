import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type CodexEffort = "low" | "medium" | "high" | "xhigh";

interface CodexConfig {
  model: string | null;
  reasoningEffort: CodexEffort | null;
}

type ConfigKey = "model" | "model_reasoning_effort";
interface Assignment {
  start: number;
  end: number;
  value: string;
}

const assignmentPattern = /^([ \t]*(model|model_reasoning_effort)[ \t]*=[ \t]*)("(?:\\.|[^"\\])*"|'[^']*')(?=[ \t]*(?:#|$))/;
// Strings and comments are single tokens so their brackets and newlines cannot
// be mistaken for array delimiters or the start of a new top-level statement.
const layoutTokens = /#[^\n]*|"""(?:\\[\s\S]|"(?!"")|[^"\\])*"{3,5}|'''(?:'(?!'')|[^'])*'{3,5}|"(?:\\[^\r\n]|[^"\\\r\n])*"|'[^'\r\n]*'|[\[\]{}]|\r?\n/g;
const basicEscapes: Record<string, string> = {
  b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", '"': '"', "\\": "\\",
};

function decodeString(literal: string): string {
  const value = literal.slice(1, -1);
  if (literal.startsWith("'")) return value;
  return value.replace(/\\(u[\da-fA-F]{4}|U[\da-fA-F]{8}|[btnfr"\\])/g, (escape, code: string) => {
    if (code.length === 1) return basicEscapes[code];
    const point = Number.parseInt(code.slice(1), 16);
    return point <= 0x10ffff ? String.fromCodePoint(point) : escape;
  });
}

function inspectConfig(source: string) {
  const assignments = new Map<ConfigKey, Assignment>();
  let lineStart = source.startsWith("\uFEFF") ? 1 : 0;
  let depth = 0;

  const recordAssignment = (lineEnd: number) => {
    const match = assignmentPattern.exec(source.slice(lineStart, lineEnd));
    if (!match) return;
    const start = lineStart + match[1].length;
    assignments.set(match[2] as ConfigKey, {
      start,
      end: start + match[3].length,
      value: decodeString(match[3]),
    });
  };

  for (const token of source.matchAll(layoutTokens)) {
    if (depth === 0 && token[0] === "[" && /^[ \t]*$/.test(source.slice(lineStart, token.index))) {
      return { assignments, sectionStart: lineStart };
    }
    switch (token[0]) {
      case "[":
      case "{":
        depth++;
        break;
      case "]":
      case "}":
        depth--;
        break;
      case "\r\n":
      case "\n":
        if (depth === 0) {
          recordAssignment(token.index);
          lineStart = token.index + token[0].length;
        }
        break;
    }
  }
  recordAssignment(source.length);
  return { assignments, sectionStart: source.length };
}

function configValues(assignments: Map<ConfigKey, Assignment>): CodexConfig {
  const effort = assignments.get("model_reasoning_effort")?.value;
  return {
    model: assignments.get("model")?.value ?? null,
    reasoningEffort: effort === "low" || effort === "medium" || effort === "high" || effort === "xhigh"
      ? effort
      : null,
  };
}

export class CodexConfigStore {
  constructor(
    readonly filePath = process.env.CODEX_CONFIG_PATH ||
      path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "config.toml")
  ) {}

  private readSource(): string {
    try {
      return fs.readFileSync(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw error;
    }
  }

  read(): CodexConfig {
    return configValues(inspectConfig(this.readSource()).assignments);
  }

  update(patch: { model?: string; reasoningEffort?: CodexEffort }): CodexConfig {
    const source = this.readSource();
    const { assignments, sectionStart } = inspectConfig(source);
    const values: [ConfigKey, string | undefined][] = [
      ["model", patch.model],
      ["model_reasoning_effort", patch.reasoningEffort],
    ];
    const edits: { start: number; end: number; text: string }[] = [];
    const insertedLines: string[] = [];
    for (const [key, value] of values) {
      if (value === undefined) continue;
      const assignment = assignments.get(key);
      if (assignment?.value === value) continue;
      const literal = JSON.stringify(value).replace(/\x7f/g, "\\u007f");
      if (assignment) {
        edits.push({ start: assignment.start, end: assignment.end, text: literal });
      } else {
        insertedLines.push(key + " = " + literal);
      }
    }
    if (insertedLines.length) {
      const eol = source.match(/\r?\n/)?.[0] ?? "\n";
      const previous = source[sectionStart - 1];
      const prefix = previous && previous !== "\n" && previous !== "\uFEFF" ? eol : "";
      edits.push({ start: sectionStart, end: sectionStart, text: prefix + insertedLines.join(eol) + eol });
    }
    if (!edits.length) return configValues(assignments);

    let updated = source;
    for (const { start, end, text } of edits.sort((a, b) => b.start - a.start)) {
      updated = updated.slice(0, start) + text + updated.slice(end);
    }

    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tempPath = this.filePath + "." + randomUUID() + ".tmp";
    try {
      const mode = fs.statSync(this.filePath, { throwIfNoEntry: false })?.mode ?? 0o600;
      fs.writeFileSync(tempPath, updated, { encoding: "utf8", flag: "wx", mode });
      fs.renameSync(tempPath, this.filePath);
    } finally {
      fs.rmSync(tempPath, { force: true });
    }
    return configValues(inspectConfig(updated).assignments);
  }
}
