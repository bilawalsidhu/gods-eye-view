import { computed, reactive, ref, shallowReactive, watch } from 'vue';
import { msg } from '../i18n/index.js';
import { LOCAL_ONLY_LAYER_METADATA } from '../data/localOnlyLayers.js';
import { CONTEXT_SHOW_VIEW_EVENT } from './contextEvents.js';
import {
  completeFullLoadStats,
  hasCompleteLoadedCount,
  keepsFullLoad,
} from './contextNearby.js';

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

// Each item layer's last loaded count, by layer id: `{count, at, seenAt}`,
// plus `{complete: true, completedAt}` for complete Satellites loads.
// Satellites orders complete catalogs by `completedAt` since Starlink can
// finish after another tab's core poll. `at` still dates the core snapshot.
// Other layers order reads by `at` (the source's own time when it gives one).
// `seenAt`, when this browser saw the count, starts its week. Kept in the
// browser so a reload still shows what was loaded; storage that is blocked
// or full only loses that memory. A layer removed from the Data Library
// leaves `{removed: true, seenAt}`, kept whatever its age until the layer is
// added again (`undrop`): a tab still holding it stores no count for it
// meanwhile.
const LAST_LOADED_KEY = 'gevLastLoadedCounts';
// Older releases replace Satellites in the shared entry with partial counts,
// even while no updated tab is open. Complete Satellites entries are kept in
// `gevLastLoadedCounts.v2` too; removal marks stay in the shared entry, which
// older releases honor.
const VERIFIED_KEY = 'gevLastLoadedCounts.v2';
// A count older than this says little about the layer now: it is dropped.
export const LAST_LOADED_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
// Local-only layers hold this machine's receiver data or this session's places.
const LOCAL_ONLY = new Set(LOCAL_ONLY_LAYER_METADATA.map(({ id }) => id));

// A completion time is optional; when present it must not be in the future.
const validCompletion = (at, now) =>
  at == null || (Number.isFinite(at) && at <= now);

const validTimes = (id, value, now) =>
  Number.isFinite(value?.seenAt) &&
  value.seenAt <= now &&
  validCompletion(value.completedAt, now) &&
  !(value.count === 0 && keepsFullLoad(id) && value.at > now);

const fresh = (id, value, now) =>
  validTimes(id, value, now) && now - value.seenAt < LAST_LOADED_MAX_AGE_MS;

function freshCounts(saved, now) {
  return Object.entries(saved).filter(
    ([id, value]) =>
      !LOCAL_ONLY.has(id) &&
      // A removal mark holds, whatever its age, until the layer is added again.
      (value?.removed === true ||
        (fresh(id, value, now) &&
          Number.isFinite(value.count) &&
          value.count >= 0 &&
          Number.isFinite(value.at))),
  );
}

/** Parsed JSON value normalized to a plain object. */
function parseSaved(raw) {
  const parsed = JSON.parse(raw || '{}');
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? parsed
    : {};
}

/** What storage holds, as a plain object. */
function readSaved(storage, key = LAST_LOADED_KEY) {
  return parseSaved(storage?.getItem(key));
}

// An equal-time storage event can arrive after a later catalog change.
function isCurrentWrite(id, value, key) {
  try {
    const saved = readSaved(globalThis.localStorage, key);
    return JSON.stringify(saved[id]) === JSON.stringify(value);
  } catch {
    return false;
  }
}

