import type { CursorTeamCode, CursorTeamFetch } from "../../../domain/ports.js";
import { vendorFetch } from "../../egress/vendor-http.js";
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type UsageEvent } from "@puffinwatch/protocol";
import { EMAIL_HASH_PREFIX, normalizeEmail, parseCursorTeamPage, type CursorTeamPage } from "@puffinwatch/vendors";
import { configDir } from "../../config/config-store.js";

/**
 * A team admin can give PuffinWatch a Grok Build (Cursor) team API key they made themselves, with the
 * "view usage and spend" permission only (`puffinwatch cursor-key`; never a command-line argument).
 * The key is kept only on this computer (`cursor-team.json` in the config folder, mode 0600, or
 * $PUFFINWATCH_CURSOR_TEAM_KEY) and sent only to api.cursor.com. Only time, model and token counts are
 * read; each user email is hashed on the spot (never stored, logged or uploaded) to match the person to
 * a PuffinWatch member. The key itself is never logged or uploaded.
 */

export const CURSOR_API_ORIGIN = "https://api.cursor.com";
export const CURSOR_TEAM_PATH = "/teams/filtered-usage-events";
const KEY_FILE = "cursor-team.json";
const PAGE_SIZE = 1000;
const MAX_PAGES = 100;

export const cursorTeamKeyFile = (env: NodeJS.ProcessEnv = process.env): string => join(configDir(env), KEY_FILE);

/** The key, from $PUFFINWATCH_CURSOR_TEAM_KEY first, then the local file. Never logged. */
export async function readCursorTeamKey(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  if (env.PUFFINWATCH_CURSOR_TEAM_KEY) return env.PUFFINWATCH_CURSOR_TEAM_KEY.trim();
  try {
    const raw = JSON.parse(await readFile(cursorTeamKeyFile(env), "utf8")) as { key?: unknown };
    return typeof raw.key === "string" && raw.key ? raw.key : null;
  } catch {
    return null;
  }
}

/** Save the key to its own file, mode 0600, dir mode 0700 (same tightening as writeConfig). */
export async function writeCursorTeamKey(key: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const dir = configDir(env);
  const file = cursorTeamKeyFile(env);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify({ key }, null, 2) + "\n", { mode: 0o600 });
  if (process.platform !== "win32") {
    await chmod(dir, 0o700).catch(() => {});
    await chmod(file, 0o600).catch(() => {});
  }
}

export async function deleteCursorTeamKey(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  await rm(cursorTeamKeyFile(env), { force: true });
}

/** Cursor team keys look like `crsr_` + many base64url-ish characters. */
export const validCursorTeamKey = (s: string): boolean => /^[A-Za-z0-9_-]{20,200}$/.test(s.trim());

/** Opaque who-hash for a member's email, made the moment the email is seen and never reversed. */
export const emailWho = (email: string): string =>
  createHash("sha256").update(`${EMAIL_HASH_PREFIX}${normalizeEmail(email)}`).digest("hex").slice(0, 32);

type TeamPage =
  | { ok: true; rows: Extract<CursorTeamPage, { ok: true }>["rows"]; hasNext: boolean; skipped: number }
  | { ok: false; code: Exclude<CursorTeamCode, "too-many">; detail?: string };

/** One POST to /teams/filtered-usage-events. The key goes only to api.cursor.com, never through a redirect. */
async function postCursorTeamPage(
  key: string,
  page: number,
  pageSize: number,
  since: Date,
  now: Date,
  doFetch: typeof fetch,
): Promise<TeamPage> {
  let res: Response;
  try {
    res = await doFetch(`${CURSOR_API_ORIGIN}${CURSOR_TEAM_PATH}`, {
      method: "POST",
      headers: {
        authorization: `Basic ${Buffer.from(`${key}:`).toString("base64")}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ startDate: since.getTime(), endDate: now.getTime(), page, pageSize, product: "cursor" }),
      redirect: "manual", // the key must only ever go to api.cursor.com
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    return { ok: false, code: "network", detail: e instanceof Error ? e.message : String(e) };
  }
  if (res.status === 401 || res.status === 403) return { ok: false, code: "bad-key" };
  if (res.status === 429) return { ok: false, code: "rate" };
  if (res.status >= 300 && res.status < 400) return { ok: false, code: "moved", detail: `HTTP ${res.status}` };
  if (res.status !== 200) return { ok: false, code: "http", detail: `HTTP ${res.status}` };
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return { ok: false, code: "format" };
  }
  const parsed = parseCursorTeamPage(body);
  if (!parsed.ok) return { ok: false, code: "format" };
  return { ok: true, rows: parsed.rows, hasNext: parsed.hasNext, skipped: parsed.skipped };
}

/**
 * Pull the team's usage events since `since`, page by page (pageSize 1000, at most 100 pages). Emails
 * are hashed the moment they are read: the returned Map holds only who-hashes and counts.
 */
export async function fetchCursorTeamUsage(
  key: string,
  since: Date,
  doFetch: typeof fetch = vendorFetch,
  now = new Date(),
): Promise<CursorTeamFetch> {
  const people = new Map<string, UsageEvent[]>();
  let skipped = 0;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const r = await postCursorTeamPage(key, page, PAGE_SIZE, since, now, doFetch);
    if (!r.ok) return { ok: false, code: r.code, ...(r.detail ? { detail: r.detail } : {}) };
    skipped += r.skipped;
    for (const row of r.rows) {
      const who = emailWho(row.email);
      const list = people.get(who) ?? [];
      list.push(row.event);
      people.set(who, list);
    }
    if (!r.hasNext) break;
    if (page === MAX_PAGES) return { ok: false, code: "too-many" };
  }
  return { ok: true, people, skipped };
}

/** One test call (last hour, pageSize 1), used by `puffinwatch cursor-key` before saving the key. */
export async function probeCursorTeamKey(
  key: string,
  doFetch: typeof fetch = vendorFetch,
  now = new Date(),
): Promise<{ ok: true } | { ok: false; code: Exclude<CursorTeamCode, "too-many">; detail?: string }> {
  const r = await postCursorTeamPage(key, 1, 1, new Date(now.getTime() - 3_600_000), now, doFetch);
  if (!r.ok) return r;
  return { ok: true };
}

export type { CursorTeamCode, CursorTeamFetch };
