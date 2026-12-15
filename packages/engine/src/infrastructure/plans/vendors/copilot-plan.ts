import { vendorFetch } from "../../egress/vendor-http.js";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { copilotQuotaPart } from "@puffinwatch/protocol";
import { obj } from "../../tools/parsers/files.js";
import { failureOfStatus, readAnswer } from "./failure.js";
import type { PlanFetchFailure } from "@puffinwatch/protocol";

/**
 * GitHub Copilot's own monthly usage: the "Usage this cycle" numbers from Copilot's status panel.
 * They count every editor, the Copilot CLI and github.com on the same GitHub account.
 *
 * Uses a GitHub login already on this computer (Copilot's own saved login, or the `gh` CLI).
 * The token is sent only to api.github.com, never stored, printed or uploaded by PuffinWatch.
 * Only the quota part of GitHub's answer is uploaded: no login name, org names or anything else.
 *
 * The endpoint is not publicly documented and may change; failure just means "no Copilot numbers".
 */
export const COPILOT_USER_URL = "https://api.github.com/copilot_internal/user";

const run = promisify(execFile);

export interface GitHubLogin {
  token: string;
  /** Where it came from, for doctor: "$PUFFINWATCH_GITHUB_TOKEN", "Copilot apps.json", "gh". Never the token. */
  from: string;
}

/** Folders where Copilot editor plugins (VS Code older versions, JetBrains, Vim, Visual Studio) save their GitHub login. */
function copilotDirs(env: NodeJS.ProcessEnv, home: string): string[] {
  const dirs: string[] = [];
  if (env.XDG_CONFIG_HOME) dirs.push(join(env.XDG_CONFIG_HOME, "github-copilot"));
  if (env.LOCALAPPDATA) dirs.push(join(env.LOCALAPPDATA, "github-copilot"));
  dirs.push(join(home, ".config", "github-copilot"), join(home, "AppData", "Local", "github-copilot"));
  return [...new Set(dirs)];
}

/** Every GitHub login we can find, best first. $PUFFINWATCH_GITHUB_TOKEN overrides the rest. */
export async function findGitHubLogins(env: NodeJS.ProcessEnv = process.env, home = homedir()): Promise<GitHubLogin[]> {
  if (env.PUFFINWATCH_GITHUB_TOKEN) return [{ token: env.PUFFINWATCH_GITHUB_TOKEN, from: "$PUFFINWATCH_GITHUB_TOKEN" }];
  const out: GitHubLogin[] = [];
  for (const dir of copilotDirs(env, home)) {
    for (const name of ["apps.json", "hosts.json"]) {
      try {
        const doc = obj(JSON.parse(await readFile(join(dir, name), "utf8"))) ?? {};
        for (const [host, v] of Object.entries(doc)) {
          const t = obj(v)?.oauth_token;
          if (/^github\.com(:|$)/.test(host) && typeof t === "string" && t) out.push({ token: t, from: `Copilot ${name}` });
        }
      } catch {
        // Not there.
      }
    }
  }
  if (env.PUFFINWATCH_NO_GH !== "1") {
    try {
      const { stdout } = await run("gh", ["auth", "token", "--hostname", "github.com"], { timeout: 10_000, windowsHide: true, env });
      const t = stdout.trim();
      if (t) out.push({ token: t, from: "gh" });
    } catch {
      // gh not installed or not signed in.
    }
  }
  const seen = new Set<string>();
  return out.filter((l) => !seen.has(l.token) && seen.add(l.token));
}

/** "free" for Copilot Free (GitHub calls it plan "individual" with a free SKU), else GitHub's plan id. */
export function copilotPlanOf(body: Record<string, unknown>): string | undefined {
  if (typeof body.access_type_sku === "string" && /free/i.test(body.access_type_sku)) return "free";
  return typeof body.copilot_plan === "string" ? body.copilot_plan : undefined;
}

function askCopilot(token: string, fetchImpl: typeof fetch): Promise<Response> {
  return fetchImpl(COPILOT_USER_URL, {
    headers: { Authorization: `token ${token}`, Accept: "application/json", "User-Agent": "puffinwatch/0.1.0", "X-GitHub-Api-Version": "2025-04-01" },
    redirect: "error", // the token goes only to this host
    signal: AbortSignal.timeout(15_000),
  });
}

export type CopilotRaw =
  | { ok: true; at: Date; body: Record<string, unknown>; plan?: string }
  | { ok: false; reason: "no-login" | "no-copilot" | "unreachable"; failure?: PlanFetchFailure };

/**
 * Ask GitHub with each login until one has Copilot. Returns only the quota part of the answer.
 */
export async function fetchCopilotRaw(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = vendorFetch, home = homedir()): Promise<CopilotRaw> {
  const logins = await findGitHubLogins(env, home);
  if (logins.length === 0) return { ok: false, reason: "no-login" };
  let unreachable = false;
  let failure: PlanFetchFailure | undefined;
  for (const l of logins) {
    try {
      const res = await askCopilot(l.token, fetchImpl);
      if (!res.ok) {
        if (res.status >= 500 || res.status === 429) unreachable = true;
        failure = (await failureOfStatus(res, [404])) ?? failure; // 404 = no Copilot on this account, normal
        continue; // 401: login no longer valid; 403/404: no Copilot on this account. Try the next login.
      }
      const read = await readAnswer(res);
      if ("failure" in read) {
        failure = read.failure;
        continue;
      }
      const body = copilotQuotaPart(read.json);
      const plan = copilotPlanOf(body);
      return { ok: true, at: new Date(), body, ...(plan ? { plan } : {}) };
    } catch {
      unreachable = true;
    }
  }
  return { ok: false, reason: failure || unreachable ? "unreachable" : "no-copilot", ...(failure ? { failure } : {}) };
}

/** Explain whether Copilot numbers can be fetched. Never prints a token. */
export async function copilotDoctor(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = vendorFetch, home = homedir()): Promise<string[]> {
  const out = ["GitHub Copilot"];
  const logins = await findGitHubLogins(env, home);
  if (logins.length === 0) {
    out.push("  x  No GitHub login found. Sign in once with: gh auth login");
    return out;
  }
  for (const l of logins) {
    try {
      const res = await askCopilot(l.token, fetchImpl);
      if (!res.ok) {
        out.push(`  x  login from ${l.from}: GitHub answered HTTP ${res.status}${res.status === 404 || res.status === 403 ? " (no Copilot on this account)" : ""}`);
        continue;
      }
      const body = copilotQuotaPart(await res.json());
      out.push(`  ok login from ${l.from}: answered HTTP ${res.status}, ${Object.keys(body).length} quota keys picked`);
      return out;
    } catch (e) {
      out.push(`  x  login from ${l.from}: couldn't reach GitHub (${e instanceof Error ? e.message : e})`);
    }
  }
  return out;
}
