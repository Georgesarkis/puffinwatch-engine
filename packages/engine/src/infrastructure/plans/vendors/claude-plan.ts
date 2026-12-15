import { vendorFetch } from "../../egress/vendor-http.js";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, realpath, rename, writeFile } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { bucketNames, scrubPlanBody, type PlanFetchFailure, type PlanProblemReason } from "@puffinwatch/protocol";
import { failureOfStatus, readAnswer } from "./failure.js";
import { obj } from "../../tools/parsers/files.js";

/**
 * Claude's own plan usage: the same numbers as the "Plan usage limits" panel in
 * Claude and `/usage` in Claude Code. Unlike local logs, they include everything
 * on the account: other computers, claude.ai, mobile, and cloud sessions.
 *
 * Uses the OAuth token Claude Code stores on this machine. The token is sent
 * only to api.anthropic.com, never stored or uploaded by PuffinWatch.
 *
 * The endpoint is not publicly documented and may change; callers must treat
 * failure as "no plan data" and fall back to log-based estimates.
 */
export const CLAUDE_USAGE_URL = "https://api.anthropic.com/api/oauth/usage";


export interface ClaudeLogin {
  token: string;
  file: string;
  expiresAt: Date | null;
  scopes: string[];
  subscriptionType: string | null;
  /** Used only to renew the login at Claude's own token endpoint. Never printed, stored elsewhere or uploaded. */
  refreshToken: string | null;
}

/** Where a login read from the macOS Keychain says it came from (no file path; renewal skips it). */
export const KEYCHAIN_PREFIX = "keychain:";

/** Reads one generic-password item; null when it isn't there. Injectable for tests. */
export type KeychainReader = (service: string, account: string) => Promise<string | null>;

/**
 * The macOS Keychain items Claude Code keeps a login folder's login in, newest rule first.
 * Claude Code names the item "Claude Code-credentials", plus "-" and the first 8 hex of the
 * SHA-256 of the folder path when CLAUDE_CONFIG_DIR is set. The agent always names the folder,
 * so ~/.claude also tries the plain name (the usual case: Claude started without the variable).
 */
export function keychainServices(root: string, home = homedir()): string[] {
  const base = "Claude Code-credentials";
  const hash = (p: string) => `${base}-${createHash("sha256").update(p).digest("hex").slice(0, 8)}`;
  const trimmed = root.replace(/[\\/]+$/, "");
  const out: string[] = [];
  if (resolve(trimmed) === resolve(home, ".claude")) out.push(base);
  for (const p of [root, trimmed, trimmed.normalize("NFC")]) if (!out.includes(hash(p))) out.push(hash(p));
  return out;
}

/** /usr/bin/security, the same tool Claude Code uses to save the item. Never prints the secret. */
export const readMacKeychain: KeychainReader = (service, account) =>
  new Promise((done) => {
    execFile("/usr/bin/security", ["find-generic-password", "-s", service, "-a", account, "-w"], { timeout: 10_000 }, (err, stdout) => {
      done(err ? null : String(stdout).replace(/\n$/, "") || null);
    });
  });

const macUser = (env: NodeJS.ProcessEnv): string => {
  if (env.USER) return env.USER;
  try {
    return userInfo().username;
  } catch {
    return "claude-code-user";
  }
};

/** The login in Claude Code's saved JSON (file or Keychain item), or null. */
function parseLogin(text: string, file: string): ClaudeLogin | null {
  try {
    const o = obj(obj(JSON.parse(text))?.claudeAiOauth);
    const token = o?.accessToken;
    if (typeof token !== "string" || !token) return null;
    const exp = typeof o!.expiresAt === "number" ? new Date(o!.expiresAt < 10_000_000_000 ? o!.expiresAt * 1000 : o!.expiresAt) : null;
    return {
      token,
      file,
      expiresAt: exp,
      scopes: Array.isArray(o!.scopes) ? o!.scopes.filter((x): x is string => typeof x === "string") : [],
      subscriptionType: typeof o!.subscriptionType === "string" ? o!.subscriptionType : null,
      refreshToken: typeof o!.refreshToken === "string" && o!.refreshToken ? o!.refreshToken : null,
    };
  } catch {
    return null;
  }
}

