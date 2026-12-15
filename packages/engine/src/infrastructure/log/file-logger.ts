import { appendFile, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { configDir } from "../config/config-store.js";

export const agentLogFile = (env?: NodeJS.ProcessEnv) => join(configDir(env), "agent.log");

/**
 * Append agent output to a file (used by the installed service). The log never grows past
 * about 2 x maxBytes: when it is full it becomes agent.log.old (replacing the previous one).
 */
export function fileLogger(file: string, maxBytes = 1_000_000): ((s: string) => void) & { flushed: () => Promise<void> } {
  let size = -1;
  let chain: Promise<void> = Promise.resolve();
  const log = (s: string) => {
    const line = `${new Date().toISOString()} ${s}\n`;
    chain = chain
      .then(async () => {
        if (size < 0) size = await stat(file).then((x) => x.size, () => 0);
        if (size > 0 && size + Buffer.byteLength(line) > maxBytes) {
          await rename(file, `${file}.old`).catch(() => {});
          size = 0;
        }
        await appendFile(file, line);
        size += Buffer.byteLength(line);
      })
      .catch(() => {});
  };
  /** Resolves once every line written so far is on disk (tests wait on this instead of a fixed sleep). */
  return Object.assign(log, { flushed: () => chain });
}
