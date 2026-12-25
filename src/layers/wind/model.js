import { hypot2, wrapLongitude } from '../../geo/vector.js';

const cell = { a: 0, b: 0, c: 0, d: 0, tx: 0, ty: 0 };

/**
 * The four indexes of a north-to-south, seam-wrapped grid around (lon, lat)
 * and the weights between them, in one shared object: read it before the
 * next call.
 */
export function gridCell({ nx, ny, lo1, la1, dx, dy }, lon, lat) {
  const x = ((wrapLongitude(lon - lo1) + 360) % 360) / dx;
  const y = (la1 - lat) / dy;
  const x0 = Math.floor(x);
  const tx = x - x0;
  const yClamped = Math.max(0, Math.min(ny - 1, y));
  const y0 = Math.floor(yClamped);
  const y1 = Math.min(ny - 1, y0 + 1);
  const ty = yClamped - y0;
  const left = ((x0 % nx) + nx) % nx;
  const right = (left + 1) % nx;
  cell.a = y0 * nx + left;
  cell.b = y0 * nx + right;
  cell.c = y1 * nx + left;
  cell.d = y1 * nx + right;
  cell.tx = tx;
  cell.ty = ty;
  return cell;
}

/** Bilinear value of `values` at a gridCell(). */
export function interpolateCell(values, { a, b, c, d, tx, ty }) {
  return (
    (values[a] * (1 - tx) + values[b] * tx) * (1 - ty) +
    (values[c] * (1 - tx) + values[d] * tx) * ty
  );
}

/**
 * Sample a north-to-south wind grid bilinearly. Periodic grids wrap the seam
 * and clamp latitude (the original behaviour); a non-periodic grid rejects
 * points outside it, and a finite `noData` sentinel in any weighted corner
 * rejects the sample. Rejection is `u = v = NaN`, which every consumer
 * already treats as "no vector here".
 */
export function sampleWind(field, lon, lat, result = {}) {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
    result.u = 0;
    result.v = 0;
    return result;
  }
  const at = gridCell(field, lon, lat);
  if (field.periodic === false) {
    const x = ((wrapLongitude(lon - field.lo1) + 360) % 360) / field.dx;
    const y = (field.la1 - lat) / field.dy;
    if (x > field.nx - 1 || y < 0 || y > field.ny - 1) {
      result.u = NaN;
      result.v = NaN;
      return result;
    }
    // On the last column gridCell's east neighbour wraps to column 0; it
    // carries no weight there, so clamp it to the column itself.
    if (at.b < at.a) {
      at.b = at.a;
      at.d = at.c;
    }
  }
  const { u, v } = field;
  const { a, b, c, d, tx, ty } = at;
  const sentinel = field.noData;
  if (
    Number.isFinite(sentinel) &&
    (u[a] === sentinel ||
      v[a] === sentinel ||
      (tx > 0 && (u[b] === sentinel || v[b] === sentinel)) ||
      (ty > 0 &&
        (u[c] === sentinel ||
          v[c] === sentinel ||
          (tx > 0 && (u[d] === sentinel || v[d] === sentinel)))))
  ) {
    result.u = NaN;
    result.v = NaN;
    return result;
  }
  result.u = interpolateCell(u, at);
  result.v = interpolateCell(v, at);
  return result;
}

/** Clip a spawn range to a field box; `null` when they do not overlap. */
export function intersectBounds(bounds, bbox) {
  if (!bbox) return bounds;
  const degree = Math.PI / 180;
  let west = bbox.lonMin;
  let east = bbox.lonMax;
  if (east < west) east += 360;
  // Shift the box by whole turns onto the view's unwrapped frame.
  while (east < bounds.west) {
    west += 360;
    east += 360;
  }
  while (west > bounds.east) {
    west -= 360;
    east -= 360;
  }
  const outWest = Math.max(bounds.west, west);
  const outEast = Math.min(bounds.east, east);
  const sinSouth = Math.max(bounds.sinSouth, Math.sin(bbox.latMin * degree));
  const sinNorth = Math.min(bounds.sinNorth, Math.sin(bbox.latMax * degree));
  if (!(outEast > outWest) || !(sinNorth > sinSouth)) return null;
  return { west: outWest, east: outEast, sinSouth, sinNorth };
}

/** Return metres represented by one longitude degree at a latitude. */
export function metersPerDegreeLon(lat) {
  return 111320 * Math.cos((lat * Math.PI) / 180);
}

/** Calculate wind magnitude. */
export function windSpeed(u, v) {
  return hypot2(u, v);
}

/** Advance a particle by a wind vector, mutating and returning it. */
export function advectParticle(
  particle,
  wind,
  dtSeconds,
  { speedScale = 1 } = {},
) {
  particle.lon = wrapLongitude(
    particle.lon +
      (wind.u * dtSeconds * speedScale) / metersPerDegreeLon(particle.lat),
  );
  particle.lat = Math.max(
    -89,
    Math.min(89, particle.lat + (wind.v * dtSeconds * speedScale) / 111320),
  );
  return particle;
}
