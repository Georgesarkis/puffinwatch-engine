import type { PlanSource } from "@puffinwatch/protocol";
import type { PlanCadenceOptions, PlanSourceAdapter, PlanReading, PlanMiss } from "../domain/ports.js";

export interface PlanState {
  askedAt: number;
  lastWhy: string;
  dirty: boolean;
  misses?: number;
}

/** Decide what to check without reading the clock or environment. */
export function due(adapters: readonly PlanSourceAdapter[], state: ReadonlyMap<PlanSource, PlanState>, now: number, opts: PlanCadenceOptions, env: NodeJS.ProcessEnv): PlanSourceAdapter[] {
  return adapters.filter((adapter) => {
    if (adapter.disabledBy && env[adapter.disabledBy] === "1") return false;
    const current = state.get(adapter.source);
    const cadence = adapter.cadence(opts);
    const base = current?.dirty ? (cadence.afterEventMs ?? cadence.everyMs) : cadence.everyMs;
    const interval = current?.misses ? Math.max(base, Math.min(600_000, cadence.everyMs * 2 ** current.misses)) : base;
    return now - (current?.askedAt ?? 0) >= interval;
  });
}

/** Keep per-source scheduling state inside one agent run. */
export function planPolicy() {
  const state = new Map<PlanSource, PlanState>();
  const get = (source: PlanSource): PlanState => {
    let value = state.get(source);
    if (!value) {
      value = { askedAt: 0, lastWhy: "", dirty: false };
      state.set(source, value);
    }
    return value;
  };
  return {
    due: (adapters: readonly PlanSourceAdapter[], now: number, opts: PlanCadenceOptions, env: NodeJS.ProcessEnv) => due(adapters, state, now, opts, env),
    get,
    markDirty: (source: PlanSource) => { get(source).dirty = true; },
    reset: (source: PlanSource) => { get(source).askedAt = 0; },
    asked: (source: PlanSource, now: number) => { Object.assign(get(source), { askedAt: now, dirty: false }); },
    result: (adapter: PlanSourceAdapter, readings: readonly (PlanReading | PlanMiss)[]): "started" | "ended" | null => {
      const current = get(adapter.source);
      const before = current.misses ?? 0;
      if (adapter.backoff === false) return null;
      if (readings.some((r) => r.ok)) current.misses = 0;
      else if (readings.length && readings.every((r) => !r.ok && (r.reason === "unreachable" || r.problem === "unreachable"))) current.misses = Math.min(before + 1, 30);
      if (!before && current.misses) return "started";
      if (before && !current.misses) return "ended";
      return null;
    },
  };
}
