import { existsSync, watch, type FSWatcher } from "node:fs";
import { dirname } from "node:path";
import { type AccountUploadPayload } from "@puffinwatch/protocol";
import { PRICES_UPDATED } from "@puffinwatch/vendors";
import { LoginRemovedError } from "../domain/errors.js";
import type { CursorFetch, CursorPlanFetch, Egress, FailureReporter, TeamConfig } from "../domain/ports.js";
import { buildUpload } from "./build-upload.js";

const DAY = 86_400_000;

/** What the Cursor sync needs from outside: cursor.com readers, the Cursor folder, the team key, the server. */
export interface CursorDeps {
  fetchCursorUsage(env: NodeJS.ProcessEnv, since: Date, doFetch?: typeof fetch): Promise<CursorFetch>;
  fetchCursorPlan(env: NodeJS.ProcessEnv, doFetch?: typeof fetch): Promise<CursorPlanFetch>;
  cursorStateDir(env: NodeJS.ProcessEnv): string;
  readCursorTeamKey(env: NodeJS.ProcessEnv): Promise<string | null>;
  pushAccount: Egress["pushAccount"];
  pushPlan: Egress["pushPlan"];
  failureReporter(log: (s: string) => void): FailureReporter;
}

export interface CursorSyncOptions {
  env: NodeJS.ProcessEnv;
  log: (s: string) => void;
  fetch?: typeof fetch;
  /** Wait this long after Cursor's files last changed (default 20 s), so cursor.com has recorded the request. */
  quietMs?: number;
  /** While Cursor keeps working, ask at most this often (default 60 s). */
  maxWaitMs?: number;
  /** One more look this long after activity stops, for requests cursor.com records late (default 2 min). */
  settleMs?: number;
  /** After the server answers 404, try again after this long (default 15 min). */
  notFoundRetryMs?: number;
  /** Told after each look at cursor.com: the upload time, or a short fixed problem code (for the tray). */
  onStatus?: (s: CursorStatus) => void;
  /** Called once when the server rejects this computer (HTTP 401), so the agent can idle. */
  onUnlinked?: (message: string) => void;
}

/** What the tray shows about Cursor. Only a time or a fixed code, never text from cursor.com. */
export type CursorStatus = { ok: true; at: string } | { ok: false; problem: "no-login" | "expired" | "new-login" | "error" };

/**
 * Cursor sync, event-driven like the log watcher: no timer runs while Cursor is idle.
 * Cursor writes its local state files while it is used; each burst of changes triggers one download
 * of the usage CSV from cursor.com (at most once a minute while busy, plus one settle check after).
 * Usage from other computers or Cursor's web agents shows up with the next activity here.
 * Returns a function that stops watching.
 */
