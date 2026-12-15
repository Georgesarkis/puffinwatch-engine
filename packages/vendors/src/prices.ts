import type { Provider, UsageEvent } from "@puffinwatch/protocol";

/** USD per 1M tokens. */
export interface ModelPrice {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

export interface PriceEntry extends ModelPrice {
  /** Matched against the start of the model id, longest match wins. */
  prefix: string;
  /** Time-of-day discount. "deepseek" = half price off-peak on DeepSeek's own API (see isDeepseekOffPeak). */
  offPeak?: "deepseek";
}

/**
 * Public list prices, used to turn tokens into an ESTIMATE of API-equivalent spend.
 * Subscription users (Claude Max, ChatGPT Pro) don't pay these per token; the number
 * shows what the same work would cost on the API, which is what teams budget against.
 *
 * Sources, checked 2026-12-07:
 *  - Anthropic: platform.claude.com pricing (cache write = 1.25x input, 5-minute TTL).
 *  - OpenAI: developers.openai.com/api/docs/pricing (standard tier). OpenAI has no cache write charge.
 *  - Google: ai.google.dev/gemini-api/docs/pricing (paid tier, text, prompts up to 200k tokens; rechecked
 *    2026-12-14 for Gemini 4). Thinking tokens are billed as output. Implicit cache hits cost the caching
 *    price and there is no write charge today (Gemini 4 cache writes become 1.25x input on 12 Jan 2027).
 *  - Cursor's own models (Composer, Grok): Cursor's "Models & Pricing" page (now docs.grok.com/build/agents-window/models-and-pricing), checked 2026-12-08.
 *  - OpenCode (checked 2026-12-13): opencode.ai/docs/zen for Zen's own free ids (price 0) and for Kimi
 *    (K2.5, K2.6, K3, K3.1 Pro), MiniMax M2.5/M2.7 and Qwen3.5/3.6/3.8, whose vendor pages did not list them.
 *    Zen has no cache write charge unless a write price is given there.
 *  - Z.ai GLM: docs.z.ai/guides/overview/pricing (list price, cache storage is free for now).
 *  - DeepSeek: api-docs.deepseek.com/quick_start/pricing (rechecked 2026-12-14). The table holds the peak rate.
 *    Off-peak is half: every hour except 01:00-04:00 and 06:00-10:00 UTC Mon-Fri. Applied per event when
 *    its time is known and it went to DeepSeek directly (not via Zen/OpenRouter). Chinese public holidays are
 *    off-peak too; they are not modelled, so those days are overestimated.
 *    Flash ultra-fast: Zen page. The old ids deepseek-chat / deepseek-reasoner routed to V4 Flash until DeepSeek
 *    retired them on 2026-07-24 (api-docs.deepseek.com/news/news260424), so older logs get the Flash price.
 *  - MiniMax M3, M3.1 Flash, M4: platform.minimax.io/docs/guides/pricing-paygo (standard tier, up to 512k input).
 *  - Not priced (could not confirm): Qwen3 Coder (Alibaba page not found), Moonshot's own page (tables empty).
 * Update PRICES_UPDATED whenever this table changes.
 */
export const PRICES_UPDATED = "2026-12-14";

const anthropic = (prefix: string, input: number, output: number, cacheRead: number): PriceEntry => ({
  prefix,
  input,
  output,
  cacheWrite: input * 1.25,
  cacheRead,
});
const openai = (prefix: string, input: number, output: number, cacheRead: number): PriceEntry => ({
  prefix,
  input,
  output,
  cacheWrite: 0,
  cacheRead,
});

const google = openai;
/** DeepSeek's own API: peak price in the table, half off-peak. */
const deepseek = (prefix: string, input: number, output: number, cacheRead: number): PriceEntry => ({
  ...openai(prefix, input, output, cacheRead),
  offPeak: "deepseek",
});

export const PRICE_TABLE: PriceEntry[] = [
  anthropic("claude-fable-5-2", 8, 40, 0.2),
  anthropic("claude-fable-5-1", 10, 50, 1),
  anthropic("claude-fable-5", 10, 50, 1),
  anthropic("claude-opus-5-5", 4, 20, 0.2),
  anthropic("claude-opus-5", 5, 25, 0.5),
  anthropic("claude-opus-4", 5, 25, 0.5),
  anthropic("claude-sonnet-5-5", 2, 10, 0.1),
  anthropic("claude-sonnet-5", 2, 10, 0.2),
  anthropic("claude-sonnet-4", 3, 15, 0.3),
  anthropic("claude-haiku-5-5", 0.1, 0.5, 0.01),
  anthropic("claude-haiku-4", 1, 5, 0.1),
  openai("gpt-6.2-astra", 8, 40, 0.4),
  openai("gpt-6.2-sol", 2, 10, 0.1),
  openai("gpt-6.1-sol", 2, 10, 0.1),
  openai("gpt-6-astra", 10, 50, 1),
  google("gemini-4-carbon", 4, 20, 0.2),
  google("gemini-4-neon", 3, 15, 0.15),
  google("gemini-4-hydrogen", 1.5, 7.5, 0.075),
  google("gemini-3.5-flash", 1.5, 9, 0.15),
  google("gemini-3.1-pro", 2, 12, 0.2),
  google("gemini-3.1-flash-lite", 0.25, 1.5, 0.025),
  google("gemini-3-pro", 2, 12, 0.2),
  google("gemini-3-flash", 0.5, 3, 0.05),
  google("gemini-2.5-pro", 1.25, 10, 0.125),
  google("gemini-2.5-flash", 0.3, 2.5, 0.03),
  google("gemini-2.5-flash-lite", 0.1, 0.4, 0.01),
  openai("gpt-6.1-terra", 1, 5, 0.05),
  openai("gpt-6-sol", 2, 10, 0.2),
  openai("gpt-6-luna", 0.1, 0.5, 0.01),
  // Cursor's own models (ids as cursorModelId makes them). No cache write charge listed.
  openai("composer-2.5-fast", 3, 15, 0.5),
  // "Auto" has no price of its own; Cursor bills it from the included-model pool, so priced like Composer 2.5.
  openai("auto", 0.5, 2.5, 0.2),
  openai("composer-2.5", 0.5, 2.5, 0.2),
  openai("grok-4.7-500k-fast", 6, 18, 1.5),
  openai("grok-4.7-500k", 4, 12, 1),
  openai("grok-4.7-fast", 4, 12, 1),
  openai("grok-4.7", 2, 6, 0.5),
  openai("grok-4.6-fast", 4, 12, 1),
  openai("grok-4.6", 2, 6, 0.5),
  openai("grok-4.5-fast", 4, 18, 1),
  openai("grok-4.5", 2, 6, 0.5),
  // Dotted ids as OpenCode writes them (claude-sonnet-5.5 does not start with claude-sonnet-5-5).
  anthropic("claude-fable-5.2", 8, 40, 0.2),
  anthropic("claude-fable-5.1", 10, 50, 1),
  anthropic("claude-opus-5.5", 4, 20, 0.2),
  anthropic("claude-sonnet-5.5", 2, 10, 0.1),
  anthropic("claude-haiku-5.5", 0.1, 0.5, 0.01),
  // Open models (OpenCode Zen, Z.ai, DeepSeek, MiniMax, Moonshot, Alibaba). No cache write charge unless stated.
  openai("kimi-k3.1-pro", 2, 10, 0.2),
  { prefix: "kimi-k3", input: 3, output: 15, cacheWrite: 3, cacheRead: 0.3 },
  openai("kimi-k2.6", 0.95, 4, 0.16),
  openai("kimi-k2.5", 0.6, 3, 0.1),
  openai("glm-5.4", 1.4, 4.4, 0.26),
  openai("glm-5.3-flashx", 0.37, 1.25, 0.075),
  openai("glm-5.3-flash", 0.15, 0.5, 0.03),
  openai("glm-5.3", 1.4, 4.4, 0.26),
  openai("glm-5.2", 1.4, 4.4, 0.26),
  openai("glm-5.1", 1.4, 4.4, 0.26),
  openai("glm-5", 1, 3.2, 0.2),
  openai("glm-4.7-flashx", 0.07, 0.4, 0.01),
  openai("glm-4.7-flash", 0, 0, 0),
  openai("glm-4.7", 0.6, 2.2, 0.11),
  openai("glm-4.6", 0.6, 2.2, 0.11),
  openai("glm-4.5-flash", 0, 0, 0),
  openai("glm-4.5-airx", 1.1, 4.5, 0.22),
  openai("glm-4.5-air", 0.2, 1.1, 0.03),
  openai("glm-4.5-x", 2.2, 8.9, 0.45),
  openai("glm-4.5", 0.6, 2.2, 0.11),
  deepseek("deepseek-flash", 0.3, 1.2, 0.006),
  deepseek("deepseek-chat", 0.3, 1.2, 0.006),
  deepseek("deepseek-reasoner", 0.3, 1.2, 0.006),
  deepseek("deepseek-v4-flash", 0.3, 1.2, 0.006),
  deepseek("deepseek-v4.1-flash", 0.3, 1.2, 0.006),
  openai("deepseek-v4.1-flash-ultra-fast", 1.2, 4.8, 0.024),
  openai("deepseek-v4.1-flash-free", 0, 0, 0),
  deepseek("deepseek-v4-pro", 1.32, 3.96, 0.044),
  openai("minimax-m4", 0.8, 3.1, 0.05),
  openai("minimax-m3.1-flash", 0.15, 0.6, 0.015),
  openai("minimax-m3", 0.3, 1.2, 0.06),
  openai("minimax-m2.7", 0.3, 1.2, 0.06),
  openai("minimax-m2.5", 0.3, 1.2, 0.06),
  { prefix: "qwen3.8-max", input: 2, output: 6, cacheWrite: 2.5, cacheRead: 0.25 },
  { prefix: "qwen3.8-flash", input: 0.15, output: 0.47, cacheWrite: 0.2, cacheRead: 0.016 },
  { prefix: "qwen3.8-omni-flash", input: 0.113, output: 0.382, cacheWrite: 0.113, cacheRead: 0.014 },
  { prefix: "qwen3.6-plus", input: 0.5, output: 3, cacheWrite: 0.625, cacheRead: 0.05 },
  { prefix: "qwen3.5-plus", input: 0.2, output: 1.2, cacheWrite: 0.25, cacheRead: 0.02 },
  // OpenCode Zen free models: price 0.
  ...[
    "big-pickle",
    "muse-ember-1.1-free",
    "tidepool-alpha-free",
    "iceman-free",
    "flint-v1.1-free",
    "hy4-flash-free",
    "mimo-v2.6-flash-free",
    "nemotron-3.5-lightning-free",
    "nemotron-3.5-super-vl-free",
    "subq-savant-1.4-free",
    "jev-1.13-free",
  ].map((id) => openai(id, 0, 0, 0)),
];

/** The table entry for a model (longest prefix wins), or null. */
export function findPriceEntry(model: string, table: PriceEntry[] = PRICE_TABLE): PriceEntry | null {
  const id = model.toLowerCase();
  let best: PriceEntry | null = null;
  for (const entry of table) {
    if (id.startsWith(entry.prefix) && (!best || entry.prefix.length > best.prefix.length)) best = entry;
  }
  return best;
}

export function findPrice(model: string, table: PriceEntry[] = PRICE_TABLE): ModelPrice | null {
  return findPriceEntry(model, table);
}

/** DeepSeek off-peak (half price): everything except 01:00-04:00 and 06:00-10:00 UTC, Monday to Friday. */
export function isDeepseekOffPeak(ts: Date): boolean {
  const day = ts.getUTCDay();
  if (day === 0 || day === 6) return true;
  const h = ts.getUTCHours();
  return !((h >= 1 && h < 4) || (h >= 6 && h < 10));
}

/** The entry has a time-of-day price for this provider (DeepSeek direct; missing provider = not an OpenCode router). */
export function hasOffPeak(entry: PriceEntry | null, provider?: Provider | ""): boolean {
  return entry?.offPeak === "deepseek" && (provider === undefined || provider === "" || provider === "deepseek");
}

type CostInput = Pick<UsageEvent, "model" | "inputTokens" | "outputTokens" | "cacheWriteTokens" | "cacheReadTokens"> & {
  timestamp?: Date;
  provider?: Provider;
};

/** Peak (full list) price for these tokens, ignoring time of day. Null if the model isn't in the table. */
export function peakCost(e: CostInput, table: PriceEntry[] = PRICE_TABLE): number | null {
  const p = findPriceEntry(e.model, table);
  if (!p) return null;
  return (
    (e.inputTokens * p.input +
      e.outputTokens * p.output +
      e.cacheWriteTokens * p.cacheWrite +
      e.cacheReadTokens * p.cacheRead) /
    1_000_000
  );
}

/**
 * Estimated USD for one event, or null if the model isn't in the table. With a timestamp, DeepSeek's
 * own API is billed at half price off-peak; without one, the peak price is used.
 */
export function estimateCost(e: CostInput, table: PriceEntry[] = PRICE_TABLE): number | null {
  const cost = peakCost(e, table);
  if (cost === null) return null;
  const entry = findPriceEntry(e.model, table);
  if (e.timestamp && hasOffPeak(entry, e.provider) && isDeepseekOffPeak(e.timestamp)) return cost / 2;
  return cost;
}
