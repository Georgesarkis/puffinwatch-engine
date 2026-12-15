import { type Tool, type UsageEvent } from "@puffinwatch/protocol";
import { aggregateDaily, estimateCost, localDate, PRICES_UPDATED } from "@puffinwatch/vendors";
import { fmtTokens, fmtUsd, table } from "./format.js";

export interface StatusOptions {
  now?: Date;
  /** Which tools to show (default: Claude Code and Codex). */
  tools?: Tool[];
  /** Account name shown after "Claude Code", e.g. "work". */
  claudeAccount?: string;
  /** Print the closing price note (default true). */
  footer?: boolean;
}
const TOOL_NAMES: Record<Tool, string> = { "claude-code": "Claude Code", codex: "Codex", cursor: "Cursor", copilot: "GitHub Copilot", "gemini-cli": "Gemini CLI", antigravity: "Antigravity (beta)", opencode: "OpenCode", windsurf: "Windsurf (Devin, beta)" };

export function renderStatus(events: UsageEvent[], opts: StatusOptions = {}): string {
  const now = opts.now ?? new Date();
  const today = localDate(now);
  const lines: string[] = [];
  const tools: Tool[] = opts.tools ?? ["claude-code", "codex"];

  for (const tool of tools) {
    const toolEvents = events.filter((e) => e.tool === tool);
    if (toolEvents.length === 0) continue;
    const todayCost = toolEvents
      .filter((e) => localDate(e.timestamp) === today)
      .reduce((s, e) => s + (estimateCost(e) ?? 0), 0);

    const acct = tool === "claude-code" && opts.claudeAccount ? ` \u00b7 ${opts.claudeAccount}` : "";
    const weekStart = new Date(now);
    weekStart.setHours(0, 0, 0, 0);
    weekStart.setDate(weekStart.getDate() - (weekStart.getDay() + 6) % 7);
    const weekCost = toolEvents.filter((e) => e.timestamp >= weekStart && e.timestamp <= now)
      .reduce((s, e) => s + (estimateCost(e) ?? 0), 0);
    lines.push(`${TOOL_NAMES[tool]}${acct}   today ~ ${fmtUsd(todayCost)}   this week ~ ${fmtUsd(weekCost)}`);
  }

  if (lines.length === 0) return opts.footer === false ? "" : "No Claude Code or Codex usage found on this machine.";
  if (opts.footer !== false) lines.push("", `Dollar amounts are API list-price estimates (prices from ${PRICES_UPDATED}).`);
  return lines.join("\n").trimStart();
}

export function renderDaily(events: UsageEvent[], days: number, now: Date = new Date()): string {
  const since = localDate(new Date(now.getTime() - (days - 1) * 86_400_000));
  const rows = aggregateDaily(events).filter((r) => r.date >= since);
  if (rows.length === 0) return `No usage in the last ${days} days.`;
  const total = rows.reduce((s, r) => s + (r.estimatedCostUsd ?? 0), 0);
  const body = rows.map((r) => [
    r.date,
    TOOL_NAMES[r.tool],
    r.model,
    String(r.requests),
    fmtTokens(r.inputTokens),
    fmtTokens(r.outputTokens),
    fmtTokens(r.cacheWriteTokens),
    fmtTokens(r.cacheReadTokens),
    fmtUsd(r.estimatedCostUsd),
  ]);
  const head = ["Date", "Tool", "Model", "Reqs", "Input", "Output", "Cache w", "Cache r", "Est. $"];
  return (
    table(head, body, [3, 4, 5, 6, 7, 8]) +
    `\n\nTotal ~ ${fmtUsd(total)} over ${days} days (API list-price estimate, prices from ${PRICES_UPDATED}).`
  );
}

/** Exactly what would be uploaded to a team dashboard: daily counts, nothing else. */
export function renderExport(events: UsageEvent[]): string {
  return JSON.stringify({ schema: 1, pricesUpdated: PRICES_UPDATED, days: aggregateDaily(events) }, null, 2);
}

/** Fixed output lines for `puffinwatch cursor-key`; the key itself is never in any of them. */
export const CURSOR_KEY_STATUS = {
  saved: "A Cursor team key is saved on this computer.",
  none: "No Cursor team key on this computer.",
} as const;

export const CURSOR_KEY_REMOVED = "Cursor team key removed from this computer.";

/** The beta note (first line) plus three short lines on where to make the key. */
export function cursorKeyExplain(): string {
  return [
    "Beta: not yet tested on a real Grok Build team. If Cursor refuses the key, nothing is saved.",
    "1. Open grok.com/dashboard/api-keys (Team tab) and make an API key.",
    '2. Give it the permission "view usage and spend".',
    "3. Pick the shortest expiry that suits you.",
  ].join("\n");
}

/** The fixed reason shown when Cursor refuses the key. Never any part of the key or the response text. */
export function cursorKeyProblem(code: string, detail?: string): string {
  switch (code) {
    case "bad-key":
      return "Cursor didn't accept the key (expired, revoked or missing the \"view usage and spend\" permission). Nothing was saved.";
    case "rate":
      return "Cursor said too many requests. Try again in a minute.";
    case "moved":
      return "Cursor redirected the request; the key was not sent. Nothing was saved.";
    case "http":
      return `Cursor answered ${detail ?? "an error"}. Nothing was saved.`;
    case "format":
      return "Cursor's answer couldn't be read. Nothing was saved.";
    case "network":
      return "Couldn't reach api.cursor.com. Nothing was saved.";
    default:
      return "Cursor didn't accept the key. Nothing was saved.";
  }
}
