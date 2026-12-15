import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderExport } from "../src/cli/commands.js";
import { claudeCodeDirs, claudeCodeLogins, loadClaudeCode, parseClaudeLine } from "@puffinwatch/engine/infrastructure/tools/parsers/claude-code.js";
import { codexDirs, loadCodex, parseCodexLines } from "@puffinwatch/engine/infrastructure/tools/parsers/codex.js";
import { devinDirs, loadDevin } from "@puffinwatch/engine/infrastructure/tools/parsers/devin.js";
import { geminiDirs, geminiMessages, loadGemini, parseGeminiMessage } from "@puffinwatch/engine/infrastructure/tools/parsers/gemini.js";

const claudeLine = (id: string, ts: string, extra: Record<string, unknown> = {}) => ({
  type: "assistant",
  timestamp: ts,
  requestId: `req_${id}`,
  sessionId: "s1",
  cwd: "/secret/project",
  message: {
    id: `msg_${id}`,
    model: "claude-opus-5-5",
    content: [{ type: "text", text: "SECRET PROMPT CONTENT" }],
    usage: { input_tokens: 10, output_tokens: 20, cache_creation_input_tokens: 30, cache_read_input_tokens: 40 },
  },
  ...extra,
});

describe("Claude Code parser", () => {
  it("tags events with the login", async () => {
    const root = mkdtempSync(join(tmpdir(), "pw-login-"));
    const dir = join(root, "projects");
    mkdirSync(join(dir, "-p"), { recursive: true });
    writeFileSync(join(dir, "-p", "one.jsonl"), JSON.stringify(claudeLine("a", "2026-12-07T08:00:00Z")));
    const tagged = await loadClaudeCode([{ dir, account: "work" }]);
    expect(tagged.events).toHaveLength(1);
    expect(tagged.events[0]!.account).toBe("work");
    const plain = await loadClaudeCode([dir]);
    expect(plain.events).toHaveLength(1);
    expect("account" in plain.events[0]!).toBe(false);
  });

  it("names each login folder", async () => {
    const home = mkdtempSync(join(tmpdir(), "pw-home-"));
    mkdirSync(join(home, ".claude", "projects"), { recursive: true });
    mkdirSync(join(home, ".claude-work", "projects"), { recursive: true });
    expect((await claudeCodeLogins({}, home)).sort((a, b) => a.account.localeCompare(b.account))).toEqual([
      { account: "default", dir: join(home, ".claude", "projects") },
      { account: "work", dir: join(home, ".claude-work", "projects") },
    ]);
  });
  it("reads model, time and token counts", () => {
    const p = parseClaudeLine(claudeLine("a", "2026-12-07T08:00:00Z"));
    expect(p?.event).toMatchObject({
      tool: "claude-code",
      model: "claude-opus-5-5",
      inputTokens: 10,
      outputTokens: 20,
      cacheWriteTokens: 30,
      cacheReadTokens: 40,
    });
    expect(p?.key).toBe("msg_a:req_a");
  });

  it("skips user lines, synthetic messages and junk", () => {
    expect(parseClaudeLine({ type: "user", message: { role: "user", content: "hi" } })).toBeNull();
    const synthetic = claudeLine("b", "2026-12-07T08:00:00Z");
    (synthetic.message as { model: string }).model = "<synthetic>";
    expect(parseClaudeLine(synthetic)).toBeNull();
    expect(parseClaudeLine("not an object")).toBeNull();
  });

  it("finds logs under CLAUDE_CONFIG_DIR, dedupes repeats and ignores bad lines", async () => {
    const root = mkdtempSync(join(tmpdir(), "lc-cc-"));
    const proj = join(root, "projects", "-home-me-app");
    mkdirSync(proj, { recursive: true });
    const a = claudeLine("a", "2026-12-07T08:00:00Z");
    writeFileSync(join(proj, "one.jsonl"), [JSON.stringify(a), "{broken", ""].join("\n"));
    // A resumed session logs the same response again.
    writeFileSync(join(proj, "two.jsonl"), [JSON.stringify(a), JSON.stringify(claudeLine("c", "2026-12-07T09:00:00Z"))].join("\n"));

    const dirs = await claudeCodeDirs({ CLAUDE_CONFIG_DIR: root }, mkdtempSync(join(tmpdir(), "lc-empty-home-")));
    expect(dirs).toEqual([join(root, "projects")]);
    const { events } = await loadClaudeCode(dirs);
    expect(events).toHaveLength(2);
  });

  it("never puts prompt text or paths in the export", async () => {
    const p = parseClaudeLine(claudeLine("a", "2026-12-07T08:00:00Z"));
    const out = renderExport([p!.event]);
    expect(out).not.toContain("SECRET");
    expect(out).not.toContain("/secret/project");
  });
});

