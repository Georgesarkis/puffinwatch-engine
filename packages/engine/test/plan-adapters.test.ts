import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/infrastructure/tools/accounts.js", () => ({ discoverClaudeAccounts: vi.fn() }));
vi.mock("../src/infrastructure/plans/vendors/claude-plan.js", () => ({ fetchClaudePlanRaw: vi.fn() }));
vi.mock("../src/infrastructure/plans/vendors/copilot-plan.js", () => ({ fetchCopilotRaw: vi.fn() }));
vi.mock("../src/infrastructure/plans/vendors/windsurf-plan.js", () => ({ fetchWindsurfRaw: vi.fn() }));
vi.mock("../src/infrastructure/plans/vendors/codex-plan.js", () => ({ fetchCodexPlanRaw: vi.fn() }));
vi.mock("../src/infrastructure/plans/vendors/antigravity-plan.js", () => ({ fetchAntigravityRaw: vi.fn() }));

import { discoverClaudeAccounts } from "../src/infrastructure/tools/accounts.js";
import { fetchClaudePlanRaw } from "../src/infrastructure/plans/vendors/claude-plan.js";
import { fetchCopilotRaw } from "../src/infrastructure/plans/vendors/copilot-plan.js";
import { fetchWindsurfRaw } from "../src/infrastructure/plans/vendors/windsurf-plan.js";
import { fetchCodexPlanRaw } from "../src/infrastructure/plans/vendors/codex-plan.js";
import { fetchAntigravityRaw } from "../src/infrastructure/plans/vendors/antigravity-plan.js";
import { PLAN_ADAPTERS } from "../src/main.js";

const deps = { fetch: vi.fn() as unknown as typeof fetch, log: vi.fn() };
const reading = { ok: true as const, at: new Date("2026-01-01"), body: { quota: 42 }, plan: "pro" };

describe("plan adapters", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(discoverClaudeAccounts).mockResolvedValue([{ name: "work", root: "/fake" }]);
    vi.mocked(fetchClaudePlanRaw).mockResolvedValue(reading);
    vi.mocked(fetchCopilotRaw).mockResolvedValue(reading);
    vi.mocked(fetchWindsurfRaw).mockResolvedValue(reading);
    vi.mocked(fetchCodexPlanRaw).mockResolvedValue(reading);
    vi.mocked(fetchAntigravityRaw).mockResolvedValue(reading);
  });

  it.each(PLAN_ADAPTERS)("maps $name readings", async (adapter) => {
    const result = await adapter.read({}, deps);
    expect(result).toEqual([{ ...reading, account: adapter.name === "Claude" ? "work" : "default" }]);
  });

  it("reports a missing Claude login", async () => {
    vi.mocked(discoverClaudeAccounts).mockResolvedValue([]);
    expect(await PLAN_ADAPTERS[0]!.read({}, deps)).toEqual([{ ok: false, account: "default", reason: "no-login", problem: "no-login" }]);
  });

  it("reports unreadable Antigravity output without the output", async () => {
    vi.mocked(fetchAntigravityRaw).mockResolvedValue({ ok: false, reason: "bad-output" });
    expect(await PLAN_ADAPTERS.at(-1)!.read({}, deps)).toEqual([{ ok: false, account: "default", reason: "bad-output", failure: { kind: "not-json" } }]);
  });
});
