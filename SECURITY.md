# Security policy

This covers the PuffinWatch engine in this repository: `packages/protocol`, `packages/vendors`, `packages/engine` and `apps/cli` (the `puffinwatch` CLI and agent). Public page: https://puffinwatch.bytepuffin.com/security.

## How to report a vulnerability

Email **security@bytepuffin.com**. Please don't open a public issue.

Include what you found, how to reproduce it, and what an attacker could do with it. You'll get a reply within 5 working days. Please give us 90 days to fix it before you publish. We won't take legal action against good-faith research that respects people's data and stops at proof of the problem.

## Supported versions

Each release gets security fixes for **at least 5 years** from its release date. Fixes ship in a new release; the install line always installs the newest one.

## What the engine guarantees

What the engine reads and sends is described in [PRIVACY.md](PRIVACY.md). Guards you can check in the code and tests:

- Only model names, timestamps and token counts leave a computer: never prompts, code, file paths or project names.
- Network access is confined to `packages/engine/src/infrastructure/egress/` (ESLint). Vendor requests allow only `https` and a fixed host list; redirects are refused.
- Every upload goes through one parser in `packages/protocol` that drops unknown keys. `field-census.test.ts` and `egress-e2e.test.ts` fail if a payload grows a field or a request goes to another host.
- Vendor logins are sent only to their own vendor; the upload token only to your own server.
- Installers check a signed SHA-256 checksum list (`install/signing-key.pem` is the public key) before they run anything.
