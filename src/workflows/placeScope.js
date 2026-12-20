/**
 * A run's scope for a place found by name or typed as coordinates: an area
 * when the place service gives its extent ("live cameras in Austin" looks
 * across the city), else a point.
 */
import { parseCoordinateQuery } from '../search/coordinateParser.js';

const finite = (...values) => values.every(Number.isFinite);

/**
 * @param {{name?: string, latitude: number, longitude: number,
 *   extent?: ?number[]}} place `extent` as the place service gives it:
 *   `[west, north, east, south]`.
 * @returns {?object} An `aoi` scope, or null without a position.
 */
export function placeScope({ name = '', latitude, longitude, extent } = {}) {
  if (!finite(latitude, longitude)) return null;
  if (Array.isArray(extent) && extent.length === 4 && finite(...extent)) {
    const [west, north, east, south] = extent;
    if (north > south && west !== east)
      return {
        kind: 'aoi',
        geometry: 'polygon',
        positions: [
          { lat: south, lon: west },
          { lat: north, lon: west },
          { lat: north, lon: east },
          { lat: south, lon: east },
        ],
        name,
      };
  }
  return {
    kind: 'aoi',
    geometry: 'point',
    positions: [{ lat: latitude, lon: longitude }],
    name,
  };
}

/**
 * Coordinates as typed, in any form search reads ("50.45N, 30.52E", degrees
 * and minutes, `geo:` links, grid references): `{latitude, longitude,
 * name}`, or null.
 */
export function typedCoordinates(text) {
  const point = parseCoordinateQuery(String(text ?? ''));
  return point
    ? { latitude: point.lat, longitude: point.lon, name: point.label }
    : null;
}

/**
 * Words for the person's own shape rather than a place to look up: "drawn
 * area", "my drawn shape", "my area", "the selected area", "this shape",
 * "the area I drew", "the selection".
 */
export const DRAWN_WORDS =
  /^(?:my\s+area|(?:(?:the|my|this|that)\s+)?(?:(?:drawn|selected)\s+(?:area|shape|polygon|box|outline)|(?:area|shape)\s+i\s+drew|shape|selection))$/i;

/**
 * The shape those words mean, among the places a run can start
 * (src/app/workflows.js `runScopes`): the drawn shape whose card is open,
 * else the newest drawn shape; null when nothing is drawn.
 */
export function drawnOption(options = []) {
  return (
    options.find((option) => option.markId && option.selected) ??
    options.find((option) => option.key === 'drawn') ??
    null
  );
}

const nameKey = (text) =>
  String(text ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();

/**
 * The person's own area a typed place name means, among the places a run can
 * start: one named exactly so, or so without "the" and "area" ("the London
 * area" is an area named London). The open card's first, else the newest;
 * null when none is named so, and the name is looked up on the map.
 */
export function namedAreaOption(options = [], said = '') {
  const whole = nameKey(said);
  if (!whole) return null;
  const bare = whole.replace(/^the\s+/, '').replace(/\s+area$/, '');
  const yours = options.filter((option) => option.markId && option.scope);
  const named = (key) =>
    yours.find(
      (option) => option.selected && nameKey(option.scope.name) === key,
    ) ?? yours.find((option) => nameKey(option.scope.name) === key);
  return named(whole) ?? (bare && bare !== whole ? named(bare) : null) ?? null;
}
