import type { UsageSourceAdapter } from "../../domain/ports.js";
import { geminiDirs, loadGemini } from "./parsers/gemini.js";

export const gemini: UsageSourceAdapter = {
  tool: "gemini-cli",
  dirs: async (env) => (await geminiDirs(env)).map((dir) => ({ dir })),
  load: (dirs, since) => loadGemini(dirs.map(({ dir }) => dir), since),
};
