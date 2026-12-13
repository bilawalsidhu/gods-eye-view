import {
  RAIL_ENABLED_FEEDS,
  railFeedNeedsSchedulePack,
  railFeedsInRange,
} from '../data/railFeeds.js';
import { transitFeedsInRange } from '../data/transitFeeds.js';
import { greatCircleKm } from '../geoDistance.js';
import { GBFS_CITY_REGISTRY } from '../layers/bikeshare/registry.js';

export const TRANSIT_SLACK_KM = 40;
export const RAIL_SLACK_KM = 40;
export const BIKESHARE_MAX_RADIUS_KM = 60;
export const BIKESHARE_SLACK_KM = 15;
export const RECT_SLACK_DEG = 1;
export const MAX_VIEW_RECT_SPAN_DEG = 60;

/** Live rail feeds that run without requiring an optional server schedule pack. */
const RAIL_PACKLESS_FEEDS = Object.freeze(
  RAIL_ENABLED_FEEDS.filter((feed) => !railFeedNeedsSchedulePack(feed)),
);

/** Default radar mosaic coverage (CONUS, matching shared/weatherRaster/catalog.js). */
export const DEFAULT_RADAR_EXTENTS = Object.freeze([
  Object.freeze({ west: -130, south: 20, east: -60, north: 55 }),
]);

/** Default GOES-East/West GLM lightning coverage (160°E across dateline to 15°W, 57°S–57°N). */
export const DEFAULT_LIGHTNING_EXTENTS = Object.freeze([
  Object.freeze({ west: 160, south: -57, east: -15, north: 57 }),
]);

/** Default NIFC US fire perimeter coverage (CONUS, Alaska, Hawaii). */
export const DEFAULT_FIRE_PERIMETER_EXTENTS = Object.freeze([
  Object.freeze({ west: -125, south: 24, east: -66, north: 50 }),
  Object.freeze({ west: -170, south: 51, east: -129, north: 72 }),
  Object.freeze({ west: -161, south: 18.5, east: -154, north: 22.5 }),
]);

/**
 * Coarse landmass envelopes for cold `local-firms` admission so dwelling over
 * open mid-ocean (mid-Atlantic, mid-Pacific, Indian Ocean, polar seas) never
 * triggers a global fire load.
 */
export const DEFAULT_FIRE_LAND_EXTENTS = Object.freeze([
  // North America + Central America + Caribbean
  Object.freeze({ west: -168, south: 7, east: -52, north: 72 }),
  // South America
  Object.freeze({ west: -84, south: -56, east: -34, north: 13 }),
  // Europe + Western Russia + Mediterranean
  Object.freeze({ west: -12, south: 34, east: 60, north: 72 }),
  // Africa + Madagascar + Middle East
  Object.freeze({ west: -19, south: -36, east: 60, north: 38 }),
  // Asia + Japan + Maritime SE Asia
  Object.freeze({ west: 58, south: -12, east: 156, north: 74 }),
  // Australia + New Zealand + New Guinea
  Object.freeze({ west: 111, south: -48, east: 180, north: 2 }),
]);

/**
 * Coarse landmass envelopes for `local-datacenters`: the fire envelopes, with
 * Europe reaching west to Iceland.
 */
export const DEFAULT_DATACENTER_LAND_EXTENTS = Object.freeze(
  DEFAULT_FIRE_LAND_EXTENTS.map((rect) =>
    rect.west === -12 ? Object.freeze({ ...rect, west: -25 }) : rect,
  ),
);

