/** The only vendor hosts contacted by the CLI. */
export const VENDOR_HOSTS: readonly string[] = [
  "api.anthropic.com", // Claude plan usage
  "platform.claude.com", // Claude login renewal
  "chatgpt.com", // Codex plan usage
  "auth.openai.com", // Codex login renewal
  "api.github.com", // Copilot quota
  "cursor.com", // Cursor usage and plan
  "api.cursor.com", // Cursor team usage
  "server.codeium.com", // Windsurf quota
];

export const vendorFetch: typeof fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  if (url.protocol !== "https:" || !VENDOR_HOSTS.includes(url.hostname)) {
    return Promise.reject(new Error(`Vendor host not allowed: ${url.hostname}`));
  }
  const redirect = init?.redirect ?? (input instanceof Request ? input.redirect : undefined);
  const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined) ?? AbortSignal.timeout(15_000);
  return globalThis.fetch(input, { ...init, redirect: redirect === "manual" ? "manual" : "error", signal });
};
