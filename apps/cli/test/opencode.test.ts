import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { Sqlite } from "@puffinwatch/engine/infrastructure/sqlite.js";
import { renderExport, renderStatus } from "../src/cli/commands.js";
import { findOpencodeDbs, loadOpencode, readOpencodeDb, opencodeDirs, parseOpencodeRow } from "@puffinwatch/engine/infrastructure/tools/parsers/opencode.js";

const T = 1783882279705;
const tmp = () => mkdtempSync(join(tmpdir(), "pw-oc-"));
const asst = (over: Record<string, unknown> = {}) => ({
  role: "assistant",
  modelID: "claude-sonnet-4",
  providerID: "anthropic",
  time: { created: T, completed: T + 200 },
  tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 30, write: 10 } },
  cost: 9.99,
  ...over,
});
const asstV2 = (over: Record<string, unknown> = {}) => ({
  time: { created: T, completed: T + 200 },
  agent: "build",
  model: { id: "claude-sonnet-4", providerID: "anthropic" },
  content: [],
  cost: 1,
  tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 30, write: 10 } },
  ...over,
});

function makeDb(file: string, v1?: [string, unknown][], v2?: [string, unknown][], extra?: (db: DatabaseSync) => void): void {
  const db = new DatabaseSync(file);
  if (v1) {
    db.exec("create table message (id text primary key, session_id text, time_created integer, time_updated integer, data text)");
    for (const [id, d] of v1) db.prepare("insert into message values (?, 's1', 0, 0, ?)").run(id, JSON.stringify(d));
  }
  if (v2) {
    db.exec("create table session_message (id text primary key, session_id text, type text, seq integer, data text)");
    for (const [id, d] of v2) db.prepare("insert into session_message values (?, 's1', ?, 0, ?)").run(id, (d as { _type?: string })._type ?? "assistant", JSON.stringify(d));
  }
  extra?.(db);
  db.close();
}

describe("parseOpencodeRow", () => {
  const base = { rowId: "r", model: "x", created: T, input: 1, output: 2, reasoning: 3, cacheRead: 4, cacheWrite: 5 };
  it("counts reasoning as output and keeps cache apart", () => {
    const e = parseOpencodeRow(base)!.event;
    expect(e).toMatchObject({ tool: "opencode", inputTokens: 1, outputTokens: 5, cacheReadTokens: 4, cacheWriteTokens: 5, reasoningTokens: 3 });
  });
  it("skips the Claude Code harness (claude-agent): Claude Code's own logs already count it", () => {
    expect(parseOpencodeRow({ ...base, provider: "claude-agent" })).toBeNull();
    expect(parseOpencodeRow({ ...base, provider: " Claude-Agent " })).toBeNull();
    expect(parseOpencodeRow({ ...base, provider: "anthropic" })!.event.provider).toBe("anthropic");
  });
  it("does not double count reasoning when total shows it is inside output", () => {
    expect(parseOpencodeRow({ ...base, total: 1 + 2 + 4 + 5 })!.event.outputTokens).toBe(2);
    expect(parseOpencodeRow({ ...base, total: 999 })!.event.outputTokens).toBe(5);
  });
  it("strips the provider prefix and lowercases the model", () => {
    expect(parseOpencodeRow({ ...base, model: "anthropic/Claude-Sonnet-4.5" })!.event.model).toBe("claude-sonnet-4.5");
    expect(parseOpencodeRow({ ...base, model: "" })!.event.model).toBe("opencode-unknown");
    expect(parseOpencodeRow({ ...base, model: null })!.event.model).toBe("opencode-unknown");
  });
  it("treats small timestamps as seconds, skips invalid ones, clamps negatives, skips empty rows", () => {
    expect(parseOpencodeRow({ ...base, created: 1783882279 })!.event.timestamp.getTime()).toBe(1783882279000);
    expect(parseOpencodeRow({ ...base, created: "nope" })).toBeNull();
    expect(parseOpencodeRow({ ...base, created: null })).toBeNull();
    expect(parseOpencodeRow({ ...base, input: -5 })!.event.inputTokens).toBe(0);
    expect(parseOpencodeRow({ rowId: "r", created: T })).toBeNull();
    expect(parseOpencodeRow({ ...base, input: -1, output: -1, reasoning: -1, cacheRead: -1, cacheWrite: -1 })).toBeNull();
  });
});

