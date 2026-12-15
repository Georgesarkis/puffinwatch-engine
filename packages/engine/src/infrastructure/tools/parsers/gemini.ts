import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { UsageEvent } from "@puffinwatch/protocol";
import { isDir, num, obj } from "./files.js";

/**
 * Gemini CLI keeps chats under ~/.gemini/tmp/<project hash>/chats/session-*.json(l).
 * GEMINI_CLI_HOME moves the home folder; PUFFINWATCH_GEMINI_DIRS (comma-separated tmp roots) overrides it.
 */
export async function geminiDirs(env: NodeJS.ProcessEnv = process.env, home = homedir()): Promise<string[]> {
  const out: string[] = [];
  for (const r of geminiCandidates(env, home)) if (await isDir(r)) out.push(r);
  return out;
}

/** Candidate tmp roots, whether or not they exist yet (so the agent can wait for a new one). */
export function geminiCandidates(env: NodeJS.ProcessEnv = process.env, home = homedir()): string[] {
  const roots = env.PUFFINWATCH_GEMINI_DIRS
    ? env.PUFFINWATCH_GEMINI_DIRS.split(",").map((s) => s.trim()).filter(Boolean)
    : [join(env.GEMINI_CLI_HOME || home, ".gemini", "tmp")];
  return [...new Set(roots)];
}

/** Session files: any session-*.json or *.jsonl inside a `chats` folder (subagent chats sit one level deeper). */
export async function findGeminiSessions(root: string, modifiedSince?: number): Promise<string[]> {
  const out: string[] = [];
  async function walk(d: string, inChats: boolean, depth: number): Promise<void> {
    if (depth > 4) return;
    let entries;
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const p = join(d, ent.name);
      if (ent.isDirectory()) await walk(p, inChats || ent.name === "chats", depth + 1);
      else if (inChats && ent.isFile() && /\.jsonl?$/.test(ent.name)) {
        if (modifiedSince !== undefined) {
          try {
            if ((await stat(p)).mtimeMs < modifiedSince) continue;
          } catch {
            continue;
          }
        }
        out.push(p);
      }
    }
  }
  await walk(root, false, 0);
  return out.sort();
}

/**
 * The `gemini` messages of one session file, newest version of each. Old Gemini CLI writes one JSON
 * document ({ sessionId, messages: [...] }); newer versions append JSONL records where a message is
 * written again whenever it changes (tokens arrive after the text), plus `$set` / `$rewindTo` lines.
 * Only id, timestamp, model and token counts are kept; message text is never looked at.
 */
export function geminiMessages(text: string): { sessionId: string; messages: Record<string, unknown>[] } {
  let sessionId = "";
  const byId = new Map<string, Record<string, unknown>>();
  const take = (m: unknown, i: number) => {
    const o = obj(m);
    if (!o || o.type !== "gemini") return;
    const id = typeof o.id === "string" ? o.id : `#${i}`;
    const prev = byId.get(id);
    // A later copy without tokens must not wipe the counts an earlier copy had.
    byId.set(id, prev && !obj(o.tokens) ? { ...o, tokens: prev.tokens, model: o.model ?? prev.model } : o);
  };
  const doc = (() => {
    try {
      return obj(JSON.parse(text));
    } catch {
      return null;
    }
  })();
  if (doc && Array.isArray(doc.messages)) {
    if (typeof doc.sessionId === "string") sessionId = doc.sessionId;
    doc.messages.forEach(take);
  } else {
    let i = 0;
    for (const line of text.split("\n")) {
      const t = line.trim();
      if (!t) continue;
      let rec: Record<string, unknown> | null;
      try {
        rec = obj(JSON.parse(t));
      } catch {
        continue; // partial line from a session still being written
      }
      if (!rec) continue;
      if (typeof rec.sessionId === "string") sessionId = rec.sessionId;
      const set = obj(rec.$set);
      if (set && typeof set.sessionId === "string") sessionId = set.sessionId;
      if (set && Array.isArray(set.messages)) set.messages.forEach((m) => take(m, i++));
      // $rewindTo hides messages from the chat, but their tokens were still spent: keep them.
      take(rec, i++);
    }
  }
  return { sessionId, messages: [...byId.values()] };
}

/**
 * Gemini's promptTokenCount includes cached tokens, so fresh input = input - cached (+ tool-use prompt).
 * Thinking tokens are billed as output.
 */
export function parseGeminiMessage(m: Record<string, unknown>): UsageEvent | null {
  const tokens = obj(m.tokens);
  if (!tokens || typeof m.timestamp !== "string") return null;
  const ts = new Date(m.timestamp);
  if (Number.isNaN(ts.getTime())) return null;
  const input = num(tokens.input);
  const cached = Math.min(num(tokens.cached), input);
  const thoughts = num(tokens.thoughts);
  const output = num(tokens.output) + thoughts;
  const fresh = input - cached + num(tokens.tool);
  if (fresh + cached + output === 0) return null;
  const model = typeof m.model === "string" && m.model ? m.model : "gemini-unknown";
  return {
    tool: "gemini-cli",
    model,
    timestamp: ts,
    inputTokens: fresh,
    outputTokens: output,
    cacheWriteTokens: 0,
    cacheReadTokens: cached,
    reasoningTokens: thoughts,
  };
}

export async function loadGemini(dirs: string[], modifiedSince?: number): Promise<{ events: UsageEvent[] }> {
  const events: UsageEvent[] = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    for (const file of await findGeminiSessions(dir, modifiedSince)) {
      try {
        const { sessionId, messages } = geminiMessages(await readFile(file, "utf8"));
        for (const m of messages) {
          // A resumed or copied session holds the same message again; count it once.
          const key = sessionId && typeof m.id === "string" ? `${sessionId}:${m.id}` : null;
          if (key && seen.has(key)) continue;
          const e = parseGeminiMessage(m);
          if (!e) continue;
          if (key) seen.add(key);
          events.push(e);
        }
      } catch {
        // A file that vanished or can't be read mid-session: skip it, keep the rest.
      }
    }
  }
  return { events };
}
