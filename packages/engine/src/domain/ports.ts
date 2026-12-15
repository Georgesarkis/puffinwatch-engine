import type { AccountUploadPayload, CliUpdateNotice, PlanFailure, PlanFetchFailure, PlanProblemReason, PlanSource, PlanUpload, TeamAccountUploadPayload, Tool, UploadPayload, UsageEvent } from "@puffinwatch/protocol";

/**
 * What `puffinwatch login` saves: the server, a device token and display names.
 * The token is only ever sent to that server, in the Authorization header.
 */
export interface TeamConfig {
  server: string;
  token: string;
  team: string;
  member: string;
  device: string;
  /** Claude logins to include (e.g. ["work"]); all when missing. */
  claudeAccounts?: string[];
}

export interface PushResult {
  rows: number;
  days: number;
  team: string;
  /** The server says a newer CLI is out (older servers: null). */
  update: CliUpdateNotice | null;
}

export interface TeamPushResult {
  rows: number;
  matched: number;
  unmatched: number;
}

/** Everything the engine sends to the user's PuffinWatch server. The only egress to it. */
export interface Egress {
  api<T>(server: string, path: string, body: unknown, token?: string): Promise<{ status: number; data: T }>;
  push(cfg: TeamConfig, payload: UploadPayload): Promise<PushResult>;
  /** False when the server is older and lacks the endpoint. */
  pushPlan(cfg: TeamConfig, payload: PlanUpload): Promise<boolean>;
  pushAccount(cfg: TeamConfig, payload: AccountUploadPayload): Promise<boolean>;
  pushTeamAccount(cfg: TeamConfig, payload: TeamAccountUploadPayload): Promise<TeamPushResult | false>;
}

/** Remembers which broken vendor answers were already reported. */
export interface FailureReporter {
  take(source: PlanSource, account: string, f: PlanFetchFailure | undefined, plan?: string | null): PlanFailure | null;
  forget(p: PlanFailure): void;
}


/** User-supplied intervals for plan checks. */
export interface PlanCadenceOptions {
  planEveryMs?: number;
  copilotEveryMs?: number;
  windsurfEventMs?: number;
  codexEveryMs?: number;
  codexEventMs?: number;
  planResendMs?: number;
}

/** A successful quota reading for one account. */
export interface PlanReading {
  ok: true;
  account: string;
  at: Date;
  body: Record<string, unknown>;
  plan?: string | null;
}

/** A failed quota reading, with optional safe diagnostic details. */
export interface PlanMiss {
  ok: false;
  account: string;
  reason: string;
  problem?: PlanProblemReason;
  failure?: PlanFetchFailure;
  plan?: string | null;
  quiet?: boolean;
}

/** Normal and event-triggered check intervals and optional resend interval. */
export interface Cadence {
  everyMs: number;
  afterEventMs?: number;
  resendMs?: number;
}

/** One vendor's quota reader and its check schedule. */
export interface PlanSourceAdapter {
  source: PlanSource;
  name: string;
  disabledBy?: string;
  backoff?: boolean;
  cadence(opts: PlanCadenceOptions): Cadence;
  reportsProblems: boolean;
  read(env: NodeJS.ProcessEnv, deps: { fetch?: typeof fetch; log: (line: string) => void }): Promise<(PlanReading | PlanMiss)[]>;
  logLine?(miss: PlanMiss): string | null;
}

/** A discovered log folder, optionally associated with a Claude login. */
export interface UsageDirectory {
  dir: string;
  account?: string;
}

/** A usage parser and its folder discovery. */
export interface UsageSourceAdapter {
  tool: Tool;
  dirs(env: NodeJS.ProcessEnv): Promise<UsageDirectory[]>;
  load(dirs: UsageDirectory[], since: number | undefined, env: NodeJS.ProcessEnv): Promise<{
    events: UsageEvent[];
    rawRateLimits?: { at: Date; body: Record<string, unknown> } | null;
  }>;
}

/** What install needs to know: the command that starts this PuffinWatch and where the agent logs. */
export interface InstallContext {
  cmd: string[];
  logFile: string;
}

/** One way of running the agent in the background; one implementation per operating system. */
export interface ServiceManager {
  /** Write the service files, start the agent now and at every sign-in. Returns the text to print. */
  install(ctx: InstallContext): Promise<string>;
  /** Stop and delete the service (and the old LimitClock one). */
  uninstall(): Promise<string>;
  /** Short state text for `agent status`, such as "active". Throws when not installed. */
  running(): Promise<string>;
  /** Restart so a fresh login is read. False when no agent is installed. */
  restart(): Promise<boolean>;
  /** Stop and delete an agent installed under the old name, if any. Never throws. */
  removeLegacy(): Promise<void>;
}

export type CursorFetch =
  | { ok: true; account: string; events: UsageEvent[] }
  | { ok: false; code: "no-login" | "expired" | "new-login" | "http" | "moved" | "format" | "network"; detail?: string };

export type CursorPlanFetch = ({ ok: true; at: Date; body: Record<string, unknown>; plan?: string } | { ok: false; code: Extract<CursorFetch, { ok: false }>["code"] }) & {
  /** One of the two pages answered something unexpected (a changed format): cleaned, for the team server. */
  failure?: PlanFetchFailure;
};

export type CursorTeamCode = "bad-key" | "rate" | "moved" | "http" | "format" | "network" | "too-many";

export type CursorTeamFetch =
  | { ok: true; people: Map<string, UsageEvent[]>; skipped: number }
  | { ok: false; code: CursorTeamCode; detail?: string };


/** Which tool wrote (or "scan": a folder was found, look at everything again). */
export type UsageTool = "claude-code" | "codex" | "gemini" | "antigravity" | "opencode" | "devin" | "scan";

/** What a file change means for the agent. This module only reports it; it never uploads. */
export type WatchEvent =
  | { kind: "usage"; tool: UsageTool }
  | { kind: "plan-dirty"; source: PlanSource }
  | { kind: "plan-check" }
  | { kind: "login-changed" };

/** Reports file changes that matter to the agent, and returns a function that stops watching. */
export type WatchTriggers = (args: {
  env: NodeJS.ProcessEnv; log: (line: string) => void; emit: (e: WatchEvent) => void;
  loginSettleMs?: number; team: string; quietMs: number;
}) => Promise<() => void>;
