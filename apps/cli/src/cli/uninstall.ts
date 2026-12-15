import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { createInterface } from "node:readline/promises";
import { agentUninstall, isStandalone, configDir, deleteConfig, readConfig, logout } from "@puffinwatch/engine";
import { removeClaudeLaunchers } from "./add-claude.js";

export type Platform = "win32" | "darwin" | "linux";

/** The marker the Linux/macOS installer writes after the PATH line it adds to shell startup files. */
export const PATH_MARKER = "# added by PuffinWatch";

/**
 * Everything the installer and `agent install` put on this computer, except the startup
 * entries (agentUninstall removes those) and the team link (config.json, kept on request).
 * Only known file names: PUFFINWATCH_HOME can point anywhere, so nothing is removed by folder.
 */
export function uninstallTargets(platform: Platform, env: NodeJS.ProcessEnv = process.env, home = homedir()): { files: string[]; dirs: string[] } {
  const dir = configDir(env, home);
  const bin = join(dir, "bin");
  const files = [
    join(dir, "agent.log"),
    join(dir, "agent.log.old"),
    join(dir, "agent.vbs"),
    join(dir, "status.json"),
    join(dir, "tray.ps1"),
    join(dir, "tray.py"),
    join(dir, "tray.js"),
    join(bin, "puffinwatch.png"),
    join(bin, "puffinwatch.ico"),
  ];
  const dirs: string[] = [];
  if (platform === "win32") {
    const appData = env.APPDATA || join(home, "AppData", "Roaming");
    files.push(join(bin, "limitclock.cmd"), join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "PuffinWatch.lnk"));
  } else {
    const local = join(home, ".local");
    files.push(
      join(local, "bin", "puffinwatch"),
      join(local, "bin", "limitclock"),
      join(local, "share", "applications", "puffinwatch.desktop"),
      join(local, "share", "icons", "hicolor", "256x256", "apps", "puffinwatch.png"),
      join(home, ".config", "autostart", "puffinwatch-tray.desktop"),
    );
    if (platform === "darwin") dirs.push(join(home, "Applications", "PuffinWatch.app"));
  }
  return { files, dirs };
}

/** A shell startup file without the PATH line the installer added (unchanged when there is none). */
export function withoutPathLine(rc: string): string {
  if (!rc.includes(PATH_MARKER)) return rc;
  const out: string[] = [];
  for (const line of rc.split("\n")) {
    if (!line.includes(PATH_MARKER)) out.push(line);
    else if (out.length && out[out.length - 1] === "") out.pop(); // the installer writes a blank line before it
  }
  return out.join("\n");
}

/** The line printed after the PATH line was removed from these shell startup files. */
export function pathLineRemovedMessage(files: string[]): string {
  return `Removed the PATH line from ${files.join(", ")}`;
}

/** True when this program is the installed binary in <configDir>/bin, so it may delete itself. */
export function isInstalledBinary(execPath: string, dir: string, standalone: boolean): boolean {
  if (!standalone) return false;
  const bin = resolve(dir, "bin") + sep;
  return resolve(execPath).toLowerCase().startsWith(bin.toLowerCase());
}

async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim().toLowerCase();
  } finally {
    rl.close();
  }
}

export interface UninstallOptions {
  /** true: keep the team link, false: remove it, undefined: ask (keep when nobody can answer). */
  keepLink?: boolean;
}

/** `puffinwatch uninstall`: removes the agent, tray, startup entries, launchers and the program. */
export async function uninstall(opts: UninstallOptions = {}): Promise<number> {
  const platform = process.platform as Platform;
  const dir = configDir();
  const cfg = await readConfig().catch(() => null);
  let keepLink = opts.keepLink;
  if (cfg && keepLink === undefined) {
    if (process.stdin.isTTY) {
      const a = await ask(`Keep the link to team ${cfg.team}, so a reinstall needs no sign-in? [y/N] `);
      keepLink = a === "y" || a === "yes";
    } else {
      keepLink = true;
    }
  }

  const done = (s: string) => console.log(`  OK    ${s}`);
  console.log("Removing PuffinWatch from this computer.\n");

  await agentUninstall().catch(() => {});
  done("Background agent, tray icon and startup entry removed");

  if (cfg && !keepLink) {
    await logout(cfg);
    await deleteConfig();
    done(`Unlinked from team ${cfg.team}`);
  }

  const { files, dirs } = uninstallTargets(platform, process.env, homedir());
  await Promise.all(files.map((f) => rm(f, { force: true }).catch(() => {})));
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true }).catch(() => {})));
  const cleaned: string[] = [];
  if (platform !== "win32") {
    for (const name of [".profile", ".bashrc", ".zshrc"]) {
      const rc = join(homedir(), name);
      const text = await readFile(rc, "utf8").catch(() => null);
      if (text !== null && text.includes(PATH_MARKER)) {
        await writeFile(rc, withoutPathLine(text)).catch(() => {});
        cleaned.push(`~/${name}`);
      }
    }
  }
  if (cleaned.length) done(pathLineRemovedMessage(cleaned));
  const launchers = await removeClaudeLaunchers(platform, process.env, homedir());
  if (launchers.length) done(`Removed the ${launchers.join(", ")} command${launchers.length > 1 ? "s" : ""} (your Claude logins stay)`);
  done("Shortcuts, menu entries and log files removed");

  const self = isInstalledBinary(process.execPath, dir, isStandalone());
  if (self) {
    if (platform === "win32") {
      // Windows can't delete a running exe: a hidden helper does it a few seconds after we exit,
      // and takes the folder off the user's PATH.
      const bin = join(dir, "bin");
      done(`Removing ${bin} from your user PATH`);
      const ps = [
        "Start-Sleep -Seconds 3",
        `Remove-Item -Force -ErrorAction SilentlyContinue '${process.execPath.replace(/'/g, "''")}'`,
        `Remove-Item -ErrorAction SilentlyContinue '${bin.replace(/'/g, "''")}'`,
        ...(keepLink ? [] : [`Remove-Item -ErrorAction SilentlyContinue '${dir.replace(/'/g, "''")}'`]),
        `$p = [Environment]::GetEnvironmentVariable('Path','User'); if ($p) { [Environment]::SetEnvironmentVariable('Path', (($p -split ';' | Where-Object { $_ -and $_ -ne '${bin.replace(/'/g, "''")}' }) -join ';'), 'User') }`,
      ].join("; ");
      spawn("powershell", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", ps], { detached: true, stdio: "ignore", windowsHide: true }).on("error", () => {}).unref();
    } else {
      await rm(process.execPath, { force: true }).catch(() => {});
    }
    done("Program removed");
  } else {
    console.log("  NOTE  Running from source or npm, so the program itself is left alone.");
  }

  // Empty folders go; a folder that still holds something (the team link, or files of your own) stays.
  const removeIfEmpty = async (d: string) => {
    if (existsSync(d) && (await readdir(d).catch(() => ["?"])).length === 0) await rmdir(d).catch(() => {});
  };
  await removeIfEmpty(join(dir, "bin"));
  await removeIfEmpty(dir);
  await removeIfEmpty(join(homedir(), ".limitclock", "bin"));
  await removeIfEmpty(join(homedir(), ".limitclock"));

  console.log(
    cfg && keepLink
      ? `\nPuffinWatch is removed. Your team link is kept in ${dir}: paste the Connect line to reinstall, no sign-in needed.`
      : "\nPuffinWatch is removed. To install it again, paste the Connect line from your dashboard.",
  );
  if (platform === "win32" && self) console.log("Open a new PowerShell window so the puffinwatch command is gone there too.");
  return 0;
}