describe("OpenCode databases", () => {
  it("reads a v1 message table, skipping user and tokenless rows", async () => {
    const dir = tmp();
    makeDb(join(dir, "opencode.db"), [
      ["m1", asst({ id: "m1" })],
      ["m2", { role: "user", time: { created: T } }],
      ["m3", asst({ id: "m3", tokens: undefined })],
      ["m4", asst({ id: "m4", tokens: { input: -4, output: 7, reasoning: 0, cache: { read: -1, write: 0 } } })],
    ]);
    const { events } = await loadOpencode([dir], undefined, {});
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ tool: "opencode", model: "claude-sonnet-4", inputTokens: 100, outputTokens: 25, cacheReadTokens: 30, cacheWriteTokens: 10 });
    expect(events[0]!.timestamp.getTime()).toBe(T);
    expect(events[1]).toMatchObject({ inputTokens: 0, outputTokens: 7, cacheReadTokens: 0 });
  });

  it("keeps the exact DeepSeek model per row (direct API and via a router) and prices cache hits", async () => {
    const { estimateCost, isDeepseekOffPeak } = await import("@puffinwatch/vendors");
    const dir = tmp();
    const ds = { input: 1_000_000, output: 100_000, reasoning: 50_000, cache: { read: 2_000_000, write: 0 } };
    makeDb(join(dir, "opencode.db"), [
      ["d1", asst({ id: "d1", providerID: "deepseek", modelID: "deepseek-v4-pro", tokens: ds })],
      ["d2", asst({ id: "d2", providerID: "deepseek", modelID: "deepseek-flash", tokens: ds })],
      ["d3", asst({ id: "d3", providerID: "openrouter", modelID: "deepseek/deepseek-v4-pro", tokens: ds })],
    ]);
    const { events } = await loadOpencode([dir], undefined, {});
    expect(events.map((e) => e.model)).toEqual(["deepseek-v4-pro", "deepseek-flash", "deepseek-v4-pro"]);
    expect(events[0]).toMatchObject({ inputTokens: 1_000_000, outputTokens: 150_000, reasoningTokens: 50_000, cacheReadTokens: 2_000_000 });
    // 1M miss x 1.32 + 0.15M out x 3.96 + 2M hit x 0.044
    // Direct API: half price off-peak (T is off-peak); the router row keeps the list price.
    const f = isDeepseekOffPeak(new Date(T)) ? 0.5 : 1;
    expect(f).toBe(0.5);
    expect(estimateCost(events[0]!)).toBeCloseTo((1.32 + 0.594 + 0.088) * f, 6);
    expect(estimateCost(events[1]!)).toBeCloseTo((0.3 + 0.18 + 0.012) * f, 6);
    expect(estimateCost(events[2]!)).toBeCloseTo(1.32 + 0.594 + 0.088, 6);
  });

  it("reads a v2 session_message table (model nested, type column)", async () => {
    const dir = tmp();
    makeDb(join(dir, "opencode.db"), undefined, [
      ["a1", asstV2()],
      ["u1", { ...asstV2(), _type: "user" }],
    ]);
    const { events } = await loadOpencode([dir], undefined, {});
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ model: "claude-sonnet-4", inputTokens: 100, outputTokens: 25 });
  });

  it("maps providerID to a fixed provider enum and never keeps the raw id", async () => {
    const dir = tmp();
    makeDb(
      join(dir, "opencode.db"),
      [
        ["a", asst({ id: "a", providerID: "anthropic" })],
        ["b", asst({ id: "b", providerID: "My-Corp-Custom" })],
        ["c", asst({ id: "c", providerID: "Anthropic" })], // case-insensitive
        ["e", asst({ id: "e", providerID: undefined })], // no provider id: mapped to "other"
      ],
      [["d", asstV2({ model: { id: "gpt-6.1-terra", providerID: "openai" } })]],
    );
    const { events } = await loadOpencode([dir], undefined, {});
    expect(events.map((e) => e.provider)).toEqual(["anthropic", "other", "anthropic", "other", "openai"]);
    expect(JSON.stringify(events)).not.toContain("My-Corp-Custom");
    expect(events.map((e) => e.model)).toEqual(["claude-sonnet-4", "claude-sonnet-4", "claude-sonnet-4", "claude-sonnet-4", "gpt-6.1-terra"]);
  });

  /** A Sqlite over node:sqlite that behaves like bun: no row -> null. */
  const bunLike = (file: string, failOn?: string): Sqlite => {
    const db = new DatabaseSync(file, { readOnly: true });
    return {
      query: (sql, ...p) => db.prepare(sql).get(...p) ?? null,
      all: (sql, ...p) => {
        if (failOn && sql.includes(failOn)) throw new Error("boom");
        return db.prepare(sql).all(...p);
      },
      close: () => db.close(),
    };
  };

  it("reads a v2-only database when query returns null for no row (bun)", async () => {
    const dir = tmp();
    const f = join(dir, "opencode.db");
    makeDb(f, undefined, [["a1", asstV2()]]);
    const rows = await readOpencodeDb(f, async (x) => bunLike(x));
    expect(rows).toHaveLength(1);
  });

  it("keeps v2 rows when the v1 query throws", async () => {
    const dir = tmp();
    const f = join(dir, "opencode.db");
    makeDb(f, [["m1", asst({ id: "m1" })]], [["a1", asstV2()]]);
    const rows = await readOpencodeDb(f, async (x) => bunLike(x, "FROM message WHERE"));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.rowId).toBe("a1");
  });

  it("counts a message migrated into both tables once, and a forked v2 copy once", async () => {
    const dir = tmp();
    makeDb(
      join(dir, "opencode.db"),
      [["msg_1", asst({ id: "msg_1" })]],
      [["msg_1", asstV2()], ["fork_1", asstV2()], ["other", asstV2({ tokens: { input: 1, output: 1 } })]],
    );
    const { events } = await loadOpencode([dir], undefined, {});
    expect(events).toHaveLength(2);
  });

  it("keeps two v1 messages with different ids but equal numbers", async () => {
    const dir = tmp();
    makeDb(join(dir, "opencode.db"), [["a", asst({ id: "a" })], ["b", asst({ id: "b" })]]);
    expect((await loadOpencode([dir], undefined, {})).events).toHaveLength(2);
  });

  it("finds channel databases and ignores sidecars", async () => {
    const dir = tmp();
    makeDb(join(dir, "opencode-stable.db"), [["m1", asst({ id: "m1" })]]);
    writeFileSync(join(dir, "opencode.db-wal"), "x");
    writeFileSync(join(dir, "opencode.db-shm"), "x");
    writeFileSync(join(dir, "other.db"), "x");
    expect((await findOpencodeDbs(dir)).map((f) => f.slice(dir.length + 1))).toEqual(["opencode-stable.db"]);
    expect((await loadOpencode([dir], undefined, {})).events).toHaveLength(1);
  });

  it("skips a database unchanged since modifiedSince, and an unreadable one", async () => {
    const dir = tmp();
    makeDb(join(dir, "opencode.db"), [["m1", asst({ id: "m1" })]]);
    expect((await loadOpencode([dir], Date.now() + 60_000, {})).events).toHaveLength(0);
    expect((await loadOpencode([dir], Date.now() - 60_000, {})).events).toHaveLength(1);
    writeFileSync(join(dir, "opencode-bad.db"), "not a database");
    expect((await loadOpencode([dir], undefined, {})).events).toHaveLength(1);
  });

  it("reads OPENCODE_DB and a db without the tables", async () => {
    const dir = tmp();
    const file = join(tmp(), "x.db");
    makeDb(file, [["m1", asst({ id: "m1" })]]);
    makeDb(join(dir, "opencode.db"), undefined, undefined, (db) => db.exec("create table session (id text, title text)"));
    expect((await loadOpencode([dir], undefined, { OPENCODE_DB: file })).events).toHaveLength(1);
  });

  it("reads legacy JSON files and counts a migrated one once", async () => {
    const dir = tmp();
    const sess = join(dir, "storage", "message", "ses_1");
    mkdirSync(sess, { recursive: true });
    writeFileSync(join(sess, "msg_1.json"), JSON.stringify(asst({ id: "msg_1", sessionID: "ses_1" })));
    writeFileSync(join(sess, "msg_2.json"), JSON.stringify(asst({ id: "msg_2", role: "user" })));
    writeFileSync(join(sess, "msg_3.json"), "{ half");
    expect((await loadOpencode([dir], undefined, {})).events).toHaveLength(1);
    makeDb(join(dir, "opencode.db"), [["msg_1", asst({ id: "msg_1" })]]);
    expect((await loadOpencode([dir], undefined, {})).events).toHaveLength(1);
  });

  it("finds the data dir from XDG_DATA_HOME, the home folder or the override", async () => {
    const home = tmp();
    expect(await opencodeDirs({}, home)).toEqual([]);
    mkdirSync(join(home, ".local", "share", "opencode"), { recursive: true });
    expect(await opencodeDirs({}, home)).toEqual([join(home, ".local", "share", "opencode")]);
    const xdg = tmp();
    mkdirSync(join(xdg, "opencode"));
    expect(await opencodeDirs({ XDG_DATA_HOME: xdg }, home)).toEqual([join(xdg, "opencode")]);
    expect(await opencodeDirs({ PUFFINWATCH_OPENCODE_DIRS: ` ${xdg} ` }, home)).toEqual([xdg]);
  });

  it("never lets message text, folders or titles reach the events, status or export", async () => {
    const dir = tmp();
    const secrets = ["SECRET PROMPT CONTENT", "/secret/project", "SECRET TITLE"];
    makeDb(
      join(dir, "opencode.db"),
      [["m1", asst({ id: "m1", path: { cwd: "/secret/project", root: "/secret/project" }, summary: { title: "SECRET TITLE" } })]],
      [["m2", asstV2({ tokens: { input: 7, output: 7 }, content: [{ type: "text", text: "SECRET PROMPT CONTENT" }], path: { cwd: "/secret/project" } })]],
      (db) => {
        db.exec("create table session (id text, title text, directory text)");
        db.exec("insert into session values ('s1', 'SECRET TITLE', '/secret/project')");
        db.exec("create table part (id text, data text)");
        db.exec(`insert into part values ('p1', '{"text":"SECRET PROMPT CONTENT"}')`);
      },
    );
    const sess = join(dir, "storage", "message", "ses_1");
    mkdirSync(sess, { recursive: true });
    writeFileSync(join(sess, "msg_9.json"), JSON.stringify(asst({ id: "msg_9", path: { cwd: "/secret/project" }, content: "SECRET PROMPT CONTENT" })));
    const { events } = await loadOpencode([dir], undefined, {});
    expect(events).toHaveLength(3);
    const now = new Date(T);
    const out = JSON.stringify(events) + renderStatus(events, { now, tools: ["opencode"], footer: false }) + renderExport(events);
    for (const s of secrets) expect(out).not.toContain(s);
    expect(Object.keys(events[0]!).sort()).toEqual(["cacheReadTokens", "cacheWriteTokens", "inputTokens", "model", "outputTokens", "provider", "reasoningTokens", "timestamp", "tool"]);
    expect(renderStatus(events, { now, tools: ["opencode"], footer: false })).toContain("this week ~");
  });
});
