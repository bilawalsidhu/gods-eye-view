/**
 * The Context panel's item card, for custom layers: open
 * it on an item, close it, and hear when the map selection changes (a click
 * on an item a layer draws selects it). The app's Context connects the card
 * when it starts (ui/entityContextBridge.js); before that, and when the app
 * has no Context, nothing opens.
 *
 * An item is `{layerId, id, label?, lat?, lon?, record?}`: the card lists
 * the facts of `record` when given, else of the layer's own record with that
 * id (its `getAnalystRecords`), as it does for a click or a Nearby row.
 */

import { CONTEXT_SHOW_VIEW_EVENT } from './contextEvents.js';

let connected = null;

const selectionListeners = new Set();

/** Host sections on an item's card, in the order added. */
let sections = [];
const sectionListeners = new Set();

/**
 * Connect the card (ui/entityContextBridge.js).
 * @param {{select: (item: object) => boolean, clear: () => void}|null} card
 * @returns {() => void} Disconnect, unless another card has connected since.
 */
export function _connectContextCard(card) {
  connected = card;
  return () => {
    if (connected === card) connected = null;
  };
}

/**
 * The map selection changed (ui/entityContextBridge.js passes on
 * data/clickSelect.js): tell the listeners, as `{layerId, id}` or null.
 */
export function _mapSelectionChanged(selection, previous) {
  const now = publicSelection(selection);
  const before = publicSelection(previous);
  for (const cb of [...selectionListeners]) {
    if (!selectionListeners.has(cb)) continue;
    try {
      cb(now, before);
    } catch (error) {
      console.warn('[contextCard] a selection listener failed', error);
    }
  }
}

/**
 * Open the Context card on an item, and the panel with it. Nothing opens
 * while Cockpit runs.
 * @param {{layerId: string, id: string|number, label?: string, lat?: number, lon?: number, record?: object}} item
 * @returns {boolean} Whether a card could be made for it.
 */
export function openContextCard(item) {
  const id = item?.id == null ? '' : String(item.id);
  if (!connected || !item?.layerId || !id) return false;
  try {
    return connected.select({ ...item, id }) === true;
  } catch (error) {
    console.warn('[contextCard] the card could not open', error);
    return false;
  }
}

/**
 * Close the Context card. When `match` is given (`{ layerId?, id? }`), only
 * closes the card if the open card matches so a retiring layer never dismisses
 * another layer's active card.
 * @param {{ layerId?: string, id?: string|number }|null} [match]
 * @returns {boolean} Whether a card was closed (or cleared unconditionally).
 */
export function closeContextCard(match) {
  if (!connected) return false;
  if (match && typeof match === 'object') {
    const normalized = {
      ...(match.layerId ? { layerId: String(match.layerId) } : {}),
      ...(match.id != null ? { id: String(match.id) } : {}),
    };
    return connected.clear(normalized) !== false;
  }
  return connected.clear() !== false;
}

/**
 * Run `cb(selection, previous)` whenever the map selection changes hands or
 * is let go: `{layerId, id}`, or null when nothing is selected. Heard once
 * the app's Context has started.
 * @param {(selection: {layerId: string, id: string|null}|null, previous: {layerId: string, id: string|null}|null) => void} cb
 * @returns {() => void} Off.
 */
export function onMapSelectionChanged(cb) {
  if (typeof cb !== 'function') return () => {};
  selectionListeners.add(cb);
  return () => selectionListeners.delete(cb);
}

/** Where on an item's card a host's section sits. */
const SECTION_PLACES = Object.freeze(['actions', 'head']);

/**
 * Add a section of the host's own to an item's card: under its actions, or
 * with `place: 'head'` under its name, above its figures. Not shown on
 * a drawn shape's card, a mission's card, a camera in the Cameras list, or
 * under a search needle. The component gets `item`: `{layerId, id, label,
 * lat, lon}` of the card's item; `lat`/`lon` are null while the card withholds
 * or blurs the position.
 * @param {object|Function} component A Vue component.
 * @param {{place?: 'actions'|'head'}} [options]
 * @returns {() => void} Remove it again.
 */
export function addContextCardSection(component, { place = 'actions' } = {}) {
  if (!component || !['object', 'function'].includes(typeof component))
    throw new TypeError('addContextCardSection needs a component');
  if (!SECTION_PLACES.includes(place))
    throw new TypeError(
      `addContextCardSection: place is ${SECTION_PLACES.join(' or ')}`,
    );
  const entry = { key: `section-${sectionKey++}`, component, place };
  sections = [...sections, entry];
  sectionsChanged();
  return () => {
    if (!sections.includes(entry)) return;
    sections = sections.filter((each) => each !== entry);
    sectionsChanged();
  };
}

let sectionKey = 0;

/** The host sections as `{key, component, place}`, in order (the card reads them). */
export function _contextCardSections() {
  return sections;
}

/** Hear the host sections change (the card). */
export function _onContextCardSections(cb) {
  sectionListeners.add(cb);
  return () => sectionListeners.delete(cb);
}

function sectionsChanged() {
  for (const cb of [...sectionListeners]) {
    try {
      cb(sections);
    } catch (error) {
      console.warn('[contextCard] a section listener failed', error);
    }
  }
}

/** Host sections on a Context list, by the list's id, in the order added. */
const listSections = new Map();
const listSectionListeners = new Set();

/**
 * Add a section of the host's own to a Context list, under its filters. Only
 * the News list (`news`) shows them now. The component gets `view`, the view
 * the list renders (for News, the layer's feed view: its `filters`, `items`,
 * `times`, `timesFrom`, `asOf`, `hasMore`, `loading`), and `onParams(params)`,
 * which sets the list's layer params as the list's own controls do.
 * @param {string} listId
 * @param {object|Function} component A Vue component.
 * @returns {() => void} Remove it again.
 */
export function addContextListSection(listId, component) {
  if (typeof listId !== 'string' || !listId)
    throw new TypeError('addContextListSection needs a list id');
  if (!component || !['object', 'function'].includes(typeof component))
    throw new TypeError('addContextListSection needs a component');
  const entry = { key: `list-section-${sectionKey++}`, component };
  listSections.set(listId, [...(listSections.get(listId) ?? []), entry]);
  listSectionsChanged(listId);
  return () => {
    const list = listSections.get(listId) ?? [];
    if (!list.includes(entry)) return;
    listSections.set(
      listId,
      list.filter((each) => each !== entry),
    );
    listSectionsChanged(listId);
  };
}

/**
 * Show a list in Context (`news`), as the list's layer does when it steps to
 * a report; it shows once the layer is on.
 * @param {string} listId
 */
export function showContextList(listId) {
  globalThis.dispatchEvent?.(
    new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, { detail: { list: listId } }),
  );
}

/** A list's host sections as `{key, component}`, in order (the list reads them). */
export function _contextListSections(listId) {
  return listSections.get(listId) ?? [];
}

/** Hear a list's host sections change: `cb(sections)` (the list). */
export function _onContextListSections(listId, cb) {
  const entry = { listId, cb };
  listSectionListeners.add(entry);
  return () => listSectionListeners.delete(entry);
}

function listSectionsChanged(listId) {
  const list = _contextListSections(listId);
  for (const entry of [...listSectionListeners]) {
    if (entry.listId !== listId) continue;
    try {
      entry.cb(list);
    } catch (error) {
      console.warn('[contextCard] a list section listener failed', error);
    }
  }
}

function publicSelection(selection) {
  return selection
    ? { layerId: selection.layerId, id: selection.id ?? null }
    : null;
}