const codexLines = [
  { timestamp: "2026-12-07T08:00:00Z", type: "session_meta", payload: { id: "x", cwd: "/secret" } },
  { timestamp: "2026-12-07T08:00:01Z", type: "turn_context", payload: { model: "gpt-6.2-sol" } },
  {
    timestamp: "2026-12-07T08:00:05Z",
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        total_token_usage: { input_tokens: 1000, cached_input_tokens: 600, output_tokens: 200, reasoning_output_tokens: 50 },
        last_token_usage: { input_tokens: 1000, cached_input_tokens: 600, output_tokens: 200, reasoning_output_tokens: 50 },
      },
    },
  },
  // Repeated count with no new work.
  {
    timestamp: "2026-12-07T08:00:06Z",
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        total_token_usage: { input_tokens: 1000, cached_input_tokens: 600, output_tokens: 200, reasoning_output_tokens: 50 },
        last_token_usage: { input_tokens: 1000, cached_input_tokens: 600, output_tokens: 200, reasoning_output_tokens: 50 },
      },
    },
  },
  { timestamp: "2026-12-07T08:01:00Z", type: "event_msg", payload: { type: "token_count", info: null } },
  // Older format without last_token_usage: use the difference in totals.
  {
    timestamp: "2026-12-07T08:02:00Z",
    type: "event_msg",
    payload: {
      type: "token_count",
      info: { total_token_usage: { input_tokens: 3000, cached_input_tokens: 1600, output_tokens: 500, reasoning_output_tokens: 50 } },
    },
  },
];

describe("Codex parser", () => {
  it("reads per-turn counts and splits cached input", () => {
    const events = parseCodexLines(codexLines);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      tool: "codex",
      model: "gpt-6.2-sol",
      inputTokens: 400,
      cacheReadTokens: 600,
      outputTokens: 200,
      reasoningTokens: 50,
    });
    expect(events[1]).toMatchObject({ inputTokens: 1000, cacheReadTokens: 1000, outputTokens: 300 });
  });

  it("finds rollouts under CODEX_HOME/sessions", async () => {
    const root = mkdtempSync(join(tmpdir(), "lc-cx-"));
    const day = join(root, "sessions", "2026", "12", "07");
    mkdirSync(day, { recursive: true });
    writeFileSync(join(day, "rollout-1.jsonl"), codexLines.map((l) => JSON.stringify(l)).join("\n"));
    const dirs = await codexDirs({ CODEX_HOME: root });
    expect((await loadCodex(dirs)).events).toHaveLength(2);
  });

  it("finds nothing when the folder is missing", async () => {
    expect(await codexDirs({ CODEX_HOME: "/nope/not/here" })).toEqual([]);
  });
});

const synthetic = (ts: string, text: string, extra: Record<string, unknown> = {}) => ({
  type: "assistant",
  timestamp: ts,
  message: { id: "x", model: "<synthetic>", content: [{ type: "text", text }], usage: { input_tokens: 0, output_tokens: 0 } },
  ...extra,
});

describe("Claude Code limit notices", () => {
  it("ignores repeated notices when loading", async () => {
    const root = mkdtempSync(join(tmpdir(), "lc-hit-"));
    const proj = join(root, "projects", "p");
    mkdirSync(proj, { recursive: true });
    const n = JSON.stringify(synthetic("2026-12-07T10:00:05Z", "Claude AI usage limit reached|1796641200"));
    writeFileSync(join(proj, "a.jsonl"), [n, n, JSON.stringify(claudeLine("z", "2026-12-07T09:00:00Z"))].join("\n"));
    const { events } = await loadClaudeCode([join(root, "projects")]);
    expect(events).toHaveLength(1);
  });
});

