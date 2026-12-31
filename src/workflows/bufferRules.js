/**
 * What a run's buffer may be: the rules Setup and a run's start share, with
 * no geometry library behind them (src/workflows/buffer.js does the work).
 */

/**
 * Kilometres a buffer may take, by the shape it grows: a line and a point
 * only grow.
 */
export const BUFFER_LIMITS = Object.freeze({
  polygon: Object.freeze([-5, 50]),
  line: Object.freeze([0, 50]),
  point: Object.freeze([0, 50]),
  step: 0.5,
});

/**
 * Setup's Buffer slider, by shape. An area may also stay as it is (None); a
 * line or a point has no area without one. Other values, half kilometres
 * among them, come from typed or spoken commands.
 */
const GROW_STOPS = Object.freeze([0.5, 1, 2, 5, 10, 25, 50]);
export const BUFFER_STOPS = Object.freeze({
  polygon: Object.freeze([-5, -2, -1, 0, 1, 2, 5, 10, 25, 50]),
  line: GROW_STOPS,
  point: GROW_STOPS,
});

/** Where Setup's Buffer starts: none for an area, +1 km for a line or point. */
export const bufferStart = (shape) => (shape === 'polygon' ? 0 : 1);

/**
 * Setup's stops for this shape. A shrink that would leave nothing of an area
 * is offered too: its run is refused, naming the value.
 * @param {'polygon' | 'line' | 'point'} shape
 * @returns {number[]}
 */
export const bufferStops = (shape) => [...(BUFFER_STOPS[shape] ?? [])];

/**
 * The shape a buffer would grow for this workflow and place: a drawn,
 * imported or found area's `'polygon'`, `'line'` or `'point'`, or null where
 * it does not apply (the view, an item, or a workflow that opts out).
 * @param {{buffers?: boolean} | null} def
 * @param {{kind?: string, geometry?: string} | null} scope
 * @returns {'polygon' | 'line' | 'point' | null}
 */
export function bufferable(def, scope) {
  if (!def?.buffers || scope?.kind !== 'aoi') return null;
  return Object.hasOwn(BUFFER_STOPS, scope.geometry) ? scope.geometry : null;
}

/**
 * Why `km` is no buffer for that shape, or null when it is one: a number in
 * its limits, on the half-kilometre step.
 * @param {unknown} km
 * @param {'polygon' | 'line' | 'point'} geometry
 * @returns {string | null}
 */
export function bufferProblem(km, geometry) {
  const [min, max] = BUFFER_LIMITS[geometry];
  if (typeof km !== 'number' || !Number.isFinite(km))
    return 'buffer_km must be a number of kilometres';
  if (km < min || km > max)
    return `buffer_km for a ${geometry} is ${min} to ${max} km`;
  if (
    Math.abs(km / BUFFER_LIMITS.step - Math.round(km / BUFFER_LIMITS.step)) >
    1e-9
  )
    return `buffer_km goes in steps of ${BUFFER_LIMITS.step} km`;
  return null;
}
