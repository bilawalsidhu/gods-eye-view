/**
 * What a run's buffer may be: the rules Setup and a run's start share, with
 * no geometry library behind them (src/workflows/buffer.js does the work).
 */

/** Kilometres a buffer may take, by the shape it grows: a line only grows. */
export const BUFFER_LIMITS = Object.freeze({
  polygon: Object.freeze([-5, 50]),
  line: Object.freeze([0, 50]),
  step: 0.5,
});

/**
 * The shape a buffer would grow for this workflow and place: a drawn,
 * imported or found area's `'polygon'` or `'line'`, or null where it does not
 * apply (the view, an item, a point, or a workflow that opts out).
 * @param {{buffers?: boolean} | null} def
 * @param {{kind?: string, geometry?: string} | null} scope
 * @returns {'polygon' | 'line' | null}
 */
export function bufferable(def, scope) {
  if (!def?.buffers || scope?.kind !== 'aoi') return null;
  return scope.geometry === 'polygon' || scope.geometry === 'line'
    ? scope.geometry
    : null;
}

/**
 * Why `km` is no buffer for that shape, or null when it is one: a number in
 * its limits, on the half-kilometre step.
 * @param {unknown} km
 * @param {'polygon' | 'line'} geometry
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
