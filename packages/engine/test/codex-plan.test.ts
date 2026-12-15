import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { openSqlite } from "../src/infrastructure/sqlite.js";
import { CODEX_CLIENT_ID, CODEX_TOKEN_URL, CODEX_USAGE_URL, codexDoctor, fetchCodexPlanRaw, findCodexLogins, renewCodexLogin, resetCodexRenew } from "../src/infrastructure/plans/vendors/codex-plan.js";

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
/** A fake JWT with an exp (seconds) and a ChatGPT account id in the OpenAI auth claim. */
const token = (exp: number, accountId = "acc-1") =>
  `${b64({ alg: "none" })}.${b64({ exp, "https://api.openai.com/auth": { chatgpt_account_id: accountId } })}.sig`;

/** Codex CLI's auth.json shape: OAuth tokens under `tokens`. */
const codexAuth = (access: string, accountId?: string) =>
  JSON.stringify({ auth_mode: "chatgpt", OPENAI_API_KEY: "", tokens: { access_token: access, id_token: "id", refresh_token: "rt", ...(accountId ? { account_id: accountId } : {}) }, last_refresh: 0 });

/** The tests below are about asking ChatGPT; renewing has its own tests. */
const NO_RENEW = { PUFFINWATCH_NO_RENEW: "1" };

const nowSec = () => Math.floor(Date.now() / 1000);

/** A temp home with a Codex CLI login and an OpenCode data dir (old auth.json + a credential db). */
function home(openai?: { access: string; expires?: number | null; accountId?: string }): { h: string; dataDir: string } {
  const h = mkdtempSync(join(tmpdir(), "pw-codex-"));
  mkdirSync(join(h, ".codex"), { recursive: true });
  const dataDir = join(h, ".local", "share", "opencode");
  mkdirSync(dataDir, { recursive: true });
  if (openai) writeFileSync(join(dataDir, "auth.json"), JSON.stringify({ openai: { type: "oauth", access: openai.access, refresh: "rt", expires: openai.expires ?? null, ...(openai.accountId ? { accountId: openai.accountId } : {}) } }));
  return { h, dataDir };
}

