import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseUpload, type UsageEvent } from "@puffinwatch/protocol";
import { deleteConfig, readConfig, writeConfig } from "../src/infrastructure/config/config-store.js";
import { push } from "../src/infrastructure/egress/server-client.js";
import { buildUpload } from "../src/application/build-upload.js";
import { login } from "../src/main.js";

const ev = (iso: string, model = "claude-opus-5-5"): UsageEvent => ({
  tool: "claude-code",
  model,
  timestamp: new Date(iso),
  inputTokens: 10,
  outputTokens: 20,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  reasoningTokens: 0,
});

describe("team upload", () => {
  it("uploads separate Claude logins", () => {
    const t = "2026-12-07T10:00:00Z";
    const p = buildUpload([{ ...ev(t), account: "default" }, { ...ev(t), account: "work" }], 7, new Date("2026-12-07T12:00:00Z"));
    expect(p.days.map((d) => d.account)).toEqual(["default", "work"]);
    expect(parseUpload(JSON.parse(JSON.stringify(p))).ok).toBe(true);
  });
  it("uploads only the login name alongside the usual row keys", () => {
    const p = buildUpload([{ ...ev("2026-12-07T10:00:00Z"), account: "work" }], 7, new Date("2026-12-07T12:00:00Z"));
    expect(Object.keys(p.days[0]!).sort()).toEqual(["account", "cacheReadTokens", "cacheWriteTokens", "date", "estimatedCostUsd", "inputTokens", "model", "outputTokens", "requests", "tool"].sort());
  });
  it("sends only daily counts, which the server accepts", () => {
    const p = buildUpload([ev("2026-12-07T10:00:00Z"), ev("2026-11-01T10:00:00Z"), ev("2026-12-07T10:00:00Z", "<synthetic>")], 7, new Date("2026-12-07T12:00:00Z"));
    expect(p.days).toHaveLength(1);
    expect(Object.keys(p.days[0]!).sort()).toEqual(
      ["cacheReadTokens", "cacheWriteTokens", "date", "estimatedCostUsd", "inputTokens", "model", "outputTokens", "requests", "tool"].sort(),
    );
    expect(parseUpload(JSON.parse(JSON.stringify(p))).ok).toBe(true);
  });

  it("logs in with a device code, saves the token and uploads with it", async () => {
    let polls = 0;
    let gotAuth = "";
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/api/cli/start") {
          expect(JSON.parse(body)).toEqual({ deviceName: "Test PC" });
          res.end(JSON.stringify({ deviceCode: "dc", userCode: "ABCD-EFGH", verifyUrl: "http://x/cli?code=ABCD-EFGH", interval: 1, expiresIn: 60 }));
        } else if (req.url === "/api/cli/poll") {
          polls++;
          res.end(JSON.stringify(polls < 2 ? { status: "pending" } : { status: "approved", token: "lc_tok", team: "T", member: "me", device: "Test PC" }));
        } else if (req.url === "/api/ingest") {
          gotAuth = req.headers.authorization ?? "";
          res.end(JSON.stringify({ rows: JSON.parse(body).days.length, team: "T" }));
        } else {
          res.statusCode = 404;
          res.end("{}");
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    try {
      const logs: string[] = [];
      const cfg = await login({ server: url, deviceName: "Test PC", claudeAccounts: ["work"], log: (s) => logs.push(s), sleep: async () => {}, open: false });
      expect(logs.join("\n")).toContain("ABCD-EFGH");
      expect(cfg).toMatchObject({ server: url.slice(0, -1), token: "lc_tok", team: "T", claudeAccounts: ["work"] });
      const env = { PUFFINWATCH_HOME: mkdtempSync(join(tmpdir(), "lc-")) };
      await writeConfig(cfg, env);
      expect((await readConfig(env))?.token).toBe("lc_tok");
      const r = await push(cfg, buildUpload([ev(new Date().toISOString())], 7));
      expect(r).toMatchObject({ rows: 1, team: "T" });
      expect(gotAuth).toBe("Bearer lc_tok");
    } finally {
      server.close();
    }
  });
});

