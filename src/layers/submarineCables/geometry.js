import { WGS84 } from '../../geo/ellipsoid.js';
import { rhumbLine } from '../../geo/rhumb.js';
import { negativePiToPi } from '../../geo/vector.js';

const EARTH_RADIUS_M = WGS84.radii.x;
const MAX_SMOOTH_LAT_RAD = (85 * Math.PI) / 180;
const MIN_TURN_RAD = (8 * Math.PI) / 180;
const ACUTE_TURN_RAD = (20 * Math.PI) / 180;
const MAX_TURN_RAD = (165 * Math.PI) / 180;
const MIDPOINT_TURN_RAD = (35 * Math.PI) / 180;
const MIN_LEG_M = 80;
const MIN_INTERIOR_SPACING_M = 250;
const DEDUPE_EPSILON_RAD = 1e-9;

const SMOOTH_PROFILES = Object.freeze({
  surveyed: Object.freeze({
    passes: 1,
    minTurnRad: ACUTE_TURN_RAD,
    trimFraction: 0.18,
    maxTrimM: 1_400,
    midpointMinTrimM: 900,
    budgetRatio: 1.1,
    budgetPad: 4,
  }),
  partial: Object.freeze({
    passes: 1,
    minTurnRad: (14 * Math.PI) / 180,
    trimFraction: 0.22,
    maxTrimM: 3_500,
    midpointMinTrimM: 1_400,
    budgetRatio: 1.12,
    budgetPad: 4,
  }),
  stylized: Object.freeze({
    passes: 2,
    minTurnRad: MIN_TURN_RAD,
    trimFraction: 0.25,
    maxTrimM: 12_000,
    midpointMinTrimM: 3_500,
    budgetRatio: 1.18,
    budgetPad: 6,
  }),
});

export function featureReference(feature) {
  const geometry = feature?.geometry;
  if (!geometry) return null;

  const props = feature?.properties || {};
  const propertyCoords = lonLatPair(props.coordinates);
  if (propertyCoords) {
    return {
      lon: propertyCoords[0],
      lat: propertyCoords[1],
    };
  }

  if (geometry.type === 'Point') {
    const coords = lonLatPair(geometry.coordinates);
    if (!coords) return null;
    return { lon: coords[0], lat: coords[1] };
  }

  const coords = [];
  collectLonLat(geometry.coordinates, coords);
  if (!coords.length) return null;

  let lonSum = 0;
  let latSum = 0;
  for (const [lon, lat] of coords) {
    lonSum += lon;
    latSum += lat;
  }
  return {
    lon: lonSum / coords.length,
    lat: latSum / coords.length,
  };
}

function lonLatPair(value) {
  if (!Array.isArray(value) || value.length < 2) return null;
  const lon = Number(value[0]);
  const lat = Number(value[1]);
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  return [lon, lat];
}

function collectLonLat(value, out) {
  if (!Array.isArray(value)) return;
  if (typeof value[0] === 'number' && typeof value[1] === 'number') {
    const lon = Number(value[0]);
    const lat = Number(value[1]);
    if (Number.isFinite(lon) && Number.isFinite(lat)) {
      out.push([lon, lat]);
    }
    return;
  }
  for (const child of value) collectLonLat(child, out);
}

export function featureLabel(feature) {
  const props = feature?.properties || {};
  return String(props.name || props.id || feature?.id || '').trim();
}

/**
 * Per-feature route geometry quality (`'surveyed'`, `'partial'`, `'stylized'`,
 * or `null` when untagged). Reads per-feature `quality` first so a partially
 * charted cable keeps its charted (`partial`) and inferred (`stylized`)
 * stretches distinct, falling back to `geometry_quality`.
 * @param {Record<string, unknown>|null|undefined} props
 * @returns {'surveyed'|'partial'|'stylized'|null}
 */
export function featureGeometryQuality(props) {
  const raw = props?.quality ?? props?.geometry_quality;
  if (raw === 'surveyed' || raw === 'partial' || raw === 'stylized') {
    return raw;
  }
  return null;
}

export function normalizeFeatures(json, kind) {
  const features = Array.isArray(json?.features) ? json.features : [];
  return features.map((feature, index) => {
    const id = feature?.properties?.id || feature?.id || `${kind}-${index}`;
    return {
      ...feature,
      id: String(id) || featureLabel(feature) || `${kind}-${index}`,
    };
  });
}

/**
 * A GeoJSON geometry's drawable parts, as GeoJSON sources have always been
 * drawn: each line string, point and polygon on its own (multi-geometries
 * and collections split into their members). Coordinates stay
 * `[lon, lat, height?]` degrees.
 * @returns {{lines: number[][][], points: number[][], polygons: number[][][][]}}
 */
