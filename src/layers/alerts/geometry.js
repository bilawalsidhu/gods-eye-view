const EARTH_RADIUS_KM = 6371.0088;
const RAD = Math.PI / 180;

/** Great-circle distance in kilometres between two {lat, lon} points. */
export function distanceKm(a, b) {
  const dLat = (b.lat - a.lat) * RAD;
  const dLon = (b.lon - a.lon) * RAD;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing in degrees (0-360, clockwise from north) from a to b. */
export function bearingDeg(a, b) {
  const dLon = (b.lon - a.lon) * RAD;
  const y = Math.sin(dLon) * Math.cos(b.lat * RAD);
  const x =
    Math.cos(a.lat * RAD) * Math.sin(b.lat * RAD) -
    Math.sin(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.cos(dLon);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

/** Smallest signed difference b - a between two headings, in (-180, 180]. */
export function headingDelta(a, b) {
  let delta = (b - a) % 360;
  if (delta > 180) delta -= 360;
  if (delta <= -180) delta += 360;
  return delta;
}

/** Whether a point lies inside a [lon, lat] ring (even-odd rule). */
export function ringContains(ring, point) {
  if (!Array.isArray(ring)) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (
      yi > point.lat !== yj > point.lat &&
      point.lon < ((xj - xi) * (point.lat - yi)) / (yj - yi) + xi
    )
      inside = !inside;
  }
  return inside;
}

/** [west, south, east, north] of a [lon, lat] ring. */
export function ringBounds(ring) {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const [lon, lat] of ring) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  return [west, south, east, north];
}

/**
 * Distance in kilometres from a point to the segment a-b, on a local flat
 * projection around the point. Accurate to well under a percent for the
 * kilometre-scale distances it is used for.
 */
export function distanceToSegmentKm(point, a, b) {
  const kx = 111.32 * Math.cos(point.lat * RAD);
  const ky = 110.574;
  const ax = (a.lon - point.lon) * kx;
  const ay = (a.lat - point.lat) * ky;
  const bx = (b.lon - point.lon) * kx;
  const by = (b.lat - point.lat) * ky;
  const dx = bx - ax;
  const dy = by - ay;
  const length2 = dx * dx + dy * dy;
  const t =
    length2 === 0
      ? 0
      : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length2));
  return Math.hypot(ax + t * dx, ay + t * dy);
}

export const validPoint = (value) =>
  Number.isFinite(value?.lat) &&
  Math.abs(value.lat) <= 90 &&
  Number.isFinite(value?.lon) &&
  Math.abs(value.lon) <= 180;
