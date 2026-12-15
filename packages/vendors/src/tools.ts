import type { Provider } from "@puffinwatch/protocol";

export const TOOL_NAMES: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex", cursor: "Cursor", copilot: "GitHub Copilot", "gemini-cli": "Gemini CLI", antigravity: "Antigravity (beta)", opencode: "OpenCode", windsurf: "Windsurf (Devin)" };
export const PROVIDER_NAMES: Record<Provider, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  deepseek: "DeepSeek",
  google: "Google",
  "opencode-zen": "OpenCode Zen",
  openrouter: "OpenRouter",
  other: "Other",
};
const PROVIDER_IDS: Record<string, Provider> = {
  anthropic: "anthropic",
  openai: "openai",
  deepseek: "deepseek",
  google: "google",
  opencode: "opencode-zen",
  "opencode-zen": "opencode-zen",
  openrouter: "openrouter",
};
export function providerOf(raw: unknown): Provider {
  if (typeof raw !== "string") return "other";
  return PROVIDER_IDS[raw.trim().toLowerCase()] ?? "other";
}
export const PLAN_TOOLS: readonly string[] = ["claude-code", "codex", "copilot", "cursor", "windsurf"];
