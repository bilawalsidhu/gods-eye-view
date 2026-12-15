/**
 * @module geo/horizon
 * @description Whether a point is beyond the WGS84 ellipsoid's horizon from
 * an eye, by the default renderer's own test (`EllipsoidalOccluder`), so
 * code that culls by it agrees with what the renderer culls.
 */
import { WGS84 } from './ellipsoid.js';
import { hypot3 } from './vector.js';

/**
 * A horizon test from `eye` (ECEF): `isPointVisible(p)` is false for a
 * point the ellipsoid hides from it. `ellipsoid` (from `ellipsoidOf`) puts
 * the horizon on another surface, as the occluder takes one.
 */
export function horizonFrom(eye, ellipsoid) {
  // Anything but an ellipsoid (a map index, say) means WGS84.
  const o = (ellipsoid?.oneOverRadii ? ellipsoid : WGS84).oneOverRadii;
  const cx = eye.x * o.x;
  const cy = eye.y * o.y;
  const cz = eye.z * o.z;
  const limbSquared = cx * cx + cy * cy + cz * cz - 1;
  return {
    isPointVisible(p) {
      const tx = p.x * o.x - cx;
      const ty = p.y * o.y - cy;
      const tz = p.z * o.z - cz;
      const along = -(tx * cx + ty * cy + tz * cz);
      // Inside the ellipsoid the plane through the eye culls instead.
      const occluded =
        limbSquared < 0
          ? along > 0
          : along > limbSquared &&
            (along * along) / (tx * tx + ty * ty + tz * tz) > limbSquared;
      return !occluded;
    },
  };
}

/** How many numbers a horizon is told in (`horizonNumbersInto`). */
export const HORIZON_NUMBERS = 7;

/**
 * `horizonFrom(eye, ellipsoid)` as numbers written into `out[0..6]`: the
 * ellipsoid's inverse radii, the eye scaled by them, and that scaled eye's
 * squared length less one (the limb). `pointVisibleByNumbers` tests a point
 * against them with the same sums in the same order, so a test made where
 * there is no renderer (a worker) agrees with the renderer's.
 * @param {{x: number, y: number, z: number}} eye ECEF.
 * @param {Float64Array} out
 * @param {object} [ellipsoid]
 * @returns {Float64Array} `out`.
 */
export function horizonNumbersInto(eye, out, ellipsoid) {
  const o = (ellipsoid?.oneOverRadii ? ellipsoid : WGS84).oneOverRadii;
  out[0] = o.x;
  out[1] = o.y;
  out[2] = o.z;
  out[3] = eye.x * o.x;
  out[4] = eye.y * o.y;
  out[5] = eye.z * o.z;
  out[6] = out[3] * out[3] + out[4] * out[4] + out[5] * out[5] - 1;
  return out;
}

/**
 * Whether the point `(x, y, z)` (ECEF) is on this side of the horizon told
 * by `h` (`horizonNumbersInto`, or a query port's `horizonNumbers`).
 * @param {Float64Array} h
 */
export function pointVisibleByNumbers(h, x, y, z) {
  const tx = x * h[0] - h[3];
  const ty = y * h[1] - h[4];
  const tz = z * h[2] - h[5];
  const dot = -(tx * h[3] + ty * h[4] + tz * h[5]);
  const limb = h[6];
  return !(limb < 0
    ? dot > 0
    : dot > limb && (dot * dot) / (tx * tx + ty * ty + tz * tz) > limb);
}

/**
 * How high above the ellipsoid a point near sea level is judged, at least,
 * by a horizon test that lifts it: sea level sits at the geoid, below the
 * ellipsoid across much of the ocean, and would read as past the limb.
 */
export const HORIZON_LIFT_M = 12;

/**
 * `p` (ECEF) raised along its geocentric direction to at least `minHeightM`
 * above the ellipsoid, the point a lifted horizon test judges (as the default
 * renderer's GPU icons compute it).
 */
export function liftedForHorizon(p, minHeightM = HORIZON_LIFT_M) {
  const o = WGS84.oneOverRadii;
  const radius = hypot3(p.x, p.y, p.z);
  const scaled = hypot3(p.x * o.x, p.y * o.y, p.z * o.z);
  const height = radius * (1 - 1 / scaled);
  const k = Math.max(0, minHeightM - height) / radius;
  return { x: p.x + p.x * k, y: p.y + p.y * k, z: p.z + p.z * k };
}

/**
 * `liftedForHorizon` written into `out`, allocating nothing, for tests run
 * per contact per frame. Lengths are square roots of sums rather than
 * `Math.hypot`, which allocates per call; at Earth's scale the two differ
 * by at most a unit in the last place.
 * @template {{x: number, y: number, z: number}} T
 * @param {{x: number, y: number, z: number}} p ECEF.
 * @param {T} out
 * @param {number} [minHeightM]
 * @returns {T}
 */
export function liftedForHorizonInto(p, out, minHeightM = HORIZON_LIFT_M) {
  const o = WGS84.oneOverRadii;
  const px = p.x;
  const py = p.y;
  const pz = p.z;
  const radius = Math.sqrt(px * px + py * py + pz * pz);
  const sx = px * o.x;
  const sy = py * o.y;
  const sz = pz * o.z;
  const scaled = Math.sqrt(sx * sx + sy * sy + sz * sz);
  const height = radius * (1 - 1 / scaled);
  const k = Math.max(0, minHeightM - height) / radius;
  out.x = px + px * k;
  out.y = py + py * k;
  out.z = pz + pz * k;
  return out;
}
