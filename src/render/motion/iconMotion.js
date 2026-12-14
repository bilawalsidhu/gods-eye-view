/**
 * @module render/motion/iconMotion
 * @description Where an icon item is drawn at a time, and the course it is
 * drawn with, from its contract `motion` segment and `courseGlide` (see
 * `MotionSegment` and `CourseGlide` in `render/contract/draw.d.ts`). The app
 * reads a moving icon back with it (to follow it, label it, judge a pick or
 * its horizon) instead of asking the renderer; the renderer evaluates its
 * segments with it on the CPU, and the Cesium port's GPU icons draw the
 * same path (`data/iconSegment.js` packs it, the shader evaluates it).
 *
 * Times are epoch ms on the set's motion clock, as numbers or in a kept
 * `MotionClock`. Plain numbers and `{x, y, z}` objects only: no renderer is
 * imported.
 *
 * Choices the contract leaves open, as the default renderer takes them:
 * - A `lerp` whose `t1` is not after `t0` runs from `from` to `to` over the
 *   1 ms after `t0` (the default renderer's GPU icons widen its span so).
 * - Turn rates under 1e-4 rad/s fly straight.
 * - A segment's course is its own (`hold.courseDeg`, `lerp.course0Deg`, the
 *   arc's track), else the item's `course`, else north.
 * - A glide turns the shorter way from `fromCourseDeg` onto the segment's
 *   course at `rateDps`, then follows it; a rate of 0 or less holds
 *   `fromCourseDeg` for the whole segment.
 */
import { WGS84, fromDegreesInto } from '../../geo/ellipsoid.js';
import { EPSILON14, norm180, norm360 } from '../../geo/vector.js';

export { norm180, norm360 };

/** Turn rates under this (rad/s) fly straight. */
export const STRAIGHT_BELOW_RAD_PER_S = 1e-4;
/** How long (ms) a `lerp` with no span takes to step to `to`. */
export const LERP_STEP_MS = 1;

const DEG = Math.PI / 180;

/** A lerp's elapsed fraction at `t`, 0..1 (as `motionPositionAt` writes it out). */
function lerpFraction(segment, t) {
  const span = Math.max(segment.t1 - segment.t0, LERP_STEP_MS);
  return Math.min(1, Math.max(0, (t - segment.t0) / span));
}

/** An arc's elapsed seconds at `t`, clamped to `[minDtS, maxDtS]` (as `motionPositionAt` writes it out). */
function arcSeconds(segment, t) {
  return Math.min(
    segment.maxDtS,
    Math.max(segment.minDtS, (t - segment.t0) / 1000),
  );
}

/** An arc's turn rate, rad/s: 0 under the straight threshold (as `motionPositionAt` writes it out). */
function arcOmega(segment) {
  const omega = (segment.turnRateDps || 0) * DEG;
  return Math.abs(omega) < STRAIGHT_BELOW_RAD_PER_S ? 0 : omega;
}

/**
 * A time on a set's motion clock, kept and written in place: a reader that
 * works out a new time for each icon (where it will be a moment ahead) hands
 * it over in one of these, as a number worked out and passed to a call is
 * boxed into a new heap number each time.
 */
export class MotionClock {
  constructor(t = 0) {
    /**
     * Epoch ms on the set's motion clock: always a number (0 when made
     * with none, NaN for a time that is not one).
     * One other value written here makes every clock hold its time boxed.
     */
    this.t = +t;
  }
}

const positionClock = new MotionClock();

/**
 * Where `segment` puts an icon at `t`, ECEF.
 *
 * Read every frame for every moving contact (labels, brackets, picks), so it
 * allocates nothing when given `result`: the point is written into it, and
 * the arc's east-north-up axes are worked out in scalars, bit for bit
 * `eastNorthUp` (geo/frames.js).
 * @param {import('../contract/draw').MotionSegment|undefined} segment
 * @param {import('../contract/common').Position} pos The item's own
 *   position (a `hold`'s, or with no segment).
 * @param {number} t Epoch ms on the set's motion clock.
 * @param {{x: number, y: number, z: number}} [result] Written and returned
 *   when given; a new object otherwise.
 * @returns {{x: number, y: number, z: number}}
 */
