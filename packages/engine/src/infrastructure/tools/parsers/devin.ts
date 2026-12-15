import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { UsageEvent } from "@puffinwatch/protocol";
import { isDir, num, obj } from "./files.js";

/**
 * Devin CLI (Windsurf's terminal agent, beta) writes one log per session:
 * <root>/cli/sessions/<id>/log.jsonl. root is %APPDATA%\devin on Windows, else $XDG_DATA_HOME/devin
 * (default ~/.local/share/devin); on macOS ~/Library/Application Support/devin is checked too.
 * PUFFINWATCH_DEVIN_DIR replaces the root.
 *
 * Only `log.jsonl` is opened, and of each line only: the time, generation_model, request_id, node id and
 * the four token counts. Message content, title and working directory are never looked at, and
 * meta.json (title, working directory) and the old sessions.db (conversation text) are not opened at all.
 * The Devin Desktop agent keeps no token counts on this computer, so it is not read.
 */
export function devinRoots(env: NodeJS.ProcessEnv = process.env, home = homedir(), platform = process.platform): string[] {
  if (env.PUFFINWATCH_DEVIN_DIR) return [env.PUFFINWATCH_DEVIN_DIR];
  const roots =
    platform === "win32"
      ? [join(env.APPDATA || join(home, "AppData", "Roaming"), "devin")]
      : [join(env.XDG_DATA_HOME || join(home, ".local", "share"), "devin"), ...(platform === "darwin" ? [join(home, "Library", "Application Support", "devin")] : [])];
  return [...new Set(roots)];
}

/** Candidate session folders (one per root), whether or not they exist yet (so the agent can wait for one). */
export function devinCandidates(env: NodeJS.ProcessEnv = process.env, home = homedir(), platform = process.platform): string[] {
  return [...new Set(devinRoots(env, home, platform).map((r) => join(r, "cli", "sessions")))];
}

/** Session folders that exist: the folders to read and to watch. */
export async function devinDirs(env: NodeJS.ProcessEnv = process.env, home = homedir(), platform = process.platform): Promise<string[]> {
  const out: string[] = [];
  for (const d of devinCandidates(env, home, platform)) if (await isDir(d)) out.push(d);
  return out;
}

/** <sessions>/<id>/log.jsonl for every session, newest change only when modifiedSince is given. */
export async function findDevinLogs(sessionsDir: string, modifiedSince?: number): Promise<string[]> {
  const out: string[] = [];
  let ids;
  try {
    ids = await readdir(sessionsDir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of ids) {
    if (!ent.isDirectory()) continue;
    const file = join(sessionsDir, ent.name, "log.jsonl");
    try {
      const s = await stat(file);
      if (!s.isFile() || (modifiedSince !== undefined && s.mtimeMs < modifiedSince)) continue;
      out.push(file);
    } catch {
      // No log.jsonl in this session folder.
    }
  }
  return out.sort();
}

const MODEL_OK = /^[A-Za-z0-9][A-Za-z0-9._:\-/@]{0,79}$/;

/** Unix seconds (or ms, or an ISO string) to a Date; null when it isn't a time. */
function when(v: unknown): Date | null {
  const n = typeof v === "string" && /^\d+(\.\d+)?$/.test(v) ? Number(v) : v;
  const d = typeof n === "number" && Number.isFinite(n) && n > 0 ? new Date(n < 10_000_000_000 ? n * 1000 : n) : typeof n === "string" ? new Date(n) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
}

interface Counted {
  requestId: string | null;
  event: UsageEvent;
}

/**
 * The responses of one log.jsonl. Only `kind: "node"` lines count. A node repeats as it is updated:
 * the LAST line of each node id wins.
 *
 * UNVERIFIED: whether input_tokens already includes cache reads. Devin's audit log says it does, so
 * the uncached input is input_tokens - cache_read_tokens (never below 0). If Devin turns out to report
 * them separately, this undercounts input and must change.
 */
export function devinResponses(text: string): Counted[] {
  const byNode = new Map<string, { at: unknown; created: unknown; model: unknown; requestId: unknown; m: Record<string, unknown> }>();
  let anon = 0;
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    let rec: Record<string, unknown> | null;
    try {
      rec = obj(JSON.parse(t));
    } catch {
      continue; // partial line from a session still being written
    }
    if (!rec || rec.kind !== "node") continue;
    const node = obj(rec.node);
    const meta = obj(obj(node?.message)?.metadata);
    const metrics = obj(meta?.metrics);
    if (!node || !meta || !metrics) continue;
    const id = typeof node.id === "string" && node.id ? node.id : `#${anon++}`;
    byNode.set(id, { at: rec.at, created: meta.created_at, model: meta.generation_model, requestId: meta.request_id, m: metrics });
  }
  const out: Counted[] = [];
  for (const n of byNode.values()) {
    const ts = when(n.created) ?? when(n.at);
    if (!ts) continue;
    const input = num(n.m.input_tokens);
    const cacheRead = num(n.m.cache_read_tokens);
    const output = num(n.m.output_tokens);
    const cacheWrite = num(n.m.cache_creation_tokens);
    const fresh = Math.max(0, input - cacheRead);
    if (fresh + cacheRead + cacheWrite + output === 0) continue;
    const model = typeof n.model === "string" && MODEL_OK.test(n.model) ? n.model : "devin-unknown";
    out.push({
      requestId: typeof n.requestId === "string" && n.requestId ? n.requestId : null,
      event: { tool: "windsurf", model, timestamp: ts, inputTokens: fresh, outputTokens: output, cacheWriteTokens: cacheWrite, cacheReadTokens: cacheRead, reasoningTokens: 0 },
    });
  }
  return out;
}

export async function loadDevin(dirs: string[], modifiedSince?: number): Promise<{ events: UsageEvent[] }> {
  const events: UsageEvent[] = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    for (const file of await findDevinLogs(dir, modifiedSince)) {
      try {
        for (const r of devinResponses(await readFile(file, "utf8"))) {
          // One request can sit in several nodes (or a copied session): count it once.
          if (r.requestId) {
            if (seen.has(r.requestId)) continue;
            seen.add(r.requestId);
          }
          events.push(r.event);
        }
      } catch {
        // A file that vanished or can't be read mid-session: skip it, keep the rest.
      }
    }
  }
  return { events };
}
