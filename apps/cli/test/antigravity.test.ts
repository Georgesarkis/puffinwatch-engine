import { mkdtempSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { renderExport } from "../src/cli/commands.js";
import { antigravityDirs, antigravityModel, findAntigravityDbs, loadAntigravity, parseAntigravityDb } from "@puffinwatch/engine/infrastructure/tools/parsers/antigravity.js";
import { buildUpload } from "@puffinwatch/engine/application/build-upload.js";

// ---- a tiny protobuf encoder, just enough for the fixtures ----
const varint = (n: number): number[] => {
  const out: number[] = [];
  let v = n;
  while (v >= 128) {
    out.push((v % 128) | 128);
    v = Math.floor(v / 128);
  }
  out.push(v);
  return out;
};
const vi = (field: number, n: number): number[] => [...varint(field * 8), ...varint(n)];
const len = (field: number, payload: number[] | string): number[] => {
  const b = typeof payload === "string" ? [...Buffer.from(payload, "utf8")] : payload;
  return [...varint(field * 8 + 2), ...varint(b.length), ...b];
};
const ts = (seconds: number, nanos = 0): number[] => [...vi(1, seconds), ...(nanos ? vi(2, nanos) : [])];

interface Gen {
  input?: number;
  total?: number;
  cacheWrite?: number;
  cacheRead?: number;
  thinking?: number;
  text?: number;
  rid?: string;
  model?: string;
  label?: string;
  at?: number; // seconds, written to #9.#4
}
const genBlob = (g: Gen): Uint8Array => {
  const usage = [
    ...vi(1, 1132), // model enum: NOT a count
    ...(g.input ? vi(2, g.input) : []),
    ...(g.total ? vi(3, g.total) : []),
    ...(g.cacheWrite ? vi(4, g.cacheWrite) : []),
    ...(g.cacheRead ? vi(5, g.cacheRead) : []),
    ...(g.thinking ? vi(9, g.thinking) : []),
    ...(g.text ? vi(10, g.text) : []),
    ...(g.rid ? len(11, g.rid) : []),
  ];
  const chat = [
    ...len(4, usage),
    ...(g.at ? len(9, len(4, ts(g.at))) : []),
    ...(g.model ? len(19, g.model) : []),
    ...(g.label ? len(21, g.label) : []),
  ];
  return Uint8Array.from(len(1, chat));
};
const stepBlob = (o: { at: number; rid?: string; idx?: number; secret?: string }): Uint8Array =>
  Uint8Array.from([...len(1, ts(o.at)), ...(o.rid ? len(9, len(11, o.rid)) : []), ...(o.idx !== undefined ? len(20, vi(3, o.idx)) : []), ...(o.secret ? len(5, o.secret) : [])]);

interface Fixture {
  gens?: (Gen | Uint8Array)[];
  steps?: Uint8Array[];
  trajectory?: Uint8Array;
}
function makeDb(dir: string, name: string, f: Fixture): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE gen_metadata (idx INTEGER, data BLOB)");
  db.exec("CREATE TABLE steps (step_type INTEGER, metadata BLOB, content TEXT)");
  db.exec("CREATE TABLE trajectory_metadata_blob (data BLOB)");
  (f.gens ?? []).forEach((g, i) => db.prepare("INSERT INTO gen_metadata VALUES (?, ?)").run(i, g instanceof Uint8Array ? g : genBlob(g)));
  for (const s of f.steps ?? []) db.prepare("INSERT INTO steps VALUES (15, ?, ?)").run(s, "SECRET MESSAGE TEXT");
  if (f.trajectory) db.prepare("INSERT INTO trajectory_metadata_blob VALUES (?)").run(f.trajectory);
  db.close();
  return file;
}
const tmp = () => mkdtempSync(join(tmpdir(), "pw-agy-test-"));
const T = Date.UTC(2026, 11, 10, 9, 0, 0) / 1000; // 10 Dec 2026 09:00 UTC

