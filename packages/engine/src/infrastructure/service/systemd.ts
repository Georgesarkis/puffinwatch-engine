import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { configDir } from "../config/config-store.js";
import { installLinuxTray, removeLinuxTray } from "./linux-tray.js";
import { LEGACY, run, UNIT, type InstallContext, type ServiceManager } from "./manager.js";

export function systemdUnit(cmd: string[], logFile: string): string {
  return `[Unit]
Description=PuffinWatch agent: uploads AI coding usage counts as they happen
After=network-online.target

[Service]
ExecStart=${cmd.map((c) => `"${c}"`).join(" ")} agent --log "${logFile}"
Restart=always
RestartSec=30

[Install]
WantedBy=default.target
`;
}

const unitDir = (): string => join(homedir(), ".config", "systemd", "user");

export const systemd: ServiceManager = {
  async install({ cmd, logFile }: InstallContext): Promise<string> {
    await this.removeLegacy();
    await mkdir(configDir(), { recursive: true });
    await mkdir(unitDir(), { recursive: true });
    await writeFile(join(unitDir(), UNIT), systemdUnit(cmd, logFile));
    await run("systemctl", ["--user", "daemon-reload"]);
    await run("systemctl", ["--user", "enable", "--now", UNIT]);
    const icon = (await installLinuxTray(cmd, logFile)) ? " Status icon in the top bar." : "";
    return `Installed: systemd user service ${UNIT}, running now and at every login.${icon}\nTo keep it running while you're logged out: sudo loginctl enable-linger $USER\nLog: ${logFile}`;
  },
  async uninstall(): Promise<string> {
    await this.removeLegacy();
    await run("systemctl", ["--user", "disable", "--now", UNIT]).catch(() => {});
    await rm(join(unitDir(), UNIT), { force: true });
    await run("systemctl", ["--user", "daemon-reload"]).catch(() => {});
    await removeLinuxTray();
    return "Agent removed.";
  },
  async running(): Promise<string> {
    const { stdout } = await run("systemctl", ["--user", "is-active", UNIT]).catch((e: { stdout?: string }) => ({ stdout: e.stdout ?? "" }));
    return stdout.trim() || "not installed";
  },
  async restart(): Promise<boolean> {
    if (!existsSync(join(unitDir(), UNIT))) return false;
    await run("systemctl", ["--user", "restart", UNIT]).catch(() => {});
    return true;
  },
  async removeLegacy(): Promise<void> {
    const unit = join(unitDir(), LEGACY.unit);
    if (!existsSync(unit)) return;
    await run("systemctl", ["--user", "disable", "--now", LEGACY.unit]).catch(() => {});
    await rm(unit, { force: true });
    await run("systemctl", ["--user", "daemon-reload"]).catch(() => {});
  },
};
