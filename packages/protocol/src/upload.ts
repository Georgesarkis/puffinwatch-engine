import type { DailyAggregate, Tool } from "./types.js";
import { isProvider, type Provider } from "./tools.js";

/**
 * The only thing the CLI ever sends to a team server: daily counts per tool and model.
 * No prompts, code, file paths, project names or machine names.
 */
export interface UploadPayload {
  schema: 1;
  pricesUpdated: string;
  days: DailyAggregate[];
}

export const MAX_UPLOAD_ROWS = 5000;
/** Distinct model ids in one upload. Real uploads have a handful; this stops a stolen token inventing thousands. */
export const MAX_UPLOAD_MODELS = 200;
/** Oldest day accepted: before any of the tracked tools had usage logs. */
export const MIN_UPLOAD_DATE = "2023-01-01";
/** Largest estimated cost of one row (the database column holds up to 99,999,999). */
export const MAX_ROW_COST_USD = 10_000_000;
const TOOLS: Tool[] = ["claude-code", "codex", "cursor", "gemini-cli", "antigravity", "opencode", "windsurf"];
// Model ids are short vendor names like "claude-opus-5-5" or "gpt-6.2-sol". Anything else is rejected,
// so free text can't be smuggled into the dashboard through this field.
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:\-/@]{0,79}$/;
/** A Claude login name, same rule as plan uploads (ACCOUNT_RE in plan.ts). */
export const LOGIN_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Most tokens of one kind for one model on one day: a trillion is far beyond any real use. */
export const MAX_ROW_COUNT = 1e12;
export const MAX_ROW_REQUESTS = 2_147_483_647;
const count = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAX_ROW_COUNT;

/** Validate an upload. Returns the clean rows or a reason; unknown fields are dropped. */
export function parseUpload(body: unknown, now = new Date()): { ok: true; payload: UploadPayload } | { ok: false; error: string } {
  if (!body || typeof body !== "object") return { ok: false, error: "body must be a JSON object" };
  const b = body as Record<string, unknown>;
  if (b.schema !== 1) return { ok: false, error: "unsupported schema; update the PuffinWatch CLI" };
  if (!Array.isArray(b.days)) return { ok: false, error: "days must be an array" };
  if (b.days.length > MAX_UPLOAD_ROWS) return { ok: false, error: `too many rows (max ${MAX_UPLOAD_ROWS})` };
  const days: DailyAggregate[] = [];
  const seen = new Set<string>();
  const models = new Set<string>();
  // Dates are the computer's local days, so allow a little ahead of UTC.
  const maxDate = new Date(now.getTime() + 2 * 86_400_000).toISOString().slice(0, 10);
  for (const [i, raw] of b.days.entries()) {
    const r = (raw ?? {}) as Record<string, unknown>;
    const bad = (what: string) => ({ ok: false as const, error: `row ${i}: ${what}` });
    if (typeof r.date !== "string" || !DATE_RE.test(r.date) || Number.isNaN(Date.parse(r.date))) return bad("bad date");
    if (r.date < MIN_UPLOAD_DATE || r.date > maxDate) return bad("date out of range");
    if (!TOOLS.includes(r.tool as Tool)) return bad("unknown tool");
    if (typeof r.model !== "string" || !MODEL_RE.test(r.model)) return bad("bad model id");
    if (r.account !== undefined && (r.tool !== "claude-code" || typeof r.account !== "string" || !LOGIN_RE.test(r.account))) return bad("bad account");
    if (r.provider !== undefined && (r.tool !== "opencode" || !isProvider(r.provider))) return bad("bad provider");
    models.add(r.model);
    if (models.size > MAX_UPLOAD_MODELS) return bad(`too many different models (max ${MAX_UPLOAD_MODELS})`);
    for (const k of ["requests", "inputTokens", "outputTokens", "cacheWriteTokens", "cacheReadTokens"] as const)
      if (!count(r[k])) return bad(`bad ${k}`);
    // The requests column is a 32-bit integer.
    if ((r.requests as number) > MAX_ROW_REQUESTS) return bad("bad requests");
    const cost = r.estimatedCostUsd;
    if (cost !== null && !(typeof cost === "number" && Number.isFinite(cost) && cost >= 0 && cost <= MAX_ROW_COST_USD)) return bad("bad estimatedCostUsd");
    const key = `${r.date}|${r.tool}|${r.model}|${r.account ?? ""}|${r.provider ?? ""}`;
    if (seen.has(key)) return bad("duplicate date, tool and model");
    seen.add(key);
    days.push({
      date: r.date,
      tool: r.tool as Tool,
      model: r.model,
      requests: r.requests as number,
      inputTokens: r.inputTokens as number,
      outputTokens: r.outputTokens as number,
      cacheWriteTokens: r.cacheWriteTokens as number,
      cacheReadTokens: r.cacheReadTokens as number,
      estimatedCostUsd: cost as number | null,
      ...(typeof r.account === "string" ? { account: r.account } : {}),
      ...(isProvider(r.provider) ? { provider: r.provider as Provider } : {}),
    });
  }
  const pricesUpdated = typeof b.pricesUpdated === "string" && DATE_RE.test(b.pricesUpdated) ? b.pricesUpdated : "unknown";
  return { ok: true, payload: { schema: 1, pricesUpdated, days } };
}

/**
 * The date|tool keys whose old unsplit rows should be replaced when an upload splits that day (Claude
 * `account`, OpenCode `provider`). A key is cleaned only when every row in the upload for it is split:
 * if any row for that date|tool has no split value, the upload itself owns that unsplit row, so deleting
 * the '' rows would remove data it just sent. Keys are returned as "date|tool".
 */
export function splitCleanupKeys(days: readonly DailyAggregate[], splitOf: (d: DailyAggregate) => string | undefined): string[] {
  const clean = new Map<string, boolean>();
  for (const d of days) {
    const key = `${d.date}|${d.tool}`;
    if (splitOf(d) === undefined) clean.set(key, false);
    else if (!clean.has(key)) clean.set(key, true);
  }
  return [...clean.entries()].filter(([, c]) => c).map(([k]) => k);
}
