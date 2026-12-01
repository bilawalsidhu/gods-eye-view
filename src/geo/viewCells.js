/**
 * Squares fixed to the ground, sized from how many metres a fixed pixel width
 * covers at a point's distance: the cells the CCTV and Flights layers thin
 * their icons by. A cell is rounded up to a power of two metres, so a level
 * pan keeps every point in its square.
 */
import { RADIANS_PER_DEGREE } from './vector.js';

const METRES_PER_DEGREE = 111_320;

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
 * takes cells over 2^(L-1) up to 2^L metres.
 * @param {number} cellM
 * @returns {number}
 */
export function cellLevel(cellM) {
  return Math.ceil(Math.log2(cellM));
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
