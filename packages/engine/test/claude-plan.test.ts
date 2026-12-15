import { lstatSync, mkdtempSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fetchClaudePlanRaw, readClaudeToken } from "../src/infrastructure/plans/vendors/claude-plan.js";

const body = {
  five_hour: { utilization: 46, resets_at: "2026-12-07T09:30:00Z" },
  seven_day: { utilization: 23, resets_at: "2026-12-13T04:00:00Z" },
  seven_day_fable: { utilization: 7, resets_at: "2026-12-13T04:00:00Z" },
  seven_day_opus: null,
  extra_usage: { is_enabled: false },
};

function credsDir(token = "tok_123"): string {
  const dir = mkdtempSync(join(tmpdir(), "lc-plan-"));
  writeFileSync(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: token } }));
  return dir;
}

describe("Claude plan usage", () => {
  it("reads the token Claude Code saved", async () => {
    expect(await readClaudeToken({ CLAUDE_CONFIG_DIR: credsDir("abc") })).toBe("abc");
    expect(await readClaudeToken({ CLAUDE_CONFIG_DIR: "/nope" })).toBeNull();
  });

  it("sends the token only to Anthropic and returns snapshots", async () => {
    let calledUrl = "";
    let auth = "";
    const fake = (async (url: string, init: RequestInit) => {
      calledUrl = url;
      auth = new Headers(init.headers).get("authorization") ?? "";
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await fetchClaudePlanRaw({ CLAUDE_CONFIG_DIR: credsDir("secret") }, fake);
    expect(calledUrl).toBe("https://api.anthropic.com/api/oauth/usage");
    expect(auth).toBe("Bearer secret");
    expect(r.ok && r.body).toEqual(body);
  });

  it("explains failures instead of throwing", async () => {
    const expired = (async () => new Response("", { status: 401 })) as unknown as typeof fetch;
    const r = await fetchClaudePlanRaw({ CLAUDE_CONFIG_DIR: credsDir() }, expired);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toContain("puffinwatch doctor");
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect((await fetchClaudePlanRaw({ CLAUDE_CONFIG_DIR: credsDir() }, down)).ok).toBe(false);
    expect((await fetchClaudePlanRaw({ CLAUDE_CONFIG_DIR: "/nope" }, down)).ok).toBe(false);
  });

});

describe("renewing an expired Claude login", () => {
  const setup = (oauth: Record<string, unknown>) => {
    const dir = mkdtempSync(join(tmpdir(), "pw-renew-"));
    const file = join(dir, ".credentials.json");
    writeFileSync(file, JSON.stringify({ claudeAiOauth: { subscriptionType: "team", scopes: ["user:profile"], ...oauth }, mcpOAuth: { keep: "me" } }));
    return { dir, file, env: { CLAUDE_CONFIG_DIR: dir } };
  };
  const usage = { five_hour: { utilization: 6, resets_at: "2026-12-08T10:20:00Z" } };

  it("renews at Claude's token endpoint, saves it back for Claude Code, and keeps other fields", async () => {
    const { file, env } = setup({ accessToken: "old-access", refreshToken: "old-refresh", expiresAt: Date.now() - 60_000 });
    const calls: { url: string; body?: string; auth?: string }[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
      calls.push({ url, body: init?.body as string | undefined, auth });
      if (url.includes("/oauth/token")) return new Response(JSON.stringify({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 28800 }));
      return new Response(JSON.stringify(usage));
    }) as unknown as typeof fetch;
    const r = await fetchClaudePlanRaw(env, fake);
    expect(r.ok).toBe(true);
    expect(r.plan).toBe("team");
    expect(calls[0]!.url).toBe("https://platform.claude.com/v1/oauth/token");
    expect(JSON.parse(calls[0]!.body!)).toMatchObject({ grant_type: "refresh_token", refresh_token: "old-refresh" });
    expect(calls[1]!.auth).toBe("Bearer new-access");
    const saved = JSON.parse(readFileSync(file, "utf8"));
    expect(saved.mcpOAuth).toEqual({ keep: "me" });
    expect(saved.claudeAiOauth).toMatchObject({ accessToken: "new-access", refreshToken: "new-refresh", subscriptionType: "team", scopes: ["user:profile"] });
    expect(saved.claudeAiOauth.expiresAt).toBeGreaterThan(Date.now() + 28_000_000);
  });

  it("keeps a linked credentials file a link, writes the real file, and uploads no names", async () => {
    const { dir, file, env } = setup({ accessToken: "old-access", refreshToken: "old-refresh", expiresAt: Date.now() - 60_000 });
    const real = join(dir, "dotfiles-creds.json");
    renameSync(file, real);
    symlinkSync(real, file);
    const fake = (async (url: string) => {
      if (url.includes("/oauth/token")) return new Response(JSON.stringify({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 28800 }));
      return new Response(JSON.stringify({ ...usage, account: { email: "alice@acme.example", full_name: "Alice" } }));
    }) as unknown as typeof fetch;
    const r = await fetchClaudePlanRaw(env, fake);
    expect(r.ok).toBe(true);
    expect(lstatSync(file).isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(real, "utf8")).claudeAiOauth.refreshToken).toBe("new-refresh");
    expect(JSON.stringify(r)).not.toMatch(/alice|Alice/);
  });

  it("reports login-expired when renewal fails, and never sends the token anywhere else", async () => {
    const { env } = setup({ accessToken: "old-access", refreshToken: "bad-refresh", expiresAt: Date.now() - 60_000 });
    const urls: string[] = [];
    const fake = (async (url: string) => {
      urls.push(url);
      return new Response("{}", { status: 400 });
    }) as unknown as typeof fetch;
    const r = await fetchClaudePlanRaw(env, fake);
    expect(r).toMatchObject({ ok: false, code: "login-expired" });
    expect(urls).toEqual(["https://platform.claude.com/v1/oauth/token"]);
  });

  it("does nothing when turned off with PUFFINWATCH_NO_RENEW=1", async () => {
    const { env } = setup({ accessToken: "old-access", refreshToken: "r", expiresAt: Date.now() - 60_000 });
    let called = 0;
    const fake = (async () => {
      called++;
      return new Response("{}");
    }) as unknown as typeof fetch;
    const r = await fetchClaudePlanRaw({ ...env, PUFFINWATCH_NO_RENEW: "1" }, fake);
    expect(r).toMatchObject({ ok: false, code: "login-expired" });
    expect(called).toBe(0);
  });
});

