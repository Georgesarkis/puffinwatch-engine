// Composition root: the only file where application code meets infrastructure.
// It builds the real dependencies (server egress, vendor readers, file watches, config store,
// service managers, logger) and exposes what the CLI calls. Application code only sees ports.
import { runAgent as runAgentWith, type AgentDeps } from "./application/agent-loop.js";
import { startCursorSync as startCursorSyncWith, type CursorSyncOptions } from "./application/cursor-agent.js";
import { startCursorTeamSync as startCursorTeamSyncWith, type CursorTeamSyncOptions } from "./application/cursor-team-agent.js";
import { login as loginWith, type LoginOptions } from "./application/device-login.js";
import { loadAll as loadAllWith } from "./application/load.js";
import {
  agentInstall as agentInstallWith,
  agentStatus as agentStatusWith,
  agentUninstall as agentUninstallWith,
  restartAgent as restartAgentWith,
  serviceManagerFor as serviceManagerForWith,
  type ServiceDeps,
  type ServiceManagers,
} from "./application/service.js";
import type { PlanSourceAdapter, TeamConfig, UsageSourceAdapter } from "./domain/ports.js";
import { egress } from "./infrastructure/egress/server-client.js";
import { readConfig, teamEnv } from "./infrastructure/config/config-store.js";
import { agentLogFile } from "./infrastructure/log/file-logger.js";
import { openBrowser } from "./infrastructure/platform/open-browser.js";
import { antigravityPlan } from "./infrastructure/plans/antigravity.js";
import { claudePlan } from "./infrastructure/plans/claude.js";
import { codexPlan } from "./infrastructure/plans/codex.js";
import { copilotPlan } from "./infrastructure/plans/copilot.js";
import { windsurfPlan } from "./infrastructure/plans/windsurf.js";
import { cursorStateDir, fetchCursorPlan, fetchCursorUsage } from "./infrastructure/plans/vendors/cursor.js";
import { fetchCursorTeamUsage, readCursorTeamKey, validCursorTeamKey } from "./infrastructure/plans/vendors/cursor-team.js";
import { failureReporter } from "./infrastructure/plans/vendors/failure.js";
import { launchd } from "./infrastructure/service/launchd.js";
import { systemd } from "./infrastructure/service/systemd.js";
import { windows } from "./infrastructure/service/windows.js";
import { antigravity } from "./infrastructure/tools/antigravity.js";
import { claudeCode } from "./infrastructure/tools/claude-code.js";
import { codex } from "./infrastructure/tools/codex.js";
import { devin } from "./infrastructure/tools/devin.js";
import { gemini } from "./infrastructure/tools/gemini.js";
import { opencode } from "./infrastructure/tools/opencode.js";
import { watchTriggers } from "./infrastructure/watch/fs-triggers.js";

// Adding a tool = one adapter file in infrastructure/tools or infrastructure/plans, and one line here.
// Cursor uploads account and team data separately, not log usage.
export const USAGE_ADAPTERS: readonly UsageSourceAdapter[] = [claudeCode, codex, gemini, antigravity, opencode, devin];
export const PLAN_ADAPTERS: readonly PlanSourceAdapter[] = [claudePlan, copilotPlan, windsurfPlan, codexPlan, antigravityPlan];

const DEFAULT_MANAGERS: ServiceManagers = { win32: windows, linux: systemd, darwin: launchd };

const cursorDeps = { fetchCursorUsage, fetchCursorPlan, cursorStateDir, readCursorTeamKey, pushAccount: egress.pushAccount, pushPlan: egress.pushPlan, failureReporter };
const cursorTeamDeps = { readCursorTeamKey, validCursorTeamKey, fetchCursorTeamUsage, pushTeamAccount: egress.pushTeamAccount };

export const startCursorSync = (cfg: TeamConfig, opts: CursorSyncOptions): Promise<() => void> => startCursorSyncWith(cursorDeps, cfg, opts);
export const startCursorTeamSync = (cfg: TeamConfig, opts: CursorTeamSyncOptions): Promise<() => void> => startCursorTeamSyncWith(cursorTeamDeps, cfg, opts);

export const agentDeps: AgentDeps = {
  push: egress.push,
  pushPlan: egress.pushPlan,
  usageAdapters: USAGE_ADAPTERS,
  planAdapters: PLAN_ADAPTERS,
  teamEnv,
  watchTriggers,
  failureReporter,
  startCursorSync,
  startCursorTeamSync,
};

export const runAgent = (cfg: TeamConfig, opts?: Parameters<typeof runAgentWith>[2]): Promise<void> => runAgentWith(agentDeps, cfg, opts);

export const loadAll = (env: NodeJS.ProcessEnv = process.env, modifiedSince?: number): ReturnType<typeof loadAllWith> => loadAllWith(USAGE_ADAPTERS, env, modifiedSince);

export const login = (opts: LoginOptions & { attempts?: number }): ReturnType<typeof loginWith> => loginWith({ api: egress.api, openBrowser }, opts);

const serviceDeps = (managers: ServiceManagers = DEFAULT_MANAGERS): ServiceDeps => ({ managers, readConfig, logFile: agentLogFile });
export const serviceManagerFor = (platform: NodeJS.Platform = process.platform, managers: ServiceManagers = DEFAULT_MANAGERS) => serviceManagerForWith(platform, managers);
export const agentInstall = (managers?: ServiceManagers): Promise<string> => agentInstallWith(serviceDeps(managers));
export const agentUninstall = (managers?: ServiceManagers): Promise<string> => agentUninstallWith(serviceDeps(managers));
export const restartAgent = (managers?: ServiceManagers): Promise<boolean> => restartAgentWith(serviceDeps(managers));
export const agentStatus = (managers?: ServiceManagers): Promise<string> => agentStatusWith(serviceDeps(managers));

// Helpers the CLI and tests use as they are.
export { launchdPlist, trayPlist } from "./infrastructure/service/launchd.js";
export { systemdUnit } from "./infrastructure/service/systemd.js";
export { windowsLauncher, windowsStartupFile } from "./infrastructure/service/windows.js";
