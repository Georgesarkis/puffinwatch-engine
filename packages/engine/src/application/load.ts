import type { UsageEvent } from "@puffinwatch/protocol";
import type { UsageSourceAdapter } from "../domain/ports.js";

export interface LoadResult {
  events: UsageEvent[];
  /** Newest raw Codex rate_limits object (uploaded as-is; the server parses it). */
  codexRateLimits: { at: Date; body: Record<string, unknown> } | null;
  sources: { tool: string; dirs: string[]; events: number }[];
}

export async function loadAll(USAGE_ADAPTERS: readonly UsageSourceAdapter[], env: NodeJS.ProcessEnv, modifiedSince?: number): Promise<LoadResult> {
  const dirs = await Promise.all(USAGE_ADAPTERS.map((adapter) => adapter.dirs(env)));
  const results = await Promise.all(USAGE_ADAPTERS.map((adapter, i) => adapter.load(dirs[i], modifiedSince, env)));
  return {
    events: results.flatMap((result) => result.events),
    codexRateLimits: results.find((_, i) => USAGE_ADAPTERS[i].tool === "codex")?.rawRateLimits ?? null,
    sources: USAGE_ADAPTERS.map((adapter, i) => ({ tool: adapter.tool, dirs: dirs[i].map(({ dir }) => dir), events: results[i].events.length })),
  };
}
