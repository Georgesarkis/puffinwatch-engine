import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { copilotDoctor, copilotPlanOf, fetchCopilotRaw, findGitHubLogins } from "../src/infrastructure/plans/vendors/copilot-plan.js";

const noGh = { PUFFINWATCH_NO_GH: "1" };

describe("Copilot source", () => {
  it("finds the login Copilot editor plugins save", async () => {
    const home = mkdtempSync(join(tmpdir(), "pw-copilot-"));
    mkdirSync(join(home, ".config", "github-copilot"), { recursive: true });
    writeFileSync(join(home, ".config", "github-copilot", "apps.json"), JSON.stringify({ "github.com:Iv1.b507a08c87ecfe98": { user: "x", oauth_token: "gho_FROMFILE" } }));
    expect(await findGitHubLogins(noGh, home)).toEqual([{ token: "gho_FROMFILE", from: "Copilot apps.json" }]);
    expect(await findGitHubLogins({ ...noGh, PUFFINWATCH_GITHUB_TOKEN: "gho_ENV" }, home)).toEqual([{ token: "gho_ENV", from: "$PUFFINWATCH_GITHUB_TOKEN" }]);
  });

  it("names Copilot Free as free", () => {
    expect(copilotPlanOf({ copilot_plan: "individual", access_type_sku: "free_limited_copilot" })).toBe("free");
    expect(copilotPlanOf({ copilot_plan: "business" })).toBe("business");
  });

  it("tries the next login when one has no Copilot, and says why when none works", async () => {
    const home = mkdtempSync(join(tmpdir(), "pw-copilot-"));
    mkdirSync(join(home, ".config", "github-copilot"), { recursive: true });
    writeFileSync(join(home, ".config", "github-copilot", "apps.json"), JSON.stringify({ "github.com:a": { oauth_token: "gho_A" }, "github.com:b": { oauth_token: "gho_B" } }));
    const fake = (async (_u: string, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string>).Authorization;
      return auth === "token gho_B"
        ? new Response(JSON.stringify({ login: "me", copilot_plan: "business", quota_snapshots: { premium_interactions: { credits_used: 5, unlimited: true } } }), { status: 200 })
        : new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    const r = await fetchCopilotRaw(noGh, fake, home);
    expect(r).toMatchObject({ ok: true, plan: "business" });
    expect(JSON.stringify(r)).not.toContain("gho_");
    expect(JSON.stringify(r)).not.toContain('"me"');
    const none = (async () => new Response("{}", { status: 404 })) as unknown as typeof fetch;
    expect(await fetchCopilotRaw(noGh, none, home)).toEqual({ ok: false, reason: "no-copilot" });
    expect(await fetchCopilotRaw(noGh, none, mkdtempSync(join(tmpdir(), "pw-empty-")))).toEqual({ ok: false, reason: "no-login" });
    const doc = (await copilotDoctor(noGh, fake, home)).join("\n");
    expect(doc).toContain("answered HTTP 200, 2 quota keys picked");
    expect(doc).not.toContain("gho_");
  });
});
