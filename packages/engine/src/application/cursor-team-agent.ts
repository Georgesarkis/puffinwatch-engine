import { type DailyAggregate, type TeamAccountUploadPayload } from "@puffinwatch/protocol";
import { PRICES_UPDATED } from "@puffinwatch/vendors";
import { LoginRemovedError, NotTeamAdminError } from "../domain/errors.js";
import type { CursorTeamFetch, Egress, TeamConfig } from "../domain/ports.js";
import { buildUpload } from "./build-upload.js";

const DAY = 86_400_000;

/** What the team sync needs from outside: the team key, Cursor's admin API and the server. */
export interface CursorTeamDeps {
  readCursorTeamKey(env: NodeJS.ProcessEnv): Promise<string | null>;
  validCursorTeamKey(key: string): boolean;
  fetchCursorTeamUsage(key: string, since: Date, doFetch?: typeof fetch): Promise<CursorTeamFetch>;
  pushTeamAccount: Egress["pushTeamAccount"];
}

export interface CursorTeamSyncOptions {
  env: NodeJS.ProcessEnv;
  log: (s: string) => void;
  fetch?: typeof fetch;
  /** While the key is set, sync once this often (default 1 h: the API has no push, so a timer is the only way). */
  intervalMs?: number;
  /** After the server answers 404, try again after this long (default 15 min). */
  notFoundRetryMs?: number;
  /** Called once when the server rejects this computer (HTTP 401), so the agent can idle. */
  onUnlinked?: (message: string) => void;
}

const keyOf = (d: DailyAggregate): string => `${d.date}|${d.model}`;

/**
 * A person's whole day as one signature. The server replaces whole days (replaceDates), so when any
 * model of a date changes we must re-send every row of that date, or the unchanged models would be
 * deleted. The signature is that date's sorted rows, so an unchanged day is never re-sent.
 */
const daySig = (rows: DailyAggregate[]): string => JSON.stringify([...rows].sort((a, b) => keyOf(a).localeCompare(keyOf(b))));

/**
 * Team Cursor sync, for a computer whose owner connected a team key with `puffinwatch cursor-key`.
 * One sync of the last 35 days at start, then one of the last 3 days every hour (this API has no push,
 * so a timer is the only way to pick up new usage). The key is re-read on every sync, so a fresh key
 * file is picked up without a restart. Returns a function that stops the timer.
 */
export async function startCursorTeamSync(deps: CursorTeamDeps, cfg: TeamConfig, opts: CursorTeamSyncOptions): Promise<() => void> {
  const { env, log } = opts;
  const { readCursorTeamKey, validCursorTeamKey, fetchCursorTeamUsage, pushTeamAccount } = deps;
  const intervalMs = opts.intervalMs ?? 3_600_000;
  const notFoundRetryMs = opts.notFoundRetryMs ?? 15 * 60_000;
  const sent = new Map<string, Map<string, string>>();
  let unlinked = false;
  let stopAdmin = false;
  let badKeyLogged = false;
  let notFoundLogged = false;
  let toldWorks = false;
  let running = false;
  let timer: NodeJS.Timeout | null = null;
  let nextDelay = intervalMs;
  let stopped = false;

  const schedule = (): void => {
    if (stopped || unlinked || stopAdmin) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void sync(3);
    }, nextDelay);
    timer.unref?.();
  };

  const sync = async (days: number): Promise<void> => {
    if (stopped || unlinked || stopAdmin || running) return;
    running = true;
    nextDelay = intervalMs;
    try {
      const key = await readCursorTeamKey(env);
      // No key (or an unreadable one): nothing to do, and nothing to say. The timer keeps checking,
      // so a key added later is picked up at the next tick.
      if (!key || !validCursorTeamKey(key)) return;
      const r = await fetchCursorTeamUsage(key, new Date(Date.now() - (days + 1) * DAY), opts.fetch);
      if (!r.ok) {
        if (r.code === "bad-key") {
          if (!badKeyLogged) {
            badKeyLogged = true;
            log("Cursor team key: not accepted by Cursor (expired, revoked or missing the usage permission). Make a new key and run `puffinwatch cursor-key` again.");
          }
          return; // keep the timer; a new key file is read on the next sync
        }
        log(`Cursor team usage: couldn't read (${r.code}${r.detail ? `: ${r.detail}` : ""})`);
        return;
      }
      badKeyLogged = false;
      const changed: { who: string; days: DailyAggregate[]; mark: Map<string, string> }[] = [];
      for (const [who, events] of r.people) {
        const byDate = new Map<string, DailyAggregate[]>();
        for (const d of buildUpload(events, days).days) {
          const list = byDate.get(d.date) ?? [];
          list.push(d);
          byDate.set(d.date, list);
        }
        const sentFor = sent.get(who) ?? new Map<string, string>();
        const toSend: DailyAggregate[] = [];
        const mark = new Map<string, string>();
        for (const [date, rows] of byDate) {
          const sig = daySig(rows);
          if (sentFor.get(date) !== sig) {
            toSend.push(...rows); // whole day: a changed model re-sends the whole date
            mark.set(date, sig);
          }
        }
        if (toSend.length) changed.push({ who, days: toSend, mark });
      }
      if (changed.length === 0) return;
      const payload: TeamAccountUploadPayload = { schema: 1, tool: "cursor", pricesUpdated: PRICES_UPDATED, people: changed.map(({ who, days }) => ({ who, days })) };
      const res = await pushTeamAccount(cfg, payload);
      if (res === false) {
        // 404: an older server, a deploy or a proxy page. Pause, then try again.
        if (!notFoundLogged) log("the team server didn't take Cursor team usage (not found); trying again later");
        notFoundLogged = true;
        nextDelay = notFoundRetryMs;
        return;
      }
      if (notFoundLogged) {
        notFoundLogged = false;
        log("the team server takes Cursor team usage again");
      }
      for (const c of changed) {
        const sentFor = sent.get(c.who) ?? new Map<string, string>();
        for (const [date, sig] of c.mark) sentFor.set(date, sig);
        sent.set(c.who, sentFor);
      }
      if (!toldWorks) {
        toldWorks = true;
        log("Cursor team key works (beta): please tell us at hello@bytepuffin.com if the numbers look wrong.");
      }
      log(`uploaded Cursor team usage: ${res.rows} rows, ${res.matched} people matched, ${res.unmatched} not on PuffinWatch`);
    } catch (e) {
      if (e instanceof LoginRemovedError) {
        if (!unlinked) {
          unlinked = true;
          opts.onUnlinked?.(e.message);
        }
        return;
      }
      if (e instanceof NotTeamAdminError) {
        if (!stopAdmin) {
          stopAdmin = true;
          log(e.message); // logged once, then the team sync stops until a restart
        }
        return;
      }
      log(`Cursor team upload failed: ${e instanceof Error ? e.message : e}`);
    } finally {
      running = false;
      schedule();
    }
  };

  await sync(35);

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    timer = null;
  };
}
