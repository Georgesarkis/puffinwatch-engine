import { copyFile, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { UsageEvent } from "@puffinwatch/protocol";
import { openSqlite, type Sqlite } from "../../sqlite.js";
import { isDir } from "./files.js";

/**
 * Google Antigravity (beta), the successor of Gemini CLI: the `agy` CLI, the desktop app and the IDE
 * extensions keep one SQLite file per conversation, `<uuid>.db`, with protobuf blobs inside. Read-only, and
 * only model, time and token counts are taken from them (never message text, titles or the workspace folder).
 *   CLI:        $GEMINI_CLI_HOME/.gemini/antigravity-cli/conversations   (default home = the user's home)
 *   App / IDE:  ~/.gemini/antigravity/conversations
 *   ACP:        ~/.gemini/antigravity-acp/conversations
 * PUFFINWATCH_ANTIGRAVITY_DIRS (comma-separated conversation folders) replaces all of them.
 * The blob layout is undocumented; it was worked out by the MIT-licensed tokscale project.
 */
/** Candidate conversation folders, whether or not they exist yet (so the agent can wait for a new one). */
export function antigravityCandidates(env: NodeJS.ProcessEnv = process.env, home = homedir()): string[] {
  const roots = env.PUFFINWATCH_ANTIGRAVITY_DIRS
    ? env.PUFFINWATCH_ANTIGRAVITY_DIRS.split(",").map((s) => s.trim()).filter(Boolean)
    : [
        join(env.GEMINI_CLI_HOME || home, ".gemini", "antigravity-cli", "conversations"),
        join(home, ".gemini", "antigravity", "conversations"),
        join(home, ".gemini", "antigravity-acp", "conversations"),
      ];
  return [...new Set(roots)];
}

export async function antigravityDirs(env: NodeJS.ProcessEnv = process.env, home = homedir()): Promise<string[]> {
  const out: string[] = [];
  for (const r of antigravityCandidates(env, home)) if (await isDir(r)) out.push(r);
  return out;
}

const mtimeOf = async (p: string): Promise<number> => {
  try {
    return (await stat(p)).mtimeMs;
  } catch {
    return 0;
  }
};

/** The `*.db` files directly in a conversation folder. The mtime of the db OR of its -wal counts. */
export async function findAntigravityDbs(dir: string, modifiedSince?: number): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith(".db")) continue;
    const p = join(dir, ent.name);
    if (modifiedSince !== undefined && Math.max(await mtimeOf(p), await mtimeOf(`${p}-wal`)) < modifiedSince) continue;
    out.push(p);
  }
  return out.sort();
}

// ---- protobuf wire format, read by hand (no .proto is published) ----

type Wire = { kind: "varint"; value: number } | { kind: "len"; bytes: Uint8Array };

/** Every field of one message as [field number, value]. A malformed tail ends the list instead of throwing. */
function* fields(buf: Uint8Array): Generator<[number, Wire]> {
  let pos = 0;
  const varint = (): number | null => {
    let result = 0;
    let scale = 1;
    for (let i = 0; i < 10; i++) {
      const b = buf[pos++];
      if (b === undefined) return null;
      result += (b & 0x7f) * scale;
      if ((b & 0x80) === 0) return result;
      scale *= 128;
    }
    return null;
  };
  while (pos < buf.length) {
    const tag = varint();
    if (tag === null) return;
    const field = Math.floor(tag / 8);
    switch (tag % 8) {
      case 0: {
        const value = varint();
        if (value === null) return;
        yield [field, { kind: "varint", value }];
        break;
      }
      case 1:
        pos += 8;
        break;
      case 2: {
        const len = varint();
        if (len === null || pos + len > buf.length) return;
        yield [field, { kind: "len", bytes: buf.subarray(pos, pos + len) }];
        pos += len;
        break;
      }
      case 5:
        pos += 4;
        break;
      default:
        return;
    }
    if (pos > buf.length) return;
  }
}

const msgField = (buf: Uint8Array, n: number): Uint8Array | undefined => {
  for (const [f, w] of fields(buf)) if (f === n && w.kind === "len") return w.bytes;
  return undefined;
};
const varField = (buf: Uint8Array, n: number): number | undefined => {
  for (const [f, w] of fields(buf)) if (f === n && w.kind === "varint") return w.value;
  return undefined;
};
const strField = (buf: Uint8Array, n: number): string | undefined => {
  const b = msgField(buf, n);
  if (!b) return undefined;
  const s = Buffer.from(b).toString("utf8").trim();
  return s || undefined;
};

