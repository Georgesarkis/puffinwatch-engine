// What the server's answers look like to us: cleaned text, the update hint, the update line.
import { cliConnectLineFor, cliOsOf, parseCliVersion, type CliUpdateNotice } from "@puffinwatch/protocol";

export const normalizeServer = (s: string): string => s.trim().replace(/\/+$/, "");

/** Printable text from a server answer: no control characters (terminal escape codes). */
export const clean = (s: unknown, max = 200): string => String(s ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "").slice(0, max);

/** Only a plain version and a yes/no from the server's answer; anything else is ignored. */
export function readUpdate(v: unknown): CliUpdateNotice | null {
  if (!v || typeof v !== "object") return null;
  const o = v as { latest?: unknown; security?: unknown };
  const latest = parseCliVersion(o.latest);
  return latest && latest !== "dev" ? { latest, security: o.security === true } : null;
}

/** The dashboard's "Connect a computer" line for this OS: reinstalls the newest version and keeps the link. */
export const updateLine = (server: string, platform: NodeJS.Platform, base: string): string => cliConnectLineFor(cliOsOf(platform), normalizeServer(server), base);

