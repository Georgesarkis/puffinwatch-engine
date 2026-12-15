import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { vendorFetch, VENDOR_HOSTS } from "../src/infrastructure/egress/vendor-http.js";

const source = join(import.meta.dirname, "../src");
async function sourceFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return (await Promise.all(entries.map((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : entry.name.endsWith(".ts") ? [path] : [];
  }))).flat();
}

afterEach(() => vi.unstubAllGlobals());

describe("vendor egress", () => {
  it("rejects insecure, unknown and look-alike hosts", async () => {
    for (const url of ["http://api.anthropic.com", "https://unknown.test", "https://api.anthropic.com.evil.test", "https://evilcursor.com"]) {
      await expect(vendorFetch(url)).rejects.toThrow(new URL(url).hostname);
    }
  });

  it("permits each vendor and applies safe defaults", async () => {
    const stub = vi.fn().mockResolvedValue(new Response());
    vi.stubGlobal("fetch", stub);
    for (const host of VENDOR_HOSTS) {
      await vendorFetch(`https://${host}/`);
      const opts = stub.mock.lastCall![1] as RequestInit;
      expect(opts.redirect).toBe("error");
      expect(opts.signal).toBeInstanceOf(AbortSignal);
    }
    await vendorFetch("https://cursor.com", { redirect: "follow" });
    expect(stub.mock.lastCall![1].redirect).toBe("error");
    const signal = new AbortController().signal;
    await vendorFetch("https://cursor.com", { redirect: "manual", signal });
    expect(stub.mock.lastCall![1]).toMatchObject({ redirect: "manual", signal });
  });

  it("accounts for every literal HTTPS hostname", async () => {
    // These are not network destinations: a help placeholder, documentation, and a JWT claim key.
    const exclusions: Record<string, string> = {
      "your-puffinwatch-site": "example server in help text",
      "code.claude.com": "documentation link in a comment",
      "api.openai.com": "JWT claim name, not a request",
    };
    const unexpected: string[] = [];
    for (const file of await sourceFiles(source)) {
      const text = await readFile(file, "utf8");
      for (const match of text.matchAll(/https:\/\/([a-zA-Z0-9.-]+)/g)) {
        const host = match[1];
        if (!VENDOR_HOSTS.includes(host) && !exclusions[host]) unexpected.push(`${relative(source, file)}: ${host}`);
      }
    }
    expect(unexpected).toEqual([]);
  });

  it("has no direct fetch calls outside egress", async () => {
    const unexpected: string[] = [];
    for (const file of await sourceFiles(source)) {
      const name = relative(source, file);
      if (name.startsWith("infrastructure/egress/")) continue;
      const text = await readFile(file, "utf8");
      // Match bare fetch or globalThis.fetch; injected opts.fetch and fetchImpl are allowed.
      if (/(?:\bglobalThis\s*\.\s*fetch|(?<![\w$.])fetch)\s*\(/.test(text)) unexpected.push(name);
    }
    expect(unexpected).toEqual([]);
  });
});
