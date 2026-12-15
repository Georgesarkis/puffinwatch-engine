import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { configDir } from "../config/config-store.js";
import type { InstallContext, ServiceManager } from "../../domain/ports.js";

export const run = promisify(execFile);

export const TASK = "PuffinWatch agent";
export const UNIT = "puffinwatch-agent.service";
export const LAUNCHD_LABEL = "app.puffinwatch.agent";
export const TRAY_LABEL = "app.puffinwatch.tray";
// The same agent under the old name (LimitClock): removed by install and uninstall so it never runs twice.
export const LEGACY = { task: "LimitClock agent", unit: "limitclock-agent.service", label: "app.limitclock.agent", dir: ".limitclock" };

export const trayFile = (ext: string): string => join(configDir(), `tray.${ext}`);
export const binIcon = (ext: string): string => join(configDir(), "bin", `puffinwatch.${ext}`);
export const statusFile = (): string => join(configDir(), "status.json");

export type { InstallContext, ServiceManager };
