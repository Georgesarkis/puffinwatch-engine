import type { PlanSourceAdapter } from "../../domain/ports.js";
import { fetchCopilotRaw } from "./vendors/copilot-plan.js";

export const copilotPlan: PlanSourceAdapter = {
  source: "copilot-user", name: "Copilot", reportsProblems: false,
  cadence: (opts) => ({ everyMs: opts.copilotEveryMs ?? 300_000 }),
  async read(env, deps) {
    const r = await fetchCopilotRaw(env, deps.fetch);
    return [r.ok ? { ...r, account: "default" } : { ...r, account: "default" }];
  },
  logLine: (miss) => miss.reason === "no-login" ? null : `Copilot: no numbers (${miss.reason === "no-copilot" ? "no Copilot on the GitHub logins found" : "GitHub unreachable"})`,
};
