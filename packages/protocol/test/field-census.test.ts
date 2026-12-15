import { describe, expect, it } from "vitest";
import { parseAccountUpload, parsePlanUpload, parseTeamAccountUpload, parseUpload } from "../src/index.js";

// Field census: every field of every payload that can leave a computer, written out by hand.
// If a parser starts to keep a new key, the matching list below fails and the change is a visible decision.

/** Every key path of a JSON value, arrays folded to "[]", sorted and unique. */
function keysDeep(v: unknown, prefix = ""): string[] {
  if (Array.isArray(v)) return [...new Set(v.flatMap((x) => keysDeep(x, `${prefix}[]`)))].sort();
  if (v && typeof v === "object") {
    return Object.entries(v as Record<string, unknown>)
      .flatMap(([k, x]) => [`${prefix}${prefix ? "." : ""}${k}`, ...keysDeep(x, `${prefix}${prefix ? "." : ""}${k}`)])
      .sort();
  }
  return [];
}
const sortedUnique = (a: string[]) => [...new Set(a)].sort();

const NOW = new Date("2026-06-15T12:00:00Z");
const day = {
  date: "2026-06-14", tool: "claude-code", model: "claude-opus-5-5", requests: 3, inputTokens: 10, outputTokens: 20,
  cacheWriteTokens: 1, cacheReadTokens: 2, estimatedCostUsd: 0.5, account: "work",
};
const ocDay = { ...day, tool: "opencode", model: "gpt-6.2-sol", provider: "openai", account: undefined };
const cursorDay = { ...day, tool: "cursor", account: undefined };
const DAY_KEYS = ["date", "tool", "model", "requests", "inputTokens", "outputTokens", "cacheWriteTokens", "cacheReadTokens", "estimatedCostUsd", "account", "provider"];
const extras = { prompt: "secret prompt", path: "/home/a/project", email: "a@b.c", project: "x", token: "t" };

describe("field census: what a computer can send", () => {
  it("usage upload (/api/ingest)", () => {
    const body = { schema: 1, pricesUpdated: "2026-06-01", days: [day, ocDay] };
    const r = parseUpload(body, NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(keysDeep(r.payload)).toEqual(sortedUnique(["schema", "pricesUpdated", "days", ...DAY_KEYS.map((k) => `days[].${k}`)]));
    const dirty = parseUpload({ ...body, ...extras, days: [{ ...day, ...extras }] }, NOW);
    expect(dirty.ok && keysDeep(dirty.payload)).toEqual(sortedUnique(["schema", "pricesUpdated", "days", ...DAY_KEYS.filter((k) => k !== "provider").map((k) => `days[].${k}`)]));
    expect(JSON.stringify(dirty)).not.toMatch(/secret prompt|\/home\/a|a@b\.c/);
  });

  it("account upload (/api/ingest/account)", () => {
    const body = { schema: 1, tool: "cursor", account: "0123456789abcdef", pricesUpdated: "2026-06-01", days: [cursorDay] };
    const r = parseAccountUpload(body, NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const keys = ["schema", "tool", "account", "pricesUpdated", "days", ...DAY_KEYS.filter((k) => k !== "account" && k !== "provider").map((k) => `days[].${k}`)];
    expect(keysDeep(r.payload)).toEqual(sortedUnique(keys));
    const dirty = parseAccountUpload({ ...body, ...extras, days: [{ ...cursorDay, ...extras }] }, NOW);
    expect(dirty.ok && keysDeep(dirty.payload)).toEqual(sortedUnique(keys));
  });

  it("team account upload (/api/ingest/team-account)", () => {
    const body = { schema: 1, tool: "cursor", pricesUpdated: "2026-06-01", people: [{ who: "0123456789abcdef0123456789abcdef", days: [cursorDay] }] };
    const r = parseTeamAccountUpload(body, NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const keys = ["schema", "tool", "pricesUpdated", "people", "people[].who", "people[].days", ...DAY_KEYS.filter((k) => k !== "account" && k !== "provider").map((k) => `people[].days[].${k}`)];
    expect(keysDeep(r.payload)).toEqual(sortedUnique(keys));
    const dirty = parseTeamAccountUpload({ ...body, ...extras, people: [{ ...body.people[0], ...extras, days: [{ ...cursorDay, ...extras }] }] }, NOW);
    expect(dirty.ok && keysDeep(dirty.payload)).toEqual(sortedUnique(keys));
  });

  it("plan upload (/api/ingest/plan)", () => {
    const body = {
      schema: 1,
      items: [{ source: "claude-oauth-usage", account: "work", capturedAt: "2026-06-15T11:59:00Z", plan: "max", body: { five_hour: { utilization: 12, resets_at: "2026-06-15T15:00:00Z" } } }],
      problems: [{ source: "claude-oauth-usage", account: "work", reason: "login-expired", plan: "max" }],
      problemSources: ["claude-oauth-usage"],
      failures: [{ source: "codex-rate-limits", account: "default", kind: "http", status: 404, contentType: "application/json", plan: "plus", body: { error: "moved" } }],
    };
    const r = parsePlanUpload(body, NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const keys = [
      "schema", "items", "items[].source", "items[].account", "items[].capturedAt", "items[].plan", "items[].body",
      "items[].body.five_hour", "items[].body.five_hour.utilization", "items[].body.five_hour.resets_at",
      "problems", "problems[].source", "problems[].account", "problems[].reason", "problems[].plan",
      "problemSources",
      "failures", "failures[].source", "failures[].account", "failures[].kind", "failures[].status", "failures[].contentType", "failures[].plan", "failures[].body", "failures[].body.error",
    ];
    expect(keysDeep(r.payload)).toEqual(sortedUnique(keys));
    const dirty = parsePlanUpload({
      ...body, ...extras,
      items: [{ ...body.items[0], ...extras, body: { ...body.items[0]!.body, email: "a@b.c", login: "me", owner: "x", note: "a@b.c" } }],
      problems: [{ ...body.problems[0], ...extras }],
      failures: [{ ...body.failures[0], ...extras, body: { error: "moved", email: "a@b.c" } }],
    }, NOW);
    expect(dirty.ok).toBe(true);
    if (!dirty.ok) return;
    // Top-level and item-level extras are dropped; private-looking vendor keys and values with "@" are scrubbed.
    // (A failure keeps the key names of the vendor's answer on purpose, with the value hidden: that is how a changed format is seen.)
    const skip = (k: string) => k.startsWith("items[].body.") || k.startsWith("failures[].body.");
    expect(keysDeep(dirty.payload).filter((k) => !skip(k))).toEqual(sortedUnique(keys.filter((k) => !skip(k))));
    expect(JSON.stringify(dirty.payload.failures![0]!.body)).toBe('{"error":"moved","email":"<hidden>"}');
    expect(JSON.stringify(dirty.payload)).not.toMatch(/secret prompt|\/home\/a|a@b\.c|"login"|"owner"/);
  });
});
