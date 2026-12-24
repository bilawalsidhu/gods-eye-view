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

/** Whether a mark is a pin or shape the person drew and can see: no voice mark, no run's own, not hidden. */
export const isShownDrawing = (mark) =>
  mark?.manual === true && !mark.hidden && !mark.owner;

/** The mark a drawn shape's own card is about (src/ui/placeCard.js drawnPlaceIdentity), or null. */
export const cardMarkId = (card) => {
  const id = card?.identity?.id;
  return typeof id === 'string' && id.startsWith('drawn:')
    ? id.slice('drawn:'.length)
    : null;
};

/**
 * The shape those words mean, among the places a run can start
 * (src/app/workflows.js `runScopes`): the selected drawn shape, else the
 * newest shape, else the newest pin; null when nothing is drawn. An outline
 * resolve_area drew is no drawn shape.
 */
export function drawnOption(options = []) {
  const drawn = options.filter(
    (option) => option.markId && /^drawn(?::|$)/.test(option.key),
  );
  return (
    drawn.find((option) => option.selected) ??
    drawn.find((option) => option.scope?.geometry !== 'point') ??
    drawn[0] ??
    null
  );
}

// Isolates t() puts around numbers ("منطقة ⁨1⁩") and composition do not count.
const nameKey = (text) =>
  String(text ?? '')
    .normalize('NFC')
    .replace(/[\u2066-\u2069]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();

/**
 * The drawn shape or resolve_area outline named `said`: the name whole, else
 * without a leading "the", else also without a trailing "area" ("the London
 * area" is an area named London). The selected one first, else the newest;
 * null when none is named so.
 */
export function namedAreaOption(options = [], said = '') {
  const whole = nameKey(said);
  const plain = whole.replace(/^the\s+/, '');
  const keys = [whole, plain]
    .flatMap((key) => [key, key.replace(/\s+area$/, '')])
    .filter(Boolean);
  const yours = options.filter((option) => option.markId && option.scope);
  for (const key of keys) {
    const named = yours.filter((option) => nameKey(option.scope.name) === key);
    const found = named.find((option) => option.selected) ?? named[0];
    if (found) return found;
  }
  return null;
}
