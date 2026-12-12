/**
 * Minimal Gemini Interactions API client for short server-side text tasks.
 *
 * Google recommends the Interactions API over `generateContent` for new work
 * (https://ai.google.dev/gemini-api/docs/migrate-to-interactions). One call is
 * one stateless turn: `store: false` keeps the request off Google's
 * interaction store, since nothing here ever reads an interaction back.
 *
 * The key stays on the server (GEMINI_API_KEY) and travels only in the
 * `x-goog-api-key` header, never in a URL that a proxy or log could keep.
 */

import { readResponseJsonCapped } from '../common/http.js';

const GEMINI_INTERACTIONS_URL =
  'https://generativelanguage.googleapis.com/v1beta/interactions';

/** A short text answer is a few hundred bytes; a body past this is not one. */
const GEMINI_TEXT_MAX_RESPONSE_BYTES = 256 * 1024;

/**
 * Accept a plain Gemini model id, with or without the `models/` prefix.
 * Anything else could reshape the request, so it resolves to null.
 * @param {unknown} value
 * @returns {string|null}
 */
function normalizeGeminiTextModel(value) {
  if (typeof value !== 'string') return null;
  const model = value.trim().replace(/^models\//, '');
  return /^gemini-[a-z0-9][a-z0-9.-]{0,119}$/.test(model) ? model : null;
}

/**
 * Join the text blocks of the model-output steps of an interaction.
 * Thought steps and the echoed user input are not answer text.
 * @param {unknown} data Parsed Interaction resource.
 * @returns {string}
 */
function extractGeminiInteractionText(data) {
  if (!Array.isArray(data?.steps)) return '';
  return data.steps
    .filter((step) => step?.type === 'model_output')
    .flatMap((step) => (Array.isArray(step.content) ? step.content : []))
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join(' ')
    .trim();
}

/**
 * Send one single-turn interaction.
 *
 * Only a `completed` interaction counts as an answer: `incomplete` (for
 * example the output budget ran out mid-thought) can still carry a fragment,
 * and a fragment is not something to show as a summary.
 *
 * `signal` is the caller's deadline and covers the call through the last
 * byte of the reply. `responseSchema` (a JSON Schema) makes the model answer
 * with a JSON object of that shape, returned as text for the caller to parse.
 *
 * @param {{ apiKey: string, model: string, systemInstruction: string,
 *   input: string, signal: AbortSignal, maxOutputTokens?: number,
 *   thinkingLevel?: 'minimal'|'low'|'medium'|'high', responseSchema?: object,
 *   fetchImpl?: typeof fetch }} options
 * @returns {Promise<{ ok: boolean, status: number, text: string }>}
 */
async function createGeminiInteractionText({
  apiKey,
  model,
  systemInstruction,
  input,
  signal,
  maxOutputTokens = 100,
  thinkingLevel,
  responseSchema,
  fetchImpl = fetch,
}) {
  const modelId = normalizeGeminiTextModel(model);
  if (!modelId) throw new Error('Invalid Gemini model id');
  const generationConfig = { max_output_tokens: maxOutputTokens };
  if (thinkingLevel) {
    generationConfig.thinking_level = thinkingLevel;
    generationConfig.thinking_summaries = 'none';
  }
  const response = await fetchImpl(GEMINI_INTERACTIONS_URL, {
    method: 'POST',
    headers: {
      'x-goog-api-key': apiKey,
      'Content-Type': 'application/json',
    },
    redirect: 'error',
    signal,
    body: JSON.stringify({
      model: modelId,
      system_instruction: systemInstruction,
      input,
      store: false,
      generation_config: generationConfig,
      ...(responseSchema && {
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: responseSchema,
        },
      }),
    }),
  });
  const data = await readResponseJsonCapped(
    response,
    GEMINI_TEXT_MAX_RESPONSE_BYTES,
    signal,
  ).catch(() => ({}));
  if (!response.ok) return { ok: false, status: response.status, text: '' };
  if (data?.status !== 'completed') return { ok: false, status: 502, text: '' };
  return {
    ok: true,
    status: response.status,
    text: extractGeminiInteractionText(data),
  };
}

export {
  GEMINI_INTERACTIONS_URL,
  createGeminiInteractionText,
  extractGeminiInteractionText,
  normalizeGeminiTextModel,
};
