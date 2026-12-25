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
 * @param {{x: number, y: number, z: number}} eye
 * @param {object} [ellipsoid]
 * @returns {{isPointVisible: (p: {x: number, y: number, z: number}) => boolean}}
 */
export function horizonFrom(eye, ellipsoid) {
  // Anything but an ellipsoid (a map index, say) means WGS84.
  const o = (ellipsoid?.oneOverRadii ? ellipsoid : WGS84).oneOverRadii;
  const cx = eye.x * o.x;
  const cy = eye.y * o.y;
  const cz = eye.z * o.z;
  const limbSquared = cx * cx + cy * cy + cz * cz - 1;
  // Its numbers in the closure: the cheapest test to make, one a caller may
  // make for each point, and it boxes nothing a point.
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

/**
 * `horizonFrom(eye, ellipsoid)` written into `out`, a horizon test kept by
 * the caller (made with `new Horizon()`), making nothing:
 * for passes that test from the eye on every frame. `out` tests from this
 * eye until the next call.
 * @param {Horizon} out
 * @param {{x: number, y: number, z: number}} eye
 * @param {object} [ellipsoid]
 * @returns {Horizon} `out`
 */
export function horizonInto(out, eye, ellipsoid) {
  return out.from(eye, ellipsoid);
}

/** A horizon test kept by its caller and made again from each eye ({@link horizonInto}). */
export class Horizon {
  constructor() {
    // The ellipsoid's inverse radii, the eye scaled by them, and the limb:
    // numbers in a typed array, read where they are used, so a test boxes
    // nothing per point.
    const at = new Float64Array(HORIZON_FIELDS);
    /** @private */
    this.at = at;
    /**
     * Whether `p` (ECEF) is in front of the horizon from the eye. A function
     * of the horizon's own, so it can be read off it and called alone.
     * @param {{x: number, y: number, z: number}} p
     * @returns {boolean}
     */
    this.isPointVisible = (p) => {
      const cx = at[EYE_X];
      const cy = at[EYE_Y];
      const cz = at[EYE_Z];
      const limbSquared = at[LIMB];
      const tx = p.x * at[OVER_X] - cx;
      const ty = p.y * at[OVER_Y] - cy;
      const tz = p.z * at[OVER_Z] - cz;
      const along = -(tx * cx + ty * cy + tz * cz);
      // Inside the ellipsoid the plane through the eye culls instead.
      const occluded =
        limbSquared < 0
          ? along > 0
          : along > limbSquared &&
            (along * along) / (tx * tx + ty * ty + tz * tz) > limbSquared;
      return !occluded;
    };
  }

  /**
   * Test from `eye` (ECEF) over `ellipsoid` (else WGS84) from now on.
   * @param {{x: number, y: number, z: number}} eye
   * @param {object} [ellipsoid]
   * @returns {this}
   */
  from(eye, ellipsoid) {
    // Anything but an ellipsoid (a map index, say) means WGS84.
    const o = (ellipsoid?.oneOverRadii ? ellipsoid : WGS84).oneOverRadii;
    const at = this.at;
    const cx = eye.x * o.x;
    const cy = eye.y * o.y;
    const cz = eye.z * o.z;
    at[OVER_X] = o.x;
    at[OVER_Y] = o.y;
    at[OVER_Z] = o.z;
    at[EYE_X] = cx;
    at[EYE_Y] = cy;
    at[EYE_Z] = cz;
    at[LIMB] = cx * cx + cy * cy + cz * cz - 1;
    return this;
  }
}

// Where a `Horizon` keeps each of its numbers.
const OVER_X = 0;
const OVER_Y = 1;
const OVER_Z = 2;
const EYE_X = 3;
const EYE_Y = 4;
const EYE_Z = 5;
const LIMB = 6;
const HORIZON_FIELDS = 7;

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
