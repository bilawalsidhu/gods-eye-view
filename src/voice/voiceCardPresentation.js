import {
  boundedLabel,
  planStepLabel,
  progressStepLabel,
  shownEntityLabel,
  spokenLabel,
} from './speech.js';
import { MAX_SHOWN_LINE as MAX_LINE, presentResult } from './resultDisplay.js';
import { MAX_DISPLAYED_REFERENTS, normalizeReferents } from './referents.js';
import { outlineMarksOf, settleOutline } from './outlineOutcomes.js';

import { getLocale, msg, t } from '../i18n/index.js';
import { isRtlLocale } from '../i18n/locale.js';
/**
 * Pure presentation of the voice card nested in the voice control: captions,
 * the current plan, the latest result and its numbered referents.
 *
 * `reduceVoiceCard` folds provider-neutral session events (`state`,
 * `interruption`, `user-input`, `transcript`, `action-call`, `progress`,
 * `action-result`) plus the card's own `outline` and `dismiss` events into a
 * snapshot; `voiceCardView` derives what each element shows.
 */

const MAX_STEPS = 6;
const MAX_LINES = 6;
const MAX_NOTES = 6;
const MAX_CAPTION = 220;
// Titles and lines wrap; the caps only stop runaway values. Translations run
// longer (resultDisplay.js), so they cap at 120. Error lines are never cut.
const MAX_TITLE = 64;
const MAX_TRANSLATED_TITLE = 120;

const titleMax = () =>
  getLocale() === 'en' ? MAX_TITLE : MAX_TRANSLATED_TITLE;

/** The direction of the language texts are worded in now. */
export const textDirection = () => (isRtlLocale(getLocale()) ? 'rtl' : 'ltr');

const STATUS_TEXT = Object.freeze({
  running: msg('in progress'),
  done: msg('done'),
  failed: msg('failed'),
  cancelled: msg('cancelled'),
});

/** An empty, hidden card. */
export function initialVoiceCardState() {
  return {
    visible: false,
    dismissed: false,
    user: null,
    userAttribution: null,
    pointer: null,
    assistant: null,
    assistantResponse: null,
    steps: [],
    stepSeq: 0,
    result: null,
    turnResults: [],
    turnCalls: 0,
    answerFromStep: 0,
    announce: '',
  };
}

function caption(text) {
  const clean = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length > MAX_CAPTION
    ? `…${clean.slice(-(MAX_CAPTION - 1))}`
    : clean;
}

function newTurn(state) {
  return {
    ...state,
    visible: true,
    dismissed: false,
    user: '',
    userAttribution: null,
    pointer: null,
    assistant: null,
    assistantResponse: null,
    steps: [],
    result: null,
    turnResults: [],
    turnCalls: 0,
    answerFromStep: 0,
  };
}

function reveal(state) {
  return state.dismissed ? state : { ...state, visible: true };
}

/**
 * Patch the step an event belongs to: the step with the event's call id, or,
 * for adapters without call ids, the latest matching step of that tool.
 * Returns the same snapshot when nothing matches, so stale or unmatched
 * events never re-render or reveal the card.
 */
function patchStep(state, event, match, patch) {
  for (let index = state.steps.length - 1; index >= 0; index--) {
    const step = state.steps[index];
    const sameCall = event.callId
      ? step.callId === event.callId
      : !step.callId && step.name === event.name;
    if (!sameCall || !match(step)) continue;
    const steps = state.steps.slice();
    steps[index] = { ...step, ...patch(step) };
    return { ...state, steps };
  }
  return state;
}

/** Names the marks that stay points; '' when there are none to name. */
function missingOutlines(marks) {
  const places = marks
    .filter((mark) => mark.status === 'failed')
    .map((mark) => spokenLabel(mark.label, 40))
    .filter(Boolean)
    .join(', ');
  return places && cardLine(t('No outline: {places}', { places }), 96);
}

