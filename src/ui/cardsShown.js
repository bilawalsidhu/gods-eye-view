// What each Context layer card (and the Space Missions list, as
// `space-missions`) shows right now, by its memory id: folded or open, its
// page and the rows on it. `rows` are the page's rows in the card's
// scope, `overhead` and `beyond` the page's rows under those dividers, and
// `filteredOut` the page's rows the layer's filter leaves out. The card writes
// this while it is on the page; the assistant's export reads it to say what
// the user sees.

const shown = new Map();

/**
 * @param {string} id The card's memory id.
 * @param {object} owner The card writing it.
 * @param {{folded: boolean, page: number, pages: number, rows: object[], overhead?: object[], beyond?: object[], filteredOut?: object[]}} view
 */
export function setCardShown(id, owner, view) {
  shown.set(id, { owner, view });
}

/** The card leaves the page; a newer card under the same id keeps its entry. */
export function clearCardShown(id, owner) {
  if (shown.get(id)?.owner === owner) shown.delete(id);
}

/** @returns {?{folded: boolean, page: number, pages: number, rows: object[], overhead?: object[], beyond?: object[], filteredOut?: object[]}} */
export function cardShown(id) {
  return shown.get(id)?.view ?? null;
}

/** The shown cards that are folded or on a later page, as `[id, folded, page, pages]` by id. */
export function cardsShownPages() {
  return [...shown]
    .filter(([, { view }]) => view.folded || view.page > 0)
    .map(([id, { view }]) => [id, view.folded === true, view.page, view.pages])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}
