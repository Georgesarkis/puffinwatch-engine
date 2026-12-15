import js from "@eslint/js";
import tseslint from "typescript-eslint";
import prettier from "eslint-config-prettier";

const files = ["packages/*/src/**/*.ts", "apps/cli/src/**/*.ts", "packages/*/test/**/*.ts", "apps/cli/test/**/*.ts"];
// Every rule is an error: the codebase is clean, so new problems block the merge.
const warnings = (rules) =>
  Object.fromEntries(Object.entries(rules ?? {}).map(([name, value]) => {
    if (Array.isArray(value)) return [name, [value[0] === 0 || value[0] === "off" ? "off" : "error", ...value.slice(1)]];
    return [name, value === "off" || value === 0 ? "off" : "error"];
  }));

export default [
  { ignores: ["**/dist/**", "**/node_modules/**"] },
  { files, linterOptions: { noInlineConfig: true } },
  { files, ...js.configs.recommended, rules: warnings(js.configs.recommended.rules) },
  ...tseslint.configs.recommended.map((config) => ({
    ...config,
    files,
    rules: warnings(config.rules),
  })),
  { ...prettier, files },
  {
    files,
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      // A leading underscore marks an argument or binding that is unused on purpose (fake fetch signatures, rest-omit).
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", destructuredArrayIgnorePattern: "^_" }],
      // Scrubbing control characters out of vendor text is the point of these regexes.
      "no-control-regex": "off",
    },
  },
  {
    files: ["apps/cli/src/**/*.ts", "packages/engine/src/**/*.ts"],
    ignores: ["packages/engine/src/infrastructure/egress/**"],
    rules: { "no-restricted-globals": ["error", { name: "fetch", message: "Only egress files may call the internet" }] },
  },
  {
    files: ["packages/{protocol,vendors}/src/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [{ group: ["node:*", "fs", "child_process", "path"], message: "shared packages are pure (no Node I/O)" }] }],
    },
  },
  { files: ["**/test/**/*.ts"], rules: { "@typescript-eslint/no-explicit-any": "off" } },
];
