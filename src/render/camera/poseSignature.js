/**
 * @module render/camera/poseSignature
 * @description A cheap "did the camera move" key for gating passes that
 * depend on the view: the eye's ECEF position to 10 m and its heading, pitch
 * and roll (radians) to a milliradian. It takes a camera port pose or any
 * `{position, heading, pitch, roll}`, so a renderer's own camera reads the
 * same key. Asked again of a pose that has not moved, it gives the key it
 * gave last, making nothing: passes ask on every frame.
 */

// The last pose asked of, exactly, and the key it was given.
const last = new Float64Array(6).fill(Number.NaN);
let lastKey = '';

/**
 * @param {{position: {x: number, y: number, z: number}, heading: number,
 *   pitch: number, roll: number}} pose
 * @returns {string}
 */
export function poseSignature(pose) {
  const p = pose.position;
  // NaN is never equal, so a pose with one is keyed anew each time.
  if (
    last[0] === p.x &&
    last[1] === p.y &&
    last[2] === p.z &&
    last[3] === pose.heading &&
    last[4] === pose.pitch &&
    last[5] === pose.roll
  )
    return lastKey;
  // The key first: a pose it cannot be made from (one with no angle) throws
  // before it is kept, so the next pose is never given this one's key.
  const key =
    `${Math.round(p.x / 10)}:${Math.round(p.y / 10)}:${Math.round(p.z / 10)}:` +
    `${pose.heading.toFixed(3)}:${pose.pitch.toFixed(3)}:${pose.roll.toFixed(3)}`;
  last[0] = p.x;
  last[1] = p.y;
  last[2] = p.z;
  last[3] = pose.heading;
  last[4] = pose.pitch;
  last[5] = pose.roll;
  lastKey = key;
  return key;
}
