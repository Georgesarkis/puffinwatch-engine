import { existsSync, watch, type FSWatcher } from "node:fs";
import { dirname, relative } from "node:path";

/**
 * Wait for a file or folder to appear, with filesystem events only (no timer).
 *
 * While `target` is missing, a non-recursive watch sits on the nearest existing ancestor. Each time
 * an event names the next missing path segment (or the watcher can't say which name changed), we
 * re-check and move the watch one level down. When the target exists, the watch is closed and
 * `onAppear` runs exactly once.
 *
 * Returns a function that stops waiting (closes the watch). A watch that can't be opened is ignored,
 * like the agent's other watchers: an unwatchable folder is picked up at the next start.
 */
export function waitForPath(target: string, onAppear: () => void): () => void {
  let watcher: FSWatcher | null = null;
  let done = false;

  const stop = (): void => {
    if (done) return;
    done = true;
    watcher?.close();
    watcher = null;
  };

  const descend = (): void => {
    if (done) return;
    if (existsSync(target)) {
      stop();
      onAppear();
      return;
    }
    // Nearest existing ancestor of the target, and the one missing segment below it.
    let ancestor = target;
    while (!existsSync(ancestor)) {
      const parent = dirname(ancestor);
      if (parent === ancestor) {
        stop(); // Walked to the filesystem root: nothing to watch.
        return;
      }
      ancestor = parent;
    }
    const next = relative(ancestor, target).split(/[\\/]/)[0];
    if (!next) {
      stop();
      return;
    }
    watcher?.close();
    watcher = null;
    try {
      const w = watch(ancestor, (_evt, name) => {
        if (name === null || name === next) descend();
      });
      w.on("error", () => {});
      watcher = w;
    } catch {
      // Not watchable (permissions, or the folder vanished): picked up at the next start.
    }
    // The folder can appear between the check above and the watch being set up: check once more.
    if (existsSync(target)) descend();
  };

  descend();
  return stop;
}