export interface LoginLookup {
  platform?: NodeJS.Platform;
  keychain?: KeychainReader;
}

/**
 * Find the OAuth login Claude Code saved. $PUFFINWATCH_CLAUDE_TOKEN overrides the file.
 * On a Mac, Claude Code keeps it in the Keychain and only falls back to .credentials.json
 * when the Keychain refuses, so the Keychain is asked first there (read-only).
 */
export async function readClaudeLogin(env: NodeJS.ProcessEnv = process.env, home = homedir(), lookup: LoginLookup = {}): Promise<ClaudeLogin | null> {
  const envToken = env.PUFFINWATCH_CLAUDE_TOKEN || env.LIMITCLOCK_CLAUDE_TOKEN; // LIMITCLOCK_: old name
  if (envToken) {
    return { token: envToken, file: "$PUFFINWATCH_CLAUDE_TOKEN", expiresAt: null, scopes: [], subscriptionType: null, refreshToken: null };
  }
  const roots = env.CLAUDE_CONFIG_DIR
    ? env.CLAUDE_CONFIG_DIR.split(",").map((s) => s.trim()).filter(Boolean)
    : [join(home, ".claude"), join(home, ".config", "claude")];
  const mac = (lookup.platform ?? process.platform) === "darwin" && env.PUFFINWATCH_NO_KEYCHAIN !== "1";
  const keychain = lookup.keychain ?? readMacKeychain;
  for (const root of roots) {
    if (mac) {
      for (const service of keychainServices(root, home)) {
        const text = await keychain(service, macUser(env)).catch(() => null);
        const login = text ? parseLogin(text, `${KEYCHAIN_PREFIX}${service}`) : null;
        if (login) return login;
      }
    }
    for (const name of [".credentials.json", "credentials.json"]) {
      const file = join(root, name);
      const login = parseLogin(await readFile(file, "utf8").catch(() => ""), file);
      if (login) return login;
    }
  }
  return null;
}

// ---------- renewing a login ----------

/** Claude Code's own token endpoint and public client id (not a secret), the same ones Claude Code uses to renew. */
export const CLAUDE_TOKEN_URL = "https://platform.claude.com/v1/oauth/token";
export const CLAUDE_CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e";
/** Renew this long before the saved expiry. */
const RENEW_EARLY_MS = 5 * 60_000;

export const needsRenewal = (login: ClaudeLogin, now = Date.now()): boolean =>
  login.expiresAt !== null && login.expiresAt.getTime() - RENEW_EARLY_MS < now;

/**
 * Renew a saved Claude Code login the way Claude Code does: send the refresh token to Claude's
 * token endpoint, then write the new tokens back into the same credentials file, so Claude Code
 * keeps working with it (refresh tokens can rotate; the old one may stop working).
 *
 * Safe with Claude Code running: the file is read again right before and after asking, and if
 * Claude Code renewed it meanwhile, that login is used and nothing is written. Every other field
 * in the file is kept, and the file is replaced in one step (temp file + rename).
 * Set PUFFINWATCH_NO_RENEW=1 to turn this off.
 */
