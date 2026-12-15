import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fetchClaudePlanRaw } from "../src/infrastructure/plans/vendors/claude-plan.js";
import { fetchCodexPlanRaw } from "../src/infrastructure/plans/vendors/codex-plan.js";
import { fetchCopilotRaw } from "../src/infrastructure/plans/vendors/copilot-plan.js";
import { failureOfStatus, failureReporter, readAnswer } from "../src/infrastructure/plans/vendors/failure.js";
import { fetchWindsurfRaw } from "../src/infrastructure/plans/vendors/windsurf-plan.js";

/** A vendor answer that changed: personal fields included, so the tests can check they never come through. */
const changed = { error: { code: "moved", message: "This endpoint moved, Alice" }, email: "alice@example.com", user_id: "user-123", retry_after: 30 };
const json = (status: number, body: unknown = changed) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });
const html = (status: number) => new Response("<html><body>Hello Alice, alice@example.com</body></html>", { status, headers: { "content-type": "text/html" } });
const always = (r: () => Response) => (async () => r()) as unknown as typeof fetch;
const noNames = (v: unknown) => {
  const t = JSON.stringify(v);
  for (const s of ["alice@", "user-123", "Alice", "<html"]) expect(t).not.toContain(s);
};

describe("reading a broken answer", () => {
  it("reports unexpected statuses with a cleaned body, and ignores login, rate and outage statuses", async () => {
    const f = await failureOfStatus(json(404));
    expect(f).toEqual({ kind: "http", status: 404, contentType: "application/json", body: { error: { code: "moved", message: "<text, 26 chars>" }, email: "<hidden>", user_id: "<hidden>", retry_after: 30 } });
    noNames(f);
    expect(await failureOfStatus(html(410))).toEqual({ kind: "http", status: 410, contentType: "text/html" });
    expect(await failureOfStatus(json(302))).toMatchObject({ kind: "http", status: 302 });
    for (const s of [200, 401, 403, 429, 500, 503]) expect(await failureOfStatus(json(s))).toBeNull();
    expect(await failureOfStatus(json(404), [404])).toBeNull();
  });

  it("tells a JSON object from HTML and from JSON that isn't an object", async () => {
    expect(await readAnswer(json(200, { a: 1 }))).toEqual({ json: { a: 1 } });
    expect(await readAnswer(html(200))).toEqual({ failure: { kind: "not-json", status: 200, contentType: "text/html" } });
    expect(await readAnswer(json(200, ["alice@example.com", 3]))).toEqual({ failure: { kind: "bad-answer", status: 200, contentType: "application/json", body: ["<text, 17 chars>", 3] } });
  });

  it("reports the same broken answer once per 6 h, logs one line without the body, and retries when not delivered", () => {
    const lines: string[] = [];
    const r = failureReporter((l) => lines.push(l));
    const f = { kind: "http" as const, status: 404, body: { a: 1 } };
    const first = r.take("codex-rate-limits", "default", f, "plus");
    expect(first).toEqual({ source: "codex-rate-limits", account: "default", kind: "http", status: 404, body: { a: 1 }, plan: "plus" });
    expect(r.take("codex-rate-limits", "default", f, "plus")).toBeNull();
    expect(r.take("codex-rate-limits", "default", { ...f, status: 410 })).not.toBeNull(); // a different break goes up
    expect(r.take("copilot-user", "default", undefined)).toBeNull();
    r.forget(first!);
    expect(r.take("codex-rate-limits", "default", f, "plus")).not.toBeNull();
    expect(lines[0]).toMatch(/answer changed \(HTTP 404\); reported/);
    expect(lines.join("\n")).not.toContain('"a"');
  });
});

describe("each plan source reports a changed answer", () => {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

  it("Codex", async () => {
    const h = mkdtempSync(join(tmpdir(), "pw-fail-codex-"));
    mkdirSync(join(h, ".codex"), { recursive: true });
    const access = `${b64({ alg: "none" })}.${b64({ exp: Math.floor(Date.now() / 1000) + 86_400 * 5 })}.sig`;
    writeFileSync(join(h, ".codex", "auth.json"), JSON.stringify({ tokens: { access_token: access, refresh_token: "rt", account_id: "acc-1" } }));
    const env = { PUFFINWATCH_NO_RENEW: "1", PUFFINWATCH_OPENCODE_DIRS: join(h, "none") };
    const r = await fetchCodexPlanRaw(env, always(() => json(404)), h);
    expect(r).toMatchObject({ ok: false, reason: "unreachable", failure: { kind: "http", status: 404 } });
    noNames(r);
    expect(await fetchCodexPlanRaw(env, always(() => html(200)), h)).toMatchObject({ ok: false, failure: { kind: "not-json", contentType: "text/html" } });
    expect(await fetchCodexPlanRaw(env, always(() => json(401)), h)).toEqual({ ok: false, reason: "rejected" });
  });

  it("Copilot (404 = no Copilot, not a change)", async () => {
    const h = mkdtempSync(join(tmpdir(), "pw-fail-copilot-"));
    const env = { PUFFINWATCH_GITHUB_TOKEN: "gho_T", PUFFINWATCH_NO_GH: "1" };
    expect(await fetchCopilotRaw(env, always(() => json(404)), h)).toEqual({ ok: false, reason: "no-copilot" });
    const r = await fetchCopilotRaw(env, always(() => json(410)), h);
    expect(r).toMatchObject({ ok: false, failure: { kind: "http", status: 410 } });
    noNames(r);
  });

  it("Claude", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pw-fail-claude-"));
    writeFileSync(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "tok", subscriptionType: "max" } }));
    const r = await fetchClaudePlanRaw({ CLAUDE_CONFIG_DIR: dir, PUFFINWATCH_NO_KEYCHAIN: "1" }, always(() => json(404)));
    expect(r).toMatchObject({ ok: false, code: "unreachable", plan: "max", failure: { kind: "http", status: 404 } });
    noNames(r.ok ? null : r.failure);
    const arr = await fetchClaudePlanRaw({ CLAUDE_CONFIG_DIR: dir, PUFFINWATCH_NO_KEYCHAIN: "1" }, always(() => json(200, [1, 2])));
    expect(arr).toMatchObject({ ok: false, failure: { kind: "bad-answer", body: [1, 2] } });
    expect(await fetchClaudePlanRaw({ CLAUDE_CONFIG_DIR: dir, PUFFINWATCH_NO_KEYCHAIN: "1" }, always(() => json(503)))).not.toHaveProperty("failure");
  });

  it("Windsurf", async () => {
    const h = mkdtempSync(join(tmpdir(), "pw-fail-ws-"));
    const env = { HOME: h, XDG_CONFIG_HOME: join(h, ".config"), XDG_DATA_HOME: join(h, ".local", "share"), PUFFINWATCH_WINDSURF_KEY: "ws-key-0123456789" };
    const r = await fetchWindsurfRaw(env, always(() => html(200)), h, "linux");
    expect(r).toMatchObject({ ok: false, failure: { kind: "not-json", contentType: "text/html" } });
    noNames(r);
  });
});
