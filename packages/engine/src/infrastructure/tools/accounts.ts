import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { isDir } from "./parsers/files.js";

/**
 * One Claude Code login. Claude Code keeps each account in its own config folder
 * (CLAUDE_CONFIG_DIR), so work and personal logins live side by side, e.g.
 * ~/.claude (default) and ~/.claude-work.
 */
export interface ClaudeAccount {
  /** "default" for ~/.claude, else the folder suffix: ~/.claude-work -> "work", ~/.claude2 -> "2". */
  name: string;
  root: string;
}

/** A second login's folder: ~/.claude-work, ~/.claude_work, ~/.claude.work or ~/.claude2. */
export const LOGIN_FOLDER = /^\.claude(?:[-_.].+|\d+)$/;

export function accountName(root: string): string {
  const b = root.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? root;
  if (b === ".claude" || b === "claude") return "default";
  const m = /^\.?claude(?:[-_.](.+)|(\d+))$/.exec(b);
  return m ? (m[1] ?? m[2])! : b;
}

const list = (v: string | undefined): string[] => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);

/**
 * Every Claude login on this computer: ~/.claude, ~/.config/claude, every ~/.claude-<name>
 * (or ~/.claude<number>) folder, plus the folders in $CLAUDE_CONFIG_DIR (comma-separated).
 *
 * $CLAUDE_CONFIG_DIR only ADDS folders. People switch Claude logins by setting it (often for good,
 * in the user environment), so the agent started from that environment must still count the others.
 * $PUFFINWATCH_CLAUDE_DIRS (comma-separated) replaces the search with exactly those folders.
 * $PUFFINWATCH_CLAUDE_ACCOUNTS (comma-separated names) keeps only those logins: `login --accounts`.
 */
export async function discoverClaudeAccounts(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
): Promise<ClaudeAccount[]> {
  let roots: string[];
  if (env.PUFFINWATCH_CLAUDE_DIRS) {
    roots = list(env.PUFFINWATCH_CLAUDE_DIRS);
  } else {
    roots = [join(home, ".claude"), join(home, ".config", "claude")];
    try {
      for (const ent of await readdir(home, { withFileTypes: true })) {
        if (ent.isDirectory() && LOGIN_FOLDER.test(ent.name)) roots.push(join(home, ent.name));
      }
    } catch {
      // Home not readable; use the defaults.
    }
    roots.push(...list(env.CLAUDE_CONFIG_DIR));
  }
  const only = list(env.PUFFINWATCH_CLAUDE_ACCOUNTS);
  const out: ClaudeAccount[] = [];
  const seen = new Set<string>();
  const seenRoots = new Set<string>();
  for (const root of roots) {
    const key = resolve(root).replace(/[\\/]+$/, "").toLowerCase();
    if (seenRoots.has(key) || !(await isDir(root))) continue;
    seenRoots.add(key);
    let name = accountName(root);
    while (seen.has(name)) name = `${name}+`;
    seen.add(name);
    if (only.length && !only.includes(name)) continue;
    out.push({ name, root });
  }
  return out;
}
