import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { TeamConfig } from "../../domain/ports.js";

export type { TeamConfig };

export function configDir(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  return env.PUFFINWATCH_HOME || env.LIMITCLOCK_HOME || join(home, ".puffinwatch");
}

/** Where the old name (LimitClock) kept the team login; read once and moved to configDir. */
export function legacyConfigFile(env: NodeJS.ProcessEnv = process.env, home = homedir()): string | null {
  return env.PUFFINWATCH_HOME || env.LIMITCLOCK_HOME ? null : join(home, ".limitclock", "config.json");
}

const configFile = (env?: NodeJS.ProcessEnv, home?: string) => join(configDir(env, home), "config.json");

async function parseConfig(file: string): Promise<TeamConfig | null> {
  try {
    const c = JSON.parse(await readFile(file, "utf8")) as Partial<TeamConfig>;
    return c.server && c.token ? (c as TeamConfig) : null;
  } catch {
    return null;
  }
}

export async function readConfig(env?: NodeJS.ProcessEnv, home?: string): Promise<TeamConfig | null> {
  const c = await parseConfig(configFile(env, home));
  if (c) return c;
  // Renamed from LimitClock: carry the old login over, even when the installer already made ~/.puffinwatch/bin.
  const legacy = legacyConfigFile(env, home);
  const old = legacy ? await parseConfig(legacy) : null;
  if (!old) return null;
  await writeConfig(old, env, home);
  await rm(legacy!, { force: true });
  return old;
}

export async function writeConfig(c: TeamConfig, env?: NodeJS.ProcessEnv, home?: string): Promise<void> {
  const dir = configDir(env, home);
  const file = configFile(env, home);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify(c, null, 2) + "\n", { mode: 0o600 });
  // mode only applies to new files: tighten ones made by the installer or an older version too.
  if (process.platform !== "win32") {
    await chmod(dir, 0o700).catch(() => {});
    await chmod(file, 0o600).catch(() => {});
  }
}

export async function deleteConfig(env?: NodeJS.ProcessEnv, home?: string): Promise<void> {
  await rm(configFile(env, home), { force: true });
  const legacy = legacyConfigFile(env, home);
  if (legacy) await rm(legacy, { force: true });
}

/** Environment that limits log discovery to the Claude logins this computer uploads (all, or those chosen at login). */
export async function teamEnv(cfg: TeamConfig, env: NodeJS.ProcessEnv = process.env): Promise<NodeJS.ProcessEnv> {
  if (!cfg.claudeAccounts?.length) return env;
  // By name, so a login folder made after the agent started is still matched (or left out) correctly.
  return { ...env, PUFFINWATCH_CLAUDE_ACCOUNTS: cfg.claudeAccounts.join(",") };
}
