import type { PlanSourceAdapter } from "../../domain/ports.js";
import { fetchCodexPlanRaw } from "./vendors/codex-plan.js";

export const codexPlan: PlanSourceAdapter = {
  source: "codex-rate-limits", name: "Codex", disabledBy: "PUFFINWATCH_NO_CODEX_PLAN", reportsProblems: true,
  cadence: (opts) => ({ everyMs: opts.codexEveryMs ?? 300_000, afterEventMs: opts.codexEventMs ?? 60_000 }),
  async read(env, deps) {
    const r = await fetchCodexPlanRaw(env, deps.fetch);
    if (r.renew?.ok) deps.log("Codex: renewed the ChatGPT login so the Codex card keeps updating");
    else if (r.renew && r.renew.reason === "rejected") deps.log("Codex: couldn't renew the ChatGPT login; open Codex once to sign in again");
    if (r.ok) return [{ ...r, account: "default" }];
    return [{ ...r, account: "default", ...(r.reason === "no-login" ? {} : { problem: r.reason === "expired" ? "login-expired" as const : r.reason === "rejected" ? "login-rejected" as const : "unreachable" as const }) }];
  },
  logLine: (miss) => miss.reason === "no-login" ? null : `Codex: no numbers (${miss.reason === "expired" ? "ChatGPT login expired; open Codex or OpenCode once" : miss.reason === "rejected" ? "ChatGPT rejected the saved login" : "ChatGPT unreachable"})`,
};
