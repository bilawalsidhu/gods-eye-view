import { createTextChatHandler } from '../common/textChat.js';
import { preferCodexOAuth } from './codex-auth.js';
import { OPENAI_DEFAULT_PER_MIN } from './rate-limit.js';
import { invalidCalls } from '../common/textTools.js';
import { textInstructions } from '../common/textInstructions.js';
import { GEV_REALTIME_TOOLS, offeredTools } from './tools.js';
import { resolveOverpassUpstreams } from '../overpass/constants.js';

const object = (value) =>
  value && typeof value === 'object' && !Array.isArray(value);
const keys = (value, allowed) =>
  Object.keys(value).every((key) => allowed.includes(key));
const callShape = (call) =>
  object(call) &&
  keys(call, ['id', 'type', 'function']) &&
  typeof call.id === 'string' &&
  call.id.length > 0 &&
  call.id.length <= 1024 &&
  call.type === 'function' &&
  object(call.function) &&
  keys(call.function, ['name', 'arguments']) &&
  typeof call.function.name === 'string' &&
  call.function.name.length <= 128 &&
  typeof call.function.arguments === 'string';
function assistantShape(message) {
  return (
    object(message) &&
    keys(message, ['role', 'content', 'tool_calls']) &&
    message.role === 'assistant' &&
    (message.content == null || typeof message.content === 'string') &&
    (message.tool_calls === undefined ||
      (Array.isArray(message.tool_calls) &&
        message.tool_calls.length > 0 &&
        message.tool_calls.length <= 32 &&
        message.tool_calls.every(callShape) &&
        new Set(message.tool_calls.map((call) => call.id)).size ===
          message.tool_calls.length))
  );
}
function validMessages(messages) {
  if (!Array.isArray(messages) || !messages.length || messages.length > 96)
    return false;
  let pending = [];
  for (const message of messages) {
    if (!object(message)) return false;
    if (pending.length) {
      if (
        !keys(message, ['role', 'content', 'tool_call_id']) ||
        message.role !== 'tool' ||
        typeof message.content !== 'string' ||
        message.tool_call_id !== pending.shift()
      )
        return false;
    } else if (message.role === 'user') {
      if (
        !keys(message, ['role', 'content']) ||
        typeof message.content !== 'string'
      )
        return false;
    } else if (assistantShape(message)) {
      pending = (message.tool_calls || []).map((call) => call.id);
    } else return false;
  }
  return !pending.length;
}

/**
 * Where typed chat is sent. OPENAI_CHAT_BASE_URL points it at any server that
 * speaks Chat Completions with tool calls (Ollama, Magnitude, LM Studio, vLLM,
 * llama.cpp):
 * `http://ollama.lan:11434/v1`. It must be a plain http(s) URL, without
 * credentials, query or fragment; anything else is refused rather than
 * guessed. Unset, chat goes to OpenAI.
 * @returns {{url: string, local: boolean}|{invalid: true}}
 */
export function chatEndpoint(environment = process.env) {
  const raw = String(environment.OPENAI_CHAT_BASE_URL ?? '').trim();
  if (!raw)
    return { url: 'https://api.openai.com/v1/chat/completions', local: false };
  let base;
  try {
    base = new URL(raw);
  } catch {
    return { invalid: true };
  }
  if (
    !['http:', 'https:'].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  )
    return { invalid: true };
  const path = base.pathname.replace(/\/+$/, '');
  return { url: `${base.origin}${path}/chat/completions`, local: true };
}

/**
 * The key for typed chat. A chat server of your own needs none, so it gets
 * OPENAI_CHAT_API_KEY when set and a placeholder otherwise; it never receives
 * OPENAI_API_KEY, which stays with OpenAI voice and the HUD summary.
 */
export function chatApiKey(environment = process.env) {
  const own = String(environment.OPENAI_CHAT_API_KEY ?? '').trim();
  const endpoint = chatEndpoint(environment);
  if (endpoint.local || endpoint.invalid) return own || 'local';
  return own || environment.OPENAI_API_KEY;
}

/**
 * Model names. OpenAI's are plain; a server of your own may name a model by
 * its Hugging Face path (`hf:owner/repo/file.gguf`, as Magnitude and vLLM do),
 * so slashes are allowed there. The name only ever travels in the JSON body.
 */
const OPENAI_MODEL = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,119}$/;
const LOCAL_MODEL = /^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,255}$/;

/** How much a thinking model on your own server may reason before it answers. */
const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high'];

/**
 * OPENAI_CHAT_REASONING_EFFORT for a server of your own: null when unset, so
 * the model keeps its default, and undefined when it is not a known level.
 */
export function chatReasoningEffort(environment = process.env) {
  const effort = String(environment.OPENAI_CHAT_REASONING_EFFORT ?? '')
    .trim()
    .toLowerCase();
  if (!effort) return null;
  return REASONING_EFFORTS.includes(effort) ? effort : undefined;
}

/**
 * A tool call with only the fields history keeps. Servers add their own
 * (Ollama numbers each call with `index`); the shape check refuses any field
 * it does not know, so extras are dropped here rather than failing the reply.
 * Anything that is not a call object passes through for the check to refuse.
 */
