import { mkdtemp, readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkClaudeName, launcher, launcherDir, LAUNCHER_MARKER, removeClaudeLaunchers } from "../src/cli/add-claude.js";
import { accountName, LOGIN_FOLDER } from "@puffinwatch/engine/infrastructure/tools/accounts.js";

describe("add-claude", () => {
  it("accepts short names and refuses the first account's names", () => {
    expect(checkClaudeName("Work")).toEqual({ ok: true, name: "work" });
    expect(checkClaudeName("client-2")).toEqual({ ok: true, name: "client-2" });
    for (const bad of [undefined, "", "default", "main", "a b", "../x", "x".repeat(21), "-x"]) expect(checkClaudeName(bad).ok).toBe(false);
  });

  it("the folder it makes is found by the agent under the same name", () => {
    expect(LOGIN_FOLDER.test(".claude-work")).toBe(true);
    expect(accountName("/home/u/.claude-work")).toBe("work");
  });

  it("makes a launcher that sets only CLAUDE_CONFIG_DIR and starts claude", () => {
    const sh = launcher("linux", "work");
    expect(sh.file).toBe("claude-work");
    expect(sh.text).toContain('CLAUDE_CONFIG_DIR="$HOME/.claude-work" exec claude "$@"');
    const cmd = launcher("win32", "work");
    expect(cmd.file).toBe("claude-work.cmd");
    expect(cmd.text).toContain('set "CLAUDE_CONFIG_DIR=%USERPROFILE%\\.claude-work"');
    expect(cmd.text).toContain("claude %*");
    for (const l of [sh, cmd]) expect(l.text).toContain(LAUNCHER_MARKER);
    expect(launcherDir("linux", {}, "/home/u")).toBe(join("/home/u", ".local", "bin"));
    expect(launcherDir("win32", {}, "/home/u")).toBe(join("/home/u", ".puffinwatch", "bin"));
  });

  it("uninstall removes only launchers it made", async () => {
    const home = await mkdtemp(join(tmpdir(), "pw-add-"));
    const dir = launcherDir("linux", {}, home);
    await mkdir(dir, { recursive: true });
    const l = launcher("linux", "work");
    await writeFile(join(dir, l.file), l.text);
    await writeFile(join(dir, "claude-mine"), "#!/bin/sh\nmy own\n");
    await writeFile(join(dir, "other"), `# ${LAUNCHER_MARKER}\n`);
    expect(await removeClaudeLaunchers("linux", {}, home)).toEqual(["claude-work"]);
    expect((await readdir(dir)).sort()).toEqual(["claude-mine", "other"]);
    expect(await readFile(join(dir, "claude-mine"), "utf8")).toContain("my own");
  });
});
