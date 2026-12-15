/** Newest released CLI; kept equal to apps/cli/package.json. */
export const CLI_LATEST = "0.1.14";
export const CLI_VERSION_HEADER = "x-puffinwatch-version";
export const CLI_OS_HEADER = "x-puffinwatch-os";
export type CliOs = "windows" | "linux" | "macos";
export interface CliUpdateNotice {
  latest: string;
  security: boolean;
}
const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
export function parseCliVersion(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (s === "dev") return s;
  return VERSION_RE.test(s) ? s.split(".").map((n) => String(Number(n))).join(".") : null;
}
export function parseCliOs(v: unknown): CliOs | null {
  return v === "windows" || v === "linux" || v === "macos" ? v : null;
}
export function cliOsOf(platform: string): CliOs {
  return platform === "win32" ? "windows" : platform === "darwin" ? "macos" : "linux";
}
export function compareVersions(a: string, b: string): number {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}
/** The install/update line for one OS. `base` is where the installer files are published; the caller owns that URL. */
export function cliConnectLineFor(os: CliOs, server: string, base: string): string {
  return os === "windows"
    ? `$env:PUFFINWATCH_SERVER='${server}'; irm ${base}/install.ps1 | iex`
    : `curl -fsSL ${base}/install.sh | sh -s -- --server ${server}`;
}
