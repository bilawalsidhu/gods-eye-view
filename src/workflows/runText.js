/**
 * Words for runs in the page language. A run keeps its text as data (a
 * camera's name, as given) or as English source text with values,
 * `{text, values}`, which is translated here, where it is shown. A count
 * with its plural is kept as `msgn()` data, `{text, one, count, values}`,
 * and worded here with tn().
 */
import {
  formatDate,
  formatNumber,
  getLocale,
  msg,
  t,
  tn,
  translateKnown,
} from '../i18n/index.js';
import { controlShown } from './registry.js';

const TIME = {
  hour: '2-digit',
  minute: '2-digit',
  day: 'numeric',
  month: 'short',
};

/**
 * @param {string|{text: string, values?: object, one?: string, count?: number}|null|undefined} value A
 *   string is shown as given; `{text, values}` is translated, and
 *   `{text, one, count, values}` (msgn()) is worded for its count with tn().
 *   A number value is formatted, a `{time}` value (ISO) is shown as a local
 *   time, and a `{text}` value is worded in its turn (a compass code, `NNE`).
 */
export function runText(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  const values = {};
  for (const [key, item] of Object.entries(value.values ?? {}))
    values[key] =
      typeof item === 'number'
        ? formatNumber(item)
        : typeof item?.time === 'string'
          ? formatRunTime(item.time)
          : typeof item?.text === 'string'
            ? runText(item)
            : item;
  return typeof value.one === 'string'
    ? tn(value.count, value.one, value.text, {
        count: formatNumber(value.count),
        ...values,
      })
    : t(value.text, values);
}

/** An ISO time as a short local date and time; '' when it is not a time. */
export function formatRunTime(iso) {
  const at = Date.parse(iso);
  return Number.isFinite(at) ? formatDate(at, TIME) : '';
}

/** The same with its time zone: "Dec 31, 3:08 PM UTC". */
export function formatZonedRunTime(iso) {
  const at = Date.parse(iso);
  return Number.isFinite(at)
    ? formatDate(at, { ...TIME, timeZoneName: 'short' })
    : '';
}

/** When a run last ran: Run again restarts it; a queued run has only its making. */
export function runRanAt(run) {
  return run.startedAt ?? run.createdAt;
}

/**
 * When a capped list of passes runs until: its last listed rise, or the
 * window's start when every listed pass was already under way then.
 * @param {string} lastRise ISO
 * @param {string} [windowFrom] ISO
 */
export function listedUntil(lastRise, windowFrom) {
  const times = [Date.parse(lastRise), Date.parse(windowFrom)].filter(
    Number.isFinite,
  );
  return times.length
    ? formatRunTime(new Date(Math.max(...times)).toISOString())
    : '';
}

const GEOMETRY_NAMES = {
  point: msg('Drawn point'),
  line: msg('Drawn line'),
  polygon: msg('Drawn area'),
};

/** What a run started from, in a few words. */
export function scopeLabel(scope) {
  if (!scope) return '';
  if (scope.name) return runText(scope.name);
  if (scope.kind === 'aoi') return t(GEOMETRY_NAMES[scope.geometry]);
  if (scope.kind === 'scene') return t('This view');
  if (scope.kind === 'global') return t('The whole globe');
  return '';
}

/**
 * A run's name: the person's own, else its place and workflow ("Area 3 ·
 * Imaging passes").
 */
export function runName(run) {
  if (typeof run?.name === 'string' && run.name) return run.name;
  const name = run?.placeName
    ? runText(run.placeName)
    : scopeLabel(run?.resolvedInput?.scope);
  const place = name
    ? buffered(name, run?.resolvedInput?.params?.buffer_km)
    : name;
  const title = translateKnown(run?.title ?? '');
  return place ? `${place} · ${title}` : title;
}

/** A place's name with the buffer its run took: "Lake Tahoe + 2 km". */
function buffered(name, km) {
  if (!Number.isFinite(km) || km === 0) return name;
  const values = { name, km: formatNumber(Math.abs(km)) };
  return km > 0 ? t('{name} + {km} km', values) : t('{name} − {km} km', values);
}

/**
 * A passes run's next pass: of its coming-up passes not over at `now`, the
 * one that starts soonest (a pass under way first), or null. The list groups
 * a constellation's satellites, so its order is not always the passes'.
 */
export function nextPassOf(run, now = Date.now()) {
  let best = null;
  let bestFrom = Infinity;
  for (const item of run?.evidence ?? []) {
    if (item.section !== 'upcoming' || !item.window) continue;
    const to = Date.parse(item.window.to);
    if (Number.isFinite(to) && to < now) continue;
    const parsed = Date.parse(item.window.from);
    const from = Number.isFinite(parsed) ? parsed : Infinity;
    if (!best || from < bestFrom) {
      best = item;
      bestFrom = from;
    }
  }
  return best;
}

