import { normalizeChatBaseUrl } from '../common/chatCompletions.js';
import {
  admitChatGptRequest,
  isLocalChatGptRequest,
} from './chatgpt/routes.js';
import {
  fetchChatGptModels,
  requestChatGptCompletion,
} from './chatgpt/responses.js';
import {
  buildRequestMessages,
  toolResultMessage,
} from '../../../src/agent/conversation.js';
import { estimateCommandCostUsd } from '../../../src/agent/cost.js';
import { readRequestBody } from '../common/request.js';
import { enforceRateLimit } from '../openai/rate-limit.js';
import { agentTools } from './tools.js';
import { parseOverpassUpstreams } from '../overpass/constants.js';
import { diagnoseToolTurn } from './diagnostics.js';
import { buildAgentInstructions } from './instructions.js';
import { agentPromptPrefixTokens } from './prefix.js';
import { agentRateLimiter } from './rate-limit.js';
import {
  describeProviders,
  gateModels,
  isProviderConfigured,
  modelAllowList,
  providerApiKey,
  providerBaseUrl,
  resolveConfiguredModel,
  resolveConfiguredProvider,
  resolveProvider,
  resolveRequestedModel,
  sortModelsForPicker,
  toolContextFloor,
} from './registry.js';
import {
  indexToolsByName,
  prepareToolCall,
  toChatCompletionTools,
} from './toolSchema.js';
import { fetchModels, requestChatCompletion } from './upstream.js';

/**
 * The typed agent's three endpoints.
 *
 * The browser owns the transcript and executes the tools, because the tools
 * drive its own Cesium viewer. This server owns the credentials, the operating
 * manual, the tool schemas and which model may run, so the client never sees a
 * key and cannot substitute its own instructions.
 *
 * The malformed-tool-call correction loop also lives here: Ollama's compatible
 * endpoint does not accept `tool_choice`, so a bad call cannot be prevented,
 * only caught and handed back. Running that loop server-side keeps the retry
 * off the browser round trip and out of the visible transcript.
 */

/**
 * Request body ceiling for one typed command: a long transcript plus its tool
 * results. The console trims its own history to stay inside this, so reaching
 * it means a single exchange is enormous rather than that a session got long.
 */
const AGENT_REQUEST_MAX_BYTES = 512 * 1024;

/** Correction attempts allowed before a malformed call is surfaced. */
const MAX_TOOL_CORRECTIONS = 2;

/** Reuse voice/chat's operator-configured tool policy; validate that same set. */
function toolOptions(env) {
  return {
    overpass: parseOverpassUpstreams(env.OVERPASS_UPSTREAMS).length > 0,
  };
}
function chatTools(options) {
  return toChatCompletionTools(agentTools(options));
}
function toolIndex(options) {
  return indexToolsByName(agentTools(options));
}

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function requireMethod(req, res, method) {
  if (req.method === method) return true;
  sendJson(res, 405, { error: 'Method not allowed' });
  return false;
}

/** The `provider` querystring value, or null when the URL is unreadable. */
function requestedProviderId(req) {
  try {
    return new URL(req.url || '', 'http://localhost').searchParams.get(
      'provider',
    );
  } catch {
    return null;
  }
}

/**
 * Resolve the provider a request names, answering the error itself.
 *
 * @returns {{provider: object, baseUrl: string, apiKey: string|null}|null}
 */
function resolveRequestProvider(requestedId, res, env, req, chatgpt) {
  const provider = requestedId
    ? resolveProvider(requestedId)
    : resolveConfiguredProvider(env);
  if (!provider) {
    sendJson(res, 400, {
      error: `Unknown provider "${String(requestedId).slice(0, 40)}"`,
    });
    return null;
  }
  if (provider.authType === 'oauth') {
    if (!admitChatGptRequest(req, res)) return null;
    if (!chatgpt) {
      sendJson(res, 503, { error: 'ChatGPT sign-in is unavailable.' });
      return null;
    }
    return { provider };
  }
  if (!isProviderConfigured(provider, env)) {
    sendJson(res, 503, {
      error: `${provider.label} is not configured. Set ${provider.apiKeyEnv} to use it.`,
      provider: provider.id,
    });
    return null;
  }
  const baseUrl = normalizeChatBaseUrl(providerBaseUrl(provider, env));
  if (!baseUrl) {
    sendJson(res, 503, {
      error: `${provider.label} has an invalid base URL.`,
      provider: provider.id,
    });
    return null;
  }
  return {
    provider,
    baseUrl,
    apiKey: providerApiKey(provider, env),
  };
}

