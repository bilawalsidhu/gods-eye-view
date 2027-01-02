/**
 * Where a phone's back camera looks, from its motion sensors: pure maths for
 * the AR view (src/arView.js). Angles are degrees; vectors are in the local
 * east-north-up frame.
 */
import { rotate } from './geo/frames.js';
import {
  acosClamped,
  dot,
  norm180,
  toDegrees,
  toRadians,
  vec,
} from './geo/vector.js';

const UP = Object.freeze(vec(0, 0, 1));

/**
 * The long side of a phone's main camera, in video. Browsers do not say what
 * a camera's field of view is; main cameras are near 26 mm (69°), and video
 * stabilisation crops a little of that.
 */
export const CAMERA_LONG_SIDE_DEG = 65;

/**
 * The view through the back of the device, by the W3C orientation angles
 * (R = Rz(alpha) Rx(beta) Ry(gamma), device to east-north-up).
 * @param {{alpha: number, beta: number, gamma: number}} angles
 * @param {number} [screenAngle] `screen.orientation.angle`: how far the page
 *   is turned from the device's own upright.
 * @returns {{direction: {x: number, y: number, z: number}, up: {x: number, y: number, z: number}}}
 */
export function deviceLook({ alpha, beta, gamma }, screenAngle = 0) {
  const a = toRadians(alpha);
  const b = toRadians(beta);
  const g = toRadians(gamma);
  const s = toRadians(screenAngle);
  const [cA, sA, cB, sB] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b)];
  const [cG, sG, cS, sS] = [Math.cos(g), Math.sin(g), Math.cos(s), Math.sin(s)];
  // The device's right, top and front, as columns of R.
  const right = {
    x: cA * cG - sA * sB * sG,
    y: sA * cG + cA * sB * sG,
    z: -cB * sG,
  };
  const top = { x: -sA * cB, y: cA * cB, z: sB };
  return {
    direction: {
      x: -(cA * sG + sA * sB * cG),
      y: -(sA * sG - cA * sB * cG),
      z: -(cB * cG),
    },
    up: {
      x: sS * right.x + cS * top.x,
      y: sS * right.y + cS * top.y,
      z: sS * right.z + cS * top.z,
    },
  };
}

/**
 * How far clockwise iOS's `alpha`, which starts from wherever the phone was,
 * must be turned to count from north. `webkitCompassHeading` is the bearing
 * of the top of the phone, so it only tells while the top has a bearing: not
 * near upright, and past upright (looking at the sky) it points behind.
 * @param {{alpha: number, beta: number, gamma: number}} angles
 * @param {number} compassHeading Clockwise from north.
 * @returns {number|null} Degrees, −180 to 180; null when this pose cannot tell.
 */
export function compassOffset({ alpha, beta, gamma }, compassHeading) {
  if (!Number.isFinite(compassHeading) || compassHeading < 0) return null;
  if (Math.abs(beta) > 70 || Math.abs(gamma) > 45) return null;
  return norm180(compassHeading + alpha);
}

/** Turn a vector clockwise about up, as a compass bearing grows. */
export const turnClockwise = (v, degrees) => rotate(v, UP, -toRadians(degrees));

/**
 * The vertical field of view, in radians, that lines the globe up with a
 * video drawn over the same box with `object-fit: cover`.
 * @param {{width: number, height: number}} box
 * @param {{width: number, height: number}} video
 * @param {number} [longSideDeg] The camera's field of view on its long side.
 */
export function coverFov(box, video, longSideDeg = CAMERA_LONG_SIDE_DEG) {
  const scale = Math.max(box.width / video.width, box.height / video.height);
  const longTan = Math.tan(toRadians(longSideDeg) / 2);
  const pixelTan = longTan / (Math.max(video.width, video.height) / 2);
  return 2 * Math.atan((box.height / scale / 2) * pixelTan);
}

/** The angle between two unit vectors, degrees. */
export const angleBetween = (a, b) => toDegrees(acosClamped(dot(a, b)));