/** What a result card says about its marks' outlines; a traced one, nothing. */
function outlineNotes(marks = []) {
  return [
    marks.some((mark) => mark.status === 'pending') && t('Tracing outlines'),
    missingOutlines(marks),
  ].filter(Boolean);
}

/** The same for the plan step that drew the marks, in one line. */
function outlineDetail(marks = []) {
  if (!marks.length) return '';
  const has = (status) => marks.some((mark) => mark.status === status);
  if (has('pending')) return t('Tracing outline');
  if (!has('failed')) return t('Outline traced');
  return (
    (has('resolved') && missingOutlines(marks)) || t('Outline unavailable')
  );
}

/**
 * Fold one event into the card snapshot. Unknown, stale or unmatched events
 * return the same snapshot, so callers can skip rendering.
 */
export function reduceVoiceCard(state, event) {
  if (!event?.type) return state;
  switch (event.type) {
    case 'state':
      return ['idle', 'error'].includes(event.state)
        ? initialVoiceCardState()
        : state;
    case 'interruption':
      return newTurn(state);
    case 'user-input': {
      // Input that keeps the card (a typed command in OpenAI voice) still
      // starts the next answer's results; calls made before it are not theirs.
      const answerFromStep = state.stepSeq + 1;
      if (
        !state.turnResults?.length &&
        !state.turnCalls &&
        state.answerFromStep === answerFromStep
      )
        return state;
      return { ...state, turnResults: [], turnCalls: 0, answerFromStep };
    }
    case 'dismiss':
      return { ...state, visible: false, dismissed: true };
    case 'idle':
      return { ...state, visible: false };
    case 'pointer': {
      // What "this"/"here" resolved to; a stale pointer clears the chip.
      const pointer =
        event.pointer?.label && ['this', 'here'].includes(event.pointer.kind)
          ? { kind: event.pointer.kind, label: event.pointer.label }
          : null;
      if (!pointer && !state.pointer) return state;
      if (!pointer) return { ...state, pointer };
      // The live region says what "this" meant, as the chip does.
      const kind = pointer.kind === 'here' ? 'Here' : 'This';
      return reveal({
        ...state,
        pointer,
        announce: `${kind}: ${spokenLabel(shownEntityLabel(pointer.label), 32)}`,
      });
    }
    case 'transcript': {
      const text = event.text || '';
      if (event.role === 'user') {
        return text
          ? reveal({
              ...state,
              user: caption(text),
              userAttribution:
                event.attribution === 'unverified' ? 'unverified' : null,
            })
          : state;
      }
      if (event.role !== 'assistant' || !text) return state;
      const sameResponse =
        (event.responseId || null) === state.assistantResponse &&
        state.assistant !== null;
      // Deltas accumulate raw (their spacing is significant); only a final
      // transcript is normalized.
      const running = `${sameResponse ? state.assistant : ''}${text}`;
      const assistant = event.final
        ? caption(text)
        : running.length > MAX_CAPTION
          ? `…${running.slice(-(MAX_CAPTION - 1))}`
          : running;
      return reveal({
        ...state,
        assistant,
        assistantResponse: event.responseId || null,
        announce: event.final ? caption(text) : state.announce,
      });
    }
    case 'action-call': {
      const stepSeq = state.stepSeq + 1;
      const turnCalls = (state.turnCalls || 0) + 1;
      return reveal({
        ...state,
        stepSeq,
        turnCalls,
        steps: [
          ...state.steps,
          {
            id: stepSeq,
            seq: turnCalls,
            callId: event.callId || null,
            name: event.name,
            label: planStepLabel(event.name, event.arguments || {}),
            status: 'running',
            detail: '',
            outlines: [],
            args: event.arguments || {},
          },
        ].slice(-MAX_STEPS),
      });
    }
    case 'progress': {
      const next = patchStep(
        state,
        event,
        (step) => step.status === 'running',
        () => ({ detail: progressStepLabel(event.step, event.label) }),
      );
      return next === state ? state : reveal(next);
    }
    case 'action-result': {
      const result = event.result || {};
      const next = patchStep(
        state,
        event,
        (step) => step.status === 'running',
        () => ({
          // A question back ("which Punjab?") is an answer, not a failure.
          status: result.cancelled
            ? 'cancelled'
            : result.ok || result.needsClarification
              ? 'done'
              : 'failed',
          detail: '',
          outlines: outlineMarksOf(result),
        }),
      );
      // A result for a call this turn never showed is stale.
      if (next === state) return state;
      // `seq` is the call's position in this turn.
      const matched = next.steps.find(
        (step, index) => step !== state.steps[index],
      );
      // A result for a call made before the user's latest input is not its source.
      if (matched.id >= (state.answerFromStep || 0)) {
        next.turnResults = [
          ...(state.turnResults || []),
          Object.freeze({
            seq: matched.seq,
            tool: event.name,
            callId: event.callId || null,
            args: matched.args || {},
            result,
          }),
        ].sort((a, b) => a.seq - b.seq);
      }
      // One adapter decides what a result shows; a silent lookup or a
      // refusal without a question informs the model and leaves the card.
      const shown = presentResult(event.name, result);
      if (!shown) return reveal(next);
      return reveal({
        ...next,
        result: {
          display: shown.display,
          // Its text keeps the language it was made in after a switch.
          dir: textDirection(),
          // A failed result's lines are its error: shown whole, wrapped.
          wholeLines: result.ok === false,
          referents: normalizeReferents(
            shown.referents,
            MAX_DISPLAYED_REFERENTS,
          ),
          totalCount: shown.totalCount ?? null,
          complete: shown.complete !== false,
          coverageStatus: shown.coverageStatus ?? null,
          show: shown.show ?? null,
          kind: shown.kind ?? null,
          extra: shown.extra ?? null,
          outlines: outlineMarksOf(result),
        },
        announce: spokenLabel(shown.display.title, titleMax()),
      });
    }
    case 'outline': {
      let changed = false;
      const settle = (part) => {
        const outlines = settleOutline(part?.outlines, event);
        if (outlines === part?.outlines) return part;
        changed = true;
        return { ...part, outlines };
      };
      const steps = state.steps.map(settle);
      const result = settle(state.result);
      if (!changed) return state;
      const next = { ...state, steps, result };
      // Clearing the map does not bring a hidden card back.
      return event.status === 'removed' ? next : reveal(next);
    }
    default:
      return state;
  }
}