/**
 * GET /api/agent/config - providers, defaults and prefix size for the console.
 *
 * @param {{env?: Record<string,string|undefined>,
 *   limiter?: () => ((key: string) => boolean)|null}} [options]
 */
function createAgentConfigHandler({
  env = process.env,
  chatgpt = null,
  limiter = agentRateLimiter,
} = {}) {
  return (req, res) => {
    if (!requireMethod(req, res, 'GET')) return;
    if (!enforceRateLimit(limiter(env), req, res)) return;
    const configured = resolveConfiguredProvider(env);
    let chatgptConfigured = false;
    if (chatgpt && isLocalChatGptRequest(req)) {
      try {
        chatgptConfigured = chatgpt.status().configured;
      } catch {
        /* Other providers remain usable. */
      }
    }
    sendJson(res, 200, {
      providers: describeProviders(env)
        .filter(
          (p) =>
            p.authType !== 'oauth' || (chatgpt && isLocalChatGptRequest(req)),
        )
        .map((p) =>
          p.authType === 'oauth' ? { ...p, configured: chatgptConfigured } : p,
        ),
      defaultProvider: configured.id,
      defaultModel: resolveConfiguredModel(configured, env),
      toolCount: agentTools(toolOptions(env)).length,
      promptPrefixTokens: agentPromptPrefixTokens(toolOptions(env)),
      minContextTokens: toolContextFloor(
        agentPromptPrefixTokens(toolOptions(env)),
      ),
    });
  };
}

/**
 * GET /api/agent/models - the capability-gated listing for one provider.
 *
 * @param {{env?: Record<string,string|undefined>, fetchImpl?: Function,
 *   limiter?: () => ((key: string) => boolean)|null}} [options]
 */
function createAgentModelsHandler({
  env = process.env,
  chatgpt = null,
  fetchImpl = (...args) => fetch(...args),
  limiter = agentRateLimiter,
} = {}) {
  return async (req, res) => {
    if (!requireMethod(req, res, 'GET')) return;
    if (!enforceRateLimit(limiter(env), req, res)) return;

    const resolved = resolveRequestProvider(
      requestedProviderId(req),
      res,
      env,
      req,
      chatgpt,
    );
    if (!resolved) return;

    let listing;
    try {
      listing =
        resolved.provider.id === 'chatgpt'
          ? await fetchChatGptModels({
              auth: chatgpt,
              binding: chatgpt.status().binding,
              fetchImpl,
            })
          : await fetchModels({ ...resolved, fetchImpl });
    } catch (error) {
      sendJson(res, error.status || 502, {
        error: error.status ? error.message : 'ChatGPT model listing failed.',
        models: [],
      });
      return;
    }
    if (!listing.ok) {
      sendJson(res, 502, {
        error: listing.error,
        provider: resolved.provider.id,
        models: [],
      });
      return;
    }

    const prefixTokens = agentPromptPrefixTokens(toolOptions(env));
    const { usable, rejected } = gateModels(listing.models, {
      minContextTokens: toolContextFloor(prefixTokens),
      allowList: modelAllowList(resolved.provider, env),
    });
    sendJson(res, 200, {
      provider: resolved.provider.id,
      ...(listing.binding ? { binding: listing.binding } : {}),
      models: (resolved.provider.id === 'chatgpt'
        ? usable
        : sortModelsForPicker(usable)
      ).map((model) => ({
        ...model,
        costPerCommandUsd: estimateCommandCostUsd(model, { prefixTokens }),
      })),
      rejected: rejected.map(({ model, reason }) => ({ id: model.id, reason })),
      defaultModel: resolveConfiguredModel(resolved.provider, env),
      promptPrefixTokens: prefixTokens,
    });
  };
}

/**
 * Pairing id for one tool call, assigned here when the model omitted it.
 *
 * A compliant provider always sends an id, but a local model sometimes does
 * not, and the browser drops an id-less call on its way back into the
 * transcript. The next round then rebuilds a byte-identical prompt, so the
 * model asks for the same call again and the action runs once per round until
 * the loop gives up. Issuing the id server-side keeps the result pairable.
 */
