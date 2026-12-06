/**
 * Words for runs in the page language. A run keeps its text as data (a
 * camera's name, as given) or as English source text with values,
 * `{text, values}`, which is translated here, where it is shown. A count
 * with its plural is written in the page language when the run ends (see
 * coreWorkflows.js), since the catalog check reads plurals only from tn().
 */
import { formatDate, formatNumber, msg, t } from '../i18n/index.js';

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
      return run.error?.message || t('Failed');
    case 'cancelled':
      return t('Cancelled');
    default:
      return '';
  }
}
