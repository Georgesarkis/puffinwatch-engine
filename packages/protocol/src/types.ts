import type { Provider } from "./tools.js";

/** The AI coding tools PuffinWatch knows how to read. */
export type Tool = "claude-code" | "codex" | "cursor" | "copilot" | "gemini-cli" | "antigravity" | "opencode" | "windsurf";

/**
 * One model response, reduced to counts. This is the most detailed record
 * PuffinWatch ever holds, and it never contains prompts, code or file paths.
 */
export interface UsageEvent {
  tool: Tool;
  model: string;
  timestamp: Date;
  /** Fresh (non-cached) input tokens. */
  inputTokens: number;
  outputTokens: number;
  /** Tokens written to the prompt cache (Claude) — billed at a premium. */
  cacheWriteTokens: number;
  /** Tokens served from the prompt cache — billed at a discount. */
  cacheReadTokens: number;
  /** Reasoning tokens, already included in outputTokens where the vendor bills them as output. */
  reasoningTokens: number;
  /** Claude Code login name ("default" = ~/.claude, "work" = ~/.claude-work). Only on claude-code; missing = not split. */
  account?: string;
  /** OpenCode provider (a fixed enum, see tools.ts). Only on opencode; missing = not split. */
  provider?: Provider;
}

/** What leaves the machine: one row per day, tool and model. */
export interface DailyAggregate {
  /** Local calendar date, YYYY-MM-DD. */
  date: string;
  tool: Tool;
  model: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  /** Estimated API-equivalent cost in USD, or null when the model has no known price. */
  estimatedCostUsd: number | null;
  /** Claude Code login name ("default" = ~/.claude, "work" = ~/.claude-work). Only on claude-code; missing = not split. */
  account?: string;
  /** OpenCode provider (a fixed enum, see tools.ts). Only on opencode; missing = not split. */
  provider?: Provider;
}

/** The moment a tool told the user they had hit a plan limit. Holds no message text. */
export interface LimitHit {
  tool: Tool;
  at: Date;
  /** "session" = the 5-hour limit, "weekly" = the 7-day limit. */
  scope: "session" | "weekly" | "unknown";
  resetsAt: Date | null;
}

/** A tool's own report of how much of a rate-limit window is used (Codex logs these). */
export interface RateLimitSnapshot {
  tool: Tool;
  at: Date;
  windowMinutes: number;
  /** Display name when the vendor names the window, e.g. "Weekly · Opus". */
  label?: string;
  /** "plan" = the vendor's account-wide number (includes web, mobile and cloud use). */
  source?: "plan" | "log";
  /** 0..100 */
  usedPercent: number;
  /** No cap on this window (e.g. a Copilot seat that draws on a pooled org allotment): show what was used, no percent or pace. */
  uncapped?: boolean;
  resetsAt: Date | null;
}

export interface PushLogin {
  key: string;
  account: string;
  snapshots: RateLimitSnapshot[];
}
