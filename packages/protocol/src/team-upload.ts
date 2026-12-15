import type { DailyAggregate, Tool } from "./types.js";
import { ACCOUNT_TOOLS } from "./account-upload.js";
import { parseUpload } from "./upload.js";

/** The who-hash on the wire: sha256 hex, first 32 characters. */
export const WHO_RE = /^[a-f0-9]{32}$/;

export interface TeamAccountUploadPayload {
  schema: 1;
  tool: Tool;
  pricesUpdated: string;
  people: { who: string; days: DailyAggregate[] }[];
}

export const MAX_TEAM_PEOPLE = 500;

export function parseTeamAccountUpload(body: unknown, now = new Date()): { ok: true; payload: TeamAccountUploadPayload } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "body must be a JSON object" };
  const b = body as Record<string, unknown>;
  if (b.schema !== 1) return { ok: false, error: "unsupported schema; update the PuffinWatch CLI" };
  if (!ACCOUNT_TOOLS.includes(b.tool as Tool)) return { ok: false, error: "unknown tool" };
  const tool = b.tool as Tool;
  if (!Array.isArray(b.people)) return { ok: false, error: "people must be an array" };
  if (b.people.length < 1 || b.people.length > MAX_TEAM_PEOPLE) return { ok: false, error: `people must have 1..${MAX_TEAM_PEOPLE} entries` };
  const seen = new Set<string>();
  const people: { who: string; days: DailyAggregate[] }[] = [];
  let pricesUpdated = "unknown";
  for (const [i, raw] of b.people.entries()) {
    const p = (raw ?? {}) as Record<string, unknown>;
    if (typeof p.who !== "string" || !WHO_RE.test(p.who)) return { ok: false, error: `person ${i}: bad who` };
    if (seen.has(p.who)) return { ok: false, error: `person ${i}: duplicate who` };
    seen.add(p.who);
    const inner = parseUpload({ schema: 1, pricesUpdated: b.pricesUpdated, days: p.days }, now);
    if (!inner.ok) return { ok: false, error: `person ${i}: ${inner.error}` };
    if (inner.payload.days.some((d) => d.tool !== tool)) return { ok: false, error: `person ${i}: rows must all be for the same tool` };
    pricesUpdated = inner.payload.pricesUpdated;
    people.push({ who: p.who, days: inner.payload.days });
  }
  return { ok: true, payload: { schema: 1, tool, pricesUpdated, people } };
}
