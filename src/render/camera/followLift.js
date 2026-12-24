/**
 * @module render/camera/followLift
 * @description A follow's `followLift` (`camera.d.ts`), shared by the
 * renderers: from the eye the user orbits and zooms, which looks at the
 * target, the eye that shows the target above the canvas's middle.
 *
 * The view turns down, so the target rises on screen while the eye, its range
 * and the side it sees the target from stay the user's. Looking steeply down
 * there is no room to turn: past straight down the view's heading would read
 * the opposite way. What turning leaves, the eye makes up by moving down the
 * screen, square to its view.
 */
import { add, clamp, dot, magnitude, scale, sub } from '../../geo/index.js';

/** The view turns no nearer to straight down than this, radians. */
const STRAIGHT_DOWN_MARGIN = Math.PI / 180;
/**
 * The farthest the eye moves, by its distance from the Earth's centre: its
 * own straight down turns by as much, and the renderers still read a view's
 * heading from its up within 2.5 degrees of straight down.
 */
const MAX_MOVE = 0.04;

/**
 * @param {{position: object, direction: object, up: object, right: object}} eye
 *   The user's eye in the target's frame, whose origin is the target.
 * @param {object} options
 * @param {number} options.lift How far above the canvas's middle the target
 *   is shown, as a share of the canvas's height.
 * @param {number} options.fovy Vertical field of view, radians.
 * @param {{x: number, y: number, z: number}} options.earthCentre The Earth's
 *   centre in the target's frame.
 * @returns {{position: object, direction: object, up: object, right: object}}
 */
export function followLiftEye(eye, { lift, fovy, earthCentre }) {
  const rise = 2 * lift * Math.tan(fovy / 2);
  const toCentre = sub(earthCentre, eye.position);
  // The view's angle from straight down, on the side its up points to.
  const fromDown = Math.atan2(
    -dot(eye.up, toCentre),
    dot(eye.direction, toCentre),
  );
  const turn = clamp(fromDown - STRAIGHT_DOWN_MARGIN, 0, Math.atan(rise));
  const cos = Math.cos(turn);
  const sin = Math.sin(turn);
  const up = add(scale(eye.up, cos), scale(eye.direction, sin));
  const move = clamp(
    magnitude(eye.position) * (rise * cos - sin),
    0,
    MAX_MOVE * magnitude(toCentre),
  );
  return {
    position: sub(eye.position, scale(up, move)),
    direction: sub(scale(eye.direction, cos), scale(eye.up, sin)),
    up,
    right: eye.right,
  };
}
