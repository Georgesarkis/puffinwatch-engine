import { obj, scrubPlanBody } from "../scrub.js";

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const cleanName = (v: unknown, max: number): string | undefined => {
  if (typeof v !== "string") return undefined;
  const s = v.replace(/[^A-Za-z0-9 _-]/g, "").replace(/\s+/g, " ").trim().slice(0, max).trim();
  return s || undefined;
};
const NUMBERS = ["dailyQuotaRemainingPercent", "weeklyQuotaRemainingPercent", "dailyQuotaResetAtUnix", "weeklyQuotaResetAtUnix", "overageBalanceMicros", "availableFlexCredits"] as const;

export function windsurfPlanPart(answer: unknown): Record<string, unknown> {
  const root = obj(answer) ?? {};
  const us = obj(root.userStatus) ?? root;
  const ps = obj(us.planStatus);
  const part: Record<string, unknown> = {};
  if (ps) {
    const planStatus: Record<string, unknown> = {};
    for (const k of NUMBERS) {
      const n = num(ps[k]);
      if (n !== null) planStatus[k] = n;
    }
    const pi = obj(ps.planInfo);
    if (pi) {
      const planInfo: Record<string, unknown> = {};
      const name = cleanName(pi.planName, 20);
      if (name) planInfo.planName = name;
      const billing = cleanName(pi.billingStrategy, 40);
      if (billing) planInfo.billingStrategy = billing;
      if (pi.hideDailyQuota === true) planInfo.hideDailyQuota = true;
      if (pi.hideWeeklyQuota === true) planInfo.hideWeeklyQuota = true;
      planStatus.planInfo = planInfo;
    }
    part.planStatus = planStatus;
  }
  const tier = cleanName(us.teamsTier, 40);
  if (tier) part.teamsTier = tier;
  return scrubPlanBody({ userStatus: part }) as Record<string, unknown>;
}

export function windsurfPlanOf(body: unknown): string | undefined {
  const root = obj(body);
  const status = root ? obj(root.userStatus) ?? root : null;
  const name = cleanName(obj(obj(status?.planStatus)?.planInfo)?.planName, 20);
  return name ? name.toLowerCase().replace(/ +/g, "_") : undefined;
}