function readLastLoaded(now) {
  let storage;
  try {
    storage = globalThis.localStorage;
  } catch {
    return [];
  }
  let saved = {};
  try {
    saved = readSaved(storage);
  } catch {
    // Unreadable shared map: still check the verified Satellites copy.
  }
  let verified = {};
  try {
    verified = readSaved(storage, VERIFIED_KEY);
  } catch {
    // Unreadable: the shared entry is the fallback.
  }
  const kept = new Map(freshCounts(saved, now));
  // Filter expired entries without rewriting a snapshot that another tab may
  // already have replaced. A removal mark in the shared entry clears the
  // verified entry too.
  for (const [id, value] of kept) {
    if (keepsFullLoad(id) && value?.removed) dropVerified(id);
  }
  // Verified entries win over partials and equal-time complete ties; the
  // shared entry wins only with a strictly newer confirmed load or zero.
  for (const [id, verifiedLoad] of freshCounts(verified, now)) {
    if (!keepsFullLoad(id) || verifiedLoad.removed || kept.get(id)?.removed)
      continue;
    const shared = kept.get(id);
    if (
      shared &&
      !shared.removed &&
      isConfirmed(shared) &&
      readTime(shared) !== readTime(verifiedLoad) &&
      replaces(verifiedLoad, shared)
    )
      kept.set(id, shared);
    else kept.set(id, verifiedLoad);
  }
  return [...kept];
}

const readTime = (value) =>
  value.complete === true ? (value.completedAt ?? value.at) : value.at;

// Older tabs saved partial Satellites counts. A confirmed zero still clears
// an earlier load, but an unverified positive cannot replace one.
const isConfirmed = (entry) => entry?.count === 0 || entry?.complete === true;

const prefersComplete = (load, other) =>
  load.complete === true &&
  load.count > 0 &&
  other.complete !== true &&
  other.count > 0;

/**
 * Precedence rules:
 * - Complete positive loads beat unverified partials.
 * - Otherwise later wins by `completedAt` (complete loads) or `at` (others).
 * - On equal-time ties, a complete load beats an unverified one and a
 *   different complete count replaces the kept one.
 * - Among unverified entries at the same timestamp, a positive count
 *   replaces a positive count, and a zero neither replaces nor is replaced.
 */
function replaces(kept, value) {
  if (!Number.isFinite(kept?.at)) return true;
  if (prefersComplete(kept, value)) return false;
  if (prefersComplete(value, kept)) return true;
  const elapsed = readTime(value) - readTime(kept);
  if (elapsed !== 0) return elapsed > 0;
  if (value.complete === true)
    return kept.complete !== true || value.count !== kept.count;
  if (kept.complete === true) return false;
  return value.count > 0 && kept.count > 0;
}

/** A key's fresh entries; unreadable storage starts afresh. */
function readFresh(storage, key) {
  try {
    return Object.fromEntries(freshCounts(readSaved(storage, key), Date.now()));
  } catch {
    return {};
  }
}

/**
 * Writes one layer's entry into what storage holds now, so other tabs'
 * layers stay; `null` deletes it. Layers with `keepsFullLoad` also write
 * `VERIFIED_KEY`, which decides the result. Returns false on storage failure
 * and null when another tab's entry takes precedence.
 */
function writeLastLoaded(id, value) {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return false;
    const count = Boolean(value) && !value.removed;
    const keepFull = keepsFullLoad(id);
    const saved = readFresh(storage, LAST_LOADED_KEY);
    const verified = keepFull ? readFresh(storage, VERIFIED_KEY) : null;
    // A removal mark always writes; a count never overwrites a mark.
    if (count && saved[id]?.removed) return null;
    const writes = (kept) => !count || replaces(kept[id], value);
    let wrote = null;
    if (keepFull) {
      // A legacy partial is a fallback, never evidence against a clear.
      const entries = [verified[id], saved[id]].filter(isConfirmed);
      if (
        count &&
        entries.some((entry) => entry.count === 0 && replaces(value, entry))
      )
        return null;
      if (writes(verified)) {
        if (count) verified[id] = value;
        else delete verified[id];
        storage.setItem(VERIFIED_KEY, JSON.stringify(verified));
        wrote = true;
      } else {
        // Only the verified winner can repair a legacy shared copy.
        if (JSON.stringify(verified[id]) !== JSON.stringify(value)) return null;
        wrote = true;
      }
    }
    // Older releases still read the shared entry.
    if (writes(saved)) {
      if (value) saved[id] = value;
      else delete saved[id];
      storage.setItem(LAST_LOADED_KEY, JSON.stringify(saved));
      if (!keepFull) wrote = true;
    }
    return wrote;
  } catch {
    return false;
  }
}