describe("re-linking sends the old token to the poll only", () => {
  async function run(previousToken?: string) {
    const bodies: Record<string, unknown>[] = [];
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        bodies.push({ url: req.url, ...JSON.parse(body) });
        if (req.url === "/api/cli/start") res.end(JSON.stringify({ deviceCode: "dc", userCode: "ABCD-EFGH", verifyUrl: "http://x/cli", interval: 1, expiresIn: 60 }));
        else res.end(JSON.stringify({ status: "approved", token: "lc_new", team: "T", member: "m", device: "d" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      await login({ server: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, deviceName: "PC", log: () => {}, sleep: async () => {}, open: false, previousToken });
    } finally {
      server.close();
    }
    return bodies;
  }
  it("with an old token: poll carries it, start never does", async () => {
    const b = await run("lc_old");
    expect(b.find((x) => x.url === "/api/cli/start")).toEqual({ url: "/api/cli/start", deviceName: "PC" });
    expect(b.find((x) => x.url === "/api/cli/poll")).toEqual({ url: "/api/cli/poll", deviceCode: "dc", previousToken: "lc_old" });
  });
  it("first login: no previousToken field at all", async () => {
    const b = await run();
    expect(b.find((x) => x.url === "/api/cli/poll")).toEqual({ url: "/api/cli/poll", deviceCode: "dc" });
  });
});

describe("login code renewal", () => {
  it("starts a new code when the first one expires, then succeeds", async () => {
    let starts = 0;
    const server = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        if (req.url === "/api/cli/start") {
          starts++;
          res.end(JSON.stringify({ deviceCode: `dc${starts}`, userCode: `CODE-000${starts}`, verifyUrl: "http://x/cli", interval: 1, expiresIn: 60 }));
        } else {
          res.end(JSON.stringify(starts === 1 ? { status: "expired" } : { status: "approved", token: "t", team: "T", member: "m", device: "d" }));
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const logs: string[] = [];
      const cfg = await login({ server: url, deviceName: "PC", log: (s) => logs.push(s), sleep: async () => {}, open: false });
      expect(cfg.token).toBe("t");
      expect(starts).toBe(2);
      expect(logs.join("\n")).toContain("CODE-0002");
      await expect(login({ server: url, deviceName: "PC", log: () => {}, sleep: async () => {}, open: false, attempts: 1 })).resolves.toBeTruthy();
    } finally {
      server.close();
    }
  });
});

describe("rename from LimitClock", () => {
  const cfg = { server: "https://s", token: "lc_old", team: "T", member: "M", device: "D" };

  it("moves the old ~/.limitclock login to ~/.puffinwatch, even when ~/.puffinwatch/bin exists", async () => {
    const home = mkdtempSync(join(tmpdir(), "pw-"));
    mkdirSync(join(home, ".limitclock"));
    mkdirSync(join(home, ".puffinwatch", "bin"), { recursive: true });
    writeFileSync(join(home, ".limitclock", "config.json"), JSON.stringify(cfg));
    expect((await readConfig({}, home))?.token).toBe("lc_old");
    expect(JSON.parse(readFileSync(join(home, ".puffinwatch", "config.json"), "utf8")).token).toBe("lc_old");
    expect(existsSync(join(home, ".limitclock", "config.json"))).toBe(false);
  });

  it("prefers the new login, and logout removes both", async () => {
    const home = mkdtempSync(join(tmpdir(), "pw-"));
    mkdirSync(join(home, ".limitclock"));
    writeFileSync(join(home, ".limitclock", "config.json"), JSON.stringify(cfg));
    await writeConfig({ ...cfg, token: "pw_new" }, {}, home);
    expect((await readConfig({}, home))?.token).toBe("pw_new");
    await deleteConfig({}, home);
    expect(await readConfig({}, home)).toBeNull();
  });

  it("still honours LIMITCLOCK_HOME", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pw-"));
    await writeConfig(cfg, { LIMITCLOCK_HOME: dir });
    expect(existsSync(join(dir, "config.json"))).toBe(true);
  });
});

describe("second audit", () => {
  it("leaves out rows the server would refuse, so one odd log line can't block every upload", () => {
    const now = new Date("2026-12-07T12:00:00Z");
    const odd = { ...ev("2099-01-01T10:00:00Z"), model: "claude-fut" };
    const fraction = { ...ev("2026-12-07T10:00:00Z"), model: "frac", inputTokens: 0.4, outputTokens: 2.6 };
    const huge = { ...ev("2026-12-07T10:00:00Z"), model: "huge", inputTokens: 1e308 };
    const p = buildUpload([ev("2026-12-07T10:00:00Z"), odd, fraction, huge, { ...huge }], 7, now);
    expect(p.days.map((d) => d.model).sort()).toEqual(["claude-opus-5-5", "frac"].sort());
    expect(p.days.find((d) => d.model === "frac")).toMatchObject({ inputTokens: 0, outputTokens: 3 });
    expect(parseUpload(JSON.parse(JSON.stringify(p)), now).ok).toBe(true);
  });

  it("strips terminal escape codes from names a server sends", async () => {
    const server = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/api/cli/start") res.end(JSON.stringify({ deviceCode: "dc", userCode: "ABCD-EFGH", interval: 1, expiresIn: 60 }));
      else if (req.url === "/api/cli/poll") res.end(JSON.stringify({ status: "approved", token: "lc_tok", team: "T\u001b]0;pwned\u0007eam", member: "\u001b[2Jme", device: "PC\u001b[31m" }));
      else {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "\u001b[2Jbad" }));
      }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const cfg = await login({ server: url, deviceName: "Test PC", log: () => {}, sleep: async () => {}, open: false });
      expect(`${cfg.team}${cfg.member}${cfg.device}`).not.toMatch(/[\u0000-\u001f]/);
      const err = await push(cfg, buildUpload([ev(new Date().toISOString())], 7)).catch((e: Error) => e.message);
      expect(err).toContain("bad");
      expect(err).not.toMatch(/[\u0000-\u001f]/);
    } finally {
      server.close();
    }
  });
});
