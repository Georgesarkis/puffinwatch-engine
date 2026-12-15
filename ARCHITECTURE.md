# Architecture

The four layers are **presentation**, **application**, **domain** and **infrastructure**. Every ESLint and dependency-cruiser rule is an error; `pnpm lint` must report 0 problems before a merge.

1. Dependencies point inward; dependency-cruiser enforces the boundaries.
2. Domain is pure: no I/O, environment or clock. Pass `now` as a parameter.
3. A plug-in is an interface of function types plus a default `deps` object. Use classes only where state lives.
4. Each cross-process contract has one type and one hand-written zero-dependency parser. Both ends call it; unknown keys are dropped.
5. No secret where not needed. Pick vendor answers before they leave the computer, and keep sensitive data out of logs.
6. Prefer events (file watches) over timers. Timers are only for keep-alive and stale guards; the file header says why.
7. Folders use layer then feature; files use kebab-case; functions use verbs. Avoid Manager, Service, Repository, Factory and Helper names.
8. Tests live in `test/` beside `src/`, run with one root Vitest, and test privacy.

## Engine and CLI

`packages/engine` holds all CLI logic in the same layers (`src/domain`, `src/application`, `src/infrastructure`; presentation is `apps/cli`). It imports only `@puffinwatch/protocol` and `@puffinwatch/vendors`, and `apps/cli` imports only the engine's `src/index.ts`; dependency-cruiser enforces both as errors. `fetch` is allowed only in `packages/engine/src/infrastructure/egress/**` (ESLint error). The CLI sets the version once with `setVersion`.

Application code reaches infrastructure only through ports (`domain/ports.ts`, function-type `deps` objects). `packages/engine/src/main.ts` is the single composition root that wires the real server egress, vendor readers, file watches, config store, service managers and logger; `engine-application-no-infrastructure` is an error. `index.ts` re-exports from `main.ts`.

`packages/protocol` holds the payload types and their parsers (shared by the engine and the server). `packages/vendors` holds tool names, model prices and the Cursor readers. Both are pure: no Node built-ins.

The one URL of the public releases repo lives in `apps/cli/src/cli/config.ts` and is handed to the engine once with `setInstallBase`. `field-census.test.ts` (protocol) and `egress-e2e.test.ts` (engine) test the privacy rules.
