import { describe, expect, it } from "vitest";
import type { UsageEvent } from "@puffinwatch/protocol";
import { renderDaily, renderStatus } from "../src/cli/commands.js";

const ev = (iso: string, over: Partial<UsageEvent> = {}): UsageEvent => ({
  tool: "claude-code",
  model: "claude-opus-5-5",
  timestamp: new Date(iso),
  inputTokens: 1000,
  outputTokens: 1000,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  reasoningTokens: 0,
  ...over,
});

describe("status", () => {
  it("shows spend without forecasting limits", () => {
    const events = Array.from({ length: 20 }, (_, i) =>
      ev(new Date(Date.parse("2026-12-07T08:00:00Z") + i * 2 * 60_000).toISOString()),
    );
    const out = renderStatus(events, { now: new Date("2026-12-07T08:40:00Z") });
    expect(out).toContain("Claude Code");
    expect(out).toContain("today ~ $");
    expect(out).toContain("this week ~ $");
    expect(out).not.toContain("limit");
  });

  it("handles no usage at all", () => {
    expect(renderStatus([])).toContain("No Claude Code or Codex usage");
  });
});

describe("daily", () => {
  it("lists rows and a total", () => {
    const out = renderDaily([ev("2026-12-07T12:00:00Z")], 7, new Date("2026-12-07T13:00:00Z"));
    expect(out).toContain("claude-opus-5-5");
    expect(out).toContain("Total ~ $0.02");
  });
});
