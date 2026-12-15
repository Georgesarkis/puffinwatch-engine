// File watches replace polling; quota timers remain where vendors have no local signal.
import { watch, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { discoverClaudeAccounts } from "../tools/accounts.js";
import { windsurfStateDirs } from "../plans/vendors/windsurf-plan.js";
import { isDir } from "../tools/parsers/files.js";
import { codexCandidates } from "../tools/parsers/codex.js";
import { antigravityCandidates } from "../tools/parsers/antigravity.js";
import { devinCandidates, devinDirs } from "../tools/parsers/devin.js";
import { geminiCandidates } from "../tools/parsers/gemini.js";
import { OPENCODE_WATCH_RE, opencodeDataDirs } from "../tools/parsers/opencode.js";
import { waitForPath } from "./wait-path.js";
import type { PlanSource } from "@puffinwatch/protocol";
import type { UsageTool, WatchEvent } from "../../domain/ports.js";

export type { UsageTool, WatchEvent };

export async function watchTriggers({ env, log, emit, loginSettleMs, team, quietMs }: {
  env: NodeJS.ProcessEnv; log: (line: string) => void; emit: (e: WatchEvent) => void;
  loginSettleMs?: number; team: string; quietMs: number;
}): Promise<() => void> {
  const schedule = (tool: UsageTool): void => emit({ kind: "usage", tool });
  const dirty = (source: PlanSource): void => emit({ kind: "plan-dirty", source });
  const toolOf = new Map<string, UsageTool>();
  // Watch every Claude login's projects/ folder and Codex's sessions. A login added while the agent
  // runs (~/.claude-work made later) is picked up from a watch on the home folder, and a login
  // without projects/ yet from a light watch on its own folder, so every subscription is counted.
  const watchers = new Map<string, FSWatcher>();
  const devinSessions = new Set(await devinDirs(env));
  const codexSessions = new Set<string>();
  const antigravityDirs = new Set<string>();
  // Folders that don't exist yet are waited for with one non-recursive watch on the nearest existing
  // ancestor (events, no timers), so a tool installed or signed in after the agent started still counts.
  const pathWaiters = new Map<string, () => void>();
  const waitForMissing = (target: string, onAppear: () => void): void => {
    if (pathWaiters.has(target)) return;
    pathWaiters.set(
      target,
      waitForPath(target, () => {
        pathWaiters.delete(target);
        onAppear();
      }),
    );
  };
  const watchDir = (dir: string, recursive = true, flatFiles = false): void => {
    if (watchers.has(dir)) return;
    const tool = toolOf.get(dir) ?? "scan";
    try {
      const w = flatFiles
        ? watch(dir, (_evt, file) => {
            if (!file || /\.db(-wal)?$/.test(String(file))) {
              if (antigravityDirs.has(dir)) dirty("antigravity-usage");
              schedule(tool);
            }
          })
        : recursive
        ? watch(dir, { recursive: true }, (_evt, file) => {
            if (!file || /\.jsonl?$/.test(String(file))) {
              if (devinSessions.has(dir)) dirty("windsurf-status");
              if (codexSessions.has(dir)) dirty("codex-rate-limits");
              schedule(tool);
            }
          })
        : watch(dir, (_evt, name) => {
            if (!name || String(name) === "projects") void found();
          });
      w.on("error", (e) => log(`watch error on a log folder: ${(e as NodeJS.ErrnoException).code ?? "error"}`));
      watchers.set(dir, w);
    } catch (e) {
      // The code only (EACCES, ENOENT): a message would hold the folder path, and so maybe a project name.
      log(`can't watch a log folder: ${(e as NodeJS.ErrnoException)?.code ?? "error"}`);
    }
  };
  // OpenCode: a non-recursive watch on its data dir (the database or its WAL changes), a recursive one on
  // storage/message for the old JSON files, and, while the data dir doesn't exist yet, a wait on its parent
  // that picks it up when it appears. Keys of the real watches are remembered so logDirs() counts them.
  const opencodeKeys = new Set<string>();
  const addWatch = (key: string, dir: string, recursive: boolean, onName: (name: string | null) => void, counted: boolean): void => {
    if (watchers.has(key)) return;
    try {
      const w = recursive ? watch(dir, { recursive: true }, (_e, n) => onName(n ? String(n) : null)) : watch(dir, (_e, n) => onName(n ? String(n) : null));
      w.on("error", (e) => log(`watch error on a log folder: ${(e as NodeJS.ErrnoException).code ?? "error"}`));
      watchers.set(key, w);
      if (counted) opencodeKeys.add(key);
    } catch (e) {
      log(`can't watch a log folder: ${(e as NodeJS.ErrnoException)?.code ?? "error"}`);
    }
  };
  const watchOpencode = async (): Promise<void> => {
    for (const dir of opencodeDataDirs(env)) {
      if (await isDir(dir)) {
        addWatch(dir, dir, false, (n) => {
          if (!n || OPENCODE_WATCH_RE.test(n)) {
            dirty("codex-rate-limits");
            schedule("opencode");
          }
          if (!n || n === "storage") void found();
        }, true);
        const msgs = join(dir, "storage", "message");
        if (await isDir(msgs)) addWatch(msgs, msgs, true, (n) => { if (!n || n.endsWith(".json")) schedule("opencode"); }, true);
      } else {
        waitForMissing(dir, () => void found());
      }
    }
  };
  const logDirs = () => [...watchers.keys()].filter((d) => /[\\/](projects|sessions|tmp|conversations)$/.test(d) || opencodeKeys.has(d));
  const watchLogins = async (): Promise<number> => {
    const before = logDirs().length;
    for (const a of await discoverClaudeAccounts(env)) {
      const projects = join(a.root, "projects");
      if (await isDir(projects)) {
        toolOf.set(projects, "claude-code");
        watchDir(projects);
      } else watchDir(a.root, false);
    }
    for (const d of await codexCandidates(env)) {
      if (await isDir(d)) {
        codexSessions.add(d);
        toolOf.set(d, "codex");
        watchDir(d);
      } else waitForMissing(d, () => void found());
    }
    for (const d of await geminiCandidates(env)) {
      if (await isDir(d)) {
        toolOf.set(d, "gemini");
        watchDir(d);
      } else waitForMissing(d, () => void found());
    }
    // Antigravity: one folder per client, not recursive; the db and its -wal change on every response.
    for (const d of await antigravityCandidates(env)) {
      if (await isDir(d)) {
        antigravityDirs.add(d);
        toolOf.set(d, "antigravity");
        watchDir(d, false, true);
      } else waitForMissing(d, () => void found());
    }
    await watchOpencode();
    for (const d of await devinCandidates(env)) {
      if (await isDir(d)) {
        devinSessions.add(d);
        toolOf.set(d, "devin");
        watchDir(d);
      } else waitForMissing(d, () => void found());
    }
    return logDirs().length - before;
  };
  const found = async (): Promise<void> => {
    void watchLoginFiles();
    const added = await watchLogins();
    if (added > 0) {
      log(`found ${added} new log folder${added === 1 ? "" : "s"} (a new login?); counting it too`);
      schedule("scan");
    }
  };
  await watchLogins();
  // Windsurf / Devin Desktop write their state.vscdb as the app is used (and when you sign in): that is the event to ask for the quota.
  const stateWatchers = new Map<string, FSWatcher>();
  const watchWindsurfState = (dir: string): void => {
    if (stateWatchers.has(dir)) return;
    try {
      const w = watch(dir, (_evt, name) => {
        if (name && !/^state\.vscdb/.test(String(name))) return;
        dirty("windsurf-status");
        emit({ kind: "plan-check" });
      });
      w.on("error", () => {});
      stateWatchers.set(dir, w);
    } catch {
      // Not watchable: the 5 minute check still covers it.
    }
  };
  if (env.PUFFINWATCH_NO_WINDSURF_PLAN !== "1")
    for (const d of windsurfStateDirs(env)) {
      if (await isDir(d)) watchWindsurfState(d);
      else waitForMissing(d, () => watchWindsurfState(d));
    }
  // A new Claude login (`claude auth login`, or Claude Code renewing it) rewrites .credentials.json in
  // that login's folder: ask Claude for the numbers again a moment later instead of at the next 5 minute check.
  const loginWatchers = new Map<string, FSWatcher>();
  let loginTimer: ReturnType<typeof setTimeout> | null = null;
  const loginChanged = (): void => {
    if (loginTimer) clearTimeout(loginTimer);
    loginTimer = setTimeout(() => {
      loginTimer = null;
      emit({ kind: "login-changed" });
    }, loginSettleMs ?? 2_000);
    loginTimer.unref?.();
  };
  const watchLoginFiles = async (): Promise<void> => {
    for (const a of await discoverClaudeAccounts(env)) {
      if (loginWatchers.has(a.root) || !(await isDir(a.root))) continue;
      try {
        const w = watch(a.root, (_evt, name) => {
          if (!name || /credentials\.json/.test(String(name))) loginChanged();
        });
        w.on("error", () => {});
        loginWatchers.set(a.root, w);
      } catch {
        // Not watchable: the 5 minute check still covers it.
      }
    }
  };
  await watchLoginFiles();
  let homeWatch: FSWatcher | null = null;
  if (!env.PUFFINWATCH_CLAUDE_DIRS) {
    try {
      homeWatch = watch(homedir(), (_evt, name) => {
        if (!name || /^\.(claude|codex|gemini)/.test(String(name))) void found();
      });
      homeWatch.on("error", () => {});
    } catch {
      // Home not watchable: new logins are picked up at the next start.
    }
  }
  // Recursive watches start up asynchronously; one more pass catches anything written meanwhile
  // (it only uploads if the numbers changed).
  const n = logDirs().length;
  if (n > 0) schedule("scan");
  if (n === 0) {
    log("No Claude Code, Codex, Gemini CLI, Antigravity, OpenCode or Devin CLI log folders found yet. They are picked up as soon as a tool is used.");
  } else {
    const logins = (await discoverClaudeAccounts(env)).map((a) => a.name);
    log(
      `watching ${n} log folder${n === 1 ? "" : "s"} for ${team} (Claude logins: ${logins.join(", ") || "none"}). Uploads ~${Math.round(quietMs / 1000)} s after each response.`,
    );
  }

  return () => {
    if (loginTimer) clearTimeout(loginTimer);
    for (const w of loginWatchers.values()) w.close();
    for (const w of watchers.values()) w.close();
    for (const w of stateWatchers.values()) w.close();
    for (const stop of pathWaiters.values()) stop();
    homeWatch?.close();
  };
}
