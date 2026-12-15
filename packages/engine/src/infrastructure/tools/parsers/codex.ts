import { homedir } from "node:os";
import { join } from "node:path";
import type { UsageEvent } from "@puffinwatch/protocol";
import { findJsonl, isDir, num, obj, readJsonl } from "./files.js";

/** Codex CLI keeps rollouts under $CODEX_HOME/sessions (default ~/.codex/sessions). */
export async function codexDirs(env: NodeJS.ProcessEnv = process.env, home = homedir()): Promise<string[]> {
  const p = codexCandidates(env, home)[0]!;
  return (await isDir(p)) ? [p] : [];
}

/** The candidate sessions folder, whether or not it exists yet (so the agent can wait for it). */
export function codexCandidates(env: NodeJS.ProcessEnv = process.env, home = homedir()): string[] {
  const root = env.CODEX_HOME || join(home, ".codex");
  return [join(root, "sessions")];
}

interface TokenUsage {
  input: number;
  cached: number;
  output: number;
  reasoning: number;
}

function readUsage(u: unknown): TokenUsage | null {
  const o = obj(u);
  if (!o) return null;
  return {
    input: num(o.input_tokens),
    cached: num(o.cached_input_tokens),
    output: num(o.output_tokens),
    reasoning: num(o.reasoning_output_tokens),
  };
}

/**
 * Parse one Codex rollout file. Codex writes `turn_context` lines with the model,
 * and `event_msg` lines of type `token_count` with per-turn (`last_token_usage`)
 * and running (`total_token_usage`) counts. OpenAI counts cached tokens inside
 * input_tokens, so fresh input = input - cached.
 */
export function parseCodexLines(lines: unknown[], fallbackModel = "gpt-unknown"): UsageEvent[] {
  const events: UsageEvent[] = [];
  let model = fallbackModel;
  let prevTotal: TokenUsage | null = null;
  for (const line of lines) {
    const o = obj(line);
    const payload = obj(o?.payload);
    if (!o || !payload) continue;
    if ((o.type === "turn_context" || o.type === "session_meta") && typeof payload.model === "string") {
      model = payload.model;
      continue;
    }
    if (o.type !== "event_msg" || payload.type !== "token_count") continue;
    const info = obj(payload.info);
    if (!info || typeof o.timestamp !== "string") continue;
    const ts = new Date(o.timestamp);
    if (Number.isNaN(ts.getTime())) continue;

    const total = readUsage(info.total_token_usage);
    let turn = readUsage(info.last_token_usage);
    if (!turn && total) {
      turn = prevTotal
        ? {
            input: Math.max(0, total.input - prevTotal.input),
            cached: Math.max(0, total.cached - prevTotal.cached),
            output: Math.max(0, total.output - prevTotal.output),
            reasoning: Math.max(0, total.reasoning - prevTotal.reasoning),
          }
        : total;
    }
    // Codex repeats the last token_count when nothing new happened; skip those.
    const repeated =
      total && prevTotal && total.input === prevTotal.input && total.output === prevTotal.output;
    if (total) prevTotal = total;
    if (!turn || repeated) continue;
    if (turn.input + turn.output === 0) continue;

    events.push({
      tool: "codex",
      model,
      timestamp: ts,
      inputTokens: Math.max(0, turn.input - turn.cached),
      outputTokens: turn.output,
      cacheWriteTokens: 0,
      cacheReadTokens: turn.cached,
      reasoningTokens: turn.reasoning,
    });
  }
  return events;
}

/** The newest raw `rate_limits` object in these lines, untouched (percentages, windows, reset times only). */
export function latestCodexRateLimits(lines: unknown[]): { at: Date; body: Record<string, unknown> } | null {
  let best: { at: Date; body: Record<string, unknown> } | null = null;
  for (const line of lines) {
    const o = obj(line);
    const payload = obj(o?.payload);
    if (!o || !payload || o.type !== "event_msg" || payload.type !== "token_count") continue;
    const rl = obj(payload.rate_limits);
    if (!rl || typeof o.timestamp !== "string") continue;
    const at = new Date(o.timestamp);
    if (Number.isNaN(at.getTime())) continue;
    if (!best || at >= best.at) best = { at, body: rl };
  }
  return best;
}

export interface CodexLoad {
  events: UsageEvent[];
  /** Newest raw rate_limits object, for upload to the team server. */
  rawRateLimits: { at: Date; body: Record<string, unknown> } | null;
}

export async function loadCodex(dirs: string[], modifiedSince?: number): Promise<CodexLoad> {
  const events: UsageEvent[] = [];
  let rawRateLimits: CodexLoad["rawRateLimits"] = null;
  for (const dir of dirs) {
    for (const file of await findJsonl(dir, modifiedSince)) {
      try {
        const lines: unknown[] = [];
        for await (const line of readJsonl(file)) lines.push(line);
        events.push(...parseCodexLines(lines));
        const rl = latestCodexRateLimits(lines);
        if (rl && (!rawRateLimits || rl.at >= rawRateLimits.at)) rawRateLimits = rl;
      } catch {
        // A file that vanished or can't be read mid-session: skip it, keep the rest.
      }
    }
  }
  return { events, rawRateLimits };
}
