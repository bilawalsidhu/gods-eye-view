/**
 * @module valhallaIsochrone
 * @description The area within a travel time of a place, from Valhalla's
 * isochrone call (behind `/api/route?minutes=`): its request, and its answer
 * as one ring. Pure: used by the route proxy and node:test.
 */
import { greatCircleKm } from '../geoDistance.js';
import { pointInPolygon, simplifyRing } from '../sources/featureGeometry.js';
import { uncrossedRing } from './areaGeometry.js';
import { avoidOptions, costingOf } from './valhallaRoute.js';

/** The longest time the FOSSGIS server answers for (its error 151 past it). */
export const WITHIN_MAX_MINUTES = 60;
/** The shortest: under it an area is as small as the answer for no road. */
export const WITHIN_MIN_MINUTES = 5;

/** Corners an outline is simplified to at most, for drawing and keeping it. */
const MAX_CORNERS = 600;
/** The first tolerance of that simplifying, doubled until it is enough. */
const FIRST_TOLERANCE_M = 10;
const LAST_TOLERANCE_M = 5000;
/** An area that starts farther than this from the place is not its own. */
const MAX_START_KM = 0.5;
/**
 * With no road near the place, Valhalla answers with one box of its grid
 * round it, about 100 m to a side's middle, whatever the time asked for.
 */
const NO_ROAD_KM = 0.2;

/**
 * The JSON an `/isochrone?json=` request takes.
 * @param {{profile: 'car'|'foot'|'bike', point: [number, number],
 *   minutes: number, avoid?: string[]}} request `point` is `[lon, lat]`.
 */
export function isochroneRequest({
  profile,
  point: [lon, lat],
  minutes,
  avoid,
}) {
  return {
    locations: [{ lat, lon }],
    costing: costingOf(profile),
    contours: [{ time: minutes }],
    polygons: true,
    ...avoidOptions(profile, avoid),
  };
}

/** The outer ring of an isochrone's largest part, or null. */
function outerRing(answer) {
  const geometry = answer?.features?.find((feature) =>
    feature?.geometry?.type?.endsWith('Polygon'),
  )?.geometry;
  const outers =
    geometry?.type === 'Polygon'
      ? [geometry.coordinates?.[0]]
      : (geometry?.coordinates ?? []).map((polygon) => polygon?.[0]);
  const rings = outers.filter(
    (ring) =>
      Array.isArray(ring) &&
      ring.length >= 4 &&
      ring.every((at) => Number.isFinite(at?.[0]) && Number.isFinite(at?.[1])),
  );
  // Asked for one time with its small islands left out: one part, or the
  // longest outline should it ever send more.
  return rings.sort((a, b) => b.length - a.length)[0] ?? null;
}

/**
 * An isochrone as the proxy's answer, or null when no road starts near the
 * place.
 * @param {object} answer Valhalla's GeoJSON.
 * @param {{profile: string, point: [number, number], minutes: number}} asked
 * @returns {?{ok: true, profile: string, minutes: number,
 *   ring: Array<[number, number]>}} `ring` is closed, `[lon, lat]`.
 */
export function projectIsochrone(answer, { profile, point, minutes }) {
  const outer = outerRing(answer);
  if (!outer) return null;
  const [lon, lat] = point;
  const away = outer.map(([x, y]) =>
    greatCircleKm({ lat, lon }, { lat: y, lon: x }),
  );
  if (Math.max(...away) < NO_ROAD_KM) return null;
  const inside = pointInPolygon(
    lon,
    lat,
    outer.map(([x, y]) => ({ lat: y, lon: x })),
  );
  if (!inside && Math.min(...away) > MAX_START_KM) return null;
  let ring = outer;
  for (
    let m = FIRST_TOLERANCE_M;
    ring.length > MAX_CORNERS && m <= LAST_TOLERANCE_M;
    m *= 2
  )
    ring = simplifyRing(outer, m);
  return {
    ok: true,
    profile,
    minutes,
    ring: uncrossedRing(ring).map(([x, y]) => [
      Number(x.toFixed(5)),
      Number(y.toFixed(5)),
    ]),
  };
}
