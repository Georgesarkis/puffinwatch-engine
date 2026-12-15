import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { windowsTrayCommand, windowsTrayScript } from "./tray.js";
import { configDir } from "../config/config-store.js";
import { binIcon, LEGACY, run, statusFile, TASK, trayFile, type InstallContext, type ServiceManager } from "./manager.js";

/** Windows: a hidden window (wscript runs node without a console). */
export function windowsLauncher(cmd: string[], logFile: string, trayCommand?: string): string {
  const q = (s: string) => `""${s.replace(/"/g, "")}""`;
  const tray = trayCommand ? `\nCreateObject("WScript.Shell").Run "${trayCommand.replace(/"/g, '""')}", 0, False` : "";
  return `' Starts the PuffinWatch agent (and its tray icon) without a console window. Created by: puffinwatch agent install
CreateObject("WScript.Shell").Run "${cmd.map(q).join(" ")} agent --log ${q(logFile)}", 0, False${tray}
`;
}

/** Windows fallback when Task Scheduler is blocked: a launcher in the user's Startup folder. */
export function windowsStartupFile(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const appData = env.APPDATA || join(home, "AppData", "Roaming");
  return join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "PuffinWatch agent.vbs");
}

// Matches "puffinwatch agent" processes (the binary, or node running the script), never this one.
const winAgents = (): string =>
  `Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='puffinwatch.exe'" | Where-Object { $_.CommandLine -like '*puffinwatch*agent*' -and $_.CommandLine -notlike '*agent install*' -and $_.CommandLine -notlike '*agent status*' -and $_.CommandLine -notlike '*agent uninstall*' -and $_.ProcessId -ne ${process.pid} }`;

async function stopWindowsAgents(): Promise<void> {
  const tray = `Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { $_.CommandLine -like '*puffinwatch*tray.ps1*' }`;
  await run("powershell", ["-NoProfile", "-Command", `${winAgents()} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }; ${tray} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`]).catch(() => {});
}

async function windowsAgentRunning(): Promise<boolean> {
  const r = await run("powershell", ["-NoProfile", "-Command", `@(${winAgents()}).Count`]).catch(() => ({ stdout: "0" }));
  return Number(r.stdout.trim()) > 0;
}

export const windows: ServiceManager = {
  async install({ cmd, logFile }: InstallContext): Promise<string> {
    await this.removeLegacy();
    await mkdir(configDir(), { recursive: true });
    const vbs = join(configDir(), "agent.vbs");
    await writeFile(trayFile("ps1"), windowsTrayScript({ cmd, logFile, statusFile: statusFile(), iconFile: binIcon("ico") }));
    const launcher = windowsLauncher(cmd, logFile, windowsTrayCommand(trayFile("ps1")));
    await writeFile(vbs, launcher);
    const startup = windowsStartupFile();
    try {
      await run("schtasks", ["/Create", "/F", "/TN", TASK, "/SC", "ONLOGON", "/RL", "LIMITED", "/TR", `wscript.exe "${vbs}"`]);
      await rm(startup, { force: true }).catch(() => {});
      await stopWindowsAgents();
      await run("schtasks", ["/Run", "/TN", TASK]);
      return `Installed: starts at every sign-in (Task Scheduler "${TASK}") and is running now, with an icon in the tray next to the clock.\nLog: ${logFile}`;
    } catch {
      // Company PCs often block creating scheduled tasks. The Startup folder needs no rights.
      await mkdir(dirname(startup), { recursive: true });
      await writeFile(startup, launcher);
      await stopWindowsAgents();
      await run("wscript.exe", [startup]);
      return `Installed: starts at every sign-in (Startup folder; Task Scheduler is blocked on this PC) and is running now, with an icon in the tray next to the clock.\nLog: ${logFile}`;
    }
  },
  async uninstall(): Promise<string> {
    await this.removeLegacy();
    await run("schtasks", ["/End", "/TN", TASK]).catch(() => {});
    await run("schtasks", ["/Delete", "/F", "/TN", TASK]).catch(() => {});
    await rm(join(configDir(), "agent.vbs"), { force: true });
    await rm(windowsStartupFile(), { force: true }).catch(() => {});
    // The hidden process may outlive the task: stop it by its command line.
    await stopWindowsAgents();
    return "Agent removed.";
  },
  async running(): Promise<string> {
    if (existsSync(windowsStartupFile())) {
      return (await windowsAgentRunning()) ? "Running (Startup folder)" : "Ready (Startup folder, starts at next sign-in)";
    }
    const { stdout } = await run("schtasks", ["/Query", "/TN", TASK, "/FO", "LIST"]);
    return /Status:\s*(.+)/.exec(stdout)?.[1]?.trim() ?? "installed";
  },
  async restart(): Promise<boolean> {
    const task = await run("schtasks", ["/Query", "/TN", TASK]).then(() => true, () => false);
    const startup = existsSync(windowsStartupFile());
    if (!task && !startup) return false;
    await stopWindowsAgents();
    if (task) await run("schtasks", ["/Run", "/TN", TASK]);
    else await run("wscript.exe", [windowsStartupFile()]);
    return true;
  },
  async removeLegacy(): Promise<void> {
    const found = await run("schtasks", ["/Query", "/TN", LEGACY.task]).then(() => true, () => false);
    if (!found) return;
    await run("schtasks", ["/End", "/TN", LEGACY.task]).catch(() => {});
    await run("schtasks", ["/Delete", "/F", "/TN", LEGACY.task]).catch(() => {});
    await rm(join(homedir(), LEGACY.dir, "agent.vbs"), { force: true }).catch(() => {});
    await run("powershell", [
      "-NoProfile",
      "-Command",
      `Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='limitclock.exe'" | Where-Object { $_.CommandLine -like '*limitclock*agent*' -and $_.ProcessId -ne ${process.pid} } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`,
    ]).catch(() => {});
  },
};
