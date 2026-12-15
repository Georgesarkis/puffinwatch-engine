import { INSTALL_BASE } from "./config.js";
import { PRICES_UPDATED } from "@puffinwatch/vendors";
import { renderDaily, renderExport, renderStatus, CURSOR_KEY_STATUS, CURSOR_KEY_REMOVED, cursorKeyProblem, cursorKeyExplain } from "./commands.js";
import { setInstallBase, setVersion, discoverClaudeAccounts, loadAll, loadClaudeCode, isDir, diagnoseClaudePlan, copilotDoctor, windsurfDoctor, antigravityDoctor, codexDoctor, configDir, deleteConfig, readConfig, teamEnv, writeConfig, type TeamConfig, logout, push, openBrowser, buildUpload, defaultDeviceName, login, updateNotice, normalizeServer, runAgent, fileLogger, agentInstall, agentStatus, agentUninstall, restartAgent, deleteCursorTeamKey, probeCursorTeamKey, readCursorTeamKey, validCursorTeamKey, writeCursorTeamKey } from "@puffinwatch/engine";
import { join } from "node:path";
import { VERSION } from "./version.js";
import { uninstall } from "./uninstall.js";
import { addClaude } from "./add-claude.js";

const HELP = `puffinwatch: see what your AI coding tools cost

Usage:
  puffinwatch [status]         Spend today and this week; limits are on the dashboard
  puffinwatch daily [--days N] Daily tokens and estimated cost per tool and model (default 7)
  puffinwatch export           The JSON a team dashboard would receive (daily counts only)
  puffinwatch sources          Which log folders were found
  puffinwatch doctor           Check why Claude, Copilot, Codex, Windsurf and Antigravity plan numbers can or can't be fetched
  puffinwatch open             Open your team dashboard, or show status if not linked
  puffinwatch --version        Which version this is
  puffinwatch add-claude work  Add a second Claude account (e.g. work next to personal): signs it in
                              and makes a claude-work command that starts Claude with it
  puffinwatch uninstall        Remove PuffinWatch from this computer (agent, tray, startup entry,
                              program). Asks whether to keep the team link; skip the question
                              with --keep-link or --remove-link

Team dashboard:
  puffinwatch connect --server URL [--name "Work PC"]
                              Everything in one go: link this computer (browser opens, click
                              Approve), upload, and start the background agent
  puffinwatch login --server URL [--name "Work PC"] [--accounts work]
                              Link this computer to your team (opens the browser)
  puffinwatch push [--days N]  Upload daily counts for the last N days (default 35)
  puffinwatch agent            Upload live: watch the log folders, send changes ~5 s after each response
  puffinwatch agent install    Run the agent in the background at every sign-in (Windows, Linux)
  puffinwatch agent uninstall  Stop and remove it      puffinwatch agent status   Is it running?
  puffinwatch team             Which team this computer uploads to
  puffinwatch cursor-key       Connect a Cursor (Grok Build) team key (beta): counts Cursor for the
                               whole team. --remove or --status
  puffinwatch logout           Unlink this computer and delete its token

Options:
  --offline          Don't sync; local logs only

Once logged in, status also uploads today's counts to your team (skip with --offline).
Uploads hold only date, tool, model, token counts and estimated cost: run
puffinwatch export to see exactly what is sent.

Reads Claude Code logs (~/.claude, ~/.config/claude or $CLAUDE_CONFIG_DIR) and
Codex logs (~/.codex or $CODEX_HOME) and Gemini CLI chats (~/.gemini/tmp or
$GEMINI_CLI_HOME) and Antigravity (beta) conversations (~/.gemini/antigravity*,
$PUFFINWATCH_ANTIGRAVITY_DIRS) and OpenCode's database (~/.local/share/opencode) and Devin CLI sessions (beta,
~/.local/share/devin or $PUFFINWATCH_DEVIN_DIR). Only model names, timestamps and token
counts are read. Prompts and code never are.

Limits and forecast are on the dashboard.`;

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(argv: string[]): Promise<number> {
  setInstallBase(INSTALL_BASE);
  setVersion(VERSION); // the engine never reads the build-time number itself
  const cmd = argv[0] && !argv[0].startsWith("-") ? argv[0] : "status";
  if (argv.includes("--help") || argv.includes("-h") || cmd === "help") {
    console.log(HELP);
    return 0;
  }
  if (argv.includes("--version") || argv.includes("-v") || cmd === "version") {
    console.log(`puffinwatch ${VERSION}`);
    return 0;
  }
  if (cmd === "open") {
    // Used by the Start menu / app launcher shortcut the installer creates.
    const cfg = await readConfig();
    if (cfg) {
      const url = new URL("/dashboard", cfg.server).toString();
      console.log(`Opening ${url}`);
      openBrowser(url);
      return 0;
    }
    const code = await main(["status", ...argv.slice(1).filter((a) => a !== "--pause")]);
    if (argv.includes("--pause") && process.stdin.isTTY) {
      process.stdout.write("\nPress Enter to close.");
      await new Promise<void>((r) => process.stdin.once("data", () => r()));
      process.stdin.pause();
    }
    return code;
  }
  if (cmd === "doctor") {
    const accounts = await discoverClaudeAccounts();
    if (accounts.length === 0) console.log(await diagnoseClaudePlan());
    for (const a of accounts) {
      console.log(`[${a.name}] ${a.root}`);
      console.log(await diagnoseClaudePlan({ ...process.env, CLAUDE_CONFIG_DIR: a.root }));
      console.log("");
    }
    console.log((await copilotDoctor()).join("\n"));
    console.log("");
    console.log((await codexDoctor()).join("\n"));
    console.log("");
    console.log((await windsurfDoctor()).join("\n"));
    console.log("");
    console.log((await antigravityDoctor()).join("\n"));
    return 0;
  }
  if (cmd === "uninstall") {
    return uninstall({ keepLink: argv.includes("--keep-link") ? true : argv.includes("--remove-link") ? false : undefined });
  }
  if (cmd === "add-claude") return addClaude(argv[1], { login: !argv.includes("--no-login") });
  if (cmd === "login") return cmdLogin(argv);
  if (cmd === "connect") return cmdConnect(argv);
  if (cmd === "cursor-key") return cmdCursorKey(argv);
  if (cmd === "logout") {
    const cfg = await readConfig();
    if (!cfg) {
      console.log("This computer isn't linked to a team.");
      return 0;
    }
    await logout(cfg);
    await deleteConfig();
    console.log(`Unlinked from ${cfg.team}. The token is deleted from this computer.`);
    return 0;
  }
  if (cmd === "agent") {
    const sub = argv[1];
    if (sub === "install") console.log(await agentInstall());
    else if (sub === "uninstall") console.log(await agentUninstall());
    else if (sub === "status") console.log(await agentStatus());
    else {
      const cfg = await readConfig();
      if (!cfg) {
        console.error("Not linked to a team. Run: puffinwatch login --server <URL>");
        return 1;
      }
      const logFile = flag(argv, "--log");
      const statusFile = join(configDir(), "status.json");
      await runAgent(cfg, logFile ? { log: fileLogger(logFile), statusFile } : { statusFile });
    }
    return 0;
  }
  if (cmd === "team") {
    const cfg = await readConfig();
    console.log(
      cfg
        ? `Team ${cfg.team} at ${cfg.server}
You: ${cfg.member}   This computer: ${cfg.device}
Claude logins uploaded: ${cfg.claudeAccounts?.join(", ") ?? "all"}`
        : "Not linked to a team. Run: puffinwatch login --server <your team's PuffinWatch URL>",
    );
    return 0;
  }
  if (cmd === "push") {
    const cfg = await readConfig();
    if (!cfg) {
      console.error("Not linked to a team. Run: puffinwatch login --server <URL>");
      return 1;
    }
    const days = Number(flag(argv, "--days") ?? 35);
    const r = await syncTeam(cfg, Number.isFinite(days) && days > 0 ? Math.min(Math.floor(days), 400) : 35);
    console.log(`Uploaded ${r.rows} rows (${r.days} days) to ${r.team}.`);
    if (r.update) console.log(`\n${updateNotice(r.update, cfg.server)}`);
    return 0;
  }
  if (cmd === "limits") {
    const cfg = await readConfig();
    console.log(cfg ? `Limits and forecast: ${new URL("/dashboard", cfg.server)}` : "Limits and forecast: connect this computer (puffinwatch connect) and open the dashboard.");
    return 0;
  }
  const { events, sources } = await loadAll();
  switch (cmd) {
    case "status": {
      const offline = argv.includes("--offline");
      const now = new Date();
      const parts: string[] = [];
      // One section per Claude login (e.g. ~/.claude and ~/.claude-work).
      const accounts = await discoverClaudeAccounts();
      for (const acct of accounts) {
        const projects = join(acct.root, "projects");
        const local = (await isDir(projects)) ? await loadClaudeCode([projects]) : { events: [] };
        const text = renderStatus(local.events, {
          now,
          tools: ["claude-code"],
          claudeAccount: accounts.length > 1 ? acct.name : undefined,
          footer: false,
        });
        if (text) parts.push(text);
      }
      const codex = renderStatus(
        events.filter((e) => e.tool === "codex"),
        { now, tools: ["codex"], footer: false },
      );
      if (codex) parts.push(codex);
      const gemini = renderStatus(
        events.filter((e) => e.tool === "gemini-cli"),
        { now, tools: ["gemini-cli"], footer: false },
      );
      if (gemini) parts.push(gemini);
      const antigravity = renderStatus(
        events.filter((e) => e.tool === "antigravity"),
        { now, tools: ["antigravity"], footer: false },
      );
      if (antigravity) parts.push(antigravity);
      const opencode = renderStatus(
        events.filter((e) => e.tool === "opencode"),
        { now, tools: ["opencode"], footer: false },
      );
      if (opencode) parts.push(opencode);
      const windsurf = renderStatus(
        events.filter((e) => e.tool === "windsurf"),
        { now, tools: ["windsurf"], footer: false },
      );
      if (windsurf) parts.push(windsurf);
      if (parts.length === 0) {
        console.log("No Claude Code, Codex, Gemini CLI, Antigravity, OpenCode or Devin CLI usage found on this machine.");
      } else {
        console.log(parts.join("\n\n") + `\n\nDollar amounts are API list-price estimates (prices from ${PRICES_UPDATED}).`);
      }
      const cfg = await readConfig();
      console.log(cfg ? `Limits and forecast: ${new URL("/dashboard", cfg.server)}` : "Limits and forecast: connect this computer (puffinwatch connect) and open the dashboard.");
      if (cfg && !offline) {
        try {
          const r = await syncTeam(cfg, 8);
          console.log(`Synced to team ${r.team}.`);
          if (r.update) console.log(`\n${updateNotice(r.update, cfg.server)}`);
        } catch (e) {
          console.log(`Team sync skipped: ${e instanceof Error ? e.message : e}`);
        }
      }
      return 0;
    }
    case "daily": {
      const days = Number(flag(argv, "--days") ?? 7);
      console.log(renderDaily(events, Number.isFinite(days) && days > 0 ? Math.floor(days) : 7));
      return 0;
    }
    case "export":
      console.log(renderExport(events));
      return 0;
    case "sources":
      for (const s of sources) {
        console.log(`${s.tool}: ${s.dirs.length ? s.dirs.join(", ") : "not found"} (${s.events} responses)`);
      }
      return 0;
    default:
      console.error(`Unknown command: ${cmd}\n\n${HELP}`);
      return 1;
  }
}

