import { computed, reactive, ref, shallowReactive, watch } from 'vue';
import { msg } from '../i18n/index.js';
import { LOCAL_ONLY_LAYER_METADATA } from '../data/localOnlyLayers.js';
import { CONTEXT_SHOW_VIEW_EVENT } from './contextEvents.js';
import { keepsFullLoad } from './contextNearby.js';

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

/** The layers behind each list. */
const LIST_LAYERS = Object.freeze({
  news: ['news'],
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
// even while no updated tab is open. Its verified entries are kept here too;
// removal marks stay in the shared entry, which older releases honor.
const VERIFIED_KEY = 'gevLastLoadedCounts.v2';
// A clear has its own timestamped key, so it can't replace a concurrent load
// (or a later clear) while storage is being updated in another tab.
const VERIFIED_ZERO_PREFIX = `${VERIFIED_KEY}.zero:`;
const RETIRED_ZERO_PREFIX = `${VERIFIED_ZERO_PREFIX}retired:`;
const SATELLITES = 'satellites';
// A count older than this says little about the layer now: it is dropped.
export const LAST_LOADED_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
// Local-only layers hold this machine's receiver data or this session's places.
const LOCAL_ONLY = new Set(LOCAL_ONLY_LAYER_METADATA.map(({ id }) => id));

// Removing Starlink can complete later than the original core load.
const validCompletion = (at, now) =>
  at == null || (Number.isFinite(at) && at <= now);

const validTimes = (value, now) =>
  Number.isFinite(value?.seenAt) &&
  value.seenAt <= now &&
  validCompletion(value.completedAt, now);

const fresh = (value, now) =>
  validTimes(value, now) && now - value.seenAt < LAST_LOADED_MAX_AGE_MS;

function freshCounts(saved, now, retiredZeros, storage, reclaim) {
  const ignoreSatellitesZero = ignoresVerifiedZero(
    saved[SATELLITES],
    now,
    retiredZeros,
    storage,
    reclaim,
  );
  return Object.entries(saved).filter(
    ([id, value]) =>
      !LOCAL_ONLY.has(id) &&
      !(id === SATELLITES && ignoreSatellitesZero) &&
      // A removal mark holds, whatever its age, until the layer is added again.
      (value?.removed === true ||
        (fresh(value, now) &&
          Number.isFinite(value.count) &&
          value.count >= 0 &&
          Number.isFinite(value.at))),
  );
}

/** What storage holds, as a plain object. */
function readSaved(storage, key = LAST_LOADED_KEY) {
  const parsed = JSON.parse(storage?.getItem(key) || '{}');
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? parsed
    : {};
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

const isFreshZero = (zero, now) =>
  zero?.count === 0 && Number.isFinite(zero.at) && fresh(zero, now);
const verifiedZeroKey = (zero) =>
  `${VERIFIED_ZERO_PREFIX}${zero.at}:${zero.seenAt}`;
const retiredZeroKey = (zero) => `${RETIRED_ZERO_PREFIX}${zero.at}`;

function ignoresVerifiedZero(
  zero,
  now,
  retiredZeros,
  storage,
  reclaim = (at) => readVerifiedZeros(storage, now, retiredZeros, at),
) {
  if (
    zero?.count !== 0 ||
    !Number.isFinite(zero.at) ||
    !Number.isFinite(zero.seenAt)
  )
    return false;
  const retired =
    zero.at > now || zero.seenAt > now || retiredZeros.has(zero.at);
  if (retired) retiredZeros.add(zero.at);
  try {
    storage ??= globalThis.localStorage;
    const key = retiredZeroKey(zero);
    if (storage?.getItem(key) != null) {
      retiredZeros.add(zero.at);
      return true;
    }
    // Retire the snapshot itself. An older tab can observe it again, even
    // after the ordinary count expiry, with a different seenAt.
    if (retired && storage) {
      try {
        storage.setItem(key, '1');
      } catch {
        // At quota, the obsolete marker can make room without changing
        // either count map, which may already contain a newer write.
        const obsolete = verifiedZeroKey(zero);
        if (storage.getItem(obsolete) != null) {
          storage.removeItem(obsolete);
        } else if (reclaim) {
          // A legacy clear may have no marker of its own. Reclaim from
          // older clears or other observations of this same snapshot.
          reclaim(zero.at);
        } else return true;
        storage.setItem(key, '1');
      }
    }
    return retired;
  } catch {
    return retired;
  }
}

function readVerifiedZeros(storage, now, retiredZeros, retiringAt) {
  const candidates = [];
  for (let i = (storage?.length ?? 0) - 1; i >= 0; i--) {
    const key = storage.key(i);
    if (
      !key?.startsWith(VERIFIED_ZERO_PREFIX) ||
      key.startsWith(RETIRED_ZERO_PREFIX)
    )
      continue;
    try {
      const candidate = readSaved(storage, key);
      if (
        (candidate.count === 0 && candidate.at === retiringAt) ||
        ignoresVerifiedZero(candidate, now, retiredZeros, storage, false) ||
        !isFreshZero(candidate, now)
      )
        storage.removeItem(key);
      else candidates.push(candidate);
    } catch {
      // A malformed or blocked entry cannot retire a load.
    }
  }
  // An observation later in the scan can retire an earlier observation
  // of the same snapshot. Choose the winner after all retirements.
  return candidates.filter(
    (candidate) =>
      !ignoresVerifiedZero(candidate, now, retiredZeros, storage, false),
  );
}

function saveVerifiedZero(zero) {
  try {
    globalThis.localStorage?.setItem(
      verifiedZeroKey(zero),
      JSON.stringify(zero),
    );
  } catch {
    // If storage is blocked, the clear still holds in this tab.
  }
}

function readLastLoaded(now, retiredZeros) {
  let storage, saved;
  try {
    storage = globalThis.localStorage;
    saved = readSaved(storage);
  } catch {
    return { kept: [] };
  }
  let verified = {};
  try {
    verified = readSaved(storage, VERIFIED_KEY);
  } catch {
    // Unreadable: the shared entry is the fallback.
  }
  const kept = new Map(freshCounts(saved, now, retiredZeros, storage));
  // A removal mark in the shared entry clears the verified one.
  const verifiedCandidate = freshCounts(
    verified,
    now,
    retiredZeros,
    storage,
  ).find(
    ([id, value]) =>
      id === SATELLITES && !value.removed && !kept.get(id)?.removed,
  )?.[1];
  let zero;
  for (const candidate of readVerifiedZeros(storage, now, retiredZeros))
    if (replaces(zero, candidate)) zero = candidate;
  if (
    ignoresVerifiedZero(kept.get(SATELLITES), now, retiredZeros, storage, false)
  )
    kept.delete(SATELLITES);
  const shared = kept.get(SATELLITES);
  // Filter expired entries without rewriting a snapshot that another tab
  // may already have replaced. A library removal still clears its load.
  if (shared?.removed) dropVerified(SATELLITES, retiredZeros);
  const verifiedLoad = ignoresVerifiedZero(
    verifiedCandidate,
    now,
    retiredZeros,
    storage,
    false,
  )
    ? undefined
    : verifiedCandidate;
  if (verifiedLoad?.count === 0 && replaces(zero, verifiedLoad))
    zero = verifiedLoad;
  if (
    shared?.count === 0 &&
    replaces(verifiedLoad, shared) &&
    replaces(zero, shared)
  ) {
    zero = shared;
    saveVerifiedZero(zero);
  }
  if (!shared?.removed && zero && replaces(shared, zero))
    kept.set(SATELLITES, zero);
  // The shared entry wins only with a newer zero or verified load.
  if (
    verifiedLoad &&
    !(zero && replaces(verifiedLoad, zero)) &&
    (!kept.has(SATELLITES) || !replaces(verifiedLoad, kept.get(SATELLITES)))
  )
    kept.set(SATELLITES, verifiedLoad);
  return { kept: [...kept], zero };
}

const readTime = (value) =>
  value.complete === true ? (value.completedAt ?? value.seenAt) : value.at;

// Older tabs saved partial Satellites counts. A confirmed zero still clears
// an earlier load, but an unverified positive cannot replace one.
const isConfirmed = (entry) => entry?.count === 0 || entry?.complete === true;

const prefersComplete = (load, other) =>
  load.complete === true &&
  load.count > 0 &&
  other.complete !== true &&
  other.count > 0;

/** A later read wins. Catalog changes can share a completion timestamp. */
function replaces(kept, value) {
  if (!Number.isFinite(kept?.at)) return true;
  if (prefersComplete(kept, value)) return false;
  if (prefersComplete(value, kept)) return true;
  // A repeated observation without a completion time cannot renew a load.
  if (
    value.complete === true &&
    kept.complete === true &&
    value.completedAt == null &&
    value.at === kept.at &&
    value.count === kept.count
  )
    return false;
  const elapsed = readTime(value) - readTime(kept);
  if (elapsed !== 0) return elapsed > 0;
  if (value.complete === true)
    return kept.complete !== true || value.count !== kept.count;
  if (kept.complete === true) return false;
  return value.count > 0 && kept.count > 0;
}

/** A key's fresh entries; unreadable storage starts afresh. */
function readFresh(storage, key, retiredZeros, reclaim) {
  try {
    return Object.fromEntries(
      freshCounts(
        readSaved(storage, key),
        Date.now(),
        retiredZeros,
        storage,
        reclaim,
      ),
    );
  } catch {
    return {};
  }
}

/**
 * Writes one layer's entry into what storage holds now, so other tabs'
 * layers stay; `null` deletes it. Satellites also writes its verified
 * entry, which decides the result. Returns false on storage failure and
 * null when another tab's entry takes precedence. An equivalent stored
 * zero is returned as-is so its original observation time is kept.
 */
function writeLastLoaded(id, value, retiredZeros) {
  let adopted;
  try {
    const storage = globalThis.localStorage;
    if (!storage) return false;
    const count = Boolean(value) && !value.removed;
    const keepFull = keepsFullLoad(id);
    const scan = keepFull && count && (value.count === 0 || value.complete);
    const now = Date.now();
    if (scan) {
      // A map can expose a future observation whose earlier journal entry
      // is still current. Give its retirement a chance to reclaim that
      // entry at quota before deciding what to keep.
      readFresh(storage, LAST_LOADED_KEY, retiredZeros);
      readFresh(storage, VERIFIED_KEY, retiredZeros);
    }
    // The scan can retire a clear or see another tab's write. Read the
    // maps afterwards and avoid another quota sweep between snapshots.
    const journal = scan ? readVerifiedZeros(storage, now, retiredZeros) : [];
    if (keepFull && ignoresVerifiedZero(value, now, retiredZeros, storage))
      return null;
    let reclaimed = false;
    const reclaimKnown = scan
      ? (at) => {
          // A legacy write can appear during the scan. Reclaim its known
          // observations if this map read is the first to retire it.
          for (const entry of journal) {
            if (entry.at !== at) continue;
            storage.removeItem(verifiedZeroKey(entry));
            reclaimed = true;
          }
        }
      : undefined;
    let saved = readFresh(storage, LAST_LOADED_KEY, retiredZeros, reclaimKnown);
    let verified = keepFull
      ? readFresh(storage, VERIFIED_KEY, retiredZeros, reclaimKnown)
      : null;
    if (journal.length) {
      // An older tab only writes the shared map. Check it again after the
      // verified map read before adopting or replacing a journaled clear.
      saved = readFresh(storage, LAST_LOADED_KEY, retiredZeros, reclaimKnown);
    }
    if (reclaimed) {
      // A peer may have written while retirement made room.
      saved = readFresh(storage, LAST_LOADED_KEY, retiredZeros, false);
      verified = readFresh(storage, VERIFIED_KEY, retiredZeros, false);
    }
    // A removal mark always writes; a count never overwrites a mark.
    if (count && saved[id]?.removed) return null;
    const writes = (kept) =>
      !count ||
      replaces(kept[id], value) ||
      (adopted &&
        kept[id]?.count === 0 &&
        kept[id].at === adopted.at &&
        kept[id].seenAt > adopted.seenAt);
    let wrote = null;
    if (keepFull) {
      const retired = (entry) =>
        ignoresVerifiedZero(entry, now, retiredZeros, storage, false);
      // Reading the second map can retire a clear from the first.
      if (retired(value)) return null;
      if (retired(verified[id])) delete verified[id];
      if (retired(saved[id])) delete saved[id];
      // A legacy partial is a fallback, never evidence against a clear.
      const entries = [
        verified[id],
        saved[id],
        ...journal.filter((entry) => !retired(entry)),
      ].filter(isConfirmed);
      if (value?.count === 0) {
        for (const existing of entries)
          if (
            existing.count === 0 &&
            existing.at === value.at &&
            (!adopted || existing.seenAt < adopted.seenAt)
          )
            adopted = existing;
        if (entries.some((entry) => replaces(adopted ?? value, entry)))
          return null;
        // The original clear already survives reload. Replaying it into the
        // maps could overwrite a peer update that landed after the read.
        if (
          adopted &&
          journal.some(
            (entry) =>
              entry.at === adopted.at && entry.seenAt === adopted.seenAt,
          )
        )
          return adopted;
      } else if (
        count &&
        entries.some((entry) => entry.count === 0 && replaces(value, entry))
      )
        return null;
      if (writes(verified)) {
        if (count) verified[id] = adopted ?? value;
        else delete verified[id];
        storage.setItem(VERIFIED_KEY, JSON.stringify(verified));
        wrote = true;
      } else if (!adopted) {
        // Only the verified winner can repair a legacy shared copy.
        if (JSON.stringify(verified[id]) !== JSON.stringify(value)) return null;
        wrote = true;
      }
    }
    // Older releases still read the shared entry.
    if (writes(saved)) {
      if (value) saved[id] = adopted ?? value;
      else delete saved[id];
      storage.setItem(LAST_LOADED_KEY, JSON.stringify(saved));
      if (!keepFull) wrote = true;
    }
    return adopted ?? wrote;
  } catch {
    // A matching clear remains authoritative if copying it fails.
    return adopted ?? false;
  }
}

/** Another tab marked a removal; its verified entry goes too. */
function dropVerified(id, retiredZeros) {
  try {
    const storage = globalThis.localStorage;
    const verified = readFresh(storage, VERIFIED_KEY, retiredZeros);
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
  // Remember retirement in this tab even when storage has no room for it.
  #retiredZeroTimes = new Set();
  #entries;
  #verifiedZero;

  constructor() {
    const { kept, zero } = readLastLoaded(Date.now(), this.#retiredZeroTimes);
    this.#verifiedZero = zero;
    this.#entries = shallowReactive(
      new Map(
        kept
          .filter(([, value]) => !value.removed)
          .map(([id, value]) => [id, { value, savedAt: value.seenAt }]),
      ),
    );
  }

  #refreshVerifiedZero(now, rejected = false) {
    const previous = this.#verifiedZero;
    const entry = this.#entries.get(SATELLITES);
    const current = entry?.value;
    const retiredBeforeRead = ignoresVerifiedZero(
      current,
      now,
      this.#retiredZeroTimes,
    );
    const { kept, zero } = readLastLoaded(now, this.#retiredZeroTimes);
    this.#verifiedZero = zero;
    const currentRetired =
      retiredBeforeRead ||
      ignoresVerifiedZero(current, now, this.#retiredZeroTimes);
    // A clear can supersede the load even when a later partial is visible.
    const canKeepCurrent =
      !rejected && !currentRetired && !(zero && replaces(current, zero));
    if (
      canKeepCurrent &&
      (!previous ||
        (zero && verifiedZeroKey(zero) === verifiedZeroKey(previous)))
    )
      return;
    const restored = kept.find(([id]) => id === SATELLITES)?.[1];
    // A clear retired during the write can leave no stronger stored winner.
    // Keep the unsaved load and its pending retry unless a removal,
    // superseding zero, or equal/newer stored load outranks it.
    if (
      rejected &&
      entry?.retry &&
      !currentRetired &&
      !(zero && replaces(current, zero)) &&
      !restored?.removed &&
      fresh(current, now) &&
      (!restored || replaces(restored, current))
    )
      return;
    if (
      canKeepCurrent &&
      !restored?.removed &&
      fresh(current, now) &&
      (!restored || !replaces(current, restored))
    )
      return;
    if (restored && !restored.removed)
      this.#entries.set(SATELLITES, {
        value: restored,
        savedAt: restored.seenAt,
      });
    else this.#entries.delete(SATELLITES);
  }

  #reconcileRetiredZero(now) {
    const current = this.#entries.get(SATELLITES)?.value;
    if (
      ignoresVerifiedZero(this.#verifiedZero, now, this.#retiredZeroTimes) ||
      (current !== this.#verifiedZero &&
        ignoresVerifiedZero(current, now, this.#retiredZeroTimes))
    )
      this.#refreshVerifiedZero(now);
  }

  #cleared(value, now) {
    this.#reconcileRetiredZero(now);
    return (
      fresh(this.#verifiedZero, now) && replaces(value, this.#verifiedZero)
    );
  }

  #receiveVerifiedZero(zero, now) {
    if (ignoresVerifiedZero(zero, now, this.#retiredZeroTimes)) {
      this.#reconcileRetiredZero(now);
      return false;
    }
    if (!isFreshZero(zero, now) || this.#cleared(zero, now)) return false;
    this.#verifiedZero = zero;
    if (this.#cleared(this.#entry(SATELLITES)?.value, now))
      this.#entries.set(SATELLITES, { value: zero, savedAt: zero.seenAt });
    return true;
  }

  /** The kept entry; one seen later than now (the clock went back) is dropped. */
  #entry(id) {
    const now = Date.now();
    if (keepsFullLoad(id)) this.#reconcileRetiredZero(now);
    const entry = this.#entries.get(id);
    if (entry && !validTimes(entry.value, now)) {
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
    this.#localLoads.clear();
    this.#retiredZeroTimes.clear();
    this.#verifiedZero = undefined;
    this.#entries.clear();
  }

  recent(id, now = Date.now()) {
    const value = this.get(id);
    return value && now - value.seenAt < LAST_LOADED_MAX_AGE_MS ? value : null;
  }

  /** Another tab already saved these entries. Keep their original load times. */
  receive(saved, previous, key = LAST_LOADED_KEY) {
    const now = Date.now();
    if (key.startsWith(VERIFIED_ZERO_PREFIX)) {
      if (saved.count === 0) this.#receiveVerifiedZero(saved, now);
      else if (
        this.#verifiedZero &&
        (verifiedZeroKey(this.#verifiedZero) === key ||
          retiredZeroKey(this.#verifiedZero) === key)
      )
        this.#refreshVerifiedZero(now);
      else this.#reconcileRetiredZero(now);
      return;
    }
    const incoming = freshCounts(saved, now, this.#retiredZeroTimes);
    this.#reconcileRetiredZero(now);
    for (const [id, value] of incoming) {
      if (value.removed) this.drop(id, false);
      else if (keepsFullLoad(id)) {
        if (this.#cleared(value, now)) continue;
        if (JSON.stringify(previous?.[id]) === JSON.stringify(value)) continue;
        // Keep the verified clear even if a newer partial is already visible.
        if (key === VERIFIED_KEY && value.count === 0) {
          this.#receiveVerifiedZero(value, now);
          continue;
        }
        const entry = this.#entries.get(id);
        const kept = entry?.value;
        if (fresh(kept, now)) {
          if (!replaces(kept, value)) {
            // Repair the shared copy too, unless a later write already won.
            if (prefersComplete(kept, value) && isCurrentWrite(id, value, key))
              this.#save(id, entry);
            continue;
          }
          if (
            kept.complete &&
            value.complete &&
            readTime(kept) === readTime(value) &&
            !isCurrentWrite(id, value, key)
          )
            continue;
        }
        this.#entries.set(id, { value, savedAt: value.seenAt });
        if (
          key === LAST_LOADED_KEY &&
          value.count === 0 &&
          this.#receiveVerifiedZero(value, now)
        )
          saveVerifiedZero(value);
      }
    }
  }

  #write(id, value) {
    const saved = writeLastLoaded(id, value, this.#retiredZeroTimes);
    // Storage events are only delivered to other tabs.
    if (!keepsFullLoad(id)) this.#reconcileRetiredZero(Date.now());
    // A peer can win before its storage event reaches this tab.
    else if (saved === null) this.#refreshVerifiedZero(Date.now(), true);
    return saved;
  }

  #save(id, entry) {
    const saved = this.#write(id, entry.value);
    if (saved) entry.savedAt = entry.value.seenAt;
    entry.retry = saved === false && entry.value.complete === true;
  }

  set(id, value) {
    const now = Date.now();
    if (
      LOCAL_ONLY.has(id) ||
      !validTimes(value, now) ||
      (keepsFullLoad(id) && this.#cleared(value, now))
    )
      return;
    const previous = this.#entry(id);
    if (value.complete === true) {
      const local = this.#localLoads.get(id);
      if (
        local &&
        local.at === value.at &&
        local.count === value.count &&
        local.completedAt === value.completedAt &&
        validTimes(local, now)
      ) {
        // Retry a failed write of this snapshot without renewing its age.
        if (previous?.retry && previous.value === local && fresh(local, now))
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
    if (LOCAL_ONLY.has(id)) return;
    const value = { count: 0, at, seenAt: seen };
    const keepFull = keepsFullLoad(id);
    const now = Date.now();
    if (keepFull && this.#verifiedZero?.at > at) this.#refreshVerifiedZero(now);
    const current = this.#entry(id)?.value;
    // A newer partial can stay visible without vetoing a confirmed clear.
    const previous =
      keepFull && !isConfirmed(current) ? this.#verifiedZero : current;
    if (
      (keepFull && ignoresVerifiedZero(value, now, this.#retiredZeroTimes)) ||
      ((!keepFull || fresh(previous, now)) && !replaces(previous, value))
    )
      return;
    const saved = this.#write(id, value);
    if (saved === null && keepFull) return;
    const accepted = saved?.count === 0 ? saved : value;
    if (keepFull) this.#receiveVerifiedZero(accepted, Date.now());
    else this.#entries.set(id, { value: accepted, savedAt: accepted.seenAt });
  }

  /**
   * A layer that is no longer registered: its count goes. With `mark`, a
   * removal mark tells other tabs not to store it again.
   */
  drop(id, mark = true) {
    this.#localLoads.delete(id);
    this.#entries.delete(id);
    if (mark) this.#write(id, { removed: true, seenAt: Date.now() });
    else if (keepsFullLoad(id)) dropVerified(id, this.#retiredZeroTimes);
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
  if (
    event.key !== LAST_LOADED_KEY &&
    event.key !== VERIFIED_KEY &&
    !event.key?.startsWith(VERIFIED_ZERO_PREFIX)
  )
    return;
  let saved, previous;
  try {
    saved = JSON.parse(event.newValue || '{}');
  } catch {
    return;
  }
  try {
    previous = JSON.parse(event.oldValue || '{}');
  } catch {
    // A valid write can replace unreadable storage.
  }
  lastLoadedCounts.receive(saved ?? {}, previous, event.key);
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
    const complete =
      Number.isFinite(at) &&
      !stats.countPending &&
      !stats.error &&
      !stats.stale &&
      !stats.partial &&
      !stats.sourceUnavailable;
    // Only a complete Satellites load replaces the kept count; dense mode
    // adds Starlink under the core timestamp.
    const keepFull = keepsFullLoad(row.id);
    if (
      keepFull &&
      (!complete ||
        stats.degraded ||
        !validCompletion(stats.countCompletedAt, now))
    )
      continue;
    const seenAt =
      keepFull && Number.isFinite(stats.countLoadedAt)
        ? stats.countLoadedAt
        : now;
    if (now - seenAt >= LAST_LOADED_MAX_AGE_MS) continue;
    if (stats.count > 0)
      lastLoadedCounts.set(row.id, {
        count: stats.count,
        at: Number.isFinite(at) ? at : now,
        seenAt,
        ...(keepFull && { complete: true }),
        ...(keepFull &&
          Number.isFinite(stats.countCompletedAt) && {
            completedAt: stats.countCompletedAt,
          }),
      });
    else if (!stats.loading && complete)
      lastLoadedCounts.forget(row.id, at, now);
  }
}
