/**
 * The box place names are looked up near, read from the camera at the
 * moment of each lookup: the view rectangle when the ground fills the view,
 * else (a low, tilted view with the horizon in frame has no rectangle) a
 * box around the camera's position sized by its height. The geocoder takes
 * it as a soft preference ("south,west|north,east" degrees).
 */
import { viewportBias } from '../annotations/annotationResolver.js';
import { findCamera } from '../render/rendererOf.js';

/** Half-width of the box around the camera, from its height: 3 × height. */
const MIN_RADIUS_KM = 5;
const MAX_RADIUS_KM = 300;
const KM_PER_DEGREE = 111.32;

/**
 * @param {object} viewer
 * @returns {string|null} "south,west|north,east", or null with no camera.
 */
export function viewBounds(viewer) {
  const rectangle = viewportBias(viewer);
  if (rectangle) return rectangle;
  try {
    const pose = viewer ? findCamera(viewer)?.pose() : null;
    const { lat, lon, height } = pose || {};
    if (![lat, lon, height].every(Number.isFinite)) return null;
    const radiusKm = Math.min(
      Math.max((height / 1000) * 3, MIN_RADIUS_KM),
      MAX_RADIUS_KM,
    );
    const dLat = radiusKm / KM_PER_DEGREE;
    const dLon =
      radiusKm /
      (KM_PER_DEGREE * Math.max(Math.cos((lat * Math.PI) / 180), 0.01));
    const clampLat = (value) => Math.min(Math.max(value, -90), 90);
    const clampLon = (value) => Math.min(Math.max(value, -180), 180);
    return [
      `${clampLat(lat - dLat).toFixed(4)},${clampLon(lon - dLon).toFixed(4)}`,
      `${clampLat(lat + dLat).toFixed(4)},${clampLon(lon + dLon).toFixed(4)}`,
    ].join('|');
  } catch {
    return null;
  }
}