// A cold Street Traffic request over distant open water can briefly
// announce traffic even though no roads load. Include island groups and
// the far north beyond the continental envelopes. This is a coarse guard,
// not a street map. Coastlines and harbours still use the actual road feed.
const LOCAL_LAND_EXTENTS = [
  ...DEFAULT_DATACENTER_LAND_EXTENTS.map((rect) =>
    rect.west === -168 ? { ...rect, west: -132 } : rect,
  ),
  { west: -180, south: 49, east: 180, north: 84 },
  // Keep the island groups, but do not request city tiles across the
  // entire central and southeastern Pacific between them.
  { west: 153, south: -47, east: -166, north: 12 },
  { west: -166, south: -29, east: -133, north: -7 },
  { west: -163, south: -6, east: -149, north: 6 },
  { west: -131, south: -26, east: -127, north: -23 },
  { west: -179, south: 16, east: -153, north: 30 },
  { west: -94, south: -3, east: -87, north: 3 },
  { west: -33, south: 12, east: -12, north: 44 },
  { west: 48, south: -27, east: 83, north: 10 },
  { west: -112, south: -29, east: -108, north: -25 },
];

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
 * @param {{ on?: boolean, overrides?: Record<string, object[]>|null, transitFeeds?: readonly object[], detailFeedIds?: Set<string> }} [options]
 * @returns {boolean}
 */
export function covers(
  layerId,
  lookAt,
  { on = false, overrides = null, transitFeeds, detailFeedIds } = {},
) {
  if (overrides && Object.hasOwn(overrides, layerId)) {
    return insideAnyRect(lookAt, overrides[layerId], on ? RECT_SLACK_DEG : 0);
  }
  if (layerId === 'transit') {
    if (!lookAt || !Number.isFinite(lookAt.lat) || !Number.isFinite(lookAt.lon))
      return false;
    // Only feeds actually polling can use exit slack. An overview alone
    // does not establish a detail feed beyond its normal service radius.
    return transitFeedsInRange(
      lookAt.lat,
      lookAt.lon,
      on ? TRANSIT_SLACK_KM : 0,
      transitFeeds,
    ).some(
      (feed) =>
        !on ||
        !detailFeedIds ||
        detailFeedIds.has(feed.id) ||
        greatCircleKm(lookAt, feed.center) <= feed.loadRadiusKm,
    );
  }
  if (layerId === 'rail') {
    if (!lookAt || !Number.isFinite(lookAt.lat) || !Number.isFinite(lookAt.lon))
      return false;
    return (
      railFeedsInRange(
        lookAt.lat,
        lookAt.lon,
        on ? RAIL_SLACK_KM : 0,
        RAIL_PACKLESS_FEEDS,
      ).length > 0
    );
  }
  if (layerId === 'bikeshare') {
    if (!lookAt || !Number.isFinite(lookAt.lat) || !Number.isFinite(lookAt.lon))
      return false;
    const slack = on ? BIKESHARE_SLACK_KM : 0;
    return GBFS_CITY_REGISTRY.some(
      (city) =>
        greatCircleKm(lookAt, { lat: city.centerLat, lon: city.centerLon }) <=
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
  if (layerId === 'weather-lightning') {
    return insideAnyRect(
      lookAt,
      DEFAULT_LIGHTNING_EXTENTS,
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
  if (layerId === 'local-firms') {
    // Unknown lookAt keeps an already-owned layer, but never authorizes a
    // cold load over open water or unanchored space.
    if (!lookAt) return on;
    return insideAnyRect(
      lookAt,
      DEFAULT_FIRE_LAND_EXTENTS,
      on ? RECT_SLACK_DEG * 2 : 0,
    );
  }
  if (layerId === 'traffic' || layerId === 'air-quality') {
    if (!lookAt) return on;
    return insideAnyRect(lookAt, LOCAL_LAND_EXTENTS, on ? RECT_SLACK_DEG : 0);
  }
  if (layerId === 'local-datacenters') {
    // As for fires: an owned layer survives an unknown lookAt, and open
    // water never starts a load.
    if (!lookAt) return on;
    return insideAnyRect(
      lookAt,
      DEFAULT_DATACENTER_LAND_EXTENTS,
      on ? RECT_SLACK_DEG * 2 : 0,
    );
  }
  return true;
}
