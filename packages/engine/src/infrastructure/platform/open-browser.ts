import { spawn } from "node:child_process";

export function openBrowser(url: string): void {
  // Only web pages, never other schemes or anything a shell could read as a command.
  if (!/^https?:\/\/[^\s"'&|<>^%]+$/.test(url)) return;
  // Best effort: there is no browser inside Docker, so the URL is always printed too.
  const [cmd, args] =
    process.platform === "win32"
      ? // Full path: a bare name is also looked up in the folder the command runs in (a cloned repo could plant one).
        [`${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\rundll32.exe`, ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  try {
    const p = spawn(cmd, args, { stdio: "ignore", detached: true });
    p.on("error", () => {});
    p.unref();
  } catch {
    // No opener available.
  }
}
