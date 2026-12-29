/**
 * A run's area as its real boundary: an area resolve_area stored, and a place
 * found by name, whose search answer is only a box. A box can hold far more
 * than the place: Hamburg's reaches its island in the North Sea, 27 times the
 * city.
 */
import { displayParts, uncrossedRing } from '../data/areaGeometry.js';
import { placeScope } from './placeScope.js';

/** The most vertices a resolved area keeps for a run, as a buffered outline does (buffer.js). */
const AREA_VERTICES = 4000;
/** How much larger than the place's own box a boundary may be and still be its own. */
const SAME_PLACE = 1.5;

/** `scope` over every part of a stored area, simplified to AREA_VERTICES; `scope` itself without one. */
export function outlinedScope(scope, record) {
  if (!record?.geometry) return scope;
  const { parts } = displayParts(record.geometry, {
    maxVertices: AREA_VERTICES,
    maxParts: Infinity,
  });
  if (!parts.length) return scope;
  // A count refuses a ring that crosses itself, and nobody drew this one.
  const polygons = parts.map(({ outer, holes }) =>
    [outer, ...holes].map(uncrossedRing).filter((ring) => ring.length >= 4),
  );
  return {
    ...scope,
    geometry: 'polygon',
    // A ring repeats its first point at the end.
    positions: polygons.flatMap(([outer]) =>
      outer.slice(0, -1).map(([lon, lat]) => ({ lat, lon })),
    ),
    outline:
      polygons.length === 1
        ? { type: 'Polygon', coordinates: polygons[0] }
        : { type: 'MultiPolygon', coordinates: polygons },
  };
}

const boxSize = ([west, south, east, north]) => (east - west) * (north - south);

/**
 * Whether a boundary found by the same name is of the place the search found:
 * it holds the place's point and is no larger unit of that name (Odesa Oblast
 * for Odesa). A rough circle, or a box over 180°, is none.
 */
function isOf(record, { latitude, longitude, extent }) {
  const [west, south, east, north] = record?.bbox ?? [];
  const [left, top, right, bottom] = extent;
  return (
    record?.approximate !== true &&
    west < east &&
    south < north &&
    left < right &&
    longitude >= west &&
    longitude <= east &&
    latitude >= south &&
    latitude <= north &&
    boxSize(record.bbox) <= SAME_PLACE * boxSize([left, bottom, right, top])
  );
}

/**
 * The scope a workflow runs on for a place found by name: its boundary where
 * the workflow needs an area and one is found, else as `placeScope` has it.
 * @param {object} def The workflow. `appliesTo.placeBox` keeps the box.
 * @param {object} place As `placeScope` takes it, with its `types` and the
 *   `detail` that tells it from others of its name ("England, United Kingdom").
 * @param {?((ask: {query: string, level?: string}) => Promise<?object>)} findArea
 *   The boundary by that name, as resolve_area stores it.
 * @returns {Promise<{scope: ?object, boxed: boolean}>} `boxed`: the workflow
 *   needs an area and this is only the box around the place.
 */
export async function namedPlaceScope(def, place, findArea) {
  const scope = placeScope(place);
  if (
    scope?.geometry !== 'polygon' ||
    !def.appliesTo.geometry.includes('polygon') ||
    def.appliesTo.placeBox
  )
    return { scope, boxed: false };
  // In full, and as a city: "Kyiv" alone names its region too.
  const ask = {
    query: [place.name, place.detail].filter(Boolean).join(', '),
    ...(place.types?.includes('locality') && { level: 'city' }),
  };
  const record = await Promise.resolve(findArea?.(ask)).catch(() => null);
  return isOf(record, place)
    ? { scope: outlinedScope(scope, record), boxed: false }
    : { scope, boxed: true };
}
