# PuffinWatch CLI

## What leaves your computer

Only `src/infrastructure/egress/server-client.ts` talks to your configured PuffinWatch server. Only `src/infrastructure/egress/vendor-http.ts` talks to vendors, limited to: `api.anthropic.com`, `platform.claude.com`, `chatgpt.com`, `auth.openai.com`, `api.github.com`, `cursor.com`, `api.cursor.com`, and `server.codeium.com`. The Antigravity integration also runs the user's own `agy` CLI; its network traffic is controlled by that program, not PuffinWatch.