/** Events from the Claude logins this computer uploads (all, or the ones chosen at login) plus Codex. */
async function syncTeam(cfg: TeamConfig, days: number) {
  return push(cfg, buildUpload((await loadAll(await teamEnv(cfg))).events, days));
}

async function cmdLogin(argv: string[]): Promise<number> {
  const existing = await readConfig();
  const server = flag(argv, "--server") ?? process.env.PUFFINWATCH_SERVER ?? process.env.LIMITCLOCK_SERVER ?? existing?.server;
  if (!server) {
    console.error("Which server? Run: puffinwatch login --server https://your-puffinwatch-site");
    return 1;
  }
  const accounts = flag(argv, "--accounts")?.split(",").map((s) => s.trim()).filter(Boolean);
  if (accounts) {
    const found = (await discoverClaudeAccounts()).map((a) => a.name);
    const missing = accounts.filter((a) => !found.includes(a));
    if (missing.length) console.log(`Note: no Claude login named ${missing.join(", ")} on this computer (found: ${found.join(", ") || "none"}).`);
  }
  // The old token goes only back to the server that issued it.
  const previousToken = existing && normalizeServer(existing.server) === normalizeServer(server) ? existing.token : undefined;
  const cfg = await login({ server, deviceName: flag(argv, "--name") ?? defaultDeviceName(), claudeAccounts: accounts, open: !argv.includes("--no-browser"), previousToken });
  await writeConfig(cfg);
  console.log(`\nLinked to team ${cfg.team} as ${cfg.member}.`);
  try {
    const r = await syncTeam(cfg, 35);
    console.log(`Uploaded ${r.rows} rows (${r.days} days). Open ${cfg.server}/dashboard to see them.`);
    if (r.update) console.log(`\n${updateNotice(r.update, cfg.server)}`);
  } catch (e) {
    console.log(`First upload failed: ${e instanceof Error ? e.message : e}. Try puffinwatch push.`);
  }
  // A running agent may be idling as "unlinked" after its old login was removed: restart it so it
  // picks up this login without a manual step.
  if (await restartAgent().catch(() => false)) console.log("The background agent restarted with the new login.");
  return 0;
}

