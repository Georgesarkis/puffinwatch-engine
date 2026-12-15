import { obj, scrubPlanBody } from "../scrub.js";

const cleanName = (v: unknown, max: number): string | undefined => {
  if (typeof v !== "string") return undefined;
  const s = v.replace(/&/g, " and ").replace(/[^A-Za-z0-9 _-]/g, "").replace(/\s+/g, " ").trim().slice(0, max).trim();
  return s || undefined;
};
const ALLOW = new Set([
  "groups", "buckets", "quota", "display_name", "displayName", "bucket_id", "bucketId",
  "group_bucket_id", "groupBucketId", "window", "limit", "remaining_fraction", "remainingFraction",
  "remaining_amount", "remainingAmount", "quota_remaining", "quotaRemaining", "reset_time", "resetTime",
  "reset_in_seconds", "resetInSeconds", "disabled", "is_exception_group", "isExceptionGroup",
  "plan_tier", "planTier", "tier_display_name", "tierDisplayName", "model_display_name", "modelDisplayName",
]);
const QUOTA_VALUE = /^(remaining_fraction|remainingFraction|remaining_amount|remainingAmount|quota_remaining|quotaRemaining|reset_time|resetTime|reset_in_seconds|resetInSeconds)$/;
const DYNAMIC_KEY = /^[A-Za-z0-9._-]{1,60}$/;

function walk(v: unknown, depth: number, parentKey: string): unknown {
  if (depth > 6) return null;
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => walk(x, depth + 1, parentKey));
  if (typeof v === "string") return parentKey === "reset_time" || parentKey === "resetTime" ? v.slice(0, 40) : (cleanName(v, 60) ?? "");
  if (typeof v === "number" || typeof v === "boolean") return v;
  const root = obj(v);
  if (!root) return null;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(root)) {
    if (parentKey === "quota") {
      if (!DYNAMIC_KEY.test(k)) continue;
      const walked = obj(walk(x, depth + 1, k));
      if (walked && Object.keys(walked).some((qk) => QUOTA_VALUE.test(qk))) out[k] = walked;
      continue;
    }
    if (!ALLOW.has(k)) continue;
    out[k] = walk(x, depth + 1, k);
  }
  return out;
}

function hasQuotaValue(v: unknown, depth = 0): boolean {
  if (depth > 6 || v === null || typeof v !== "object") return false;
  if (Array.isArray(v)) return v.some((x) => hasQuotaValue(x, depth + 1));
  const r = v as Record<string, unknown>;
  if (Object.keys(r).some((k) => QUOTA_VALUE.test(k))) return true;
  return Object.values(r).some((x) => hasQuotaValue(x, depth + 1));
}

const READABLE = /^(groups|buckets|quota|plan_tier|planTier|tier_display_name|tierDisplayName)$/;
export function antigravityPlanPart(answer: unknown): Record<string, unknown> {
  const root = obj(answer) ?? {};
  const part = (obj(walk(root, 0, "")) ?? {}) as Record<string, unknown>;
  if (!hasQuotaValue(part) && !Object.keys(part).some((k) => READABLE.test(k))) {
    const keys = Object.keys(root).filter((k) => /^[A-Za-z_]{1,40}$/.test(k)).slice(0, 40);
    return scrubPlanBody({ unrecognized: keys }) as Record<string, unknown>;
  }
  return scrubPlanBody(part) as Record<string, unknown>;
}

export function antigravityPlanOf(body: unknown): string | undefined {
  const root = obj(body) ?? {};
  const tier = typeof root.plan_tier === "string" ? root.plan_tier : typeof root.tier_display_name === "string" ? root.tier_display_name : typeof root.planTier === "string" ? root.planTier : root.tierDisplayName;
  const name = cleanName(tier, 20);
  return name ? name.toLowerCase().replace(/ +/g, "_") : undefined;
}
