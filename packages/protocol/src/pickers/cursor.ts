import { obj, scrubPlanBody } from "../scrub.js";

const KEEP = /^(billingCycleStart|billingCycleEnd|membershipType|limitType|isUnlimited|individualUsage|teamUsage|planUsage|spendLimitUsage|plan|onDemand|overall|pooled|enabled|used|limit|remaining|breakdown|included|bonus|total|totalPercentUsed|autoPercentUsed|apiPercentUsed|totalSpend|individualLimit|individualUsed|pooledLimit|pooledUsed|pooledRemaining|limitType)$/;

/** Only the plan-usage part of Cursor's answers, safe to upload. */
export function cursorPlanPart(period: unknown, summary: unknown): Record<string, unknown> {
  const keep = (v: unknown, depth: number): unknown => {
    if (typeof v === "string") return v.slice(0, 40);
    if (typeof v === "number" || typeof v === "boolean" || v === null) return v;
    const r = obj(v);
    if (!r || depth > 3) return null;
    return Object.fromEntries(Object.entries(r).filter(([k]) => KEEP.test(k)).map(([k, x]) => [k, keep(x, depth + 1)]));
  };
  const out: Record<string, unknown> = {};
  if (obj(period)) out.period = keep(period, 0);
  if (obj(summary)) out.summary = keep(summary, 0);
  return scrubPlanBody(out) as Record<string, unknown>;
}

export function cursorPlanOf(body: unknown): string | undefined {
  const t = obj(obj(body)?.summary)?.membershipType;
  return typeof t === "string" && /^[A-Za-z0-9_-]{1,20}$/.test(t) ? t.toLowerCase() : undefined;
}
