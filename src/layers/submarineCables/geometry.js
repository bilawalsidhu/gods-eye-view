import { rhumbLine } from '../../geo/rhumb.js';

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
    const onLine = lineMiddle(geometryParts(geometry).lines);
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
 * The point halfway along the longest of `lines` (`[lon, lat]` degrees, each
 * leg a rhumb line), or null when none has length.
 */
function lineMiddle(lines) {
  let best = null;
  let bestLength = 0;
  for (const line of lines) {
    const points = [];
    for (const coordinate of line) {
      const pair = lonLatPair(coordinate);
      if (pair) points.push({ lon: pair[0] * RADIANS, lat: pair[1] * RADIANS });
    }
    const legs = [];
    let length = 0;
    for (let i = 1; i < points.length; i++) {
      const leg = rhumbLine(points[i - 1], points[i]);
      legs.push(leg);
      length += leg.distance;
    }
    if (length > bestLength) {
      bestLength = length;
      best = legs;
    }
  }
  if (!best) return null;
  let left = bestLength / 2;
  for (const leg of best) {
    if (left <= leg.distance) {
      const point = leg.at(left);
      return { lon: point.lon / RADIANS, lat: point.lat / RADIANS };
    }
    left -= leg.distance;
  }
  const point = best[best.length - 1].at(best[best.length - 1].distance);
  return { lon: point.lon / RADIANS, lat: point.lat / RADIANS };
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
