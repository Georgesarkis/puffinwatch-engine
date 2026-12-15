import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { cursorAccountKey, cursorUserId, fetchCursorPlan, fetchCursorUsage, readCursorToken } from "../src/infrastructure/plans/vendors/cursor.js";
import { startCursorSync } from "../src/main.js";

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const JWT = `eyJhbGciOiJIUzI1NiJ9.${b64({ sub: "auth0|user_01ABCDEF", exp: 9999999999 })}.c2lnbmF0dXJlLXNpZw`;
const today = new Date().toISOString();
const CSV = `Date,User,Model,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Total Tokens,Cost\n${today},me@example.com,claude-4.5-sonnet,1200,1000,0,50,1250,\n`;

function cursorDir(withDb: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), "pw-cursor-"));
  if (withDb) {
    const db = new DatabaseSync(join(dir, "state.vscdb"));
    db.exec("create table ItemTable (key text unique on conflict replace, value blob)");
    db.prepare("insert into ItemTable values (?, ?)").run("cursorAuth/refreshToken", "eyJzzzzzz.yyyyyyyy.xxxxxxxx");
    db.prepare("insert into ItemTable values (?, ?)").run("cursorAuth/accessToken", JWT);
    db.close();
  }
  return dir;
}

describe("Cursor source", () => {
  it("reads the access token from Cursor's settings database", async () => {
    expect(await readCursorToken({ PUFFINWATCH_CURSOR_DIR: cursorDir(true) })).toBe(JWT);
    expect(await readCursorToken({ PUFFINWATCH_CURSOR_DIR: cursorDir(false) })).toBeNull();
  });

  it("reports new-login for the Grok Build login (encrypted token, key names only)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pw-cursor-new-"));
    const db = new DatabaseSync(join(dir, "state.vscdb"));
    db.exec("create table ItemTable (key text unique on conflict replace, value blob)");
    // The new xAI login stores an encrypted token under these keys and leaves accessToken empty.
    db.prepare("insert into ItemTable values (?, ?)").run("secret://cursorAuth/xaiBrowserSession", "not-a-jwt");
    db.prepare("insert into ItemTable values (?, ?)").run("cursorAuth/dpopJkt", "not-a-jwt");
    db.close();
    const env = { PUFFINWATCH_CURSOR_DIR: dir };
    expect(await readCursorToken(env)).toBeNull();
    const calls: string[] = [];
    const fake = (async (u: string) => {
      calls.push(String(u));
      return new Response(CSV, { status: 200 });
    }) as unknown as typeof fetch;
    expect(await fetchCursorUsage(env, new Date(), fake)).toMatchObject({ ok: false, code: "new-login" });
    expect(await fetchCursorPlan(env, fake)).toMatchObject({ ok: false, code: "new-login" });
    expect(calls).toEqual([]); // never called cursor.com, never read a token value
  });

  it("does not report new-login to the tray when a team key counts Cursor", async () => {
    const mkDir = (): string => {
      const dir = mkdtempSync(join(tmpdir(), "pw-cursor-nl-"));
      const db = new DatabaseSync(join(dir, "state.vscdb"));
      db.exec("create table ItemTable (key text unique on conflict replace, value blob)");
      db.prepare("insert into ItemTable values (?, ?)").run("secret://cursorAuth/xaiBrowserSession", "not-a-jwt");
      db.prepare("insert into ItemTable values (?, ?)").run("cursorAuth/dpopJkt", "not-a-jwt");
      db.close();
      return dir;
    };
    const run = async (env: Record<string, string>) => {
      const statuses: { problem?: string }[] = [];
      const stop = await startCursorSync(
        { server: "http://x", token: "lc_t", team: "T", member: "m", device: "d" },
        { env, log: () => {}, fetch: (async () => new Response("", { status: 401 })) as unknown as typeof fetch, quietMs: 30, maxWaitMs: 100, settleMs: 60_000, onStatus: (s) => statuses.push(s) },
      );
      return { statuses, stop };
    };
    const withKey = await run({ PUFFINWATCH_CURSOR_DIR: mkDir(), PUFFINWATCH_CURSOR_TEAM_KEY: `crsr_${"a".repeat(64)}` });
    const without = await run({ PUFFINWATCH_CURSOR_DIR: mkDir() });
    try {
      expect(withKey.statuses.filter((s) => s.problem === "new-login")).toHaveLength(0);
      expect(without.statuses.some((s) => s.problem === "new-login")).toBe(true);
    } finally {
      withKey.stop();
      without.stop();
    }
  });

  it("falls back to finding the token next to its key in the file bytes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pw-cursor-raw-"));
    writeFileSync(join(dir, "state.vscdb"), `SQLite format 3\0junk\x01cursorAuth/refreshTokeneyJrefresh.aaaaaaaa.bbbbbbbb\x02cursorAuth/accessToken${JWT}\x00more`);
    // Unreadable as SQLite, so the byte scan is what finds it.
    expect(await readCursorToken({ PUFFINWATCH_CURSOR_DIR: dir })).toBe(JWT);
  });

  it("takes the user id from the token and hashes it into an opaque account key", () => {
    expect(cursorUserId(JWT)).toBe("user_01ABCDEF");
    expect(cursorAccountKey("user_01ABCDEF")).toMatch(/^[a-f0-9]{16}$/);
    expect(cursorAccountKey("user_01ABCDEF")).not.toContain("user");
  });

  it("sends the token only to cursor.com and never follows a redirect", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(CSV, { status: 200 });
    }) as unknown as typeof fetch;
    const r = await fetchCursorUsage({ PUFFINWATCH_CURSOR_DIR: cursorDir(true) }, new Date(Date.now() - 86_400_000), fake);
    expect(r.ok && r.events).toHaveLength(1);
    expect(new URL(calls[0]!.url).origin).toBe("https://cursor.com");
    expect(calls[0]!.init.redirect).toBe("manual");
    expect((calls[0]!.init.headers as Record<string, string>).cookie).toBe(`WorkosCursorSessionToken=${encodeURIComponent(`user_01ABCDEF::${JWT}`)}`);

    const status = (s: number) => (async () => new Response("", { status: s })) as unknown as typeof fetch;
    const env = { PUFFINWATCH_CURSOR_DIR: cursorDir(true) };
    expect(await fetchCursorUsage(env, new Date(), status(401))).toMatchObject({ ok: false, code: "expired" });
    expect(await fetchCursorUsage(env, new Date(), status(302))).toMatchObject({ ok: false, code: "moved" });
    expect(await fetchCursorUsage({ PUFFINWATCH_CURSOR_DIR: cursorDir(false) }, new Date(), status(200))).toMatchObject({ ok: false, code: "no-login" });
  });

  it("agent uploads Cursor counts per account, then again after Cursor's files change; no token or email leaves", async () => {
    const bodies: string[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (req.url === "/api/ingest/account") bodies.push(body);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ rows: 1, team: "T" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const dir = cursorDir(true);
    let out = 50;
    const fake = (async () => new Response(CSV.replace(",50,", `,${out},`), { status: 200 })) as unknown as typeof fetch;
    const stop = await startCursorSync(
      { server: url, token: "lc_t", team: "T", member: "m", device: "d" },
      { env: { PUFFINWATCH_CURSOR_DIR: dir }, log: () => {}, fetch: fake, quietMs: 30, maxWaitMs: 100, settleMs: 10_000 },
    );
    try {
      expect(bodies).toHaveLength(1);
      const first = JSON.parse(bodies[0]!);
      expect(first).toMatchObject({ schema: 1, tool: "cursor", account: cursorAccountKey("user_01ABCDEF") });
      expect(first.days[0]).toMatchObject({ tool: "cursor", model: "claude-sonnet-4-5", outputTokens: 50, cacheWriteTokens: 200 });
      for (const b of bodies) {
        expect(b).not.toContain("example.com");
        expect(b).not.toContain(JWT.split(".")[1]);
        expect(b).not.toContain("user_01");
      }
      out = 80;
      mkdirSync(join(dir, "x"), { recursive: true });
      writeFileSync(join(dir, "state.vscdb-wal"), "changed");
      await waitFor(() => bodies.length === 2);
      expect(JSON.parse(bodies[1]!).days[0].outputTokens).toBe(80);
    } finally {
      stop();
      server.close();
    }
  });
});

