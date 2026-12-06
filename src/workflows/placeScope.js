/**
 * A run's scope for a place found by name or typed as coordinates: an area
 * when the place service gives its extent ("live cameras in Austin" looks
 * across the city), else a point.
 */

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

const COORDINATES = /^(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)$/;

/** "30.27, -97.74" as `{latitude, longitude}`, or null. */
export function typedCoordinates(text) {
  const match = COORDINATES.exec(String(text ?? '').trim());
  if (!match) return null;
  const latitude = Number(match[1]);
  const longitude = Number(match[2]);
  return Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180
    ? { latitude, longitude }
    : null;
}
