export interface AgentOptions {
  /** Wait this long after the last log change before uploading (default 5 s). */
  quietMs?: number;
  /** Upload at the latest this long after the first unsent change, even if logs keep changing (default 20 s). */
  maxWaitMs?: number;
  log?: (s: string) => void;
  env?: NodeJS.ProcessEnv;
  /** Stop after this signal fires (tests). */
  signal?: AbortSignal;
  /** Ask Claude's plan endpoint at most this often (default 120 s). */
  planEveryMs?: number;
  /** Send unchanged Claude/Copilot numbers again after this long, as a "still checking" sign (default 5 min). */
  planResendMs?: number;
  /** fetch for Claude's plan endpoint (tests). */
  fetch?: typeof fetch;
  /** Ask GitHub for Copilot's monthly usage at most this often (default 5 min). It also runs on this timer, since Copilot leaves no local logs to watch. */
  copilotEveryMs?: number;
  /** Windsurf quota: asked inside the same 5 min check as Copilot, and sooner (at most this often, default 60 s) after the Windsurf/Devin app or Devin CLI wrote files. */
  windsurfEventMs?: number;
  /** Ask ChatGPT for Codex's plan usage at most this often (default 5 min). */
  codexEveryMs?: number;
  /** Codex plan: asked sooner (at most this often, default 60 s) after a Codex session or OpenCode data dir changed. */
  codexEventMs?: number;
  /** After the server answers 404 on plan uploads (a deploy, a proxy page, an old server), try again after this long (default 15 min). */
  notFoundRetryMs?: number;
  /** Wait this long after a Claude credentials file changed before asking Claude again (default 2 s; the writer may still be busy). */
  loginSettleMs?: number;
  /** Write a small status file here (state, last upload, today's estimate) for the tray icon. */
  statusFile?: string;
}
