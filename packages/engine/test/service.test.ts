import { describe, expect, it } from "vitest";
import { launchd } from "../src/infrastructure/service/launchd.js";
import type { ServiceManager } from "../src/infrastructure/service/manager.js";
import { systemd } from "../src/infrastructure/service/systemd.js";
import { windows } from "../src/infrastructure/service/windows.js";
import { agentStatus, agentUninstall, restartAgent, serviceManagerFor } from "../src/main.js";

function fake(name: string, over: Partial<ServiceManager> = {}): ServiceManager & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    install: async () => (calls.push("install"), `installed ${name}`),
    uninstall: async () => (calls.push("uninstall"), `removed ${name}`),
    running: async () => (calls.push("running"), `state ${name}`),
    restart: async () => (calls.push("restart"), true),
    removeLegacy: async () => {},
    ...over,
  };
}

describe("service manager choice", () => {
  it("picks one real manager per platform and none elsewhere", () => {
    expect(serviceManagerFor("linux")).toBe(systemd);
    expect(serviceManagerFor("darwin")).toBe(launchd);
    expect(serviceManagerFor("win32")).toBe(windows);
    expect(serviceManagerFor("freebsd")).toBeNull();
  });

  it("uses the manager for the current platform (fakes)", async () => {
    const mine = fake("mine");
    const other = fake("other");
    const managers = { [process.platform]: mine, freebsd: other };
    expect(await agentUninstall(managers)).toBe("removed mine");
    expect(await restartAgent(managers)).toBe(true);
    expect(await agentStatus(managers)).toContain("Agent: state mine");
    expect(mine.calls).toEqual(["uninstall", "restart", "running"]);
    expect(other.calls).toEqual([]);
  });

  it("reports 'not installed' when the manager throws, and handles a platform without one", async () => {
    const bad = fake("bad", { running: async () => { throw new Error("no"); } });
    expect(await agentStatus({ [process.platform]: bad })).toContain("Agent: not installed");
    expect(await agentStatus({})).toContain("Agent: unknown");
    expect(await agentUninstall({})).toBe("Nothing installed on this system.");
    expect(await restartAgent({})).toBe(false);
  });
});
