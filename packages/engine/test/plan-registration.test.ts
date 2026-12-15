import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { runAgent } from "../src/application/agent-loop.js";
import type { PlanSourceAdapter } from "../src/domain/ports.js";
import { agentDeps } from "../src/main.js";

const example: PlanSourceAdapter = {
  source: "copilot-user", name: "Example", reportsProblems: false,
  cadence: () => ({ everyMs: 1 }),
  read: async () => [{ ok: true, account: "example", at: new Date("2026-01-01"), body: { quota: 42 } }],
};

it("asks and uploads an adapter registered in the list", async () => {
  const uploads: unknown[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      if (req.url === "/api/ingest/plan") uploads.push(JSON.parse(body));
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ rows: 1, team: "T" }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const root = mkdtempSync(join(tmpdir(), "pw-adapter-"));
  const dir = (name: string) => { const path = join(root, name); mkdirSync(path); return path; };
  const env = {
    PUFFINWATCH_CLAUDE_DIRS: dir("claude"), CODEX_HOME: dir("codex"),
    PUFFINWATCH_OPENCODE_DIRS: dir("opencode"), PUFFINWATCH_ANTIGRAVITY_DIRS: dir("antigravity"),
    PUFFINWATCH_GEMINI_DIRS: dir("gemini"), PUFFINWATCH_DEVIN_DIR: dir("devin"),
    XDG_DATA_HOME: dir("data"), PUFFINWATCH_NO_KEYCHAIN: "1", PUFFINWATCH_NO_CURSOR: "1",
    PUFFINWATCH_NO_WINDSURF_PLAN: "1",
  };
  const controller = new AbortController();
  const done = runAgent({ ...agentDeps, planAdapters: [example] }, { server: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: "lc_t", team: "T", member: "m", device: "d" }, { env, signal: controller.signal, log: () => {} });
  try {
    for (let i = 0; i < 100 && !uploads.length; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(uploads).toContainEqual(expect.objectContaining({ items: [expect.objectContaining({ source: "copilot-user", account: "example", body: { quota: 42 } })] }));
  } finally {
    controller.abort();
    await done;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
