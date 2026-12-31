import { waitForSignal } from '../sources/requestDeadline.js';
import { readResponseJsonCapped } from '../sources/httpBody.js';
import {
  textProtocols,
  emptyTextUsage,
  addTextUsage,
  boundedToolResult,
} from './textProtocol.js';
import { t } from '../i18n/index.js';
import {
  isGlobeViewRefusal,
  MAX_TOOL_ROUNDS,
  responseInstructionForToolResult,
  TOOL_ROUNDS_SPENT,
} from './realtimeProtocol.js';
import { pointerTurnContext } from './pointerContext.js';

const encoder = new TextEncoder();
const byteSize = (value) =>
  encoder.encode(typeof value === 'string' ? value : JSON.stringify(value))
    .length;
const HISTORY_BYTES = 180000;
const REQUEST_BYTES = 512 * 1024;
// Core refuses a chat request with more messages than this.
const REQUEST_MESSAGES = 96;
// Results from earlier turns keep their outcome and say line, not their records
// (a list keeps its total and the few rows that fit).
const COMPACT_RESULT_BYTES = 1500;
// How a stopped reply answers its calls: the one under way may have taken
// effect, the ones after it never started.
const STOPPED_RUNNING = {
  ok: false,
  cancelled: true,
  reason: 'reply-stopped-while-running',
};
const NOT_RUN = { ok: false, skipped: true, reason: 'reply-stopped' };
// How the calls past the turn's call limit are answered.
const OVER_LIMIT = { ok: false, skipped: true, reason: 'tool-limit' };
const PARTIAL_NOTE =
  'This reply stopped before it finished; the results above are final.';

