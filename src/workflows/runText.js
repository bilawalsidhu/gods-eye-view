/**
 * Words for runs in the page language. A run keeps its text as data (a
 * camera's name, as given) or as English source text with values,
 * `{text, values}`, which is translated here, where it is shown. A count
 * with its plural is written in the page language when the run ends (see
 * coreWorkflows.js), since the catalog check reads plurals only from tn().
 */
import {
  formatDate,
  formatNumber,
  getLocale,
  msg,
  t,
  translateKnown,
} from '../i18n/index.js';

const TIME = {
  hour: '2-digit',
  minute: '2-digit',
  day: 'numeric',
  month: 'short',
};

/**
 * @param {string|{text: string, values?: object}|null|undefined} value A
 *   string is shown as given; `{text, values}` is translated. A number value
 *   is formatted, a `{time}` value (ISO) is shown as a local time, and a
 *   `{text}` value is translated in its turn (a compass code, `NNE`).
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
  return t(value.text, values);
}

/** An ISO time as a short local date and time; '' when it is not a time. */
export function formatRunTime(iso) {
  const at = Date.parse(iso);
  return Number.isFinite(at) ? formatDate(at, TIME) : '';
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
 * Satellite passes").
 */
export function runName(run) {
  if (typeof run?.name === 'string' && run.name) return run.name;
  const place = run?.placeName
    ? runText(run.placeName)
    : scopeLabel(run?.resolvedInput?.scope);
  const title = translateKnown(run?.title ?? '');
  return place ? `${place} · ${title}` : title;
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