/**
 * One step for "add a computer": link (unless already linked to this server), upload,
 * start the background agent. Prints one line per step and a clear result.
 */
async function cmdConnect(argv: string[]): Promise<number> {
  const ok = (s: string) => console.log(`  OK    ${s}`);
  const bad = (step: string, e: unknown, fix: string) => {
    console.log(`  FAIL  ${step}: ${String(e instanceof Error ? e.message : e).trim()}`);
    console.log(`\nNot finished. ${fix}`);
    return 1;
  };
  const existing = await readConfig();
  const server = flag(argv, "--server") ?? process.env.PUFFINWATCH_SERVER ?? process.env.LIMITCLOCK_SERVER ?? existing?.server;
  if (!server) {
    console.error("Which server? Run: puffinwatch connect --server https://your-puffinwatch-site");
    return 1;
  }
  let cfg = existing;
  if (!cfg || normalizeServer(cfg.server) !== normalizeServer(server)) {
    console.log("Linking this computer.\n");
    try {
      const accounts = flag(argv, "--accounts")?.split(",").map((s) => s.trim()).filter(Boolean);
      cfg = await login({ server, deviceName: flag(argv, "--name") ?? defaultDeviceName(), claudeAccounts: accounts, open: !argv.includes("--no-browser") });
      await writeConfig(cfg);
    } catch (e) {
      return bad("Link", e, "Paste the install line again to retry.");
    }
    console.log("");
  }
  ok(`Linked to team ${cfg.team} as ${cfg.member}`);
  try {
    const r = await syncTeam(cfg, 35);
    ok(`Uploaded ${r.days} day${r.days === 1 ? "" : "s"} of usage`);
  } catch (e) {
    return bad("Upload", e, `Check that ${cfg.server} opens in your browser, then paste the install line again.`);
  }
  if (!argv.includes("--no-agent")) {
    try {
      const msg = await agentInstall();
      ok(`Background agent running (${/Startup folder/.test(msg) ? "Startup folder" : /Task Scheduler/.test(msg) ? "Task Scheduler" : /systemd/.test(msg) ? "systemd" : "launchd"}). Uploads within seconds of every response.`);
    } catch (e) {
      return bad("Background agent", e, "Usage was uploaded once. Send this message to your admin, or run puffinwatch agent in a terminal and leave it open.");
    }
  }
  console.log(`\nAll done. Dashboard: ${new URL("/dashboard", cfg.server).toString()}`);
  return 0;
}

