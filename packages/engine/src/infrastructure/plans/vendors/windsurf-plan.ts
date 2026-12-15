import { vendorFetch } from "../../egress/vendor-http.js";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { windsurfPlanOf, windsurfPlanPart, type PlanFetchFailure } from "@puffinwatch/protocol";
import { failureOfStatus, readAnswer } from "./failure.js";
import { devinRoots } from "../../tools/parsers/devin.js";
import { openSqlite } from "../../sqlite.js";
import { asText } from "./cursor.js";

/**
 * Windsurf / Devin plan quota (beta): the daily and weekly "% remaining" the app shows.
 *
 * Uses the API key Windsurf or Devin Desktop already saved on this computer (read-only, from its
 * state.vscdb), or the Devin CLI's credentials.toml. The key is sent only to server.codeium.com (the
 * app's own backend), never stored, printed or uploaded by PuffinWatch. Only the quota part of the
 * answer is uploaded (`windsurfPlanPart`): no name, email or team fields.
 *
 * Undocumented endpoint (used by several open-source usage monitors); failure just means "no Windsurf numbers".
 * PUFFINWATCH_NO_WINDSURF_PLAN=1 turns it off.
 */
export const WINDSURF_STATUS_URL = "https://server.codeium.com/exa.seat_management_pb.SeatManagementService/GetUserStatus";
const AUTH_KEY = "windsurfAuthStatus";
const APPS = ["Devin", "devin", "Devin - Next", "Windsurf", "Windsurf - Next"];

export interface WindsurfKey {
  key: string;
  /** Where it came from, for doctor: "$WINDSURF_API_KEY", "Windsurf app", "Devin CLI". Never the key. */
  from: string;
}

/** Folders that hold each app's state.vscdb (<config>/<App>/User/globalStorage). */
export function windsurfStateDirs(env: NodeJS.ProcessEnv = process.env, home = homedir(), platform = process.platform): string[] {
  const base =
    platform === "win32"
      ? env.APPDATA || join(home, "AppData", "Roaming")
      : platform === "darwin"
        ? join(home, "Library", "Application Support")
        : env.XDG_CONFIG_HOME || join(home, ".config");
  return APPS.map((a) => join(base, a, "User", "globalStorage"));
}

const KEY_RE = /"apiKey"\s*:\s*"([^"\\]{8,300})"/;

async function keyFromStateDb(file: string): Promise<string | null> {
  const db = await openSqlite(file);
  if (db) {
    try {
      const row = db.query("select value from ItemTable where key = ?", AUTH_KEY) as { value?: unknown } | undefined;
      const m = asText(row?.value).match(KEY_RE);
      if (m) return m[1]!;
    } catch {
      // Locked or a different layout: fall back to reading the bytes.
    } finally {
      db.close();
    }
  }
  // No SQLite in this runtime (Node 20): the key name and its JSON value sit next to each other in the file.
  try {
    const raw = (await readFile(file)).toString("latin1");
    let at = raw.lastIndexOf(AUTH_KEY);
    while (at >= 0) {
      const m = raw.slice(at + AUTH_KEY.length, at + AUTH_KEY.length + 8192).match(KEY_RE);
      if (m && m.index! < 16) return m[1]!;
      at = raw.lastIndexOf(AUTH_KEY, at - 1);
    }
  } catch {
    // App not installed.
  }
  return null;
}

async function keyFromCredentials(file: string): Promise<string | null> {
  try {
    const m = (await readFile(file, "utf8")).match(/^\s*windsurf_api_key\s*=\s*["']([^"'\r\n]{8,300})["']/m);
    return m ? m[1]! : null;
  } catch {
    return null;
  }
}

