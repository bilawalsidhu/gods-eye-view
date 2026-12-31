/**
 * Recent Imagery text in the page's language: days, metres and the focused
 * day's readout. The model (`model.js`) stays English and i18n-free because AI
 * tool services import it outside the browser; this module is page-only.
 */
import {
  formatDate,
  formatRelativeTime,
  getLocale,
  t,
  tn,
} from '../../i18n/index.js';
import { formatQuantity } from '../../ui/unitLabels.js';
import { dayTime } from './model.js';

const SHORT_DAY = Object.freeze({
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const LONG_DAY = Object.freeze({ ...SHORT_DAY, year: 'numeric' });

/** `Sep 18` / `18 сент.` for a `YYYY-MM-DD` day, in the page's language. */
export function displayDay(day, options = SHORT_DAY) {
  const time = dayTime(day);
  return time === null ? '' : formatDate(time, options);
}

/** "3 of 7 days shown": its plural follows the days shown. */
export const daysShown = (shown, total) =>
  tn(shown, '{shown} of {total} days shown', '{shown} of {total} days shown', {
    shown,
    total,
  });

/** `30 m` / `30 м`, number and unit kept together. */
export const displayMetres = (value) => formatQuantity(value, 'm');

/** The readout's words in the page's language; the model keeps them English. */
export const READOUT_WORDS = Object.freeze({
  date: (day) => displayDay(day, LONG_DAY),
  daysAgo: (delta) => {
    const text = formatRelativeTime(delta > 0 ? -delta : 0, 'day');
    return getLocale().startsWith('zh-')
      ? text.replace(/(\d)(?=天)/g, '$1 ')
      : text;
  },
  // "Sentinel-2" never breaks at its hyphen: a word joiner follows it
  // (JetBrains Mono has no U+2011 non-breaking hyphen).
  sensor: (sensor) =>
    t(sensor).replace(/(?<=[\p{L}\p{N}])-(?=[\p{L}\p{N}])/gu, '-\u2060'),
  metres: displayMetres,
  overview: () => t('overview'),
  // `here` is a 10 m day's cloud over the box; `tile` names a 10 m day's
  // unmeasured figure as its tile's.
  cloud: (cloud, { here = null, tile = false } = {}) => {
    if (here !== null)
      return t('{percent}% cloud here', { percent: Math.round(here) });
    if (!cloud) return t('cloud unknown');
    const min = Math.round(cloud.min);
    const max = Math.round(cloud.max);
    if (tile)
      return min === max
        ? t('{percent}% tile cloud', { percent: min })
        : t('{min}–{max}% tile cloud', { min, max });
    return min === max
      ? t('{percent}% scene cloud', { percent: min })
      : t('{min}–{max}% scene cloud', { min, max });
  },
});
