import type { UsageSourceAdapter } from "../../domain/ports.js";
import { codexDirs, loadCodex } from "./parsers/codex.js";

export const codex: UsageSourceAdapter = {
  tool: "codex",
  dirs: async (env) => (await codexDirs(env)).map((dir) => ({ dir })),
  load: (dirs, since) => loadCodex(dirs.map(({ dir }) => dir), since),
};
