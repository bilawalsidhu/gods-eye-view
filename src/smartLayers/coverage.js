import { haversineKm, transitFeedsInRange } from '../data/transitFeeds.js';
import { GBFS_CITY_REGISTRY } from '../layers/bikeshare/registry.js';

export const TRANSIT_SLACK_KM = 40;
export const BIKESHARE_MAX_RADIUS_KM = 60;
export const BIKESHARE_SLACK_KM = 15;
export const RECT_SLACK_DEG = 1;
export const MAX_VIEW_RECT_SPAN_DEG = 60;

/** Default radar mosaic coverage (CONUS, matching shared/weatherRaster/catalog.js). */
export const DEFAULT_RADAR_EXTENTS = Object.freeze([
  Object.freeze({ west: -130, south: 20, east: -60, north: 55 }),
]);

/** Default NIFC US fire perimeter coverage (CONUS, Alaska, Hawaii). */
export const DEFAULT_FIRE_PERIMETER_EXTENTS = Object.freeze([
  Object.freeze({ west: -125, south: 24, east: -66, north: 50 }),
  Object.freeze({ west: -170, south: 51, east: -129, north: 72 }),
  Object.freeze({ west: -161, south: 18.5, east: -154, north: 22.5 }),
]);

function wrapLongitude(lon) {
  let wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  if (wrapped === -180 && lon > 0) wrapped = 180;
  return wrapped;
}

function insideRect(lat, lon, rect, marginDeg) {
  if (
    !rect ||
    !Number.isFinite(rect.west) ||
    !Number.isFinite(rect.south) ||
    !Number.isFinite(rect.east) ||
    !Number.isFinite(rect.north)
  )
    return false;
  const south = Math.max(-90, rect.south - marginDeg);
  const north = Math.min(90, rect.north + marginDeg);
  if (lat < south || lat > north) return false;
  const span =
    rect.east < rect.west ? rect.east + 360 - rect.west : rect.east - rect.west;
  if (span + 2 * marginDeg >= 360) return true;
  const west = wrapLongitude(rect.west - marginDeg);
  const east = wrapLongitude(rect.east + marginDeg);
  if (east < west) return lon >= west || lon <= east;
  return lon >= west && lon <= east;
}

function insideAnyRect(lookAt, rects, marginDeg) {
  if (!lookAt || !Array.isArray(rects) || rects.length === 0) return false;
  const { lat, lon } = lookAt;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  return rects.some((rect) => insideRect(lat, lon, rect, marginDeg));
}

/**
 * Where the camera looks: the centre of `camera.viewRectangle()` when it
 * exists and spans <= 60 degrees in both axes, otherwise `camera.pose()`.
 *
 * @param {{ viewRectangle?: () => object|null, pose?: () => object|null }|null|undefined} camera
 * @returns {{ lat: number, lon: number }|null}
 */
export function lookAtPoint(camera) {
  if (!camera) return null;
  const rect =
    typeof camera.viewRectangle === 'function' ? camera.viewRectangle() : null;
  if (
    rect &&
    Number.isFinite(rect.west) &&
    Number.isFinite(rect.south) &&
    Number.isFinite(rect.east) &&
    Number.isFinite(rect.north)
  ) {
    const latSpan = Math.abs(rect.north - rect.south);
    const lonSpan =
      rect.east < rect.west
        ? rect.east + 360 - rect.west
        : rect.east - rect.west;
    if (
      latSpan <= MAX_VIEW_RECT_SPAN_DEG &&
      lonSpan <= MAX_VIEW_RECT_SPAN_DEG
    ) {
      return {
        lat: (rect.south + rect.north) / 2,
        lon: wrapLongitude(rect.west + lonSpan / 2),
      };
    }
  }
  const pose = typeof camera.pose === 'function' ? camera.pose() : null;
  if (pose && Number.isFinite(pose.lat) && Number.isFinite(pose.lon)) {
    return { lat: pose.lat, lon: pose.lon };
  }
  return null;
}

/**
 * Pure coverage check for a Smart Layers candidate at `lookAt`.
 * When `on` is true, hysteresis slack is added so panning near an edge never
 * flaps a layer that Smart Layers already owns.
 *
 * @param {string} layerId
 * @param {{ lat: number, lon: number }|null|undefined} lookAt
 * @param {{ on?: boolean, overrides?: Record<string, object[]>|null }} [options]
 * @returns {boolean}
 */
export function covers(layerId, lookAt, { on = false, overrides = null } = {}) {
  if (overrides && Object.hasOwn(overrides, layerId)) {
    return insideAnyRect(lookAt, overrides[layerId], on ? RECT_SLACK_DEG : 0);
  }
  if (layerId === 'transit') {
    if (!lookAt || !Number.isFinite(lookAt.lat) || !Number.isFinite(lookAt.lon))
      return false;
    return (
      transitFeedsInRange(lookAt.lat, lookAt.lon, on ? TRANSIT_SLACK_KM : 0)
        .length > 0
    );
  }
  if (layerId === 'bikeshare') {
    if (!lookAt || !Number.isFinite(lookAt.lat) || !Number.isFinite(lookAt.lon))
      return false;
    const slack = on ? BIKESHARE_SLACK_KM : 0;
    return GBFS_CITY_REGISTRY.some(
      (city) =>
        haversineKm(lookAt.lat, lookAt.lon, city.centerLat, city.centerLon) <=
        Math.min(city.loadRadiusKm, BIKESHARE_MAX_RADIUS_KM) + slack,
    );
  }
  if (layerId === 'weather-radar') {
    return insideAnyRect(
      lookAt,
      DEFAULT_RADAR_EXTENTS,
      on ? RECT_SLACK_DEG : 0,
    );
  }
  if (layerId === 'fire-perimeters') {
    return insideAnyRect(
      lookAt,
      DEFAULT_FIRE_PERIMETER_EXTENTS,
      on ? RECT_SLACK_DEG : 0,
    );
  }
  return true;
}