// The title, lines and notes keep the bidi isolates t() puts around values
// (U+2066–U+2069), so a Latin name keeps its order and stays apart from its
// source in RTL text.
function cardLine(line, max) {
  const text = boundedLabel(
    String(line ?? '').replace(/(?:(?![\u2066-\u2069])[\p{Cc}\p{Cf}])+/gu, ' '),
    max,
  );
  const open =
    (text.match(/[\u2066-\u2068]/g) || []).length -
    (text.match(/\u2069/g) || []).length;
  return open > 0 ? text + '\u2069'.repeat(open) : text;
}

// A card's text prints in the direction of the language it was made in. A note
// worded now, in a language of the other direction, carries its own in its
// text, so it keeps it when notes are merged or joined. The note is cut before:
// the characters added here do not count towards its limit.
function wordedNow(note, cardDir) {
  const dir = textDirection();
  if (!cardDir || cardDir === dir) return note;
  return `${dir === 'rtl' ? '\u2067' : '\u2066'}${note}\u2069`;
}

/**
 * Format one presented tool result (`presentResult` output or voice card
 * `state.result`) into the structured card view shared by VoiceCard and
 * ChatPanel, preserving canonical `{ layerId, id, lat, lon }` row identities
 * and total/coverage metadata.
 */
export function formatResultCardView(resultState) {
  const display = resultState?.display || null;
  const noteLine = (note) =>
    cardLine(note, display?.preserveNotes ? Infinity : 96);
  const allNotes = [
    ...(display?.notes || []).map(noteLine),
    ...[
      ...outlineNotes(resultState?.outlines),
      ...(display?.sources || []).map((source) =>
        t('Source: {label}', { label: source.label }),
      ),
    ].map((note) => wordedNow(noteLine(note), resultState?.dir)),
  ];
  // Analyst notes carry count/scope/provenance qualifications. Preserve their
  // full sanitized text in at most six existing rows, joining overflow into
  // the last row. Keep t()'s bidi isolates as the title and lines do.
  // Other tool cards retain their compact note contract.
  const completeNotes = display?.preserveNotes
    ? [...new Set(allNotes.filter(Boolean))]
    : null;
  const notes = completeNotes
    ? completeNotes.length > MAX_NOTES
      ? [
          ...completeNotes.slice(0, MAX_NOTES - 1),
          completeNotes.slice(MAX_NOTES - 1).join('; '),
        ]
      : completeNotes
    : allNotes.slice(0, MAX_NOTES);
  const rawReferents = resultState?.referents || [];
  const normalized =
    rawReferents.length && rawReferents.every((ref) => Number.isInteger(ref?.n))
      ? rawReferents.slice(0, MAX_DISPLAYED_REFERENTS)
      : normalizeReferents(rawReferents, MAX_DISPLAYED_REFERENTS);
  const referents = normalized.map((ref) => ({
    n: ref.n,
    label: spokenLabel(ref.label, 48),
    layerId: ref.layerId ?? null,
    id: ref.id ?? null,
    lat: ref.lat ?? null,
    lon: ref.lon ?? null,
  }));
  return {
    visible: Boolean(display?.title),
    title: cardLine(display?.title || '', titleMax()),
    chips: (display?.chips || []).map((chip) => spokenLabel(chip.label, 24)),
    chipTones: (display?.chips || []).map((chip) => chip.tone),
    lines: (display?.lines || [])
      .map((line) =>
        cardLine(line, resultState?.wholeLines ? Infinity : MAX_LINE),
      )
      .slice(0, MAX_LINES),
    dir: resultState?.dir,
    referents,
    notes,
    totalCount:
      resultState?.totalCount !== undefined ? resultState.totalCount : null,
    shownCount: referents.length,
    complete: resultState?.complete !== false,
    coverageStatus: resultState?.coverageStatus ?? null,
    show: resultState?.show ?? null,
    kind: resultState?.kind ?? null,
    extra: resultState?.extra ?? null,
  };
}

/** Derive element content from a card snapshot. */
export function voiceCardView(state) {
  const running = state.steps.some((step) => step.status === 'running');
  return {
    visible: Boolean(state.visible),
    busy: running,
    phase: running ? t('WORKING') : state.steps.length ? t('DONE') : '',
    user: {
      label:
        state.userAttribution === 'unverified' ? t('Recent speech') : t('YOU'),
      visible: state.user !== null,
      text: state.user || '…',
    },
    pointer: {
      visible: Boolean(state.pointer),
      kind: state.pointer?.kind === 'here' ? t('HERE') : t('THIS'),
      text: spokenLabel(shownEntityLabel(state.pointer?.label || ''), 32),
    },
    assistant: {
      visible: Boolean(state.assistant),
      text: state.assistant || '',
    },
    steps: state.steps.map((step) => ({
      key: String(step.id),
      label: step.label,
      status: step.status,
      statusText: STATUS_TEXT[step.status] ? t(STATUS_TEXT[step.status]) : '',
      detail: step.detail || outlineDetail(step.outlines),
    })),
    result: formatResultCardView(state.result),
    turnResults: state.turnResults || [],
    announce: state.announce || '',
  };
}
