import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { agyCandidates, antigravityDoctor, fetchAntigravityRaw, findAgy, minimalEnv } from "../src/infrastructure/plans/vendors/antigravity-plan.js";

/** A fake `agy` at HOME/.local/bin/agy. */
function fakeAgy(home: string, script: string, mode = 0o755): string {
  const dir = join(home, ".local", "bin");
  mkdirSync(dir, { recursive: true });
  const p = join(dir, "agy");
  writeFileSync(p, `#!/bin/sh\n${script}\n`);
  chmodSync(p, mode);
  return p;
}

const env = (home: string, agy?: string): NodeJS.ProcessEnv => ({ HOME: home, PATH: "", ...(agy ? { PUFFINWATCH_AGY_PATH: agy } : {}) });

describe.skipIf(process.platform === "win32")("Antigravity plan source", () => {
  it("finds agy by install path, PATH and the override, and returns null when there is none", async () => {
    const home = mkdtempSync(join(tmpdir(), "pw-agy-find-"));
    const agy = fakeAgy(home, "exit 0");
    // Install path (~/.local/bin/agy).
    expect(await findAgy(env(home), home, "linux")).toBe(agy);
    // The override comes first in the search list.
    expect(agyCandidates(env(home, "/x/agy"), home, "linux")[0]).toBe("/x/agy");
    // A PATH entry works too (home without an install-path agy).
    const onPath = join(home, "bin2", "agy");
    mkdirSync(join(home, "bin2"), { recursive: true });
    writeFileSync(onPath, "#!/bin/sh\nexit 0\n");
    chmodSync(onPath, 0o755);
    const noInstall = mkdtempSync(join(tmpdir(), "pw-agy-noinstall-"));
    expect(await findAgy({ HOME: noInstall, PATH: join(home, "bin2") }, noInstall, "linux")).toBe(onPath);
    // Not found at all.
    expect(await findAgy({ HOME: noInstall, PATH: "" }, noInstall, "linux")).toBeNull();
  });

  it("says not-installed (and logs nothing) when agy is not there", async () => {
    const home = mkdtempSync(join(tmpdir(), "pw-agy-none-"));
    expect(await fetchAntigravityRaw(env(home), home, "linux")).toEqual({ ok: false, reason: "not-installed" });
    expect(await fetchAntigravityRaw({ ...env(home), PUFFINWATCH_NO_ANTIGRAVITY_PLAN: "1" }, home, "linux")).toEqual({ ok: false, reason: "off" });
  });

  it("says no-login when agy answers exit 1 with 'sign in' on stderr", async () => {
    const home = mkdtempSync(join(tmpdir(), "pw-agy-login-"));
    const agy = fakeAgy(home, 'echo "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in." >&2\nexit 1');
    expect(await fetchAntigravityRaw(env(home, agy), home, "linux")).toEqual({ ok: false, reason: "no-login" });
  });

  it("says unreachable when agy runs longer than the timeout", async () => {
    const home = mkdtempSync(join(tmpdir(), "pw-agy-slow-"));
    const agy = fakeAgy(home, "sleep 5");
    expect(await fetchAntigravityRaw(env(home, agy), home, "linux", 300)).toEqual({ ok: false, reason: "unreachable" });
  });

  it("says bad-output when agy prints something that is not JSON", async () => {
    const home = mkdtempSync(join(tmpdir(), "pw-agy-json-"));
    const agy = fakeAgy(home, "echo this is not json");
    expect(await fetchAntigravityRaw(env(home, agy), home, "linux")).toEqual({ ok: false, reason: "bad-output" });
  });

  it("runs agy with a minimal env: no PuffinWatch token, no GEMINI_API_KEY, auto-update off", async () => {
    const home = mkdtempSync(join(tmpdir(), "pw-agy-env-"));
    const agy = fakeAgy(home, 'env > "$HOME/agy-env.txt"\nprintf \'%s\\n\' \'{"plan_tier":"pro","quota":{"gemini-weekly":{"remaining_fraction":0.5,"reset_time":"2026-07-06T07:50:32Z"}}}\'');
    const r = await fetchAntigravityRaw({ HOME: home, PATH: "", PUFFINWATCH_AGY_PATH: agy, PUFFINWATCH_TOKEN: "pw-SECRET", GEMINI_API_KEY: "gem-SECRET" }, home, "linux");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.plan).toBe("pro");
    const dump = readFileSync(join(home, "agy-env.txt"), "utf8");
    expect(dump).not.toContain("PUFFINWATCH");
    expect(dump).not.toContain("GEMINI_API_KEY");
    expect(dump).not.toContain("pw-SECRET");
    expect(dump).not.toContain("gem-SECRET");
    expect(dump).toContain("AGY_CLI_DISABLE_AUTO_UPDATE=true");
    expect(dump).toContain("NO_COLOR=1");
  });

  it("doctor says agy is not installed, and never prints a full path", async () => {
    const home = mkdtempSync(join(tmpdir(), "pw-agy-doctor-"));
    const doc = (await antigravityDoctor(env(home), home, "linux")).join("\n");
    expect(doc).toContain("agy not installed. Skipping.");
    expect(doc).not.toContain(home);
  });

  it("doctor reports picked quota keys without showing quota values", async () => {
    const home = mkdtempSync(join(tmpdir(), "pw-agy-doctor-ok-"));
    const agy = fakeAgy(home, `printf '%s\\n' '{"plan_tier":"pro","quota":{"model":{"remaining_fraction":0.5}}}'`);
    const doc = (await antigravityDoctor(env(home, agy), home, "linux")).join("\n");
    expect(doc).toContain("quota keys picked");
    expect(doc).not.toContain("0.5");
    expect(doc).not.toContain(home);
  });
});

