import type { UsageSourceAdapter } from "../../domain/ports.js";
import { claudeCodeLogins, loadClaudeCode } from "./parsers/claude-code.js";

export const claudeCode: UsageSourceAdapter = {
  tool: "claude-code",
  dirs: async (env) => (await claudeCodeLogins(env)).map((login) => ({ dir: login.dir, account: login.account })),
  load: (dirs, since) => loadClaudeCode(dirs.map(({ dir, account }) => ({ dir, account: account ?? "default" })), since),
};
