import { defineConfig } from "vitest/config";
export default defineConfig({
  // 30 s: the CLI agent tests wait for real file events and uploads; a busy machine needs more than 5 s.
  test: { include: ["packages/*/test/**/*.test.ts", "apps/cli/test/**/*.test.ts"], testTimeout: 30_000 },
});
