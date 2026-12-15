import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { type UsageEvent } from "@puffinwatch/protocol";
import { providerOf } from "@puffinwatch/vendors";
import { openSqlite, type Sqlite } from "../../sqlite.js";
import { isDir, num, obj } from "./files.js";

/**
 * OpenCode (opencode.ai) keeps its usage in <data dir>/opencode*.db (SQLite, 1.2+) and, before that,
 * in <data dir>/storage/message/<session>/*.json. The data dir is $XDG_DATA_HOME/opencode, else
 * ~/.local/share/opencode (also on macOS and Windows). PUFFINWATCH_OPENCODE_DIRS (comma-separated data
 * dirs) overrides it; OPENCODE_DB adds one more database file.
 *
 * PRIVACY: the message JSON also holds the message text (v2) and project folders (v1). The SQL below only
 * asks for json_extract of model, time and token fields, never the whole `data` column, and never opens
 * the session / part / project tables. Legacy files are parsed and reduced to the same fields.
 */
export const OPENCODE_DB_RE = /^opencode(-[A-Za-z0-9._-]+)?\.db$/;
/** File names in the data dir whose change means new usage (the database or its WAL). */
export const OPENCODE_WATCH_RE = /^opencode(-[A-Za-z0-9._-]+)?\.db(-wal)?$/;

/** Candidate data folders, whether or not they exist yet. */
export function opencodeDataDirs(env: NodeJS.ProcessEnv = process.env, home = homedir()): string[] {
  if (env.PUFFINWATCH_OPENCODE_DIRS) return env.PUFFINWATCH_OPENCODE_DIRS.split(",").map((s) => s.trim()).filter(Boolean);
  return [join(env.XDG_DATA_HOME || join(home, ".local", "share"), "opencode")];
}

export async function opencodeDirs(env: NodeJS.ProcessEnv = process.env, home = homedir()): Promise<string[]> {
  const out: string[] = [];
  for (const d of opencodeDataDirs(env, home)) if (await isDir(d)) out.push(d);
  return out;
}

/** opencode.db and opencode-<channel>.db in a data dir (not the -wal / -shm / -journal files). */
export async function findOpencodeDbs(dir: string): Promise<string[]> {
  try {
    const names = await readdir(dir, { withFileTypes: true });
    return names.filter((e) => e.isFile() && OPENCODE_DB_RE.test(e.name)).map((e) => join(dir, e.name)).sort();
  } catch {
    return [];
  }
}

/** The fields read from one assistant message, from SQL or from a legacy JSON file. Nothing else is ever read. */
export interface OpencodeFields {
  /** `$.id` of the message JSON, when it has one (v1 and legacy files). */
  id?: unknown;
  /** The row's own id column. */
  rowId?: unknown;
  model?: unknown;
  created?: unknown;
  completed?: unknown;
  input?: unknown;
  output?: unknown;
  reasoning?: unknown;
  cacheRead?: unknown;
  cacheWrite?: unknown;
  total?: unknown;
  /** The provider id (`$.providerID` or `$.model.providerID`). Mapped to a fixed enum, never stored raw. */
  provider?: unknown;
}

export interface OpencodeParsed {
  event: UsageEvent;
  /** Same message in another table, channel database or legacy file has the same key. */
  key: string | null;
  /** Same response copied into a forked session. */
  fingerprint: string;
  /** The message had its own `$.id`. */
  hasId: boolean;
}

const asNum = (v: unknown): number | null => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};
const idOf = (v: unknown): string | null => (typeof v === "string" && v ? v : typeof v === "number" ? String(v) : null);

/** "anthropic/claude-sonnet-4.5" -> "claude-sonnet-4.5". */
export function opencodeModel(raw: unknown): string {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  const m = s.slice(s.lastIndexOf("/") + 1);
  return m || "opencode-unknown";
}

/**
 * One assistant message to a usage event. OpenCode's input already excludes cached tokens. Reasoning is
 * billed as output, unless `total` shows the writer had already put it inside `output`. OpenCode's own
 * `cost` is ignored: spend is estimated from our price table like for every other tool.
 */
export function parseOpencodeRow(f: OpencodeFields): OpencodeParsed | null {
  // OpenCode driving the Claude Code harness: Claude Code's own logs already hold these tokens.
  if (typeof f.provider === "string" && f.provider.trim().toLowerCase() === "claude-agent") return null;
  let created = asNum(f.created);
  if (created === null || created <= 0) return null;
  if (created < 1e12) created *= 1000; // seconds
  const ts = new Date(created);
  if (Number.isNaN(ts.getTime())) return null;
  const input = num(f.input);
  const rawOutput = num(f.output);
  const reasoning = num(f.reasoning);
  const cacheRead = num(f.cacheRead);
  const cacheWrite = num(f.cacheWrite);
  const total = asNum(f.total);
  const reasoningInOutput = total !== null && total === input + rawOutput + cacheRead + cacheWrite;
  const output = reasoningInOutput ? rawOutput : rawOutput + reasoning;
  if (input + output + cacheRead + cacheWrite === 0) return null;
  const model = opencodeModel(f.model);
  const mid = idOf(f.id);
  const rid = idOf(f.rowId);
  const fingerprint = [created, asNum(f.completed) ?? "", model, input, rawOutput, reasoning, cacheRead, cacheWrite].join("|");
  return {
    event: {
      tool: "opencode",
      model,
      timestamp: ts,
      inputTokens: input,
      outputTokens: output,
      cacheWriteTokens: cacheWrite,
      cacheReadTokens: cacheRead,
      reasoningTokens: reasoning,
      provider: providerOf(f.provider),
    },
    key: mid ?? rid,
    fingerprint,
    hasId: mid !== null,
  };
}

