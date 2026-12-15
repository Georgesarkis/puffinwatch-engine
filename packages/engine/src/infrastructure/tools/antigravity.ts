import type { UsageSourceAdapter } from "../../domain/ports.js";
import { antigravityDirs, loadAntigravity } from "./parsers/antigravity.js";

export const antigravity: UsageSourceAdapter = {
  tool: "antigravity",
  dirs: async (env) => (await antigravityDirs(env)).map((dir) => ({ dir })),
  load: (dirs, since) => loadAntigravity(dirs.map(({ dir }) => dir), since),
};
