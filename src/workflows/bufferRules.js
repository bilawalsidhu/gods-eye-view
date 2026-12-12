/**
 * What a run's buffer may be: the rules Setup and a run's start share, with
 * no geometry library behind them (src/workflows/buffer.js does the work).
 */

import { multiPolygonAreaKm2 } from '../data/areaGeometry.js';
import { greatCircleKm } from '../geoDistance.js';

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
 * Setup's stops for this shape. An area drops the shrinks that would swallow
 * it, those of `roomKm` or more (see shrinkRoomKm); with no room known it
 * keeps them all, and a run that swallows it is refused.
 * @param {'polygon' | 'line' | 'point'} shape
 * @param {number | null} [roomKm]
 * @returns {number[]}
 */
export function bufferStops(shape, roomKm = null) {
  const stops = BUFFER_STOPS[shape] ?? [];
  if (shape !== 'polygon' || !Number.isFinite(roomKm)) return [...stops];
  return stops.filter((km) => km >= 0 || -km < roomKm);
}

/** Rings of [lon, lat] pairs, per polygon, of an area scope. */
function polygonsOf(scope) {
  const { type, coordinates } = scope?.outline ?? {};
  if (type === 'Polygon') return [coordinates];
  if (type === 'MultiPolygon') return coordinates;
  const ring = (scope?.positions ?? []).map(({ lat, lon }) => [lon, lat]);
  return ring.length >= 3 ? [[[...ring, ring[0]]]] : [];
}

const ringLengthKm = (ring) => {
  let km = 0;
  for (let i = 1; i < ring.length; i += 1)
    km += greatCircleKm(
      { lat: ring[i - 1][1], lon: ring[i - 1][0] },
      { lat: ring[i][1], lon: ring[i][0] },
    );
  return km;
};

/**
 * About how far an area can shrink before nothing is left: twice its size
 * over its edge's length. That is a disc's or a square's half width, and
 * less than a long thin shape's, so a stop it keeps leaves something.
 * @param {{geometry?: string, outline?: object, positions?: Array}} scope
 * @returns {number | null} Kilometres; null for a line, a point or no area.
 */
export function shrinkRoomKm(scope) {
  if (scope?.geometry !== 'polygon') return null;
  const polygons = polygonsOf(scope);
  const areaKm2 = multiPolygonAreaKm2(polygons);
  const edgeKm = polygons
    .flat()
    .reduce((km, ring) => km + ringLengthKm(ring), 0);
  return areaKm2 > 0 && edgeKm > 0 ? (2 * areaKm2) / edgeKm : null;
}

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
