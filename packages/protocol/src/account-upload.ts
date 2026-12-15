import type { DailyAggregate, Tool } from "./types.js";
import { parseUpload } from "./upload.js";

/**
 * Usage that lives on the vendor's servers (one account, any number of computers), e.g. Cursor.
 * Several computers signed in to the same account would report the same numbers, so the server
 * keys these rows by person + tool + account instead of by computer, and the last report wins.
 *
 * `account` is an opaque hash made on the computer (never the vendor's user id, email or token).
 */
export interface AccountUploadPayload {
  schema: 1;
  tool: Tool;
  account: string;
  pricesUpdated: string;
  days: DailyAggregate[];
}

/** Tools whose usage is reported per account. Add a tool here when its source is a vendor API. */
export const ACCOUNT_TOOLS: Tool[] = ["cursor"];
export const ACCOUNT_KEY_RE = /^[a-f0-9]{16}$/;
/** The account key of a CSV a person uploaded on the dashboard (no account id is known). */
export const CSV_ACCOUNT = "csv";

export function parseAccountUpload(body: unknown, now = new Date()): { ok: true; payload: AccountUploadPayload } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "body must be a JSON object" };
  const b = body as Record<string, unknown>;
  if (!ACCOUNT_TOOLS.includes(b.tool as Tool)) return { ok: false, error: "unknown tool" };
  if (typeof b.account !== "string" || !ACCOUNT_KEY_RE.test(b.account)) return { ok: false, error: "bad account" };
  const inner = parseUpload({ schema: b.schema, pricesUpdated: b.pricesUpdated, days: b.days }, now);
  if (!inner.ok) return inner;
  if (inner.payload.days.some((d) => d.tool !== b.tool)) return { ok: false, error: "rows must all be for the same tool" };
  return { ok: true, payload: { ...inner.payload, tool: b.tool as Tool, account: b.account } };
}
