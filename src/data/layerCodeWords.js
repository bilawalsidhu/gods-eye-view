/** Layer words a map card and its Context facts share, for the UI to show through t(). */
import { msg } from '../i18n/marker.js';

/** A news report's severity, 0-3. */
export const NEWS_SEVERITY_WORDS = Object.freeze([
  msg('No physical event'),
  msg('Minor incident'),
  msg('Significant'),
  msg('Major'),
]);

/** A GNSS area's low-accuracy band, in short. */
export const GNSS_BAND_WORDS = Object.freeze({
  low: msg('< 2%'),
  medium: msg('2–10%'),
  high: msg('> 10%'),
});
