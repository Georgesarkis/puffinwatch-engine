import { type CliUpdateNotice } from "@puffinwatch/protocol";
import { INSTALL_BASE, VERSION } from "../domain/version.js";
import { updateLine } from "../domain/server-answer.js";

export { normalizeServer, clean, readUpdate, updateLine } from "../domain/server-answer.js";

/** The notice the CLI prints when the server says it's old. The update line is built here, never taken from the server. */
export function updateNotice(u: CliUpdateNotice, server: string, platform = process.platform): string {
  return [
    u.security
      ? `!! PuffinWatch ${u.latest} has security fixes. This computer runs ${VERSION}. Update now:`
      : `PuffinWatch ${u.latest} is out (this computer runs ${VERSION}). To update, paste:`,
    `   ${updateLine(server, platform, INSTALL_BASE)}`,
  ].join("\n");
}