/** Drop a removed layer's verified entry. */
function dropVerified(id) {
  try {
    const storage = globalThis.localStorage;
    const verified = readFresh(storage, VERIFIED_KEY);
    if (!(id in verified)) return;
    delete verified[id];
    storage.setItem(VERIFIED_KEY, JSON.stringify(verified));
  } catch {
    // The next startup drops it under the mark.
  }
}

class StoredCounts {
  // A peer's load can replace the shared entry while this tab still reports
  // its original catalog. Observing it again is not a new completion.
  #localLoads = new Map();
  #entries;

  constructor() {
    const kept = readLastLoaded(Date.now());
    this.#entries = shallowReactive(
      new Map(
        kept
          .filter(([, value]) => !value.removed)
          .map(([id, value]) => [id, { value, savedAt: value.seenAt }]),
      ),
    );
  }

  #syncFromStorage(id, now) {
    const restored = readLastLoaded(now).find(
      ([layerId]) => layerId === id,
    )?.[1];
    if (restored && !restored.removed)
      this.#entries.set(id, { value: restored, savedAt: restored.seenAt });
    else this.#entries.delete(id);
  }

  /** The kept entry when valid at `now` (pure so computed reads never mutate). */
  #entry(id, now = Date.now()) {
    const entry = this.#entries.get(id);
    return entry && validTimes(id, entry.value, now) ? entry : undefined;
  }

  get(id) {
    const value = this.#entry(id)?.value;
    return value?.count > 0 ? value : undefined;
  }

  /** For tests: forget every kept count in memory. */
  clear() {
    this.#localLoads.clear();
    this.#entries.clear();
  }

  recent(id, now = Date.now()) {
    const value = this.get(id);
    return value && now - value.seenAt < LAST_LOADED_MAX_AGE_MS ? value : null;
  }

  /** Another tab already saved these entries. Keep their original load times. */
  receive(saved, previous, key = LAST_LOADED_KEY) {
    const now = Date.now();
    const incoming = freshCounts(saved, now);
    for (const [id, value] of incoming) {
      if (value.removed) this.drop(id, false);
      else if (keepsFullLoad(id)) {
        if (JSON.stringify(previous?.[id]) === JSON.stringify(value)) continue;
        const entry = this.#entries.get(id);
        const kept = entry?.value;
        if (fresh(id, kept, now)) {
          if (
            !replaces(kept, value) ||
            (isConfirmed(kept) && !isConfirmed(value))
          ) {
            // Repair the shared copy too, unless a later write already won.
            if (
              (prefersComplete(kept, value) ||
                (kept.count === 0 && !isConfirmed(value))) &&
              isCurrentWrite(id, value, key)
            )
              this.#save(id, entry);
            continue;
          }
          if (
            kept.complete &&
            value.complete &&
            readTime(kept) === readTime(value)
          ) {
            let authoritativeKey = key;
            try {
              if (id in readSaved(globalThis.localStorage, VERIFIED_KEY))
                authoritativeKey = VERIFIED_KEY;
            } catch {
              // Storage unreadable: fall back to the event's key.
            }
            if (!isCurrentWrite(id, value, authoritativeKey)) continue;
          }
        }
        this.#entries.set(id, { value, savedAt: value.seenAt });
        if (
          value.count === 0 &&
          key === LAST_LOADED_KEY &&
          isCurrentWrite(id, value, key)
        )
          this.#write(id, value);
      }
    }
  }

  #write(id, value) {
    const saved = writeLastLoaded(id, value);
    // A peer can win before its storage event reaches this tab.
    if (keepsFullLoad(id) && saved === null)
      this.#syncFromStorage(id, Date.now());
    return saved;
  }

  #save(id, entry) {
    const saved = this.#write(id, entry.value);
    if (saved) entry.savedAt = entry.value.seenAt;
    entry.retry = saved === false && entry.value.complete === true;
  }

  set(id, value) {
    const now = Date.now();
    if (LOCAL_ONLY.has(id) || !validTimes(id, value, now)) return;
    const previous = this.#entry(id, now);
    if (value.complete === true) {
      const local = this.#localLoads.get(id);
      if (
        local &&
        local.at === value.at &&
        local.count === value.count &&
        local.completedAt === value.completedAt &&
        validTimes(id, local, now)
      ) {
        // Retry a failed write of this snapshot without renewing its age.
        if (
          previous?.retry &&
          previous.value === local &&
          fresh(id, local, now)
        )
          this.#save(id, previous);
        return;
      }
      this.#localLoads.set(id, value);
    }
    if (previous && !replaces(previous.value, value)) return;
    const entry = { value, savedAt: previous?.savedAt };
    this.#entries.set(id, entry);
    // Persist each new complete Satellites load immediately. Identical
    // snapshots are already skipped above, so they cannot flush a delayed write.
    if (
      !value.complete &&
      previous?.value.count === value.count &&
      entry.savedAt !== undefined &&
      Math.abs(value.seenAt - entry.savedAt) < 60_000
    )
      return;
    this.#save(id, entry);
  }

  forget(id, at, seen) {
    if (LOCAL_ONLY.has(id) || keepsFullLoad(id)) return;
    const value = { count: 0, at, seenAt: seen };
    if (!Number.isFinite(at) || !validTimes(id, value, Date.now())) return;
    const previous = this.#entry(id)?.value;
    if (!replaces(previous, value)) return;
    this.#write(id, value);
    this.#entries.set(id, { value, savedAt: value.seenAt });
  }

  /**
   * A layer that is no longer registered: its count goes. With `mark`, a
   * removal mark tells other tabs not to store it again.
   */
  drop(id, mark = true) {
    this.#localLoads.delete(id);
    this.#entries.delete(id);
    if (mark) this.#write(id, { removed: true, seenAt: Date.now() });
    else if (keepsFullLoad(id)) dropVerified(id);
  }

  /** A library layer added again takes counts again. */
  undrop(id) {
    try {
      if (readSaved(globalThis.localStorage)[id]?.removed)
        this.#write(id, null);
    } catch {
      // Unreadable storage holds no mark to lift.
    }
  }
}
export const lastLoadedCounts = new StoredCounts();