describe("Mac Keychain login (read-only)", () => {
  const item = (token: string, expiresAt = Date.now() + 3_600_000) => JSON.stringify({ claudeAiOauth: { accessToken: token, refreshToken: "r", expiresAt, subscriptionType: "max" } });

  it("names the Keychain items the way Claude Code does", async () => {
    const { keychainServices } = await import("../src/infrastructure/plans/vendors/claude-plan.js");
    const { createHash } = await import("node:crypto");
    const h = (p: string) => createHash("sha256").update(p).digest("hex").slice(0, 8);
    expect(keychainServices("/Users/g/.claude", "/Users/g")[0]).toBe("Claude Code-credentials");
    expect(keychainServices("/Users/g/.claude-work", "/Users/g")).toEqual([`Claude Code-credentials-${h("/Users/g/.claude-work")}`]);
    expect(keychainServices("/Users/g/.claude-work/", "/Users/g")).toContain(`Claude Code-credentials-${h("/Users/g/.claude-work")}`);
  });

  it("asks the Keychain first on a Mac, per login folder, and never on other systems", async () => {
    const { readClaudeLogin, keychainServices } = await import("../src/infrastructure/plans/vendors/claude-plan.js");
    const work = credsDir("file_tok");
    const asked: string[] = [];
    const keychain = async (service: string, account: string) => {
      asked.push(`${service}|${account}`);
      return service === keychainServices(work)[0] ? item("kc_tok") : null;
    };
    const mac = await readClaudeLogin({ CLAUDE_CONFIG_DIR: work, USER: "g" }, "/nohome", { platform: "darwin", keychain });
    expect(mac?.token).toBe("kc_tok");
    expect(mac?.file.startsWith("keychain:Claude Code-credentials-")).toBe(true);
    expect(asked[0]).toBe(`${keychainServices(work)[0]}|g`);
    // Not in the Keychain: the file fallback Claude Code writes when the Keychain refuses.
    const other = credsDir("file_only");
    expect((await readClaudeLogin({ CLAUDE_CONFIG_DIR: other, USER: "g" }, "/nohome", { platform: "darwin", keychain }))?.token).toBe("file_only");
    asked.length = 0;
    expect((await readClaudeLogin({ CLAUDE_CONFIG_DIR: work }, "/nohome", { platform: "linux", keychain }))?.token).toBe("file_tok");
    expect((await readClaudeLogin({ CLAUDE_CONFIG_DIR: work, PUFFINWATCH_NO_KEYCHAIN: "1" }, "/nohome", { platform: "darwin", keychain }))?.token).toBe("file_tok");
    expect(asked).toEqual([]);
  });

  it("never renews or writes a Keychain login", async () => {
    const { renewClaudeLogin } = await import("../src/infrastructure/plans/vendors/claude-plan.js");
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return new Response("{}");
    }) as unknown as typeof fetch;
    const login = { token: "t", file: "keychain:Claude Code-credentials", expiresAt: new Date(0), scopes: [], subscriptionType: null, refreshToken: "r" };
    expect(await renewClaudeLogin(login, {}, fetchImpl)).toBeNull();
    expect(called).toBe(false);
  });
});
