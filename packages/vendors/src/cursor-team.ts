import { cursorModelId } from "./cursor.js";
import type { UsageEvent } from "@puffinwatch/protocol";

/**
 * Grok Build (Cursor) team usage, read with a team API key the admin made themselves (view usage and
 * spend only). The CLI pulls the team's hourly usage events from api.cursor.com and uploads one daily
 * count per person. Each user email is hashed on the computer (never stored or uploaded) so the server
 * can match a person to a PuffinWatch member; a hash that matches no member is dropped.
 *
 * This file is pure logic: the constants it shares and the page / upload parsers. Hashing itself needs
 * node:crypto and happens in the CLI and in the web server; both use the same prefix and normalization.
 */

/** The `account_usage.account` value for rows that came from a team key. */
export const TEAM_ACCOUNT = "team";

/** Prefix that makes a member-email hash distinct from every other hash in the product. */
export const EMAIL_HASH_PREFIX = "puffinwatch-member-email:";

/** An email, in the one canonical form the hash uses. */
export const normalizeEmail = (e: string): string => e.trim().toLowerCase();

export type CursorTeamPage =
  | { ok: true; rows: { email: string; event: UsageEvent }[]; hasNext: boolean; skipped: number }
  | { ok: false; error: string };

const PAGE_ERROR = (error: string): { ok: false; error: string } => ({ ok: false, error });

const toCount = (v: unknown): number => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
};

/**
 * Parse one page of `/teams/filtered-usage-events`. Reads only the timestamp, userEmail, model and
 * token counts, plus whether there is a next page. Conversation ids, project names, repo/PR fields and
 * everything else are never looked at. Events without token usage are kept with zero tokens (they still
 * count as a request); events with no email, a bad timestamp or an empty model are skipped and counted.
 */
export function parseCursorTeamPage(body: unknown): CursorTeamPage {
  if (!body || typeof body !== "object") return PAGE_ERROR("body must be a JSON object");
  const b = body as Record<string, unknown>;
  if (!Array.isArray(b.usageEvents)) return PAGE_ERROR("no usage events");
  const pagination = (b.pagination ?? {}) as Record<string, unknown>;
  const hasNext = pagination.hasNextPage === true;
  const rows: { email: string; event: UsageEvent }[] = [];
  let skipped = 0;
  for (const raw of b.usageEvents) {
    const e = (raw ?? {}) as Record<string, unknown>;
    const email = typeof e.userEmail === "string" ? e.userEmail : "";
    const ts = typeof e.timestamp === "number" ? e.timestamp : typeof e.timestamp === "string" ? Number(e.timestamp) : NaN;
    const model = cursorModelId(typeof e.model === "string" ? e.model : "");
    if (!email.trim() || !Number.isFinite(ts)) {
      skipped++;
      continue;
    }
    const at = new Date(ts);
    if (Number.isNaN(at.getTime()) || !model) {
      skipped++;
      continue;
    }
    const tu = (e.tokenUsage ?? {}) as Record<string, unknown>;
    rows.push({
      email,
      event: {
        tool: "cursor",
        model,
        timestamp: at,
        inputTokens: toCount(tu.inputTokens),
        outputTokens: toCount(tu.outputTokens),
        cacheWriteTokens: toCount(tu.cacheWriteTokens),
        cacheReadTokens: toCount(tu.cacheReadTokens),
        reasoningTokens: 0,
      },
    });
  }
  return { ok: true, rows, hasNext, skipped };
}
