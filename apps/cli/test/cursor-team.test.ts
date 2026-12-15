import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { localDate } from "@puffinwatch/vendors";
import { cursorTeamKeyFile, emailWho, fetchCursorTeamUsage, probeCursorTeamKey, readCursorTeamKey, validCursorTeamKey, writeCursorTeamKey } from "@puffinwatch/engine/infrastructure/plans/vendors/cursor-team.js";
import { startCursorTeamSync } from "@puffinwatch/engine/main.js";
import { CURSOR_KEY_REMOVED, CURSOR_KEY_STATUS } from "../src/cli/commands.js";

const KEY = `crsr_${"a".repeat(64)}`;
const EMAIL = "dev1@example.com";

const event = (ts: string, model = "claude-4.5-sonnet", email = EMAIL, tokens: Record<string, unknown> = { inputTokens: 100, outputTokens: 50, cacheWriteTokens: 0, cacheReadTokens: 0 }) => ({
  timestamp: ts,
  userEmail: email,
  model,
  tokenUsage: tokens,
});

const pageBody = (events: unknown[], hasNext: boolean) => ({
  totalUsageEventsCount: events.length,
  pagination: { numPages: 1, currentPage: 1, pageSize: 1000, hasNextPage: hasNext, hasPreviousPage: false },
  usageEvents: events,
});

