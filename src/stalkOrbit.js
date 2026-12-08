/**
 * @module stalkOrbit
 * @description Stalk orbit: while the camera follows a moving target (an
 * aircraft, a ship), circle it slowly and close in to a working range, as a
 * spy satellite holding a target would. It rides the follow camera's own
 * offset (the eye's place in the target's east-north-up frame), so the
 * target never leaves the middle of the view while it moves.
 */
import { findCamera, findFrame } from './render/rendererOf.js';
import { isFollowing, onFollowChanged } from './data/followed.js';

export const STALK = Object.freeze({
  /** Turn rate around the target, degrees per second. */
  degPerS: 6,
  /** Share of the gap to `rangeM` closed each second. */
  closeInPerS: 0.08,
  /** The range the eye closes in to, metres. */
  rangeM: 2500,
});

/**
 * The next follow offset: `offset` turned about the target's up axis by the
 * turn rate over `dtS`, and drawn toward `rangeM` (never farther out, so an
 * eye already closer stays where it is). Height above the target keeps its
 * share of the range, so the look-down angle holds.
 * @param {{x:number,y:number,z:number}} offset
 * @param {number} dtS Seconds since the last frame.
 * @param {typeof STALK} [opts]
 * @returns {{x:number,y:number,z:number}|null} Null for an unusable offset.
 */
export function stalkOffset(offset, dtS, opts = STALK) {
  if (!offset || ![offset.x, offset.y, offset.z].every(Number.isFinite))
    return null;
  const range = Math.hypot(offset.x, offset.y, offset.z);
  if (!(range > 0)) return null;
  // A stalled tab can hand back a long frame: never jump more than 1/4 s.
  const dt = Math.min(Math.max(dtS, 0), 0.25);
  const a = ((opts.degPerS * Math.PI) / 180) * dt;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const next =
    range > opts.rangeM
      ? range - (range - opts.rangeM) * Math.min(1, opts.closeInPerS * dt)
      : range;
  const k = next / range;
  return {
    x: (offset.x * cos - offset.y * sin) * k,
    y: (offset.x * sin + offset.y * cos) * k,
    z: offset.z * k,
  };
}

/**
 * The stalk orbit for one viewer. It runs only while the camera follows
 * something and stops by itself when the follow ends or changes target.
 * @param {object} viewer
 * @param {{now?: () => number}} [options] Wall clock, ms.
 */
export function createStalkOrbit(
  viewer,
  { now = () => performance.now() } = {},
) {
  let offTick = null;
  let offFollow = null;
  let last = 0;

  function tick() {
    const camera = findCamera(viewer);
    if (!camera?.followFramed) return;
    const t = now();
    const dtS = last ? (t - last) / 1000 : 0;
    last = t;
    const next = stalkOffset(camera.followOffset.get(), dtS);
    if (next) camera.followOffset.set(next);
  }

  function stop() {
    offTick?.();
    offFollow?.();
    offTick = offFollow = null;
    last = 0;
  }

  function start() {
    if (offTick || !isFollowing(viewer)) return false;
    const frame = findFrame(viewer);
    if (!frame) return false;
    offTick = frame.on('preUpdate', tick);
    // A new target or the end of the follow ends the stalk.
    offFollow = onFollowChanged(viewer, stop);
    return true;
  }

  return {
    get active() {
      return offTick !== null;
    },
    start,
    stop,
    /** @returns {boolean} Whether the stalk runs after the toggle. */
    toggle() {
      if (offTick) stop();
      else start();
      return offTick !== null;
    },
  };
}
