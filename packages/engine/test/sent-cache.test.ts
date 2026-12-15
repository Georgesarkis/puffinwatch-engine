import { expect, it } from "vitest";
import { sentCache } from "../src/application/sent-cache.js";

it("remembers accepted plans and resends only when due", () => {
  const cache = sentCache(1_000);
  const item = { source: "claude-oauth-usage" as const, account: "default", capturedAt: "2026-12-15T00:00:00Z", body: { used: 1 } };
  expect(cache.planDue(item, 100, false)).toBe(true);
  cache.sentPlans([item], 100);
  expect(cache.planChanged(item)).toBe(false);
  expect(cache.planDue(item, 999, false)).toBe(false);
  expect(cache.planDue(item, 1_000, false)).toBe(true);
  expect(cache.planDue(item, 5_000, true)).toBe(false);
  expect(cache.planChanged({ ...item, body: { used: 2 } })).toBe(true);
});
