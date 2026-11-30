/**
 * Squares fixed to the ground, sized from how many metres a few pixels cover
 * at a point's distance: the cells the CCTV and Flights layers thin their
 * icons by. A cell is rounded up to a power of two metres, so a level pan
 * keeps every point in its square.
 */

const METRES_PER_DEGREE = 111_320;
const RADIANS_PER_DEGREE = Math.PI / 180;

/**
 * Metres one CSS pixel covers per metre of distance from the eye.
 * @param {number} fovy The view's vertical field of view, radians.
 * @param {number} heightPx The view's height, CSS pixels.
 * @returns {number}
 */
export function metresPerPixelPerMetre(fovy, heightPx) {
  return (2 * Math.tan(fovy / 2)) / Math.max(1, heightPx);
}

/**
 * The power-of-two level of a cell: level L is a square of 2^L metres and
 * takes cells over 2^(L-1) up to 2^L metres. With a previous level and a
 * margin (in log2 steps), the previous level holds until the cell is that far
 * past either end of it, so a cell at the edge of a step does not switch
 * back and forth.
 * @param {number} cellM
 * @param {number|null} [previous]
 * @param {number} [margin]
 * @returns {number}
 */
export function cellLevel(cellM, previous = null, margin = 0) {
  const log = Math.log2(cellM);
  if (
    margin > 0 &&
    Number.isInteger(previous) &&
    log > previous - 1 - margin &&
    log <= previous + margin
  )
    return previous;
  return Math.ceil(log);
}

/**
 * The key of the ground square at a level holding a point.
 * @param {number} lat Degrees.
 * @param {number} lon Degrees.
 * @param {number} level {@link cellLevel}.
 * @returns {string}
 */
export function groundCellKey(lat, lon, level) {
  const latStep = 2 ** level / METRES_PER_DEGREE;
  const row = Math.floor(lat / latStep);
  const rowLat = (row + 0.5) * latStep * RADIANS_PER_DEGREE;
  const lonStep = latStep / Math.max(0.05, Math.cos(rowLat));
  return `${level}:${row}:${Math.floor(lon / lonStep)}`;
}
