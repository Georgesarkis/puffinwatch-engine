import { describe, expect, it } from "vitest";
import type { PlanSourceAdapter } from "../src/domain/ports.js";
import { planPolicy } from "../src/application/plan-policy.js";

const adapter: PlanSourceAdapter = {
  source: "windsurf-status", name: "Windsurf", disabledBy: "OFF",
  cadence: () => ({ everyMs: 300, afterEventMs: 60 }), reportsProblems: false,
  read: async () => [],
};

describe("plan policy with a fake clock", () => {
  it("backs off unreachable checks, caps, and resets on success", () => {
    const policy = planPolicy();
    const source = { ...adapter, cadence: () => ({ everyMs: 120_000 }) };
    const miss = { ok: false as const, account: "default", reason: "could not reach Claude usage service (TypeError)", problem: "unreachable" as const };
    let now = 120_000;
    for (const [index, interval] of [240_000, 480_000, 600_000, 600_000].entries()) {
      policy.asked(source.source, now);
      expect(policy.result(source, [miss])).toBe(index === 0 ? "started" : null);
      policy.markDirty(source.source);
      expect(policy.due([source], now + interval - 1, {}, {})).toEqual([]);
      now += interval;
      expect(policy.due([source], now, {}, {})).toEqual([source]);
    }
    policy.asked(source.source, now);
    expect(policy.result(source, [{ ok: true, account: "default", at: new Date(now), body: {} }])).toBe("ended");
    expect(policy.due([source], now + 120_000, {}, {})).toEqual([source]);
    expect(policy.result({ ...source, backoff: false }, [miss])).toBeNull();
  });
  it("uses normal and event intervals, clears dirty after a check, and respects the switch", () => {
    const policy = planPolicy();
    expect(policy.due([adapter], 299, {}, {})).toEqual([]);
    expect(policy.due([adapter], 300, {}, {})).toEqual([adapter]);
    policy.asked(adapter.source, 300);
    policy.markDirty(adapter.source);
    expect(policy.due([adapter], 359, {}, {})).toEqual([]);
    expect(policy.due([adapter], 360, {}, {})).toEqual([adapter]);
    expect(policy.due([adapter], 360, {}, { OFF: "1" })).toEqual([]);
    policy.asked(adapter.source, 360);
    expect(policy.due([adapter], 420, {}, {})).toEqual([]);
  });
});