export async function renewClaudeLogin(
  login: ClaudeLogin,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = vendorFetch,
  home = homedir(),
): Promise<ClaudeLogin | null> {
  // A Keychain login is never renewed here: Claude Code renews it itself, and writing the Keychain is not ours to do.
  if (env.PUFFINWATCH_NO_RENEW === "1" || !login.refreshToken || login.file.startsWith("$") || login.file.startsWith(KEYCHAIN_PREFIX)) return null;
  const again = await readClaudeLogin({ ...env, PUFFINWATCH_CLAUDE_TOKEN: "", LIMITCLOCK_CLAUDE_TOKEN: "", CLAUDE_CONFIG_DIR: dirname(login.file) }, home);
  if (again && again.token !== login.token && !needsRenewal(again)) return again; // Claude Code renewed it already
  const refreshToken = again?.refreshToken ?? login.refreshToken;
  let data: Record<string, unknown> | null;
  try {
    const res = await fetchImpl(CLAUDE_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "anthropic-beta": "oauth-2025-04-20", Accept: "application/json", "User-Agent": "puffinwatch/0.1.0" },
      body: JSON.stringify({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: CLAUDE_CLIENT_ID }),
      redirect: "error", // the token goes only to this host
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    data = obj(await res.json());
  } catch {
    return null;
  }
  const access = data?.access_token;
  const expiresIn = Number(data?.expires_in);
  if (typeof access !== "string" || !access || !Number.isFinite(expiresIn) || expiresIn <= 0) return null;
  const newRefresh = typeof data!.refresh_token === "string" && data!.refresh_token ? (data!.refresh_token as string) : refreshToken;
  const expiresAt = Date.now() + Math.floor(expiresIn) * 1000;
  try {
    // Merge into what's on disk now: keep every other field Claude Code saves there.
    let doc: Record<string, unknown> = {};
    try {
      doc = obj(JSON.parse(await readFile(login.file, "utf8"))) ?? {};
    } catch {
      // Unreadable now: write just the login.
    }
    const prev = obj(doc.claudeAiOauth) ?? {};
    doc.claudeAiOauth = { ...prev, accessToken: access, refreshToken: newRefresh, expiresAt };
    // Dotfile setups keep this file as a link: write the real file, so the link stays and nothing else goes stale.
    const target = await realpath(login.file).catch(() => login.file);
    const tmp = `${target}.puffinwatch-${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(doc, null, 2), { mode: 0o600 });
    await rename(tmp, target);
  } catch {
    // Couldn't save (rare: file locked or read-only). Still use the new token this time; if the
    // refresh token rotated, Claude Code may ask that login to sign in again.
  }
  return { ...login, token: access, refreshToken: newRefresh, expiresAt: new Date(expiresAt) };
}

export async function readClaudeToken(env: NodeJS.ProcessEnv = process.env, home = homedir()): Promise<string | null> {
  return (await readClaudeLogin(env, home))?.token ?? null;
}

/** The endpoint's answer, untouched, for upload to the team server (percentages and reset times only). */
export type RawPlanResult =
  | { ok: true; body: unknown; at: Date; plan: string | null }
  | { ok: false; reason: string; code: PlanProblemReason; plan?: string | null; failure?: PlanFetchFailure };

function askUsage(token: string, fetchImpl: typeof fetch): Promise<Response> {
  return fetchImpl(CLAUDE_USAGE_URL, {
    headers: { Authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20", Accept: "application/json", "User-Agent": "puffinwatch/0.1.0" },
    redirect: "error", // the token goes only to this host
    signal: AbortSignal.timeout(5000),
  });
}

export async function fetchClaudePlanRaw(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = vendorFetch,
  home = homedir(),
): Promise<RawPlanResult> {
  let login = await readClaudeLogin(env, home);
  if (!login) return { ok: false, reason: "no Claude login found on this machine", code: "no-login" };
  if (needsRenewal(login)) login = (await renewClaudeLogin(login, env, fetchImpl, home)) ?? login;
  const plan = login.subscriptionType;
  if (login.expiresAt && login.expiresAt.getTime() < Date.now()) {
    const label = login.subscriptionType ? ` (${login.subscriptionType})` : "";
    return {
      ok: false,
      code: "login-expired",
      plan,
      reason: login.file.startsWith(KEYCHAIN_PREFIX)
        ? `the Claude Code login saved here${label} expired on ${login.expiresAt.toISOString().slice(0, 10)}. Start Claude Code with this login once: it renews it, and the numbers come back`
        : `the Claude Code login saved here${label} expired on ${login.expiresAt.toISOString().slice(0, 10)}. Run \`claude auth login\` with the account you want to track, then run puffinwatch again`,
    };
  }
  try {
    let res = await askUsage(login.token, fetchImpl);
    if (res.status === 401) {
      // Revoked early or renewed elsewhere: one renewal attempt, then one retry.
      const renewed = await renewClaudeLogin(login, env, fetchImpl, home);
      if (renewed) {
        login = renewed;
        res = await askUsage(login.token, fetchImpl);
      }
    }
    if (res.status === 401) {
      const stale = login.expiresAt && login.expiresAt.getTime() < Date.now();
      return {
        ok: false,
        code: stale ? "login-expired" : "login-rejected",
        plan,
        reason: stale
          ? "the saved Claude login has expired; run `puffinwatch doctor` for the fix"
          : "Anthropic rejected the saved Claude login; run `puffinwatch doctor` for details",
      };
    }
    if (!res.ok) {
      const failure = await failureOfStatus(res);
      return { ok: false, reason: `Claude usage service answered ${res.status}`, code: "unreachable", plan, ...(failure ? { failure } : {}) };
    }
    const read = await readAnswer(res);
    if ("failure" in read) return { ok: false, reason: "Claude usage service answered something unexpected", code: "unreachable", plan, failure: read.failure };
    // Usage numbers only: anything that could name a person (an email, an account name) stays on this computer.
    return { ok: true, body: scrubPlanBody(read.json), at: new Date(), plan };
  } catch (err) {
    return { ok: false, reason: `could not reach Claude usage service (${err instanceof Error ? err.name : "error"})`, code: "unreachable", plan };
  }
}

