import { computed, reactive, ref } from 'vue';
import { msg } from '../i18n/index.js';
import { LOCAL_ONLY_LAYER_METADATA } from '../data/localOnlyLayers.js';

// News reports presence in Context’s Lists tab. Weather and Imagery appear in Inspect.

/** The lists, in tab order. `label` is the tab's name. */
export const CONTEXT_LISTS = Object.freeze([
  Object.freeze({ id: 'weather', label: msg('Weather') }),
  Object.freeze({ id: 'news', label: msg('News') }),
  Object.freeze({ id: 'recent-imagery', label: msg('Imagery') }),
]);
const LIST_IDS = new Set(CONTEXT_LISTS.map((list) => list.id));

/** The weather products in Data Layers order. */
export const WEATHER_PANEL_LAYER_IDS = Object.freeze([
  'air-quality',
  'wind',
  'weather-radar',
  'weather-satellite',
  'weather-lightning',
  'weather-cyclones',
]);

/** Weather readout products in display order. */
export const WEATHER_LIST_LAYERS = Object.freeze([
  'weather-cyclones',
  'wind',
  'weather-radar',
  'weather-satellite',
  'weather-lightning',
  'air-quality',
]);

/** The layers behind each list. */
const LIST_LAYERS = Object.freeze({
  weather: WEATHER_LIST_LAYERS,
  news: ['news'],
  'recent-imagery': ['recent-imagery'],
});

/**
 * The list a layer feeds, or null.
 * @param {string} layerId
 * @returns {?string}
 */
export function listForLayer(layerId) {
  for (const [list, layers] of Object.entries(LIST_LAYERS))
    if (layers.includes(layerId)) return list;
  return null;
}

/**
 * The lists whose layer is on, by id: `{count}` (a number, or null for no
 * count). Their readouts report here as they show and hide.
 */
export const contextListPresence = reactive({});

/**
 * Recent Imagery has no tab: its readout shows in Inspect while the layer is
 * on. True while it is.
 */
export const imageryInInspect = ref(false);

/**
 * Report whether a list's layer is on.
 * @param {string} id A CONTEXT_LISTS id.
 * @param {?{count?: ?number}} state Null while the layer is off.
 */
export function setContextListPresence(id, state) {
  if (!LIST_IDS.has(id)) return;
  if (!state) {
    const removed = id in contextListPresence;
    if (removed) delete contextListPresence[id];
    const remaining = listsOn(contextListPresence);
    if (!remaining.length) return leaveContextLists();
    if (!removed || !contextListsActive.value || contextListChoice.value !== id)
      return;
    // The shown list went: Lists moves to the next of its sub-tabs, kept
    // selected if the old list comes back quietly.
    contextListChoice.value = remaining[0].id;
    return;
  }
  const count = Number.isFinite(state.count) ? state.count : null;
  // With nothing to count, a short reason says why ("no area"), as a tile
  // says why it holds none.
  const reason = count === null && state.reason ? String(state.reason) : '';
  const known = contextListPresence[id];
  if (known?.count !== count || (known?.reason || '') !== reason)
    contextListPresence[id] = reason ? { count, reason } : { count };
}

/** Whether Context shows its list tab rather than Inspect or Pinned. */
export const contextListsActive = ref(false);
/** The list last asked for; the first list that is on stands in for it. */
export const contextListChoice = ref('');

/**
 * Show a list in Context (once its layer is on, if it is still starting).
 * @param {string} id A CONTEXT_LISTS id.
 */
export function showContextList(id) {
  if (!LIST_IDS.has(id)) return;
  contextListChoice.value = id;
  contextListsActive.value = true;
}

/** Leave the list tab for Inspect or Pinned. */
export function leaveContextLists() {
  contextListsActive.value = false;
}

/**
 * The lists that are on, in tab order, with their counts.
 * @param {Record<string, {count: ?number}>} presence
 * @returns {{id: string, label: string, count: ?number}[]}
 */
export function listsOn(presence) {
  return CONTEXT_LISTS.filter((list) => presence[list.id]).map((list) => ({
    ...list,
    count: presence[list.id].count,
    reason: presence[list.id].reason || '',
  }));
}

/**
 * The list the list tab shows: the one asked for while it is on, else the
 * first that is on; '' with none on.
 * @param {{id: string}[]} lists From listsOn.
 * @param {string} choice
 */
export function shownList(lists, choice) {
  return lists.find((list) => list.id === choice)?.id ?? lists[0]?.id ?? '';
}

/** The list Context's list tab shows, '' while another tab shows. */
export const shownContextList = computed(() =>
  contextListsActive.value
    ? shownList(listsOn(contextListPresence), contextListChoice.value)
    : '',
);

/**
 * Whether Context's list tab shows list `id`; Context itself may be folded.
 * @param {string} id A CONTEXT_LISTS id.
 */
export function contextListShown(id) {
  return shownContextList.value === id;
}

/** For tests: forget every list and choice. */
export function resetContextLists() {
  for (const id of Object.keys(contextListPresence))
    delete contextListPresence[id];
  contextListsActive.value = false;
  contextListChoice.value = '';
}

