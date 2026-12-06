import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface BridgeSettings {
  autoDispatch: boolean;
}

export class SettingsStore {
  constructor(
    readonly filePath: string = process.env.CODEX_BRIDGE_SETTINGS_PATH ||
      path.join(os.homedir(), ".gemini", "config", "codex-bridge-settings.json")
  ) {}

  get(): BridgeSettings {
    try {
      const settings = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Partial<BridgeSettings> | null;
      if (typeof settings?.autoDispatch === "boolean") {
        return { autoDispatch: settings.autoDispatch };
      }
    } catch {
      // Use defaults when the settings file cannot be read or parsed.
    }
    return { autoDispatch: true };
  }

  update(patch: Partial<BridgeSettings>): BridgeSettings {
    const settings = { ...this.get(), ...patch };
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