let assignedCallSequence = 0;
function assignCallId() {
  assignedCallSequence += 1;
  return `gev_call_${assignedCallSequence}`;
}

/**
 * Pairing id for one call, rejecting a repeat as well as a missing one.
 *
 * A local model that reuses one id across two calls in the same turn is the
 * same malformation in a different shape: two results would carry the same
 * `tool_call_id`, which the next round answers with a 400. The second call
 * gets a fresh id rather than being dropped, because the model did ask for
 * two actions.
 *
 * @param {{id?: unknown}|null} call
 * @param {Set<string>} taken - ids already used by this turn.
 */
function toolCallPairingId(call, taken) {
  const id = typeof call?.id === 'string' ? call.id.trim() : '';
  if (!id || taken.has(id)) return assignCallId();
  return id;
}

/** Shape the tool calls one completion asked for, or the reason it cannot run. */
function prepareCalls(message, options) {
  const raw = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
  const taken = new Set();
  return raw.map((call) => {
    const id = toolCallPairingId(call, taken);
    taken.add(id);
    return { id, result: prepareToolCall(call?.function, toolIndex(options)) };
  });
}

/**
 * Keep provider diagnostics server-side. Both retries and browser history
 * need the same pairing ids. Only Responses supplies encrypted continuation.
 */
function transcriptMessage(message, prepared, provider) {
  const turn = { role: 'assistant', content: message.content ?? '' };
  if (provider.id === 'chatgpt' && message.response_reasoning)
    turn.response_reasoning = message.response_reasoning;
  if (prepared.length) {
    turn.tool_calls = prepared.map(({ id }, index) => {
      const fn = message.tool_calls[index]?.function;
      return {
        id,
        type: 'function',
        function: { name: fn?.name, arguments: fn?.arguments },
      };
    });
  }
  return turn;
}

/**
 * POST /api/agent/command - one model turn, tool calls validated before return.
 *
 * @param {{env?: Record<string,string|undefined>, fetchImpl?: Function,
 *   limiter?: () => ((key: string) => boolean)|null,
 *   annotationGuidance?: string, maxBytes?: number}} [options]
 */
