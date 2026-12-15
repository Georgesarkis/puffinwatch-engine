// Copilot and Codex need a timer: neither has a reliable local quota signal.
import { LoginRemovedError } from "../domain/errors.js";
import type { Egress, FailureReporter, PlanSourceAdapter, TeamConfig, UsageSourceAdapter, WatchTriggers } from "../domain/ports.js";
import { VERSION } from "../domain/version.js";
import { statusWriter, type AgentStatus } from "./agent-status.js";
import type { UploadPayload } from "@puffinwatch/protocol";
import type { AgentOptions } from "./agent-options.js";
import { planSync } from "./sync-plans.js";
import { planPolicy } from "./plan-policy.js";
import { sentCache } from "./sent-cache.js";
import { loadAll } from "./load.js";
import type { CursorSyncOptions } from "./cursor-agent.js";
import type { CursorTeamSyncOptions } from "./cursor-team-agent.js";
import { buildUpload } from "./build-upload.js";
import { updateNotice } from "./update-notice.js";

const DAY = 86_400_000;

export type { AgentOptions } from "./agent-options.js";

/** Everything the agent needs from outside, built once by the composition root (`main.ts`). */
export interface AgentDeps {
  push: Egress["push"];
  pushPlan: Egress["pushPlan"];
  usageAdapters: readonly UsageSourceAdapter[];
  planAdapters: readonly PlanSourceAdapter[];
  teamEnv(cfg: TeamConfig, env: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv>;
  watchTriggers: WatchTriggers;
  failureReporter(log: (s: string) => void): FailureReporter;
  startCursorSync(cfg: TeamConfig, opts: CursorSyncOptions): Promise<() => void>;
  startCursorTeamSync(cfg: TeamConfig, opts: CursorTeamSyncOptions): Promise<() => void>;
}

/**
 * Event-driven upload: watch the Claude Code, Codex, Gemini CLI, Antigravity, OpenCode and Devin CLI log folders and push today's
 * counts shortly after a tool writes a response. No polling: it sleeps until a file changes.
 */
export async function runAgent(deps: AgentDeps, cfg: TeamConfig, opts: AgentOptions = {}): Promise<void> {
  const { push, teamEnv, watchTriggers, startCursorSync, startCursorTeamSync } = deps;
  const log = opts.log ?? ((s: string) => console.log(`${new Date().toISOString()} ${s}`));
  const quietMs = opts.quietMs ?? 5_000;
  const maxWaitMs = opts.maxWaitMs ?? 20_000;
  const env = await teamEnv(cfg, opts.env ?? process.env);

  // What the server already has, per day/tool/model, so unchanged numbers are not re-sent.
  const cache = sentCache(opts.planResendMs ?? 5 * 60_000);
  let quietTimer: NodeJS.Timeout | null = null;
  let maxTimer: NodeJS.Timeout | null = null;
  let running = false;
  // A Claude login changed during an upload: ask Claude again once the upload is done.
  let loginChangedWhileRunning = false;
  let again = false;
  let toldUpdate = "";
  // Set once the server answers 401 (this computer was removed): stop uploading and idle.
  let unlinked = false;
  const status: AgentStatus = { state: "running", team: cfg.team, lastUpload: null, todayUsd: null, message: "starting", updatedAt: "", version: VERSION };
  // The tray and `puffinwatch status` read this file at any moment: write a temp copy and swap it in, one at a time,
  // so a reader never sees half a file.
  const setStatus = statusWriter(status, opts.statusFile);

  const markUnlinked = (message: string): void => {
    if (unlinked) return;
    unlinked = true;
    log(message);
    setStatus({ state: "unlinked", message });
  };

  // days: how far back to upload. Live updates send yesterday + today (a session can cross midnight).
  const sync = async (days: number): Promise<void> => {
    if (unlinked) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      const since = Date.now() - (days + 1) * DAY; // only files touched in the window are read
      const loaded = await loadAll(deps.usageAdapters, env, since);
      const payload: UploadPayload = buildUpload(loaded.events, days);
      if (cache.usageChanged(payload.days)) {
        const r = await push(cfg, payload);
        cache.sentUsage(payload.days);
        const today = payload.days.filter((d) => d.date === payload.days.at(-1)?.date);
        const usd = today.reduce((s, d) => s + (d.estimatedCostUsd ?? 0), 0);
        log(`uploaded ${r.rows} rows to ${r.team} (today ~$${usd.toFixed(2)})`);
        // Said once per agent run in the log; the tray shows it on every hover.
        if (r.update && r.update.latest !== toldUpdate) {
          toldUpdate = r.update.latest;
          log(updateNotice(r.update, cfg.server));
        }
        setStatus({ state: "running", lastUpload: new Date().toISOString(), todayUsd: usd, message: r.update ? (r.update.security ? `SECURITY UPDATE: PuffinWatch ${r.update.latest} is out, see the dashboard` : `update available: PuffinWatch ${r.update.latest}`) : "up to date" });
      } else if (status.state === "error" || status.message === "starting") {
        setStatus({ state: "running", message: "up to date" });
      }
      await syncPlan(loaded.codexRateLimits);
    } catch (e) {
      if (e instanceof LoginRemovedError) {
        markUnlinked(e.message);
        return;
      }
      log(`upload failed: ${e instanceof Error ? e.message : e}. Retrying in 60 s.`);
      setStatus({ state: "error", message: `upload failed, retrying: ${String(e instanceof Error ? e.message : e).slice(0, 120)}` });
      setTimeout(() => schedule(), 60_000).unref();
    } finally {
      running = false;
      if (loginChangedWhileRunning) {
        loginChangedWhileRunning = false;
        policy.reset("claude-oauth-usage");
        void syncPlan(null);
      }
      if (again) {
        again = false;
        schedule();
      }
    }
  };