/** A protobuf Timestamp {#1 seconds, #2 nanos} as epoch ms, or undefined when it isn't a believable date. */
function timestampMs(ts: Uint8Array | undefined): number | undefined {
  if (!ts) return undefined;
  const seconds = varField(ts, 1);
  const nanos = varField(ts, 2) ?? 0;
  if (seconds === undefined || nanos > 999_999_999) return undefined;
  const ms = seconds * 1000 + Math.floor(nanos / 1e6);
  // 2020-01-01 .. 2100-01-01: anything else is some other number, not a time.
  return ms >= 1_577_836_800_000 && ms < 4_102_444_800_000 ? ms : undefined;
}

// ---- model names ----

const ALIASES: Record<string, string> = {
  "gemini-pro-default": "gemini-3.1-pro",
  "gemini-pro-agent": "gemini-3.1-pro",
  "gemini-3.1-pro-high": "gemini-3.1-pro",
  "gemini-3.1-pro-low": "gemini-3.1-pro",
  "gemini-3-pro-high": "gemini-3-pro",
  "gemini-3-pro-low": "gemini-3-pro",
  "gemini-3-flash-a": "gemini-3.5-flash",
  "gemini-3-flash-b": "gemini-3.5-flash",
  "gemini-3-flash-agent": "gemini-3.5-flash",
  model_placeholder_m16: "gemini-3.1-pro",
  model_placeholder_m132: "gemini-3.5-flash",
  model_placeholder_m133: "gemini-3.5-flash",
  model_placeholder_m187: "gemini-3.5-flash",
  model_placeholder_m20: "gemini-3.5-flash",
  model_placeholder_m18: "gemini-3-flash",
  model_placeholder_m84: "gemini-3-flash",
  model_placeholder_m47: "gemini-3-flash",
};
const ROUTING_LABEL = "gemini-default";
const UNKNOWN_MODEL = "antigravity-unknown";

/** A price key for one of Antigravity's model ids. Output holds only [a-z0-9._-], at most 80 characters. */
export function antigravityModel(raw: string | undefined | null): string {
  let m = (raw ?? "").trim().toLowerCase();
  if (!m || m === ROUTING_LABEL) return UNKNOWN_MODEL;
  m = ALIASES[m] ?? m.replace(/-thinking$/, "");
  // Effort suffixes (Gemini 4 uses -high/-medium/-low/…, Gemini 3.x uses -high/-low) name a
  // reasoning level, not a different model, so they map to the same price key.
  m = m.replace(/-(xhigh|high|medium|low|minimal)$/, "");
  m = m.replace(/[^a-z0-9._-]/g, "").slice(0, 80);
  return m || UNKNOWN_MODEL;
}

// ---- one conversation file ----

const toNum = (v: unknown): number => {
  const n = typeof v === "bigint" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : 0;
};
const toBytes = (v: unknown): Uint8Array | null => (v instanceof Uint8Array ? v : null);
const nonNeg = (n: number | undefined): number => (n !== undefined && n > 0 ? Math.min(n, 1e12) : 0);

export interface Rows {
  gen: { idx: number; data: Uint8Array }[];
  steps: Uint8Array[];
  trajectory: Uint8Array | null;
}

/** The three tables we read, only those columns. null = this isn't an Antigravity conversation (no gen_metadata). */
function readRows(db: Sqlite): Rows | null {
  const found = db.query("select name from sqlite_master where type = 'table' and name = ?", "gen_metadata");
  if (found === undefined || found === null) return null;
  const gen: Rows["gen"] = [];
  for (const r of db.all("SELECT idx, data FROM gen_metadata ORDER BY idx")) {
    const data = toBytes(r.data);
    if (data) gen.push({ idx: toNum(r.idx), data });
  }
  const steps: Uint8Array[] = [];
  let trajectory: Uint8Array | null = null;
  try {
    for (const r of db.all("SELECT metadata FROM steps WHERE step_type = 15 AND metadata IS NOT NULL")) {
      const b = toBytes(r.metadata);
      if (b) steps.push(b);
    }
  } catch {
    // Older files have no steps table.
  }
  try {
    trajectory = toBytes(db.all("SELECT data FROM trajectory_metadata_blob LIMIT 1")[0]?.data);
  } catch {
    // Nor a trajectory blob.
  }
  return { gen, steps, trajectory };
}

