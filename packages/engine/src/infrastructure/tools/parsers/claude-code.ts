import { homedir } from "node:os";
import { join } from "node:path";
import { LOGIN_RE, type UsageEvent } from "@puffinwatch/protocol";
import { discoverClaudeAccounts } from "../accounts.js";
import { findJsonl, isDir, num, obj, readJsonl } from "./files.js";

/** One login's log folder and the login name its spend is tagged with. */
export interface ClaudeLogDir {
  dir: string;
  account: string;
}

/** Every Claude login's projects/ folder, with its login name (invalid names count as "default", like plan uploads). */
export async function claudeCodeLogins(env: NodeJS.ProcessEnv = process.env, home = homedir()): Promise<ClaudeLogDir[]> {
  const out: ClaudeLogDir[] = [];
  for (const acct of await discoverClaudeAccounts(env, home)) {
    const p = join(acct.root, "projects");
    if (await isDir(p)) out.push({ dir: p, account: LOGIN_RE.test(acct.name) ? acct.name : "default" });
  }
  return out;
}

/**
 * Every Claude Code projects/ folder of JSONL logs, across all logins
 * ($CLAUDE_CONFIG_DIR, else ~/.claude, ~/.config/claude and ~/.claude-<name>).
 */
export async function claudeCodeDirs(env: NodeJS.ProcessEnv = process.env, home = homedir()): Promise<string[]> {
  return (await claudeCodeLogins(env, home)).map((l) => l.dir);
}

/**
 * Turn one parsed log line into a usage event, or null if it isn't a billed
 * assistant response. Reads only model, timestamp and token counts.
 */
export function parseClaudeLine(line: unknown): { key: string | null; event: UsageEvent } | null {
  const o = obj(line);
  // Tolerant of small format moves: usage and model are read from message, else from the line itself.
  const msg = obj(o?.message) ?? o;
  const usage = obj(msg?.usage) ?? obj(o?.usage);
  const tsRaw = o?.timestamp ?? o?.ts ?? o?.time;
  if (!o || !msg || !usage || (typeof tsRaw !== "string" && typeof tsRaw !== "number")) return null;
  const model = typeof msg.model === "string" ? msg.model : typeof o.model === "string" ? o.model : "";
  if (!model || model === "<synthetic>") return null;
  const ts = new Date(tsRaw);
  if (Number.isNaN(ts.getTime())) return null;
  const event: UsageEvent = {
    tool: "claude-code",
    model,
    timestamp: ts,
    inputTokens: num(usage.input_tokens),
    outputTokens: num(usage.output_tokens),
    cacheWriteTokens: num(usage.cache_creation_input_tokens),
    cacheReadTokens: num(usage.cache_read_input_tokens),
    reasoningTokens: 0,
  };
  if (event.inputTokens + event.outputTokens + event.cacheWriteTokens + event.cacheReadTokens === 0) return null;
  // The same response is logged again when a session is resumed or forked; dedupe on message + request id.
  const key = typeof msg.id === "string" && msg !== o ? `${msg.id}:${typeof o.requestId === "string" ? o.requestId : ""}` : null;
  return { key, event };
}

export interface ClaudeLoad {
  events: UsageEvent[];
}

export async function loadClaudeCode(dirs: (string | ClaudeLogDir)[], modifiedSince?: number): Promise<ClaudeLoad> {
  const seen = new Set<string>();
  const events: UsageEvent[] = [];
  for (const dir of dirs) {
    const folder = typeof dir === "string" ? dir : dir.dir;
    const account = typeof dir === "string" ? undefined : dir.account;
    for (const file of await findJsonl(folder, modifiedSince)) {
      try {
      for await (const line of readJsonl(file)) {
        const parsed = parseClaudeLine(line);
        if (!parsed) continue;
        if (parsed.key) {
          if (seen.has(parsed.key)) continue;
          seen.add(parsed.key);
        }
        events.push(account === undefined ? parsed.event : { ...parsed.event, account });
      }
      } catch {
        // A file that vanished or can't be read mid-session: skip it, keep the rest.
      }
    }
  }
  return { events };
}
