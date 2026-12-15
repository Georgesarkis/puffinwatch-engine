import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { parseAccountUpload, parsePlanUpload, parseTeamAccountUpload, parseUpload } from "@puffinwatch/protocol";
import { VENDOR_HOSTS } from "../src/infrastructure/egress/vendor-http.js";
import { runAgent } from "../src/main.js";

afterEach(() => vi.unstubAllGlobals());

const SERVER = "https://my-server.example.test";
const PARSERS: Record<string, (b: unknown) => { ok: boolean; payload?: unknown }> = {
  "/api/ingest": (b) => parseUpload(b),
  "/api/ingest/plan": (b) => parsePlanUpload(b),
  "/api/ingest/account": (b) => parseAccountUpload(b),
  "/api/ingest/team-account": (b) => parseTeamAccountUpload(b),
};

it("one agent round: every request goes to the server or a vendor host, and nothing extra is sent to the server", async () => {
  const root = mkdtempSync(join(tmpdir(), "pw-e2e-"));
  const dir = (name: string) => {
    const d = join(root, name);
    mkdirSync(d, { recursive: true });
    return d;
  };
  // Fixture logs: one Claude Code answer whose text must never leave, and a Claude login with a plan token.
  const claude = dir(".claude");
  const proj = dir(".claude/projects/some-private-project");
  writeFileSync(join(claude, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "tok_fixture" } }));
  writeFileSync(
    join(proj, "s.jsonl"),
    JSON.stringify({
      type: "assistant", timestamp: new Date().toISOString(), requestId: "r1", cwd: "/home/someone/private",
      message: { id: "m1", model: "claude-opus-5-5", content: [{ type: "text", text: "SECRET-PROMPT-TEXT" }], usage: { input_tokens: 5, output_tokens: 7 } },
    }) + "\n",
  );
  const env = {
    PUFFINWATCH_CLAUDE_DIRS: claude, CODEX_HOME: dir("codex"), PUFFINWATCH_OPENCODE_DIRS: dir("opencode"),
    PUFFINWATCH_ANTIGRAVITY_DIRS: dir("antigravity"), PUFFINWATCH_GEMINI_DIRS: dir("gemini"), PUFFINWATCH_DEVIN_DIR: dir("devin"),
    XDG_DATA_HOME: dir("data"), PUFFINWATCH_NO_KEYCHAIN: "1", PUFFINWATCH_NO_RENEW: "1", PUFFINWATCH_NO_GH: "1",
    PUFFINWATCH_NO_CURSOR: "1", PUFFINWATCH_NO_WINDSURF_PLAN: "1", PUFFINWATCH_NO_ANTIGRAVITY_PLAN: "1",
  };

  const seen: { host: string; path: string; body: unknown }[] = [];
  const fake = (async (input: unknown, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    seen.push({ host: url.hostname, path: url.pathname, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
    if (url.host === new URL(SERVER).host) return json({ rows: 1, team: "T" });
    // Claude's plan answer, with a person's email in it: it must be gone before it reaches the server.
    if (url.hostname === "api.anthropic.com") return json({ five_hour: { utilization: 10, resets_at: "2026-12-07T09:30:00Z" }, email: "someone@example.test" });
    return new Response("", { status: 404 });
  }) as typeof fetch;
  vi.stubGlobal("fetch", fake);

  const ac = new AbortController();
  const done = runAgent({ server: SERVER, token: "pw_fixture", team: "T", member: "m", device: "d" }, { env, quietMs: 50, maxWaitMs: 200, log: () => {}, signal: ac.signal });
  for (let i = 0; i < 200 && !(seen.some((r) => r.path === "/api/ingest") && seen.some((r) => r.path === "/api/ingest/plan")); i++) await new Promise((r) => setTimeout(r, 50));
  ac.abort();
  await done;

  const toServer = seen.filter((r) => r.host === new URL(SERVER).host);
  expect(toServer.some((r) => r.path === "/api/ingest")).toBe(true);
  expect(toServer.some((r) => r.path === "/api/ingest/plan")).toBe(true);
  for (const r of seen) expect(r.host === new URL(SERVER).hostname || VENDOR_HOSTS.includes(r.host), `unexpected host ${r.host}`).toBe(true);
  expect(seen.some((r) => r.host === "api.anthropic.com")).toBe(true);

  for (const r of toServer) {
    const parse = PARSERS[r.path];
    expect(parse, `no parser for ${r.path}`).toBeDefined();
    const parsed = parse!(r.body);
    expect(parsed.ok, r.path).toBe(true);
    // Parsing drops unknown keys; if it changes nothing, the engine sent nothing extra.
    expect(JSON.parse(JSON.stringify(parsed.payload)), r.path).toEqual(r.body);
  }
  const sent = JSON.stringify(toServer.map((r) => r.body));
  for (const secret of ["SECRET-PROMPT-TEXT", "some-private-project", "/home/someone", "someone@example", "tok_fixture", "pw_fixture"]) expect(sent).not.toContain(secret);
}, 30_000);