describe("Antigravity model names", () => {
  it("maps ids to price keys", () => {
    const table: [string | undefined, string][] = [
      ["gemini-pro-default", "gemini-3.1-pro"],
      ["gemini-pro-agent", "gemini-3.1-pro"],
      ["gemini-3.1-pro-high", "gemini-3.1-pro"],
      ["gemini-3.1-pro-low", "gemini-3.1-pro"],
      ["gemini-3-pro-high", "gemini-3-pro"],
      ["gemini-3-pro-low", "gemini-3-pro"],
      ["gemini-3-flash-a", "gemini-3.5-flash"],
      ["gemini-3-flash-b", "gemini-3.5-flash"],
      ["gemini-3-flash-agent", "gemini-3.5-flash"],
      ["gemini-3.5-flash-high", "gemini-3.5-flash"],
      ["gemini-4-hydrogen-high", "gemini-4-hydrogen"],
      ["gemini-4-hydrogen-xhigh", "gemini-4-hydrogen"],
      ["gemini-4-neon-medium", "gemini-4-neon"],
      ["gemini-4-carbon-low", "gemini-4-carbon"],
      ["gemini-4-hydrogen-minimal", "gemini-4-hydrogen"],
      ["gemini-4-hydrogen", "gemini-4-hydrogen"],
      ["MODEL_PLACEHOLDER_M16", "gemini-3.1-pro"],
      ["model_placeholder_m132", "gemini-3.5-flash"],
      ["model_placeholder_m133", "gemini-3.5-flash"],
      ["model_placeholder_m187", "gemini-3.5-flash"],
      ["model_placeholder_m20", "gemini-3.5-flash"],
      ["model_placeholder_m18", "gemini-3-flash"],
      ["model_placeholder_m84", "gemini-3-flash"],
      ["model_placeholder_m47", "gemini-3-flash"],
      ["claude-sonnet-4-6-thinking", "claude-sonnet-4-6"],
      ["Some-New-Model", "some-new-model"],
      ["gemini-default", "antigravity-unknown"],
      ["", "antigravity-unknown"],
      [undefined, "antigravity-unknown"],
    ];
    for (const [raw, want] of table) expect(antigravityModel(raw), String(raw)).toBe(want);
  });

  it("only lets safe characters through, at most 80", () => {
    const m = antigravityModel("Hello World! /home/u/secret-project\n" + "x".repeat(200));
    expect(m).toMatch(/^[a-z0-9._-]{1,80}$/);
    expect(antigravityModel("!!! ???")).toBe("antigravity-unknown");
  });
});