/** Explain, step by step, whether plan usage can be fetched. Never prints the token. */
export async function diagnoseClaudePlan(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = vendorFetch,
  home = homedir(),
  now = new Date(),
): Promise<string> {
  const out: string[] = ["Claude plan usage check"];
  const login = await readClaudeLogin(env, home);
  if (!login) {
    out.push(
      process.platform === "darwin"
        ? "  x No Claude login found (looked in the Keychain and for .credentials.json in ~/.claude and ~/.config/claude)."
        : "  x No Claude login file found (looked for .credentials.json in ~/.claude and ~/.config/claude).",
    );
    return out.join("\n");
  }
  out.push(`  ok Login found: ${login.file}`);
  if (login.subscriptionType) out.push(`  ok Plan: ${login.subscriptionType}`);
  if (login.scopes.length) out.push(`  ${login.scopes.includes("user:profile") ? "ok" : "x "} Scopes: ${login.scopes.join(", ")}`);
  if (login.expiresAt) {
    const mins = Math.round((login.expiresAt.getTime() - now.getTime()) / 60_000);
    out.push(
      mins > 0
        ? `  ok Token valid for another ${mins} min (until ${login.expiresAt.toISOString()})`
        : `  x  Token expired ${-mins} min ago (at ${login.expiresAt.toISOString()})`,
    );
  }
  try {
    const res = await fetchImpl(CLAUDE_USAGE_URL, {
      headers: { Authorization: `Bearer ${login.token}`, "anthropic-beta": "oauth-2025-04-20", Accept: "application/json", "User-Agent": "puffinwatch/0.1.0" },
      redirect: "error", // the token goes only to this host
      signal: AbortSignal.timeout(5000),
    });
    const raw = await res.text();
    const text = (login.token.length >= 8 ? raw.split(login.token).join("[token]") : raw).slice(0, 300);
    out.push(`  ${res.ok ? "ok" : "x "} Anthropic answered HTTP ${res.status}${res.ok ? "" : `: ${text}`}`);
    if (res.ok) {
      try {
        const body = JSON.parse(raw);
        out.push(`  ok Buckets: ${bucketNames(body).join(", ")}`);
      } catch {
        out.push("  x  Answer was not JSON");
      }
    }
  } catch (err) {
    out.push(`  x  Could not reach Anthropic: ${err instanceof Error ? err.message : String(err)}`);
  }
  return out.join("\n");
}
