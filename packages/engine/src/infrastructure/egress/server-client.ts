import { CLI_OS_HEADER, CLI_VERSION_HEADER, cliOsOf, type AccountUploadPayload, type PlanUpload, type TeamAccountUploadPayload, type UploadPayload } from "@puffinwatch/protocol";
import { INSTALL_BASE, VERSION } from "../../domain/version.js";
import { LoginRemovedError, NotTeamAdminError } from "../../domain/errors.js";
import type { Egress, PushResult, TeamConfig, TeamPushResult } from "../../domain/ports.js";
import { clean, readUpdate, updateLine } from "../../domain/server-answer.js";

export { LoginRemovedError, NotTeamAdminError };


export async function api<T>(server: string, path: string, body: unknown, token?: string): Promise<{ status: number; data: T }> {
  const res = await fetch(`${server}${path}`, {
    method: "POST",
    // Version and OS family only, so the dashboard can say "update this computer". Nothing else about the machine.
    headers: { "content-type": "application/json", [CLI_VERSION_HEADER]: VERSION, [CLI_OS_HEADER]: cliOsOf(process.platform), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
    // The token goes only to the server the user chose: never follow a redirect elsewhere.
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // Non-JSON error page.
  }
  return { status: res.status, data: data as T };
}

export async function push(cfg: TeamConfig, payload: UploadPayload): Promise<PushResult> {
  const r = await api<{ rows?: number; team?: string; error?: string; update?: unknown }>(cfg.server, "/api/ingest", payload, cfg.token);
  if (r.status === 401) throw new LoginRemovedError();
  if (r.status === 426) throw new Error(`This PuffinWatch (${VERSION}) is too old for your team server. To update, paste:\n   ${updateLine(cfg.server, process.platform, INSTALL_BASE)}`);
  if (r.status !== 200) throw new Error(`Upload failed (HTTP ${r.status}${r.data?.error ? `: ${clean(r.data.error)}` : ""}).`);
  return { rows: r.data.rows ?? payload.days.length, days: new Set(payload.days.map((d) => d.date)).size, team: r.data.team ? clean(r.data.team, 80) : cfg.team, update: readUpdate(r.data?.update) };
}

/**
 * Upload the vendors' plan-usage JSON as-is (percentages and reset times only); the server parses it.
 * Returns false when the server is older and has no plan endpoint yet.
 */
export async function pushPlan(cfg: TeamConfig, payload: PlanUpload): Promise<boolean> {
  const r = await api<{ error?: string }>(cfg.server, "/api/ingest/plan", payload, cfg.token);
  if (r.status === 404) return false;
  if (r.status === 426) throw new Error(`This PuffinWatch (${VERSION}) is too old for your team server. To update, paste:\n   ${updateLine(cfg.server, process.platform, INSTALL_BASE)}`);
  if (r.status === 401) throw new LoginRemovedError();
  if (r.status !== 200) throw new Error(`Plan upload failed (HTTP ${r.status}${r.data?.error ? `: ${clean(r.data.error)}` : ""}).`);
  return true;
}

/**
 * Upload usage that lives on a vendor's servers (Cursor), keyed by an opaque account hash so two
 * computers on one account count once. Returns false when the server is older and lacks the endpoint.
 */
export async function pushAccount(cfg: TeamConfig, payload: AccountUploadPayload): Promise<boolean> {
  const r = await api<{ error?: string }>(cfg.server, "/api/ingest/account", payload, cfg.token);
  if (r.status === 404) return false;
  if (r.status === 426) throw new Error(`This PuffinWatch (${VERSION}) is too old for your team server. To update, paste:\n   ${updateLine(cfg.server, process.platform, INSTALL_BASE)}`);
  if (r.status === 401) throw new LoginRemovedError();
  if (r.status !== 200) throw new Error(`Upload failed (HTTP ${r.status}${r.data?.error ? `: ${clean(r.data.error)}` : ""}).`);
  return true;
}

/**
 * Upload team-wide Cursor usage (one row set per person, keyed by who-hash). Returns false when the
 * server is older and has no endpoint, and throws NotTeamAdminError on 403.
 */
export async function pushTeamAccount(cfg: TeamConfig, payload: TeamAccountUploadPayload): Promise<TeamPushResult | false> {
  const r = await api<{ error?: string; rows?: number; matched?: number; unmatched?: number }>(cfg.server, "/api/ingest/team-account", payload, cfg.token);
  if (r.status === 404) return false;
  if (r.status === 426) throw new Error(`This PuffinWatch (${VERSION}) is too old for your team server. To update, paste:\n   ${updateLine(cfg.server, process.platform, INSTALL_BASE)}`);
  if (r.status === 401) throw new LoginRemovedError();
  if (r.status === 403) throw new NotTeamAdminError();
  if (r.status !== 200) throw new Error(`Upload failed (HTTP ${r.status}${r.data?.error ? `: ${clean(r.data.error)}` : ""}).`);
  return { rows: r.data.rows ?? 0, matched: r.data.matched ?? 0, unmatched: r.data.unmatched ?? 0 };
}

export async function logout(cfg: TeamConfig): Promise<void> {
  // Revoke on the server too, best effort; the local file is removed either way.
  try {
    await api(cfg.server, "/api/cli/logout", {}, cfg.token);
  } catch {
    // Offline is fine.
  }
}

/** The real server connection, as the application layer sees it. */
export const egress: Egress = { api, push, pushPlan, pushAccount, pushTeamAccount };