/** Open the file read-only; if that fails (WAL lock), read a private copy of the db and its -wal. */
async function readFileRows(file: string): Promise<Rows | null> {
  const attempt = async (path: string): Promise<{ ok: true; rows: Rows | null } | { ok: false }> => {
    const db = await openSqlite(path);
    if (!db) return { ok: false };
    try {
      return { ok: true, rows: readRows(db) };
    } catch {
      return { ok: false };
    } finally {
      try {
        db.close();
      } catch {
        // already closed
      }
    }
  };
  const first = await attempt(file);
  if (first.ok) return first.rows;
  const dir = await mkdtemp(join(tmpdir(), "pw-agy-"));
  try {
    const copy = join(dir, "c.db");
    await copyFile(file, copy);
    if ((await mtimeOf(`${file}-wal`)) > 0 && (await stat(`${file}-wal`)).size > 0) await copyFile(`${file}-wal`, `${copy}-wal`);
    const second = await attempt(copy);
    return second.ok ? second.rows : null;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * The usage events of one conversation, each with its dedup key. Fresh input = #2, cache write = #4,
 * cache read = #5. Output = response text (#10) + thinking (#9), or the total (#3) when #10 is absent;
 * thinking is billed as output, like Gemini CLI.
 */
export function parseAntigravityRows(rows: Rows, stem: string, fileMtimeMs: number): { key: string; event: UsageEvent }[] {
  // Per-turn times from the steps table: response id -> ms, generation index -> ms.
  const byResponse = new Map<string, number>();
  const byIdx = new Map<number, number>();
  for (const s of rows.steps) {
    const at = timestampMs(msgField(s, 1));
    if (at === undefined) continue;
    const rid = strField(msgField(s, 9) ?? new Uint8Array(), 11);
    if (rid) byResponse.set(rid, at);
    const idx = varField(msgField(s, 20) ?? new Uint8Array(), 3);
    if (idx !== undefined) byIdx.set(idx, at);
  }
  // Conversation created-at: trajectory #2 only. #1 of that blob is the workspace folder and is never read.
  const created = rows.trajectory ? timestampMs(msgField(rows.trajectory, 2)) : undefined;

  // Label (#21) -> model id (#19) seen with it in this file, to recover rows that lack #19.
  const byLabel = new Map<string, string | null>();
  const parsed = rows.gen.map(({ idx, data }) => {
    const chat = msgField(data, 1);
    const id = chat ? strField(chat, 19) : undefined;
    const model = id && id.toLowerCase() !== ROUTING_LABEL ? id : undefined;
    const label = chat ? strField(chat, 21) : undefined;
    if (label && model) {
      const prev = byLabel.get(label);
      if (prev === undefined) byLabel.set(label, model);
      else if (prev !== null && antigravityModel(prev) !== antigravityModel(model)) byLabel.set(label, null);
    }
    return { idx, chat, model, label };
  });

  const out: { key: string; event: UsageEvent }[] = [];
  for (const { idx, chat, model, label } of parsed) {
    const usage = chat ? msgField(chat, 4) : undefined;
    if (!chat || !usage) continue;
    const input = nonNeg(varField(usage, 2));
    const total = nonNeg(varField(usage, 3));
    const cacheWrite = nonNeg(varField(usage, 4));
    const cacheRead = nonNeg(varField(usage, 5));
    const thinking = nonNeg(varField(usage, 9));
    const text = nonNeg(varField(usage, 10));
    const output = text > 0 ? text + thinking : total;
    if (input + output + cacheWrite + cacheRead + thinking === 0) continue;
    const rid = strField(usage, 11);
    const gen9 = msgField(chat, 9);
    const at =
      timestampMs(gen9 ? msgField(gen9, 4) : undefined) ??
      (rid ? byResponse.get(rid) : undefined) ??
      byIdx.get(idx) ??
      created ??
      fileMtimeMs;
    out.push({
      key: rid ?? `${stem}:${idx}`,
      event: {
        tool: "antigravity",
        model: antigravityModel(model ?? (label ? byLabel.get(label) : undefined)),
        timestamp: new Date(at),
        inputTokens: input,
        outputTokens: output,
        cacheWriteTokens: cacheWrite,
        cacheReadTokens: cacheRead,
        reasoningTokens: thinking,
      },
    });
  }
  return out;
}

/** Parse one conversation database. Never throws; an unreadable or foreign file yields nothing. */
export async function parseAntigravityDb(file: string): Promise<{ key: string; event: UsageEvent }[]> {
  try {
    const rows = await readFileRows(file);
    if (!rows) return [];
    return parseAntigravityRows(rows, basename(file, ".db"), Math.max(await mtimeOf(file), await mtimeOf(`${file}-wal`)) || Date.now());
  } catch {
    return [];
  }
}

export async function loadAntigravity(dirs: string[], modifiedSince?: number): Promise<{ events: UsageEvent[] }> {
  const events: UsageEvent[] = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    for (const file of await findAntigravityDbs(dir, modifiedSince)) {
      for (const { key, event } of await parseAntigravityDb(file)) {
        // The CLI and the app can hold the same response; count it once.
        if (seen.has(key)) continue;
        seen.add(key);
        events.push(event);
      }
    }
  }
  return { events };
}
