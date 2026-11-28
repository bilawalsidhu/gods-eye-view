/**
 * @module render/webgpu/drawMath
 * @description Per-item math for drawing icons and points: what the Earth
 * hides, the contract's distance curves, and an icon's on-screen rotation.
 */

/** The WGS84 polar radius: a sphere the Earth surely contains. */
const INNER_RADIUS = 6356752.3142;

/**
 * Whether the Earth hides `p` from the eye `c` (both ECEF, metres): the
 * segment from the eye to the point crosses a sphere just inside the Earth.
 */
export function earthHides(c, p) {
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  const dz = p.z - c.z;
  const len2 = dx * dx + dy * dy + dz * dz;
  if (len2 === 0) return false;
  // Closest approach of the segment to the Earth's centre.
  const t = Math.max(0, Math.min(1, -(c.x * dx + c.y * dy + c.z * dz) / len2));
  const qx = c.x + dx * t;
  const qy = c.y + dy * t;
  const qz = c.z + dz * t;
  // Only an approach strictly before the point hides it.
  return t < 1 && qx * qx + qy * qy + qz * qz < INNER_RADIUS * INNER_RADIUS;
}

/** A `NearFar` curve at `distance`; `fallback` when there is none. */
export function nearFar(curve, distance, fallback = 1) {
  if (!curve) return fallback;
  const { near, nearValue, far, farValue } = curve;
  if (distance <= near) return nearValue;
  if (distance >= far) return farValue;
  return (
    nearValue + ((farValue - nearValue) * (distance - near)) / (far - near)
  );
}

/**
 * The on-screen angle (radians, counter-clockwise from screen up) of a
 * course (degrees clockwise from north) at ECEF `p`, for a view rotation
 * `m` (a column-major 4×4 whose upper 3×3 turns ECEF into view axes).
 * Orthographic: in perspective it matched the Cesium references less well.
 */
export function courseScreenAngle(p, courseDeg, m) {
  const r = Math.hypot(p.x, p.y, p.z) || 1;
  const lat = Math.asin(p.z / r);
  const lon = Math.atan2(p.y, p.x);
  const c = (courseDeg * Math.PI) / 180;
  // East and north at p (spherical), the course between them.
  const ex = -Math.sin(lon);
  const ey = Math.cos(lon);
  const nx = -Math.sin(lat) * Math.cos(lon);
  const ny = -Math.sin(lat) * Math.sin(lon);
  const nz = Math.cos(lat);
  const vx = Math.sin(c) * ex + Math.cos(c) * nx;
  const vy = Math.sin(c) * ey + Math.cos(c) * ny;
  const vz = Math.cos(c) * nz;
  // Into view axes (x right, y up).
  const sx = m[0] * vx + m[4] * vy + m[8] * vz;
  const sy = m[1] * vx + m[5] * vy + m[9] * vz;
  return Math.atan2(sy, sx) - Math.PI / 2;
}
