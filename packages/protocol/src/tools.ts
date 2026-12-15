/**
 * The provider an OpenCode response ran on (the paying account it drew from). A fixed, closed list:
 * OpenCode's own `providerID` is mapped here and the raw id is never stored or sent, because a custom
 * provider id could carry a name.
 */
export type Provider = "anthropic" | "openai" | "deepseek" | "google" | "opencode-zen" | "openrouter" | "other";

export const PROVIDERS: readonly Provider[] = ["anthropic", "openai", "deepseek", "google", "opencode-zen", "openrouter", "other"];

export const isProvider = (v: unknown): v is Provider => typeof v === "string" && (PROVIDERS as readonly string[]).includes(v);