/** Every key we can find, best first: $PUFFINWATCH_WINDSURF_KEY, $WINDSURF_API_KEY, the apps' state.vscdb, the Devin CLI. */
export async function findWindsurfKeys(env: NodeJS.ProcessEnv = process.env, home = homedir(), platform = process.platform): Promise<WindsurfKey[]> {
  const out: WindsurfKey[] = [];
  if (env.PUFFINWATCH_WINDSURF_KEY?.trim()) out.push({ key: env.PUFFINWATCH_WINDSURF_KEY.trim(), from: "$PUFFINWATCH_WINDSURF_KEY" });
  if (env.WINDSURF_API_KEY?.trim()) out.push({ key: env.WINDSURF_API_KEY.trim(), from: "$WINDSURF_API_KEY" });
  for (const dir of windsurfStateDirs(env, home, platform)) {
    const k = await keyFromStateDb(join(dir, "state.vscdb"));
    if (k) out.push({ key: k, from: "Windsurf app" });
  }
  for (const root of devinRoots(env, home, platform)) {
    for (const f of [join(root, "credentials.toml"), join(root, "cli", "credentials.toml")]) {
      const k = await keyFromCredentials(f);
      if (k) out.push({ key: k, from: "Devin CLI" });
    }
  }
  const seen = new Set<string>();
  return out.filter((l) => !seen.has(l.key) && seen.add(l.key));
}

function askWindsurf(key: string, fetchImpl: typeof fetch): Promise<Response> {
  return fetchImpl(WINDSURF_STATUS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Connect-Protocol-Version": "1" },
    body: JSON.stringify({ metadata: { apiKey: key, ideName: "windsurf", ideVersion: "1.0.0", extensionName: "windsurf", extensionVersion: "1.0.0", locale: "en" } }),
    redirect: "error", // the key goes only to this host
    signal: AbortSignal.timeout(15_000),
  });
}

export type WindsurfRaw =
  | { ok: true; at: Date; body: Record<string, unknown>; plan?: string }
  | { ok: false; reason: "no-login" | "rejected" | "unreachable"; failure?: PlanFetchFailure };

/** Ask Windsurf with each key until one is accepted. Returns only the quota part of the answer. */
export async function fetchWindsurfRaw(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = vendorFetch, home = homedir(), platform = process.platform): Promise<WindsurfRaw> {
  if (env.PUFFINWATCH_NO_WINDSURF_PLAN === "1") return { ok: false, reason: "no-login" };
  const keys = await findWindsurfKeys(env, home, platform);
  if (keys.length === 0) return { ok: false, reason: "no-login" };
  let unreachable = false;
  let failure: PlanFetchFailure | undefined;
  for (const k of keys) {
    try {
      const res = await askWindsurf(k.key, fetchImpl);
      if (!res.ok) {
        if (res.status >= 500 || res.status === 429) unreachable = true;
        failure = (await failureOfStatus(res)) ?? failure;
        continue; // 401/403: this key is no longer valid. Try the next one.
      }
      const read = await readAnswer(res);
      if ("failure" in read) {
        failure = read.failure;
        continue;
      }
      const body = windsurfPlanPart(read.json);
      const plan = windsurfPlanOf(body);
      return { ok: true, at: new Date(), body, ...(plan ? { plan } : {}) };
    } catch {
      unreachable = true;
    }
  }
  return { ok: false, reason: failure || unreachable ? "unreachable" : "rejected", ...(failure ? { failure } : {}) };
}

/** Explain whether Windsurf numbers can be fetched. Never prints a key. */
export async function windsurfDoctor(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = vendorFetch, home = homedir(), platform = process.platform): Promise<string[]> {
  const out = ["Windsurf (Devin), beta"];
  if (env.PUFFINWATCH_NO_WINDSURF_PLAN === "1") return [...out, "  -  Turned off (PUFFINWATCH_NO_WINDSURF_PLAN=1)"];
  const keys = await findWindsurfKeys(env, home, platform);
  if (keys.length === 0) {
    out.push("  -  No Windsurf or Devin login found (sign in to the app on this computer). Skipping.");
    return out;
  }
  for (const k of keys) {
    try {
      const res = await askWindsurf(k.key, fetchImpl);
      if (!res.ok) {
        out.push(`  x  login from ${k.from}: Windsurf answered HTTP ${res.status}`);
        continue;
      }
      const body = windsurfPlanPart(await res.json());
      out.push(`  ok login from ${k.from}: answered HTTP ${res.status}, ${Object.keys(body).length} quota keys picked`);
      return out;
    } catch (e) {
      out.push(`  x  login from ${k.from}: couldn't reach Windsurf (${e instanceof Error ? e.name : "error"})`);
    }
  }
  return out;
}
