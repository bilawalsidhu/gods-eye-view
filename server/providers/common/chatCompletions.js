/**
 * Wire helpers for OpenAI-compatible Chat Completions. No provider selection,
 * credentials lookup, model policy, history, tool validation or OAuth here.
 */
export function normalizeChatBaseUrl(value) {
  const raw = String(value ?? '').trim();
  if (!/^https?:\/\//i.test(raw) || /[\s\\?#]/.test(raw)) return null;
  let base;
  try {
    base = new URL(raw);
  } catch {
    return null;
  }
  if (base.username || base.password || base.search || base.hash) return null;
  return `${base.origin}${base.pathname.replace(/\/+$/, '')}`;
}

// Callers pass a normalized, operator-configured base.
export function chatCompletionsUrl(baseUrl) {
  return `${baseUrl}/chat/completions`;
}

// Credentials are resolved by the caller, never by this module.
export function bearerAuthHeaders(apiKey) {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}
