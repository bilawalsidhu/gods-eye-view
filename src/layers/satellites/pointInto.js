/**
 * A satellite dot's position read into the caller's own vector, for code that
 * keeps it while it asks for other dots, steps the catalog or waits a frame.
 * A rendering may answer `_pointPosition` with one view it re-aims on every call,
 * so its object is never kept.
 */

/**
 * Copy the dot of `noradId` into `out` (x, y, z, in that order) through the
 * rendering facade's `_pointPositionInto(noradId, out)`. A facade without it
 * is read through `_pointPosition`, copied at once.
 * @param {object} rendering The satellites' rendering facade.
 * @param {number} noradId
 * @param {{x: number, y: number, z: number}} out Receives the position.
 * @returns {boolean} Whether the dot has a position; false leaves `out`
 *   untouched.
 */
export function pointInto(rendering, noradId, out) {
  if (typeof rendering._pointPositionInto === 'function')
    return rendering._pointPositionInto(noradId, out);
  const position = rendering._pointPosition(noradId);
  if (!position) return false;
  out.x = position.x;
  out.y = position.y;
  out.z = position.z;
  return true;
}
