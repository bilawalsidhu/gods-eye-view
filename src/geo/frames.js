/**
 * @module geo/frames
 * @description Rigid frames (unit axes and an origin, local to ECEF), the
 * east-north-up frame at a point, rotation about an axis, and the offset a
 * heading, pitch and range puts an eye at.
 */
import { geodeticSurfaceNormalInto } from './ellipsoid.js';
import {
  add,
  clamp,
  copyInto,
  cross,
  dot,
  EPSILON14,
  equalsEpsilon,
  hypot2,
  negate,
  PI_OVER_TWO,
  scale,
  sub,
  vec,
  zeroToTwoPi,
} from './vector.js';

/**
 * A rigid frame: unit axes `x`, `y`, `z` (columns) and an `origin`, mapping
 * local coordinates to ECEF.
 * @typedef {{x: object, y: object, z: object, origin: object}} Frame
 */

export const IDENTITY = Object.freeze({
  x: Object.freeze(vec(1, 0, 0)),
  y: Object.freeze(vec(0, 1, 0)),
  z: Object.freeze(vec(0, 0, 1)),
  origin: Object.freeze(vec(0, 0, 0)),
});

export const isIdentity = (frame) =>
  frame === IDENTITY ||
  (frame.x.x === 1 &&
    frame.y.y === 1 &&
    frame.z.z === 1 &&
    frame.x.y === 0 &&
    frame.x.z === 0 &&
    frame.y.x === 0 &&
    frame.y.z === 0 &&
    frame.z.x === 0 &&
    frame.z.y === 0 &&
    frame.origin.x === 0 &&
    frame.origin.y === 0 &&
    frame.origin.z === 0);

/** East-north-up at `origin`. */
export function eastNorthUp(origin) {
  return eastNorthUpInto(origin, {
    x: vec(),
    y: vec(),
    z: vec(),
    origin: vec(),
  });
}

/** Write the local basis into an existing frame for a per-contact render sweep. */
export function eastNorthUpInto(origin, out) {
  const { x: east, y: north, z: up } = out;
  copyInto(origin, out.origin);
  east.z = 0;
  if (
    equalsEpsilon(origin.x, 0, EPSILON14) &&
    equalsEpsilon(origin.y, 0, EPSILON14)
  ) {
    const sign = Math.sign(origin.z) || 1;
    east.x = north.y = north.z = up.x = up.y = 0;
    east.y = 1;
    north.x = -sign;
    up.z = sign;
  } else {
    geodeticSurfaceNormalInto(origin, up);
    const horizontal = Math.sqrt(origin.y * origin.y + origin.x * origin.x);
    east.x = -origin.y / horizontal;
    east.y = origin.x / horizontal;
    north.x = -up.z * east.y;
    north.y = up.z * east.x;
    north.z = up.x * east.y - up.y * east.x;
  }
  return out;
}

export const frameVector = (frame, v) =>
  vec(
    frame.x.x * v.x + frame.y.x * v.y + frame.z.x * v.z,
    frame.x.y * v.x + frame.y.y * v.y + frame.z.y * v.z,
    frame.x.z * v.x + frame.y.z * v.y + frame.z.z * v.z,
  );
export const framePoint = (frame, p) =>
  add(frameVector(frame, p), frame.origin);
export const inverseFrameVector = (frame, v) =>
  vec(dot(frame.x, v), dot(frame.y, v), dot(frame.z, v));
export const inverseFramePoint = (frame, p) =>
  inverseFrameVector(frame, sub(p, frame.origin));

/**
 * The heading, pitch and roll that turn the east-north-up frame at
 * `position` onto `direction` and `up`, exactly: straight down included,
 * where a renderer reading angles off a direction rounds the roll away.
 */
export function anglesAt(position, direction, up) {
  const enu = eastNorthUp(position);
  const d = inverseFrameVector(enu, direction);
  const u = inverseFrameVector(enu, up);
  // From both components: near straight down `asin` would lose precision.
  const pitch = Math.atan2(d.z, hypot2(d.x, d.y));
  // Straight up or down, any heading will do: the roll takes the rest.
  const a = Math.abs(d.x) + Math.abs(d.y) > 0 ? Math.atan2(d.y, d.x) : 0;
  const across = vec(-Math.sin(a), Math.cos(a), 0);
  const lifted = vec(
    Math.cos(a) * -Math.sin(pitch),
    Math.sin(a) * -Math.sin(pitch),
    Math.cos(pitch),
  );
  return {
    heading: Math.PI / 2 - a,
    pitch,
    roll: Math.atan2(-dot(u, across), dot(u, lifted)),
  };
}

/** Rotate `v` about unit `axis` by `angle` (right-handed). */
export function rotate(v, axis, angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const d = dot(axis, v);
  const k = cross(axis, v);
  return vec(
    v.x * c + k.x * s + axis.x * d * (1 - c),
    v.y * c + k.y * s + axis.y * d * (1 - c),
    v.z * c + k.z * s + axis.z * d * (1 - c),
  );
}

/**
 * The offset from a target a heading, pitch and range put the eye at, in
 * the target's east-north-up frame: heading clockwise from north, pitch
 * negative looking down (clamped to straight up or down), as `lookAt` takes
 * them.
 */
export function offsetFromHeadingPitchRange(heading, pitch, range) {
  const p = clamp(pitch, -PI_OVER_TWO, PI_OVER_TWO);
  const h = zeroToTwoPi(heading) - PI_OVER_TWO;
  const offset = rotate(
    rotate(vec(1, 0, 0), vec(0, 1, 0), -p),
    vec(0, 0, 1),
    -h,
  );
  return scale(negate(offset), range);
}

/**
 * The heading, pitch and roll that turn the east-north-up frame at `origin`
 * onto `axes`: three unit vectors in the Earth-fixed frame that are a
 * body's own x, y and z axes there (a right-handed set). The inverse of the
 * renderer's placing of a model by `{heading, pitch, roll}` at a position
 * (Cesium's `headingPitchRollToFixedFrame`): heading turns about down,
 * pitch about the turned east axis, roll about the body's own x. Radians.
 * @param {{x: number, y: number, z: number}} origin
 * @param {{x: {x: number, y: number, z: number},
 *   y: {x: number, y: number, z: number},
 *   z: {x: number, y: number, z: number}}} axes
 * @returns {{heading: number, pitch: number, roll: number}}
 */
export function headingPitchRollOfAxes(origin, axes) {
  const enu = eastNorthUp(origin);
  // M = ENUᵀ · [x y z]: the body's axes on the local east, north, up.
  const m00 = dot(enu.x, axes.x);
  const m10 = dot(enu.y, axes.x);
  const m20 = dot(enu.z, axes.x);
  const m21 = dot(enu.z, axes.y);
  const m22 = dot(enu.z, axes.z);
  // M = Rz(-heading) · Ry(-pitch) · Rx(roll).
  return {
    heading: -Math.atan2(m10, m00),
    pitch: Math.asin(Math.max(-1, Math.min(1, m20))),
    roll: Math.atan2(m21, m22),
  };
}
