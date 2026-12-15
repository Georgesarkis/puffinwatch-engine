/**
 * Server addresses typed by a person or carried in a sign-in link, for the CLI (via protocol) and the phone app.
 * Hand-parsed on purpose: React Native's URL is incomplete, and a link is hostile input.
 */

export interface ServerAddress {
  /** Scheme, host and port (and path, if any), with no trailing slash. */
  url: string;
  /** Host and port only: what to show a person. */
  host: string;
  hostname: string;
  https: boolean;
}

// No user@ part, spaces, control characters, query or fragment: each of those can make the address a person
// reads differ from the one the request goes to ("https://real.site@evil.site").
const SERVER_RE = /^(https?):\/\/([a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?)(:\d{1,5})?((?:\/[a-z0-9._~-]+)*)\/*$/i;

export function parseServer(raw: string): ServerAddress | null {
  const m = SERVER_RE.exec(raw.trim());
  if (!m) return null;
  const scheme = m[1]!.toLowerCase();
  const hostname = m[2]!.toLowerCase();
  if (hostname.includes("..")) return null;
  const host = `${hostname}${m[4] ?? ""}`;
  return { url: `${scheme}://${host}${m[5] ?? ""}`, host, hostname, https: scheme === "https" };
}

/** A home or office network name, where plain http is normal: localhost, a LAN or Tailscale address, a name with no dot, .local, .ts.net. */
export function privateHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (h === "localhost" || !h.includes(".")) return true;
  if (h.endsWith(".local") || h.endsWith(".ts.net")) return true;
  const ip = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!ip) return false;
  const [a, b] = [Number(ip[1]), Number(ip[2])];
  if ([a, b, Number(ip[3]), Number(ip[4])].some((n) => n > 255)) return false;
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127);
}