globalThis.addEventListener?.('storage', (event) => {
  if (event.key !== LAST_LOADED_KEY && event.key !== VERIFIED_KEY) return;
  let saved, previous;
  try {
    saved = parseSaved(event.newValue);
  } catch {
    return;
  }
  try {
    previous = parseSaved(event.oldValue);
  } catch {
    // A valid write can replace unreadable storage.
  }
  lastLoadedCounts.receive(saved, previous, event.key);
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
    const complete = hasCompleteLoadedCount(stats);
    // Only a complete Satellites load replaces the kept count; dense mode
    // adds Starlink under the core timestamp.
    const keepFull = keepsFullLoad(row.id);
    const fullLoad = keepFull ? completeFullLoadStats(stats) : null;
    if (keepFull && !fullLoad) continue;
    const seenAt =
      keepFull && Number.isFinite(stats.countLoadedAt)
        ? stats.countLoadedAt
        : now;
    if (now - seenAt >= LAST_LOADED_MAX_AGE_MS) continue;
    const readAt = fullLoad ? fullLoad.at : Number.isFinite(at) ? at : now;
    if (stats.count > 0)
      lastLoadedCounts.set(row.id, {
        count: stats.count,
        at: readAt,
        seenAt,
        ...(fullLoad && {
          complete: true,
          completedAt: fullLoad.completedAt,
        }),
      });
    else if (!stats.loading && complete)
      lastLoadedCounts.forget(row.id, at, now);
  }
}
