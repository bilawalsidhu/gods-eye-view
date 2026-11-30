/**
 * Which aircraft icons to leave out when the view is zoomed out: the
 * selection the Flights layer thins its fleet by. Renderer-free.
 *
 * Each contact falls in a square fixed to the ground, sized from a few pixels
 * at its distance (`geo/viewCells.js`), and each square shows its best few:
 * airborne before grounded, the ones already shown before newcomers, higher
 * before lower, then a stable hash of the id. Preferring the ones already
 * shown means a plane crossing into a full square pushes out at most one
 * other, instead of each poll picking every square afresh. Small types (set
 * by the caller) are left out altogether once the squares are large. A
 * pinned contact always shows and takes no slot.
 */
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
 * @property {number} levelMargin How far (log2 steps) a square's size must
 *   pass a power-of-two step before the contact moves to the next level.
 */

/** What one pass leaves for the next: the shown ids, and each contact's level, key and hash. */
export function createThinningState() {
  return { shown: new Set(), levels: new Map(), keys: new Map() };
}

/** 32-bit FNV-1a of a string: a tie-break that is the same every pass. */
function hashOf(id) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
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
  const { perCell, minCellM, typeHideCellM, levelMargin } = options;
  const hidden = new Set();
  const shown = new Set();
  const levels = new Map();
  const keys = new Map();
  const cells = new Map();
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
    const level = cellLevel(cellM, state.levels.get(id) ?? null, levelMargin);
    levels.set(id, level);
    // A contact's key changes only with its level or a new position.
    let cell = state.keys.get(id);
    if (
      !cell ||
      cell.level !== level ||
      cell.lat !== contact.lat ||
      cell.lon !== contact.lon
    )
      cell = {
        level,
        lat: contact.lat,
        lon: contact.lon,
        key: groundCellKey(contact.lat, contact.lon, level),
        hash: cell?.hash ?? hashOf(id),
      };
    keys.set(id, cell);
    const entry = {
      id,
      airborne: contact.airborne ? 1 : 0,
      incumbent: state.shown.has(id) ? 1 : 0,
      altitudeM: Number.isFinite(contact.altitudeM) ? contact.altitudeM : 0,
      hash: cell.hash,
    };
    const members = cells.get(cell.key);
    if (members) members.push(entry);
    else cells.set(cell.key, [entry]);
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
  state.levels = levels;
  state.keys = keys;
  return hidden;
}
