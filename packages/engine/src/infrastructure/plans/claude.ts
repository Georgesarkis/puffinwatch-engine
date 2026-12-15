import { discoverClaudeAccounts } from "../tools/accounts.js";
import type { PlanReading, PlanMiss, PlanSourceAdapter } from "../../domain/ports.js";
import { fetchClaudePlanRaw } from "./vendors/claude-plan.js";

export const claudePlan: PlanSourceAdapter = {
  source: "claude-oauth-usage", name: "Claude", reportsProblems: true,
  cadence: (opts) => ({ everyMs: opts.planEveryMs ?? 120_000 }),
  async read(env, deps) {
    const accounts = await discoverClaudeAccounts(env);
    if (!accounts.length) return [{ ok: false, account: "default", reason: "no-login", problem: "no-login" }];
    const readings: (PlanReading | PlanMiss)[] = [];
    for (const account of accounts) {
      const r = await fetchClaudePlanRaw({ ...env, CLAUDE_CONFIG_DIR: account.root }, deps.fetch);
      if (r.ok) readings.push({ ...r, account: account.name, body: r.body as Record<string, unknown> });
      else readings.push({ ...r, account: account.name, problem: r.code });
    }
    return readings;
  },
};
