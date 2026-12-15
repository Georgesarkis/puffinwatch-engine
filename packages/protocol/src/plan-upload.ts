// public-to-be: plan upload contracts and validation.

import { obj, redactBody, scrubPlanBody } from "./scrub.js";

export type PlanSource = "claude-oauth-usage" | "codex-rate-limits" | "copilot-user" | "cursor-usage" | "windsurf-status" | "antigravity-usage";
export const PLAN_SOURCES: PlanSource[] = ["claude-oauth-usage", "codex-rate-limits", "copilot-user", "cursor-usage", "windsurf-status", "antigravity-usage"];

/** Which vendor answer a plan source is, in words for alerts. */
export const PLAN_SOURCE_WHO: Record<PlanSource, string> = {
  "claude-oauth-usage": "Claude usage endpoint",
  "codex-rate-limits": "Codex usage (ChatGPT wham/usage or Codex logs)",
  "copilot-user": "GitHub Copilot user endpoint",
  "cursor-usage": "Cursor usage endpoints",
  "windsurf-status": "Windsurf status endpoint",
  "antigravity-usage": "Antigravity agy usage output",
};

export interface PlanPayloadItem {
  source: PlanSource;
  /** Which local login: "default", or the ~/.claude-<name> suffix such as "work". */
  account: string;
  /** When the CLI fetched or read it (ISO). */
  capturedAt: string;
  /** The vendor's JSON, untouched. */
  body: unknown;
  /** Plan of that login as the tool saved it, e.g. "max", "team", "pro" (Claude only). */
  plan?: string;
}

/**
 * Why a login's plan numbers couldn't be read on that computer. A fixed list: no free text.
 * "new-login" = Cursor's Grok Build login (encrypted, tied to the device), which PuffinWatch deliberately doesn't read.
 * Servers that don't know a reason skip that problem in `parsePlanUpload`, so adding one is backward compatible.
 */
export type PlanProblemReason = "no-login" | "login-expired" | "login-rejected" | "unreachable" | "new-login";
export const PLAN_PROBLEM_REASONS: PlanProblemReason[] = ["no-login", "login-expired", "login-rejected", "unreachable", "new-login"];

export interface PlanProblem {
  source: PlanSource;
  account: string;
  reason: PlanProblemReason;
  plan?: string;
}

/**
 * A plan check that broke in a way that means the vendor changed something: an unexpected HTTP status
 * (3xx/4xx other than 401/403/429), an answer that isn't JSON, or JSON that isn't an object. Login
 * problems, rate limits, 5xx and network errors are not failures (see PlanProblem). Answers that are
 * JSON objects go up as items and the server spots a new format itself.
 */
export type PlanFailureKind = "http" | "not-json" | "bad-answer";
export const PLAN_FAILURE_KINDS: PlanFailureKind[] = ["http", "not-json", "bad-answer"];

/** What a source saw, before the agent adds which source and login it was. */
export interface PlanFetchFailure {
  kind: PlanFailureKind;
  status?: number;
  contentType?: string;
  /** The answer, cleaned by `redactBody`. Never for non-JSON answers. */
  body?: unknown;
}

export interface PlanFailure extends PlanFetchFailure {
  source: PlanSource;
  account: string;
  /** The plan of that login when known ("plus", "max", "pro"). */
  plan?: string;
}

/** At most this many failures in one upload. */
export const MAX_PLAN_FAILURES = 10;

export interface PlanUpload {
  schema: 1;
  items: PlanPayloadItem[];
  /** Logins whose numbers couldn't be read, so the dashboard can say why instead of showing nothing. */
  problems?: PlanProblem[];
  /**
   * The sources this computer checked this round. Their old problems are replaced by `problems`.
   * Absent (CLI 0.1.12 and older): only Claude's problems are replaced, as before.
   */
  problemSources?: PlanSource[];
  /** Checks that broke because the vendor changed something, with cleaned answers (CLI 0.1.13+). */
  failures?: PlanFailure[];
}

export const MAX_PLAN_ITEMS = 20;
export const MAX_PLAN_BODY_BYTES = 64_000;
/** Oldest reading accepted (the dashboard shows 8 days at most). */
export const MAX_PLAN_AGE_MS = 14 * 86_400_000;
const ACCOUNT_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$/;
const PLAN_RE = /^[A-Za-z0-9_-]{1,20}$/;
const cleanPlan = (v: unknown): string | undefined => (typeof v === "string" && PLAN_RE.test(v) ? v.toLowerCase() : undefined);

