/**
 * Contacts of a source far past the horizon, kept between collections.
 *
 * A collection leaves out a culling source's contacts past the horizon
 * (`setHorizonCulls`), and for that it reads where each one is: over a city,
 * nearly every contact of a layer that covers the world. One found well past
 * the horizon is still past it until the eye has gone a long way or it has
 * itself, so it is noted here and passed over until then.
 *
 * A contact is noted only when it is past the horizon of every eye within
 * `EYE_TURN` of this one, no higher than sees `EYE_TURN` further round the
 * globe, wherever its motion takes it within `CLOCK_MS` of this clock. The
 * notes are dropped when the eye, the clock, the ellipsoid or the source's
 * lift leaves that, and a contact's own when it is written (`rev`).
 *
 * Angles are at the globe's centre in the ellipsoid's scaled space, where it
 * is a unit sphere: a point `r` from the centre is hidden from an eye `R`
 * from it when more than acos(1 / R) + acos(1 / r) apart (the second none
 * for a point inside the sphere).
 */
import {
  MOTION_ARC,
  MOTION_LERP,
  MOTION_POINT,
  MOTION_STRIDE,
  PARAM_HORIZON_LIFT_M,
} from './detectionSource.js';

/** How far the eye may turn about the globe, and see further (radians). */
const EYE_TURN = (2 * Math.PI) / 180;
/** How far the clock may go either way (ms). */
const CLOCK_MS = 10_000;
/** The furthest a contact may go in that time (m), and in clock seconds. */
const MOVE_M = 20_000;
const CLOCK_SPAN_S = (2 * CLOCK_MS) / 1000;
/** Over the angle `MOVE_M` spans at the least radius noted, and rounding. */
const SLACK = 0.02;
/** Contacts up to this high are noted, or the source's lift where higher. */
const TOP_M = 30_000;
/** The shortest radius an Earth ellipsoid has, less a little (m). */
const LEAST_RADIUS_M = 6_350_000;
/** The least scaled radius squared noted: about 160 km under the surface. */
const LEAST_R2 = 0.95;

// The state's numbers, in one array: a field holding numbers of more than
// one kind boxes each one written.
const INV_X = 0;
const INV_Y = 1;
const INV_Z = 2;
const EYE_X = 3;
const EYE_Y = 4;
const EYE_Z = 5;
const EYE_R2 = 6;
const EYE_R2_MOST = 7;
const CLOCK = 8;
const LIFT = 9;
const FAR_COS = 10;
const FAR_R2 = 11;
const STATE = 12;

const TURN_COS = Math.cos(EYE_TURN);

export class FarContacts {
  constructor() {
    this._n = new Float64Array(STATE);
    this._epoch = 0;
    /** The epoch each slot was noted in, and its `rev` then. */
    this._noted = new Uint32Array(0);
    this._rev = new Int32Array(0);
  }

  /**
   * Ready for a collection of `source` by the horizon `h` (the occluder's
   * `horizonInto`): the notes kept while they hold, dropped when not.
   * @param {import('./detectionSource.js').DetectionColumns} source
   * @param {Float64Array} h
   * @returns {boolean} Whether contacts can be noted from this eye.
   */
  begin(source, h) {
    const n = this._n;
    const x = h[3];
    const y = h[4];
    const z = h[5];
    const r2 = x * x + y * y + z * z;
    // On or in the ellipsoid (or not a number): no horizon to be past.
    if (!(r2 > 1)) return false;
    if (this._noted.length < source.capacity) {
      this._noted = new Uint32Array(source.capacity);
      this._rev = new Int32Array(source.capacity);
      this._epoch = 0;
    }
    const turn = x * n[EYE_X] + y * n[EYE_Y] + z * n[EYE_Z];
    if (
      this._epoch !== 0 &&
      h[0] === n[INV_X] &&
      h[1] === n[INV_Y] &&
      h[2] === n[INV_Z] &&
      source.params[PARAM_HORIZON_LIFT_M] === n[LIFT] &&
      Math.abs(source.clock - n[CLOCK]) <= CLOCK_MS &&
      r2 <= n[EYE_R2_MOST] &&
      turn > 0 &&
      turn * turn >= TURN_COS * TURN_COS * r2 * n[EYE_R2]
    )
      return true;
    const lift = source.params[PARAM_HORIZON_LIFT_M];
    const top = Math.max(TOP_M, lift > 0 ? lift : 0);
    const sees = Math.acos(1 / Math.sqrt(r2)) + EYE_TURN;
    const topR = 1 + top / LEAST_RADIUS_M;
    const reach = Math.acos(1 / (topR + MOVE_M / LEAST_RADIUS_M));
    const far = sees + EYE_TURN + reach + SLACK;
    // So high an eye that nothing is that far round from it.
    if (!(far < Math.PI)) return false;
    n[INV_X] = h[0];
    n[INV_Y] = h[1];
    n[INV_Z] = h[2];
    n[EYE_X] = x;
    n[EYE_Y] = y;
    n[EYE_Z] = z;
    n[EYE_R2] = r2;
    n[EYE_R2_MOST] =
      sees < Math.PI / 2 ? 1 / Math.cos(sees) ** 2 : Number.POSITIVE_INFINITY;
    n[CLOCK] = source.clock;
    n[LIFT] = lift;
    n[FAR_COS] = Math.cos(far);
    n[FAR_R2] = topR * topR;
    this._epoch = (this._epoch + 1) >>> 0;
    if (this._epoch === 0) {
      this._noted.fill(0);
      this._epoch = 1;
    }
    return true;
  }

  /** Whether the slot's contact is noted, and so past the horizon. */
  has(source, slot) {
    return (
      this._noted[slot] === this._epoch &&
      this._rev[slot] === source.rev[slot] &&
      !source.overridden(slot)
    );
  }

  /**
   * Note the slot's contact, just found past the horizon, if it is far
   * enough past it. `xyz` is where it is, not lifted: a lift keeps its
   * direction and takes it no higher than is noted, but would hide how near
   * the globe's centre it is, where a short way is a wide angle.
   */
  note(source, slot, xyz) {
    if (source.overridden(slot)) return;
    const n = this._n;
    const x = xyz[0] * n[INV_X];
    const y = xyz[1] * n[INV_Y];
    const z = xyz[2] * n[INV_Z];
    const r2 = x * x + y * y + z * z;
    if (!(r2 >= LEAST_R2 && r2 <= n[FAR_R2])) return;
    const dot = x * n[EYE_X] + y * n[EYE_Y] + z * n[EYE_Z];
    if (!(dot < n[FAR_COS] * Math.sqrt(r2 * n[EYE_R2]))) return;
    // How far its motion can take it while the notes hold.
    const m = source.motion;
    const o = slot * MOTION_STRIDE;
    const kind = source.kind[slot];
    if (kind === MOTION_LERP) {
      const dx = m[o + 3] - m[o];
      const dy = m[o + 4] - m[o + 1];
      const dz = m[o + 5] - m[o + 2];
      if (!(dx * dx + dy * dy + dz * dz <= MOVE_M * MOVE_M)) return;
    } else if (kind === MOTION_ARC) {
      const speed = Math.abs(m[o + 6] || 0) + Math.abs(m[o + 9] || 0);
      if (!(speed * CLOCK_SPAN_S <= MOVE_M)) return;
    } else if (kind !== MOTION_POINT) return;
    this._noted[slot] = this._epoch;
    this._rev[slot] = source.rev[slot];
  }
}