  const policy = planPolicy();
  const syncPlan = planSync({ cfg, env, opts, log, policy, cache, isUnlinked: () => unlinked, onUnlinked: markUnlinked, adapters: deps.planAdapters, pushPlan: deps.pushPlan, failureReporter: deps.failureReporter });

  const fire = () => {
    if (quietTimer) clearTimeout(quietTimer);
    if (maxTimer) clearTimeout(maxTimer);
    quietTimer = maxTimer = null;
    void sync(2);
  };
  function schedule(): void {
    if (quietTimer) clearTimeout(quietTimer);
    quietTimer = setTimeout(fire, quietMs);
    maxTimer ??= setTimeout(fire, maxWaitMs);
  }

  // Keep the process alive but do nothing, once the server has removed this computer: the service
  // manager then leaves it alone instead of restarting it into a retry loop.
  const idle = (): Promise<void> =>
    new Promise<void>((resolve) => {
      const keepAlive = setInterval(() => {}, 86_400_000);
      const done = () => {
        clearInterval(keepAlive);
        resolve();
      };
      if (opts.signal?.aborted) return done();
      if (opts.signal) opts.signal.addEventListener("abort", done, { once: true });
      process.once("SIGINT", done);
      process.once("SIGTERM", done);
    });

  // Catch up on anything since the last run, then go live.
  await sync(35);
  if (unlinked) return await idle();

  // Cursor has no local logs: its usage comes from cursor.com, triggered by Cursor's own activity.
  let stopCursor: (() => void) | null = null;
  if (!unlinked && env.PUFFINWATCH_NO_CURSOR !== "1")
    void startCursorSync(cfg, {
      env,
      log,
      fetch: opts.fetch,
      onStatus: (c) => setStatus(c.ok ? { cursorAt: c.at, cursorProblem: null } : { cursorProblem: c.problem }),
      onUnlinked: markUnlinked,
    }).then((stop) => {
      if (opts.signal?.aborted) stop();
      else stopCursor = stop;
    });

  // A team admin's Cursor key counts Cursor for the whole team from api.cursor.com. It runs on its own
  // timer (the Admin API has no push), and no-ops when there is no key on this computer.
  let stopCursorTeam: (() => void) | null = null;
  if (!unlinked && env.PUFFINWATCH_NO_CURSOR !== "1")
    void startCursorTeamSync(cfg, {
      env,
      log,
      fetch: opts.fetch,
      onUnlinked: markUnlinked,
    }).then((stop) => {
      if (opts.signal?.aborted) stop();
      else stopCursorTeam = stop;
    });

  const stopWatches = await watchTriggers({
    env, log, loginSettleMs: opts.loginSettleMs, team: cfg.team, quietMs,
    emit: (e) => {
      if (e.kind === "usage") schedule();
      else if (e.kind === "plan-dirty") policy.markDirty(e.source);
      else if (e.kind === "plan-check") {
        if (!running) void syncPlan(null);
      } else {
        if (running) loginChangedWhileRunning = true;
        else {
          policy.reset("claude-oauth-usage");
          void syncPlan(null);
        }
      }
    },
  });

  // Copilot leaves no local logs to watch, so its numbers are checked on a timer as well (Windsurf's quota is asked in the same check).
  const copilotTimer = setInterval(() => {
    if (!unlinked && !running) void syncPlan(null);
  }, opts.copilotEveryMs ?? 300_000);
  copilotTimer.unref();

  await new Promise<void>((resolve) => {
    const stop = () => {
      clearInterval(copilotTimer);
      stopWatches();
      stopCursor?.();
      stopCursorTeam?.();
      if (quietTimer) clearTimeout(quietTimer);
      if (maxTimer) clearTimeout(maxTimer);
      resolve();
    };
    // Aborted while starting up (the awaits above): "abort" has already fired and won't fire again.
    if (opts.signal?.aborted) return stop();
    if (opts.signal) opts.signal.addEventListener("abort", stop, { once: true });
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
}



