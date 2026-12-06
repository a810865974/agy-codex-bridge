import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type DispatchMode = "auto" | "all_code" | "review_only" | "off";
export type DefaultEffortSetting = "auto" | "low" | "medium" | "high" | "xhigh";
export type WriteSandboxSetting = "workspace-write" | "full-access";

export interface BridgeSettings {
  dispatchMode: DispatchMode;
  defaultEffort: DefaultEffortSetting;
  isolateWorktree: boolean;
  writeSandbox: WriteSandboxSetting;
  autoDispatch: boolean;
}

function normalizeSettings(
  settings?: (Partial<Omit<BridgeSettings, "defaultEffort">> & {
    defaultEffort?: DefaultEffortSetting | "ultra";
  }) | null,
  platform: NodeJS.Platform = process.platform
): BridgeSettings {
  const mode = settings?.dispatchMode;
  const effort = settings?.defaultEffort;
  const writeSandbox = settings?.writeSandbox;
  const dispatchMode = mode === "auto" || mode === "all_code" || mode === "review_only" || mode === "off"
    ? mode
    : settings?.autoDispatch === false ? "off" : "auto";
  return {
    dispatchMode,
    defaultEffort: effort === "ultra" ? "xhigh"
      : effort === "low" || effort === "medium" || effort === "high" || effort === "xhigh" ? effort : "auto",
    isolateWorktree: settings?.isolateWorktree === true,
    writeSandbox: writeSandbox === "workspace-write" || writeSandbox === "full-access"
      ? writeSandbox
      : platform === "win32" ? "full-access" : "workspace-write",
    autoDispatch: dispatchMode !== "off",
  };
}

export class SettingsStore {
  constructor(
    readonly filePath: string = process.env.CODEX_BRIDGE_SETTINGS_PATH ||
      path.join(os.homedir(), ".gemini", "config", "codex-bridge-settings.json"),
    private readonly platform: NodeJS.Platform = process.platform
  ) {}

  get(): BridgeSettings {
    try {
      return normalizeSettings(JSON.parse(fs.readFileSync(this.filePath, "utf8")), this.platform);
    } catch {
      // Use defaults when the settings file cannot be read or parsed.
    }
    return normalizeSettings(undefined, this.platform);
  }

  update(patch: Partial<BridgeSettings>): BridgeSettings {
    const current = this.get();
    let dispatchMode = patch.dispatchMode ?? current.dispatchMode;
    if (patch.dispatchMode === undefined) {
      if (patch.autoDispatch === false) dispatchMode = "off";
      if (patch.autoDispatch === true && dispatchMode === "off") dispatchMode = "auto";
    }
    const settings = normalizeSettings({
      dispatchMode,
      defaultEffort: patch.defaultEffort ?? current.defaultEffort,
      isolateWorktree: patch.isolateWorktree ?? current.isolateWorktree,
      writeSandbox: patch.writeSandbox ?? current.writeSandbox,
    }, this.platform);
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.${randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tempPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
      fs.renameSync(tempPath, this.filePath);
    } finally {
      fs.rmSync(tempPath, { force: true });
    }
    return settings;
  }
}
