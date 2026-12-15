import { obj, scrubPlanBody } from "../scrub.js";

/** Top-level keys retained from GitHub's answer. */
export const COPILOT_KEEP_KEY = /^(copilot_plan|access_type_sku|token_based_billing|quota_.*|.*_quotas?|limited_user_reset_date|.*credits?.*|.*billing.*)$/;

/** Only the quota part of GitHub's answer, safe to upload. Strings inside are cut short. */
export function copilotQuotaPart(body: unknown): Record<string, unknown> {
  const root = obj(body) ?? {};
  const clip = (v: unknown, depth: number): unknown => {
    if (typeof v === "string") return v.slice(0, 40);
    if (typeof v === "number" || typeof v === "boolean" || v === null) return v;
    if (depth > 3) return null;
    if (Array.isArray(v)) return v.slice(0, 20).map((x) => clip(x, depth + 1));
    const r = obj(v);
    return r ? Object.fromEntries(Object.entries(r).map(([k, x]) => [k.slice(0, 60), clip(x, depth + 1)])) : null;
  };
  return scrubPlanBody(Object.fromEntries(Object.entries(root).filter(([k]) => COPILOT_KEEP_KEY.test(k)).map(([k, v]) => [k, clip(v, 0)]))) as Record<string, unknown>;
}
