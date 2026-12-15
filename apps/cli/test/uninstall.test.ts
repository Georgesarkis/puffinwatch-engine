import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isInstalledBinary, PATH_MARKER, pathLineRemovedMessage, uninstallTargets, withoutPathLine } from "../src/cli/uninstall.js";

describe("uninstall", () => {
  it("lists the installer's files per system, never the team link or a whole folder", () => {
    const home = "/home/u";
    const linux = uninstallTargets("linux", {}, home);
    expect(linux.files).toContain(join(home, ".puffinwatch", "tray.py"));
    expect(linux.files).toContain(join(home, ".local", "bin", "puffinwatch"));
    expect(linux.files).toContain(join(home, ".config", "autostart", "puffinwatch-tray.desktop"));
    expect(linux.dirs).toEqual([]);
    const mac = uninstallTargets("darwin", {}, home);
    expect(mac.dirs).toEqual([join(home, "Applications", "PuffinWatch.app")]);
    const win = uninstallTargets("win32", { APPDATA: "C:/AppData" }, home);
    expect(win.files).toContain(join(home, ".puffinwatch", "bin", "limitclock.cmd"));
    expect(win.files.some((f) => f.endsWith("PuffinWatch.lnk"))).toBe(true);
    for (const t of [linux, mac, win]) {
      expect(t.files.some((f) => f.endsWith("config.json"))).toBe(false);
      expect(t.dirs).not.toContain(join(home, ".puffinwatch"));
    }
    // A custom folder is respected.
    expect(uninstallTargets("linux", { PUFFINWATCH_HOME: "/opt/pw" }, home).files).toContain(join("/opt/pw", "agent.log"));
  });

  it("removes only the PATH line the installer added, with its blank line", () => {
    const line = `export PATH="$HOME/.local/bin:$PATH"  ${PATH_MARKER}`;
    expect(withoutPathLine(`alias ll='ls -l'\n\n${line}\n`)).toBe("alias ll='ls -l'\n");
    expect(withoutPathLine(`a\n${line}\nb\n`)).toBe("a\nb\n");
    expect(withoutPathLine("nothing here\n")).toBe("nothing here\n");
  });

  it("deletes the program only when it is the installed binary", () => {
    expect(isInstalledBinary("/home/u/.puffinwatch/bin/puffinwatch", "/home/u/.puffinwatch", true)).toBe(true);
    expect(isInstalledBinary("/usr/bin/node", "/home/u/.puffinwatch", false)).toBe(false);
    expect(isInstalledBinary("/usr/local/bin/puffinwatch", "/home/u/.puffinwatch", true)).toBe(false);
  });
});

describe("agent log", () => {
  it("never grows past about twice its limit", async () => {
    const { mkdtempSync, readdirSync, statSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { fileLogger } = await import("@puffinwatch/engine/infrastructure/log/file-logger.js");
    const dir = mkdtempSync(join(tmpdir(), "pw-log-"));
    const file = join(dir, "agent.log");
    const log = fileLogger(file, 1000);
    for (let i = 0; i < 200; i++) log(`upload ${i} ${"x".repeat(40)}`);
    // Wait for the writes themselves: a fixed 300 ms sleep failed on a busy machine (deploy build, 15 Dec).
    await log.flushed();
    expect(readdirSync(dir).sort()).toEqual(["agent.log", "agent.log.old"]);
    expect(statSync(file).size).toBeLessThanOrEqual(1000);
    expect(statSync(`${file}.old`).size).toBeLessThanOrEqual(1000);
  });

  it("names the shell files the PATH line was removed from", () => {
    expect(pathLineRemovedMessage(["~/.profile", "~/.bashrc"])).toBe("Removed the PATH line from ~/.profile, ~/.bashrc");
  });
});
