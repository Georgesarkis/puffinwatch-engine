/**
 * The running CLI's version. The engine never reads it itself: the CLI sets it once at start
 * (`setVersion`), because release builds inject the number into the CLI entry only.
 * Not pure on purpose: one value set at start, then read-only.
 */
export let VERSION = "dev";

/** Where the installers are published. Set once by the CLI (it owns the URL); the engine only builds the update line from it. */
export let INSTALL_BASE = "";

export function setInstallBase(url: string): void {
  INSTALL_BASE = url;
}

export function setVersion(v: string): void {
  VERSION = v;
}