export function geometryParts(
  geometry,
  out = { lines: [], points: [], polygons: [] },
) {
  if (!geometry) return out;
  const coords = geometry.coordinates;
  switch (geometry.type) {
    case 'Point':
      out.points.push(coords);
      break;
    case 'MultiPoint':
      for (const point of coords) out.points.push(point);
      break;
    case 'LineString':
      out.lines.push(coords);
      break;
    case 'MultiLineString':
      for (const line of coords) out.lines.push(line);
      break;
    case 'Polygon':
      out.polygons.push(coords);
      break;
    case 'MultiPolygon':
      for (const polygon of coords) out.polygons.push(polygon);
      break;
    case 'GeometryCollection':
      for (const member of geometry.geometries ?? [])
        geometryParts(member, out);
      break;
  }
  return out;
}

/**
 * Unwrap a sequence of `{lon, lat}` radian points across the antimeridian so
 * consecutive longitudes never jump by more than π radians. Keeps `points[0]`
 * unnormalized so an exact ±π leg on already-unwrapped input resolves in the
 * same direction as the source path.
 * @param {Array<{lon: number, lat: number}>} points
 * @returns {Array<{lon: number, lat: number}>}
 */
export function unwrapLongitudes(points) {
  if (!points.length) return [];
  const out = [{ lon: points[0].lon, lat: points[0].lat }];
  for (let i = 1; i < points.length; i++) {
    const prev = out[out.length - 1];
    const dLon = negativePiToPi(points[i].lon - prev.lon);
    const lat = points[i].lat;
    if (
      Math.abs(dLon) <= DEDUPE_EPSILON_RAD &&
      Math.abs(lat - prev.lat) <= DEDUPE_EPSILON_RAD
    ) {
      continue;
    }
    out.push({ lon: prev.lon + dLon, lat });
  }
  return out;
}

/** Exact densified rhumb position count for a radian path without ECEF allocation. */
export function rhumbPositionCount(points, granularity) {
  if (points.length < 2) return points.length;
  let total = 1;
  for (let i = 1; i < points.length; i++) {
    const dist = rhumbLine(points[i - 1], points[i]).distance;
    total +=
      Number.isFinite(dist) && dist >= granularity
        ? Math.ceil(dist / granularity)
        : 1;
  }
  return total;
}

function cutCorners(
  unwrapped,
  {
    minTurnRad = MIN_TURN_RAD,
    trimFraction = 0.24,
    maxTrimM = 8_000,
    midpointMinTrimM = 2_500,
    includeMidpoint = true,
  } = {},
) {
  if (unwrapped.length < 3) return unwrapped;
  const out = [unwrapped[0]];
  for (let i = 1; i < unwrapped.length - 1; i++) {
    const prev = unwrapped[i - 1];
    const curr = unwrapped[i];
    const next = unwrapped[i + 1];

    if (
      Math.abs(curr.lat) > MAX_SMOOTH_LAT_RAD ||
      Math.abs(prev.lat) > MAX_SMOOTH_LAT_RAD ||
      Math.abs(next.lat) > MAX_SMOOTH_LAT_RAD ||
      Math.abs(Math.abs(curr.lon - prev.lon) - Math.PI) < 1e-6 ||
      Math.abs(Math.abs(next.lon - curr.lon) - Math.PI) < 1e-6
    ) {
      out.push(curr);
      continue;
    }

    const cosLat = Math.max(1e-4, Math.cos(curr.lat));
    const inX = (curr.lon - prev.lon) * cosLat * EARTH_RADIUS_M;
    const inY = (curr.lat - prev.lat) * EARTH_RADIUS_M;
    const outX = (next.lon - curr.lon) * cosLat * EARTH_RADIUS_M;
    const outY = (next.lat - curr.lat) * EARTH_RADIUS_M;
    const lenIn = Math.hypot(inX, inY);
    const lenOut = Math.hypot(outX, outY);

    if (lenIn < MIN_LEG_M || lenOut < MIN_LEG_M) {
      out.push(curr);
      continue;
    }

    const dot = Math.max(
      -1,
      Math.min(1, (inX * outX + inY * outY) / (lenIn * lenOut)),
    );
    const turn = Math.acos(dot);
    if (turn < minTurnRad || turn > MAX_TURN_RAD) {
      out.push(curr);
      continue;
    }

    const trimM = Math.min(trimFraction * Math.min(lenIn, lenOut), maxTrimM);
    if (trimM < MIN_LEG_M) {
      out.push(curr);
      continue;
    }

    const tIn = trimM / lenIn;
    const tOut = trimM / lenOut;
    const before = {
      lon: curr.lon - (curr.lon - prev.lon) * tIn,
      lat: curr.lat - (curr.lat - prev.lat) * tIn,
    };
    const after = {
      lon: curr.lon + (next.lon - curr.lon) * tOut,
      lat: curr.lat + (next.lat - curr.lat) * tOut,
    };

    out.push(before);
    if (
      includeMidpoint &&
      trimM >= midpointMinTrimM &&
      turn >= MIDPOINT_TURN_RAD
    ) {
      out.push({
        lon: 0.25 * before.lon + 0.5 * curr.lon + 0.25 * after.lon,
        lat: 0.25 * before.lat + 0.5 * curr.lat + 0.25 * after.lat,
      });
    }
    out.push(after);
  }
  out.push(unwrapped[unwrapped.length - 1]);
  return out;
}

