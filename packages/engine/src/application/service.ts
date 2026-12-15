import type { ServiceManager, TeamConfig } from "../domain/ports.js";

export type ServiceManagers = Partial<Record<NodeJS.Platform, ServiceManager>>;

/** What the service commands need from outside: the managers per OS, the saved login, the agent log path. */
export interface ServiceDeps {
  managers: ServiceManagers;
  readConfig(): Promise<TeamConfig | null>;
  logFile(): string;
}

/** True inside a standalone binary (bun --compile): the script lives in a virtual file system. */
export function isStandalone(argv1 = process.argv[1] ?? ""): boolean {
  return argv1.startsWith("/$bunfs/") || /^[A-Z]:[\\/]~BUN[\\/]/i.test(argv1);
}

/** Command that starts this same PuffinWatch: the binary itself, or Node plus the script. */
export function selfCommand(execPath = process.execPath, argv1 = process.argv[1] ?? ""): string[] {
  return isStandalone(argv1) ? [execPath] : [execPath, argv1];
}


/** The background-service manager for an operating system, or null where there is none. */
export function serviceManagerFor(platform: NodeJS.Platform = process.platform, managers: ServiceManagers): ServiceManager | null {
  return managers[platform] ?? null;
}

export async function agentInstall({ managers, readConfig, logFile }: ServiceDeps): Promise<string> {
  const cfg = await readConfig();
  if (!cfg) throw new Error("Link this computer first: puffinwatch login --server <URL>");
  const manager = serviceManagerFor(process.platform, managers);
  if (!manager) throw new Error("agent install supports Windows, macOS and Linux. Elsewhere, run `puffinwatch agent` in a terminal.");
  return manager.install({ cmd: selfCommand(), logFile: logFile() });
}

export async function agentUninstall({ managers }: ServiceDeps): Promise<string> {
  const manager = serviceManagerFor(process.platform, managers);
  if (!manager) return "Nothing installed on this system.";
  return manager.uninstall();
}

/**
 * Restart the background agent so it picks up a fresh login. Used after `puffinwatch login`, because a
 * running agent idling as "unlinked" won't re-read its config on its own. Same mechanism as
 * `agent install`, without rewriting the service/tray files. Returns false when no agent is installed.
 */
export async function restartAgent({ managers }: ServiceDeps): Promise<boolean> {
  return (await serviceManagerFor(process.platform, managers)?.restart()) ?? false;
}

export async function agentStatus({ managers, logFile }: ServiceDeps): Promise<string> {
  let state = "unknown";
  const manager = serviceManagerFor(process.platform, managers);
  if (manager) {
    try {
      state = await manager.running();
    } catch {
      state = "not installed";
    }
  }
  return `Agent: ${state}\nLog: ${logFile()}`;
}
