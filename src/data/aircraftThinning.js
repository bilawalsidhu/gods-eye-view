/**
 * Which aircraft icons to leave out when the view is zoomed out: the
 * selection the Flights layer thins its fleet by. Renderer-free.
 *
 * Each contact falls in a square fixed to the ground, sized from a fixed pixel
 * width (THIN_CELL_PX) at its distance (`geo/viewCells.js`). Each square shows
 * its best few. It ranks airborne before grounded, incumbents before newcomers,
 * higher before lower, then breaks ties by id hash. Each contact keeps the level
 * it had last pass while its size stays within `levelMargin` log2 steps of it.
 * A contact without a held level joins a square filled last pass at its own
 * level or an adjacent one within that margin, so a small zoom or pan does not
 * regroup the squares.
 * Preferring incumbents means a plane crossing into a full square pushes
 * out at most one other, instead of each poll picking every square afresh.
 * Small types (set by the caller) are left out altogether once the squares
 * are large. A pinned contact always shows and takes no slot.
 */
import { fnv1a } from './fnv1a.js';
import { cellLevel, groundCellKey } from '../geo/viewCells.js';

/**
 * @typedef {object} ThinningContact
 * @property {string} id
 * @property {number} lat Degrees: where the contact is keyed to the ground.
 * @property {number} lon Degrees.
 * @property {number} cellM The square's size at the contact's distance, metres.
 * @property {boolean} airborne
 * @property {number} altitudeM
 * @property {boolean} pinned Always shown, and takes no slot.
 * @property {boolean} smallType Left out once the squares are large.
 */

/**
 * @typedef {object} ThinningOptions
 * @property {number} perCell Planes a square shows.
 * @property {number} minCellM Below this square size nothing is thinned.
 * @property {number} typeHideCellM From this square size small types are left out.
 * @property {number} [levelMargin=0] Log2 steps a contact's size may be past a filled square's level and still join it.
 */

/** Each pass keeps the ids it showed, the squares it filled and the level each ranked contact had. */
export function createThinningState() {
  return { shown: new Set(), cells: new Set(), levels: new Map() };
}

/**
 * A contact keeps its level from last pass while its size is within `margin`
 * log2 steps of it. Otherwise it uses its own level, unless that square was
 * empty last pass and an adjacent level has a filled square containing the
 * contact within the margin.
 */
function levelOf(contact, state, margin) {
  const log = Math.log2(contact.cellM);
  const kept = state.levels.get(contact.id);
  if (kept !== undefined && log > kept - 1 - margin && log <= kept + margin)
    return kept;
  const cells = state.cells;
  const level = cellLevel(contact.cellM);
  if (cells.has(groundCellKey(contact.lat, contact.lon, level))) return level;
  for (const held of [level - 1, level + 1])
    if (
      log > held - 1 - margin &&
      log <= held + margin &&
      cells.has(groundCellKey(contact.lat, contact.lon, held))
    )
      return held;
  return level;
}

/**
 * The contacts to leave out this pass. Updates `state` for the next one;
 * contacts not given are forgotten.
 * @param {ThinningContact[]} contacts
 * @param {ReturnType<typeof createThinningState>} state
 * @param {ThinningOptions} options
 * @returns {Set<string>} Ids not to draw.
 */
export function thinAircraft(contacts, state, options) {
  const { perCell, minCellM, typeHideCellM, levelMargin = 0 } = options;
  const hidden = new Set();
  const shown = new Set();
  const cells = new Map();
  const levels = new Map();
  for (const contact of contacts) {
    const { id, cellM } = contact;
    if (contact.pinned || !(cellM >= minCellM)) {
      shown.add(id);
      continue;
    }
    if (contact.smallType && cellM >= typeHideCellM) {
      hidden.add(id);
      continue;
    }
    const level = levelOf(contact, state, levelMargin);
    levels.set(id, level);
    const key = groundCellKey(contact.lat, contact.lon, level);
    const entry = {
      id,
      airborne: contact.airborne ? 1 : 0,
      incumbent: state.shown.has(id) ? 1 : 0,
      altitudeM: Number.isFinite(contact.altitudeM) ? contact.altitudeM : 0,
      hash: fnv1a(id),
    };
    const members = cells.get(key);
    if (members) members.push(entry);
    else cells.set(key, [entry]);
  }
  for (const members of cells.values()) {
    if (members.length > 1)
      members.sort(
        (a, b) =>
          b.airborne - a.airborne ||
          b.incumbent - a.incumbent ||
          b.altitudeM - a.altitudeM ||
          a.hash - b.hash,
      );
    for (let i = 0; i < members.length; i++)
      (i < perCell ? shown : hidden).add(members[i].id);
  }
  state.shown = shown;
  state.cells = new Set(cells.keys());
  state.levels = levels;
  return hidden;
}
