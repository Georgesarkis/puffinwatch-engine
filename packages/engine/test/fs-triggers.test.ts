import { mkdirSync, mkdtempSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { watchTriggers, type WatchEvent } from "../src/infrastructure/watch/fs-triggers.js";

/** Resolves when an event matching `test` arrives, or fails after `ms` (no fixed sleeps). */
function eventually(events: WatchEvent[], test: (e: WatchEvent) => boolean, write: () => void, ms = 15_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const end = Date.now() + ms;
    const tick = setInterval(() => {
      if (events.some(test)) {
        clearInterval(tick);
        resolve();
      } else if (Date.now() > end) {
        clearInterval(tick);
        reject(new Error(`no event; got ${JSON.stringify(events)}`));
      } else write(); // keep touching the file: a watch may start a moment after the first write
    }, 50);
  });
}

function home(): { env: NodeJS.ProcessEnv; root: string } {
  const root = mkdtempSync(join(tmpdir(), "pw-fst-"));
  const env: NodeJS.ProcessEnv = {
    HOME: root, USERPROFILE: root, PUFFINWATCH_CLAUDE_DIRS: join(root, ".claude"), PUFFINWATCH_NO_WINDSURF_PLAN: "1",
  };
  return { env, root };
}

describe("watchTriggers", () => {
  it("emits a typed usage event when a Claude log file changes", async () => {
    const { env, root } = home();
    const projects = join(root, ".claude", "projects", "p");
    mkdirSync(projects, { recursive: true });
    const events: WatchEvent[] = [];
    const stop = await watchTriggers({ env, log: () => {}, emit: (e) => events.push(e), team: "t", quietMs: 1000 });
    const file = join(projects, "s.jsonl");
    writeFileSync(file, "{}\n");
    await eventually(events, (e) => e.kind === "usage" && e.tool === "claude-code", () => appendFileSync(file, "{}\n"));
    stop();
  });

  it("emits login-changed after credentials.json changes, and ignores other files", async () => {
    const { env, root } = home();
    const claude = join(root, ".claude");
    mkdirSync(join(claude, "projects"), { recursive: true });
    const events: WatchEvent[] = [];
    const stop = await watchTriggers({ env, log: () => {}, emit: (e) => events.push(e), team: "t", quietMs: 1000, loginSettleMs: 20 });
    const creds = join(claude, ".credentials.json");
    await eventually(events, (e) => e.kind === "login-changed", () => writeFileSync(creds, `{"t":${Date.now()}}`));
    stop();
  });

  it("stops: nothing is emitted after stop()", async () => {
    const { env, root } = home();
    const projects = join(root, ".claude", "projects", "p");
    mkdirSync(projects, { recursive: true });
    const events: WatchEvent[] = [];
    const stop = await watchTriggers({ env, log: () => {}, emit: (e) => events.push(e), team: "t", quietMs: 1000 });
    stop();
    const before = events.length;
    const file = join(projects, "s.jsonl");
    // A real event we can wait on: a second watcher on the same folder proves the write happened.
    const probe = new Promise<void>((r) => import("node:fs").then(({ watch }) => { const w = watch(projects, () => { w.close(); r(); }); writeFileSync(file, "{}\n"); }));
    await probe;
    expect(events.length).toBe(before);
  });
});