export function motionPosition(segment, pos, t, result) {
  // Always a number: one other value written to a clock's time makes every
  // clock hold its time boxed (V8 widens the field for the shape).
  positionClock.t = +t;
  return motionPositionAt(segment, pos, positionClock, result);
}

/**
 * `motionPosition` at `clock.t`.
 * @param {import('../contract/draw').MotionSegment|undefined} segment
 * @param {import('../contract/common').Position} pos
 * @param {MotionClock} clock
 * @param {{x: number, y: number, z: number}} [result]
 * @returns {{x: number, y: number, z: number}}
 */
export function motionPositionAt(segment, pos, clock, result) {
  const t = clock.t;
  const out = result || { x: 0, y: 0, z: 0 };
  switch (segment?.kind) {
    // The helpers' maths (lerpFraction, arcSeconds, arcOmega, sinc,
    // equalsEpsilon) is written out here, in their order of operations: a
    // number passed to or returned from a call the optimizer does not inline
    // is boxed into a new heap number, and this is read per icon per frame.
    // A change to the helpers (which the course functions use) is made here
    // too.
    case 'lerp': {
      const t0 = segment.t0;
      const span = Math.max(segment.t1 - t0, LERP_STEP_MS);
      const f = Math.min(1, Math.max(0, (t - t0) / span));
      const { from, to } = segment;
      out.x = from.x + (to.x - from.x) * f;
      out.y = from.y + (to.y - from.y) * f;
      out.z = from.z + (to.z - from.z) * f;
      return out;
    }
    case 'arc': {
      const dt = Math.min(
        segment.maxDtS,
        Math.max(segment.minDtS, (t - segment.t0) / 1000),
      );
      let omega = (segment.turnRateDps || 0) * DEG;
      if (Math.abs(omega) < STRAIGHT_BELOW_RAD_PER_S) omega = 0;
      // cos a − cos(a+b) = 2 sin(b/2) sin(a+b/2): the same path straight or
      // turning, with no cancellation.
      const half = omega * dt * 0.5;
      const sincHalf =
        Math.abs(half) < 1e-4 ? 1 - (half * half) / 6 : Math.sin(half) / half;
      const reach = (segment.speedMps || 0) * dt * sincHalf;
      const heading = (segment.trackDeg || 0) * DEG + half;
      const e = reach * Math.sin(heading);
      const n = reach * Math.cos(heading);
      const u = (segment.climbMps || 0) * dt;
      const fix = segment.fix;
      const fx = fix.x;
      const fy = fix.y;
      const fz = fix.z;
      let ex, ey, ez, nx, ny, nz, ux, uy, uz;
      if (Math.abs(fx - 0) <= EPSILON14 && Math.abs(fy - 0) <= EPSILON14) {
        // At a pole: east is +y, north points away from the pole.
        const sign = Math.sign(fz) || 1;
        ex = 0;
        ey = 1;
        ez = 0;
        nx = -sign;
        ny = 0;
        nz = 0;
        ux = 0;
        uy = 0;
        uz = sign;
      } else {
        const o = WGS84.oneOverRadiiSquared;
        const gx = fx * o.x;
        const gy = fy * o.y;
        const gz = fz * o.z;
        const gm = Math.sqrt(gx * gx + gy * gy + gz * gz);
        ux = gx / gm;
        uy = gy / gm;
        uz = gz / gm;
        const ax = -fy;
        const ay = fx;
        const am = Math.sqrt(ax * ax + ay * ay + 0 * 0);
        ex = ax / am;
        ey = ay / am;
        ez = 0 / am;
        nx = uy * ez - uz * ey;
        ny = uz * ex - ux * ez;
        nz = ux * ey - uy * ex;
      }
      out.x = fx + ex * e + nx * n + ux * u;
      out.y = fy + ey * e + ny * n + uy * u;
      out.z = fz + ez * e + nz * n + uz * u;
      return out;
    }
    case 'hold':
    case undefined:
      if ('lon' in pos && 'lat' in pos)
        return fromDegreesInto(pos.lon, pos.lat, pos.height ?? 0, out);
      out.x = pos.x;
      out.y = pos.y;
      out.z = pos.z;
      return out;
    default:
      throw new Error(`unknown motion segment ${segment.kind}`);
  }
}

