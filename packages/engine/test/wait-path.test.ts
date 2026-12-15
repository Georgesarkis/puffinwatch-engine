import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { waitForPath } from "../src/infrastructure/watch/wait-path.js";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await sleep(20);
  }
}

describe("waitForPath", () => {
  it("waits for a nested folder created after start and calls onAppear once", async () => {
    const root = mkdtempSync(join(tmpdir(), "pw-wait-"));
    mkdirSync(join(root, "a")); // nearest existing ancestor
    const target = join(root, "a", "b", "c");
    let calls = 0;
    const stop = waitForPath(target, () => calls++);
    await sleep(150); // let the watch on `a` start
    mkdirSync(join(root, "a", "b"), { recursive: true });
    await sleep(150);
    mkdirSync(join(root, "a", "b", "c"));
    await waitFor(() => calls === 1);
    await sleep(150); // nothing else must fire
    expect(calls).toBe(1);
    stop();
  });

  it("calls onAppear immediately when the target already exists, once", () => {
    const root = mkdtempSync(join(tmpdir(), "pw-wait-here-"));
    const target = join(root, "x");
    mkdirSync(target);
    let calls = 0;
    const stop = waitForPath(target, () => calls++);
    expect(calls).toBe(1);
    stop();
  });

  it("stop() closes the watch so nothing fires after the target appears later", async () => {
    const root = mkdtempSync(join(tmpdir(), "pw-wait-stop-"));
    mkdirSync(join(root, "a"));
    const target = join(root, "a", "b");
    let calls = 0;
    const stop = waitForPath(target, () => calls++);
    await sleep(100);
    stop();
    mkdirSync(target);
    await sleep(150);
    expect(calls).toBe(0);
  });
});
