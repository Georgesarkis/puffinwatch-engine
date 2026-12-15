import { describe, expect, it } from "vitest";
import {
  normalizeEmail,
  parseCursorTeamPage,
} from "../src/index.js";
import { parseTeamAccountUpload, WHO_RE } from "@puffinwatch/protocol";

const WHO = "a".repeat(32);

const page = {
  totalUsageEventsCount: 4,
  pagination: { numPages: 2, currentPage: 1, pageSize: 1000, hasNextPage: true, hasPreviousPage: false },
  usageEvents: [
    {
      timestamp: "1750979225854",
      userEmail: "dev1@example.com",
      conversationId: "8f2e4a1b-6c3d-4e5f-9a7b-2d1c8e6f4a3b",
      projectName: "Payments migration",
      repo: "github.com/your-org/your-repo",
      prAuthor: "alice",
      prNumber: 42,
      model: "claude-4.5-sonnet",
      kind: "Usage-based",
      chargedCents: 21.36,
      tokenUsage: { inputTokens: 126, outputTokens: 450, cacheWriteTokens: 6112, cacheReadTokens: 11964, totalCents: 20.18 },
      product: "cursor",
    },
    {
      timestamp: 1750979173824,
      userEmail: "dev2@example.com",
      conversationId: "another-conversation",
      model: "gpt-6.2-sol",
      tokenUsage: { inputTokens: "5805.6", outputTokens: 311, cacheWriteTokens: -3, cacheReadTokens: "not-a-number" },
    },
    {
      timestamp: "1750978912417",
      userEmail: "dev3@example.com",
      model: "composer-2.5",
      isTokenBasedCall: false,
      // No tokenUsage: request-based, still counts as a request with zero tokens.
    },
    { timestamp: "1750978339901", userEmail: "dev1@example.com", model: "claude-4-sonnet-thinking" },
    { timestamp: "not-a-timestamp", userEmail: "dev1@example.com", model: "gpt-6.2-sol" },
    { timestamp: "1750978339901", model: "gpt-6.2-sol" },
    { timestamp: "1750978339901", userEmail: "dev1@example.com", model: "   " },
  ],
};

describe("parseCursorTeamPage", () => {
  it("reads only timestamp, email, model and token counts", () => {
    const r = parseCursorTeamPage(page);
    if (!r.ok) throw new Error(r.error);
    expect(r.hasNext).toBe(true);
    expect(r.skipped).toBe(3); // bad timestamp, missing email, empty model
    expect(r.rows).toHaveLength(4);

    const [a, b, c, d] = r.rows;
    expect(a!.event).toMatchObject({
      tool: "cursor",
      model: "claude-sonnet-4-5",
      inputTokens: 126,
      outputTokens: 450,
      cacheWriteTokens: 6112,
      cacheReadTokens: 11964,
      reasoningTokens: 0,
    });
    expect(a!.event.timestamp.getTime()).toBe(1750979225854);
    expect(a!.email).toBe("dev1@example.com");

    // String numbers are read and rounded; negative and non-numbers become 0.
    expect(b!.event).toMatchObject({ model: "gpt-6.2-sol", inputTokens: 5806, outputTokens: 311, cacheWriteTokens: 0, cacheReadTokens: 0 });

    // No tokenUsage: kept with zero tokens, still one request.
    expect(c!.event).toMatchObject({ model: "composer-2.5", inputTokens: 0, outputTokens: 0 });
    expect(d!.event).toMatchObject({ model: "claude-sonnet-4", inputTokens: 0 });
  });

  it("never carries conversation, project, repo or PR fields into the output", () => {
    const r = parseCursorTeamPage(page);
    if (!r.ok) throw new Error(r.error);
    const text = JSON.stringify(r);
    expect(text).not.toContain("8f2e4a1b");
    expect(text).not.toContain("Payments migration");
    expect(text).not.toContain("github.com/your-org");
    expect(text).not.toContain("alice");
    expect(text).not.toContain("conversationId");
    expect(text).not.toContain("projectName");
    expect(text).not.toContain("prAuthor");
    expect(text).not.toContain("prNumber");
  });

  it("rejects a body without a usageEvents array", () => {
    expect(parseCursorTeamPage({}).ok).toBe(false);
    expect(parseCursorTeamPage(null).ok).toBe(false);
    expect(parseCursorTeamPage({ usageEvents: "nope" }).ok).toBe(false);
  });
});

describe("team key helpers", () => {
  it("normalizes emails the same way the hash uses", () => {
    expect(normalizeEmail("  Me@Example.COM ")).toBe("me@example.com");
    expect(WHO_RE.test("a".repeat(32))).toBe(true);
    expect(WHO_RE.test("g".repeat(31))).toBe(false);
    expect(WHO_RE.test("Z".repeat(32))).toBe(false);
  });
});

const day = {
  date: "2026-12-08",
  tool: "cursor" as const,
  model: "claude-sonnet-4-5",
  requests: 1,
  inputTokens: 10,
  outputTokens: 20,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  estimatedCostUsd: 0.01,
};

const NOW = new Date("2026-12-14T00:00:00Z");

describe("parseTeamAccountUpload", () => {
  it("accepts a valid upload and drops unknown fields", () => {
    const r = parseTeamAccountUpload(
      {
        schema: 1,
        tool: "cursor",
        pricesUpdated: "2026-12-08",
        people: [{ who: WHO, days: [day], extra: "nope" }],
        hacker: "x",
      },
      NOW,
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.payload).toMatchObject({ schema: 1, tool: "cursor", pricesUpdated: "2026-12-08" });
    expect(Object.keys(r.payload.people[0]!).sort()).toEqual(["days", "who"]);
    expect(r.payload.people[0]!.days).toEqual([day]);
  });

  it("rejects a bad who, duplicate who, wrong tool and too many people", () => {
    expect(parseTeamAccountUpload({ schema: 1, tool: "cursor", pricesUpdated: "2026-12-08", people: [{ who: "not-hex", days: [day] }] }, NOW).ok).toBe(false);
    expect(parseTeamAccountUpload({ schema: 1, tool: "cursor", pricesUpdated: "2026-12-08", people: [{ who: WHO, days: [day] }, { who: WHO, days: [day] }] }, NOW).ok).toBe(false);
    expect(parseTeamAccountUpload({ schema: 1, tool: "codex", pricesUpdated: "2026-12-08", people: [{ who: WHO, days: [day] }] }, NOW).ok).toBe(false);
    expect(parseTeamAccountUpload({ schema: 1, tool: "cursor", pricesUpdated: "2026-12-08", people: [{ who: WHO, days: [{ ...day, tool: "codex" }] }] }, NOW).ok).toBe(false);
    expect(parseTeamAccountUpload({ schema: 1, tool: "cursor", pricesUpdated: "2026-12-08", people: [] }, NOW).ok).toBe(false);
    const many = Array.from({ length: 501 }, (_, i) => ({ who: `${i.toString(16).padStart(32, "0")}`, days: [day] }));
    expect(parseTeamAccountUpload({ schema: 1, tool: "cursor", pricesUpdated: "2026-12-08", people: many }, NOW).ok).toBe(false);
  });
});
