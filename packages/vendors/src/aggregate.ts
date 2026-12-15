import { estimateCost } from "./prices.js";
import type { DailyAggregate, UsageEvent } from "@puffinwatch/protocol";

/** YYYY-MM-DD for a timestamp in the given IANA time zone (default: this machine's). */
export function localDate(d: Date, timeZone?: string): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** Roll events up into one row per (date, tool, model). Output is sorted by date, tool, model. */
export function aggregateDaily(events: UsageEvent[], timeZone?: string): DailyAggregate[] {
  return aggregate(events, timeZone, false);
}

/** Roll events up by day, tool, model and login. */
export function aggregateDailyByAccount(events: UsageEvent[], timeZone?: string): DailyAggregate[] {
  return aggregate(events, timeZone, true);
}

function aggregate(events: UsageEvent[], timeZone: string | undefined, byAccount: boolean): DailyAggregate[] {
  const rows = new Map<string, DailyAggregate>();
  for (const e of events) {
    const date = localDate(e.timestamp, timeZone);
    const key = `${date}\u0000${e.tool}\u0000${e.model}\u0000${e.provider ?? ""}${byAccount ? `\u0000${e.account ?? ""}` : ""}`;
    let row = rows.get(key);
    if (!row) {
      row = {
        date,
        tool: e.tool,
        model: e.model,
        requests: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheWriteTokens: 0,
        cacheReadTokens: 0,
        estimatedCostUsd: 0,
        ...(e.provider !== undefined ? { provider: e.provider } : {}),
        ...(byAccount && e.account !== undefined ? { account: e.account } : {}),
      };
      rows.set(key, row);
    }
    row.requests += 1;
    row.inputTokens += e.inputTokens;
    row.outputTokens += e.outputTokens;
    row.cacheWriteTokens += e.cacheWriteTokens;
    row.cacheReadTokens += e.cacheReadTokens;
    const cost = estimateCost(e);
    row.estimatedCostUsd = cost === null || row.estimatedCostUsd === null ? null : row.estimatedCostUsd + cost;
  }
  return [...rows.values()].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.tool.localeCompare(b.tool) ||
      a.model.localeCompare(b.model) ||
      (a.provider ?? "").localeCompare(b.provider ?? "") ||
      (a.account ?? "").localeCompare(b.account ?? ""),
  );
}