/**
 * A run's settings in a few words, in its controls' order: a choice by its
 * label, a number after its label, a toggle by its label when on, chips and
 * picks by their labels. A control hidden by its `when`, or one for
 * unbuffered runs only in a run with a buffer, is left out.
 */
export function runSettingsText(def, params = {}) {
  const words = [];
  const km = params.buffer_km;
  const buffered = Number.isFinite(km) && km !== 0;
  const optionLabel = (control, value) => {
    const option = control.options?.find((entry) => entry.value === value);
    return option ? translateKnown(option.label ?? option.value) : '';
  };
  for (const control of def?.controls ?? []) {
    if (!controlShown(control, params)) continue;
    if (control.unbuffered && buffered) continue;
    const value = params[control.param];
    const label = translateKnown(control.label ?? control.param);
    if (control.kind === 'toggle') {
      if (value === true) words.push(label);
    } else if (control.kind === 'number') {
      if (Number.isFinite(value)) words.push(`${label} ${formatNumber(value)}`);
    } else if (control.kind === 'chips' || control.kind === 'picks') {
      const picked = new Set(Array.isArray(value) ? value : []);
      for (const option of control.options ?? [])
        if (picked.has(option.value))
          words.push(optionLabel(control, option.value));
    } else if (control.options) {
      const text = optionLabel(control, value);
      if (text) words.push(text);
    } else if (typeof value === 'string' && value) words.push(value);
  }
  if (buffered)
    words.push(
      `${t('Buffer')} ${km > 0 ? '+' : '−'}${formatNumber(Math.abs(km))} ${t('km')}`,
    );
  return words.join(', ');
}

/** A failed run's reason by its code, for pages not in English. */
const FAILURE_TEXT = {
  invalid_arguments: msg('The workflow could not use these settings.'),
  unavailable: msg('The data source is not available right now.'),
  unsupported: msg('This workflow is not available here.'),
  malformed: msg('The data source sent an answer that could not be read.'),
  retry_later: msg('The data source is busy. Try again in a moment.'),
  internal: msg('The workflow stopped with an error.'),
};
const FAILED = msg('Failed');

/**
 * Why a run failed: an English page shows the tool's own message (written in
 * English, and the most precise), another language its code's text. A live
 * workflow's refusal comes in the page's language and shows as it is.
 */
function failureText(error) {
  // The run's own reason, as English text with values (a buffer's km).
  if (error?.text && error.values) {
    const { km } = error.values;
    return t(error.text, {
      ...error.values,
      ...(Number.isFinite(km)
        ? { km: `${km < 0 ? '−' : '+'}${formatNumber(Math.abs(km))}` }
        : {}),
    });
  }
  if (error?.code === 'refused' && error.message) return error.message;
  if (/^en\b/i.test(getLocale() || 'en') && error?.message)
    return error.message;
  return t(FAILURE_TEXT[error?.code] ?? FAILED);
}

/** A run's state in a few words: its summary once it succeeded. */
export function runStatusText(run) {
  switch (run?.status) {
    case 'queued':
      return t('Starting');
    case 'running':
      return t('Running');
    case 'succeeded':
      return run.summary || t('Done');
    case 'failed':
      return failureText(run.error);
    case 'cancelled':
      return t('Cancelled');
    default:
      return '';
  }
}

const RERUN_FAILED = msg('Run again failed · {reason}');

/**
 * Why a run's last Run again failed, while the run shows its earlier result
 * (runs.js `rerunError`); empty when it did not, or while it runs.
 */
export function rerunFailureText(run) {
  if (!run?.rerunError || run.status === 'queued' || run.status === 'running')
    return '';
  return t(RERUN_FAILED, { reason: failureText(run.rerunError) });
}

// What Run again finds, by workflow, as the kept line says it. Each reads as
// one message so a language can order the sentence its own way.
const KEPT_LINES = {
  recent_imagery: msg('Kept from your last visit · Run again for new days'),
  satellite_passes: msg('Kept from your last visit · Run again for new passes'),
  satellite_pass: msg('Kept from your last visit · Run again for new passes'),
  live_cameras: msg('Kept from your last visit · Run again for new cameras'),
  directions: msg('Kept from your last visit · Run again for a new route'),
};
const KEPT_LINE_OTHER = msg(
  'Kept from your last visit · Run again for a new result',
);

/** The line a run kept from an earlier visit shows, in the page language. */
export function keptLineOf(run) {
  // Directions' area within a time is not a route.
  const area = run?.resolvedInput?.params?.find === 'area';
  return t(
    !area && Object.hasOwn(KEPT_LINES, run?.workflowId)
      ? KEPT_LINES[run.workflowId]
      : KEPT_LINE_OTHER,
  );
}
