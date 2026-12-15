import { MAX_ROW_COUNT, MAX_ROW_REQUESTS, type UploadPayload, type UsageEvent } from "@puffinwatch/protocol";
import { aggregateDailyByAccount, localDate, PRICES_UPDATED } from "@puffinwatch/vendors";

// Same rule the server applies; rows that fail it (odd local model names) are skipped, not sent.
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:\-/@]{0,79}$/;

/** The upload body: daily counts for the last `days` days. Nothing else leaves the machine. */
export function buildUpload(events: UsageEvent[], days: number, now = new Date()): UploadPayload {
  const since = localDate(new Date(now.getTime() - (days - 1) * 86_400_000));
  const until = localDate(new Date(now.getTime() + 86_400_000));
  return {
    schema: 1,
    pricesUpdated: PRICES_UPDATED,
    days: aggregateDailyByAccount(events)
      .map((r) => ({ ...r, requests: whole(r.requests), inputTokens: whole(r.inputTokens), outputTokens: whole(r.outputTokens), cacheWriteTokens: whole(r.cacheWriteTokens), cacheReadTokens: whole(r.cacheReadTokens) }))
      // The server refuses a whole upload for one bad row, so one odd log line (a date years ahead, a
      // count too big to be real) must not block every other day: leave such rows out.
      .filter((r) => r.date >= since && r.date <= until && MODEL_RE.test(r.model) && counts(r).every((n) => n <= MAX_ROW_COUNT) && r.requests <= MAX_ROW_REQUESTS),
  };
}

const whole = (n: number): number => (Number.isFinite(n) && n > 0 ? Math.round(n) : n > 0 ? Infinity : 0);
const counts = (r: { requests: number; inputTokens: number; outputTokens: number; cacheWriteTokens: number; cacheReadTokens: number }): number[] => [r.requests, r.inputTokens, r.outputTokens, r.cacheWriteTokens, r.cacheReadTokens];
