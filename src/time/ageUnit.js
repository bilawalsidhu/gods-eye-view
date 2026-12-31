// An elapsed time in its largest whole unit, shared by every age a status
// shows: the translated chips (ui/dataAge.js) and the HUD's own tokens.

const MINUTE_S = 60;
const HOUR_S = 3600;
// Ages count in hours up to 47 h, then in days.
const DAYS_AFTER_S = 48 * HOUR_S;

/** The units an age counts in, smallest first. */
export const AGE_UNITS = Object.freeze(['s', 'm', 'h', 'd']);

/** `ageCode` packs a unit and a count as unit index × this + count. */
export const AGE_CODE_UNIT = 10_000_000;

/**
 * An age in its largest whole unit as one number, unit index × AGE_CODE_UNIT
 * + count, so a hot path can compare or key it without an object; -1 when
 * `ms` is not a number. Never under 1 s.
 * @param {number} ms Elapsed milliseconds.
 * @returns {number}
 */
export function ageCode(ms) {
  if (!Number.isFinite(ms)) return -1;
  const seconds = Math.max(1, Math.floor(ms / 1000));
  if (seconds < MINUTE_S) return seconds;
  if (seconds < HOUR_S) return AGE_CODE_UNIT + Math.floor(seconds / MINUTE_S);
  if (seconds < DAYS_AFTER_S)
    return 2 * AGE_CODE_UNIT + Math.floor(seconds / HOUR_S);
  return (
    3 * AGE_CODE_UNIT +
    Math.min(AGE_CODE_UNIT - 1, Math.floor(seconds / 86_400))
  );
}

/**
 * An age in its largest whole unit, counted down: 59 s, 1 min, 47 h, 2 d.
 * Never under 1 s, so a chip never reads "0S AGO".
 * @param {number} ms Elapsed milliseconds.
 * @returns {{count: number, unit: 's'|'m'|'h'|'d'}|null} Null when `ms` is
 *   not a number.
 */
export function ageUnit(ms) {
  const code = ageCode(ms);
  if (code < 0) return null;
  return {
    count: code % AGE_CODE_UNIT,
    unit: AGE_UNITS[Math.floor(code / AGE_CODE_UNIT)],
  };
}

/**
 * When a layer's data is from, the one rule every surface ages it by:
 * - `dataAt`, the data's own time, when the layer gives one. A layer that
 *   only knows when it received data the server marked old sets `dataAt:
 *   null`, so its age reads as unknown rather than as "just now";
 * - else its oldest cached piece (`oldestTileAt`, cached map tiles);
 * - else its last update (`lastUpdate`).
 * Null when none is known.
 * @param {object|null|undefined} stats Layer getStats() result.
 * @returns {number|null} Epoch ms.
 */
export function layerDataTime(stats) {
  if (stats && Object.hasOwn(stats, 'dataAt'))
    return Number(stats.dataAt) > 0 ? Number(stats.dataAt) : null;
  if (Number(stats?.oldestTileAt) > 0) return Number(stats.oldestTileAt);
  if (Number(stats?.lastUpdate) > 0) return Number(stats.lastUpdate);
  return null;
}

/**
 * How old a layer's data is (`layerDataTime`), measured to the layer's own
 * time when it follows the world clock (`atMs`), else to `nowMs`. Null when
 * the data's time is not known.
 * @param {object|null|undefined} stats Layer getStats() result.
 * @param {number} [nowMs] Wall clock, ms.
 * @returns {number|null} Milliseconds.
 */
export function layerDataAgeMs(stats, nowMs = Date.now()) {
  const at = layerDataTime(stats);
  if (at === null) return null;
  const to = Number.isFinite(stats?.atMs) ? stats.atMs : nowMs;
  return Math.max(0, to - at);
}
