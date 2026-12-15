import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { WINDSURF_STATUS_URL, fetchWindsurfRaw, findWindsurfKeys, windsurfDoctor } from "../src/infrastructure/plans/vendors/windsurf-plan.js";

const KEY = "ws-key-FROM-DB-0123456789";
const status = {
  userStatus: {
    name: "Alice Example",
    email: "alice@example.com",
    teamsTier: "TEAMS_TIER_PRO",
    planStatus: { dailyQuotaRemainingPercent: 80, weeklyQuotaRemainingPercent: 50, dailyQuotaResetAtUnix: "1797000000", weeklyQuotaResetAtUnix: "1797500000", planInfo: { planName: "Pro" } },
  },
};

/** A fake home with a Windsurf state.vscdb (real SQLite) holding windsurfAuthStatus. */
function home(opts: { app?: string; db?: boolean; raw?: boolean; creds?: string } = {}): string {
  const h = mkdtempSync(join(tmpdir(), "pw-ws-"));
  if (opts.db || opts.raw) {
    const dir = join(h, ".config", opts.app ?? "Windsurf", "User", "globalStorage");
    mkdirSync(dir, { recursive: true });
    const value = JSON.stringify({ apiKey: KEY, email: "alice@example.com" });
    if (opts.db) {
      const db = new DatabaseSync(join(dir, "state.vscdb"));
      db.exec("create table ItemTable (key text unique on conflict replace, value blob)");
      db.prepare("insert into ItemTable values (?, ?)").run("windsurfAuthStatus", value);
      db.close();
    } else writeFileSync(join(dir, "state.vscdb"), `SQLite format 3\0junk\x01windsurfAuthStatus${value}\x00more`);
  }
  if (opts.creds) {
    mkdirSync(join(h, ".local", "share", "devin"), { recursive: true });
    writeFileSync(join(h, ".local", "share", "devin", "credentials.toml"), `[auth]\nwindsurf_api_key = "${opts.creds}"\n`);
  }
  return h;
}
const env = (h: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({ HOME: h, XDG_CONFIG_HOME: join(h, ".config"), XDG_DATA_HOME: join(h, ".local", "share"), ...extra });

describe("Windsurf plan source", () => {
  it("finds keys in order: env override, env, state.vscdb, Devin CLI credentials", async () => {
    const h = home({ db: true, creds: "ws-key-FROM-CLI-0123456789" });
    const keys = await findWindsurfKeys(env(h, { PUFFINWATCH_WINDSURF_KEY: "ws-key-OVERRIDE-0123", WINDSURF_API_KEY: "ws-key-ENV-0123456" }), h, "linux");
    expect(keys.map((k) => k.key)).toEqual(["ws-key-OVERRIDE-0123", "ws-key-ENV-0123456", KEY, "ws-key-FROM-CLI-0123456789"]);
    expect(keys.map((k) => k.from)).toEqual(["$PUFFINWATCH_WINDSURF_KEY", "$WINDSURF_API_KEY", "Windsurf app", "Devin CLI"]);
  });

  it("reads Devin Desktop's own folder and falls back to the file bytes without SQLite", async () => {
    const raw = home({ raw: true, app: "Devin" });
    expect((await findWindsurfKeys(env(raw), raw, "linux")).map((k) => k.key)).toEqual([KEY]);
    const none = home();
    expect(await findWindsurfKeys(env(none), none, "linux")).toEqual([]);
  });

  it("asks only server.codeium.com, uploads only the quota part, and never returns the key", async () => {
    const h = home({ db: true });
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(status), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await fetchWindsurfRaw(env(h), fake, h, "linux");
    expect(r.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(WINDSURF_STATUS_URL);
    expect(new URL(calls[0]!.url).host).toBe("server.codeium.com");
    expect(calls[0]!.init.redirect).toBe("error");
    if (r.ok) {
      expect(r.plan).toBe("pro");
      const text = JSON.stringify(r);
      for (const bad of [KEY, "alice", "example.com", "Alice"]) expect(text).not.toContain(bad);
      expect(r.body).toMatchObject({ userStatus: { planStatus: { dailyQuotaRemainingPercent: 80 } } });
    }
    const doc = (await windsurfDoctor(env(h), fake, h, "linux")).join("\n");
    expect(doc).not.toContain(KEY);
    expect(doc).toContain("answered HTTP 200, 1 quota keys picked");
    expect(doc).not.toContain("%");
  });

  it("says rejected on 401, unreachable on errors, no-login without a key, and can be turned off", async () => {
    const h = home({ db: true });
    const f401 = (async () => new Response("no", { status: 401 })) as unknown as typeof fetch;
    expect(await fetchWindsurfRaw(env(h), f401, h, "linux")).toEqual({ ok: false, reason: "rejected" });
    const boom = (async () => { throw new Error("down"); }) as unknown as typeof fetch;
    expect(await fetchWindsurfRaw(env(h), boom, h, "linux")).toEqual({ ok: false, reason: "unreachable" });
    const empty = home();
    expect(await fetchWindsurfRaw(env(empty), f401, empty, "linux")).toEqual({ ok: false, reason: "no-login" });
    let asked = false;
    const spy = (async () => { asked = true; return new Response("{}"); }) as unknown as typeof fetch;
    expect(await fetchWindsurfRaw(env(h, { PUFFINWATCH_NO_WINDSURF_PLAN: "1" }), spy, h, "linux")).toEqual({ ok: false, reason: "no-login" });
    expect(asked).toBe(false);
  });
});