/** The same field list for both schemas. Each value is one json_extract; `data` itself is never selected. */
const FIELDS = `id AS rowId,
  json_extract(data, '$.id') AS id,
  coalesce(json_extract(data, '$.modelID'), json_extract(data, '$.model.id')) AS model,
  coalesce(json_extract(data, '$.providerID'), json_extract(data, '$.model.providerID')) AS provider,
  json_extract(data, '$.time.created') AS created,
  json_extract(data, '$.time.completed') AS completed,
  json_extract(data, '$.tokens.input') AS input,
  json_extract(data, '$.tokens.output') AS output,
  json_extract(data, '$.tokens.reasoning') AS reasoning,
  json_extract(data, '$.tokens.cache.read') AS cacheRead,
  json_extract(data, '$.tokens.cache.write') AS cacheWrite,
  json_extract(data, '$.tokens.total') AS total`;
const V1_SQL = `SELECT ${FIELDS} FROM message WHERE json_extract(data, '$.role') = 'assistant'`;
const V2_SQL = `SELECT ${FIELDS} FROM session_message WHERE type = 'assistant'`;

function hasTable(db: Sqlite, name: string): boolean {
  return db.query("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?", name) != null; // bun:sqlite gives null, node:sqlite undefined
}

/** Assistant rows of one database, from whichever of the two schemas it has. A failing table doesn't drop the other. */
export async function readOpencodeDb(file: string, open: (file: string) => Promise<Sqlite | null> = openSqlite): Promise<OpencodeFields[]> {
  const db = await open(file);
  if (!db) return [];
  const rows: OpencodeFields[] = [];
  for (const [table, sql] of [["message", V1_SQL], ["session_message", V2_SQL]] as const) {
    try {
      if (hasTable(db, table)) rows.push(...(db.all(sql) as OpencodeFields[]));
    } catch {
      // Locked or busy, or another layout: skip this table this round.
    }
  }
  try {
    db.close();
  } catch {
    // Already closed.
  }
  return rows;
}

/** A legacy message file reduced to the same fields. Text, folders and everything else are dropped here. */
export function opencodeFieldsOfObject(o: Record<string, unknown>): OpencodeFields | null {
  if (o.role !== "assistant") return null;
  const tokens = obj(o.tokens);
  if (!tokens) return null;
  const cache = obj(tokens.cache);
  const time = obj(o.time);
  const model = obj(o.model);
  return {
    id: o.id,
    model: o.modelID ?? model?.id,
    provider: o.providerID ?? model?.providerID,
    created: time?.created,
    completed: time?.completed,
    input: tokens.input,
    output: tokens.output,
    reasoning: tokens.reasoning,
    cacheRead: cache?.read,
    cacheWrite: cache?.write,
    total: tokens.total,
  };
}

/** <dir>/storage/message/<session>/*.json, optionally only files changed since modifiedSince (ms). */
export async function findOpencodeLegacy(dir: string, modifiedSince?: number): Promise<string[]> {
  const root = join(dir, "storage", "message");
  const out: string[] = [];
  let sessions;
  try {
    sessions = await readdir(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const s of sessions) {
    if (!s.isDirectory()) continue;
    let files;
    try {
      files = await readdir(join(root, s.name), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const f of files) {
      if (!f.isFile() || !f.name.endsWith(".json")) continue;
      const p = join(root, s.name, f.name);
      if (modifiedSince !== undefined) {
        try {
          if ((await stat(p)).mtimeMs < modifiedSince) continue;
        } catch {
          continue;
        }
      }
      out.push(p);
    }
  }
  return out.sort();
}

async function changedSince(file: string, modifiedSince?: number): Promise<boolean> {
  if (modifiedSince === undefined) return true;
  for (const f of [file, `${file}-wal`]) {
    try {
      if ((await stat(f)).mtimeMs >= modifiedSince) return true;
    } catch {
      // No such file (no WAL): ignore.
    }
  }
  return false;
}

export async function loadOpencode(
  dirs: string[],
  modifiedSince?: number,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ events: UsageEvent[] }> {
  const events: UsageEvent[] = [];
  const seenKeys = new Set<string>();
  const seenPrints = new Set<string>();
  const add = (f: OpencodeFields): void => {
    const p = parseOpencodeRow(f);
    if (!p) return;
    if (p.key && seenKeys.has(p.key)) return;
    // A forked session copies the message under a new row id; without its own `$.id` it is told apart by its numbers.
    if (!p.hasId && seenPrints.has(p.fingerprint)) return;
    if (p.key) seenKeys.add(p.key);
    seenPrints.add(p.fingerprint);
    events.push(p.event);
  };

  const dbs = new Set<string>();
  for (const dir of dirs) for (const f of await findOpencodeDbs(dir)) dbs.add(f);
  if (env.OPENCODE_DB) {
    try {
      if ((await stat(env.OPENCODE_DB)).isFile()) dbs.add(env.OPENCODE_DB);
    } catch {
      // Not there (yet).
    }
  }
  for (const file of [...dbs].sort()) {
    if (!(await changedSince(file, modifiedSince))) continue;
    for (const row of await readOpencodeDb(file)) add(row);
  }

  for (const dir of dirs) {
    for (const file of await findOpencodeLegacy(dir, modifiedSince)) {
      try {
        const o = obj(JSON.parse(await readFile(file, "utf8")));
        const f = o && opencodeFieldsOfObject(o);
        if (f) add(f);
      } catch {
        // A file that vanished, is half written or isn't JSON: skip it, keep the rest.
      }
    }
  }
  return { events };
}
