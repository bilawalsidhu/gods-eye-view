/**
 * What a recorded position must look like before a store keeps it. A store
 * that wrote whatever it was given would keep a latitude of 91, a negative
 * time, or two different bad keys that end up as the same contact, and one bad
 * row in a batch must not cost the good rows beside it.
 */

const MAX_LAYER_CHARS = 64;
const MAX_KEY_BYTES = 256;
// A clock that is a little ahead is fine; a day ahead is a bad time.
const FUTURE_SKEW_SEC = 86400;

const finite = (value) => typeof value === 'number' && Number.isFinite(value);
/** A reading that may be absent: null, or a real number. */
const optional = (value) =>
  value === null || value === undefined || finite(value);

/**
 * Why a point cannot be kept, or null when it can. The words are short and
 * stable so a status line can count them: time, layer, key, position, reading.
 * @param {object} point
 * @param {number} [nowSec] the current time, in seconds
 * @returns {?string}
 */
export function pointProblem(point, nowSec = Date.now() / 1000) {
  if (!point || typeof point !== 'object') return 'point';
  if (!finite(point.ts) || point.ts < 0 || point.ts > nowSec + FUTURE_SKEW_SEC)
    return 'time';
  const { layer, id } = point;
  if (typeof layer !== 'string' || !layer || layer.length > MAX_LAYER_CHARS)
    return 'layer';
  if (
    typeof id !== 'string' ||
    !id ||
    !id.isWellFormed() ||
    Buffer.byteLength(id, 'utf8') > MAX_KEY_BYTES
  )
    return 'key';
  if (
    !finite(point.lat) ||
    !finite(point.lon) ||
    point.lat < -90 ||
    point.lat > 90 ||
    point.lon < -180 ||
    point.lon > 180
  )
    return 'position';
  if (
    !optional(point.alt) ||
    !optional(point.heading) ||
    !optional(point.speed)
  )
    return 'reading';
  return null;
}

/**
 * Splits a batch into the points to keep and the ones to refuse, each refused
 * point with its reason. Nothing is thrown, so good rows are never lost to a
 * bad neighbour.
 * @param {object[]} points
 * @param {number} [nowSec]
 * @returns {{valid: object[], rejected: {point: object, problem: string}[]}}
 */
export function splitPoints(points, nowSec = Date.now() / 1000) {
  const valid = [];
  const rejected = [];
  for (const point of points) {
    const problem = pointProblem(point, nowSec);
    if (problem) rejected.push({ point, problem });
    else valid.push(point);
  }
  return { valid, rejected };
}

/** The reasons of a refused batch counted: { time: 2, key: 1 }. */
export function countProblems(rejected) {
  const counts = {};
  for (const { problem } of rejected)
    counts[problem] = (counts[problem] ?? 0) + 1;
  return counts;
}
