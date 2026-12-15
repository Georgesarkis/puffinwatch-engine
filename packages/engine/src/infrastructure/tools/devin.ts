import type { UsageSourceAdapter } from "../../domain/ports.js";
import { devinDirs, loadDevin } from "./parsers/devin.js";

export const devin: UsageSourceAdapter = {
  tool: "windsurf",
  dirs: async (env) => (await devinDirs(env)).map((dir) => ({ dir })),
  load: (dirs, since) => loadDevin(dirs.map(({ dir }) => dir), since),
};
