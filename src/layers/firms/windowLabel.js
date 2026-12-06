import { formatUtcDayMonth, t } from '../../i18n/index.js';

/** A time a Date can print: epoch ms within JavaScript's date range. */
export const isSnapshotEnd = (value) =>
  Number.isFinite(value) && Math.abs(value) <= 8_640_000_000_000_000;

/**
 * '24 h to {day} HH:MM UTC' for a FIRMS snapshot that ends at `at`, its day
 * as `day(at)` prints it (MM-DD by default); null for a live one.
 */
export function firmsWindowLabel(at, day = formatUtcDayMonth) {
  if (!isSnapshotEnd(at)) return null;
  return t('24 h to {day} {time} UTC', {
    day: day(at),
    time: new Date(at).toISOString().slice(11, 16),
  });
}
