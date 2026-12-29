/**
 * A layer's time coverage: the stretch of time it has data for, as its
 * stats report it (`timeCoverage: {start, end}`, epoch ms; `end` may be null
 * when the data runs on to now). A time outside it has no records to show
 * or count, however long one waits, so an answer says where the data starts
 * instead of calling the layer still loading.
 */

/**
 * `value` as a time coverage, or null when it is not one.
 * @param {unknown} value
 * @returns {{start: number, end: number|null}|null}
 */
export function readTimeCoverage(value) {
  if (!value || typeof value !== 'object') return null;
  const { start, end } = value;
  if (typeof start !== 'number' || !Number.isFinite(start)) return null;
  if (typeof end === 'number' && Number.isFinite(end))
    return end >= start ? { start, end } : null;
  return { start, end: null };
}

/**
 * The layer's time coverage when the time `atMs` falls outside it, else
 * null: also null when the coverage is not known or there is no time (the
 * clock is live).
 * @param {object|null|undefined} stats A layer's getStats() result.
 * @param {number|null|undefined} atMs The world clock's time, epoch ms.
 * @returns {{start: number, end: number|null}|null}
 */
export function timeOutsideCoverage(stats, atMs) {
  if (typeof atMs !== 'number' || !Number.isFinite(atMs)) return null;
  const coverage = readTimeCoverage(stats?.timeCoverage);
  if (!coverage) return null;
  if (atMs < coverage.start) return coverage;
  if (coverage.end !== null && atMs > coverage.end) return coverage;
  return null;
}

/**
 * Whether a layer's stats say its read of a snapshot at the world clock's
 * time failed (`timedReadFailed: true`), so what it still holds is from
 * before. Only a layer that reads snapshots at the clock's time sets it; a
 * layer that places what it holds at any time (orbits, say) never does,
 * whatever its feed's status.
 * @param {object|null|undefined} stats
 * @returns {boolean}
 */
export const timedReadFailed = (stats) => stats?.timedReadFailed === true;

/**
 * An epoch ms as a UTC date and time to the minute (`2026-06-17T00:00Z`), or
 * to `digits` characters of its ISO form: 19 for seconds, 23 for ms.
 */
export const coverageTime = (ms, digits = 16) =>
  `${new Date(ms).toISOString().slice(0, digits)}Z`;

/**
 * How much of the times to show so the clock's time and the edge of the
 * data it is outside never read alike: minutes, else seconds, else ms.
 */
function digitsApart(atMs, edgeMs) {
  const a = new Date(atMs).toISOString();
  const b = new Date(edgeMs).toISOString();
  return (
    [16, 19].find((digits) => a.slice(0, digits) !== b.slice(0, digits)) ?? 23
  );
}

/**
 * Plain words for data that does not reach the time, to follow a layer's
 * name: where its data starts (and ends), and that the time is before or
 * after it.
 * @param {{start: number, end: number|null}} coverage
 * @param {number} atMs The world clock's time, epoch ms.
 * @returns {string}
 */
export function coverageRangeText(coverage, atMs) {
  const before = atMs < coverage.start;
  const digits = digitsApart(atMs, before ? coverage.start : coverage.end);
  const time = (ms) => coverageTime(ms, digits);
  const range =
    coverage.end === null
      ? `from ${time(coverage.start)}`
      : `from ${time(coverage.start)} to ${time(coverage.end)}`;
  return `has data ${range}; the world clock (${time(atMs)}) is ${before ? 'before' : 'after'} that, so it has no records at this time.`;
}

/**
 * coverageRangeText as a sentence about the layer `name`.
 * @param {string} name The layer's name.
 * @param {{start: number, end: number|null}} coverage
 * @param {number} atMs The world clock's time, epoch ms.
 * @returns {string}
 */
export const outsideCoverageText = (name, coverage, atMs) =>
  `${name} ${coverageRangeText(coverage, atMs)}`;

/**
 * What a tool result carries for a layer outside its time coverage: where its
 * data starts and ends, and the same in words (outsideCoverageText).
 * @param {string} layerKey
 * @param {{start: number, end: number|null}} coverage
 * @param {number} atMs The world clock's time, epoch ms.
 * @param {string} [name] The layer's name for the words; its key by default.
 * @returns {{layerKey: string, dataFrom: string, dataTo: string|null, note: string}}
 */
export function outsideCoverageEntry(
  layerKey,
  coverage,
  atMs,
  name = layerKey,
) {
  return {
    layerKey,
    dataFrom: new Date(coverage.start).toISOString(),
    dataTo: coverage.end === null ? null : new Date(coverage.end).toISOString(),
    note: outsideCoverageText(name, coverage, atMs),
  };
}

/**
 * The entries' words as one note.
 * @param {Array<{note: string}>} entries
 * @returns {string}
 */
export const coverageNoteOf = (entries) =>
  entries.map(({ note }) => note).join(' ');
