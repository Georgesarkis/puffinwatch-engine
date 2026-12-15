import type { UsageEvent } from "@puffinwatch/protocol";

/**
 * Cursor keeps no usage logs on the computer. Its usage export (the CSV behind
 * "Export" on cursor.com/dashboard > Usage, also fetched by the agent) has one row
 * per request with model and token counts. Since 31 July 2026 its Cost column is
 * empty for self-serve plans, so cost is always estimated from tokens with our table.
 *
 * Only these columns are read: Date, Model and the token counts. Anything else
 * (Kind, Max Mode, User/email on team exports, Cost) is never looked at.
 */

/** Split CSV text into rows. Handles quotes, doubled quotes, commas and newlines inside quotes, CRLF and a BOM. */
export function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((f) => f !== "")) rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f !== "")) rows.push(row);
  return rows;
}

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Header names Cursor has used, normalized (lowercase, punctuation as spaces). */
const COLUMNS = {
  date: ["date", "timestamp", "time"],
  model: ["model"],
  inputWithCacheWrite: ["input w cache write", "input with cache write"],
  inputWithoutCacheWrite: ["input w o cache write", "input without cache write", "input tokens", "input"],
  cacheRead: ["cache read", "cache read tokens"],
  output: ["output tokens", "output"],
  total: ["total tokens", "total"],
} as const;

export type CursorCsvResult =
  | { ok: true; events: UsageEvent[]; skipped: number }
  | { ok: false; error: string };

const toCount = (v: string | undefined): number => {
  const n = Number((v ?? "").replace(/[,\s]/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};

function parseDate(v: string): Date | null {
  const s = v.trim();
  if (!s) return null;
  if (/^\d{10,13}$/.test(s)) return new Date(s.length === 13 ? Number(s) : Number(s) * 1000);
  // "2026-12-08 14:03:11" has no zone: Cursor's dashboard exports in UTC.
  const iso = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s) ? `${s.replace(" ", "T")}Z` : s;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : new Date(t);
}

/** Parse Cursor's usage CSV into usage events (tool "cursor"). Rows without a date or model are skipped. */
export function parseCursorCsv(text: string): CursorCsvResult {
  const rows = csvRows(text);
  if (rows.length === 0) return { ok: false, error: "The file is empty." };
  const header = rows[0]!.map(norm);
  const col = (names: readonly string[]) => {
    for (const n of names) {
      const i = header.indexOf(n);
      if (i >= 0) return i;
    }
    return -1;
  };
  const c = {
    date: col(COLUMNS.date),
    model: col(COLUMNS.model),
    withCw: col(COLUMNS.inputWithCacheWrite),
    withoutCw: col(COLUMNS.inputWithoutCacheWrite),
    cacheRead: col(COLUMNS.cacheRead),
    output: col(COLUMNS.output),
    total: col(COLUMNS.total),
  };
  if (c.date < 0 || c.model < 0 || (c.withCw < 0 && c.withoutCw < 0) || c.output < 0)
    return { ok: false, error: "This doesn't look like Cursor's usage export (needs Date, Model, input and output token columns)." };

  const events: UsageEvent[] = [];
  let skipped = 0;
  for (const r of rows.slice(1)) {
    const at = parseDate(r[c.date] ?? "");
    const model = cursorModelId(r[c.model] ?? "");
    if (!at || !model) {
      skipped++;
      continue;
    }
    const withCw = c.withCw >= 0 ? toCount(r[c.withCw]) : null;
    const withoutCw = c.withoutCw >= 0 ? toCount(r[c.withoutCw]) : null;
    const inputTokens = withoutCw ?? withCw ?? 0;
    // "Input (w/ Cache Write)" includes the cache write; the difference is what was written to the cache.
    const cacheWriteTokens = withCw !== null && withoutCw !== null ? Math.max(0, withCw - withoutCw) : 0;
    events.push({
      tool: "cursor",
      model,
      timestamp: at,
      inputTokens,
      outputTokens: toCount(r[c.output]),
      cacheWriteTokens,
      cacheReadTokens: c.cacheRead >= 0 ? toCount(r[c.cacheRead]) : 0,
      reasoningTokens: 0,
    });
  }
  return { ok: true, events, skipped };
}

const FAMILIES = "opus|sonnet|haiku|fable";

/**
 * Turn Cursor's model name into the id our price table uses, e.g.
 * "claude-4.5-sonnet-thinking" -> "claude-sonnet-4-5", "Claude Opus 5.5 (Anthropic)" -> "claude-opus-5-5",
 * "GPT-6.2 Sol" -> "gpt-6.2-sol", "Composer 2.5 (Fast)" -> "composer-2.5-fast". Returns "" when nothing usable is left.
 */
export function cursorModelId(raw: string): string {
  let s = raw.toLowerCase().trim();
  // "Fast" is a speed mode in display names ("Grok 4.7 Fast", "Composer 2.5 (Fast)") and in raw ids
  // that end in "-fast" ("grok-4-fast"). A mid-name "fast" ("grok-code-fast-1") is part of the model
  // name, not a mode, so it stays put instead of being stripped and re-appended as "grok-code-1-fast".
  const fast = /\bfast\b/.test(s) && !/-fast-\d/.test(s);
  s = s
    .replace(/\([^)]*\)/g, " ") // "(Anthropic)", "(Fast)"
    .replace(/\bmax mode\b/g, " ")
    .replace(/[\s_]+/g, "-")
    .replace(/-(thinking|high|medium|low|xhigh|max|preview)(?=-|$)/g, "")
    .replace(/[^a-z0-9.-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  if (!s) return "";
  if (new RegExp(`^(${FAMILIES})\\b`).test(s)) s = `claude-${s}`;
  // claude-4.5-sonnet -> claude-sonnet-4-5 ; claude-opus-5.5 -> claude-opus-5-5
  const pre = s.match(new RegExp(`^claude-(\\d+)(?:[.-](\\d+))?-(${FAMILIES})(.*)$`));
  if (pre) s = `claude-${pre[3]}-${pre[1]}${pre[2] ? `-${pre[2]}` : ""}${pre[4]}`;
  if (s.startsWith("claude-")) s = s.replace(/\./g, "-");
  // gpt-6-2-sol -> gpt-6.2-sol (OpenAI ids keep the dot)
  s = s.replace(/^gpt-(\d+)-(\d+)-/, "gpt-$1.$2-");
  // "Cursor Grok 4.6 Medium" / "cursor-grok-4.6-medium" -> "grok-4.6": the "cursor-" (and the Grok Build
  // rebrand's "grok-build-") prefix is the product name, not part of the model id our price table uses.
  s = s.replace(/^(cursor|grok-build)-/, "");
  if (fast) s = s.endsWith("-fast") ? s : `${s}-fast`;
  return s.slice(0, 80);
}
