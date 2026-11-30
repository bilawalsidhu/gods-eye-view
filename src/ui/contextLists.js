import { computed, reactive, ref, watch } from 'vue';
import { msg } from '../i18n/index.js';
import { LOCAL_ONLY_LAYER_METADATA } from '../data/localOnlyLayers.js';
import { CONTEXT_SHOW_VIEW_EVENT } from './contextEvents.js';

// News reports presence in Context’s Lists tab. Weather and Imagery appear in Inspect.

/** The lists, in tab order. `label` is the tab's name. */
export const CONTEXT_LISTS = Object.freeze([
  Object.freeze({ id: 'weather', label: msg('Weather') }),
  Object.freeze({ id: 'news', label: msg('News') }),
  Object.freeze({ id: 'recent-imagery', label: msg('Imagery') }),
  Object.freeze({ id: 'gravity', label: msg('Mass change') }),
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

/** The layers behind each list. */
const LIST_LAYERS = Object.freeze({
  news: ['news'],
  gravity: ['gravity'],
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
 * Recent Imagery has no tab: True while its readout is up, in its live run's
 * panel where the app has workflows, else in Inspect.
 */
export const imageryInInspect = ref(false);

/**
 * Wait for Recent Imagery's readout in Inspect and the render that shows it.
 * @param {number} timeoutMs
 * @returns {Promise<boolean>} False when the wait expires.
 */
export function waitForImageryInInspect(timeoutMs) {
  if (imageryInInspect.value) return Promise.resolve(true);
  return new Promise((resolve) => {
    const stop = watch(imageryInInspect, (on) => on && finish(true), {
      flush: 'post',
    });
    const timer = setTimeout(() => finish(false), timeoutMs);
    function finish(shown) {
      clearTimeout(timer);
      stop();
      resolve(shown);
    }
  });
}

/**
 * Inspect over any open card, scrolled to Recent Imagery's days, once the
 * readout is there: as after a pass's Image in Context ▸ Runs, which turns
 * the layer on a frame or more before its readout shows.
 * @param {{timeoutMs?: number, target?: EventTarget}} [options]
 * @returns {Promise<boolean>} False when the readout did not show in time.
 */
export async function showImageryInInspect({
  timeoutMs = 3000,
  target = globalThis,
} = {}) {
  if (!(await waitForImageryInInspect(timeoutMs))) return false;
  target?.dispatchEvent?.(
    new CustomEvent(CONTEXT_SHOW_VIEW_EVENT, {
      detail: { inspect: true, overview: true, section: 'recent-imagery' },
    }),
  );
  return true;
}

/**
 * The readout's day button to land on, where arrow keys walk the days: the
 * layer's focused day, else the first listed.
 * @param {?Element} section
 * @returns {?HTMLElement}
 */
export function imageryDayButton(section) {
  return (
    section?.querySelector('.ri-card.focused .ri-card-open') ??
    section?.querySelector('.ri-card-open') ??
    null
  );
}

/**
 * Wait for the readout in `section` to list a day.
 * @param {Element} section
 * @param {number} timeoutMs
 * @returns {Promise<?HTMLElement>} Null when the wait expires.
 */
export function waitForImageryDay(section, timeoutMs) {
  const Observer = globalThis.MutationObserver;
  if (!Observer) return Promise.resolve(null);
  return new Promise((resolve) => {
    const observer = new Observer(() => {
      const day = imageryDayButton(section);
      if (day) finish(day);
    });
    const timer = setTimeout(() => finish(null), timeoutMs);
    observer.observe(section, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class'],
    });
    function finish(day) {
      clearTimeout(timer);
      observer.disconnect();
      resolve(day);
    }
  });
}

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

// Each item layer's last loaded count, by layer id: `{count, at, seenAt}`.
// `at` orders a layer's reads (the source's own time when it gives one);
// `seenAt`, when this browser saw the count, starts its week. Kept in the
// browser so a reload still shows what was loaded; storage that is blocked
// or full only loses that memory. A layer removed from the Data Library
// leaves `{removed: true, seenAt}`, kept whatever its age until the layer is
// added again (`undrop`): a tab still holding it stores no count for it
// meanwhile.
const LAST_LOADED_KEY = 'gevLastLoadedCounts';
// A count older than this says little about the layer now: it is dropped.
export const LAST_LOADED_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
// Local-only layers hold this machine's receiver data or this session's places.
const LOCAL_ONLY = new Set(LOCAL_ONLY_LAYER_METADATA.map(({ id }) => id));

// Seen by this browser within the week, and not later than now.
const fresh = (value, now) =>
  Number.isFinite(value?.seenAt) &&
  value.seenAt <= now &&
  now - value.seenAt < LAST_LOADED_MAX_AGE_MS;

function freshCounts(saved, now = Date.now()) {
  return Object.entries(saved).filter(
    ([id, value]) =>
      !LOCAL_ONLY.has(id) &&
      // A removal mark holds, whatever its age, until the layer is added again.
      (value?.removed === true ||
        (fresh(value, now) &&
          Number.isFinite(value.count) &&
          value.count >= 0 &&
          Number.isFinite(value.at))),
  );
}

/** What storage holds, as a plain object. */
function readSaved(storage) {
  const parsed = JSON.parse(storage?.getItem(LAST_LOADED_KEY) || '{}');
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? parsed
    : {};
}

function readLastLoaded() {
  let storage, saved;
  try {
    storage = globalThis.localStorage;
    saved = readSaved(storage);
  } catch {
    return [];
  }
  const kept = freshCounts(saved);
  // What expired or is malformed leaves storage now, not at the next write.
  if (kept.length !== Object.keys(saved).length)
    try {
      if (kept.length)
        storage.setItem(
          LAST_LOADED_KEY,
          JSON.stringify(Object.fromEntries(kept)),
        );
      else storage.removeItem(LAST_LOADED_KEY);
    } catch {
      // Blocked or full: the fresh counts still hold in memory.
    }
  return kept;
}

/** Whether `value` may replace the kept entry: a later read does; at the same read a positive replaces a positive, and a zero neither replaces nor is replaced. */
function replaces(kept, value) {
  if (!Number.isFinite(kept?.at)) return true;
  if (value.at !== kept.at) return value.at > kept.at;
  return value.count > 0 && kept.count > 0;
}

/**
 * Writes one layer's entry into what storage holds now, so other tabs'
 * layers stay; `null` deletes it.
 */
function writeLastLoaded(id, value) {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return false;
    let saved = {};
    try {
      saved = readSaved(storage);
    } catch {
      // Unreadable: this write starts it afresh.
    }
    saved = Object.fromEntries(freshCounts(saved));
    // A removal mark always writes; a count never overwrites a mark.
    if (
      value &&
      !value.removed &&
      (saved[id]?.removed || !replaces(saved[id], value))
    )
      return false;
    if (value) saved[id] = value;
    else delete saved[id];
    storage.setItem(LAST_LOADED_KEY, JSON.stringify(saved));
    return true;
  } catch {
    return false;
  }
}

class StoredCounts {
  #entries = new Map(
    readLastLoaded()
      .filter(([, value]) => !value.removed)
      .map(([id, value]) => [id, { value, savedAt: value.seenAt }]),
  );

  /** The kept entry; one seen later than now (the clock went back) is dropped. */
  #entry(id) {
    const entry = this.#entries.get(id);
    if (entry && entry.value.seenAt > Date.now()) {
      this.#entries.delete(id);
      return undefined;
    }
    return entry;
  }

  get(id) {
    const value = this.#entry(id)?.value;
    return value?.count > 0 ? value : undefined;
  }

  /** For tests: forget every kept count in memory. */
  clear() {
    this.#entries.clear();
  }

  recent(id, now = Date.now()) {
    const value = this.get(id);
    return value && now - value.seenAt < LAST_LOADED_MAX_AGE_MS ? value : null;
  }

  set(id, value) {
    if (LOCAL_ONLY.has(id)) return;
    const previous = this.#entry(id);
    if (previous && !replaces(previous.value, value)) return;
    const entry = { value, savedAt: previous?.savedAt };
    this.#entries.set(id, entry);
    // An unchanged count is written to storage at most once a minute, whatever its source time.
    if (
      previous?.value.count === value.count &&
      entry.savedAt !== undefined &&
      Math.abs(value.seenAt - entry.savedAt) < 60_000
    )
      return;
    if (writeLastLoaded(id, value)) entry.savedAt = value.seenAt;
  }

  forget(id, at, seen) {
    const value = { count: 0, at, seenAt: seen };
    if (LOCAL_ONLY.has(id) || !replaces(this.#entry(id)?.value, value)) return;
    this.#entries.set(id, { value, savedAt: seen });
    writeLastLoaded(id, value);
  }

  /**
   * A layer that is no longer registered: its count goes. With `mark`, a
   * removal mark tells other tabs not to store it again.
   */
  drop(id, mark = true) {
    this.#entries.delete(id);
    if (mark) writeLastLoaded(id, { removed: true, seenAt: Date.now() });
  }

  /** A library layer added again takes counts again. */
  undrop(id) {
    try {
      if (readSaved(globalThis.localStorage)[id]?.removed)
        writeLastLoaded(id, null);
    } catch {
      // Unreadable storage holds no mark to lift.
    }
  }
}
export const lastLoadedCounts = new StoredCounts();

// Another tab removed a library layer: its count goes here too.
globalThis.addEventListener?.('storage', (event) => {
  if (event.key !== LAST_LOADED_KEY) return;
  let saved;
  try {
    saved = JSON.parse(event.newValue || '{}');
  } catch {
    return;
  }
  for (const [id, value] of Object.entries(saved ?? {}))
    if (value?.removed) lastLoadedCounts.drop(id, false);
});

/**
 * Keep each item layer's loaded count while it is on; a confirmed loaded zero (complete, read after the kept count) forgets it.
 * @param {{id: string, enabled?: boolean, stats?: object}[]} rows The data manager's rows (getAll()).
 * @param {(id: string) => boolean} isItemsLayer
 */
export function recordLoadedCounts(rows, isItemsLayer) {
  const now = Date.now();
  for (const row of rows) {
    const stats = row?.stats;
    // A count of something else (marked cities) is not the layer's, and a
    // layer Data Layers does not list never gets a tile.
    if (
      !row?.enabled ||
      row.showInTogglePanel === false ||
      stats?.countNoun ||
      !Number.isFinite(stats?.count) ||
      !isItemsLayer(row.id)
    )
      continue;
    const at = Number.isFinite(stats.lastUpdate)
      ? stats.lastUpdate
      : stats.loadedAt;
    if (stats.count > 0)
      lastLoadedCounts.set(row.id, {
        count: stats.count,
        at: Number.isFinite(at) ? at : now,
        seenAt: now,
      });
    else if (
      !stats.loading &&
      !stats.error &&
      !stats.stale &&
      !stats.partial &&
      !stats.sourceUnavailable &&
      Number.isFinite(at)
    )
      lastLoadedCounts.forget(row.id, at, now);
  }
}
