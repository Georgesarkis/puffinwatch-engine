import type { PlanPayloadItem, UploadPayload } from "@puffinwatch/protocol";

/** Remember only data that the server accepted. */
export function sentCache(resendMs: number) {
  const usage = new Map<string, string>();
  const plans = new Map<string, string>();
  const planTimes = new Map<string, number>();
  const usageKey = (d: UploadPayload["days"][number]) => `${d.date}|${d.tool}|${d.model}|${d.account ?? ""}|${d.provider ?? ""}`;
  const planKey = (i: PlanPayloadItem) => `${i.source}|${i.account}`;
  const planValue = (i: PlanPayloadItem) => JSON.stringify([i.body, i.plan]);
  return {
    usageChanged: (days: UploadPayload["days"]) => days.some((d) => usage.get(usageKey(d)) !== JSON.stringify(d)),
    sentUsage: (days: UploadPayload["days"]) => { for (const d of days) usage.set(usageKey(d), JSON.stringify(d)); },
    planChanged: (item: PlanPayloadItem) => plans.get(planKey(item)) !== planValue(item),
    planDue: (item: PlanPayloadItem, now: number, logCodex: boolean) =>
      plans.get(planKey(item)) !== planValue(item) || (!logCodex && now - (planTimes.get(planKey(item)) ?? 0) >= resendMs * 0.9),
    sentPlans: (items: PlanPayloadItem[], now: number) => {
      for (const item of items) {
        plans.set(planKey(item), planValue(item));
        planTimes.set(planKey(item), now);
      }
    },
  };
}
