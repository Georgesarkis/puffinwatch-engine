import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runAgent, windowsStartupFile, launchdPlist, systemdUnit, windowsLauncher } from "../src/main.js";
import { isStandalone, selfCommand } from "../src/application/service.js";

const line = (id: string, out: number) =>
  JSON.stringify({
    type: "assistant",
    timestamp: new Date().toISOString(),
    requestId: `r${id}`,
    message: { id: `m${id}`, model: "claude-opus-5-5", content: [{ type: "text", text: "SECRET" }], usage: { input_tokens: 1, output_tokens: out } },
  }) + "\n";

// Every test gets its own empty folders for the tools that read a database or a folder the machine may
// really have (OpenCode, Antigravity, Gemini CLI, Devin). Without this an agent test reads the real
// OpenCode database of whoever runs it: slow, so the test times out instead of checking the agent.
const quietEnv = (root: string) => {
  const dir = (name: string) => {
    const d = join(root, name);
    mkdirSync(d, { recursive: true });
    return d;
  };
  return {
    PUFFINWATCH_OPENCODE_DIRS: dir("opencode"),
    // Never the real ~/.codex: the Codex check reads (and may renew) the login there and asks chatgpt.com.
    CODEX_HOME: dir("codex"),
    PUFFINWATCH_NO_RENEW: "1",
    PUFFINWATCH_ANTIGRAVITY_DIRS: dir("antigravity"),
    PUFFINWATCH_GEMINI_DIRS: dir("gemini"),
    PUFFINWATCH_DEVIN_DIR: dir("devin"),
    XDG_DATA_HOME: dir("data"),
    PUFFINWATCH_NO_KEYCHAIN: "1",
  };
};