const STILL = 0;
const LERP = 1;
const ARC = 2;
const STILL_AS_GIVEN = 3;
// Anything else (a point that is not numbers, an unknown kind): read
// through `motionPositionAt` itself, as it always was.
const AS_EVALUATED = 4;
const isNumberPoint = (p) =>
  typeof p?.x === 'number' &&
  typeof p.y === 'number' &&
  typeof p.z === 'number';
const pathScratch = { x: 0, y: 0, z: 0 };

/**
 * One icon's motion, kept in a shape of its own for reading every frame:
 * its segment's numbers (and its own position) copied in once, with what
 * does not change with time (a lerp's span and leg, an arc's turn rate and
 * east-north-up axes) worked out then. `at` gives bit for bit what
 * `motionPositionAt` gives for the segment and position it was filled from.
 *
 * Segments are built in several places, each a literal of its own shape, and
 * their points come as `{x, y, z}` literals, `Vec3`s or Cartesians: read
 * straight from them, a line of the evaluator sees many shapes, which boxes
 * every number it reads. Read from here, every line sees this one class.
 */
export class MotionPath {
  constructor() {
    // What it was filled from (`fill`), by identity.
    this.segment = null;
    this.pos = null;
    this.filled = false;
    this.kind = STILL;
    // A lerp: its start time, span, start point and leg.
    this.t0 = 0;
    this.span = 1;
    this.fromX = 0;
    this.fromY = 0;
    this.fromZ = 0;
    this.legX = 0;
    this.legY = 0;
    this.legZ = 0;
    // An arc: its clamp, turn rate, speed, start heading, climb, fix and the
    // fix's east, north and up axes.
    this.minDtS = 0;
    this.maxDtS = 0;
    this.omega = 0;
    this.speed = 0;
    this.heading0 = 0;
    this.climb = 0;
    this.fixX = 0;
    this.fixY = 0;
    this.fixZ = 0;
    this.ex = 0;
    this.ey = 0;
    this.ez = 0;
    this.nx = 0;
    this.ny = 0;
    this.nz = 0;
    this.ux = 0;
    this.uy = 0;
    this.uz = 0;
    // Standing still: where.
    this.stillX = 0;
    this.stillY = 0;
    this.stillZ = 0;
  }

  /**
   * Copy in `segment` (undefined: none) and the item's own `pos`. Numbers
   * are stored as numbers (`+v`), which each reads as the evaluator's
   * arithmetic would.
   * @param {import('../contract/draw').MotionSegment|undefined} segment
   * @param {import('../contract/common').Position} pos
   */
  fill(segment, pos) {
    // Filled only once the copy is whole: a fill that throws leaves it to
    // be filled again on the next read.
    this.filled = false;
    this.copy(segment, pos);
    this.segment = segment;
    this.pos = pos;
    this.filled = true;
  }

