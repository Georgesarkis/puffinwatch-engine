import type { CursorFetch, CursorPlanFetch } from "../../../domain/ports.js";
import { vendorFetch } from "../../egress/vendor-http.js";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { openSqlite } from "../../sqlite.js";
import { cursorPlanOf, cursorPlanPart, type PlanFetchFailure } from "@puffinwatch/protocol";
import { parseCursorCsv } from "@puffinwatch/vendors";
import { failureOfStatus, readAnswer } from "./failure.js";

/**
 * Cursor keeps its usage on cursor.com, not in local logs. When the Cursor app is signed in on this
 * computer, its login token is in Cursor's own settings database (state.vscdb, key cursorAuth/accessToken).
 * PuffinWatch reads it read-only and sends it only to cursor.com, to download the same usage CSV as the
 * dashboard's Export button. The token is never printed, stored or uploaded; nothing is written to Cursor's files.
 *
 * The CSV endpoint is not publicly documented and may change: failure means "no Cursor data", never a crash.
 */
export const CURSOR_ORIGIN = "https://cursor.com";
export const CURSOR_CSV_PATH = "/api/dashboard/export-usage-events-csv";
const TOKEN_KEY = "cursorAuth/accessToken";
const JWT_RE = /eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/;
// Cursor v3.32+ (renamed "Grok Build") stores the xAI login token encrypted under these keys, and leaves
// cursorAuth/accessToken empty. PuffinWatch can't read the token, so only the key NAMES are ever checked.
const NEW_LOGIN_KEYS = ["secret://cursorAuth/xaiBrowserSession", "cursorAuth/dpopJkt"];

/** Folder holding Cursor's state.vscdb on this OS ($PUFFINWATCH_CURSOR_DIR overrides). */
export function cursorStateDir(env: NodeJS.ProcessEnv = process.env, home = homedir(), platform = process.platform): string {
  if (env.PUFFINWATCH_CURSOR_DIR) return env.PUFFINWATCH_CURSOR_DIR;
  const base =
    platform === "win32"
      ? env.APPDATA || join(home, "AppData", "Roaming")
      : platform === "darwin"
        ? join(home, "Library", "Application Support")
        : env.XDG_CONFIG_HOME || join(home, ".config");
  return join(base, "Cursor", "User", "globalStorage");
}

export const cursorDbFile = (env?: NodeJS.ProcessEnv) => join(cursorStateDir(env), "state.vscdb");

export const asText = (v: unknown): string => (typeof v === "string" ? v : v instanceof Uint8Array ? Buffer.from(v).toString("utf8") : "");

/** The access token of the signed-in Cursor app, or null. $PUFFINWATCH_CURSOR_TOKEN overrides (headless machines). */
export async function readCursorToken(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  if (env.PUFFINWATCH_CURSOR_TOKEN) return env.PUFFINWATCH_CURSOR_TOKEN.trim();
  const file = cursorDbFile(env);
  const db = await openSqlite(file);
  if (db) {
    try {
      const row = db.query("select value from ItemTable where key = ?", TOKEN_KEY) as { value?: unknown } | undefined;
      const m = asText(row?.value).match(JWT_RE);
      if (m) return m[0];
    } catch {
      // Locked or a different layout: fall back to reading the bytes.
    } finally {
      db.close();
    }
  }
  // No SQLite in this runtime (Node 20): the key and its value sit next to each other in the file.
  try {
    const raw = (await readFile(file)).toString("latin1");
    let at = raw.lastIndexOf(TOKEN_KEY);
    while (at >= 0) {
      const m = raw.slice(at + TOKEN_KEY.length, at + TOKEN_KEY.length + 4096).match(JWT_RE);
      if (m && m.index! < 8) return m[0];
      at = raw.lastIndexOf(TOKEN_KEY, at - 1);
    }
  } catch {
    // No Cursor on this computer.
  }
  return null;
}

/** True when Cursor is signed in with the new Grok Build login (encrypted token), which PuffinWatch can't
 *  read. Only the key NAMES are checked, never the values, and nothing is sent anywhere. */
export async function hasNewCursorLogin(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const file = cursorDbFile(env);
  const db = await openSqlite(file);
  if (db) {
    try {
      const row = db.query("select key from ItemTable where key in (?, ?) limit 1", ...NEW_LOGIN_KEYS) as { key?: unknown } | undefined;
      return row !== undefined && row !== null;
    } catch {
      // Locked or a different layout: fall back to scanning the bytes.
    } finally {
      db.close();
    }
  }
  // No SQLite in this runtime (Node 20): the key names sit next to their values in the file.
  try {
    const raw = (await readFile(file)).toString("latin1");
    return NEW_LOGIN_KEYS.some((k) => raw.includes(k));
  } catch {
    return false;
  }
}

