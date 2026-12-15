# Contributing to the PuffinWatch engine

This covers `packages/protocol`, `packages/vendors`, `packages/engine` and `apps/cli` (Apache-2.0).

## Setup

1. Node 22 and pnpm 10 (see `packageManager` in `package.json`).
2. `pnpm install --frozen-lockfile`
3. `pnpm -r build` (the packages import each other's built output)
4. `pnpm check` runs lint, typecheck and tests. Run it before you open a PR.

## Layers

`packages/engine/src` has four layers; `apps/cli` is the presentation layer. [ARCHITECTURE.md](ARCHITECTURE.md) has the full rules. In short:

- `domain/`: ports (interfaces), pure helpers, no I/O.
- `application/`: the agent loop, syncing, login. It depends on ports only, passed in as a `deps` object.
- `infrastructure/`: everything that touches the outside: log parsers, vendor readers, file watches, config, OS services, and the two egress files.
- `main.ts`: the one composition root. It builds the real dependencies and exposes what the CLI calls. `index.ts` is the engine's public surface; `apps/cli` imports nothing else.

dependency-cruiser enforces this (`pnpm lint`). `fetch` is allowed only in `infrastructure/egress/**`.

## Privacy rule

Only model, time and token counts may leave. Never read, store, print or upload prompt text, code, file paths or project names. If you add a field to a payload, update its parser in `packages/protocol` and the list in `packages/protocol/test/field-census.test.ts`, and say so in the PR.

## How to add a tool

One adapter file and one line.

1. Usage logs: add `packages/engine/src/infrastructure/tools/<tool>.ts` exporting a `UsageSourceAdapter` (`tool`, `dirs`, `load`; see `domain/ports.ts`), with its parser under `tools/parsers/`. Register it in `USAGE_ADAPTERS` in `packages/engine/src/main.ts`.
2. Plan limits: add `infrastructure/plans/<tool>.ts` exporting a `PlanSourceAdapter`, and add it to `PLAN_ADAPTERS` in `main.ts`. Vendor requests must use `vendorFetch`; add the host to `VENDOR_HOSTS` only if it is truly needed, and list it in [PRIVACY.md](PRIVACY.md).
3. Add the tool name to `packages/protocol` (`Tool`) if it is new, with a test. Add a parser test with a fixture that contains secret text and assert it never appears.

## Style

kebab-case file names, verb function names, tests in `test/` beside `src/`, one root Vitest. Keep PRs small and tests green in each commit.

## Security

Please report vulnerabilities privately; see [SECURITY.md](SECURITY.md).
