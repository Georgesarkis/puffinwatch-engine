import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { macTrayScript } from "./tray.js";
import { configDir } from "../config/config-store.js";
import { binIcon, LAUNCHD_LABEL, LEGACY, run, statusFile, TRAY_LABEL, trayFile, type InstallContext, type ServiceManager } from "./manager.js";

const plistPath = (label = LAUNCHD_LABEL): string => join(homedir(), "Library", "LaunchAgents", `${label}.plist`);
const uid = (): string => String(process.getuid?.() ?? "");
const xml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** macOS: a launchd agent in ~/Library/LaunchAgents (starts at login, restarts if it stops). */
export function launchdPlist(cmd: string[], logFile: string): string {
  const args = [...cmd, "agent", "--log", logFile].map((a) => `    <string>${xml(a)}</string>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>30</integer>
</dict>
</plist>
`;
}

/** macOS: starts the menu bar item at login (it is a UI, so no KeepAlive: Quit means quit). */
export function trayPlist(jsFile: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${TRAY_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/osascript</string>
    <string>-l</string>
    <string>JavaScript</string>
    <string>${xml(jsFile)}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
</dict>
</plist>
`;
}

export const launchd: ServiceManager = {
  async install({ cmd, logFile }: InstallContext): Promise<string> {
    await this.removeLegacy();
    await mkdir(configDir(), { recursive: true });
    // Not tested by hand yet (no Mac on the team).
    await mkdir(join(homedir(), "Library", "LaunchAgents"), { recursive: true });
    await run("launchctl", ["bootout", `gui/${uid()}/${LAUNCHD_LABEL}`]).catch(() => {});
    await writeFile(plistPath(), launchdPlist(cmd, logFile));
    await run("launchctl", ["bootstrap", `gui/${uid()}`, plistPath()]);
    // Menu bar item (JavaScript for Automation). Best effort.
    try {
      const jsFile = trayFile("js");
      await writeFile(jsFile, macTrayScript({ cmd, logFile, statusFile: statusFile(), iconFile: binIcon("png"), agentLabel: LAUNCHD_LABEL, agentPlist: plistPath() }));
      await run("launchctl", ["bootout", `gui/${uid()}/${TRAY_LABEL}`]).catch(() => {});
      await writeFile(plistPath(TRAY_LABEL), trayPlist(jsFile));
      await run("launchctl", ["bootstrap", `gui/${uid()}`, plistPath(TRAY_LABEL)]);
    } catch {
      // the agent runs without the menu bar item
    }
    return `Installed: launchd agent ${LAUNCHD_LABEL}, running now and at every login, with a PuffinWatch item in the menu bar.\nLog: ${logFile}`;
  },
  async uninstall(): Promise<string> {
    await this.removeLegacy();
    await run("launchctl", ["bootout", `gui/${uid()}/${LAUNCHD_LABEL}`]).catch(() => {});
    await rm(plistPath(), { force: true });
    await run("launchctl", ["bootout", `gui/${uid()}/${TRAY_LABEL}`]).catch(() => {});
    await rm(plistPath(TRAY_LABEL), { force: true });
    return "Agent removed.";
  },
  async running(): Promise<string> {
    const { stdout } = await run("launchctl", ["print", `gui/${uid()}/${LAUNCHD_LABEL}`]);
    return /state = (\S+)/.exec(stdout)?.[1] ?? "installed";
  },
  async restart(): Promise<boolean> {
    if (!existsSync(plistPath())) return false;
    await run("launchctl", ["kickstart", "-k", `gui/${uid()}/${LAUNCHD_LABEL}`]).catch(() => {});
    return true;
  },
  async removeLegacy(): Promise<void> {
    if (!existsSync(plistPath(LEGACY.label))) return;
    await run("launchctl", ["bootout", `gui/${uid()}/${LEGACY.label}`]).catch(() => {});
    await rm(plistPath(LEGACY.label), { force: true });
  },
};