  /** `fill`'s copy (see there). */
  copy(segment, pos) {
    switch (segment?.kind) {
      case 'lerp': {
        if (!isNumberPoint(segment.from) || !isNumberPoint(segment.to)) {
          this.kind = AS_EVALUATED;
          return;
        }
        this.kind = LERP;
        const t0 = +segment.t0;
        this.t0 = t0;
        this.span = Math.max(segment.t1 - t0, LERP_STEP_MS);
        const { from, to } = segment;
        this.fromX = +from.x;
        this.fromY = +from.y;
        this.fromZ = +from.z;
        this.legX = to.x - from.x;
        this.legY = to.y - from.y;
        this.legZ = to.z - from.z;
        return;
      }
      case 'arc': {
        if (!isNumberPoint(segment.fix)) {
          this.kind = AS_EVALUATED;
          return;
        }
        this.kind = ARC;
        this.t0 = +segment.t0;
        this.minDtS = +segment.minDtS;
        this.maxDtS = +segment.maxDtS;
        let omega = (segment.turnRateDps || 0) * DEG;
        if (Math.abs(omega) < STRAIGHT_BELOW_RAD_PER_S) omega = 0;
        this.omega = omega;
        this.speed = +(segment.speedMps || 0);
        this.heading0 = (segment.trackDeg || 0) * DEG;
        this.climb = +(segment.climbMps || 0);
        const fix = segment.fix;
        const fx = +fix.x;
        const fy = +fix.y;
        const fz = +fix.z;
        this.fixX = fx;
        this.fixY = fy;
        this.fixZ = fz;
        if (Math.abs(fx - 0) <= EPSILON14 && Math.abs(fy - 0) <= EPSILON14) {
          // At a pole: east is +y, north points away from the pole.
          const sign = Math.sign(fz) || 1;
          this.ex = 0;
          this.ey = 1;
          this.ez = 0;
          this.nx = -sign;
          this.ny = 0;
          this.nz = 0;
          this.ux = 0;
          this.uy = 0;
          this.uz = sign;
        } else {
          const o = WGS84.oneOverRadiiSquared;
          const gx = fx * o.x;
          const gy = fy * o.y;
          const gz = fz * o.z;
          const gm = Math.sqrt(gx * gx + gy * gy + gz * gz);
          const ux = gx / gm;
          const uy = gy / gm;
          const uz = gz / gm;
          const ax = -fy;
          const ay = fx;
          const am = Math.sqrt(ax * ax + ay * ay + 0 * 0);
          const ex = ax / am;
          const ey = ay / am;
          const ez = 0 / am;
          this.ex = ex;
          this.ey = ey;
          this.ez = ez;
          this.nx = uy * ez - uz * ey;
          this.ny = uz * ex - ux * ez;
          this.nz = ux * ey - uy * ex;
          this.ux = ux;
          this.uy = uy;
          this.uz = uz;
        }
        return;
      }
      case 'hold':
      case undefined:
        if ('lon' in pos && 'lat' in pos) {
          fromDegreesInto(pos.lon, pos.lat, pos.height ?? 0, pathScratch);
          this.kind = STILL;
          this.stillX = pathScratch.x;
          this.stillY = pathScratch.y;
          this.stillZ = pathScratch.z;
        } else if (
          typeof pos.x === 'number' &&
          typeof pos.y === 'number' &&
          typeof pos.z === 'number'
        ) {
          this.kind = STILL;
          this.stillX = pos.x;
          this.stillY = pos.y;
          this.stillZ = pos.z;
        } else {
          // Not numbers: given back as they are, as the evaluator does.
          this.kind = STILL_AS_GIVEN;
        }
        return;
      default:
        this.kind = AS_EVALUATED;
    }
  }

  /**
   * Where the icon is at `clock.t`, into `result` (a new object without).
   * @param {MotionClock} clock
   * @param {{x: number, y: number, z: number}} [result]
   */
  at(clock, result) {
    const t = clock.t;
    const out = result || { x: 0, y: 0, z: 0 };
    switch (this.kind) {
      case LERP: {
        const f = Math.min(1, Math.max(0, (t - this.t0) / this.span));
        out.x = this.fromX + this.legX * f;
        out.y = this.fromY + this.legY * f;
        out.z = this.fromZ + this.legZ * f;
        return out;
      }
      case ARC: {
        const dt = Math.min(
          this.maxDtS,
          Math.max(this.minDtS, (t - this.t0) / 1000),
        );
        const half = this.omega * dt * 0.5;
        const sincHalf =
          Math.abs(half) < 1e-4 ? 1 - (half * half) / 6 : Math.sin(half) / half;
        const reach = this.speed * dt * sincHalf;
        const heading = this.heading0 + half;
        const e = reach * Math.sin(heading);
        const n = reach * Math.cos(heading);
        const u = this.climb * dt;
        out.x = this.fixX + this.ex * e + this.nx * n + this.ux * u;
        out.y = this.fixY + this.ey * e + this.ny * n + this.uy * u;
        out.z = this.fixZ + this.ez * e + this.nz * n + this.uz * u;
        return out;
      }
      case STILL:
        out.x = this.stillX;
        out.y = this.stillY;
        out.z = this.stillZ;
        return out;
      case STILL_AS_GIVEN:
        out.x = this.pos.x;
        out.y = this.pos.y;
        out.z = this.pos.z;
        return out;
      default:
        return motionPositionAt(this.segment, this.pos, clock, result);
    }
  }
}