export async function startCursorSync(deps: CursorDeps, cfg: TeamConfig, opts: CursorSyncOptions): Promise<() => void> {
  const { env, log } = opts;
  const { fetchCursorUsage, fetchCursorPlan, cursorStateDir, readCursorTeamKey, pushAccount, pushPlan, failureReporter } = deps;
  const quietMs = opts.quietMs ?? 20_000;
  const maxWaitMs = opts.maxWaitMs ?? 60_000;
  const settleMs = opts.settleMs ?? 120_000;
  const sent = new Map<string, string>();
  // Set once the server answers 401 (this computer was removed): stop uploading and idle.
  let unlinked = false;
  // A 404 can be a deploy or a proxy page: pause, then try again (not off until a restart).
  let pausedUntil = 0;
  let lastProblem = "";
  let running = false;
  let again = false;
  let quiet: NodeJS.Timeout | null = null;
  let max: NodeJS.Timeout | null = null;
  let settle: NodeJS.Timeout | null = null;

  // Plan numbers (Cursor's "Included usage"): asked with each usage check, sent when they change,
  // and again after a while so the dashboard can say "checked X ago" while Cursor is in use.
  let planSent = "";
  let planSentAt = 0;
  let planPaused = 0;
  let planProblem = "";
  const failures = failureReporter(log);
  // Cursor's Grok Build login ("new-login") goes up as a plan problem so the Overview can offer the CSV upload.
  // Same rule as Claude/Codex problems: the full list for this source (problemSources), resent now and then
  // while it lasts, and an empty list once Cursor is readable again or not installed. Only a fixed code goes up.
  let problemSent = false;
  let problemSentAt = 0;
  const syncProblem = async (on: boolean): Promise<void> => {
    if (unlinked || env.PUFFINWATCH_NO_CURSOR_PLAN === "1") return;
    const now = Date.now();
    if (on ? problemSent && now - problemSentAt < 5 * 60_000 * 0.9 : !problemSent) return;
    const problems = on ? [{ source: "cursor-usage" as const, account: "default", reason: "new-login" as const }] : [];
    try {
      if (!(await pushPlan(cfg, { schema: 1, items: [], problems, problemSources: ["cursor-usage"] }))) return;
      problemSent = on;
      problemSentAt = now;
    } catch (e) {
      if (e instanceof LoginRemovedError) {
        if (!unlinked) {
          unlinked = true;
          opts.onUnlinked?.(e.message);
        }
        return;
      }
      log(`Cursor plan upload failed: ${e instanceof Error ? e.message : e}`);
    }
  };
  const syncPlan = async (): Promise<void> => {
    if (unlinked || env.PUFFINWATCH_NO_CURSOR_PLAN === "1" || Date.now() < planPaused) return;
    try {
      const p = await fetchCursorPlan(env, opts.fetch);
      // A changed answer goes up on its own (once per 6 h), whether or not the other page still worked.
      const failure = failures.take("cursor-usage", "default", p.failure, p.ok ? p.plan : undefined);
      if (failure && !p.ok) {
        if (!(await pushPlan(cfg, { schema: 1, items: [], failures: [failure] }))) failures.forget(failure);
      }
      if (!p.ok) {
        // Once per change, so `puffinwatch agent` logs say why Cursor's plan row is missing.
        if (p.code !== planProblem && p.code !== "no-login" && p.code !== "new-login") log(`Cursor: couldn't read plan limits (${p.code})`);
        planProblem = p.code;
        return;
      }
      planProblem = "";
      const same = JSON.stringify([p.body, p.plan]) === planSent;
      if (same && Date.now() - planSentAt < 4 * 60_000) {
        // Numbers unchanged and sent recently, but one page broke: report just that.
        if (failure && !(await pushPlan(cfg, { schema: 1, items: [], failures: [failure] }))) failures.forget(failure);
        return;
      }
      const item = { source: "cursor-usage" as const, account: "default", capturedAt: p.at.toISOString(), body: p.body, ...(p.plan ? { plan: p.plan } : {}) };
      if (!(await pushPlan(cfg, { schema: 1, items: [item], ...(failure ? { failures: [failure] } : {}) }))) {
        if (failure) failures.forget(failure);
        planPaused = Date.now() + (opts.notFoundRetryMs ?? 15 * 60_000);
        return;
      }
      if (!same) log("uploaded plan limits (Cursor)");
      planSent = JSON.stringify([p.body, p.plan]);
      planSentAt = Date.now();
    } catch (e) {
      if (e instanceof LoginRemovedError) {
        if (!unlinked) {
          unlinked = true;
          opts.onUnlinked?.(e.message);
        }
        return;
      }
      log(`Cursor plan upload failed: ${e instanceof Error ? e.message : e}`);
    }
  };

  const sync = async (days: number): Promise<void> => {
    if (unlinked) return;
    if (Date.now() < pausedUntil) return;
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      const r: CursorFetch = await fetchCursorUsage(env, new Date(Date.now() - (days + 1) * DAY), opts.fetch);
      if (!r.ok) {
        const problem = r.code;
        // With a team key set, the new Grok Build login isn't a tray problem (the team sync counts it).
        const teamKey = problem === "new-login" ? await readCursorTeamKey(env) : null;
        // No Cursor on this computer at all: say nothing in the tray (most people don't use it).
        if ((problem !== "no-login" || existsSync(cursorStateDir(env))) && !teamKey)
          opts.onStatus?.({ ok: false, problem: problem === "no-login" || problem === "expired" || problem === "new-login" ? problem : "error" });
        // With a team key the team sync counts Cursor, so no card nagging for a CSV either (same rule as the tray).
        await syncProblem(problem === "new-login" && !teamKey);
        if (problem !== lastProblem) {
          lastProblem = problem;
          if (problem === "no-login") log("Cursor: not signed in on this computer (skipped)");
          else if (problem === "expired") log("Cursor: its login has expired; open Cursor once to renew it");
          else if (problem === "new-login") {
            // With a team key set, the team sync counts Cursor for the whole team, so don't nag.
            if (!teamKey)
              log("Cursor: signed in with the new Grok Build login, which PuffinWatch can't read. Team admins: run `puffinwatch cursor-key` to count Cursor for the whole team. Or upload the usage CSV in Settings.");
          }
          else log(`Cursor: couldn't read usage (${problem}${r.detail ? `: ${r.detail}` : ""})`);
        }
        return;
      }
      if (lastProblem !== "ok") {
        // Once per change, so the log says Cursor was read even when there's nothing new to send.
        log(`Cursor: signed in, cursor.com lists ${r.events.length} request${r.events.length === 1 ? "" : "s"} in the last ${days + 1} days`);
      }
      lastProblem = "ok";
      await syncProblem(false);
      const upload = buildUpload(r.events, days);
      const key = (d: (typeof upload.days)[number]) => `${d.date}|${d.model}`;
      const changed = upload.days.filter((d) => sent.get(key(d)) !== JSON.stringify(d));
      if (changed.length === 0) {
        opts.onStatus?.({ ok: true, at: new Date().toISOString() });
        return;
      }
      const payload: AccountUploadPayload = { schema: 1, tool: "cursor", account: r.account, pricesUpdated: PRICES_UPDATED, days: changed };
      if (!(await pushAccount(cfg, payload))) {
        if (pausedUntil === 0) log("the team server didn't take Cursor usage (not found); trying again later");
        pausedUntil = Date.now() + (opts.notFoundRetryMs ?? 15 * 60_000);
        return;
      }
      if (pausedUntil !== 0) {
        pausedUntil = 0;
        log("the team server takes Cursor usage again");
      }
      for (const d of changed) sent.set(key(d), JSON.stringify(d));
      const usd = changed.reduce((s, d) => s + (d.estimatedCostUsd ?? 0), 0);
      log(`uploaded ${changed.length} Cursor rows (~$${usd.toFixed(2)} in the changed days)`);
      opts.onStatus?.({ ok: true, at: new Date().toISOString() });
    } catch (e) {
      if (e instanceof LoginRemovedError) {
        if (!unlinked) {
          unlinked = true;
          opts.onUnlinked?.(e.message);
        }
        return;
      }
      log(`Cursor upload failed: ${e instanceof Error ? e.message : e}`);
      opts.onStatus?.({ ok: false, problem: "error" });
    } finally {
      // Plan numbers come from other cursor.com endpoints: ask even when the CSV export failed.
      if (lastProblem !== "no-login" && lastProblem !== "expired" && lastProblem !== "new-login") await syncPlan();
      running = false;
      if (again) {
        again = false;
        schedule();
      }
    }
  };

  const fire = () => {
    if (quiet) clearTimeout(quiet);
    if (max) clearTimeout(max);
    quiet = max = null;
    void sync(2);
  };
  function schedule(): void {
    if (quiet) clearTimeout(quiet);
    quiet = setTimeout(fire, quietMs);
    max ??= setTimeout(fire, maxWaitMs);
    if (settle) clearTimeout(settle);
    settle = setTimeout(() => void sync(2), settleMs);
  }

  await sync(35);

  // Cursor's app writes state.vscdb(-wal) as it works. Only the fact that a file changed is used, never its contents.
  const watchers: FSWatcher[] = [];
  const add = (dir: string, recursive: boolean, onChange: (name: string) => void): FSWatcher | null => {
    if (!existsSync(dir)) return null;
    try {
      const w = watch(dir, { recursive }, (_e, name) => onChange(String(name ?? "")));
      w.on("error", () => {});
      watchers.push(w);
      return w;
    } catch {
      // Not watchable here: picked up at the next start.
      return null;
    }
  };
  const stateDir = cursorStateDir(env);
  const watchState = (): boolean => {
    if (!add(stateDir, false, () => schedule())) return false;
    log("watching Cursor for activity (usage is read from cursor.com after Cursor is used)");
    return true;
  };
  // Cursor installed or first opened after the agent started: its folder doesn't exist yet. Wait for it
  // (a watch on the folder above, no timer) instead of skipping Cursor until the next sign-in.
  let waiting: FSWatcher | null = null;
  if (!watchState()) {
    let base = dirname(dirname(dirname(stateDir))); // .../Cursor/User/globalStorage -> parent of Cursor
    while (!existsSync(base) && dirname(base) !== base) base = dirname(base);
    waiting = add(base, true, (name) => {
      if (!/^Cursor([\\/]|$)/.test(name) || !existsSync(stateDir)) return;
      waiting?.close();
      waiting = null;
      if (watchState()) schedule();
    });
  }

  return () => {
    waiting?.close();
    for (const w of watchers) w.close();
    for (const t of [quiet, max, settle]) if (t) clearTimeout(t);
  };
}
