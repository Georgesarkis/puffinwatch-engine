import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { linuxTrayScript } from "./tray.js";
import { binIcon, run, statusFile, trayFile, UNIT } from "./manager.js";

const linuxAutostart = (): string => join(homedir(), ".config", "autostart", "puffinwatch-tray.desktop");

/** Linux: start the indicator now (if there is a desktop session) and at every desktop login. Never throws. */
export async function installLinuxTray(cmd: string[], logFile: string): Promise<boolean> {
  try {
    const py = trayFile("py");
    // System Python has GTK bindings; a pyenv/conda python3 usually doesn't.
    const python = existsSync("/usr/bin/python3") ? "/usr/bin/python3" : "python3";
    await writeFile(py, linuxTrayScript({ cmd, logFile, statusFile: statusFile(), iconFile: binIcon("png"), unit: UNIT }));
    await mkdir(dirname(linuxAutostart()), { recursive: true });
    await writeFile(linuxAutostart(), `[Desktop Entry]\nType=Application\nName=PuffinWatch\nComment=AI coding usage status\nExec=${python} "${py}"\nIcon=puffinwatch\nX-GNOME-Autostart-enabled=true\nNoDisplay=true\n`);
    if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return false;
    await run("pkill", ["-f", py]).catch(() => {});
    spawn(python, [py], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
    return true;
  } catch {
    return false;
  }
}

/** Remove the autostart entry and stop the running indicator. Never throws. */
export async function removeLinuxTray(): Promise<void> {
  await rm(linuxAutostart(), { force: true }).catch(() => {});
  await run("pkill", ["-f", trayFile("py")]).catch(() => {});
}