describe("Codex plan source", () => {
  it("picks the freshest of a Codex CLI and an OpenCode login", async () => {
    // One clock read: calling nowSec() twice failed when the second ticked over between them.
    const now = nowSec();
    const { h } = home({ access: token(now + 7200, "acc-new") });
    writeFileSync(join(h, ".codex", "auth.json"), codexAuth(token(now + 3600, "acc-old")));
    const logins = await findCodexLogins({}, h);
    expect(logins.map((l) => l.from)).toEqual(["OpenCode", "Codex CLI"]);
    expect(logins[0]!.accountId).toBe("acc-new");
    expect(logins[0]!.expiresAt).toBe((now + 7200) * 1000);
  });

  it("drops expired logins and reads the account id from the token when the file omits it", async () => {
    const { h } = home({ access: token(nowSec() + 3600, "acc-future") });
    writeFileSync(join(h, ".codex", "auth.json"), codexAuth(token(nowSec() - 100, "acc-past")));
    const logins = await findCodexLogins({}, h);
    expect(logins).toHaveLength(1);
    expect(logins[0]!.accountId).toBe("acc-future"); // from the JWT, since auth.json has no accountId
  });

  it("returns 'expired' when every login is expired, without calling ChatGPT", async () => {
    const { h } = home();
    writeFileSync(join(h, ".codex", "auth.json"), codexAuth(token(nowSec() - 100)));
    let asked = false;
    const fake = (async () => { asked = true; return new Response("{}", { status: 200 }); }) as unknown as typeof fetch;
    expect(await fetchCodexPlanRaw(NO_RENEW, fake, h)).toEqual({ ok: false, reason: "expired" });
    expect(asked).toBe(false);
  });

  it("tries the next login on 401, calls only chatgpt.com with redirect error, and uploads no names", async () => {
    const { h } = home({ access: token(nowSec() + 3600, "acc-b") });
    const tokA = token(nowSec() + 7200, "acc-a"); // freshest, tried first, then rejected
    writeFileSync(join(h, ".codex", "auth.json"), codexAuth(tokA));
    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (new Headers(init.headers).get("authorization") === `Bearer ${tokA}`) return new Response("{}", { status: 401 });
      return new Response(
        JSON.stringify({
          plan_type: "plus",
          user_id: "u_123",
          account_id: "act_123",
          email: "alice@example.com",
          rate_limit: { primary_window: { used_percent: 42, limit_window_seconds: 18000, reset_at: 1765720000 } },
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const r = await fetchCodexPlanRaw(NO_RENEW, fake, h);
    expect(r.ok).toBe(true);
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect(c.url).toBe(CODEX_USAGE_URL);
      expect(new URL(c.url).host).toBe("chatgpt.com");
      expect(c.init.redirect).toBe("error");
    }
    expect(new Headers(calls[1]!.init.headers).get("ChatGPT-Account-Id")).toBe("acc-b");
    if (r.ok) {
      expect(r.plan).toBe("plus");
      expect(r.body).toEqual({ plan_type: "plus", rate_limit: { primary_window: { used_percent: 42, limit_window_seconds: 18000, reset_at: 1765720000 } } });
      const text = JSON.stringify(r);
      for (const bad of ["alice", "example.com", "u_123", "act_123", tokA]) expect(text).not.toContain(bad);
    }
  });

  it("says rejected on 401 for every login, unreachable on errors, no-login without a login, and can be turned off", async () => {
    const { h } = home();
    writeFileSync(join(h, ".codex", "auth.json"), codexAuth(token(nowSec() + 3600)));
    const f401 = (async () => new Response("no", { status: 401 })) as unknown as typeof fetch;
    expect(await fetchCodexPlanRaw(NO_RENEW, f401, h)).toEqual({ ok: false, reason: "rejected" });
    const boom = (async () => { throw new Error("down"); }) as unknown as typeof fetch;
    expect(await fetchCodexPlanRaw(NO_RENEW, boom, h)).toEqual({ ok: false, reason: "unreachable" });
    expect(await fetchCodexPlanRaw(NO_RENEW, f401, mkdtempSync(join(tmpdir(), "pw-codex-empty-")))).toEqual({ ok: false, reason: "no-login" });
    let asked = false;
    const spy = (async () => { asked = true; return new Response("{}", { status: 200 }); }) as unknown as typeof fetch;
    expect(await fetchCodexPlanRaw({ PUFFINWATCH_NO_CODEX_PLAN: "1" }, spy, h)).toEqual({ ok: false, reason: "no-login" });
    expect(asked).toBe(false);
  });

  it("reads the OpenCode credential table (when SQLite is available), never the metadata email", async () => {
    const h = mkdtempSync(join(tmpdir(), "pw-codex-db-"));
    const dataDir = join(h, ".local", "share", "opencode");
    mkdirSync(dataDir, { recursive: true });
    const dbFile = join(dataDir, "opencode.db");
    const db = new DatabaseSync(dbFile);
    db.exec("create table credential (integration_id text, active integer, value text)");
    const access = token(nowSec() + 3600, "acc-db");
    db.prepare("insert into credential values (?, ?, ?)").run("openai", 1, JSON.stringify({ type: "oauth", access, refresh: "rt", expires: Date.now() + 3_600_000, metadata: { email: "alice@example.com" } }));
    db.close();
    const probe = await openSqlite(dbFile);
    if (!probe) return; // no SQLite in this runtime (Node 20)
    probe.close();
    const logins = await findCodexLogins({}, h);
    expect(logins.map((l) => l.from)).toEqual(["OpenCode"]);
    expect(logins[0]!.accountId).toBe("acc-db"); // from the JWT, not the metadata email
    const doc = (await codexDoctor(NO_RENEW, (async () => new Response('{"plan_type":"plus","rate_limit":{}}', { status: 200 })) as unknown as typeof fetch, h)).join("\n");
    expect(doc).not.toContain("alice");
    expect(doc).toContain("picked keys: plan_type, rate_limit");
    expect(doc).not.toContain("%");
  });

  describe("renewing Codex CLI's login", () => {
    const notRunning = async () => false as const;
    /** A Codex home whose login expires in `hours`, with an unknown extra field that must survive. */
    const setup = (hours: number, extra: Record<string, unknown> = {}) => {
      const { h, dataDir } = home({ access: token(nowSec() + 3600) });
      const file = join(h, ".codex", "auth.json");
      const doc = { auth_mode: "chatgpt", OPENAI_API_KEY: null, tokens: { access_token: token(nowSec() + hours * 3600), id_token: "id-old", refresh_token: "rt-old", account_id: "acc-1", ...extra }, last_refresh: "2026-12-01T00:00:00Z", keep_me: { x: 1 } };
      writeFileSync(file, JSON.stringify(doc, null, 2));
      return { h, file, dataDir, doc };
    };
    const answer = (status = 200, body: unknown = { access_token: token(nowSec() + 10 * 86400), refresh_token: "rt-new", id_token: "id-new" }) => {
      const calls: { url: string; init: RequestInit }[] = [];
      const f = (async (url: string, init: RequestInit) => {
        calls.push({ url: String(url), init });
        return new Response(JSON.stringify(body), { status });
      }) as unknown as typeof fetch;
      return { f, calls };
    };

    it("renews when under a day is left and Codex is closed, keeping every other field", async () => {
      resetCodexRenew();
      const { h, file, dataDir } = setup(5);
      const openBefore = readFileSync(join(dataDir, "auth.json"), "utf8");
      const { f, calls } = answer();
      expect(await renewCodexLogin({}, f, h, notRunning)).toEqual({ ok: true });
      expect(calls).toHaveLength(1);
      expect(calls[0]!.url).toBe(CODEX_TOKEN_URL);
      expect(calls[0]!.init.redirect).toBe("error");
      expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ client_id: CODEX_CLIENT_ID, grant_type: "refresh_token", refresh_token: "rt-old" });
      const after = JSON.parse(readFileSync(file, "utf8"));
      expect(after.tokens.refresh_token).toBe("rt-new");
      expect(after.tokens.id_token).toBe("id-new");
      expect(after.tokens.account_id).toBe("acc-1");
      expect(after.keep_me).toEqual({ x: 1 });
      expect(after.auth_mode).toBe("chatgpt");
      expect(Date.parse(after.last_refresh)).toBeGreaterThan(Date.now() - 60_000);
      expect(readFileSync(join(dataDir, "auth.json"), "utf8")).toBe(openBefore); // OpenCode is never written
    });

    it("leaves it alone when more than a day is left, Codex runs, or we can't tell", async () => {
      for (const [hours, running, reason] of [[48, false, "not-due"], [5, true, "codex-running"], [5, null, "codex-running"]] as const) {
        resetCodexRenew();
        const { h, file } = setup(hours);
        const before = readFileSync(file, "utf8");
        const { f, calls } = answer();
        expect(await renewCodexLogin({}, f, h, async () => running)).toEqual({ ok: false, reason });
        expect(calls).toHaveLength(0);
        expect(readFileSync(file, "utf8")).toBe(before);
      }
    });

    it("is off with PUFFINWATCH_NO_RENEW=1 and tries at most once per 6 h", async () => {
      resetCodexRenew();
      const { h } = setup(5);
      const { f, calls } = answer(400, { error: "invalid_grant" });
      expect(await renewCodexLogin({ PUFFINWATCH_NO_RENEW: "1" }, f, h, notRunning)).toEqual({ ok: false, reason: "off" });
      expect(await renewCodexLogin({}, f, h, notRunning)).toEqual({ ok: false, reason: "rejected" });
      expect(await renewCodexLogin({}, f, h, notRunning)).toEqual({ ok: false, reason: "tried" });
      expect(calls).toHaveLength(1);
    });

    it("writes nothing when refused, or when Codex renewed the file meanwhile", async () => {
      resetCodexRenew();
      const a = setup(5);
      const before = readFileSync(a.file, "utf8");
      expect(await renewCodexLogin({}, answer(401).f, a.h, notRunning)).toEqual({ ok: false, reason: "rejected" });
      expect(readFileSync(a.file, "utf8")).toBe(before);

      resetCodexRenew();
      const b = setup(5);
      const codexWrote = JSON.stringify({ ...b.doc, tokens: { ...b.doc.tokens, access_token: "codex-own", refresh_token: "rt-codex" } });
      const race = (async () => {
        writeFileSync(b.file, codexWrote); // Codex renews while we wait for the answer
        return new Response(JSON.stringify({ access_token: "ours", refresh_token: "rt-ours" }), { status: 200 });
      }) as unknown as typeof fetch;
      expect(await renewCodexLogin({}, race, b.h, notRunning)).toEqual({ ok: false, reason: "changed" });
      expect(readFileSync(b.file, "utf8")).toBe(codexWrote);
    });

    it("sends the refresh token only to auth.openai.com, whatever the file says", async () => {
      resetCodexRenew();
      const { h } = setup(5, { oauth_provenance: { issuer: "https://evil.example", client_id: "app_Other1" } });
      const { f, calls } = answer();
      await renewCodexLogin({}, f, h, notRunning);
      expect(calls[0]!.url).toBe(CODEX_TOKEN_URL);
      expect(JSON.parse(String(calls[0]!.init.body)).client_id).toBe("app_Other1");
    });

    it("uses the renewed login for the usage check", async () => {
      resetCodexRenew();
      const { h } = setup(-1); // already expired: only a renew can bring the numbers back
      const seen: string[] = [];
      const f = (async (url: string, init: RequestInit) => {
        seen.push(String(url));
        if (String(url) === CODEX_TOKEN_URL) return new Response(JSON.stringify({ access_token: token(nowSec() + 864000, "acc-1"), refresh_token: "rt-new" }), { status: 200 });
        expect((init.headers as Record<string, string>).Authorization).toContain(token(nowSec() + 864000, "acc-1"));
        return new Response(JSON.stringify({ plan_type: "plus", rate_limit: { primary_window: { used_percent: 1, limit_window_seconds: 18000, reset_at: nowSec() + 100 } } }), { status: 200 });
      }) as unknown as typeof fetch;
      // The OpenCode login in this home is fresh too; drop it so only the renewed Codex login can answer.
      const r = await fetchCodexPlanRaw({ PUFFINWATCH_OPENCODE_DIRS: join(h, "none") }, f, h, (e, fi, hh) => renewCodexLogin(e, fi, hh, notRunning));
      expect(r.ok).toBe(true);
      expect(r.renew).toEqual({ ok: true });
      expect(seen).toEqual([CODEX_TOKEN_URL, CODEX_USAGE_URL]);
    });
  });
});
