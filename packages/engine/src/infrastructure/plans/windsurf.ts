import type { PlanSourceAdapter } from "../../domain/ports.js";
import { fetchWindsurfRaw } from "./vendors/windsurf-plan.js";

export const windsurfPlan: PlanSourceAdapter = {
  source: "windsurf-status", name: "Windsurf", disabledBy: "PUFFINWATCH_NO_WINDSURF_PLAN", reportsProblems: false,
  cadence: (opts) => ({ everyMs: opts.copilotEveryMs ?? 300_000, afterEventMs: opts.windsurfEventMs ?? 60_000 }),
  async read(env, deps) {
    const r = await fetchWindsurfRaw(env, deps.fetch);
    return [{ ...r, account: "default" }];
  },
  logLine: (miss) => miss.reason === "no-login" ? null : `Windsurf: no numbers (${miss.reason === "rejected" ? "Windsurf rejected the saved login" : "Windsurf unreachable"})`,
};
