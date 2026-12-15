import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const script = resolve(dirname(fileURLToPath(import.meta.url)), "../../../scripts/test-installers.sh");
const hasOpenssl = spawnSync("openssl", ["version"]).status === 0;
// Skipped when scripts/ or install/ are missing.
const hasFiles = existsSync(script) && existsSync(resolve(dirname(script), "../install/install.sh"));

describe("installers", () => {
  it.skipIf(!hasOpenssl || !hasFiles)(
    "signature check, PATH line and uninstall work (scripts/test-installers.sh)",
    () => {
      const r = spawnSync("bash", [script], { encoding: "utf8" });
      expect(`${r.stdout}${r.stderr}`).toContain("PASS");
      expect(r.status).toBe(0);
    },
    120_000,
  );
});