describe("Antigravity plan source (pure)", () => {
  it("builds a per-OS minimal env: Windows System32 PATH, macOS homebrew first, POSIX standard", () => {
    const win = minimalEnv({ HOME: "C:\\Users\\me", SystemRoot: "C:\\Windows" }, "C:\\Users\\me", "win32");
    expect(win.PATH).toBe("C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\Wbem");
    const mac = minimalEnv({ HOME: "/Users/me" }, "/Users/me", "darwin");
    expect(mac.PATH).toBe("/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin");
    const lin = minimalEnv({ HOME: "/home/me" }, "/home/me", "linux");
    expect(lin.PATH).toBe("/usr/local/bin:/usr/bin:/bin");
    // Windows defaults SystemRoot to C:\Windows and passes the harmless runtime vars.
    const winDefault = minimalEnv({ HOME: "C:\\Users\\me", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" }, "C:\\Users\\me", "win32");
    expect(winDefault.PATH).toBe("C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\Wbem");
    expect(winDefault.LOCALAPPDATA).toBe("C:\\Users\\me\\AppData\\Local");
  });

  it("passes Windows runtime vars but never a token", () => {
    const win = minimalEnv(
      { HOME: "C:\\Users\\me", SystemRoot: "C:\\Windows", ComSpec: "C:\\Windows\\System32\\cmd.exe", PATHEXT: ".COM;.EXE", WINDIR: "C:\\Windows", ProgramData: "C:\\ProgramData", SystemDrive: "C:", PUFFINWATCH_TOKEN: "pw-SECRET", GEMINI_API_KEY: "gem-SECRET" },
      "C:\\Users\\me",
      "win32",
    );
    expect(win.ComSpec).toBe("C:\\Windows\\System32\\cmd.exe");
    expect(win.PATHEXT).toBe(".COM;.EXE");
    expect(win.WINDIR).toBe("C:\\Windows");
    expect(win.ProgramData).toBe("C:\\ProgramData");
    expect(win.SystemDrive).toBe("C:");
    expect(win.PUFFINWATCH_TOKEN).toBeUndefined();
    expect(win.GEMINI_API_KEY).toBeUndefined();
    expect(JSON.stringify(win)).not.toContain("SECRET");
  });

  it("finds the Windows agy.exe in LOCALAPPDATA and the WinGet Links paths", () => {
    const local = "C:\\Users\\me\\AppData\\Local";
    const c = agyCandidates({ LOCALAPPDATA: local, ProgramFiles: "C:\\Program Files" }, "C:\\Users\\me", "win32");
    expect(c).toContain(join(local, "agy", "bin", "agy.exe"));
    expect(c).toContain(join(local, "Microsoft", "WinGet", "Links", "agy.exe"));
    expect(c).toContain(join("C:\\Program Files", "WinGet", "Links", "agy.exe"));
  });
});
