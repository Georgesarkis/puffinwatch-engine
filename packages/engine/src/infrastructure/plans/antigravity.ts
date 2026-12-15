import type { PlanSourceAdapter } from "../../domain/ports.js";
import { fetchAntigravityRaw } from "./vendors/antigravity-plan.js";

export const antigravityPlan: PlanSourceAdapter = {
  source: "antigravity-usage", name: "Antigravity", disabledBy: "PUFFINWATCH_NO_ANTIGRAVITY_PLAN", reportsProblems: false,
  cadence: () => ({ everyMs: 3_600_000, afterEventMs: 120_000 }),
  async read(env) {
    const r = await fetchAntigravityRaw(env);
    return [r.ok ? { ...r, account: "default" } : { ...r, account: "default", ...(r.reason === "bad-output" ? { failure: { kind: "not-json" as const } } : {}) }];
  },
  logLine: (miss) => miss.reason !== "unreachable" && miss.reason !== "bad-output" ? null : `Antigravity: no numbers (${miss.reason === "bad-output" ? "agy gave unreadable output" : "agy unreachable"})`,
};