/** Drop interior micro-segments shorter than `MIN_INTERIOR_SPACING_M` so GroundPolylineGeometry miters never break. */
function pruneShortInteriorSteps(unwrapped) {
  if (unwrapped.length < 4) return unwrapped;
  const out = [unwrapped[0]];
  for (let i = 1; i < unwrapped.length - 1; i++) {
    const prev = out[out.length - 1];
    const curr = unwrapped[i];
    const cosLat = Math.max(1e-4, Math.cos(curr.lat));
    const dx = (curr.lon - prev.lon) * cosLat * EARTH_RADIUS_M;
    const dy = (curr.lat - prev.lat) * EARTH_RADIUS_M;
    if (Math.hypot(dx, dy) >= MIN_INTERIOR_SPACING_M) out.push(curr);
  }
  out.push(unwrapped[unwrapped.length - 1]);
  return out;
}

function rewrapPreservingEndpoints(smoothed, originalFirst, originalLast) {
  const result = new Array(smoothed.length);
  result[0] = originalFirst;
  for (let i = 1; i < smoothed.length - 1; i++) {
    result[i] = {
      lon: negativePiToPi(smoothed[i].lon),
      lat: Math.max(-Math.PI / 2, Math.min(Math.PI / 2, smoothed[i].lat)),
    };
  }
  result[smoothed.length - 1] = originalLast;
  return result;
}

/**
 * Smooth a cable path (radian `{lon, lat}` points) for visual display:
 * - `'stylized'`: 2-pass Chaikin corner-cutting turning angular sea-grid bends
 *   into silky ocean curves.
 * - `'partial'`: 1-pass corner rounding softening jagged shelf/coastal ENC kinks.
 * - `'surveyed'`: subtle 1-pass rounding on sharp acute doglegs (`>= 20°`,
 *   capped at `<= 1.4 km` trim) while keeping straight & smooth charted spans
 *   exact.
 * - `null`: passes through untouched.
 * Exact endpoints, antimeridian unwrapping, polar guards, minimum interior
 * step spacing, and a strict densified vertex budget are enforced on every mode.
 * @param {Array<{lon: number, lat: number}>} points
 * @param {{mode?: 'surveyed'|'partial'|'stylized'|null, granularity?: number}} [options]
 * @returns {Array<{lon: number, lat: number}>}
 */
export function smoothCablePath(
  points,
  { mode = null, granularity = 9999 } = {},
) {
  const profile = mode ? SMOOTH_PROFILES[mode] : null;
  if (!profile || !Array.isArray(points) || points.length < 3) {
    return points;
  }
  const first = points[0];
  const last = points[points.length - 1];
  const unwrapped = unwrapLongitudes(points);
  if (unwrapped.length < 3) return points;

  const baseline = rhumbPositionCount(points, granularity);
  const budget = Math.floor(baseline * profile.budgetRatio) + profile.budgetPad;

  const runPasses = (passes, includeMidpoint) => {
    let cur = unwrapped;
    for (let p = 0; p < passes; p++) {
      cur = cutCorners(cur, {
        minTurnRad: p === 0 ? profile.minTurnRad : MIN_TURN_RAD,
        trimFraction: profile.trimFraction,
        maxTrimM: p === 0 ? profile.maxTrimM : profile.maxTrimM * 0.5,
        midpointMinTrimM: profile.midpointMinTrimM,
        includeMidpoint: includeMidpoint && p === passes - 1,
      });
    }
    return rewrapPreservingEndpoints(pruneShortInteriorSteps(cur), first, last);
  };

  if (profile.passes > 1) {
    const multi = runPasses(profile.passes, false);
    if (rhumbPositionCount(multi, granularity) <= budget) return multi;
  }

  const withMid = runPasses(1, true);
  if (rhumbPositionCount(withMid, granularity) <= budget) return withMid;

  const chamferOnly = runPasses(1, false);
  if (rhumbPositionCount(chamferOnly, granularity) <= budget)
    return chamferOnly;

  return points;
}