async function waitFor(ok: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("Cursor team source", () => {
  it("pages through the endpoint and hashes emails on the spot (case and spaces ignored)", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const page = JSON.parse(String(init.body)).page;
      const ev = event("1750979225854", "claude-4.5-sonnet", page === 1 ? "dev1@example.com" : "Dev2@Example.com ");
      return new Response(JSON.stringify(pageBody([ev], page === 1)), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await fetchCursorTeamUsage(KEY, new Date(0), fake, new Date(86_400_000));
    if (!r.ok) throw new Error(r.code);
    expect(r.people.size).toBe(2);
    expect(calls).toHaveLength(2);
    expect(new URL(calls[0]!.url).origin).toBe("https://api.cursor.com");
    expect(calls[0]!.init.redirect).toBe("manual");
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from(`${KEY}:`).toString("base64")}`);
    const keys = Array.from(r.people.keys());
    expect(keys).toContain(emailWho("dev1@example.com"));
    expect(keys).toContain(emailWho("dev2@example.com"));
    // The returned value never contains an email or the key.
    expect(JSON.stringify(r)).not.toContain(EMAIL);
    expect(JSON.stringify(r)).not.toContain(KEY);
  });

  it("maps each failure to its fixed code", async () => {
    const status = (s: number) => (async () => new Response("", { status: s })) as unknown as typeof fetch;
    expect(await fetchCursorTeamUsage(KEY, new Date(0), status(401))).toMatchObject({ ok: false, code: "bad-key" });
    expect(await fetchCursorTeamUsage(KEY, new Date(0), status(403))).toMatchObject({ ok: false, code: "bad-key" });
    expect(await fetchCursorTeamUsage(KEY, new Date(0), status(429))).toMatchObject({ ok: false, code: "rate" });
    expect(await fetchCursorTeamUsage(KEY, new Date(0), status(302))).toMatchObject({ ok: false, code: "moved" });
    expect(await fetchCursorTeamUsage(KEY, new Date(0), status(500))).toMatchObject({ ok: false, code: "http", detail: "HTTP 500" });
    const badJson = (async () => new Response("not json", { status: 200 })) as unknown as typeof fetch;
    expect(await fetchCursorTeamUsage(KEY, new Date(0), badJson)).toMatchObject({ ok: false, code: "format" });
    const empty = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
    expect(await fetchCursorTeamUsage(KEY, new Date(0), empty)).toMatchObject({ ok: false, code: "format" });
    const net = (async () => {
      throw new Error("down");
    }) as unknown as typeof fetch;
    expect(await fetchCursorTeamUsage(KEY, new Date(0), net)).toMatchObject({ ok: false, code: "network" });
  });

  it("gives up after 100 pages", async () => {
    let calls = 0;
    const fake = (async () => {
      calls++;
      return new Response(JSON.stringify(pageBody([event("1750979225854")], true)), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await fetchCursorTeamUsage(KEY, new Date(0), fake, new Date(86_400_000))).toMatchObject({ ok: false, code: "too-many" });
    expect(calls).toBe(100);
  });

  it("probe makes one test call with pageSize 1", async () => {
    const calls: { body: Record<string, unknown> }[] = [];
    const fake = (async (_u: string, init: RequestInit) => {
      calls.push({ body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify(pageBody([], false)), { status: 200 });
    }) as unknown as typeof fetch;
    expect(await probeCursorTeamKey(KEY, fake)).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body.pageSize).toBe(1);
    expect(calls[0]!.body.page).toBe(1);
    expect(calls[0]!.body.product).toBe("cursor");
  });
});

describe("Cursor team key file", () => {
  it("writes the key to its own 0600 file and reads it back", async () => {
    const env = { PUFFINWATCH_HOME: mkdtempSync(join(tmpdir(), "pw-ct-")) };
    await writeCursorTeamKey(KEY, env);
    if (process.platform !== "win32") expect(statSync(cursorTeamKeyFile(env)).mode & 0o777).toBe(0o600);
    expect(await readCursorTeamKey(env)).toBe(KEY);
  });

  it("prefers the env var over the file", async () => {
    const env = { PUFFINWATCH_HOME: mkdtempSync(join(tmpdir(), "pw-ct-")), PUFFINWATCH_CURSOR_TEAM_KEY: "crsr_env_key_1234567890" };
    await writeCursorTeamKey(KEY, env);
    expect(await readCursorTeamKey(env)).toBe("crsr_env_key_1234567890");
  });

  it("validates the key shape", () => {
    expect(validCursorTeamKey(KEY)).toBe(true);
    expect(validCursorTeamKey("short")).toBe(false);
    expect(validCursorTeamKey(`crsr_${"b".repeat(300)}`)).toBe(false);
    expect(validCursorTeamKey(`crsr_${"b".repeat(64)} `)).toBe(true); // trailing space trimmed
  });

  it("--status and --remove never print the key", () => {
    expect(CURSOR_KEY_STATUS.saved).toBe("A Cursor team key is saved on this computer.");
    expect(CURSOR_KEY_STATUS.none).toBe("No Cursor team key on this computer.");
    expect(CURSOR_KEY_REMOVED).toBe("Cursor team key removed from this computer.");
    for (const s of [CURSOR_KEY_STATUS.saved, CURSOR_KEY_STATUS.none, CURSOR_KEY_REMOVED]) {
      expect(s).not.toContain(KEY);
      expect(s).not.toContain("crsr_");
    }
  });
});

describe("Cursor team sync", () => {
  it("uploads changed days only, hashed, and logs nothing sensitive", async () => {    const bodies: string[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (req.url === "/api/ingest/team-account") bodies.push(body);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ rows: 1, matched: 1, unmatched: 0, team: "T" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    let out = 50;
    const fake = (async () => new Response(JSON.stringify(pageBody([event(String(Date.now()), "claude-4.5-sonnet", EMAIL, { inputTokens: 100, outputTokens: out, cacheWriteTokens: 0, cacheReadTokens: 0 })], false)), { status: 200 })) as unknown as typeof fetch;
    const logs: string[] = [];
    const stop = await startCursorTeamSync(
      { server: url, token: "lc_t", team: "T", member: "m", device: "d" },
      { env: { PUFFINWATCH_CURSOR_TEAM_KEY: KEY }, log: (s) => logs.push(s), fetch: fake, intervalMs: 30, notFoundRetryMs: 100 },
    );
    try {
      expect(bodies).toHaveLength(1);
      const first = JSON.parse(bodies[0]!);
      expect(first).toMatchObject({ schema: 1, tool: "cursor" });
      expect(first.people).toHaveLength(1);
      expect(first.people[0].who).toBe(emailWho(EMAIL));
      expect(first.people[0].days[0]).toMatchObject({ tool: "cursor", outputTokens: 50 });
      expect(bodies[0]).not.toContain(EMAIL);
      expect(bodies[0]).not.toContain(KEY);
      expect(logs.join("\n")).not.toContain(EMAIL);
      expect(logs.join("\n")).not.toContain(KEY);
      expect(logs.join("\n")).toContain("Cursor team key works (beta)");
      expect(logs.join("\n")).toContain("uploaded Cursor team usage: 1 rows, 1 people matched, 0 not on PuffinWatch");
      // Unchanged data is not re-uploaded.
      await new Promise((r) => setTimeout(r, 150));
      expect(bodies).toHaveLength(1);
      // A changed day is uploaded once more.
      out = 80;
      await waitFor(() => bodies.length === 2);
      expect(JSON.parse(bodies[1]!).people[0].days[0].outputTokens).toBe(80);
    } finally {
      stop();
      server.close();
    }
  });

  it("sends whole days: one changed model re-sends the day, unchanged days are skipped", async () => {
    const bodies: string[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (req.url === "/api/ingest/team-account") bodies.push(body);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ rows: 1, matched: 1, unmatched: 0, team: "T" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const now = new Date();
    const yesterday = new Date(now.getTime() - 86_400_000);
    const todayDate = localDate(now);
    const yesterdayDate = localDate(yesterday);
    const claude = 100;
    let gpt = 50;
    const old = 70;
    const fake = (async () => {
      const evts = [
        event(String(now.getTime()), "claude-4.5-sonnet", EMAIL, { inputTokens: 10, outputTokens: claude, cacheWriteTokens: 0, cacheReadTokens: 0 }),
        event(String(now.getTime()), "gpt-6.2-sol", EMAIL, { inputTokens: 10, outputTokens: gpt, cacheWriteTokens: 0, cacheReadTokens: 0 }),
        event(String(yesterday.getTime()), "claude-4.5-sonnet", EMAIL, { inputTokens: 10, outputTokens: old, cacheWriteTokens: 0, cacheReadTokens: 0 }),
      ];
      return new Response(JSON.stringify(pageBody(evts, false)), { status: 200 });
    }) as unknown as typeof fetch;
    const stop = await startCursorTeamSync(
      { server: url, token: "lc_t", team: "T", member: "m", device: "d" },
      { env: { PUFFINWATCH_CURSOR_TEAM_KEY: KEY }, log: () => {}, fetch: fake, intervalMs: 30, notFoundRetryMs: 100 },
    );
    try {
      expect(bodies).toHaveLength(1);
      expect(JSON.parse(bodies[0]!).people[0].days).toHaveLength(3);
      gpt = 90; // change only one of today's models; yesterday is unchanged
      await waitFor(() => bodies.length === 2);
      const second = JSON.parse(bodies[1]!).people[0].days as { date: string; model: string; outputTokens: number }[];
      expect(second).toHaveLength(2);
      expect(second.map((d) => d.model).sort()).toEqual(["claude-sonnet-4-5", "gpt-6.2-sol"]);
      expect(second.every((d) => d.date === todayDate)).toBe(true);
      expect(second.find((d) => d.model === "gpt-6.2-sol")!.outputTokens).toBe(90);
      expect(second.find((d) => d.model === "claude-sonnet-4-5")!.outputTokens).toBe(100);
      expect(second.some((d) => d.date === yesterdayDate)).toBe(false);
    } finally {
      stop();
      server.close();
    }
  });

  it("logs the bad-key message once and keeps the timer", async () => {
    const logs: string[] = [];
    const fake = (async () => new Response("", { status: 401 })) as unknown as typeof fetch;
    const stop = await startCursorTeamSync(
      { server: "http://x", token: "lc_t", team: "T", member: "m", device: "d" },
      { env: { PUFFINWATCH_CURSOR_TEAM_KEY: KEY }, log: (s) => logs.push(s), fetch: fake, intervalMs: 20 },
    );
    try {
      await waitFor(() => logs.some((l) => l.includes("not accepted by Cursor")));
      await new Promise((r) => setTimeout(r, 150));
      expect(logs.filter((l) => l.includes("not accepted by Cursor"))).toHaveLength(1);
    } finally {
      stop();
    }
  });

  it("stops after the server says not a team admin (403)", async () => {
    const server = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/api/ingest/team-account") res.statusCode = 403;
        res.end(JSON.stringify({ error: "only a team admin can send team usage" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    let calls = 0;
    const fake = (async () => {
      calls++;
      return new Response(JSON.stringify(pageBody([event(String(Date.now()))], false)), { status: 200 });
    }) as unknown as typeof fetch;
    const logs: string[] = [];
    const stop = await startCursorTeamSync(
      { server: url, token: "lc_t", team: "T", member: "m", device: "d" },
      { env: { PUFFINWATCH_CURSOR_TEAM_KEY: KEY }, log: (s) => logs.push(s), fetch: fake, intervalMs: 20 },
    );
    try {
      await waitFor(() => logs.some((l) => l.includes("only a team admin can send team usage")));
      const after = calls;
      await new Promise((r) => setTimeout(r, 150));
      expect(calls).toBe(after); // stopped: no further cursor.com calls
    } finally {
      stop();
      server.close();
    }
  });
});