async function waitFor(ok: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("Cursor sync status and late install", () => {
  it("tells the tray when it checked, and starts watching once Cursor's folder appears", async () => {
    const root = mkdtempSync(join(tmpdir(), "pw-cursor-late-"));
    const dir = join(root, "Cursor", "User", "globalStorage");
    const bodies: string[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (req.url === "/api/ingest/account") bodies.push(body);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ rows: 1, team: "T" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const statuses: unknown[] = [];
    const fake = (async () => new Response(CSV, { status: 200 })) as unknown as typeof fetch;
    const stop = await startCursorSync(
      { server: url, token: "lc_t", team: "T", member: "m", device: "d" },
      { env: { PUFFINWATCH_CURSOR_DIR: dir }, log: () => {}, fetch: fake, quietMs: 30, maxWaitMs: 100, settleMs: 10_000, onStatus: (s) => statuses.push(s) },
    );
    try {
      expect(bodies).toHaveLength(0);
      expect(statuses).toHaveLength(0); // no Cursor here: nothing for the tray
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "state.vscdb"), `cursorAuth/accessToken${JWT}`);
      await waitFor(() => bodies.length === 1);
      await waitFor(() => statuses.length > 0);
      expect(statuses.at(-1)).toMatchObject({ ok: true });
    } finally {
      stop();
      server.close();
    }
  });
});

