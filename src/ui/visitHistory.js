/**
 * Previous/Next visit histories, oldest first, as the Cockpit's contact,
 * bridge and orbital navigation keep them.
 */

/**
 * The index of the newest visit `usable` accepts, or -1. Visits `gone`
 * accepts on the way are removed from `history`; others stay, so a stale
 * one can be reached again once it refreshes.
 * @param {Array<string|number>} history Oldest first; may be changed.
 * @param {(id: string|number) => boolean} usable
 * @param {(id: string|number) => boolean} [gone]
 * @returns {number}
 */
export function newestVisit(history, usable, gone = () => false) {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    if (usable(history[i])) return i;
    if (gone(history[i])) history.splice(i, 1);
  }
  return -1;
}

/**
 * `history` with `id` added as the newest visit, keeping at most `limit`.
 * @param {Array<string|number>} history Left unchanged.
 * @param {string|number} id
 * @param {number} [limit=Infinity]
 * @returns {Array<string|number>}
 */
export function withVisit(history, id, limit = Infinity) {
  const next = [...history, id];
  return Number.isFinite(limit) ? next.slice(-limit) : next;
}