describe("tolerant log parsing", () => {
  it("reads numeric strings and usage moved to the top level, still never text", () => {
    const p = parseClaudeLine({ timestamp: "2026-12-07T08:00:00Z", model: "claude-opus-5-5", usage: { input_tokens: "7", output_tokens: 3 }, text: "SECRET" });
    expect(p?.event).toMatchObject({ model: "claude-opus-5-5", inputTokens: 7, outputTokens: 3 });
    expect(JSON.stringify(p)).not.toContain("SECRET");
  });
});

describe("Gemini CLI parser", () => {
  const msg = (id: string, ts: string, tokens?: Record<string, number>, model = "gemini-2.5-pro") => ({
    id,
    timestamp: ts,
    type: "gemini",
    content: "SECRET PROMPT CONTENT",
    model,
    ...(tokens ? { tokens } : {}),
  });
  const t = { input: 1000, output: 200, cached: 600, thoughts: 50, tool: 10, total: 1260 };

  it("reads model, time and token counts; cached comes out of input, thoughts go to output", () => {
    const e = parseGeminiMessage(msg("a", "2026-12-08T08:00:00Z", t));
    expect(e).toMatchObject({
      tool: "gemini-cli",
      model: "gemini-2.5-pro",
      inputTokens: 410,
      outputTokens: 250,
      cacheReadTokens: 600,
      cacheWriteTokens: 0,
      reasoningTokens: 50,
    });
    expect(parseGeminiMessage(msg("b", "2026-12-08T08:00:00Z"))).toBeNull();
  });

  it("reads old single-JSON sessions and new JSONL sessions, counting each message once", async () => {
    const home = mkdtempSync(join(tmpdir(), "lc-gm-"));
    const chats = join(home, ".gemini", "tmp", "abc123", "chats");
    mkdirSync(join(chats, "sub"), { recursive: true });
    writeFileSync(
      join(chats, "session-2026-12-08T08-00-aaaa.json"),
      JSON.stringify({
        sessionId: "s1",
        projectHash: "abc123",
        messages: [{ id: "u1", type: "user", content: "SECRET", timestamp: "2026-12-08T07:59:00Z" }, msg("a", "2026-12-08T08:00:00Z", t)],
      }),
    );
    // JSONL: the message is written first without tokens, then again with them; a rewind follows.
    writeFileSync(
      join(chats, "session-2026-12-08T09-00-bbbb.jsonl"),
      [
        JSON.stringify({ sessionId: "s2", projectHash: "abc123", startTime: "2026-12-08T09:00:00Z" }),
        JSON.stringify({ id: "u1", type: "user", content: "SECRET", timestamp: "2026-12-08T09:00:00Z" }),
        JSON.stringify(msg("b", "2026-12-08T09:00:01Z", undefined, "gemini-3.5-flash")),
        JSON.stringify(msg("b", "2026-12-08T09:00:01Z", { input: 100, output: 10, cached: 0, thoughts: 0, tool: 0, total: 110 }, "gemini-3.5-flash")),
        JSON.stringify({ $set: { lastUpdated: "2026-12-08T09:00:02Z" } }),
        JSON.stringify({ $rewindTo: "b" }),
        "{broken",
      ].join("\n"),
    );
    // Subagent chat one level deeper, and a resumed copy of s1 that must not double count.
    writeFileSync(
      join(chats, "sub", "s1-copy.jsonl"),
      [JSON.stringify({ sessionId: "s1" }), JSON.stringify(msg("a", "2026-12-08T08:00:00Z", t))].join("\n"),
    );
    // Not a chat: ignored.
    writeFileSync(join(home, ".gemini", "tmp", "abc123", "logs.json"), JSON.stringify([msg("z", "2026-12-08T08:00:00Z", t)]));

    const dirs = await geminiDirs({ GEMINI_CLI_HOME: home }, "/nonexistent");
    expect(dirs).toEqual([join(home, ".gemini", "tmp")]);
    const { events } = await loadGemini(dirs);
    expect(events.map((e) => [e.model, e.inputTokens, e.outputTokens]).sort()).toEqual([
      ["gemini-2.5-pro", 410, 250],
      ["gemini-3.5-flash", 100, 10],
    ]);
    const out = renderExport(events);
    expect(out).not.toContain("SECRET");
    expect(out).not.toContain("abc123");
    expect(out).toContain("gemini-cli");
  });

  it("keeps tokens when a later JSONL copy of a message has none", () => {
    const text = [JSON.stringify(msg("c", "2026-12-08T10:00:00Z", t)), JSON.stringify(msg("c", "2026-12-08T10:00:00Z"))].join("\n");
    const { messages } = geminiMessages(text);
    expect(messages).toHaveLength(1);
    expect(parseGeminiMessage(messages[0])?.outputTokens).toBe(250);
  });
});