/** The Cursor user id inside the token (JWT "sub", e.g. "auth0|user_01..." -> "user_01..."). */
export function cursorUserId(token: string): string | null {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")) as { sub?: unknown };
    return typeof payload.sub === "string" && payload.sub ? payload.sub.split("|").pop()! : null;
  } catch {
    return null;
  }
}

/** Opaque key for the Cursor account, so two computers on one account aren't counted twice. Not reversible. */
export const cursorAccountKey = (userId: string): string =>
  createHash("sha256").update(`puffinwatch-cursor:${userId}`).digest("hex").slice(0, 16);

/** Download this account's usage since `since` from cursor.com and parse it. */
export async function fetchCursorUsage(
  env: NodeJS.ProcessEnv = process.env,
  since: Date,
  doFetch: typeof fetch = vendorFetch,
  now = new Date(),
): Promise<CursorFetch> {
  const token = await readCursorToken(env);
  const userId = token ? cursorUserId(token) : null;
  if (!token || !userId) return { ok: false, code: (await hasNewCursorLogin(env)) ? "new-login" : "no-login" };
  const url = `${CURSOR_ORIGIN}${CURSOR_CSV_PATH}?startDate=${since.getTime()}&endDate=${now.getTime()}&strategy=tokens`;
  let res: Response;
  try {
    res = await doFetch(url, {
      headers: {
        cookie: `WorkosCursorSessionToken=${encodeURIComponent(`${userId}::${token}`)}`,
        accept: "text/csv",
        referer: `${CURSOR_ORIGIN}/dashboard`,
        origin: CURSOR_ORIGIN,
      },
      // Never follow a redirect: the token must only ever go to cursor.com.
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    return { ok: false, code: "network", detail: e instanceof Error ? e.message : String(e) };
  }
  if (res.status === 401 || res.status === 403) return { ok: false, code: "expired" };
  if (res.status >= 300 && res.status < 400) return { ok: false, code: "moved", detail: `HTTP ${res.status}` };
  if (res.status !== 200) return { ok: false, code: "http", detail: `HTTP ${res.status}` };
  const parsed = parseCursorCsv(await res.text());
  if (!parsed.ok) return { ok: false, code: "format", detail: parsed.error };
  return { ok: true, account: cursorAccountKey(userId), events: parsed.events };
}

export const CURSOR_PERIOD_PATH = "/api/dashboard/get-current-period-usage";
export const CURSOR_SUMMARY_PATH = "/api/usage-summary";

/**
 * Cursor's own plan numbers (the "Included usage" bar on cursor.com/dashboard), from the same login.
 * Only the plan-usage keys go up (`cursorPlanPart`): no message text, no names.
 */
export async function fetchCursorPlan(env: NodeJS.ProcessEnv = process.env, doFetch: typeof fetch = vendorFetch): Promise<CursorPlanFetch> {
  const token = await readCursorToken(env);
  const userId = token ? cursorUserId(token) : null;
  if (!token || !userId) return { ok: false, code: (await hasNewCursorLogin(env)) ? "new-login" : "no-login" };
  const headers = {
    cookie: `WorkosCursorSessionToken=${encodeURIComponent(`${userId}::${token}`)}`,
    accept: "application/json",
    referer: `${CURSOR_ORIGIN}/dashboard`,
    origin: CURSOR_ORIGIN,
  };
  let failure: PlanFetchFailure | undefined;
  const ask = async (path: string, post: boolean): Promise<{ status: number; json: unknown }> => {
    try {
      const res = await doFetch(`${CURSOR_ORIGIN}${path}`, {
        method: post ? "POST" : "GET",
        headers: post ? { ...headers, "content-type": "application/json" } : headers,
        ...(post ? { body: "{}" } : {}),
        redirect: "manual", // the token goes only to cursor.com
        signal: AbortSignal.timeout(20_000),
      });
      if (res.status !== 200) {
        failure = (await failureOfStatus(res)) ?? failure;
        return { status: res.status, json: null };
      }
      const read = await readAnswer(res);
      if ("failure" in read) {
        failure = read.failure;
        return { status: 200, json: null };
      }
      return { status: 200, json: read.json };
    } catch {
      return { status: 0, json: null };
    }
  };
  const [period, summary] = await Promise.all([ask(CURSOR_PERIOD_PATH, true), ask(CURSOR_SUMMARY_PATH, false)]);
  const f = failure ? { failure } : {};
  if ([period.status, summary.status].every((s) => s === 401 || s === 403)) return { ok: false, code: "expired" };
  if (period.json === null && summary.json === null) return { ok: false, code: period.status === 0 && summary.status === 0 ? "network" : "http", ...f };
  const body = cursorPlanPart(period.json, summary.json);
  const plan = cursorPlanOf(body);
  return { ok: true, at: new Date(), body, ...(plan ? { plan } : {}), ...f };
}

export type { CursorFetch, CursorPlanFetch };