describe("Antigravity conversation files", () => {
  it("maps counts; thinking is billed as output", async () => {
    const dir = tmp();
    const f = makeDb(dir, "a.db", {
      gens: [
        { input: 100, cacheWrite: 20, cacheRead: 300, thinking: 40, text: 60, total: 100, rid: "r1", model: "gemini-3-flash-a", at: T },
        { input: 10, total: 50, rid: "r2", model: "gemini-pro-default", at: T + 5 }, // no #10: total is already output
        { rid: "r3", model: "gemini-pro-default", at: T + 9 }, // all zero: dropped
      ],
    });
    const rows = await parseAntigravityDb(f);
    expect(rows.map((r) => r.key)).toEqual(["r1", "r2"]);
    expect(rows[0]!.event).toMatchObject({
      tool: "antigravity",
      model: "gemini-3.5-flash",
      inputTokens: 100,
      outputTokens: 100,
      reasoningTokens: 40,
      cacheWriteTokens: 20,
      cacheReadTokens: 300,
    });
    expect(rows[0]!.event.timestamp.getTime()).toBe(T * 1000);
    expect(rows[1]!.event).toMatchObject({ model: "gemini-3.1-pro", inputTokens: 10, outputTokens: 50, reasoningTokens: 0 });
  });

  it("finds the time in #9.#4, then steps by response id, steps by index, trajectory, file time", async () => {
    const dir = tmp();
    const f = makeDb(dir, "t.db", {
      gens: [
        { input: 1, rid: "own", model: "m", at: T },
        { input: 1, rid: "byrid", model: "m" },
        { input: 1, model: "m" }, // idx 2, no response id
        { input: 1, model: "m", rid: "unmatched" }, // idx 3 -> step by idx 3
      ],
      steps: [stepBlob({ at: T + 100, rid: "byrid" }), stepBlob({ at: T + 200, idx: 2 }), stepBlob({ at: T + 300, rid: "other", idx: 3 })],
      trajectory: Uint8Array.from([...len(2, ts(T + 999))]),
    });
    const t = (await parseAntigravityDb(f)).map((r) => r.event.timestamp.getTime() / 1000);
    expect(t).toEqual([T, T + 100, T + 200, T + 300]);

    const g = makeDb(dir, "g.db", { gens: [{ input: 1, model: "m", rid: "none" }], trajectory: Uint8Array.from([...len(2, ts(T + 999, 500_000_000))]) });
    expect((await parseAntigravityDb(g))[0]!.event.timestamp.getTime()).toBe((T + 999) * 1000 + 500);

    const h = makeDb(dir, "h.db", { gens: [{ input: 1, model: "m" }] });
    const when = new Date("2026-12-11T10:00:00Z");
    utimesSync(h, when, when);
    expect((await parseAntigravityDb(h))[0]!.event.timestamp.getTime()).toBe(when.getTime());
  });

  it("recovers a missing model from the label seen elsewhere in the file; routing label is no model", async () => {
    const dir = tmp();
    const f = makeDb(dir, "m.db", {
      gens: [
        { input: 1, rid: "a", model: "gemini-3.5-flash-high", label: "Gemini 3.5 Flash (High)", at: T },
        { input: 2, rid: "b", label: "Gemini 3.5 Flash (High)", at: T },
        { input: 3, rid: "c", model: "gemini-default", label: "Gemini 3.5 Flash (High)", at: T },
        { input: 4, rid: "d", model: "gemini-default", at: T },
        { input: 5, rid: "e", label: "Never seen label", at: T },
      ],
    });
    expect((await parseAntigravityDb(f)).map((r) => r.event.model)).toEqual([
      "gemini-3.5-flash",
      "gemini-3.5-flash",
      "gemini-3.5-flash",
      "antigravity-unknown",
      "antigravity-unknown",
    ]);
  });

  it("ignores databases without gen_metadata, and corrupt blobs don't throw", async () => {
    const dir = tmp();
    const other = join(dir, "conversation_summaries.db");
    const o = new DatabaseSync(other);
    o.exec("CREATE TABLE summaries (id TEXT, title TEXT)");
    o.prepare("INSERT INTO summaries VALUES ('1', 'TITLE SECRET')").run();
    o.close();
    expect(await parseAntigravityDb(other)).toEqual([]);
    writeFileSync(join(dir, "garbage.db"), "this is not sqlite");
    expect(await parseAntigravityDb(join(dir, "garbage.db"))).toEqual([]);
    const f = makeDb(dir, "c.db", {
      gens: [Uint8Array.from([0xff, 0xff, 0xff]), Uint8Array.from(len(1, [0x22, 0x7f, 1, 2])), genBlob({ input: 7, rid: "ok", model: "m", at: T })],
      steps: [Uint8Array.from([0x0a, 0xff]), stepBlob({ at: T })],
      trajectory: Uint8Array.from([0x12, 0x40, 1]),
    });
    const rows = await parseAntigravityDb(f);
    expect(rows.map((r) => r.key)).toEqual(["ok"]);
    const all = await loadAntigravity([dir]);
    expect(all.events).toHaveLength(1);
  });

  it("counts one response id once across the CLI and app folders; rows without one are keyed by file and index", async () => {
    const home = tmp();
    const cli = join(home, ".gemini", "antigravity-cli", "conversations");
    const app = join(home, ".gemini", "antigravity", "conversations");
    const same = { input: 10, rid: "shared", model: "gemini-pro-default", at: T };
    makeDb(cli, "u1.db", { gens: [same, { input: 5, model: "m", at: T }] });
    makeDb(app, "u1.db", { gens: [same, { input: 5, model: "m", at: T }] }); // same stem, same idx-keyed row
    makeDb(app, "u2.db", { gens: [{ input: 5, model: "m", at: T }] });
    const dirs = await antigravityDirs({}, home);
    expect(dirs).toEqual([cli, app]);
    const { events } = await loadAntigravity(dirs);
    // shared (once) + u1:1 (once) + u2:0
    expect(events).toHaveLength(3);
  });

  it("finds folders, honours the env override, and checks db or -wal age", async () => {
    const home = tmp();
    const acp = join(home, ".gemini", "antigravity-acp", "conversations");
    mkdirSync(acp, { recursive: true });
    expect(await antigravityDirs({}, home)).toEqual([acp]);
    expect(await antigravityDirs({ GEMINI_CLI_HOME: home }, "/nonexistent")).toEqual([]);
    const custom = tmp();
    expect(await antigravityDirs({ PUFFINWATCH_ANTIGRAVITY_DIRS: `${custom}, /nope` }, home)).toEqual([custom]);

    const old = new Date("2026-01-01T00:00:00Z");
    const a = makeDb(custom, "old.db", { gens: [] });
    utimesSync(a, old, old);
    const b = makeDb(custom, "walnew.db", { gens: [] });
    utimesSync(b, old, old);
    writeFileSync(`${b}-wal`, "x");
    mkdirSync(join(custom, "sub.db"));
    writeFileSync(join(custom, "note.txt"), "x");
    const since = new Date("2026-06-01T00:00:00Z").getTime();
    expect(await findAntigravityDbs(custom, since)).toEqual([b]);
    expect(await findAntigravityDbs(custom)).toEqual([a, b]);
  });

  it("never lets a workspace path or message text reach the events or the upload", async () => {
    const dir = tmp();
    const secretPath = "/home/u/secret-project";
    makeDb(dir, "s.db", {
      gens: [{ input: 100, text: 20, rid: "p1", model: "gemini-3-flash-a", label: "Gemini 3.5 Flash (High)", at: T }],
      steps: [stepBlob({ at: T, rid: "p1", idx: 0, secret: "SECRET PROMPT TEXT" })],
      trajectory: Uint8Array.from([...len(1, len(1, `file://${secretPath}`)), ...len(2, ts(T))]),
    });
    const { events } = await loadAntigravity([dir]);
    expect(events).toHaveLength(1);
    const payload = buildUpload(events, 365, new Date(T * 1000 + 86_400_000));
    expect(payload.days).toHaveLength(1);
    for (const text of [JSON.stringify(events), JSON.stringify(payload), renderExport(events)]) {
      expect(text).not.toContain("secret-project");
      expect(text).not.toContain("/home/u");
      expect(text).not.toContain("SECRET");
      expect(text).not.toContain("TITLE");
      expect(text).not.toContain("Gemini 3.5 Flash (High)");
    }
    expect(renderExport(events)).toContain("antigravity");
  });
});
