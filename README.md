# PuffinWatch engine

The open-source part of [PuffinWatch](https://puffinwatch.bytepuffin.com): the `puffinwatch` CLI and background agent that run on your computer and track what your AI coding tools (Claude Code, Codex, Gemini CLI, Cursor, GitHub Copilot, Antigravity, OpenCode and Windsurf) cost and how close you are to their limits.

It is Apache-2.0 so you can read exactly what runs on your machine. Only two files can use the internet (`packages/engine/src/infrastructure/egress/`), and only to your PuffinWatch server and a short list of AI vendor hosts; tests check this on every change. The website, server and phone app are closed source.

Downloads: [puffinwatch-releases](https://github.com/Georgesarkis/puffinwatch-releases/releases) · Dashboard and phone app: [puffinwatch.bytepuffin.com](https://puffinwatch.bytepuffin.com)

## What it reads, and what it sends

It reads the tools' local usage records and keeps only the **model name, the time and the token counts**. Prompts, answers, code, file paths and project names are never read into a payload. Daily totals go to **your own PuffinWatch server**; vendor logins go only to their own vendor. `puffinwatch export` prints the exact JSON that would be uploaded.

Full list of files read, every payload field and every allowed host: [PRIVACY.md](PRIVACY.md).

## Install

Linux and macOS:

```sh
curl -fsSL https://github.com/Georgesarkis/puffinwatch-releases/releases/latest/download/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://github.com/Georgesarkis/puffinwatch-releases/releases/latest/download/install.ps1 | iex
```

The installers check a signed checksum list before running anything (public key: `install/signing-key.pem`).

## Build and test

Node 22 and pnpm 10.

```sh
pnpm install --frozen-lockfile
pnpm -r build
pnpm check   # lint, typecheck, tests
```

## Architecture in 10 lines

1. `packages/protocol`: payload types and one hand-written parser per payload (pure).
2. `packages/vendors`: tool names, model prices, Cursor readers (pure).
3. `packages/engine`: all CLI logic in four layers: domain, application, infrastructure, plus `main.ts`.
4. `apps/cli`: the command line (presentation); imports only the engine's `index.ts`.
5. Dependencies point inward; dependency-cruiser enforces it.
6. Application code uses ports (`domain/ports.ts`) with `deps` objects.
7. `main.ts` is the one composition root.
8. `fetch` is allowed only in `infrastructure/egress/**` (ESLint error).
9. Uploads pass one parser that drops unknown keys.
10. Privacy is tested: `field-census.test.ts` and `egress-e2e.test.ts`.

More: [ARCHITECTURE.md](ARCHITECTURE.md), [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Security page: https://puffinwatch.bytepuffin.com/security

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
