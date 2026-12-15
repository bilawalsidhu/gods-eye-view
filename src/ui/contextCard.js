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
 * Close the Context card. When `match` (`{ layerId, id?, ifMatchOnly? }`) is
 * passed, closes only if the active card matches that identity.
 */
export function closeContextCard(match = null) {
  if (match && typeof match === 'object') {
    if (typeof connected?.clearIfMatch === 'function') {
      connected.clearIfMatch(match);
    } else if (!match.ifMatchOnly) {
      connected?.clear();
    }
    return;
  }
  connected?.clear();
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

/**
 * Add a section of the host's own under an item card's actions. Not shown on
 * a drawn shape's card, a mission's card, a camera in the Cameras list, or
 * under a search needle. The component gets `item`: `{layerId, id, label,
 * lat, lon}` of the card's item; `lat`/`lon` are null while the card withholds
 * or blurs the position.
 * @param {object|Function} component A Vue component.
 * @returns {() => void} Remove it again.
 */
export function addContextCardSection(component) {
  if (!component || !['object', 'function'].includes(typeof component))
    throw new TypeError('addContextCardSection needs a component');
  const entry = { key: `section-${sectionKey++}`, component };
  sections = [...sections, entry];
  sectionsChanged();
  return () => {
    if (!sections.includes(entry)) return;
    sections = sections.filter((each) => each !== entry);
    sectionsChanged();
  };
}

let sectionKey = 0;

/** The host sections as `{key, component}`, in order (the card reads them). */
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

function publicSelection(selection) {
  return selection
    ? { layerId: selection.layerId, id: selection.id ?? null }
    : null;
}
