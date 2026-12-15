import { PLAN_SOURCE_WHO, redactBody, shapeHash, shapeOf, type PlanFailure, type PlanFetchFailure, type PlanSource } from "@puffinwatch/protocol";
import type { FailureReporter } from "../../../domain/ports.js";
import { obj } from "../../tools/parsers/files.js";

/** Most of an answer we read when it went wrong: enough to see what changed. */
const MAX_READ = 64_000;

/** Statuses that are about the login, a rate limit or the vendor being down: not a changed format. */
const NOT_A_FORMAT_CHANGE = (status: number): boolean => status === 401 || status === 403 || status === 429 || status >= 500;

const typeOf = (res: Response): string => (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();

/**
 * What to report when a vendor answers with an unexpected status (3xx, or 4xx other than 401/403/429),
 * or null when the status is normal for a login problem or an outage. `alsoNormal` lists statuses a
 * source expects (Copilot answers 404 for "no Copilot on this account"). The body is read once,
 * cleaned with `redactBody`, and never kept when it isn't JSON.
 */
export async function failureOfStatus(res: Response, alsoNormal: number[] = []): Promise<PlanFetchFailure | null> {
  if (res.ok || NOT_A_FORMAT_CHANGE(res.status) || alsoNormal.includes(res.status)) return null;
  const contentType = typeOf(res);
  let body: unknown;
  try {
    const text = (await res.text()).slice(0, MAX_READ);
    body = redactBody(JSON.parse(text));
  } catch {
    body = undefined; // not JSON (an HTML error page): only the status and type go up
  }
  return { kind: "http", status: res.status, ...(contentType ? { contentType } : {}), ...(body !== undefined ? { body } : {}) };
}

/**
 * Read a 2xx answer that should be a JSON object. Either the object, or what to report: not JSON at all
 * ("not-json", no body), or JSON that isn't an object ("bad-answer", cleaned body).
 */
export async function readAnswer(res: Response): Promise<{ json: Record<string, unknown> } | { failure: PlanFetchFailure }> {
  const contentType = typeOf(res);
  const text = await res.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { failure: { kind: "not-json", status: res.status, ...(contentType ? { contentType } : {}) } };
  }
  const o = obj(parsed);
  if (o) return { json: o };
  return { failure: { kind: "bad-answer", status: res.status, ...(contentType ? { contentType } : {}), body: redactBody(parsed) } };
}

/** The same broken answer is reported at most this often per computer. */
export const FAILURE_REPORT_EVERY_MS = 6 * 3_600_000;

/**
 * Remembers which broken answers this computer already reported, so the same one goes up at most
 * once per 6 h (the server alerts its operator at most once a day per kind). `take` returns the failure to
 * upload, or null when it was reported recently, and logs one line per new report (never the body).
 */
export function failureReporter(log: (line: string) => void, everyMs = FAILURE_REPORT_EVERY_MS): FailureReporter {
  const sentAt = new Map<string, number>();
  return {
    take(source: PlanSource, account: string, f: PlanFetchFailure | undefined, plan?: string | null): PlanFailure | null {
      if (!f) return null;
      const key = [source, account, f.kind, f.status ?? "", shapeHash(shapeOf(f.body ?? null))].join("|");
      const now = Date.now();
      if (now - (sentAt.get(key) ?? 0) < everyMs) return null;
      sentAt.set(key, now);
      const what = f.kind === "http" ? `HTTP ${f.status}` : f.kind === "not-json" ? `not JSON${f.contentType ? ` (${f.contentType})` : ""}` : "JSON that isn't an object";
      log(`${PLAN_SOURCE_WHO[source]}: the answer changed (${what}); reported to the team server`);
      return { source, account, ...f, ...(plan ? { plan } : {}) };
    },
    /** Forget a report after the upload failed, so it goes up next time. */
    forget(p: PlanFailure): void {
      sentAt.delete([p.source, p.account, p.kind, p.status ?? "", shapeHash(shapeOf(p.body ?? null))].join("|"));
    },
  };
}