/**
 * The segment's own course at `t`, unwrapped (before any glide), from its
 * start course in [0, 360).
 */
function segmentCourseAt(segment, course, t) {
  switch (segment?.kind) {
    case 'lerp':
      return (
        norm360(segment.course0Deg ?? course ?? 0) +
        (segment.courseSlopeDeg || 0) * lerpFraction(segment, t)
      );
    case 'arc':
      return (
        norm360(segment.trackDeg || 0) +
        (arcOmega(segment) / DEG) * arcSeconds(segment, t)
      );
    case 'hold':
      return norm360(segment.courseDeg ?? course ?? 0);
    default:
      return norm360(course ?? 0);
  }
}

/**
 * How far (degrees, (-180, 180]) a glide starts from its segment's course at
 * the glide's start: its sign is the way it turns. A renderer packing the
 * glide writes this offset, so an exact half turn goes the way the app reads.
 * @param {import('../contract/draw').MotionSegment|undefined} segment
 * @param {number|undefined} course The item's own `course`.
 * @param {import('../contract/draw').CourseGlide} glide
 */
export function glideOffset(segment, course, glide) {
  return norm180(
    glide.fromCourseDeg - segmentCourseAt(segment, course, glide.t0),
  );
}

/**
 * The course an icon is drawn with at `t`, degrees clockwise from north in
 * [0, 360): its segment's, eased by `glide` when it has one.
 * @param {import('../contract/draw').MotionSegment|undefined} segment
 * @param {number|undefined} course The item's own `course`.
 * @param {number} t Epoch ms on the set's motion clock.
 * @param {import('../contract/draw').CourseGlide} [glide]
 * @returns {number}
 */
export function motionCourse(segment, course, t, glide) {
  const target = segmentCourseAt(segment, course, t);
  if (!glide) return norm360(target);
  const start = segmentCourseAt(segment, course, glide.t0);
  const offset = glideOffset(segment, course, glide);
  // Held: the course at the glide's start, whatever the segment does.
  if (!(glide.rateDps > 0)) return norm360(start + offset);
  if (offset === 0) return norm360(target);
  // Turning toward the segment's (unwrapped, maybe turning) course at the
  // rate until it reaches it, then following it.
  const toward = -Math.sign(offset);
  const turned = glide.rateDps * (Math.max(0, t - glide.t0) / 1000);
  const gap = toward * (target - start - offset);
  return norm360(turned < gap ? start + offset + toward * turned : target);
}

/**
 * Where an icon item is drawn at `t`: along its `motion`, else at its `pos`.
 * Pass the item without `motion` for a renderer without `motionSegments`.
 * @param {{pos: object, motion?: object}} item
 * @param {number} t Epoch ms on the set's motion clock.
 * @param {{x: number, y: number, z: number}} [result] Written and returned
 *   when given (see `motionPosition`).
 */
export function iconPosition(item, t, result) {
  return motionPosition(item.motion, item.pos, t, result);
}

/**
 * The course an icon item is drawn with at `t` (for `rotationMode:
 * 'course'`): its motion's, eased by its `courseGlide`. Pass the item without
 * them for a renderer without `motionSegments` or `courseGlide`.
 * @param {{course?: number, motion?: object, courseGlide?: object}} item
 * @param {number} t Epoch ms on the set's motion clock.
 */
export function iconCourse(item, t) {
  return motionCourse(item.motion, item.course, t, item.courseGlide);
}

/**
 * Until when (epoch ms) an item's drawn position or course may still
 * change: -Infinity for one that holds still, Infinity for none that ends.
 * @param {{motion?: object, courseGlide?: object}} item
 */
export function motionEndsAt(item) {
  const motion = item.motion;
  let end = -Infinity;
  if (motion?.kind === 'lerp')
    end = Math.max(motion.t1, motion.t0 + LERP_STEP_MS);
  else if (motion?.kind === 'arc') end = motion.t0 + motion.maxDtS * 1000;
  const glide = item.courseGlide;
  // Turning at most half a turn at its rate.
  if (glide?.rateDps > 0)
    end = Math.max(end, glide.t0 + (180 / glide.rateDps) * 1000);
  return end;
}