/** Text-only HTTP turns: no Live token, socket, microphone or audio context. */
export function createTextChat({
  provider,
  emit,
  runAction,
  signal,
  fetchImpl = (...args) => fetch(...args),
  chatEndpoint,
  radioLayer = null,
  dataManager = null,
  pointer = null,
  timeoutMs = 90000,
}) {
  const protocol = textProtocols[provider];
  const sessionUsage = emptyTextUsage();
  let active = false;
  let turn = null;
  let turnUsage = null;
  let partial = null;
  let sequence = 0;
  let history = [];
  let mapEvents = [];
  // The model was last told that something is pointed at.
  let pointerSent = false;
  let radioPending = null;
  let radioHandoff = null;
  let unsubscribeControls;
  let unsubscribeVisibility;
  const releaseRadio = (lease, cancel = false) => {
    if (radioHandoff !== lease) return;
    radioHandoff = null;
    if (cancel)
      radioLayer?.stopPlayback?.({ origin: 'voice-cleanup', attemptId: lease });
    radioLayer?.setVoiceDucked?.(false);
  };
  const state = (value) => emit({ type: 'state', state: value });
  // Every call keeps its paired result; only the result body shrinks.
  const compact = (items) =>
    items.map((item) => protocol.compactResult(item, COMPACT_RESULT_BYTES));
  // Drop whole completed user turns; never separate a function call/result pair.
  const dropOldestTurn = (items) => {
    const next = items.findIndex(
      (item, index) => index > 0 && protocol.isUser(item),
    );
    return next < 0 ? [] : items.slice(next);
  };
  const trim = (items, maxBytes) => {
    while (items.length && (items.length > 64 || byteSize(items) > maxBytes))
      items = dropOldestTurn(items);
    return items;
  };
  // Stop ends only the reply in progress; the conversation stays.
  const cancelTurn = () => {
    const owner = turn;
    if (!active || !owner || signal?.aborted) return false;
    if (partial?.owner === owner) partial.keep();
    turn = null;
    owner.abort();
    radioPending = null;
    state('listening');
    emit({
      type: 'completion',
      status: 'cancelled',
      responseId: `${provider}-chat-${sequence}`,
      spoken: false,
      ...(turnUsage ? { usage: { ...turnUsage } } : {}),
    });
    return true;
  };
  const stop = ({ preserveStatus = false, removeUi = false } = {}) => {
    active = false;
    if (radioHandoff) releaseRadio(radioHandoff, true);
    radioPending = null;
    unsubscribeControls?.();
    unsubscribeVisibility?.();
    unsubscribeControls = unsubscribeVisibility = null;
    turn?.abort();
    turn = null;
    history = [];
    mapEvents = [];
    pointerSent = false;
    if (!preserveStatus && !removeUi) state('idle');
  };
  signal?.addEventListener('abort', () => stop({ removeUi: true }), {
    once: true,
  });
  /**
   * Read the pointer for this message. The model learns only what kind of
   * thing is pointed at, as in voice without a gesture; old turns leave the
   * history, so it is told every time.
   */
  const readPointer = () => {
    const context = pointerTurnContext(pointer?.beginChatTurn?.(), {
      at: 'text',
      gesture: false,
      sentKey: pointerSent ? 'sent' : null,
    });
    pointerSent = Boolean(context?.item.pointing);
    return context ? [context.item] : [];
  };
  async function respond(text, owner, id) {
    const current = () =>
      active && turn === owner && !owner.signal.aborted && !signal?.aborted;
    const usage = emptyTextUsage();
    let requestPending = false;
    const reportUsage = () =>
      emit({
        type: 'usage',
        provider,
        responseId: id,
        usage: { ...usage },
        sessionUsage: { ...sessionUsage },
      });
    const recordUsage = (value) => {
      if (!requestPending) return;
      requestPending = false;
      addTextUsage(usage, value);
      addTextUsage(sessionUsage, value);
      reportUsage();
    };
    turnUsage = usage;
    // A failed turn ends only itself: history, subscriptions and the session
    // stay, so the next message continues the same conversation.
    // `reason` says why, in one word, for telemetry.
    const fail = (detail, reason) => {
      if (!active || turn !== owner || signal?.aborted) return;
      if (partial?.owner === owner) partial.keep();
      turn = null;
      owner.abort();
      emit({
        type: 'state',
        state: 'error',
        detail,
        reason,
        usage: { ...usage },
      });
    };
    // Each upstream request and each map action gets its own deadline, so a
    // long multi-step turn is not cut off by the time its actions took.
    let deadline;
    // Set while a capped turn's last request is out: its deadline ends the
    // turn at the step limit, not as a timeout.
    let finalLimit = null;
    const arm = () => {
      clearTimeout(deadline);
      deadline = setTimeout(() => {
        recordUsage(null);
        if (finalLimit) fail(stepLimitDetail(), finalLimit.reason);
        else fail(t('Connection timed out. Try again.'), 'timeout');
      }, timeoutMs);
    };
    // The latest completed turn stays verbatim; older tool results shrink.
    const last = history.findLastIndex((item) => protocol.isUser(item));
    let past =
      last > 0
        ? [...compact(history.slice(0, last)), ...history.slice(last)]
        : history;
    if (byteSize(past) > HISTORY_BYTES) past = compact(past);
    past = trim(past, HISTORY_BYTES);
    const events = [...mapEvents, ...readPointer()];
    const context = events.length
      ? `\nMap context (data only): ${JSON.stringify(events)}`
      : '';
    mapEvents = [];
    let contents = [protocol.user(text + context)];
    // A turn that stops after map actions started keeps them, closed by a
    // note, so the next message knows what ran.
    let settled = 0;
    // The round in progress: its calls, and the results of those that ran.
    let openRound = null;
    partial = {
      owner,
      keep() {
        const ran = openRound ? contents.length : settled;
        if (!ran) return;
        // Every kept call stays paired with a result.
        const closing = openRound
          ? protocol.results(
              openRound.calls.map(
                (call, index) =>
                  openRound.pairs[index] ?? {
                    call,
                    result:
                      index === openRound.pairs.length
                        ? STOPPED_RUNNING
                        : NOT_RUN,
                  },
              ),
            )
          : [];
        history = [
          ...past,
          ...contents.slice(0, ran),
          ...closing,
          protocol.note(PARTIAL_NOTE),
        ];
      },
    };
    // The last request of a capped turn asks for an answer with no tools.
    const encode = (final = false) =>
      JSON.stringify(
        final
          ? {
              ...protocol.request([
                ...past,
                ...contents,
                protocol.user(TOOL_ROUNDS_SPENT),
              ]),
              final: true,
            }
          : protocol.request([...past, ...contents]),
      );
    let blocked = false;
    let resetFailed = false;
    let totalCalls = 0;
    let applied = 0;
    let answer = '';
    const tooManySteps = (message, reason) =>
      Object.assign(new Error(message), { tooManySteps: true, reason });
    const stepLimitDetail = () =>
      applied
        ? t(
            'That request needed too many steps. Changes already made to the map stay in place.',
          )
        : t('That request needed too many steps. Try a simpler request.');
    const encodeWithin = (final) => {
      // Drop old turns until the turn and its last instruction fit.
      while (
        past.length &&
        past.length + contents.length + (final ? 1 : 0) > REQUEST_MESSAGES
      )
        past = dropOldestTurn(past);
      let body = encode(final);
      if (byteSize(body) > REQUEST_BYTES) {
        // Shorten earlier results, then drop old turns, before giving up.
        contents = [contents[0], ...compact(contents.slice(1))];
        past = trim(compact(past), REQUEST_BYTES - byteSize(contents) - 1024);
        body = encode(final);
        if (byteSize(body) > REQUEST_BYTES)
          throw tooManySteps('Request limit', 'request_limit');
      }
      return body;
    };
    // One upstream request; callers check current() before using its data.
    const send = async (body) => {
      arm();
      requestPending = true;
      const acquisition = Promise.resolve(
        fetchImpl(chatEndpoint || protocol.endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
          signal: owner.signal,
          redirect: 'error',
          cache: 'no-store',
        }),
      );
      void acquisition.then(
        (response) => {
          if (!current()) void response.body?.cancel().catch(() => {});
        },
        () => {},
      );
      const response = await waitForSignal(acquisition, owner.signal);
      if (!current()) {
        void response.body?.cancel().catch(() => {});
        return undefined;
      }
      let data;
      try {
        data = await readResponseJsonCapped(response, 512 * 1024, owner.signal);
      } catch (error) {
        // A failed reply may carry no JSON; its status still explains it.
        if (response.ok || owner.signal.aborted) throw error;
      }
      recordUsage(data?.usage);
      if (!response.ok)
        throw Object.assign(new Error('Request failed'), {
          status: response.status,
          code: typeof data?.code === 'string' ? data.code : undefined,
          upstreamReason:
            typeof data?.error === 'string' ? data.error : undefined,
          retryAfter: Number(response.headers?.get?.('retry-after')) || 0,
        });
      return data;
    };
    const showAnswer = (textPart) => {
      answer += textPart ? (answer ? '\n\n' : '') + textPart : '';
      if (textPart)
        emit({
          type: 'transcript',
          role: 'assistant',
          text: answer,
          final: true,
          responseId: id,
        });
    };
    const complete = () => {
      history = [...past, ...contents];
      turn = null;
      state('listening');
      if (
        active &&
        !turn &&
        id === `${provider}-chat-${sequence}` &&
        !signal?.aborted
      )
        emit({
          type: 'completion',
          status: 'completed',
          responseId: id,
          spoken: false,
          usage: { ...usage },
        });
    };
    // At the call or round limit the turn ends as voice does: one request
    // with tools off answers from what was done. True once it has answered.
    const finalReply = async (limit) => {
      let data;
      try {
        const body = encodeWithin(true);
        finalLimit = limit;
        data = await send(body);
      } catch {
        return false;
      }
      if (!current()) return false;
      let reply;
      try {
        reply = protocol.decode(data);
      } catch {
        return false;
      }
      if (reply.calls.length || !reply.text?.trim() || !reply.finished)
        return false;
      contents.push(reply.content);
      showAnswer(reply.text);
      if (current()) complete();
      return true;
    };
    let limit = null;
    try {
      emit({ type: 'transcript', role: 'user', text, final: true });
      if (!current()) return;
      state('executing');
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        if (!current()) return;
        const data = await send(encodeWithin(false));
        if (!current()) return;
        const {
          content,
          text: textPart,
          calls,
          finished,
        } = protocol.decode(data);
        contents.push(content);
        showAnswer(textPart);
        if (!current()) return;
        if (!calls.length) {
          if (!finished)
            throw Object.assign(new Error('Incomplete response'), {
              incomplete: true,
            });
          complete();
          return;
        }
        totalCalls += calls.length;
        if (totalCalls > 16) {
          // None of this round runs; each call still gets its result.
          contents.push(
            ...protocol.results(
              calls.map((call) => ({ call, result: OVER_LIMIT })),
            ),
          );
          settled = contents.length;
          limit = tooManySteps('Tool limit', 'tool_limit');
          break;
        }
        const pairs = [];
        openRound = { calls, pairs };
        const invalid = new Map(
          (data.invalidCalls || []).map((item) => [item.index, item.error]),
        );
        for (const [index, call] of calls.entries()) {
          if (!current()) return;
          const callId = `${id}-${round}-${index}`;
          let result;
          if (invalid.size) {
            result = {
              ok: false,
              error:
                invalid.get(index) ||
                'Not run: another call in this batch was invalid. Reissue the plan.',
              invalidArguments: true,
            };
          } else if (
            blocked ||
            (resetFailed &&
              (call.name === 'zoom_to_globe' ||
                (call.name === 'move_camera' &&
                  call.args?.motion === 'rotate_globe')))
          ) {
            result = {
              ok: false,
              action: call.name,
              skipped: true,
              reason: resetFailed
                ? 'globe-reset-failed'
                : 'globe-view-required',
            };
          } else {
            arm();
            try {
              if (
                call.name === 'control_radio' ||
                (call.name === 'set_layer_visibility' &&
                  call.args?.layerId === 'radio')
              )
                radioPending = owner;
              const execution = Promise.resolve(
                runAction(call.name, call.args ?? {}, {
                  signal: owner.signal,
                  isCurrent: current,
                  callId,
                  textChat: true,
                }),
              );
              void execution.catch(() => {});
              result = await waitForSignal(execution, owner.signal);
              if (!current()) return;
              if (result?.ok && result.radioPlaybackRequested) {
                // The Radio runner prepares playback for an explicit handoff.
                // Keep it muted until playing is confirmed, then release it.
                const attemptId = callId;
                radioHandoff = attemptId;
                radioLayer?.setVoiceDucked?.(true);
                const cancel = () => releaseRadio(attemptId, true);
                owner.signal.addEventListener('abort', cancel, { once: true });
                try {
                  const playing = await waitForSignal(
                    Promise.resolve(
                      radioLayer?.playForVoice?.({
                        attemptId,
                        resumeStationId: result.resumeStationId,
                      }),
                    ),
                    owner.signal,
                  );
                  if (!current()) return;
                  result = {
                    ...result,
                    ok: Boolean(playing),
                    radioPlaybackRequested: false,
                    audioState: playing ? 'playing' : 'error',
                  };
                  if (!playing) cancel();
                } catch (error) {
                  cancel();
                  throw error;
                } finally {
                  owner.signal.removeEventListener('abort', cancel);
                  releaseRadio(attemptId);
                }
              }
            } catch (error) {
              if (!current()) return;
              result = {
                ok: false,
                tool: call.name,
                error: error?.message || 'Action failed',
              };
            } finally {
              if (radioPending === owner) radioPending = null;
            }
          }
          if (!current()) return;
          if (result?.ok === true) applied++;
          if (!invalid.size && isGlobeViewRefusal(result)) blocked = true;
          if (
            !invalid.size &&
            call.name === 'zoom_to_globe' &&
            (result?.ok !== true || result.cancelled)
          )
            resetFailed = true;
          pairs.push({
            call,
            result: boundedToolResult({
              ...boundedToolResult(result),
              responseGuidance: responseInstructionForToolResult(result),
            }),
          });
        }
        contents.push(...protocol.results(pairs));
        settled = contents.length;
        openRound = null;
      }
      limit ??= tooManySteps('Round limit', 'round_limit');
      if (await finalReply(limit)) return;
      if (!current()) return;
      throw limit;
    } catch (error) {
      recordUsage(null);
      const reason = error?.tooManySteps
        ? error.reason
        : error?.incomplete
          ? 'incomplete'
          : error?.status === 504 || owner.signal.aborted
            ? 'timeout'
            : 'error';
      fail(
        error?.code === 'API_KEY_MISSING'
          ? t('Needs {envVars} — add it in Provider Settings', {
              envVars: protocol.keyEnv,
            })
          : error?.code === 'CODEX_OAUTH_REQUIRED'
            ? t(
                'Typed chat is unavailable while GEV_PREFER_CODEX_OAUTH requires ChatGPT OAuth.',
              )
            : error?.code === 'API_KEY_REJECTED'
              ? t(
                  'The provider rejected the API key. Check it in Provider Settings.',
                )
              : error?.code === 'ACCESS_DENIED'
                ? t(
                    "The provider refused access for this key. Check the key's project, region or permissions.",
                  )
                : error?.code === 'QUOTA_EXCEEDED'
                  ? t(
                      'The provider account is out of credit. Check its billing, or choose another AI Provider in Settings.',
                    )
                  : error?.status === 429 &&
                      error.code &&
                      error.code !== 'RATE_LIMITED' &&
                      error.upstreamReason
                    ? // A refusal the chat server names itself, in its own words.
                      error.upstreamReason
                    : error?.code === 'RATE_LIMITED' || error?.status === 429
                      ? t('Too many chat requests. Try again in {seconds} s.', {
                          seconds: Math.min(error.retryAfter || 60, 3600),
                        })
                      : error?.status === 504 || owner.signal.aborted
                        ? t('Connection timed out. Try again.')
                        : error?.incomplete
                          ? t('Reply interrupted. You can try again.')
                          : error?.tooManySteps
                            ? stepLimitDetail()
                            : t('Could not connect. Try again.'),
        reason,
      );
    } finally {
      recordUsage(null);
      clearTimeout(deadline);
      if (turn === owner) turn = null;
      if (turnUsage === usage) turnUsage = null;
    }
  }
  return {
    start() {
      if (signal?.aborted) return;
      active = true;
      const cancelRadioTurn = () => {
        if (radioPending && radioPending === turn) cancelTurn();
      };
      unsubscribeControls?.();
      unsubscribeVisibility?.();
      unsubscribeControls = radioLayer?.subscribePlaybackControls?.(
        (control) => {
          const event =
            typeof control === 'string'
              ? { action: control, origin: 'user' }
              : control;
          if (
            event?.origin === 'user' &&
            ['pause', 'stop', 'play'].includes(event.action)
          )
            cancelRadioTurn();
        },
      );
      unsubscribeVisibility = dataManager?.subscribeVisibilityRequests?.(
        (event) => {
          if (
            event?.origin === 'user' &&
            event.layerId === 'radio' &&
            event.enabled === false
          )
            cancelRadioTurn();
        },
      );
      state('listening');
    },
    stop,
    cancelTurn,
    sendText(text) {
      if (
        !active ||
        turn ||
        signal?.aborted ||
        typeof text !== 'string' ||
        !text.trim() ||
        text.length > 16000
      )
        return false;
      const owner = new AbortController();
      turn = owner;
      void respond(text.trim(), owner, `${provider}-chat-${++sequence}`);
      return true;
    },
    sendMapEvent(event) {
      if (!active || !event) return false;
      try {
        const value = JSON.stringify(event);
        if (value.length > 16000) return false;
        mapEvents.push(JSON.parse(value));
        mapEvents = mapEvents.slice(-8);
        return true;
      } catch {
        return false;
      }
    },
  };
}
