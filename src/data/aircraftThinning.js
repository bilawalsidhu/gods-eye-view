/**
 * Which aircraft icons to leave out of the zoomed-out view: the selection the
 * Flights layer thins its fleet by. Renderer-free.
 *
 * Every contact falls in one square of a grid fixed to the ground, the same
 * grid all over the planet, of 2^level metres. Each square shows its first
 * few: airborne before grounded, then by a hash of the id. The ranking reads
 * neither the camera nor what was shown before, and each square splits exactly
 * into four of the level below, so a square's first few are always among the
 * first few of its quarters: going a level down only adds aircraft, going up
 * only removes them, and no two swap. Small types (set by the caller) are
 * left out. A pinned contact always shows and takes no slot.
 */
import { fnv1a } from './fnv1a.js';
import { RADIANS_PER_DEGREE } from '../geo/vector.js';

const METRES_PER_DEGREE = 111_320;

/** Latitude bands of 2^BAND_LEVEL metres share one longitude step at every
 *  level up to it, so columns nest as rows do. */
export const BAND_LEVEL = 22;

/**
 * The key of the square at `level` (at most BAND_LEVEL) holding a point:
 * squares of 2^level metres north to south, and as wide at their band's
 * middle latitude.
 * @param {number} lat Degrees.
 * @param {number} lon Degrees.
 * @param {number} level
 * @returns {string}
 */
export function nestedCellKey(lat, lon, level) {
  const latStep = 2 ** level / METRES_PER_DEGREE;
  const bandStep = 2 ** BAND_LEVEL / METRES_PER_DEGREE;
  const bandLat = (Math.floor(lat / bandStep) + 0.5) * bandStep;
  const lonStep =
    latStep / Math.max(0.05, Math.cos(bandLat * RADIANS_PER_DEGREE));
  return `${level}:${Math.floor(lat / latStep)}:${Math.floor(lon / lonStep)}`;
}

/**
 * @typedef {object} ThinningContact
 * @property {string} id
 * @property {number} lat Degrees: where the contact is keyed to the ground.
 * @property {number} lon Degrees.
 * @property {boolean} airborne
 * @property {boolean} pinned Always shown, and takes no slot.
 * @property {boolean} smallType Left out.
 */

/**
 * The contacts to leave out.
 * @param {ThinningContact[]} contacts
 * @param {{perCell: number, level: number}} options Aircraft a square shows,
 *   and the grid's level (squares of 2^level metres).
 * @returns {Set<string>} Ids not to draw.
 */
export function thinAircraft(contacts, { perCell, level }) {
  const hidden = new Set();
  const cells = new Map();
  for (const contact of contacts) {
    if (contact.pinned) continue;
    if (contact.smallType) {
      hidden.add(contact.id);
      continue;
    }
    const key = nestedCellKey(contact.lat, contact.lon, level);
    const entry = {
      id: contact.id,
      airborne: contact.airborne ? 1 : 0,
      hash: fnv1a(contact.id),
    };
    const members = cells.get(key);
    if (members) members.push(entry);
    else cells.set(key, [entry]);
  }
  for (const members of cells.values()) {
    if (members.length <= perCell) continue;
    members.sort(
      (a, b) =>
        b.airborne - a.airborne || a.hash - b.hash || (a.id < b.id ? -1 : 1),
    );
    for (let i = perCell; i < members.length; i++) hidden.add(members[i].id);
  }
  return hidden;
}
