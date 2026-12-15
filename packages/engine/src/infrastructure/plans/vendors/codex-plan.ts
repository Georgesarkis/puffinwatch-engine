import { vendorFetch } from "../../egress/vendor-http.js";
import { execFile } from "node:child_process";
import { readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { codexUsagePart } from "@puffinwatch/protocol";
import { obj } from "../../tools/parsers/files.js";
import { failureOfStatus, readAnswer } from "./failure.js";
import type { PlanFetchFailure } from "@puffinwatch/protocol";
import { findOpencodeDbs, opencodeDataDirs } from "../../tools/parsers/opencode.js";
import { openSqlite } from "../../sqlite.js";

/**
 * Codex's own plan usage: the same numbers as Codex CLI's `/status` (5-hour % and weekly %).
 * Unlike local logs, they include everything on the ChatGPT account, and they keep updating even
 * when Codex only runs through OpenCode (which writes no Codex logs).
 *
 * Uses the ChatGPT login Codex CLI (`~/.codex/auth.json`) or OpenCode (its `credential` table or
 * `auth.json`) already saved on this computer. The token is sent only to chatgpt.com, never stored
 * elsewhere, printed or uploaded. Only the quota part of the answer is uploaded (`codexUsagePart`):
 * no user_id, account_id, email or the raw answer.
 *
 * Codex CLI's login is renewed when it has under a day left and Codex isn't running (`renewCodexLogin`),
 * so the card keeps updating when Codex is never opened. OpenCode's login is never renewed or written.
 *
 * The endpoint is not publicly documented and may change; failure just means "no Codex numbers".
 * PUFFINWATCH_NO_CODEX_PLAN=1 turns it off.
 */
export const CODEX_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
/** Where Codex CLI renews its login, and its public client id (codex-rs/login/src/auth/manager.rs). */
export const CODEX_TOKEN_URL = "https://auth.openai.com/oauth/token";
export const CODEX_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
/** Renew when the access token has less than this left. Codex itself renews 5 min before expiry, or every 8 days. */
const RENEW_BEFORE_MS = 24 * 3_600_000;
/** One renew attempt per this long per agent run, whatever the outcome. */
const RENEW_RETRY_MS = 6 * 3_600_000;

export interface CodexLogin {
  token: string;
  /** The ChatGPT account id, when the login names one. Never the email. */
  accountId: string | null;
  /** Where it came from, for doctor: "Codex CLI" or "OpenCode". Never the token. */
  from: string;
  /** Token expiry (ms epoch), or null when unknown. */
  expiresAt: number | null;
}

/** The middle part of a JWT, base64url-decoded; no signature check (it came from a local file). */
function jwtPayload(token: string): Record<string, unknown> | null {
  try {
    const mid = token.split(".")[1];
    if (!mid) return null;
    return obj(JSON.parse(Buffer.from(mid, "base64url").toString("utf8")));
  } catch {
    return null;
  }
}

/** The ChatGPT account id inside the token (claim "https://api.openai.com/auth" → chatgpt_account_id). */
function accountIdOf(token: string): string | null {
  const auth = obj(jwtPayload(token)?.["https://api.openai.com/auth"]);
  const id = auth?.chatgpt_account_id;
  return typeof id === "string" && id ? id : null;
}

/** Expiry in ms from an explicit value (OpenCode "expires", ms) or the JWT "exp" (seconds), else null. */
function expiresOf(token: string, explicitMs: number | null): number | null {
  if (explicitMs !== null) return explicitMs;
  const exp = jwtPayload(token)?.exp;
  return typeof exp === "number" && exp > 0 ? (exp < 10_000_000_000 ? exp * 1000 : exp) : null;
}

/** Codex CLI's saved ChatGPT login ($CODEX_HOME/auth.json, else ~/.codex/auth.json), or null. */
async function codexCliLogin(env: NodeJS.ProcessEnv, home: string): Promise<CodexLogin | null> {
  const file = join(env.CODEX_HOME || join(home, ".codex"), "auth.json");
  try {
    const doc = obj(JSON.parse(await readFile(file, "utf8")));
    const tokens = obj(doc?.tokens);
    if (!tokens) return null; // API-key mode: no OAuth tokens
    const token = tokens.access_token;
    if (typeof token !== "string" || !token) return null;
    const accountId = typeof tokens.account_id === "string" && tokens.account_id ? tokens.account_id : accountIdOf(token);
    return { token, accountId, from: "Codex CLI", expiresAt: expiresOf(token, null) };
  } catch {
    return null;
  }
}

/** The ChatGPT login in one OpenCode database's `credential` table (newer versions), or nothing. */
async function opencodeCredentialDb(file: string): Promise<CodexLogin[]> {
  const db = await openSqlite(file);
  if (!db) return [];
  const out: CodexLogin[] = [];
  try {
    // Only the access token, account id and expiry columns; never metadata (the email) or the refresh token.
    for (const row of db.all("SELECT json_extract(value, '$.access') AS access, json_extract(value, '$.accountId') AS accountId, json_extract(value, '$.expires') AS expires FROM credential WHERE integration_id = 'openai' AND active = 1")) {
      const token = row.access;
      if (typeof token !== "string" || !token) continue;
      const accountId = typeof row.accountId === "string" && row.accountId ? row.accountId : accountIdOf(token);
      const expires = typeof row.expires === "number" ? row.expires : null;
      out.push({ token, accountId, from: "OpenCode", expiresAt: expiresOf(token, expires) });
    }
  } catch {
    // The table may not exist in old OpenCode versions.
  } finally {
    try {
      db.close();
    } catch {
      // Already closed.
    }
  }
  return out;
}

/** OpenCode's old auth.json (`openai` key), or null. */
async function opencodeAuthJson(dir: string): Promise<CodexLogin | null> {
  try {
    const doc = obj(JSON.parse(await readFile(join(dir, "auth.json"), "utf8")));
    const o = obj(doc?.openai);
    if (!o) return null;
    const token = o.access;
    if (typeof token !== "string" || !token) return null;
    const accountId = typeof o.accountId === "string" && o.accountId ? o.accountId : accountIdOf(token);
    const expires = typeof o.expires === "number" ? o.expires : null;
    return { token, accountId, from: "OpenCode", expiresAt: expiresOf(token, expires) };
  } catch {
    return null;
  }
}

/** Every ChatGPT login on disk (deduped by token, freshest first), including expired ones. */
async function collectCodexLogins(env: NodeJS.ProcessEnv, home: string): Promise<CodexLogin[]> {
  const out: CodexLogin[] = [];
  const cli = await codexCliLogin(env, home);
  if (cli) out.push(cli);
  for (const dir of opencodeDataDirs(env, home)) {
    for (const db of await findOpencodeDbs(dir)) out.push(...(await opencodeCredentialDb(db)));
    const old = await opencodeAuthJson(dir);
    if (old) out.push(old);
  }
  const seen = new Set<string>();
  return out
    .sort((a, b) => (b.expiresAt ?? Infinity) - (a.expiresAt ?? Infinity))
    .filter((l) => !seen.has(l.token) && seen.add(l.token));
}

/** Live ChatGPT logins, freshest first: expired ones (60 s margin) are dropped. */
export async function findCodexLogins(env: NodeJS.ProcessEnv = process.env, home = homedir(), now = Date.now()): Promise<CodexLogin[]> {
  return (await collectCodexLogins(env, home)).filter((l) => l.expiresAt === null || l.expiresAt >= now + 60_000);
}

function askCodex(login: CodexLogin, fetchImpl: typeof fetch): Promise<Response> {
  const headers: Record<string, string> = { Authorization: `Bearer ${login.token}`, Accept: "application/json", "User-Agent": "puffinwatch" };
  if (login.accountId) headers["ChatGPT-Account-Id"] = login.accountId;
  return fetchImpl(CODEX_USAGE_URL, {
    headers,
    redirect: "error", // the token goes only to this host
    signal: AbortSignal.timeout(15_000),
  });
}

const run = promisify(execFile);

/** Is a Codex process running? Best effort without a shell; null when we can't tell. */
export async function codexRunning(): Promise<boolean | null> {
  try {
    const win = process.platform === "win32";
    const { stdout } = win
      ? await run("tasklist", ["/FO", "CSV", "/NH"], { timeout: 10_000, windowsHide: true })
      : await run("ps", ["-A", "-o", "comm="], { timeout: 10_000, windowsHide: true });
    return stdout.split(/\r?\n/).some((line) => {
      const name = win ? (line.split(",")[0] ?? "").replace(/"/g, "") : basename(line.trim());
      return name.toLowerCase().replace(/\.exe$/, "") === "codex";
    });
  } catch {
    return null;
  }
}

export type CodexRenew = { ok: true } | { ok: false; reason: "off" | "no-login" | "not-due" | "codex-running" | "no-refresh-token" | "rejected" | "unreachable" | "changed" | "tried" };

let renewTriedAt = 0;
/** Tests only: forget the last attempt. */
export const resetCodexRenew = (): void => {
  renewTriedAt = 0;
};

/** Token endpoint and client id for this login: Codex's own provenance when it points at auth.openai.com, else the defaults. */
function renewTarget(tokens: Record<string, unknown>): { url: string; clientId: string } {
  const prov = obj(tokens.oauth_provenance);
  let url = CODEX_TOKEN_URL;
  try {
    const issuer = typeof prov?.issuer === "string" ? new URL(prov.issuer) : null;
    if (issuer && issuer.protocol === "https:" && issuer.host === "auth.openai.com") url = `${issuer.origin}/oauth/token`;
  } catch {
    // Not a URL: default.
  }
  const id = prov?.client_id;
  return { url, clientId: typeof id === "string" && /^app_[A-Za-z0-9]+$/.test(id) ? id : CODEX_CLIENT_ID };
}

/**
 * Renew Codex CLI's saved ChatGPT login the way Codex does, so the Codex card keeps updating when
 * Codex itself is never opened. OpenAI refresh tokens are single-use, so this is careful:
 * - only Codex CLI's auth.json (never OpenCode's login), only when the access token has under a day left;
 * - not while a Codex process runs (Codex might renew at the same moment), nor when we can't tell;
 * - written back only if the file still holds the tokens we started from (Codex does the same check),
 *   every other field kept, temp file + rename;
 * - one attempt per 6 h. PUFFINWATCH_NO_RENEW=1 turns it off (same switch as Claude).
 * The refresh token goes only to auth.openai.com. Nothing is logged or returned but a reason.
 */
export async function renewCodexLogin(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = vendorFetch,
  home = homedir(),
  isRunning: () => Promise<boolean | null> = codexRunning,
  now = Date.now(),
): Promise<CodexRenew> {
  if (env.PUFFINWATCH_NO_RENEW === "1" || env.PUFFINWATCH_NO_CODEX_PLAN === "1") return { ok: false, reason: "off" };
  const file = join(env.CODEX_HOME || join(home, ".codex"), "auth.json");
  let doc: Record<string, unknown> | null;
  try {
    doc = obj(JSON.parse(await readFile(file, "utf8")));
  } catch {
    return { ok: false, reason: "no-login" };
  }
  const tokens = obj(doc?.tokens);
  const access = tokens?.access_token;
  if (!doc || !tokens || typeof access !== "string" || !access) return { ok: false, reason: "no-login" };
  const exp = expiresOf(access, null);
  if (exp !== null && exp - now > RENEW_BEFORE_MS) return { ok: false, reason: "not-due" };
  const refresh = tokens.refresh_token;
  if (typeof refresh !== "string" || !refresh) return { ok: false, reason: "no-refresh-token" };
  if (now - renewTriedAt < RENEW_RETRY_MS) return { ok: false, reason: "tried" };
  if ((await isRunning()) !== false) return { ok: false, reason: "codex-running" };
  renewTriedAt = now;
  const { url, clientId } = renewTarget(tokens);
  let data: Record<string, unknown> | null;
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": "puffinwatch" },
      body: JSON.stringify({ client_id: clientId, grant_type: "refresh_token", refresh_token: refresh }),
      redirect: "error", // the refresh token goes only to this host
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status >= 500 || res.status === 429) return { ok: false, reason: "unreachable" };
    if (!res.ok) return { ok: false, reason: "rejected" };
    data = obj(await res.json());
  } catch {
    return { ok: false, reason: "unreachable" };
  }
  const newAccess = data?.access_token;
  if (typeof newAccess !== "string" || !newAccess) return { ok: false, reason: "rejected" };
  try {
    // Compare-and-swap: Codex may have renewed meanwhile. Then its tokens win and we write nothing.
    const now2 = obj(JSON.parse(await readFile(file, "utf8")));
    const t2 = obj(now2?.tokens);
    if (!now2 || !t2 || t2.access_token !== access || t2.refresh_token !== refresh) return { ok: false, reason: "changed" };
    t2.access_token = newAccess;
    if (typeof data!.refresh_token === "string" && data!.refresh_token) t2.refresh_token = data!.refresh_token;
    if (typeof data!.id_token === "string" && data!.id_token) t2.id_token = data!.id_token;
    now2.last_refresh = new Date().toISOString();
    const target = await realpath(file).catch(() => file);
    const mode = await stat(target).then((s) => s.mode & 0o777).catch(() => 0o600);
    const tmp = `${target}.puffinwatch-${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(now2, null, 2), { mode });
    await rename(tmp, target);
  } catch {
    // Couldn't save: Codex may ask to sign in again (the old refresh token is used up).
    return { ok: false, reason: "changed" };
  }
  return { ok: true };
}

export type CodexRaw = (
  | { ok: true; at: Date; body: Record<string, unknown>; plan?: string }
  | { ok: false; reason: "no-login" | "expired" | "rejected" | "unreachable" }
) & {
  /** Set when a renew of Codex CLI's login was tried this time (ok or not), for the agent's log. */
  renew?: CodexRenew;
  /** ChatGPT answered something unexpected (a changed format): cleaned, for the team server. */
  failure?: PlanFetchFailure;
};

/** Ask ChatGPT with each login until one answers. Returns only the quota part of the answer. */
export async function fetchCodexPlanRaw(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = vendorFetch,
  home = homedir(),
  renew: (env: NodeJS.ProcessEnv, fetchImpl: typeof fetch, home: string) => Promise<CodexRenew> = renewCodexLogin,
): Promise<CodexRaw> {
  if (env.PUFFINWATCH_NO_CODEX_PLAN === "1") return { ok: false, reason: "no-login" };
  // Renew Codex CLI's login first when it's nearly out (it decides itself; usually "not-due").
  const r = await renew(env, fetchImpl, home);
  const tried = r.ok || r.reason === "rejected" || r.reason === "unreachable" || r.reason === "changed" ? { renew: r } : {};
  const res = await askWithLogins(env, fetchImpl, home);
  return { ...res, ...tried };
}

async function askWithLogins(env: NodeJS.ProcessEnv, fetchImpl: typeof fetch, home: string): Promise<CodexRaw> {
  const all = await collectCodexLogins(env, home);
  if (all.length === 0) return { ok: false, reason: "no-login" };
  const live = all.filter((l) => l.expiresAt === null || l.expiresAt >= Date.now() + 60_000);
  if (live.length === 0) return { ok: false, reason: "expired" };
  let unreachable = false;
  let failure: PlanFetchFailure | undefined;
  for (const l of live) {
    try {
      const res = await askCodex(l, fetchImpl);
      if (!res.ok) {
        if (res.status >= 500 || res.status === 429) unreachable = true;
        failure = (await failureOfStatus(res)) ?? failure;
        continue; // 401/403: this login is no longer valid. Try the next one.
      }
      const read = await readAnswer(res);
      if ("failure" in read) {
        failure = read.failure;
        continue;
      }
      const body = codexUsagePart(read.json);
      const plan = typeof read.json.plan_type === "string" ? read.json.plan_type : undefined;
      return { ok: true, at: new Date(), body, ...(plan ? { plan } : {}) };
    } catch {
      unreachable = true;
    }
  }
  return { ok: false, reason: failure || unreachable ? "unreachable" : "rejected", ...(failure ? { failure } : {}) };
}

/** Explain whether Codex numbers can be fetched. Never prints a token. */
export async function codexDoctor(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = vendorFetch, home = homedir()): Promise<string[]> {
  const out = ["Codex"];
  if (env.PUFFINWATCH_NO_CODEX_PLAN === "1") return [...out, "  -  Turned off (PUFFINWATCH_NO_CODEX_PLAN=1)"];
  const all = await collectCodexLogins(env, home);
  if (all.length === 0) {
    out.push("  -  No ChatGPT login found (open Codex or OpenCode once to save one). Skipping.");
    return out;
  }
  const left = (ms: number) => (ms >= 2 * 86_400_000 ? `${Math.floor(ms / 86_400_000)} days` : `${Math.max(0, Math.floor(ms / 3_600_000))} h`);
  const cli = all.find((l) => l.from === "Codex CLI");
  if (cli?.expiresAt) {
    const ms = cli.expiresAt - Date.now();
    const renewNote = env.PUFFINWATCH_NO_RENEW === "1" ? "renewing is off (PUFFINWATCH_NO_RENEW=1)" : "renews itself with under 1 day left, while Codex is closed";
    out.push(`     Codex CLI login ${ms > 0 ? `good for ${left(ms)}` : "expired"}; ${renewNote}`);
  }
  const live = all.filter((l) => l.expiresAt === null || l.expiresAt >= Date.now() + 60_000);
  if (live.length === 0) {
    out.push("  x  the ChatGPT login on this computer has expired; open Codex or OpenCode once to renew it");
    return out;
  }
  for (const l of live) {
    try {
      const res = await askCodex(l, fetchImpl);
      if (!res.ok) {
        out.push(`  x  ${l.from} login: ChatGPT answered HTTP ${res.status}`);
        continue;
      }
      const json = obj(await res.json()) ?? {};
      out.push(`  ok ${l.from} login: picked keys: ${Object.keys(codexUsagePart(json)).join(", ")}`);
      return out;
    } catch (e) {
      out.push(`  x  ${l.from} login: couldn't reach ChatGPT (${e instanceof Error ? e.name : "error"})`);
    }
  }
  return out;
}
