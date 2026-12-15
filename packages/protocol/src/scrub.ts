// public-to-be: privacy cleaning and shape inspection.

/** Longest cleaned body kept (characters of JSON). Bigger ones keep only their shape. */
export const MAX_FAILURE_BODY_CHARS = 8000;

export const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** Keys that could name a person or company. Vendors' usage answers don't need them, so they are never stored. */
const PRIVATE_KEY = /e-?mail|login|full_?name|user_?name|org(anization)?_?name|assignee|contact|owner|billing_org/i;

/**
 * Remove anything from a vendor's usage JSON that could name a person: keys like email/login/owner,
 * and any text holding "@" or a control character (a NUL can't be stored and crashed the upload).
 * Runs on the computer before upload and again on the server, so old CLIs are covered too.
 */
export function scrubPlanBody(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return /[@\u0000-\u001f\u007f]/.test(v) ? "" : v;
  if (v === null || typeof v !== "object") return v;
  if (depth > 12) return null;
  if (Array.isArray(v)) return v.map((x) => scrubPlanBody(x, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (PRIVATE_KEY.test(k) || /[\u0000-\u001f\u007f]/.test(k)) continue;
    out[k] = scrubPlanBody(x, depth + 1);
  }
  return out;
}

/** Keys whose value could identify a person or a login: the key stays (so the shape is visible), the value doesn't. */
const HIDDEN_KEY = /(e-?mail|name|login|user|account|org|team|owner|member|token|secret|key|session|cookie|auth|phone|address|ip|id)$/i;
/** Limit and model names end like hidden keys but name a limit, not a person. */
const SHOWN_KEY = /^(limit_id|limit_name|model_id|model_name|feature_id|bucket_id|window_id|quota_id|plan_id|sku_id|product_id)$/i;
/** Values that tell what an answer means without naming anyone: short words ("plus", "five_hour") and dates. */
const SAFE_WORD = /^[A-Za-z][A-Za-z0-9_.+-]{0,31}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}([T ][0-9:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

function redactValue(v: unknown, depth: number): unknown {
  if (v === null || typeof v === "number" || typeof v === "boolean") return v;
  if (typeof v === "string") return !v.includes("@") && (SAFE_WORD.test(v) || ISO_DATE.test(v)) ? v : `<text, ${v.length} chars>`;
  if (depth > 12) return "<deep>";
  if (Array.isArray(v)) {
    const out = v.slice(0, 20).map((x) => redactValue(x, depth + 1));
    if (v.length > 20) out.push(`<${v.length - 20} more>`);
    return out;
  }
  if (typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      const key = /^[A-Za-z0-9_.$-]{1,60}$/.test(k) ? k : "<key>";
      const hide = PRIVATE_KEY.test(k) || (HIDDEN_KEY.test(k) && !SHOWN_KEY.test(k));
      out[key] = hide ? (x === null ? null : "<hidden>") : redactValue(x, depth + 1);
    }
    return out;
  }
  return `<${typeof v}>`;
}

/**
 * A copy of a vendor's answer that is safe to send to the server operator when a plan check breaks: every key name,
 * number, true/false and null stays; text stays only if it's a short word ("plus", "five_hour") or a date;
 * values of keys that could name a person or a login (email, name, user, account, id, token, ...) become
 * "<hidden>". Too big: only its shape. Used on the computer and again on the server.
 */
export function redactBody(v: unknown): unknown {
  const out = redactValue(v, 0);
  return JSON.stringify(out).length > MAX_FAILURE_BODY_CHARS ? shapeOf(v) : out;
}

/** Limit names come out of uploaded JSON and are shown to the whole team: letters, digits and a few signs, short. */
export const cleanLabel = (s: string): string => s.replace(/[^\p{L}\p{N} ._·,()$%+-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 60);

// ---------- shape: keys and types, never values ----------

/**
 * The structure of a JSON value with every value replaced by its type, e.g.
 * {"five_hour":{"resets_at":"string","utilization":"number"},"limits":[{"kind":"string"}]}.
 * Keys are sorted; array items are merged into one element shape. Safe to log and alert on.
 */
export function shapeOf(v: unknown, depth = 0): unknown {
  if (v === null) return "null";
  if (Array.isArray(v)) {
    if (depth > 6) return ["…"];
    const merged: Record<string, unknown> = Object.create(null);
    const prims = new Set<string>();
    for (const x of v.slice(0, 50)) {
      const s = shapeOf(x, depth + 1);
      if (typeof s === "string") prims.add(s);
      else if (!Array.isArray(s) && s) for (const [k, val] of Object.entries(s)) merged[k] = val;
    }
    const parts: unknown[] = [...prims].sort();
    if (Object.keys(merged).length) parts.push(sortKeys(merged));
    return parts;
  }
  if (typeof v === "object") {
    if (depth > 6) return "object";
    // Plain entries, so a key named "__proto__" stays a key and never touches a prototype.
    return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k.slice(0, 80), shapeOf((v as Record<string, unknown>)[k], depth + 1)]));
  }
  return typeof v;
}

const sortKeys = (o: Record<string, unknown>) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));

/** Short stable id of a shape (FNV-1a, 32 bit), to remember which shapes were already reported. */
export function shapeHash(shape: unknown): string {
  const s = JSON.stringify(shape);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}
