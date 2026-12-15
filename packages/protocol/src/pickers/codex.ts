import { obj, scrubPlanBody } from "../scrub.js";

/** Names of the buckets the endpoint returned (for doctor), without values. */
export function bucketNames(body: unknown): string[] {
  const root = obj(body);
  if (!root) return [];
  return Object.entries(root).map(([k, v]) => {
    if (Array.isArray(v)) {
      const first = obj(v[0]);
      return `${k}[${v.length}${first ? ` of {${Object.keys(first).join(",")}}` : ""}]`;
    }
    const o = obj(v);
    if (!o) return `${k}=${v === null ? "null" : typeof v}`;
    return typeof o.utilization === "number" ? k : `${k}{${Object.keys(o).join(",")}}`;
  });
}

/** Only quota fields leave the computer. */
export function codexUsagePart(answer: unknown): Record<string, unknown> {
  const root = obj(answer) ?? {};
  const part: Record<string, unknown> = {};
  for (const k of ["plan_type", "rate_limit", "additional_rate_limits", "credits", "rate_limit_reached_type"]) {
    if (root[k] !== undefined) part[k] = root[k];
  }
  return scrubPlanBody(part) as Record<string, unknown>;
}