/** Server-side gate for /api/ingest/plan. Bodies stay raw, but must be JSON objects of bounded size. */
export function parsePlanUpload(body: unknown, now = new Date()): { ok: true; payload: PlanUpload } | { ok: false; error: string } {
  const b = obj(body);
  if (!b) return { ok: false, error: "body must be a JSON object" };
  if (b.schema !== 1) return { ok: false, error: "unsupported schema; update the PuffinWatch CLI" };
  if (!Array.isArray(b.items)) return { ok: false, error: "items must be an array" };
  if (b.items.length > MAX_PLAN_ITEMS) return { ok: false, error: `too many items (max ${MAX_PLAN_ITEMS})` };
  const items: PlanPayloadItem[] = [];
  for (const [i, raw] of b.items.entries()) {
    const r = obj(raw) ?? {};
    const bad = (what: string) => ({ ok: false as const, error: `item ${i}: ${what}` });
    if (!PLAN_SOURCES.includes(r.source as PlanSource)) return bad("unknown source");
    const account = typeof r.account === "string" && ACCOUNT_RE.test(r.account) ? r.account : "default";
    if (typeof r.capturedAt !== "string" || Number.isNaN(Date.parse(r.capturedAt))) return bad("bad capturedAt");
    // A reading from the future would stay "newest" forever; a very old one is useless.
    const t = Date.parse(r.capturedAt);
    if (t > now.getTime() + 10 * 60_000 || t < now.getTime() - MAX_PLAN_AGE_MS) return bad("capturedAt out of range");
    if (!obj(r.body)) return bad("body must be a JSON object");
    if (JSON.stringify(r.body).length > MAX_PLAN_BODY_BYTES) return bad("body too large");
    const plan = cleanPlan(r.plan);
    items.push({ source: r.source as PlanSource, account, capturedAt: new Date(r.capturedAt).toISOString(), body: scrubPlanBody(r.body), ...(plan ? { plan } : {}) });
  }
  // No problem list = "nothing to say about Claude logins this time" (e.g. a Cursor-only upload): keep what the server has.
  const problems: PlanProblem[] | undefined = Array.isArray(b.problems) ? [] : undefined;
  if (Array.isArray(b.problems) && problems) {
    for (const raw of b.problems.slice(0, MAX_PLAN_ITEMS)) {
      const r = obj(raw) ?? {};
      if (!PLAN_SOURCES.includes(r.source as PlanSource) || !PLAN_PROBLEM_REASONS.includes(r.reason as PlanProblemReason)) continue;
      const account = typeof r.account === "string" && ACCOUNT_RE.test(r.account) ? r.account : "default";
      const plan = cleanPlan(r.plan);
      problems.push({ source: r.source as PlanSource, account, reason: r.reason as PlanProblemReason, ...(plan ? { plan } : {}) });
    }
  }
  // Only known sources, each once. Absent = old CLI: the server replaces Claude's problems only.
  const problemSources = Array.isArray(b.problemSources)
    ? [...new Set(b.problemSources.filter((x): x is PlanSource => PLAN_SOURCES.includes(x as PlanSource)))]
    : undefined;
  // Broken checks: everything is re-checked here, and every body is cleaned again (never trust the computer).
  const failures: PlanFailure[] = [];
  for (const raw of Array.isArray(b.failures) ? b.failures.slice(0, MAX_PLAN_FAILURES) : []) {
    const r = obj(raw) ?? {};
    if (!PLAN_SOURCES.includes(r.source as PlanSource) || !PLAN_FAILURE_KINDS.includes(r.kind as PlanFailureKind)) continue;
    const account = typeof r.account === "string" && ACCOUNT_RE.test(r.account) ? r.account : "default";
    const status = typeof r.status === "number" && Number.isInteger(r.status) && r.status >= 100 && r.status <= 599 ? r.status : undefined;
    const contentType = typeof r.contentType === "string" ? r.contentType.replace(/[^a-z0-9/+.;= -]/gi, "").slice(0, 60) : "";
    const plan = cleanPlan(r.plan);
    const body = r.body === undefined || r.kind === "not-json" ? undefined : redactBody(r.body);
    failures.push({
      source: r.source as PlanSource,
      account,
      kind: r.kind as PlanFailureKind,
      ...(status ? { status } : {}),
      ...(contentType ? { contentType } : {}),
      ...(plan ? { plan } : {}),
      ...(body !== undefined ? { body } : {}),
    });
  }
  return {
    ok: true,
    payload: { schema: 1, items, ...(problems ? { problems } : {}), ...(problemSources ? { problemSources } : {}), ...(failures.length ? { failures } : {}) },
  };
}
