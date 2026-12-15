import { execFile } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";
import { antigravityPlanOf, antigravityPlanPart } from "@puffinwatch/protocol";

/**
 * Google Antigravity's own plan quota, from the user's Antigravity CLI (`agy usage --json`). One row
 * per quota limit: model group, limit, remaining (fraction or count) and reset time. The CLI is found
 * by its absolute path (no `which`, no shell) and run with a minimal environment that has no
 * PuffinWatch token and no API key. Only the quota part of the answer is uploaded (`antigravityPlanPart`).
 *
 * If `agy` isn't installed (or isn't signed in), nothing happens: no card, no problem row, no log line.
 * `PUFFINWATCH_NO_ANTIGRAVITY_PLAN=1` turns it off; `puffinwatch doctor` is the only place that explains it.
 */
export const AGY_ARGS = ["usage", "--json"] as const;

const run = promisify(execFile);

/** Candidate locations of the `agy` binary, best first. */
export function agyCandidates(env: NodeJS.ProcessEnv = process.env, home = homedir(), platform = process.platform): string[] {
  const out: string[] = [];
  if (env.PUFFINWATCH_AGY_PATH) out.push(env.PUFFINWATCH_AGY_PATH);
  const exe = platform === "win32" ? "agy.exe" : "agy";
  if (platform === "win32") {
    if (env.LOCALAPPDATA) {
      out.push(join(env.LOCALAPPDATA, "agy", "bin", exe));
      out.push(join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links", exe));
    }
    if (env.ProgramFiles) out.push(join(env.ProgramFiles, "WinGet", "Links", exe));
  } else {
    out.push(join(home, ".local", "bin", exe));
    if (env.HOMEBREW_PREFIX) out.push(join(env.HOMEBREW_PREFIX, "bin", exe));
    out.push(join("/opt/homebrew", "bin", exe));
    out.push(join("/usr/local", "bin", exe));
  }
  for (const dir of (env.PATH ?? "").split(delimiter)) if (dir) out.push(join(dir, exe));
  return [...new Set(out)];
}

/** The first `agy` binary that is a regular file (and executable on POSIX), or null. No `which`, no shell. */
export async function findAgy(env: NodeJS.ProcessEnv = process.env, home = homedir(), platform = process.platform): Promise<string | null> {
  for (const p of agyCandidates(env, home, platform)) {
    try {
      const st = await stat(p);
      if (!st.isFile()) continue;
      if (platform !== "win32" && (st.mode & 0o111) === 0) continue;
      return p;
    } catch {
      // Not there.
    }
  }
  return null;
}

/**
 * The environment agy is run in: only the variables it needs to find its config and keyring, plus a
 * fixed PATH (per OS) and auto-update off. Never the PuffinWatch token, never GEMINI_API_KEY.
 */
export function minimalEnv(env: NodeJS.ProcessEnv, home: string, platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  const systemRoot = env.SystemRoot || "C:\\Windows";
  const out: NodeJS.ProcessEnv = {
    HOME: env.HOME ?? home,
    PATH:
      platform === "win32"
        ? `${systemRoot}\\System32;${systemRoot};${systemRoot}\\System32\\Wbem`
        : platform === "darwin"
          ? "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
          : "/usr/local/bin:/usr/bin:/bin",
    AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    NO_COLOR: "1",
  };
  for (const k of [
    "USERPROFILE", "LOCALAPPDATA", "APPDATA", "SystemRoot", "ComSpec", "PATHEXT", "WINDIR", "ProgramData", "SystemDrive",
    "TEMP", "TMP", "XDG_CONFIG_HOME", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "GEMINI_CLI_HOME", "LANG",
  ] as const) {
    if (env[k] !== undefined) out[k] = env[k];
  }
  return out;
}

export type AntigravityRaw =
  | { ok: true; at: Date; body: Record<string, unknown>; plan?: string }
  | { ok: false; reason: "off" | "not-installed" | "no-login" | "unreachable" | "bad-output" };

/** Run the user's own agy (`usage --json`) and keep only the quota part of its answer. Never logs stdout or stderr. */
export async function fetchAntigravityRaw(
  env: NodeJS.ProcessEnv = process.env,
  home = homedir(),
  platform = process.platform,
  timeoutMs = 15_000,
): Promise<AntigravityRaw> {
  if (env.PUFFINWATCH_NO_ANTIGRAVITY_PLAN === "1") return { ok: false, reason: "off" };
  const abs = await findAgy(env, home, platform);
  if (!abs) return { ok: false, reason: "not-installed" };
  try {
    const { stdout } = await run(abs, [...AGY_ARGS], {
      timeout: timeoutMs,
      maxBuffer: 512_000,
      windowsHide: true,
      cwd: tmpdir(),
      env: minimalEnv(env, home, platform),
    });
    let parsed: unknown;
    try {
      parsed = JSON.parse(stdout);
    } catch {
      return { ok: false, reason: "bad-output" };
    }
    const body = antigravityPlanPart(parsed);
    const plan = antigravityPlanOf(parsed);
    return { ok: true, at: new Date(), body, ...(plan ? { plan } : {}) };
  } catch (e) {
    const err = e as { stderr?: unknown };
    if (typeof err.stderr === "string" && /sign in/i.test(err.stderr)) return { ok: false, reason: "no-login" };
    return { ok: false, reason: "unreachable" };
  }
}

/** "~/.local/bin/agy": shortened, never a full path. */
function shortPath(p: string, home: string): string {
  return p.startsWith(home) ? `~${p.slice(home.length)}` : `~/${basename(p)}`;
}

/** Explain whether Antigravity numbers can be fetched. Never prints a token or a full path. */
export async function antigravityDoctor(env: NodeJS.ProcessEnv = process.env, home = homedir(), platform = process.platform): Promise<string[]> {
  const out = ["Antigravity (agy)"];
  if (env.PUFFINWATCH_NO_ANTIGRAVITY_PLAN === "1") return [...out, "  -  Turned off (PUFFINWATCH_NO_ANTIGRAVITY_PLAN=1)"];
  const abs = await findAgy(env, home, platform);
  if (!abs) return [...out, "  -  agy not installed. Skipping."];
  const r = await fetchAntigravityRaw(env, home, platform);
  if (!r.ok) {
    if (r.reason === "no-login") return [...out, "  x  not signed in"];
    if (r.reason === "bad-output") return [...out, "  x  agy gave unreadable output"];
    return [...out, "  x  couldn't run agy"];
  }
  out.push(`  ok agy at ${shortPath(abs, home)}: answered HTTP 200, ${Object.keys(r.body).length} quota keys picked`);
  return out;
}
