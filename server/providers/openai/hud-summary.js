import { SNAPSHOT_FEED_STATES } from '../../../src/data/layerSnapshot.js';
import {
  HUD_SUMMARY_MAX_CHARS,
  HUD_SUMMARY_MAX_UNSPACED_CHARS,
  HUD_SUMMARY_RESPONSE_FORMAT,
  hudSummaryInput,
  hudSummaryInstructions,
  hudSummaryIsUnspaced,
  hudSummaryLocale,
  keylessHudSummaryResponse,
} from '../../../src/hudSummaryResponse.js';
import { enforceRateLimit, openAiRateLimiter } from './rate-limit.js';
import { readResponseJsonCapped } from '../common/http.js';
import { readRequestBody } from '../common/request.js';
import { OPENAI_HUD_SUMMARY_MODEL_DEFAULT } from './constants.js';
import { createGeminiInteractionText } from '../gemini/interactions.js';

/** Google's fastest, lowest-cost stable text model; it thinks minimally by default. */
const GEMINI_HUD_SUMMARY_MODEL_DEFAULT = 'gemini-3.5-flash-lite';

// Bound the upstream request through the last byte of the reply.
const HUD_SUMMARY_TIMEOUT_MS = 10_000;
const HUD_SUMMARY_MAX_RESPONSE_BYTES = 256 * 1024;

function extractOpenAiResponseText(data) {
  if (typeof data?.output_text === 'string' && data.output_text.trim()) {
    return data.output_text.trim();
  }
  if (!Array.isArray(data?.output)) return '';
  return data.output
    .flatMap((item) => (Array.isArray(item?.content) ? item.content : []))
    .map((part) => part?.text || part?.output_text || '')
    .join(' ')
    .trim();
}

/** Parse the summary and normalize the canonical feed state. */
function parseHudSummaryReply(text, locale) {
  let reply = null;
  try {
    reply = JSON.parse(text);
  } catch {
    /* not JSON: no summary */
  }
  const feedState = SNAPSHOT_FEED_STATES.includes(reply?.feedState)
    ? reply.feedState
    : null;
  return {
    summary: toHudSummary(reply?.summary, locale),
    feedState,
  };
}

function toHudSummary(value, requested) {
  const locale = hudSummaryLocale(requested);
  const words = String(value || '')
    .normalize('NFC')
    // Marks, and apostrophes and dots inside a word, belong to it: ar vowel
    // signs, fr d'Orléans, ja サンフランシスコ・ベイエリア.
    .replace(/[^\p{L}\p{M}\p{N}\s'’·・-]/gu, ' ')
    .split(/\s+/)
    .map((word) => word.replace(/^['’·・-]+|['’·・-]+$/gu, ''))
    .filter(Boolean);
  // Characters, not words: the model counts Rue de Rivoli as one word.
  const max = hudSummaryIsUnspaced(locale)
    ? HUD_SUMMARY_MAX_UNSPACED_CHARS
    : HUD_SUMMARY_MAX_CHARS;
  return capAtWord(words.join(' '), max, locale);
}

/**
 * Cut `text` to `max` characters at a word boundary; a first word longer
 * than that is cut where the cap falls.
 */
function capAtWord(text, max, locale) {
  const graphemes = [
    ...new Intl.Segmenter(locale, { granularity: 'grapheme' }).segment(text),
  ];
  if (graphemes.length <= max) return text;
  const cut = graphemes[max].index;
  let end = 0;
  for (const { index, segment } of new Intl.Segmenter(locale, {
    granularity: 'word',
  }).segment(text)) {
    if (index + segment.length > cut) break;
    end = index + segment.length;
  }
  return text.slice(0, end).trim() || text.slice(0, cut);
}

/** Providers that can answer the HUD summary, in automatic order. */
const HUD_SUMMARY_PROVIDERS = Object.freeze({
  openai: Object.freeze({ label: 'OpenAI', apiKeyEnv: 'OPENAI_API_KEY' }),
  gemini: Object.freeze({ label: 'Gemini', apiKeyEnv: 'GEMINI_API_KEY' }),
});

/**
 * Pick the provider for a HUD summary.
 *
 * GEV_HUD_SUMMARY_PROVIDER=openai|gemini names one, and naming one is binding:
 * its key missing means the keyless response, not a quiet switch to the other
 * account. Unset (or `auto`) keeps OpenAI first, so an existing install sees
 * no change, and uses Gemini only when it holds the only key.
 *
 * @param {Record<string, string|undefined>} [env]
 * @returns {{ id: 'openai'|'gemini', apiKey: string }|null}
 */
function resolveHudSummaryProvider(env = process.env) {
  const wanted = String(env.GEV_HUD_SUMMARY_PROVIDER ?? '')
    .trim()
    .toLowerCase();
  const order = Object.hasOwn(HUD_SUMMARY_PROVIDERS, wanted)
    ? [wanted]
    : Object.keys(HUD_SUMMARY_PROVIDERS);
  for (const id of order) {
    const apiKey = String(
      env[HUD_SUMMARY_PROVIDERS[id].apiKeyEnv] ?? '',
    ).trim();
    if (apiKey) return { id, apiKey };
  }
  return null;
}

async function requestOpenAiSummary(apiKey, context, deadline) {
  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    redirect: 'error',
    signal: deadline,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model:
        process.env.OPENAI_HUD_SUMMARY_MODEL ||
        OPENAI_HUD_SUMMARY_MODEL_DEFAULT,
      instructions: hudSummaryInstructions(context?.locale),
      input: hudSummaryInput(context),
      text: { format: HUD_SUMMARY_RESPONSE_FORMAT },
      reasoning: { effort: 'minimal' },
      max_output_tokens: 200,
    }),
  });
  const data = await readResponseJsonCapped(
    response,
    HUD_SUMMARY_MAX_RESPONSE_BYTES,
    deadline,
  ).catch(() => ({}));
  return {
    ok: response.ok,
    status: response.status,
    text: extractOpenAiResponseText(data),
  };
}

