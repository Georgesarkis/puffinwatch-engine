# Privacy of the PuffinWatch engine

Scope: the code in `packages/protocol`, `packages/vendors`, `packages/engine` and `apps/cli` (Apache-2.0). This is what runs on your computer. It does not cover the dashboard or the phone app.

Short version: the engine reads your AI tools' local usage records, keeps only the **model name, the time and the token counts**, and sends daily totals to **your own PuffinWatch server**. Your prompts, answers, code, file paths and project names are never read into a payload. Vendor logins are sent only to the vendor they belong to.

## 1. What is read on your computer

| Tool | What is opened | What is taken from it |
|---|---|---|
| Claude Code | `projects/**/*.jsonl` in each Claude folder (`~/.claude`, `~/.claude-<name>`, `~/.config/claude`) | time, model, token counts, request id (to avoid double counting) |
| Codex CLI | `~/.codex/sessions/**` (or `$CODEX_HOME`) | time, model, token counts, the `rate_limits` numbers |
| Gemini CLI | `~/.gemini/tmp/**` chat records | time, model, token counts |
| Antigravity | `~/.gemini/antigravity*/conversations/*.db` (a temporary copy, read-only) | time, model, token counts |
| OpenCode | its SQLite database under `~/.local/share/opencode` | time, model, token counts, provider id mapped to a fixed list |
| Devin CLI | `cli/sessions/*/log.jsonl` only (never `meta.json`, `sessions.db`) | time, model, token counts |
| Cursor | the app's access token in `state.vscdb` (read-only) | used only to ask cursor.com for your own usage CSV; only date, model and token columns are kept |
| Cursor team (opt-in) | a team API key you save with `puffinwatch cursor-key` (`cursor-team.json`, mode 0600) | time, model, token counts; each user email becomes a hash on the spot |
| Claude plan | the Claude login file or macOS Keychain item | the token is used only to ask Anthropic for plan percentages |
| Codex plan | `~/.codex/auth.json`, or OpenCode's stored ChatGPT login | the token is used only to ask ChatGPT for plan percentages |
| Copilot plan | a local GitHub login (`apps.json`, `hosts.json`, or `gh auth token`) | the token is used only to ask GitHub for quota numbers |
| Windsurf plan | the API key in `state.vscdb`, or the Devin CLI's `credentials.toml` | the key is used only to ask Windsurf for quota numbers |
| Antigravity plan | runs your own `agy usage --json` (no shell, 15 s limit, minimal environment) | quota numbers only |

Text fields in these files (prompts, answers, tool output, working directories) are skipped, not stored. File names and paths decide *which* file to read; they are never kept. `apps/cli/test/parsers.test.ts` checks this against fixtures that contain secret text.

## 2. What leaves the computer

Only these payload types exist. Each has one hand-written parser in `packages/protocol` that the engine and the server both call; keys it doesn't know are dropped. `packages/protocol/test/field-census.test.ts` pins every field below.

**`UploadPayload`** (`POST /api/ingest`): `schema`, `pricesUpdated`, and `days[]` with `date`, `tool`, `model`, `requests`, `inputTokens`, `outputTokens`, `cacheWriteTokens`, `cacheReadTokens`, `estimatedCostUsd`, and optionally `account` (Claude login name such as `work`) or `provider` (OpenCode, a fixed list).

**`AccountUploadPayload`** (`/api/ingest/account`, Cursor): `schema`, `tool`, `account` (an opaque 16-character hash), `pricesUpdated`, `days[]` (same fields as above, without `account` and `provider`).

**`TeamAccountUploadPayload`** (`/api/ingest/team-account`, Cursor team key): `schema`, `tool`, `pricesUpdated`, `people[]` with `who` (a 32-character hash of the person's email) and `days[]`.

**`PlanUpload`** (`/api/ingest/plan`):
- `items[]`: `source`, `account` (login name), `capturedAt`, optional `plan` (for example `max`), and `body`, the vendor's usage answer (percentages, windows, reset times). Keys that look like email, login, owner and so on are removed, and any text containing `@` is blanked, on the computer and again on the server.
- `problems[]`: `source`, `account`, `reason` (one of five fixed codes; `new-login` = Cursor's Grok Build login exists but is not read), optional `plan`.
- `problemSources[]`: source names.
- `failures[]` (a vendor changed its answer): `source`, `account`, `kind`, `status`, `contentType`, `plan`, and a `body` in which every key name stays but text and anything that could name a person is replaced (`<hidden>`, `<text, N chars>`). Never sent for non-JSON answers.

Besides the body, each request carries `Authorization: Bearer <your upload token>`, and two headers: `x-puffinwatch-version` and `x-puffinwatch-os` (`windows`, `linux` or `macos`). Device login also sends the device name you choose (default `Windows`, `Mac` or `Linux`).

## 3. Where it goes

- **Your PuffinWatch server** (the address you gave to `puffinwatch login`): all of section 2, through `packages/engine/src/infrastructure/egress/server-client.ts`. Redirects are refused, so the token can't be sent elsewhere.
- **The vendors**, through `packages/engine/src/infrastructure/egress/vendor-http.ts`, which allows only `https` and these hosts: `api.anthropic.com`, `platform.claude.com`, `chatgpt.com`, `auth.openai.com`, `api.github.com`, `cursor.com`, `api.cursor.com`, `server.codeium.com`. Anything else is refused before a request is made. A vendor's token goes only to that vendor's own host.
- Nowhere else. `fetch` is allowed only in `infrastructure/egress/**` (an ESLint error elsewhere). There is no analytics and no crash reporting.

## 4. What never leaves

Prompts and answers, code, file contents, file paths, project and folder names, machine and user names, email addresses, vendor tokens (except to their own vendor), and your upload token (except to your own server). The raw email of a Cursor team member is hashed immediately and not kept.

## 5. How to check it yourself

1. Run `puffinwatch export`: it prints the exact usage JSON that would be uploaded.
2. Read the two egress files: `packages/engine/src/infrastructure/egress/server-client.ts` and `vendor-http.ts`. They are the only places that open a network connection.
3. Run the tests: `pnpm test`. `packages/protocol/test/field-census.test.ts` lists every field of every payload. `packages/engine/test/egress-e2e.test.ts` runs a whole agent round with fake servers, then checks that each request went to the server or an allowed vendor host, that each body to the server passes the protocol parser unchanged (nothing extra), and that fixture secrets are absent.
