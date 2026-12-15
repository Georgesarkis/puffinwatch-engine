import { spawn } from "node:child_process";
import { chmod, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Platform } from "./uninstall.js";
import { configDir } from "@puffinwatch/engine";

/**
 * `puffinwatch add-claude <name>`: a second Claude Code account on this computer, the way Claude's
 * own docs say (one CLAUDE_CONFIG_DIR folder per account, https://code.claude.com/docs/en/authentication):
 *   1. makes the folder ~/.claude-<name> (the agent finds it by itself: accounts.ts),
 *   2. puts a `claude-<name>` command on PATH that starts Claude with that folder,
 *   3. runs `claude auth login` with that folder, so the person signs in in the browser.
 * PuffinWatch never sees the login: Claude Code saves it in that folder like it always does.
 */

/** A launcher PuffinWatch wrote; uninstall removes only files carrying it. */
export const LAUNCHER_MARKER = "made by puffinwatch add-claude";

/** Short, safe account names that work as a folder suffix, a command name and a dashboard label. */
export const CLAUDE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,19}$/;

export function checkClaudeName(raw: string | undefined): { ok: true; name: string } | { ok: false; why: string } {
  const name = (raw ?? "").trim().toLowerCase();
  if (!name) return { ok: false, why: "Give the account a short name, e.g. puffinwatch add-claude work" };
  if (!CLAUDE_NAME_RE.test(name)) return { ok: false, why: "Use only letters, numbers and -, at most 20 characters (e.g. work)." };
  if (name === "default" || name === "main") return { ok: false, why: `"${name}" is the name of your first account. Pick another, e.g. work.` };
  return { ok: true, name };
}

/** Folder that holds the `claude-<name>` command: on PATH after the PuffinWatch installer ran. */
export function launcherDir(platform: Platform, env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  return platform === "win32" ? join(configDir(env, home), "bin") : join(home, ".local", "bin");
}

/** The `claude-<name>` command: file name and contents. */
export function launcher(platform: Platform, name: string): { file: string; text: string } {
  if (platform === "win32") {
    return {
      file: `claude-${name}.cmd`,
      text: `@echo off\r\nrem ${LAUNCHER_MARKER}: Claude Code with the "${name}" account\r\nset "CLAUDE_CONFIG_DIR=%USERPROFILE%\\.claude-${name}"\r\nclaude %*\r\n`,
    };
  }
  return {
    file: `claude-${name}`,
    text: `#!/bin/sh\n# ${LAUNCHER_MARKER}: Claude Code with the "${name}" account\nCLAUDE_CONFIG_DIR="$HOME/.claude-${name}" exec claude "$@"\n`,
  };
}

async function writeLauncher(dir: string, l: { file: string; text: string }): Promise<"written" | "kept"> {
  const path = join(dir, l.file);
  const old = await readFile(path, "utf8").catch(() => null);
  if (old !== null && !old.includes(LAUNCHER_MARKER)) return "kept"; // someone's own command: never overwrite
  await mkdir(dir, { recursive: true });
  await writeFile(path, l.text);
  await chmod(path, 0o755).catch(() => {});
  return "written";
}

/** Launchers `add-claude` made (uninstall removes them; the account folders stay, they are Claude's). */
export async function removeClaudeLaunchers(platform: Platform, env: NodeJS.ProcessEnv = process.env, home = homedir()): Promise<string[]> {
  const dir = launcherDir(platform, env, home);
  const removed: string[] = [];
  for (const f of await readdir(dir).catch(() => [] as string[])) {
    if (!/^claude-[a-z0-9-]+(\.cmd)?$/.test(f)) continue;
    const text = await readFile(join(dir, f), "utf8").catch(() => "");
    if (!text.includes(LAUNCHER_MARKER)) continue;
    await rm(join(dir, f), { force: true }).catch(() => {});
    removed.push(f.replace(/\.cmd$/, ""));
  }
  return removed;
}

function runClaudeLogin(root: string): Promise<number | "missing"> {
  return new Promise((done) => {
    // shell on Windows: claude is often claude.cmd (npm) or claude.exe, and only the shell finds both.
    const p = spawn("claude", ["auth", "login"], {
      stdio: "inherit",
      env: { ...process.env, CLAUDE_CONFIG_DIR: root },
      shell: process.platform === "win32",
    });
    p.on("error", () => done("missing"));
    p.on("exit", (code) => done(code ?? 1));
  });
}

export async function addClaude(rawName: string | undefined, opts: { login?: boolean } = {}): Promise<number> {
  const check = checkClaudeName(rawName);
  if (!check.ok) {
    console.error(check.why);
    return 1;
  }
  const { name } = check;
  const platform = process.platform as Platform;
  const home = homedir();
  const root = join(home, `.claude-${name}`);
  await mkdir(root, { recursive: true });
  const l = launcher(platform, name);
  const wrote = await writeLauncher(launcherDir(platform), l);
  const cmd = `claude-${name}`;
  if (wrote === "kept") console.log(`You already have your own ${cmd} command; left it as it is.`);

  if (opts.login !== false) {
    console.log(`Sign in with your "${name}" Claude account in the browser that opens.\n`);
    const r = await runClaudeLogin(root);
    if (r === "missing") {
      console.error(`Claude Code isn't installed (no "claude" command). Install it, then run this again.`);
      return 1;
    }
    if (r !== 0) {
      console.error(`\nSign-in didn't finish. Run this again: puffinwatch add-claude ${name}`);
      return 1;
    }
  }
  console.log(`\nAll done. Your "${name}" account is ready.`);
  console.log(`  Start Claude with it:   ${cmd}`);
  console.log(`  Your other account:     claude`);
  console.log(`PuffinWatch shows it as "${name} login" once you use it.`);
  console.log(`Open a new ${platform === "win32" ? "PowerShell" : "terminal"} window before you type ${cmd} the first time.`);
  return 0;
}