function createAgentCommandHandler({
  env = process.env,
  chatgpt = null,
  fetchImpl = (...args) => fetch(...args),
  limiter = agentRateLimiter,
  annotationGuidance,
  maxBytes = AGENT_REQUEST_MAX_BYTES,
} = {}) {
  return async (req, res) => {
    if (!requireMethod(req, res, 'POST')) return;
    if (!enforceRateLimit(limiter(env), req, res)) return;

    const controller = new AbortController();
    const onAborted = () => controller.abort();
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    req.on?.('aborted', onAborted);
    res.on?.('close', onClose);
    try {
      let payload;
      try {
        payload = JSON.parse((await readRequestBody(req, maxBytes)) || '{}');
        // `null` and `[]` are valid JSON, so the parse succeeds and every field
        // read after it throws past this catch with no reply sent.
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          throw new SyntaxError('Request body is not a JSON object');
        }
      } catch (error) {
        const tooLarge = error?.code === 'BODY_TOO_LARGE';
        sendJson(res, tooLarge ? 413 : 400, {
          error: tooLarge
            ? 'Command transcript is too large. Clear the console and retry.'
            : 'Malformed request body',
        });
        return;
      }

      if (payload.final !== undefined && payload.final !== true) {
        sendJson(res, 400, { error: 'Invalid final flag' });
        return;
      }
      const resolved = resolveRequestProvider(
        payload.provider,
        res,
        env,
        req,
        chatgpt,
      );
      if (!resolved) return;

      // Server-side model policy: the console picks from a listing this server
      // produced, but a malformed, over-long or disallowed id degrades to the
      // configured default rather than reaching the upstream verbatim.
      const selection = resolveRequestedModel(
        payload.model,
        resolved.provider,
        env,
      );
      if (!selection.model) {
        sendJson(res, 400, {
          error: selection.fallback
            ? `That model is not available for ${resolved.provider.label}. Pick one from the list.`
            : `No model selected for ${resolved.provider.label}. Pick one, or set GEV_AGENT_MODEL.`,
          provider: resolved.provider.id,
        });
        return;
      }
      const model = selection.model;
      res.setHeader('X-GEV-Agent-Model', model);
      if (selection.fallback) res.setHeader('X-GEV-Agent-Model-Fallback', '1');

      const messages = buildRequestMessages({
        instructions: buildAgentInstructions({
          annotationGuidance,
          ...toolOptions(env),
        }),
        messages: payload.messages,
      });
      if (payload.final)
        messages[0].content +=
          '\nThe tool rounds are spent. No tools are available. Answer only from results already obtained, state any remaining steps honestly, and do not claim an action that was not performed.';

      // Correction loop: a rejected tool call is answered with its own error so
      // the model can restate it, without that exchange reaching the browser.
      const corrections = [];
      for (let attempt = 0; attempt <= MAX_TOOL_CORRECTIONS; attempt += 1) {
        if (controller.signal.aborted) return;
        const complete =
          resolved.provider.id === 'chatgpt'
            ? requestChatGptCompletion
            : requestChatCompletion;
        const completion = await complete({
          auth: chatgpt,
          binding: payload.binding,
          signal: controller.signal,
          ...resolved,
          model,
          messages: [...messages, ...corrections],
          tools: payload.final ? [] : chatTools(toolOptions(env)),
          final: payload.final === true,
          fetchImpl,
        });

        if (controller.signal.aborted) return;
        if (!completion.ok) {
          // Only a 4xx is worth relaying as-is. A failure can carry a 2xx
          // status - a 200 whose body holds no message is one - and relaying
          // that answers a failure with a success the client cannot detect.
          const status =
            completion.status >= 400 && completion.status < 500
              ? completion.status
              : 502;
          sendJson(res, status, {
            error: completion.error,
            provider: resolved.provider.id,
          });
          return;
        }

        const prepared = prepareCalls(completion.message, toolOptions(env));
        if (payload.final && prepared.length) {
          sendJson(res, 502, { error: 'Final response attempted a tool call' });
          return;
        }
        const invalid = prepared.filter((entry) => !entry.result.ok);

        // Heuristic health checks on the FIRST turn only: a correction turn
        // legitimately carries a different shape and token count.
        const warnings = corrections.length
          ? []
          : diagnoseToolTurn({
              usage: completion.usage,
              message: completion.message,
              provider: resolved.provider,
              model: completion.model,
              toolCallCount: prepared.length,
              finishReason: completion.finishReason,
            });

        const turn = transcriptMessage(
          completion.message,
          prepared,
          resolved.provider,
        );
        if (!invalid.length) {
          sendJson(res, 200, {
            provider: resolved.provider.id,
            model: completion.model,
            message: turn,
            toolCalls: prepared.map((entry) => ({
              id: entry.id,
              name: entry.result.name,
              args: entry.result.args,
            })),
            usage: completion.usage,
            corrections: attempt,
            modelFallback: selection.fallback,
            warnings,
          });
          return;
        }

        if (attempt === MAX_TOOL_CORRECTIONS) {
          sendJson(res, 200, {
            provider: resolved.provider.id,
            model: completion.model,
            message: {
              role: 'assistant',
              content: `I could not form a valid command for that. ${invalid[0].result.error}`,
            },
            toolCalls: [],
            usage: completion.usage,
            corrections: attempt,
            modelFallback: selection.fallback,
            toolCallFailed: true,
            warnings,
          });
          return;
        }

        // The same pairing the answer path applies: the correction prompt sends
        // this message back alongside a tool result per call, and an upstream
        // rejects the pair outright when the result's id matches no call.
        corrections.push(turn);
        for (const entry of prepared) {
          corrections.push(
            toolResultMessage(
              entry.id,
              entry.result.ok
                ? {
                    ok: false,
                    error:
                      'Not run: another tool call in the same turn was invalid. Reissue both.',
                  }
                : { ok: false, error: entry.result.error },
            ),
          );
        }
      }
    } finally {
      req.removeListener?.('aborted', onAborted);
      res.removeListener?.('close', onClose);
    }
  };
}

export {
  AGENT_REQUEST_MAX_BYTES,
  MAX_TOOL_CORRECTIONS,
  createAgentCommandHandler,
  createAgentConfigHandler,
  createAgentModelsHandler,
};