describe("agent", () => {
  it("uploads on start, then again shortly after a log file changes", async () => {
    const uploads: { days: { outputTokens: number }[] }[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (req.url === "/api/ingest") uploads.push(JSON.parse(body));
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ rows: 1, team: "T" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const root = mkdtempSync(join(tmpdir(), "lc-agent-"));
    const proj = join(root, ".claude", "projects", "p");
    mkdirSync(proj, { recursive: true });
    const file = join(proj, "s.jsonl");
    writeFileSync(file, line("a", 100));
    const ac = new AbortController();
    const env = { ...quietEnv(root), PUFFINWATCH_CLAUDE_DIRS: join(root, ".claude"), CODEX_HOME: join(root, ".codex"), PUFFINWATCH_NO_GH: "1", PUFFINWATCH_NO_CURSOR: "1", PUFFINWATCH_NO_WINDSURF_PLAN: "1" };
    const done = runAgent({ server: url, token: "lc_t", team: "T", member: "m", device: "d" }, { env, quietMs: 50, maxWaitMs: 200, log: () => {}, signal: ac.signal });
    try {
      await waitFor(() => uploads.length === 1);
      const total = (u: (typeof uploads)[number]) => u.days.reduce((s, d) => s + d.outputTokens, 0);
      expect(total(uploads[0]!)).toBe(100);
      await new Promise((r) => setTimeout(r, 500)); // let the recursive watch finish starting
      appendFileSync(file, line("b", 50));
      await waitFor(() => uploads.length === 2);
      expect(total(uploads[1]!)).toBe(150);
      expect(JSON.stringify(uploads)).not.toContain("SECRET");
    } finally {
      ac.abort();
      await done;
      server.close();
    }
  });

  it("counts every Claude login, also one added while the agent runs and one in CLAUDE_CONFIG_DIR", async () => {
    const uploads: { days: { outputTokens: number }[] }[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (req.url === "/api/ingest") uploads.push(JSON.parse(body));
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ rows: 1, team: "T" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const home = mkdtempSync(join(tmpdir(), "lc-agent-home-"));
    const write = (root: string, id: string, out: number) => {
      mkdirSync(join(root, "projects", "p"), { recursive: true });
      appendFileSync(join(root, "projects", "p", `${id}.jsonl`), line(id, out));
    };
    write(join(home, ".claude"), "a", 100);
    // A second subscription that the user switches to with CLAUDE_CONFIG_DIR (outside ~/.claude-*).
    write(join(home, "subs", "second"), "b", 20);
    const oldHome = process.env.HOME;
    process.env.HOME = home; // homedir() reads HOME on Linux and macOS
    const ac = new AbortController();
    const env = { ...quietEnv(home), CLAUDE_CONFIG_DIR: join(home, "subs", "second"), CODEX_HOME: join(home, ".codex"), PUFFINWATCH_NO_GH: "1", PUFFINWATCH_NO_CURSOR: "1", PUFFINWATCH_NO_WINDSURF_PLAN: "1" };
    const done = runAgent({ server: url, token: "lc_t", team: "T", member: "m", device: "d" }, { env, quietMs: 50, maxWaitMs: 200, log: () => {}, signal: ac.signal });
    const total = (u: (typeof uploads)[number]) => u.days.reduce((s, d) => s + d.outputTokens, 0);
    try {
      await waitFor(() => uploads.length >= 1);
      expect(total(uploads.at(-1)!)).toBe(120);
      await new Promise((r) => setTimeout(r, 500)); // let the watches start
      // A third login is added while the agent runs: mkdir first (as Claude Code does), then logs.
      mkdirSync(join(home, ".claude-work"));
      await new Promise((r) => setTimeout(r, 300));
      write(join(home, ".claude-work"), "c", 5);
      await waitFor(() => total(uploads.at(-1)!) === 125);
      await new Promise((r) => setTimeout(r, 500));
      appendFileSync(join(home, ".claude-work", "projects", "p", "c.jsonl"), line("d", 1));
      await waitFor(() => total(uploads.at(-1)!) === 126);
    } finally {
      if (oldHome === undefined) delete process.env.HOME;
      else process.env.HOME = oldHome;
      ac.abort();
      await done;
      server.close();
    }
  });

  it("watches a tool folder created inside ~/.gemini while the agent runs", async () => {
    const logs: string[] = [];
    const server = createServer((req, res) => {
      req.resume();
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ rows: 1, team: "T" }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const home = mkdtempSync(join(tmpdir(), "lc-agent-gemini-"));
    mkdirSync(join(home, ".gemini")); // the parent exists; ~/.gemini/antigravity/conversations does not
    const target = join(home, ".gemini", "antigravity", "conversations");
    const oldHome = process.env.HOME;
    process.env.HOME = home; // homedir() reads HOME on Linux and macOS
    const ac = new AbortController();
    const env = {
      ...quietEnv(home),
      PUFFINWATCH_ANTIGRAVITY_DIRS: target,
      PUFFINWATCH_CLAUDE_DIRS: join(home, ".claude"),
      CODEX_HOME: join(home, ".codex"),
      PUFFINWATCH_NO_GH: "1",
      PUFFINWATCH_NO_CURSOR: "1",
      PUFFINWATCH_NO_WINDSURF_PLAN: "1",
    };
    const done = runAgent({ server: url, token: "lc_t", team: "T", member: "m", device: "d" }, { env, quietMs: 50, maxWaitMs: 200, log: (s) => logs.push(s), signal: ac.signal });
    try {
      await waitFor(() => logs.some((l) => l.includes("watching") || l.includes("No Claude Code")));
      mkdirSync(target, { recursive: true });
      await waitFor(() => logs.some((l) => l.includes("found 1 new log folder")));
    } finally {
      if (oldHome === undefined) delete process.env.HOME;
      else process.env.HOME = oldHome;
      ac.abort();
      await done;
      server.close();
    }
  });

  it("starts watching a Windsurf state dir that appears while the agent runs", async () => {
    const codeium: number[] = [];
    const server = createServer((req, res) => {
      req.resume();
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ rows: 1, items: 1, team: "T" }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const root = mkdtempSync(join(tmpdir(), "lc-agent-ws-"));
    const windsurfStatus = { userStatus: { teamsTier: "TEAMS_TIER_PRO", planStatus: { dailyQuotaRemainingPercent: 80, dailyQuotaResetAtUnix: "1797000000", planInfo: { planName: "Pro" } } } };
    const fakeFetch = (async (u: string) => {
      if (String(u).includes("server.codeium.com")) {
        codeium.push(Date.now());
        return new Response(JSON.stringify(windsurfStatus), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    const ac = new AbortController();
    const env = {
      ...quietEnv(root),
      PUFFINWATCH_CLAUDE_DIRS: join(root, ".claude"),
      CODEX_HOME: join(root, ".codex"),
      PUFFINWATCH_NO_GH: "1",
      PUFFINWATCH_NO_CURSOR: "1",
      PUFFINWATCH_WINDSURF_KEY: "ws-key-TEST-0123456789",
      XDG_CONFIG_HOME: join(root, ".config"),
      HOME: root,
    };
    const done = runAgent(
      { server: url, token: "lc_t", team: "T", member: "m", device: "d" },
      { env, quietMs: 50, maxWaitMs: 200, log: () => {}, signal: ac.signal, fetch: fakeFetch, copilotEveryMs: 3_600_000, windsurfEventMs: 0 },
    );
    try {
      // Startup asks Windsurf once (the env key works, no state dir needed yet).
      await waitFor(() => codeium.length >= 1);
      const before = codeium.length;
      // The state dir appears after start; a file written into it is the event to ask again.
      const dir = join(root, ".config", "Windsurf", "User", "globalStorage");
      mkdirSync(dir, { recursive: true });
      await new Promise((r) => setTimeout(r, 500)); // let the state watcher be set up
      writeFileSync(join(dir, "state.vscdb-wal"), "changed");
      await waitFor(() => codeium.length > before);
    } finally {
      ac.abort();
      await done;
      server.close();
    }
  });

  it("uploads Claude's and Codex's plan JSON as-is, once per change, never the token or log text", async () => {
    const posts: { url: string; body: string }[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        posts.push({ url: req.url ?? "", body });
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ rows: 1, team: "T" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const root = mkdtempSync(join(tmpdir(), "lc-agent-plan-"));
    const claude = join(root, ".claude");
    mkdirSync(join(claude, "projects", "p"), { recursive: true });
    writeFileSync(join(claude, "projects", "p", "s.jsonl"), line("a", 100));
    writeFileSync(join(claude, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "sk-ant-oat-SECRETTOKEN", expiresAt: Date.now() + 3_600_000 } }));
    const sessions = join(root, ".codex", "sessions", "2026");
    mkdirSync(sessions, { recursive: true });
    const rl = { primary: { used_percent: 12, window_minutes: 300, resets_at: 1_900_000_000 }, brand_new_field: { x: 1 } };
    writeFileSync(
      join(sessions, "r.jsonl"),
      JSON.stringify({ type: "event_msg", timestamp: new Date().toISOString(), payload: { type: "token_count", info: null, rate_limits: rl } }) +
        "\n" +
        JSON.stringify({ type: "response_item", timestamp: new Date().toISOString(), payload: { type: "message", content: "SECRET CODE" } }) +
        "\n",
    );
    const work = join(root, ".claude-work");
    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "sk-ant-oat-OLDTOKEN", expiresAt: Date.now() - 1000, subscriptionType: "team" } }));
    const claudeBody = { five_hour: { utilization: 40, resets_at: "2026-12-07T20:00:00Z" }, some_new_thing: { y: 2 } };
    const copilotQuota = {
      premium_interactions: { credits_used: 1234, entitlement: 1000, percent_remaining: 0, unlimited: false, has_quota: false, overage_permitted: true },
    };
    const copilotBody = { login: "SECRETLOGIN", organization_login_list: ["SECRETORG"], copilot_plan: "individual_pro", token_based_billing: true, quota_reset_date: "2027-01-01", quota_snapshots: copilotQuota };
    let asked = 0;
    let githubAuth = "";
    const fakeFetch = (async (u: string, init?: RequestInit) => {
      if (String(u).startsWith("https://api.github.com/")) {
        githubAuth = String((init?.headers as Record<string, string>).Authorization);
        return new Response(JSON.stringify(copilotBody), { status: 200 });
      }
      asked++;
      return new Response(JSON.stringify(claudeBody), { status: 200 });
    }) as unknown as typeof fetch;
    const ac = new AbortController();
    const env = { ...quietEnv(root), PUFFINWATCH_CLAUDE_DIRS: `${claude},${work}`, CODEX_HOME: join(root, ".codex"), PUFFINWATCH_GITHUB_TOKEN: "gho_SECRETGH", PUFFINWATCH_NO_CURSOR: "1", PUFFINWATCH_NO_WINDSURF_PLAN: "1" };
    const done = runAgent(
      { server: url, token: "lc_t", team: "T", member: "m", device: "d" },
      { env, quietMs: 50, maxWaitMs: 200, log: () => {}, signal: ac.signal, fetch: fakeFetch },
    );
    try {
      await waitFor(() => posts.some((p) => p.url === "/api/ingest/plan"));
      await new Promise((r) => setTimeout(r, 400)); // the second pass after the watch starts must not re-send
      const plans = posts.filter((p) => p.url === "/api/ingest/plan");
      expect(plans).toHaveLength(1);
      expect(asked).toBe(1);
      const body = JSON.parse(plans[0]!.body);
      expect(body.schema).toBe(1);
      const codex = body.items.find((i: { source: string }) => i.source === "codex-rate-limits");
      const cl = body.items.find((i: { source: string }) => i.source === "claude-oauth-usage");
      expect(codex.body).toEqual(rl);
      expect(cl).toMatchObject({ account: "default", body: claudeBody });
      // Copilot: only the quota part leaves the computer, never the login, org names or the token.
      const cp = body.items.find((i: { source: string }) => i.source === "copilot-user");
      expect(cp).toMatchObject({ account: "default", plan: "individual_pro" });
      expect(cp.body).toEqual({ copilot_plan: "individual_pro", token_based_billing: true, quota_reset_date: "2027-01-01", quota_snapshots: copilotQuota });
      expect(githubAuth).toBe("token gho_SECRETGH");
      // The expired work login isn't silently missing: it is reported with its plan, no token.
      expect(body.problems).toEqual([{ source: "claude-oauth-usage", account: "work", reason: "login-expired", plan: "team" }]);
      const all = posts.map((p) => p.body).join("");
      expect(all).not.toContain("SECRET");
      expect(all).not.toContain("OLDTOKEN");
      expect(all).not.toContain("SECRETGH");
    } finally {
      ac.abort();
      await done;
      server.close();
    }
  });

  it("sends unchanged Claude numbers again after a while, so the dashboard can say how fresh they are", async () => {
    const posts: string[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (req.url === "/api/ingest/plan") posts.push(body);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ rows: 1, items: 1, team: "T" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const root = mkdtempSync(join(tmpdir(), "lc-agent-resend-"));
    const claude = join(root, ".claude");
    mkdirSync(join(claude, "projects", "p"), { recursive: true });
    writeFileSync(join(claude, "projects", "p", "s.jsonl"), line("a", 100));
    writeFileSync(join(claude, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "sk-ant-oat-X", expiresAt: Date.now() + 3_600_000 } }));
    const fakeFetch = (async () => new Response(JSON.stringify({ five_hour: { utilization: 5, resets_at: "2026-12-07T20:00:00Z" } }), { status: 200 })) as unknown as typeof fetch;
    const ac = new AbortController();
    const env = { ...quietEnv(root), PUFFINWATCH_CLAUDE_DIRS: claude, CODEX_HOME: join(root, ".codex"), PUFFINWATCH_NO_CURSOR: "1", PUFFINWATCH_NO_WINDSURF_PLAN: "1", PUFFINWATCH_NO_GH: "1", HOME: root, XDG_CONFIG_HOME: root };
    const done = runAgent(
      { server: url, token: "lc_t", team: "T", member: "m", device: "d" },
      { env, quietMs: 50, maxWaitMs: 200, log: () => {}, signal: ac.signal, fetch: fakeFetch, planEveryMs: 0, planResendMs: 0 },
    );
    try {
      await waitFor(() => posts.length >= 2);
      const second = JSON.parse(posts[1]!);
      expect(second.items.map((i: { source: string }) => i.source)).toContain("claude-oauth-usage");
    } finally {
      ac.abort();
      await done;
      server.close();
    }
  });

  it("takes Codex's plan numbers from ChatGPT's endpoint, not the logs, and resends them", async () => {
    const posts: { url: string; body: string }[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        posts.push({ url: req.url ?? "", body });
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ rows: 1, items: 1, team: "T" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const root = mkdtempSync(join(tmpdir(), "lc-agent-codexplan-"));
    const claude = join(root, ".claude");
    mkdirSync(join(claude, "projects", "p"), { recursive: true });
    writeFileSync(join(claude, "projects", "p", "s.jsonl"), line("a", 100));
    // A Codex CLI login (a valid JWT far in the future) and a Codex log with a stale rate_limits object.
    const mkToken = (exp: number) =>
      `${Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")}.${Buffer.from(JSON.stringify({ exp, "https://api.openai.com/auth": { chatgpt_account_id: "acc-1" } })).toString("base64url")}.sig`;
    const sessions = join(root, ".codex", "sessions", "2026");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(root, ".codex", "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: mkToken(Math.floor(Date.now() / 1000) + 3600), account_id: "acc-1" } }));
    const logRl = { primary: { used_percent: 99, window_minutes: 300, resets_at: 1_900_000_000 } };
    writeFileSync(join(sessions, "r.jsonl"), JSON.stringify({ type: "event_msg", timestamp: new Date().toISOString(), payload: { type: "token_count", info: null, rate_limits: logRl } }) + "\n");
    const wham = { plan_type: "plus", rate_limit: { primary_window: { used_percent: 42, limit_window_seconds: 18000, reset_at: 1765720000 }, secondary_window: { used_percent: 12, limit_window_seconds: 604800, reset_at: 1766200000 } } };
    let codexAsked = 0;
    const fakeFetch = (async (u: string) => {
      if (String(u).includes("chatgpt.com")) {
        codexAsked++;
        return new Response(JSON.stringify(wham), { status: 200 });
      }
      return new Response(JSON.stringify({ five_hour: { utilization: 5, resets_at: "2026-12-07T20:00:00Z" } }), { status: 200 });
    }) as unknown as typeof fetch;
    const ac = new AbortController();
    const env = { ...quietEnv(root), PUFFINWATCH_CLAUDE_DIRS: claude, CODEX_HOME: join(root, ".codex"), PUFFINWATCH_NO_CURSOR: "1", PUFFINWATCH_NO_WINDSURF_PLAN: "1", PUFFINWATCH_NO_GH: "1", HOME: root, XDG_CONFIG_HOME: root };
    const done = runAgent(
      { server: url, token: "lc_t", team: "T", member: "m", device: "d" },
      { env, quietMs: 50, maxWaitMs: 200, log: () => {}, signal: ac.signal, fetch: fakeFetch, planEveryMs: 3_600_000, codexEveryMs: 0, planResendMs: 0 },
    );
    try {
      await waitFor(() => posts.some((p) => p.url === "/api/ingest/plan"));
      const plans = posts.filter((p) => p.url === "/api/ingest/plan");
      const codex = JSON.parse(plans[0]!.body).items.find((i: { source: string }) => i.source === "codex-rate-limits");
      expect(codex).toMatchObject({ account: "default", plan: "plus" });
      expect(codex.body).toEqual(wham); // from the endpoint, not the stale log rate_limits
      expect(codexAsked).toBeGreaterThanOrEqual(1);
      // Unchanged numbers are resent (like Claude) after planResendMs, not only on change.
      await waitFor(() => posts.filter((p) => p.url === "/api/ingest/plan").length >= 2);
      const second = JSON.parse(posts.filter((p) => p.url === "/api/ingest/plan")[1]!.body);
      expect(second.items.map((i: { source: string }) => i.source)).toContain("codex-rate-limits");
      expect(JSON.stringify(posts)).not.toContain("acc-1");
    } finally {
      ac.abort();
      await done;
      server.close();
    }
  });

  it("tells the dashboard when the Codex login has expired, next to Claude's problems", async () => {
    const posts: { url: string; body: string }[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        posts.push({ url: req.url ?? "", body });
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ rows: 1, items: 1, team: "T" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const root = mkdtempSync(join(tmpdir(), "lc-agent-codexplan-"));
    const claude = join(root, ".claude");
    mkdirSync(join(claude, "projects", "p"), { recursive: true });
    writeFileSync(join(claude, "projects", "p", "s.jsonl"), line("a", 100));
    // A Codex CLI login (a valid JWT far in the future) and a Codex log with a stale rate_limits object.
    const mkToken = (exp: number) =>
      `${Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")}.${Buffer.from(JSON.stringify({ exp, "https://api.openai.com/auth": { chatgpt_account_id: "acc-1" } })).toString("base64url")}.sig`;
    const sessions = join(root, ".codex", "sessions", "2026");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(root, ".codex", "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: mkToken(Math.floor(Date.now() / 1000) - 3600), account_id: "acc-1" } }));
    const logRl = { primary: { used_percent: 99, window_minutes: 300, resets_at: 1_900_000_000 } };
    writeFileSync(join(sessions, "r.jsonl"), JSON.stringify({ type: "event_msg", timestamp: new Date().toISOString(), payload: { type: "token_count", info: null, rate_limits: logRl } }) + "\n");
    const wham = { plan_type: "plus", rate_limit: { primary_window: { used_percent: 42, limit_window_seconds: 18000, reset_at: 1765720000 }, secondary_window: { used_percent: 12, limit_window_seconds: 604800, reset_at: 1766200000 } } };
    let codexAsked = 0;
    const fakeFetch = (async (u: string) => {
      if (String(u).includes("chatgpt.com")) {
        codexAsked++;
        return new Response(JSON.stringify(wham), { status: 200 });
      }
      return new Response(JSON.stringify({ five_hour: { utilization: 5, resets_at: "2026-12-07T20:00:00Z" } }), { status: 200 });
    }) as unknown as typeof fetch;
    const ac = new AbortController();
    const env = { ...quietEnv(root), PUFFINWATCH_CLAUDE_DIRS: claude, CODEX_HOME: join(root, ".codex"), PUFFINWATCH_NO_CURSOR: "1", PUFFINWATCH_NO_WINDSURF_PLAN: "1", PUFFINWATCH_NO_GH: "1", HOME: root, XDG_CONFIG_HOME: root };
    const done = runAgent(
      { server: url, token: "lc_t", team: "T", member: "m", device: "d" },
      { env, quietMs: 50, maxWaitMs: 200, log: () => {}, signal: ac.signal, fetch: fakeFetch, planEveryMs: 3_600_000, codexEveryMs: 0, planResendMs: 0 },
    );
    try {
      await waitFor(() => posts.some((p) => p.url === "/api/ingest/plan" && p.body.includes("login-expired")));
      const up = JSON.parse(posts.find((p) => p.url === "/api/ingest/plan" && p.body.includes("login-expired"))!.body);
      expect(up.problems).toContainEqual({ source: "codex-rate-limits", account: "default", reason: "login-expired" });
      expect(up.problemSources).toEqual(["claude-oauth-usage", "codex-rate-limits"]);
      expect(codexAsked).toBe(0); // no live login: ChatGPT is never asked
    } finally {
      ac.abort();
      await done;
      server.close();
    }
  });

  it("reports a changed Codex answer to the server once, cleaned, not on every round", async () => {
    const posts: { url: string; body: string }[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        posts.push({ url: req.url ?? "", body });
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ rows: 1, items: 1, team: "T" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const root = mkdtempSync(join(tmpdir(), "lc-agent-codexplan-"));
    const claude = join(root, ".claude");
    mkdirSync(join(claude, "projects", "p"), { recursive: true });
    writeFileSync(join(claude, "projects", "p", "s.jsonl"), line("a", 100));
    // A Codex CLI login (a valid JWT far in the future) and a Codex log with a stale rate_limits object.
    const mkToken = (exp: number) =>
      `${Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")}.${Buffer.from(JSON.stringify({ exp, "https://api.openai.com/auth": { chatgpt_account_id: "acc-1" } })).toString("base64url")}.sig`;
    const sessions = join(root, ".codex", "sessions", "2026");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(root, ".codex", "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: mkToken(Math.floor(Date.now() / 1000) + 3600), account_id: "acc-1" } }));
    const logRl = { primary: { used_percent: 99, window_minutes: 300, resets_at: 1_900_000_000 } };
    writeFileSync(join(sessions, "r.jsonl"), JSON.stringify({ type: "event_msg", timestamp: new Date().toISOString(), payload: { type: "token_count", info: null, rate_limits: logRl } }) + "\n");
    let codexAsked = 0;
    const fakeFetch = (async (u: string) => {
      if (String(u).includes("chatgpt.com")) {
        codexAsked++;
        return new Response(JSON.stringify({ detail: "Not Found", email: "alice@example.com" }), { status: 404, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ five_hour: { utilization: 5, resets_at: "2026-12-07T20:00:00Z" } }), { status: 200 });
    }) as unknown as typeof fetch;
    const ac = new AbortController();
    const env = { ...quietEnv(root), PUFFINWATCH_CLAUDE_DIRS: claude, CODEX_HOME: join(root, ".codex"), PUFFINWATCH_NO_CURSOR: "1", PUFFINWATCH_NO_WINDSURF_PLAN: "1", PUFFINWATCH_NO_GH: "1", PUFFINWATCH_NO_RENEW: "1", HOME: root, XDG_CONFIG_HOME: root };
    const done = runAgent(
      { server: url, token: "lc_t", team: "T", member: "m", device: "d" },
      { env, quietMs: 50, maxWaitMs: 200, log: () => {}, signal: ac.signal, fetch: fakeFetch, planEveryMs: 0, codexEveryMs: 0, planResendMs: 0, copilotEveryMs: 40 },
    );
    try {
      const plans = () => posts.filter((p) => p.url === "/api/ingest/plan").map((p) => JSON.parse(p.body));
      await waitFor(() => codexAsked >= 3 && plans().length >= 2);
      const withFailures = plans().filter((u) => u.failures);
      expect(withFailures).toHaveLength(1);
      expect(withFailures[0].failures).toEqual([{ source: "codex-rate-limits", account: "default", kind: "http", status: 404, contentType: "application/json", body: { detail: "<text, 9 chars>", email: "<hidden>" } }]);
      expect(JSON.stringify(posts)).not.toContain("alice@");
    } finally {
      ac.abort();
      await done;
      server.close();
    }
  });

  it("never re-sends older Codex log numbers after ChatGPT answered, in rounds where ChatGPT is not asked", async () => {
    const posts: { url: string; body: string }[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        posts.push({ url: req.url ?? "", body });
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ rows: 1, items: 1, team: "T" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const root = mkdtempSync(join(tmpdir(), "lc-agent-codexplan-"));
    const claude = join(root, ".claude");
    mkdirSync(join(claude, "projects", "p"), { recursive: true });
    writeFileSync(join(claude, "projects", "p", "s.jsonl"), line("a", 100));
    // A Codex CLI login (a valid JWT far in the future) and a Codex log with a stale rate_limits object.
    const mkToken = (exp: number) =>
      `${Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")}.${Buffer.from(JSON.stringify({ exp, "https://api.openai.com/auth": { chatgpt_account_id: "acc-1" } })).toString("base64url")}.sig`;
    const sessions = join(root, ".codex", "sessions", "2026");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(root, ".codex", "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: mkToken(Math.floor(Date.now() / 1000) + 3600), account_id: "acc-1" } }));
    const logRl = { primary: { used_percent: 99, window_minutes: 300, resets_at: 1_900_000_000 } };
    writeFileSync(join(sessions, "r.jsonl"), JSON.stringify({ type: "event_msg", timestamp: new Date(Date.now() - 86_400_000).toISOString(), payload: { type: "token_count", info: null, rate_limits: logRl } }) + "\n");
    const wham = { plan_type: "plus", rate_limit: { primary_window: { used_percent: 42, limit_window_seconds: 18000, reset_at: 1765720000 }, secondary_window: { used_percent: 12, limit_window_seconds: 604800, reset_at: 1766200000 } } };
    let codexAsked = 0;
    const fakeFetch = (async (u: string) => {
      if (String(u).includes("chatgpt.com")) {
        codexAsked++;
        return new Response(JSON.stringify(wham), { status: 200 });
      }
      return new Response(JSON.stringify({ five_hour: { utilization: 5, resets_at: "2026-12-07T20:00:00Z" } }), { status: 200 });
    }) as unknown as typeof fetch;
    const ac = new AbortController();
    const env = { ...quietEnv(root), PUFFINWATCH_CLAUDE_DIRS: claude, CODEX_HOME: join(root, ".codex"), PUFFINWATCH_NO_CURSOR: "1", PUFFINWATCH_NO_WINDSURF_PLAN: "1", PUFFINWATCH_NO_GH: "1", HOME: root, XDG_CONFIG_HOME: root };
    const done = runAgent(
      { server: url, token: "lc_t", team: "T", member: "m", device: "d" },
      { env, quietMs: 50, maxWaitMs: 200, log: () => {}, signal: ac.signal, fetch: fakeFetch, planEveryMs: 0, codexEveryMs: 3_600_000, planResendMs: 0 },
    );
    try {
      // Claude is asked every round (planEveryMs 0), ChatGPT only once (codexEveryMs 1 h): later rounds must not
      // fall back to the day-old log numbers.
      const planPosts = () => posts.filter((p) => p.url === "/api/ingest/plan").length;
      await waitFor(() => planPosts() >= 1);
      // New Claude lines = new upload rounds, each passing the day-old Codex log numbers to the plan check.
      for (const [i, n] of [[2, 2], [3, 3]] as const) {
        appendFileSync(join(claude, "projects", "p", "s.jsonl"), line(`b${i}`, 100 * i));
        await waitFor(() => planPosts() >= n);
      }
      expect(codexAsked).toBe(1);
      const plans = posts.filter((p) => p.url === "/api/ingest/plan").map((p) => JSON.stringify(JSON.parse(p.body).items));
      expect(plans[0]).toContain("limit_window_seconds");
      for (const p of plans) expect(p).not.toContain('"used_percent":99');
    } finally {
      ac.abort();
      await done;
      server.close();
    }
  });

  it("keeps trying plan uploads after a 404 (a deploy or proxy page), instead of stopping until a restart", async () => {
    const posts: string[] = [];
    let notFound = 1;
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/api/ingest/plan" && notFound > 0) {
          notFound--;
          res.statusCode = 404;
          res.end("{}");
          return;
        }
        if (req.url === "/api/ingest/plan") posts.push(body);
        res.end(JSON.stringify({ rows: 1, items: 1, team: "T" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const root = mkdtempSync(join(tmpdir(), "lc-agent-404-"));
    const claude = join(root, ".claude");
    mkdirSync(join(claude, "projects", "p"), { recursive: true });
    writeFileSync(join(claude, "projects", "p", "s.jsonl"), line("a", 100));
    writeFileSync(join(claude, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "sk-ant-oat-X", expiresAt: Date.now() + 3_600_000 } }));
    const fakeFetch = (async () => new Response(JSON.stringify({ five_hour: { utilization: 5, resets_at: "2026-12-07T20:00:00Z" } }), { status: 200 })) as unknown as typeof fetch;
    const ac = new AbortController();
    const env = { ...quietEnv(root), PUFFINWATCH_CLAUDE_DIRS: claude, CODEX_HOME: join(root, ".codex"), PUFFINWATCH_NO_CURSOR: "1", PUFFINWATCH_NO_WINDSURF_PLAN: "1", PUFFINWATCH_NO_GH: "1", HOME: root, XDG_CONFIG_HOME: root };
    const done = runAgent(
      { server: url, token: "lc_t", team: "T", member: "m", device: "d" },
      { env, quietMs: 50, maxWaitMs: 200, log: () => {}, signal: ac.signal, fetch: fakeFetch, planEveryMs: 0, notFoundRetryMs: 0 },
    );
    try {
      setTimeout(() => appendFileSync(join(claude, "projects", "p", "s.jsonl"), line("b", 50)), 300);
      await waitFor(() => posts.length >= 1);
      expect(JSON.parse(posts[0]!).items.map((i: { source: string }) => i.source)).toContain("claude-oauth-usage");
    } finally {
      ac.abort();
      await done;
      server.close();
    }
  });

  it("asks Claude again soon after a new login is saved, and keeps reporting an unchanged problem", async () => {
    const posts: { items: { source: string }[]; problems?: { reason: string }[] }[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (req.url === "/api/ingest/plan") posts.push(JSON.parse(body));
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ rows: 1, items: 1, team: "T" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const root = mkdtempSync(join(tmpdir(), "lc-agent-relogin-"));
    const claude = join(root, ".claude");
    mkdirSync(join(claude, "projects", "p"), { recursive: true });
    writeFileSync(join(claude, "projects", "p", "s.jsonl"), line("a", 100));
    const creds = (token: string, expiresAt: number) => JSON.stringify({ claudeAiOauth: { accessToken: token, expiresAt } });
    writeFileSync(join(claude, ".credentials.json"), creds("sk-ant-oat-OLD", Date.now() - 3_600_000));
    const fakeFetch = (async (_u: string, init?: RequestInit) => {
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      return auth.includes("NEW")
        ? new Response(JSON.stringify({ five_hour: { utilization: 5, resets_at: "2026-12-07T20:00:00Z" } }), { status: 200 })
        : new Response("{}", { status: 401 });
    }) as unknown as typeof fetch;
    const ac = new AbortController();
    const env = { ...quietEnv(root), PUFFINWATCH_CLAUDE_DIRS: claude, CODEX_HOME: join(root, ".codex"), PUFFINWATCH_NO_CURSOR: "1", PUFFINWATCH_NO_WINDSURF_PLAN: "1", PUFFINWATCH_NO_GH: "1", PUFFINWATCH_NO_RENEW: "1", HOME: root, XDG_CONFIG_HOME: root };
    // planEveryMs is long: only the saved login can make it ask Claude again.
    const done = runAgent(
      { server: url, token: "lc_t", team: "T", member: "m", device: "d" },
      { env, quietMs: 50, maxWaitMs: 200, log: () => {}, signal: ac.signal, fetch: fakeFetch, planEveryMs: 3_600_000, loginSettleMs: 50 },
    );
    try {
      await waitFor(() => posts.length >= 1);
      expect(posts[0]!.problems?.[0]?.reason).toBe("login-expired");
      // The login watcher starts just after the first upload; on a busy machine a single write can land
      // before it exists. Re-save the login until the agent reacts (real logins are also re-saved often).
      let saves = 0;
      await waitFor(() => {
        if (saves++ % 20 === 0) writeFileSync(join(claude, ".credentials.json"), creds("sk-ant-oat-NEW", Date.now() + 3_600_000));
        return posts.some((p) => p.items.some((i) => i.source === "claude-oauth-usage"));
      });
      expect(posts.at(-1)!.problems).toEqual([]);
    } finally {
      ac.abort();
      await done;
      server.close();
    }
  });

  it("stops uploading and idles once the server says the login was removed (401), instead of retrying", async () => {
    const posts: string[] = [];
    const server = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        posts.push(req.url ?? "");
        res.setHeader("content-type", "application/json");
        res.statusCode = 401;
        res.end("{}");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const root = mkdtempSync(join(tmpdir(), "lc-agent-401-"));
    const claude = join(root, ".claude");
    mkdirSync(join(claude, "projects", "p"), { recursive: true });
    writeFileSync(join(claude, "projects", "p", "s.jsonl"), line("a", 100));
    const statusFile = join(root, "status.json");
    const logs: string[] = [];
    const ac = new AbortController();
    const env = { ...quietEnv(root), PUFFINWATCH_CLAUDE_DIRS: claude, CODEX_HOME: join(root, ".codex"), PUFFINWATCH_NO_CURSOR: "1", PUFFINWATCH_NO_WINDSURF_PLAN: "1", PUFFINWATCH_NO_GH: "1" };
    const done = runAgent(
      { server: url, token: "lc_t", team: "T", member: "m", device: "d" },
      { env, quietMs: 50, maxWaitMs: 200, log: (s) => logs.push(s), signal: ac.signal, statusFile },
    );
    try {
      await waitFor(() => logs.some((l) => l.includes("removed from the team")));
      expect(posts).toEqual(["/api/ingest"]); // one upload, then no retry
      const readStatus = () => {
        try {
          return JSON.parse(readFileSync(statusFile, "utf8")) as { state: string; message: string };
        } catch {
          return null; // not written yet
        }
      };
      await waitFor(() => readStatus()?.state === "unlinked");
      const status = readStatus()!;
      expect(status.state).toBe("unlinked");
      expect(status.message).toContain("removed from the team");
      await new Promise((r) => setTimeout(r, 300)); // no 60s retry, no plan retry
      expect(posts).toEqual(["/api/ingest"]);
      expect(logs.filter((l) => l.includes("removed from the team"))).toHaveLength(1); // one clear line
    } finally {
      ac.abort();
      await done;
      server.close();
    }
  });

  it("asks Copilot on every timer tick, even when the Claude fetch takes a while", async () => {
    let copilotAsks = 0;
    const server = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ rows: 1, items: 1, team: "T" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const root = mkdtempSync(join(tmpdir(), "lc-agent-copilot-drift-"));
    const claude = join(root, ".claude");
    mkdirSync(join(claude, "projects", "p"), { recursive: true });
    writeFileSync(join(claude, "projects", "p", "s.jsonl"), line("a", 100));
    writeFileSync(join(claude, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "sk-ant-oat-X", expiresAt: Date.now() + 3_600_000 } }));
    const fakeFetch = (async (u: string) => {
      if (String(u).startsWith("https://api.github.com/")) {
        copilotAsks++;
        return new Response(JSON.stringify({ copilot_plan: "individual_pro" }), { status: 200 });
      }
      await new Promise((r) => setTimeout(r, 25)); // Claude's answer is slow
      return new Response(JSON.stringify({ five_hour: { utilization: 5, resets_at: "2026-12-07T20:00:00Z" } }), { status: 200 });
    }) as unknown as typeof fetch;
    const ac = new AbortController();
    const env = { ...quietEnv(root), PUFFINWATCH_CLAUDE_DIRS: claude, CODEX_HOME: join(root, ".codex"), PUFFINWATCH_NO_CURSOR: "1", PUFFINWATCH_NO_WINDSURF_PLAN: "1", PUFFINWATCH_GITHUB_TOKEN: "gho_SECRETGH", HOME: root, XDG_CONFIG_HOME: root };
    const done = runAgent(
      { server: url, token: "lc_t", team: "T", member: "m", device: "d" },
      // quietMs long enough that the one-off catch-up sync doesn't overlap the timer ticks we measure.
      { env, quietMs: 2000, maxWaitMs: 5000, log: () => {}, signal: ac.signal, fetch: fakeFetch, planEveryMs: 0, copilotEveryMs: 60, planResendMs: 0 },
    );
    try {
      await waitFor(() => copilotAsks >= 4);
      const after = copilotAsks;
      await new Promise((r) => setTimeout(r, 1200)); // ~20 more 60ms ticks
      // Every tick asks Copilot; the old code asked every other tick (~10 of 20). Room for a busy test machine.
      expect(copilotAsks - after).toBeGreaterThanOrEqual(14);
    } finally {
      ac.abort();
      await done;
      server.close();
    }
  });

  it("builds service files that start the agent with a log file", () => {
    expect(systemdUnit(["/usr/bin/node", "/x/index.js"], "/h/.puffinwatch/agent.log")).toContain('ExecStart="/usr/bin/node" "/x/index.js" agent --log');
    expect(windowsLauncher(["C:\\node.exe", "C:\\lc\\index.js"], "C:\\log.txt")).toContain('""C:\\node.exe"" ""C:\\lc\\index.js"" agent --log ""C:\\log.txt""", 0, False');
    const plist = launchdPlist(["/Users/a/.puffinwatch/bin/puffinwatch"], "/Users/a/.puffinwatch/agent.log");
    expect(plist).toContain("<string>/Users/a/.puffinwatch/bin/puffinwatch</string>\n    <string>agent</string>\n    <string>--log</string>");
    expect(plist).toContain("<key>KeepAlive</key>");
  });

  it("puts the Windows fallback launcher in the user's Startup folder", () => {
    expect(windowsStartupFile({ APPDATA: "/u/AppData/Roaming" }, "/u")).toBe(
      join("/u/AppData/Roaming", "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "PuffinWatch agent.vbs"),
    );
    expect(windowsStartupFile({}, "/u")).toContain(join("AppData", "Roaming", "Microsoft"));
  });

  it("starts a standalone binary directly, and Node with its script otherwise", () => {
    expect(isStandalone("/$bunfs/root/puffinwatch")).toBe(true);
    expect(isStandalone("B:\\~BUN\\root\\puffinwatch.exe")).toBe(true);
    expect(isStandalone("/home/a/puffinwatch/apps/cli/dist/index.js")).toBe(false);
    expect(selfCommand("/home/a/.puffinwatch/bin/puffinwatch", "/$bunfs/root/puffinwatch")).toEqual(["/home/a/.puffinwatch/bin/puffinwatch"]);
    expect(selfCommand("C:\\node.exe", "C:\\lc\\dist\\index.js")).toEqual(["C:\\node.exe", "C:\\lc\\dist\\index.js"]);
    expect(systemdUnit(["/h/.puffinwatch/bin/puffinwatch"], "/h/l.log")).toContain('ExecStart="/h/.puffinwatch/bin/puffinwatch" agent --log "/h/l.log"');
  });

  it("adds no Antigravity plan item or log line when agy isn't installed", async () => {
    const posts: string[] = [];
    const logs: string[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        if (req.url === "/api/ingest/plan") posts.push(body);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ rows: 1, items: 1, team: "T" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const root = mkdtempSync(join(tmpdir(), "lc-agent-agy-"));
    const claude = join(root, ".claude");
    mkdirSync(join(claude, "projects", "p"), { recursive: true });
    writeFileSync(join(claude, "projects", "p", "s.jsonl"), line("a", 100));
    const oldHome = process.env.HOME;
    process.env.HOME = root; // homedir() reads HOME on Linux: no agy under this home
    const ac = new AbortController();
    const env = {
      ...quietEnv(root),
      PUFFINWATCH_CLAUDE_DIRS: claude,
      CODEX_HOME: join(root, ".codex"),
      PUFFINWATCH_NO_GH: "1",
      PUFFINWATCH_NO_CURSOR: "1",
      PUFFINWATCH_NO_WINDSURF_PLAN: "1",
      HOME: root,
    };
    const done = runAgent(
      { server: url, token: "lc_t", team: "T", member: "m", device: "d" },
      { env, quietMs: 50, maxWaitMs: 200, log: (s) => logs.push(s), signal: ac.signal, planEveryMs: 3_600_000 },
    );
    try {
      await waitFor(() => posts.length >= 1);
      await new Promise((r) => setTimeout(r, 300));
      for (const p of posts) {
        const b = JSON.parse(p);
        expect((b.items ?? []).map((i: { source: string }) => i.source)).not.toContain("antigravity-usage");
      }
      expect(logs.join("\n")).not.toContain("Antigravity");
    } finally {
      if (oldHome === undefined) delete process.env.HOME;
      else process.env.HOME = oldHome;
      ac.abort();
      await done;
      server.close();
    }
  });

});

async function waitFor(cond: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}
