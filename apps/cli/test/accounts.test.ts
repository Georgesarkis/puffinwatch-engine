import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { accountName, discoverClaudeAccounts } from "@puffinwatch/engine/infrastructure/tools/accounts.js";
import { renderStatus } from "../src/cli/commands.js";

describe("Claude accounts", () => {
  it("names accounts after their folder", () => {
    expect(accountName("/home/g/.claude")).toBe("default");
    expect(accountName("/home/g/.claude-work")).toBe("work");
    expect(accountName("C:\\Users\\g\\.claude-personal\\")).toBe("personal");
    expect(accountName("/home/g/.config/claude")).toBe("default");
  });

  it("finds ~/.claude and every ~/.claude-<name> folder", async () => {
    const home = mkdtempSync(join(tmpdir(), "lc-home-"));
    for (const d of [".claude", ".claude-work", ".claude-personal", ".claudeignore-me", "other"]) mkdirSync(join(home, d));
    const names = (await discoverClaudeAccounts({}, home)).map((a) => a.name).sort();
    expect(names).toEqual(["default", "personal", "work"]);
  });

  it("finds ~/.claude2-style folders too", async () => {
    const home = mkdtempSync(join(tmpdir(), "lc-home-"));
    for (const d of [".claude", ".claude2", ".claude_alt"]) mkdirSync(join(home, d));
    const names = (await discoverClaudeAccounts({}, home)).map((a) => a.name).sort();
    expect(names).toEqual(["2", "alt", "default"]);
    expect(accountName("/h/.claude2")).toBe("2");
  });

  it("CLAUDE_CONFIG_DIR adds a login; it never hides the others", async () => {
    // People switch Claude subscriptions by setting CLAUDE_CONFIG_DIR, often for good. The agent
    // started under that setting must still count ~/.claude and the other logins.
    const home = mkdtempSync(join(tmpdir(), "lc-home-"));
    mkdirSync(join(home, ".claude"));
    mkdirSync(join(home, ".claude-work"));
    mkdirSync(join(home, "x-other"));
    const names = async (env: NodeJS.ProcessEnv) => (await discoverClaudeAccounts(env, home)).map((a) => a.name).sort();
    expect(await names({ CLAUDE_CONFIG_DIR: join(home, "x-other") })).toEqual(["default", "work", "x-other"]);
    // Pointing at a login that is found anyway doesn't list it twice.
    expect(await names({ CLAUDE_CONFIG_DIR: join(home, ".claude-work") })).toEqual(["default", "work"]);
  });

  it("PUFFINWATCH_CLAUDE_DIRS replaces the search; PUFFINWATCH_CLAUDE_ACCOUNTS keeps chosen logins", async () => {
    const home = mkdtempSync(join(tmpdir(), "lc-home-"));
    for (const d of [".claude", ".claude-work", "x-only"]) mkdirSync(join(home, d));
    const only = await discoverClaudeAccounts({ PUFFINWATCH_CLAUDE_DIRS: join(home, "x-only") }, home);
    expect(only.map((a) => a.name)).toEqual(["x-only"]);
    const work = await discoverClaudeAccounts({ PUFFINWATCH_CLAUDE_ACCOUNTS: "work" }, home);
    expect(work.map((a) => a.name)).toEqual(["work"]);
  });

  it("does not show an account without local spend", () => {
    expect(renderStatus([], { tools: ["claude-code"], claudeAccount: "work", footer: false })).toBe("");
  });
});