// Each item layer's last loaded count, by layer id: `{count, at}`. Kept in
// the browser so a reload still shows what was loaded; storage that is
// blocked or full only loses that memory.
const LAST_LOADED_KEY = 'gevLastLoadedCounts';
// A count older than this says little about the layer now: it is dropped.
export const LAST_LOADED_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
// Local-only layers hold this machine's receiver data or this session's places.
const LOCAL_ONLY = new Set(LOCAL_ONLY_LAYER_METADATA.map(({ id }) => id));

function freshCounts(saved, now = Date.now()) {
  return Object.entries(saved).filter(
    ([id, value]) =>
      !LOCAL_ONLY.has(id) &&
      Number.isFinite(value?.count) &&
      value.count >= 0 &&
      Number.isFinite(value?.at) &&
      value.at <= now &&
      now - value.at < LAST_LOADED_MAX_AGE_MS,
  );
}

function readLastLoaded() {
  try {
    const storage = globalThis.localStorage;
    const saved = JSON.parse(storage?.getItem(LAST_LOADED_KEY) || '{}') || {};
    const fresh = freshCounts(saved);
    if (fresh.length < Object.keys(saved).length) {
      try {
        storage?.setItem(
          LAST_LOADED_KEY,
          JSON.stringify(Object.fromEntries(fresh)),
        );
      } catch {
        // Keep the counts we read even when storage cannot be pruned.
      }
    }
    return fresh;
  } catch {
    return [];
  }
}
/** Writes one layer's entry into what storage holds now, so other tabs' layers stay. */
function writeLastLoaded(id, value, clearBefore = null) {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return false;
    let saved = {};
    try {
      const parsed = JSON.parse(storage.getItem(LAST_LOADED_KEY) || '{}');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
        saved = parsed;
    } catch {
      // Unreadable: this write starts it afresh.
    }
    saved = Object.fromEntries(freshCounts(saved));
    if (
      saved[id] &&
      (clearBefore !== null
        ? saved[id].at >= clearBefore
        : saved[id].at > value.at ||
          (saved[id].count === 0 && saved[id].at === value.at))
    )
      return false;
    saved[id] = value;
    storage.setItem(LAST_LOADED_KEY, JSON.stringify(saved));
    return true;
  } catch {
    return false;
  }
}

class StoredCounts {
  #entries = new Map(
    readLastLoaded().map(([id, value]) => [id, { value, savedAt: value.at }]),
  );

  #entry(id) {
    const entry = this.#entries.get(id);
    if (entry && entry.value.at > Date.now()) {
      this.#entries.delete(id);
      return undefined;
    }
    return entry;
  }

  get(id) {
    const value = this.#entry(id)?.value;
    return value?.count > 0 ? value : undefined;
  }

  has(id) {
    return this.get(id) !== undefined;
  }

  clear() {
    this.#entries.clear();
  }

  *keys() {
    for (const id of this.#entries.keys()) if (this.has(id)) yield id;
  }

  recent(id, now = Date.now()) {
    const value = this.get(id);
    return value && value.at <= now && now - value.at < LAST_LOADED_MAX_AGE_MS
      ? value
      : null;
  }

  set(id, value) {
    if (LOCAL_ONLY.has(id) || value.at > Date.now()) return this;
    const previous = this.#entry(id);
    const at = value.at;
    if (
      previous &&
      (at < previous.value.at ||
        (previous.value.count === 0 && at === previous.value.at))
    )
      return this;
    const entry = { value, savedAt: previous?.savedAt };
    this.#entries.set(id, entry);
    if (
      previous?.value.count === value.count &&
      entry.savedAt !== undefined &&
      Math.abs(at - entry.savedAt) < 60_000
    )
      return this;
    if (writeLastLoaded(id, value)) entry.savedAt = at;
    return this;
  }

  forget(id, at) {
    const previous = this.#entry(id)?.value;
    if (
      LOCAL_ONLY.has(id) ||
      at > Date.now() ||
      at <= (previous?.at ?? -Infinity)
    )
      return false;
    const value = { count: 0, at };
    this.#entries.set(id, { value, savedAt: at });
    return writeLastLoaded(id, value, at) || Boolean(previous?.count > 0);
  }
}
export const lastLoadedCounts = new StoredCounts();

/**
 * Keep each item layer's loaded count while it is on; a confirmed loaded zero, read after the kept count, forgets it.
 * @param {{id: string, enabled?: boolean, stats?: object}[]} rows The data manager's rows (getAll()).
 * @param {(id: string) => boolean} isItemsLayer
 */
export function recordLoadedCounts(rows, isItemsLayer) {
  for (const row of rows) {
    const stats = row?.stats;
    // A count of something else (marked cities) is not the layer's.
    if (
      !row?.enabled ||
      row.disposition === 'local-only' ||
      stats?.countNoun ||
      !Number.isFinite(stats?.count) ||
      !isItemsLayer(row.id)
    )
      continue;
    const at = stats.lastUpdate;
    if (stats.count > 0)
      lastLoadedCounts.set(row.id, {
        count: stats.count,
        at: Number.isFinite(at) ? at : Date.now(),
      });
    else if (
      !stats.loading &&
      !stats.error &&
      !stats.stale &&
      !stats.sourceUnavailable &&
      Number.isFinite(at)
    )
      lastLoadedCounts.forget(row.id, at);
  }
}
