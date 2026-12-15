import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { linuxTrayScript, macTrayScript, windowsTrayCommand, windowsTrayScript } from "../src/infrastructure/service/tray.js";
import { windowsLauncher } from "../src/main.js";

const paths = {
  cmd: ["C:\\Users\\O'Neil\\.puffinwatch\\bin\\puffinwatch.exe"],
  logFile: "C:\\Users\\O'Neil\\.puffinwatch\\agent.log",
  statusFile: "C:\\Users\\O'Neil\\.puffinwatch\\status.json",
  iconFile: "C:\\Users\\O'Neil\\.puffinwatch\\bin\\puffinwatch.ico",
};

describe("tray icon scripts", () => {
  it("Windows: quotes paths for PowerShell and keeps the hover text within 63 characters", () => {
    const s = windowsTrayScript(paths);
    expect(s).toContain("$global:Exe = 'C:\\Users\\O''Neil\\.puffinwatch\\bin\\puffinwatch.exe'");
    expect(s).toContain("$global:ExeArgs = @()");
    expect(s).toContain("Substring(0, 63)");
    expect(s).toContain("'Open dashboard'");
    expect(s).not.toContain("${");
  });

  it("Windows: the launcher starts the agent and the tray, quoted for VBScript", () => {
    const cmd = windowsTrayCommand("C:\\Users\\a\\.puffinwatch\\tray.ps1");
    expect(cmd).toContain("-Command \". ([scriptblock]::Create([IO.File]::ReadAllText('C:\\Users\\a\\.puffinwatch\\tray.ps1')))\"");
    const vbs = windowsLauncher(["C:\\pw.exe"], "C:\\log.txt", cmd);
    const lines = vbs.trim().split("\n");
    expect(lines[1]).toContain('agent --log ""C:\\log.txt""');
    expect(lines[2]).toBe(`CreateObject("WScript.Shell").Run "${cmd.replace(/"/g, '""')}", 0, False`);
  });

  it("Linux: is valid Python", () => {
    const dir = mkdtempSync(join(tmpdir(), "pw-tray-"));
    const f = join(dir, "tray.py");
    writeFileSync(f, linuxTrayScript({ cmd: ["/home/a/.puffinwatch/bin/puffinwatch"], logFile: "/l", statusFile: "/s", iconFile: "/i.png", unit: "puffinwatch-agent.service" }));
    try {
      execFileSync("python3", ["-c", "import ast,sys; ast.parse(open(sys.argv[1]).read())", f]);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return; // no python3 here
      throw e;
    }
  });

  it("macOS: is valid JavaScript", () => {
    const s = macTrayScript({ cmd: ["/Users/a/.puffinwatch/bin/puffinwatch"], logFile: "/l", statusFile: "/s", iconFile: "/i.png", agentLabel: "app.puffinwatch.agent", agentPlist: "/p.plist" });
    expect(() => new Function(s)).not.toThrow();
  });
});
