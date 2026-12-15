module.exports = {
  forbidden: [
    { name: "no-circular", severity: "error", from: {}, to: { circular: true } },
    // Engine layers: dependencies point inward.
    { name: "engine-domain-pure", severity: "error", from: { path: "^packages/engine/src/domain/" }, to: { path: "^packages/engine/src/(application|infrastructure)/" } },
    { name: "engine-infrastructure-inward", severity: "error", from: { path: "^packages/engine/src/infrastructure/" }, to: { path: "^packages/engine/src/application/" } },
    // Application reaches infrastructure only through ports; packages/engine/src/main.ts is the one composition root.
    { name: "engine-application-no-infrastructure", severity: "error", from: { path: "^packages/engine/src/application/" }, to: { path: "^packages/engine/src/infrastructure/" } },
    // The CLI (presentation) talks to the engine's public index only.
    { name: "cli-engine-index-only", severity: "error", from: { path: "^apps/cli/src/" }, to: { path: "^packages/engine/src/", pathNot: "^packages/engine/src/index\\.ts$" } },
    // protocol and vendors are shared and pure: no Node built-ins.
    { name: "shared-pure", severity: "error", from: { path: "^packages/(protocol|vendors)/src/" }, to: { dependencyTypes: ["core"] } },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: "(^|/)(dist|test)/" },
  },
};
