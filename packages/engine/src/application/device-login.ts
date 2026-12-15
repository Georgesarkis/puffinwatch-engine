import { parseServer, privateHost } from "@puffinwatch/protocol";
import type { Egress, TeamConfig } from "../domain/ports.js";
import { clean, normalizeServer } from "./update-notice.js";

/** The approve page on our own server: built here, never taken from the server's answer as-is. */
export function approveUrl(server: string, userCode: string): string {
  return `${server}/cli?code=${encodeURIComponent(userCode)}`;
}

interface StartResponse {
  deviceCode: string;
  userCode: string;
  verifyUrl: string;
  interval: number;
  expiresIn: number;
}
type PollResponse =
  | { status: "pending" }
  | { status: "expired" | "denied" }
  | { status: "approved"; token: string; team: string; member: string; device: string };

/** What login needs from outside: the server connection and a way to open the browser. */
export interface LoginDeps {
  api: Egress["api"];
  openBrowser(url: string): void;
}

export interface LoginOptions {
  server: string;
  deviceName: string;
  claudeAccounts?: string[];
  log?: (s: string) => void;
  sleep?: (ms: number) => Promise<void>;
  open?: boolean;
  openBrowser?: (url: string) => void;
  /**
   * This computer's previous upload token for the SAME server (from its config), if any. The server uses it
   * only to hand that old login's rows to the new one, so re-linking a computer never counts its usage twice.
   */
  previousToken?: string;
}

/**
 * Device-code login: print a short code, the user approves it in the browser, we poll for a token.
 * If a code expires (e.g. the user first had to sign up and create a team), a fresh one is
 * started and the browser reopened, up to `attempts` codes in total.
 */
export async function login(deps: LoginDeps, opts: LoginOptions & { attempts?: number }): Promise<TeamConfig> {
  const attempts = Math.max(1, opts.attempts ?? 3);
  for (let i = 1; ; i++) {
    try {
      return await loginOnce(deps, opts);
    } catch (e) {
      if (!(e instanceof CodeExpired) || i >= attempts) throw e;
      (opts.log ?? console.log)("\nThe code expired. Here is a new one (the browser opens again).");
    }
  }
}

class CodeExpired extends Error {
  constructor() {
    super("The login code expired. Paste the install line again, or run puffinwatch connect.");
  }
}

async function loginOnce({ api, openBrowser }: LoginDeps, opts: LoginOptions): Promise<TeamConfig> {
  const log = opts.log ?? console.log;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const server = normalizeServer(opts.server);
  const start = await api<StartResponse>(server, "/api/cli/start", { deviceName: opts.deviceName });
  if (start.status !== 200 || !start.data?.deviceCode) throw new Error(`Couldn't start login at ${server} (HTTP ${start.status}).`);
  const { deviceCode, interval, expiresIn } = start.data;
  const userCode = clean(start.data.userCode, 20);
  const verifyUrl = approveUrl(server, userCode);
  const addr = parseServer(server);
  if (/^http:\/\//i.test(server) && !(addr && privateHost(addr.hostname)))
    log(`Warning: ${server} is plain http, so your upload token travels unencrypted. Use https if the server has it.`);
  // Nothing to type: the code is already in the link. The page only shows it so the user can compare.
  log("1. Your browser opens this link. If it didn't, open it yourself:");
  log(`   ${verifyUrl}`);
  log(`2. Sign in if asked. The page shows the code ${userCode}. Same as here? Click Approve.`);
  log("Waiting for approval... (Ctrl+C to cancel)");
  if (opts.open !== false) (opts.openBrowser ?? openBrowser)(verifyUrl);
  const deadline = Date.now() + expiresIn * 1000;
  while (Date.now() < deadline) {
    await sleep(Math.max(1, interval) * 1000);
    const poll = await api<PollResponse>(server, "/api/cli/poll", { deviceCode, ...(opts.previousToken ? { previousToken: opts.previousToken } : {}) });
    const d = poll.data;
    if (!d || poll.status >= 500 || poll.status === 429) continue;
    if (d.status === "pending") continue;
    if (d.status === "approved") {
      // Names come from the server and are printed later: no control characters (terminal escape codes).
      const cfg: TeamConfig = { server, token: d.token, team: clean(d.team, 80), member: clean(d.member, 80), device: clean(d.device, 80) };
      if (opts.claudeAccounts?.length) cfg.claudeAccounts = opts.claudeAccounts;
      return cfg;
    }
    if (d.status === "denied") throw new Error("Login was cancelled in the browser.");
    throw new CodeExpired();
  }
  throw new CodeExpired();
}

/** A device name that says nothing about the user: "Windows", "Linux" or "Mac", unless they pick one. */
export function defaultDeviceName(): string {
  return process.platform === "win32" ? "Windows" : process.platform === "darwin" ? "Mac" : "Linux";
}
