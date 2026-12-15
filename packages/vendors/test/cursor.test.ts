import { describe, expect, it } from "vitest";
import { aggregateDaily, csvRows, cursorModelId, findPrice, parseCursorCsv } from "../src/index.js";
import { parseAccountUpload } from "@puffinwatch/protocol";

const CSV = [
  '"Date","User","Kind","Model","Max Mode","Input (w/ Cache Write)","Input (w/o Cache Write)","Cache Read","Output Tokens","Total Tokens","Cost"',
  '"2026-12-08T10:15:00.000Z","dev@example.com","Included","claude-4.5-sonnet-thinking","No","1500","1000","20000","300","21800",""',
  '"2026-12-08T11:00:00.000Z","dev@example.com","Included","Composer 2.5 (Fast)","No","2,000","2,000","0","100","2100","Included"',
  '"2026-12-08 12:00:00","dev@example.com","Errored, Not Charged","auto","No","0","0","0","0","0","0"',
  '"","dev@example.com","Included","gpt-6.2-sol","No","1","1","0","1","2",""',
].join("\r\n");

describe("Cursor CSV", () => {
  it("splits quoted CSV with commas, doubled quotes and CRLF", () => {
    expect(csvRows('a,"b,c","d ""e"""\r\n1,2,3\n')).toEqual([
      ["a", "b,c", 'd "e"'],
      ["1", "2", "3"],
    ]);
  });

  it("reads only date, model and tokens; splits cache writes out of input", () => {
    const r = parseCursorCsv(CSV);
    if (!r.ok) throw new Error(r.error);
    expect(r.skipped).toBe(1);
    expect(r.events).toHaveLength(3);
    const [a, b, c] = r.events;
    expect(a).toMatchObject({ tool: "cursor", model: "claude-sonnet-4-5", inputTokens: 1000, cacheWriteTokens: 500, cacheReadTokens: 20000, outputTokens: 300 });
    expect(a!.timestamp.toISOString()).toBe("2026-12-08T10:15:00.000Z");
    expect(b).toMatchObject({ model: "composer-2.5-fast", inputTokens: 2000 });
    expect(c!.timestamp.toISOString()).toBe("2026-12-08T12:00:00.000Z");
    // Nothing from the User column (or any other) ends up in the events.
    expect(JSON.stringify(r.events)).not.toContain("example.com");
  });

  it("rejects files that aren't Cursor's export", () => {
    expect(parseCursorCsv("name,amount\nx,1").ok).toBe(false);
    expect(parseCursorCsv("").ok).toBe(false);
  });

  it("maps Cursor model names to price table ids", () => {
    expect(cursorModelId("claude-4.5-sonnet-thinking")).toBe("claude-sonnet-4-5");
    expect(cursorModelId("Claude Opus 5.5 (Anthropic)")).toBe("claude-opus-5-5");
    expect(cursorModelId("claude-opus-5.5-max")).toBe("claude-opus-5-5");
    expect(cursorModelId("GPT-6.2 Sol")).toBe("gpt-6.2-sol");
    expect(cursorModelId("Grok 4.7 500k (Fast)")).toBe("grok-4.7-500k-fast");
    expect(cursorModelId("Cursor Grok 4.6 Medium")).toBe("grok-4.6");
    expect(cursorModelId("cursor-grok-4.6-medium")).toBe("grok-4.6");
    expect(cursorModelId("Grok Build Grok 4.6 Medium")).toBe("grok-4.6");
    expect(cursorModelId("  ")).toBe("");
    // A mid-name "fast" is part of the model name, not a speed mode: not re-appended as "grok-code-1-fast".
    expect(cursorModelId("grok-code-fast-1")).toBe("grok-code-fast-1");
    expect(cursorModelId("grok-4-fast")).toBe("grok-4-fast");
    expect(cursorModelId("Grok 4.7 Fast")).toBe("grok-4.7-fast");
    for (const m of ["claude-sonnet-4-5", "claude-opus-5-5", "gpt-6.2-sol", "composer-2.5", "composer-2.5-fast", "grok-4.7-500k-fast", "grok-4.5", "grok-4.6", "grok-4.6-fast", "grok-4.7-fast", "auto"])
      expect(findPrice(m), m).not.toBeNull();
    expect(findPrice("composer-2.5-fast")!.input).toBe(3);
    expect(findPrice("grok-4.7-fast")!.output).toBe(12);
    expect(findPrice("grok-4.7-500k-fast")!.output).toBe(18);
    expect(findPrice("grok-4.5-fast")!.output).toBe(18);
  });

  it("aggregates into rows the upload gate accepts", () => {
    const r = parseCursorCsv(CSV);
    if (!r.ok) throw new Error(r.error);
    const days = aggregateDaily(r.events, "UTC");
    expect(days.every((d) => d.estimatedCostUsd !== null)).toBe(true);
    const ok = parseAccountUpload({ schema: 1, tool: "cursor", account: "0123456789abcdef", pricesUpdated: "2026-12-08", days });
    expect(ok.ok).toBe(true);
    expect(parseAccountUpload({ schema: 1, tool: "cursor", account: "dev@example.com", days }).ok).toBe(false);
    expect(parseAccountUpload({ schema: 1, tool: "codex", account: "0123456789abcdef", days }).ok).toBe(false);
    expect(parseAccountUpload({ schema: 1, tool: "cursor", account: "0123456789abcdef", days: [{ ...days[0], tool: "codex" }] }).ok).toBe(false);
  });
});