function requestGeminiSummary(apiKey, context, deadline) {
  return createGeminiInteractionText({
    apiKey,
    model:
      process.env.GEMINI_HUD_SUMMARY_MODEL || GEMINI_HUD_SUMMARY_MODEL_DEFAULT,
    systemInstruction: hudSummaryInstructions(context?.locale),
    input: hudSummaryInput(context),
    // The reply is the same {summary, feedState} object the OpenAI request
    // asks for, so one parser reads both.
    responseSchema: HUD_SUMMARY_RESPONSE_FORMAT.schema,
    // Same budget as the OpenAI request; thought tokens count against it.
    maxOutputTokens: 200,
    thinkingLevel: 'minimal',
    signal: deadline,
  });
}

const SUMMARY_REQUESTS = {
  openai: requestOpenAiSummary,
  gemini: requestGeminiSummary,
};

async function handleHudSummary(req, res) {
  // Capability probe: lets the HUD skip its paid place lookups when there is
  // no summary to feed them to.
  if (req.method === 'GET' && req.url?.split('?')[0] === '/status') {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(
      JSON.stringify({
        configured: !keylessHudSummaryResponse(
          resolveHudSummaryProvider()?.apiKey,
        ),
      }),
    );
    return;
  }
  if (req.method !== 'POST') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Method not allowed' }));
    return;
  }

  const provider = resolveHudSummaryProvider();
  const keyless = keylessHudSummaryResponse(provider?.apiKey);
  if (keyless) {
    res.statusCode = keyless.statusCode;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(keyless.payload));
    return;
  }

  // Per-IP throttle (GEV_RATELIMIT_OPENAI_PER_MIN). On by default; 0 disables.
  // It guards this route whichever provider answers, so switching to Gemini
  // does not double the budget. Keyless HUD fallback has no provider cost and
  // resolves above without consuming a paid-endpoint quota slot.
  if (!enforceRateLimit(openAiRateLimiter(), req, res)) return;

  // Never relay the provider's own error text: it carries request ids,
  // organization or project hints and quota phrasing.
  const failure = `${HUD_SUMMARY_PROVIDERS[provider.id].label} HUD summary request failed`;

  try {
    const body = await readRequestBody(req, 64 * 1024);
    const context = JSON.parse(body || '{}');
    const deadline = AbortSignal.timeout(HUD_SUMMARY_TIMEOUT_MS);
    const result = await SUMMARY_REQUESTS[provider.id](
      provider.apiKey,
      context,
      deadline,
    );
    const { summary, feedState } = parseHudSummaryReply(
      result.text,
      context?.locale,
    );
    res.statusCode = result.ok && summary ? 200 : result.status || 502;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    if (!result.ok)
      console.warn(`[hud-summary] upstream HTTP ${result.status}`);
    res.end(
      JSON.stringify({
        summary: summary || null,
        feedState,
        error: result.ok ? null : failure,
      }),
    );
  } catch {
    console.warn('[hud-summary] request failed');
    res.statusCode = 502;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: failure }));
  }
}

export {
  GEMINI_HUD_SUMMARY_MODEL_DEFAULT,
  handleHudSummary,
  parseHudSummaryReply,
  resolveHudSummaryProvider,
};