/** Read a line without echoing it (only used when stdin is a terminal). */
function readHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    const tty = stdin.isTTY;
    let buf = "";
    const finish = (): void => {
      stdin.removeListener("data", onData);
      if (tty) {
        try {
          stdin.setRawMode(false);
        } catch {
          // Not a raw-mode terminal; leave it.
        }
      }
      stdin.pause();
      process.stdout.write("\n");
      resolve(buf.trim());
    };
    const onData = (chunk: Buffer): void => {
      for (const ch of chunk.toString()) {
        if (ch === "\r" || ch === "\n") return finish();
        if (ch === "\u0003") {
          buf = "";
          return finish();
        }
        if (ch === "\u007f" || ch === "\b") buf = buf.slice(0, -1);
        else if (ch >= " ") buf += ch;
      }
    };
    process.stdout.write(question);
    if (tty) {
      try {
        stdin.setRawMode(true);
      } catch {
        // Fine: the terminal may echo the key; it is still never logged.
      }
    }
    stdin.resume();
    stdin.on("data", onData);
  });
}

/** The key from $PUFFINWATCH_CURSOR_TEAM_KEY, a hidden prompt (TTY) or stdin (piped). Never logged. */
async function readCursorKeyInput(env: NodeJS.ProcessEnv): Promise<string> {
  const fromEnv = env.PUFFINWATCH_CURSOR_TEAM_KEY;
  if (fromEnv) return fromEnv.trim();
  if (process.stdin.isTTY) return readHidden("Paste the Cursor team key (it stays hidden): ");
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8").trim();
}