describe("Devin CLI parser (Windsurf, beta)", () => {
  const node = (id: string, request: string, metrics: Record<string, number>, extra: Record<string, unknown> = {}, model = "claude-sonnet-5") => ({
    kind: "node",
    at: 1796716800,
    node: {
      id,
      message: {
        role: "assistant",
        content: "SECRET PROMPT CONTENT",
        title: "SECRET TITLE",
        working_directory: "/secret/project",
        metadata: { request_id: request, created_at: 1796716800, generation_model: model, num_tokens: 99, metrics, ...extra },
      },
    },
  });

  function session(lines: unknown[]): string {
    const home = mkdtempSync(join(tmpdir(), "pw-devin-"));
    const dir = join(home, "cli", "sessions", "s1");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "log.jsonl"), lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n");
    // meta.json holds the title and working directory: must never be read.
    writeFileSync(join(dir, "meta.json"), JSON.stringify({ title: "SECRET META TITLE", working_directory: "/secret/meta" }));
    return home;
  }

  it("counts model and the four token numbers, once per node and per request", async () => {
    const home = session([
      { kind: "other", content: "SECRET PROMPT CONTENT" },
      node("n1", "r1", { input_tokens: 100, output_tokens: 10, cache_read_tokens: 60, cache_creation_tokens: 5 }),
      // The same node again with final numbers: the last one wins.
      node("n1", "r1", { input_tokens: 200, output_tokens: 20, cache_read_tokens: 150, cache_creation_tokens: 5 }),
      // A different node sharing a request id: not counted twice.
      node("n2", "r1", { input_tokens: 200, output_tokens: 20, cache_read_tokens: 150, cache_creation_tokens: 5 }),
      node("n3", "r2", { input_tokens: 10, output_tokens: 1, cache_read_tokens: 40, cache_creation_tokens: 0 }, {}, "gpt-6.2-sol"),
      "{ partial line",
    ]);
    const dirs = await devinDirs({ PUFFINWATCH_DEVIN_DIR: home });
    expect(dirs).toEqual([join(home, "cli", "sessions")]);
    const { events } = await loadDevin(dirs);
    expect(events).toHaveLength(2);
    expect(events[0]).toEqual({
      tool: "windsurf",
      model: "claude-sonnet-5",
      timestamp: new Date(1796716800 * 1000),
      inputTokens: 50, // 200 - 150 cache reads
      outputTokens: 20,
      cacheWriteTokens: 5,
      cacheReadTokens: 150,
      reasoningTokens: 0,
    });
    expect(events[1]).toMatchObject({ model: "gpt-6.2-sol", inputTokens: 0, cacheReadTokens: 40 }); // clamped at 0
  });

  it("never lets content, titles or paths reach the output", async () => {
    const home = session([node("n1", "r1", { input_tokens: 100, output_tokens: 10, cache_read_tokens: 0, cache_creation_tokens: 0 })]);
    const { events } = await loadDevin(await devinDirs({ PUFFINWATCH_DEVIN_DIR: home }));
    const out = JSON.stringify(events) + renderExport(events);
    expect(out).not.toContain("SECRET");
    expect(out).not.toContain("/secret");
    expect(out).toContain("windsurf");
  });
});