function callFields(call) {
  if (!object(call) || !object(call.function)) return call;
  return {
    id: call.id,
    type: call.type,
    function: { name: call.function.name, arguments: call.function.arguments },
  };
}

/** A model's private reasoning, which some local servers leave in the reply. */
const THINKING = /^\s*<think>[\s\S]*?<\/think>\s*/;

/**
 * A tool schema without the `pattern`s Chat Completions refuses: it answers
 * 400 for a whole request whose tool uses Unicode property classes (`\p{L}`),
 * as `resolve_area`'s area ids do. Every argument is still checked against
 * the action's own contract before the tool runs, so the model loses a hint,
 * not a rule. Realtime voice refuses them too now (#1618) and uses this as well.
 */
export function chatSchema(schema) {
  if (Array.isArray(schema)) return schema.map(chatSchema);
  if (!object(schema)) return schema;
  return Object.fromEntries(
    Object.entries(schema)
      .filter(
        ([key, value]) =>
          !(
            key === 'pattern' &&
            typeof value === 'string' &&
            /\\[pP]\{/.test(value)
          ),
      )
      .map(([key, value]) => [key, chatSchema(value)]),
  );
}

export function createOpenAiChatHandler({
  annotationGuidance,
  tools = GEV_REALTIME_TOOLS,
  // osm_query is offered, and the prompt names it, only with Overpass, as
  // for voice.
  overpassConfigured = () => resolveOverpassUpstreams().length > 0,
  environment = process.env,
  resolveApiKey = () => chatApiKey(environment),
  resolveChatModel = () => process.env.OPENAI_CHAT_MODEL || 'gpt-4.1-mini',
  resolveProviderRateLimit = () => process.env.GEV_RATELIMIT_OPENAI_PER_MIN,
  ...options
} = {}) {
  return createTextChatHandler({
    // A model on your own hardware answers slower than OpenAI: two minutes.
    timeoutMs: () => (chatEndpoint(environment).local ? 120_000 : 60_000),
    ...options,
    provider: 'openai',
    resolveApiKey,
    resolveProviderRateLimit,
    providerPerMin: OPENAI_DEFAULT_PER_MIN,
    // Chat can only bill the API key, which this operator lock forbids. A
    // chat server of your own bills nothing, so the lock does not reach it.
    refuse() {
      if (chatEndpoint(environment).local) return null;
      let error =
        'ChatGPT OAuth is required by GEV_PREFER_CODEX_OAUTH, and typed OpenAI chat needs an API key.';
      try {
        if (!preferCodexOAuth(environment)) return null;
      } catch (invalid) {
        error = invalid.message;
      }
      return { error, code: 'CODEX_OAUTH_REQUIRED' };
    },
    prepare(input) {
      const endpoint = chatEndpoint(environment);
      if (endpoint.invalid) return { errorStatus: 503 };
      const model = String(resolveChatModel()).trim();
      if (
        !(endpoint.local ? LOCAL_MODEL : OPENAI_MODEL).test(model) ||
        /realtime|audio|tts/i.test(model)
      )
        return { errorStatus: 503 };
      const effort = endpoint.local ? chatReasoningEffort(environment) : null;
      if (effort === undefined) return { errorStatus: 503 };
      if (
        !object(input) ||
        !keys(input, ['messages', 'final']) ||
        (input.final !== undefined && input.final !== true) ||
        !validMessages(input.messages)
      )
        return null;
      const overpass = overpassConfigured();
      return {
        endpoint: endpoint.url,
        headers: (key) => ({ Authorization: `Bearer ${key}` }),
        body: {
          model,
          n: 1,
          stream: false,
          store: false,
          max_completion_tokens: 4096,
          // Older Chat Completions servers read only max_tokens.
          ...(endpoint.local ? { max_tokens: 4096 } : {}),
          ...(effort ? { reasoning_effort: effort } : {}),
          messages: [
            {
              role: 'system',
              content: textInstructions(annotationGuidance, { overpass }),
            },
            ...input.messages,
          ],
          tools: offeredTools(tools, { overpass }).map(
            ({ name, description, parameters }) => ({
              type: 'function',
              function: {
                name,
                description,
                parameters: chatSchema(parameters),
                strict: false,
              },
            }),
          ),
          // A turn's last request, past its tool limit, answers with no tools.
          ...(input.final ? { tool_choice: 'none' } : {}),
        },
      };
    },
    parse(data) {
      const choice = data?.choices?.[0];
      const raw = choice?.message;
      if (!raw) return null;
      const text =
        typeof raw.content === 'string'
          ? raw.content.replace(THINKING, '')
          : raw.content;
      const content = {
        role: raw.role,
        content: text || null,
        ...(raw.tool_calls?.length
          ? { tool_calls: raw.tool_calls.map(callFields) }
          : {}),
      };
      if (
        !assistantShape(content) ||
        (!content.content && !content.tool_calls?.length)
      )
        return null;
      const calls = (content.tool_calls || []).map((call) => {
        try {
          return {
            name: call.function.name,
            args: JSON.parse(call.function.arguments),
          };
        } catch {
          return { name: call.function.name, parseError: true };
        }
      });
      return {
        content,
        finishReason: choice.finish_reason,
        invalidCalls: invalidCalls(
          calls,
          offeredTools(tools, { overpass: overpassConfigured() }),
        ),
      };
    },
  });
}