/**
 * `puffinwatch cursor-key`: connect a Cursor (Grok Build) team key the admin made themselves. Explains
 * where to make it, reads the key (hidden prompt / stdin / env), makes one test call and only saves
 * when Cursor answers 200. The key is never printed, never a command-line argument, never in a log.
 */
async function cmdCursorKey(argv: string[]): Promise<number> {
  const cfg = await readConfig();
  if (!cfg) {
    console.error("Not linked to a team. Run: puffinwatch login --server <URL>");
    return 1;
  }
  if (argv.includes("--remove")) {
    await deleteCursorTeamKey();
    console.log(CURSOR_KEY_REMOVED);
    if (await restartAgent().catch(() => false)) console.log("The background agent restarted.");
    return 0;
  }
  if (argv.includes("--status")) {
    console.log((await readCursorTeamKey()) ? CURSOR_KEY_STATUS.saved : CURSOR_KEY_STATUS.none);
    return 0;
  }
  console.log(cursorKeyExplain());
  const key = await readCursorKeyInput(process.env);
  if (!key) {
    console.error("No key given. Pipe it in, or set PUFFINWATCH_CURSOR_TEAM_KEY.");
    return 1;
  }
  if (!validCursorTeamKey(key)) {
    console.error("That doesn't look like a Cursor team API key (it should be 20-200 characters of letters, numbers, _ and -).");
    return 1;
  }
  const probe = await probeCursorTeamKey(key);
  if (!probe.ok) {
    console.error(cursorKeyProblem(probe.code, probe.detail));
    return 1;
  }
  await writeCursorTeamKey(key);
  console.log("Saved. Cursor team usage is now counted for the whole team.");
  if (await restartAgent().catch(() => false)) console.log("The background agent restarted.");
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
