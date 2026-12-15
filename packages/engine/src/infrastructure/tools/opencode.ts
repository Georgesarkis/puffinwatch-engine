import type { UsageSourceAdapter } from "../../domain/ports.js";
import { opencodeDirs, loadOpencode } from "./parsers/opencode.js";

export const opencode: UsageSourceAdapter = {
  tool: "opencode",
  dirs: async (env) => (await opencodeDirs(env)).map((dir) => ({ dir })),
  load: (dirs, since, env) => loadOpencode(dirs.map(({ dir }) => dir), since, env),
};
