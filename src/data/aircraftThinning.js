/**
 * Which aircraft icons to leave out: the selection the Flights layer thins its
 * fleet by. Renderer-free.
 *
 * A contact is left out only when its icon would overlap on screen one ranked
 * before it by more than a share of their sizes, so busy spots such as
 * airports and approach paths thin out and the rest of the view shows every
 * aircraft. The
 * ranking reads nothing the camera or an earlier pass decides: pinned first,
 * then airborne before grounded, then by a hash of the id. So the same
 * contacts at the same screen positions always give the same set. Small types
 * (set by the caller) are left out; a pinned contact always shows.
 */
import { fnv1a } from './fnv1a.js';

/**
 * @typedef {object} ScreenContact
 * @property {string} id
 * @property {number} x CSS px: where its icon is drawn.
 * @property {number} y CSS px.
 * @property {number} sizePx Its icon's drawn size, CSS px.
 * @property {boolean} airborne
 * @property {boolean} pinned Always shown.
 * @property {boolean} smallType Left out.
 */

/**
 * The contacts to leave out.
 * @param {ScreenContact[]} contacts
 * @param {{overlap: number}} options Two shown icons' centres stay at least
 *   this share of their mean size apart.
 * @returns {Set<string>} Ids not to draw.
 */
export function thinAircraft(contacts, { overlap }) {
  const hidden = new Set();
  const ranked = contacts
    .filter((contact) => {
      if (contact.pinned || !contact.smallType) return true;
      hidden.add(contact.id);
      return false;
    })
    .map((contact) => ({
      contact,
      pinned: contact.pinned ? 1 : 0,
      airborne: contact.airborne ? 1 : 0,
      hash: fnv1a(contact.id),
    }))
    .sort(
      (a, b) =>
        b.pinned - a.pinned ||
        b.airborne - a.airborne ||
        a.hash - b.hash ||
        (a.contact.id < b.contact.id ? -1 : 1),
    );
  // Shown icons by screen cell as wide as the largest separation: a
  // crowding icon is in the same cell or one next to it.
  let cellPx = 1;
  for (const { contact } of ranked)
    cellPx = Math.max(cellPx, overlap * contact.sizePx);
  const cells = new Map();
  for (const { contact } of ranked) {
    const col = Math.floor(contact.x / cellPx);
    const row = Math.floor(contact.y / cellPx);
    let crowded = false;
    if (!contact.pinned)
      for (let dc = -1; dc <= 1 && !crowded; dc++)
        for (let dr = -1; dr <= 1 && !crowded; dr++)
          for (const other of cells.get(`${col + dc}:${row + dr}`) ?? []) {
            const dx = other.x - contact.x;
            const dy = other.y - contact.y;
            const apart = (overlap * (other.sizePx + contact.sizePx)) / 2;
            if (dx * dx + dy * dy < apart * apart) {
              crowded = true;
              break;
            }
          }
    if (crowded) {
      hidden.add(contact.id);
      continue;
    }
    const key = `${col}:${row}`;
    const kept = cells.get(key);
    if (kept) kept.push(contact);
    else cells.set(key, [contact]);
  }
  return hidden;
}
