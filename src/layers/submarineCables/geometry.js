import { rhumbDistance, rhumbPointAtInto } from '../../geo/rhumb.js';

const RADIANS = Math.PI / 180;

/**
 * Where a feature's stem and label stand (`{lon, lat}` degrees), or null: the
 * feature's own `coordinates` property when it has one; a point's position;
 * on a line string or multi-line string, halfway along its longest part (by
 * its rhumb lines, as it is drawn), so the label stands on the line whatever
 * its shape, across the antimeridian too; else the mean of its coordinates
 * (none for a geometry collection).
 */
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

  if (geometry.type === 'LineString' || geometry.type === 'MultiLineString') {
    const onLine = lineMiddleOf(geometry);
    if (onLine) return onLine;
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

/**
 * `lineMiddle` of a line geometry, worked out once a geometry: each load
 * makes its features anew, but they share the source's geometry objects, and
 * a cable's line is walked vertex by vertex to find it. Null when it has no
 * length (kept too).
 */
function lineMiddleOf(geometry) {
  if (middles.has(geometry)) return middles.get(geometry);
  const middle = lineMiddle(geometryParts(geometry).lines);
  middles.set(geometry, middle);
  return middle;
}

/** Each line geometry's middle (`lineMiddleOf`), kept while the geometry is. */
const middles = new WeakMap();

/**
 * The point halfway along the longest of `lines` (`[lon, lat]` degrees, each
 * leg a rhumb line), or null when none has length.
 */
function lineMiddle(lines) {
  // Each part measured leg by leg on numbers, the longest kept by index.
  let bestPart = -1;
  let bestLength = 0;
  for (let part = 0; part < lines.length; part++) {
    let length = 0;
    let have = false;
    let lon0 = 0;
    let lat0 = 0;
    for (const coordinate of lines[part]) {
      const pair = lonLatPair(coordinate);
      if (!pair) continue;
      const lon = pair[0] * RADIANS;
      const lat = pair[1] * RADIANS;
      if (have) length += rhumbDistance(lon0, lat0, lon, lat);
      lon0 = lon;
      lat0 = lat;
      have = true;
    }
    if (length > bestLength) {
      bestLength = length;
      bestPart = part;
    }
  }
  if (bestPart < 0) return null;
  // Halfway along it: the leg holding that point, and the point on it.
  let left = bestLength / 2;
  let have = false;
  let lon0 = 0;
  let lat0 = 0;
  let lastLon0 = 0;
  let lastLat0 = 0;
  let lastLon1 = 0;
  let lastLat1 = 0;
  let lastDistance = 0;
  for (const coordinate of lines[bestPart]) {
    const pair = lonLatPair(coordinate);
    if (!pair) continue;
    const lon = pair[0] * RADIANS;
    const lat = pair[1] * RADIANS;
    if (have) {
      const distance = rhumbDistance(lon0, lat0, lon, lat);
      if (left <= distance) {
        rhumbPointAtInto(lon0, lat0, lon, lat, left, middle);
        return { lon: middle.lon / RADIANS, lat: middle.lat / RADIANS };
      }
      left -= distance;
      lastLon0 = lon0;
      lastLat0 = lat0;
      lastLon1 = lon;
      lastLat1 = lat;
      lastDistance = distance;
    }
    lon0 = lon;
    lat0 = lat;
    have = true;
  }
  rhumbPointAtInto(
    lastLon0,
    lastLat0,
    lastLon1,
    lastLat1,
    lastDistance,
    middle,
  );
  return { lon: middle.lon / RADIANS, lat: middle.lat / RADIANS };
}

/** `lineMiddle`'s point, in radians. */
const middle = { lon: 0, lat: 0 };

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
