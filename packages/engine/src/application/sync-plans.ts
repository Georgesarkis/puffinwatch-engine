import type { PlanFailure, PlanFetchFailure, PlanPayloadItem, PlanProblem, PlanSource, PlanUpload } from "@puffinwatch/protocol";
import { LoginRemovedError } from "../domain/errors.js";
import type { Egress, FailureReporter, PlanSourceAdapter, TeamConfig } from "../domain/ports.js";
import type { AgentOptions } from "./agent-options.js";
import type { planPolicy } from "./plan-policy.js";
import type { sentCache } from "./sent-cache.js";

/** Codex numbers read from Codex's own logs (null when none were found this round). */
export type CodexLogLimits = { at: Date; body: Record<string, unknown> } | null;

/**
 * Plan limits: the vendors' own JSON goes up as-is and the server parses it, so a format change
 * only needs a server update. State of the plan side (pause after 404, problem lists, Codex source) lives here.
 */
export function planSync({ cfg, env, opts, log, policy, cache, isUnlinked, onUnlinked, adapters: PLAN_ADAPTERS, pushPlan, failureReporter }: {
  /** The plan readers to ask, and the way out: the server connection and the broken-answer reporter. */
  adapters: readonly PlanSourceAdapter[]; pushPlan: Egress["pushPlan"]; failureReporter: (log: (s: string) => void) => FailureReporter;
  cfg: TeamConfig; env: NodeJS.ProcessEnv; opts: AgentOptions; log: (s: string) => void;
  policy: ReturnType<typeof planPolicy>; cache: ReturnType<typeof sentCache>;
  isUnlinked: () => boolean; onUnlinked: (message: string) => void;
}): (codex: CodexLogLimits) => Promise<void> {
  // Plan limits: the vendors' own JSON goes up as-is and the server parses it, so a format change
  // only needs a server update. Claude's endpoint is asked at most once every two minutes.
  // Unchanged Claude/Copilot numbers still go up now and then, so the dashboard and phone can say
  // "checked 3 min ago" (the server only moves the time forward for a repeat; no new row).
  const resendMs = opts.planResendMs ?? 5 * 60_000;
  // When ChatGPT last answered: older Codex log numbers are skipped after that (they'd only re-upload stale numbers).
  let codexApiAt = 0;
  // A 404 can be a deploy or a proxy page, not only an old server: pause, then try again.
  // (Turning plan uploads off until a restart left the numbers stuck for days while usage still went up.)
  let planPausedUntil = 0;
  const notFoundRetryMs = opts.notFoundRetryMs ?? 15 * 60_000;
  let lastProblems = "";
  // The latest problem list per source, kept between rounds: Claude is asked every minute, Codex every 1-5 min,
  // and each upload carries the full list for every source checked so far (problemSources), so one doesn't wipe the other.
  const problemsBySource = new Map<PlanSource, PlanProblem[]>();
  let claudeLogged = "[]";
  // Answers that broke because a vendor changed something: reported once per 6 h each, with a cleaned body.
  const reporter = failureReporter(log);
  let problemsSentAt = 0;
  return async (codex: CodexLogLimits): Promise<void> => {
    // One clock reading for every throttle: setting claudeAskedAt / copilotAskedAt after their fetch
    // (~1 s later) made the next tick come up just short of the interval, so Copilot ran every other round.
    const now = Date.now();
    if (isUnlinked() || now < planPausedUntil) return;
    const items: PlanPayloadItem[] = [];
    let asked = false; // a source with problems (Claude, Codex) was checked this round
    const failures: PlanFailure[] = [];
    const report = (source: PlanSource, account: string, f: PlanFetchFailure | undefined, plan?: string | null) => {
      const x = reporter.take(source, account, f, plan);
      if (x) failures.push(x);
    };
    // Whether this round's Codex item came from ChatGPT's endpoint (true) or Codex's own logs (false).
    // API-sourced items are resent like Claude; log-sourced ones keep today's "only on change" rule.
    let codexFromApi = false;
    let codexLogAdded = false;
    const addCodexLog = () => {
      if (codexLogAdded) return;
      codexLogAdded = true;
      if (codex && !codexFromApi && codex.at.getTime() > codexApiAt) items.push({ source: "codex-rate-limits", account: "default", capturedAt: codex.at.toISOString(), body: codex.body });
    };
    for (const adapter of policy.due(PLAN_ADAPTERS, now, opts, env)) {
      if (adapter.source === "antigravity-usage") addCodexLog();
      policy.asked(adapter.source, now);
      if (adapter.reportsProblems) {
        asked = true;
        problemsBySource.set(adapter.source, []);
      }
      const readings = await adapter.read(env, { fetch: opts.fetch, log });
      const transition = policy.result(adapter, readings);
      if (transition === "started") log(`${adapter.name}: slowing down, the usage service is busy`);
      if (transition === "ended") log(`${adapter.name}: answering again`);
      for (const r of readings) {
        if (r.ok) {
          if (adapter.source === "codex-rate-limits") {
            codexFromApi = true;
            codexApiAt = r.at.getTime();
          }
          items.push({ source: adapter.source, account: r.account, capturedAt: r.at.toISOString(), body: r.body, ...(r.plan ? { plan: r.plan } : {}) });
        }
        else {
          report(adapter.source, r.account, r.failure, r.plan);
          if (r.problem) problemsBySource.get(adapter.source)?.push({ source: adapter.source, account: r.account, reason: r.problem, ...(r.plan ? { plan: r.plan } : {}) });
          if (r.reason !== policy.get(adapter.source).lastWhy) {
            const line = adapter.logLine?.(r);
            if (line) log(line);
          }
        }
        policy.get(adapter.source).lastWhy = r.ok ? "" : r.reason;
      }
    }
    addCodexLog();
    const problems: PlanProblem[] | null = asked ? [...problemsBySource.values()].flat() : null;
    const problemSources: PlanSource[] = [...problemsBySource.keys()];
    const fresh = items.filter((i) => {
      // Log-sourced Codex numbers only go up when they change; API-sourced ones (from ChatGPT) are
      // resent like Claude, so the dashboard can say "checked N min ago".
      const logCodex = i.source === "codex-rate-limits" && !codexFromApi;
      return cache.planDue(i, now, logCodex);
    });
    const problemsChanged = problems !== null && JSON.stringify(problems) !== lastProblems;
    // An unchanged problem (say, an expired login) still goes up now and then, like unchanged numbers,
    // so the dashboard knows this computer still checks and doesn't tell people to update PuffinWatch.
    const problemsDue = problems !== null && problems.length > 0 && now - problemsSentAt >= resendMs * 0.9;
    if (fresh.length === 0 && !problemsChanged && !problemsDue && failures.length === 0) return;
    try {
      const upload: PlanUpload = { schema: 1, items: fresh, ...(problems ? { problems, problemSources } : {}), ...(failures.length ? { failures } : {}) };
      if (!(await pushPlan(cfg, upload))) {
        for (const f of failures) reporter.forget(f);
        if (planPausedUntil === 0) log("the team server didn't take plan limits (not found); trying again every few minutes");
        planPausedUntil = now + notFoundRetryMs;
        return;
      }
      if (planPausedUntil !== 0) {
        planPausedUntil = 0;
        log("the team server takes plan limits again");
      }
      const changed = fresh.filter((i) => cache.planChanged(i));
      cache.sentPlans(fresh, now);
      if (problems) {
        lastProblems = JSON.stringify(problems);
        problemsSentAt = now;
      }
      if (changed.length) log(`uploaded plan limits (${changed.map((i) => i.source === "claude-oauth-usage" ? `Claude ${i.account}` : (PLAN_ADAPTERS.find((a) => a.source === i.source)?.name ?? i.source)).join(", ")})`);
      // Log Claude's problems when they change (Codex logs its own reason above).
      const claudeProblems = problemsBySource.get("claude-oauth-usage") ?? [];
      const claudeNow = JSON.stringify(claudeProblems);
      if (claudeNow !== claudeLogged) for (const p of claudeProblems) log(`Claude ${p.account}: can't read plan limits (${p.reason})`);
      claudeLogged = claudeNow;
    } catch (e) {
      for (const f of failures) reporter.forget(f); // not delivered: try again next round
      if (e instanceof LoginRemovedError) {
        onUnlinked(e.message);
        return;
      }
      log(`plan upload failed: ${e instanceof Error ? e.message : e}`);
    }
  };
}