describe("Cursor new-login plan problem", () => {
  it("goes up as a plan problem for the new Grok Build login and clears when Cursor is readable", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pw-cursor-nlp-"));
    const dbFile = join(dir, "state.vscdb");
    const db = new DatabaseSync(dbFile);
    db.exec("create table ItemTable (key text unique on conflict replace, value blob)");
    db.prepare("insert into ItemTable values (?, ?)").run("secret://cursorAuth/xaiBrowserSession", "not-a-jwt");
    db.prepare("insert into ItemTable values (?, ?)").run("cursorAuth/dpopJkt", "not-a-jwt");
    db.close();
    const plans: string[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (req.url === "/api/ingest/plan") plans.push(body);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ rows: 1, team: "T", items: 0 }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const cursorFetch = (async (u: string) => {
      if (String(u).includes("export-usage-events-csv")) return new Response(CSV, { status: 200 });
      return new Response("", { status: 404 });
    }) as unknown as typeof fetch;
    const stop = await startCursorSync(
      { server: url, token: "lc_t", team: "T", member: "m", device: "d" },
      { env: { PUFFINWATCH_CURSOR_DIR: dir }, log: () => {}, fetch: cursorFetch, quietMs: 30, maxWaitMs: 100, settleMs: 10_000 },
    );
    try {
      expect(plans).toHaveLength(1);
      expect(JSON.parse(plans[0]!)).toEqual({ schema: 1, items: [], problems: [{ source: "cursor-usage", account: "default", reason: "new-login" }], problemSources: ["cursor-usage"] });
      // Cursor becomes readable (an old-style login appears): the next look clears the problem.
      const db2 = new DatabaseSync(dbFile);
      db2.prepare("insert into ItemTable values (?, ?)").run("cursorAuth/accessToken", JWT);
      db2.close();
      for (let i = 0; i < 100 && !plans.some((p) => JSON.parse(p).problems?.length === 0); i++) await new Promise((r) => setTimeout(r, 50));
      const clear = plans.map((p) => JSON.parse(p)).find((p) => p.problems?.length === 0);
      expect(clear).toEqual({ schema: 1, items: [], problems: [], problemSources: ["cursor-usage"] });
    } finally {
      stop();
      server.close();
    }
  });

  it("sends nothing when Cursor isn't installed (no-login)", async () => {
    const plans: string[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (req.url === "/api/ingest/plan") plans.push(body);
        res.end("{}");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const stop = await startCursorSync({ server: url, token: "lc_t", team: "T", member: "m", device: "d" }, { env: { PUFFINWATCH_CURSOR_DIR: cursorDir(false) }, log: () => {}, quietMs: 30, maxWaitMs: 100, settleMs: 10_000 });
    try {
      expect(plans).toEqual([]);
    } finally {
      stop();
      server.close();
    }
  });
});

describe("Cursor plan limits", () => {
  const period = { billingCycleStart: "2026-12-01T00:00:00Z", billingCycleEnd: "2027-01-01T00:00:00Z", planUsage: { totalPercentUsed: 12 }, displayMessage: "You've used 12%" };
  const summary = { membershipType: "free", individualUsage: { plan: { used: 0, limit: 0 } }, email: "me@example.com" };
  const fake = (calls: string[]) =>
    (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      expect(init?.redirect).toBe("manual");
      if (url.endsWith("/api/dashboard/get-current-period-usage")) return new Response(JSON.stringify(period), { status: 200 });
      if (url.endsWith("/api/usage-summary")) return new Response(JSON.stringify(summary), { status: 200 });
      if (url.includes("export-usage-events-csv")) return new Response(CSV, { status: 200 });
      return new Response("", { status: 404 });
    }) as unknown as typeof fetch;

  it("asks only cursor.com and keeps only plan numbers", async () => {
    const calls: string[] = [];
    const r = await fetchCursorPlan({ PUFFINWATCH_CURSOR_DIR: cursorDir(true) }, fake(calls));
    expect(calls.sort()).toEqual(["GET https://cursor.com/api/usage-summary", "POST https://cursor.com/api/dashboard/get-current-period-usage"]);
    expect(r.ok && r.plan).toBe("free");
    const text = JSON.stringify(r);
    expect(text).not.toContain("example.com");
    expect(text).not.toContain("You've used");
    expect(text).not.toContain(JWT.split(".")[1]);
  });

  it("the agent's Cursor sync uploads them as plan limits", async () => {
    const plans: string[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (req.url === "/api/ingest/plan") plans.push(body);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ rows: 1, team: "T", items: 1 }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const stop = await startCursorSync(
      { server: url, token: "lc_t", team: "T", member: "m", device: "d" },
      { env: { PUFFINWATCH_CURSOR_DIR: cursorDir(true) }, log: () => {}, fetch: fake([]), quietMs: 30, maxWaitMs: 100, settleMs: 10_000 },
    );
    try {
      expect(plans).toHaveLength(1);
      const up = JSON.parse(plans[0]!);
      expect(up).toMatchObject({ schema: 1, items: [{ source: "cursor-usage", account: "default", plan: "free" }] });
      expect(up.problems).toBeUndefined();
      expect(plans[0]).not.toContain(JWT.split(".")[1]);
    } finally {
      stop();
      server.close();
    }
  });
});
