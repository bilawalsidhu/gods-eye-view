const KNOWN_AI_PROVIDERS = Object.freeze(['openai', 'gemini']);

function isTruthyFlag(value) {
  const normalized = String(value ?? '')
    .trim()
    .toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

/**
 * Validate the optional default AI provider setting before injecting it into
 * browser defines. Only known provider ids are accepted; any other value
 * returns undefined so the client keeps its built-in fallback.
 */
export function defaultAiProviderSetting(
  value,
  supported = KNOWN_AI_PROVIDERS,
) {
  if (value === undefined || value === null) return undefined;
  const normalized = String(value).trim().toLowerCase();
  return supported.includes(normalized) ? normalized : undefined;
}

/**
 * Choose the initial AI provider for a new browser when nothing is saved in
 * localStorage:
 * 1. Explicit `GEV_DEFAULT_AI_PROVIDER` when valid and supported.
 * 2. Otherwise the first supported provider whose server credential is set
 *    (so a Gemini-only deployment defaults to Gemini instead of OpenAI).
 * 3. Otherwise undefined (client falls back to OpenAI).
 */
export function resolveDefaultAiProvider(
  env = {},
  supported = KNOWN_AI_PROVIDERS,
) {
  const explicit = defaultAiProviderSetting(
    env?.GEV_DEFAULT_AI_PROVIDER,
    supported,
  );
  if (explicit) return explicit;
  const configured = {
    openai:
      Boolean(String(env?.OPENAI_API_KEY ?? '').trim()) ||
      isTruthyFlag(env?.GEV_PREFER_CODEX_OAUTH),
    gemini: Boolean(String(env?.GEMINI_API_KEY ?? '').trim()),
  };
  return supported.find((name) => configured[name]);
}
