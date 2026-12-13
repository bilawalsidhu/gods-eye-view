import { defineStore } from 'pinia';
import { markRaw, ref, shallowRef, watch } from 'vue';
import { browserStorage } from '../../browserStorage.js';

/** How long the notice that a pin went stays, once nothing holds it. */
const NOTICE_MS = 8000;

/**
 * Where pinned places and views are kept for the next visit, in grid
 * order. Other pins last only for the page: a camera's frame, a photo's
 * credit and a station's stream belong to a feed that may be gone.
 */
const SAVED_KEY = 'gev.pinnedPlaces';
const SAVED_KINDS = new Set(['place', 'view']);

const onEarth = (at) =>
  typeof at?.lat === 'number' &&
  typeof at.lon === 'number' &&
  Math.abs(at.lat) <= 90 &&
  Math.abs(at.lon) <= 180;

/** Whether a saved entry is a place or view pin the grid can draw and open. */
function isSavedPin(pin) {
  if (
    !SAVED_KINDS.has(pin?.kind) ||
    typeof pin.key !== 'string' ||
    typeof pin.title !== 'string' ||
    !onEarth(pin.identity) ||
    (pin.map != null && !(onEarth(pin.map) && Number.isInteger(pin.map.zoom)))
  )
    return false;
  return (
    pin.kind === 'place' ||
    (onEarth(pin.pose) && Number.isFinite(pin.pose.height))
  );
}

/** The saved places and views, or none when nothing readable is saved. */
function readSaved() {
  try {
    const saved = JSON.parse(browserStorage()?.getItem(SAVED_KEY) || '{}');
    const keys = new Set();
    return (Array.isArray(saved?.pins) ? saved.pins : [])
      .filter(
        (pin) => isSavedPin(pin) && !keys.has(pin.key) && keys.add(pin.key),
      )
      .map(markRaw);
  } catch {
    return [];
  }
}

function writeSaved(pins) {
  try {
    browserStorage()?.setItem(
      SAVED_KEY,
      JSON.stringify({ pins: pins.filter((pin) => SAVED_KINDS.has(pin.kind)) }),
    );
  } catch {
    // Blocked or full: the pins still hold for this visit.
  }
}

/**
 * What is pinned to Context's Pinned tab: camera feeds, street-level photos, radio
 * stations, places and any other picked item, oldest first. There is no
 * limit: the grid scrolls. Every pin is a still: a camera's last
 * frame, a photo's picture, a station's name, a moving item's last
 * position, a place's map. Nothing plays or polls from Pinned; tapping a pin
 * opens its card on Inspect. Unpinning says what went and offers Undo. Pins
 * stay until they are unpinned; nothing docks on the globe. The Pinned tab shows while the grid has pins.
 * Places and views are saved locations: they are still pinned after a reload.
 */
export const usePinnedStore = defineStore('gev-pinned', () => {
  /**
   * `[{key, kind, title, icon, identity, station?, pose?, map?}]`, oldest first.
   * `kind` is 'camera', 'street', 'station', 'place', 'item' or 'view';
   * `identity` opens the item's card, and a view's `pose` is the camera it
   * flies back to. A map pin keeps its captured coordinates and zoom in `map`.
   */
  const pins = ref(readSaved());
  // Every change replaces the list, so this sees each one as it happens.
  watch(pins, writeSaved, { flush: 'sync' });
  /** The tab Context shows while something is pinned. */
  const tab = ref('inspect');
  /**
   * The pin that was last unpinned, `{removed, index, still}`, or every pin
   * Clear all took, `{all: [{pin, still}]}`, while its Undo is offered;
   * null otherwise.
   */
  const unpinned = shallowRef(null);
  let noticeTimer = 0;

  const pinFor = (key) => pins.value.find((pin) => pin.key === key);
  const isPinned = (key) => Boolean(pinFor(key));

  /**
   * The still each pin shows, by pin key: the picture a camera or a photo
   * showed when it was pinned, so its tile never asks for a new one.
   */
  const stills = ref({});
  function setStill(pin, url) {
    if (
      !pin ||
      !url ||
      pinFor(pin.key) !== pin ||
      stills.value[pin.key] === url
    )
      return;
    stills.value = { ...stills.value, [pin.key]: url };
  }
  const stillOf = (key) => stills.value[key] || '';
  function dropStill(key) {
    if (!stills.value[key]) return;
    const { [key]: _gone, ...rest } = stills.value;
    stills.value = rest;
  }

  function clearNotice() {
    clearTimeout(noticeTimer);
    unpinned.value = null;
  }

  /**
   * Pin an item, with the still its tile shows (`entry.still`), if any.
   * @returns {boolean} Whether it was added (false when already pinned).
   */
  function pin(entry) {
    if (!entry?.key || isPinned(entry.key)) return false;
    const { still, ...kept } = entry;
    const last = unpinned.value;
    const repinned = last?.removed?.key === entry.key;
    const previous = repinned
      ? { pin: last.removed, still: last.still }
      : last?.all?.find(({ pin }) => pin.key === entry.key);
    if (!still && previous?.still && previous.pin.photoCredit)
      kept.photoCredit = previous.pin.photoCredit;
    if (!kept.photo && previous?.pin.photo) {
      kept.photo = previous.pin.photo;
      // The record is gone: the credit saved with it is the only one.
      if (previous.pin.photoCredit) kept.photoCredit = previous.pin.photoCredit;
    }
    pins.value = [...pins.value, markRaw(kept)];
    setStill(kept, still || previous?.still);
    if (repinned) clearNotice();
    return true;
  }

  /**
   * Hold the notice while the pointer or focus is on it (so Undo stays
   * reachable); it goes NOTICE_MS after both have left.
   * @param {'pointer'|'focus'} by
   * @param {boolean} held
   */
  const holds = new Set();
  function holdNotice(by, held) {
    if (held) holds.add(by);
    else holds.delete(by);
    if (!unpinned.value) return;
    clearTimeout(noticeTimer);
    if (!holds.size) noticeTimer = setTimeout(clearNotice, NOTICE_MS);
  }
  /** Drop every hold (the notice left the screen) and start its countdown. */
  function releaseNotice() {
    holds.clear();
    holdNotice('pointer', false);
  }

  /**
   * Put back what was last unpinned, where it was, with its still: one pin,
   * or every pin Clear all took.
   */
  function undo() {
    const last = unpinned.value;
    if (!last) return;
    // Undo leaves with its notice while the pointer or focus is on it, and
    // a browser may then send no pointerleave or focusout: a stale hold
    // would keep the next notice up for good.
    holds.clear();
    clearNotice();
    if (last.all) {
      const back = last.all.filter((entry) => !isPinned(entry.pin.key));
      pins.value = [...back.map((entry) => entry.pin), ...pins.value];
      for (const entry of back)
        if (entry.still) setStill(entry.pin, entry.still);
      return;
    }
    if (isPinned(last.removed.key)) return;
    const next = [...pins.value];
    next.splice(Math.min(last.index, next.length), 0, last.removed);
    pins.value = next;
    if (last.still) setStill(last.removed, last.still);
  }

  function unpin(key) {
    const index = pins.value.findIndex((pin) => pin.key === key);
    if (index < 0) return;
    const removed = pins.value[index];
    const still = stillOf(key);
    pins.value = pins.value.filter((pin) => pin.key !== key);
    dropStill(key);
    clearNotice();
    unpinned.value = { removed, index, still };
    if (!holds.size) noticeTimer = setTimeout(clearNotice, NOTICE_MS);
    if (!pins.value.length) tab.value = 'inspect';
  }

  /** Unpin everything at once; Undo puts it all back. */
  function clearAll() {
    if (!pins.value.length) return;
    const all = pins.value.map((entry) => ({
      pin: entry,
      still: stillOf(entry.key),
    }));
    for (const entry of all) dropStill(entry.pin.key);
    pins.value = [];
    clearNotice();
    unpinned.value = { all, removed: { title: '' } };
    if (!holds.size) noticeTimer = setTimeout(clearNotice, NOTICE_MS);
    tab.value = 'inspect';
  }

  /** Pin it, or unpin it when it is pinned already. */
  function toggle(entry) {
    if (isPinned(entry?.key)) unpin(entry.key);
    else pin(entry);
  }

  function show(which) {
    tab.value = which === 'pinned' && pins.value.length ? 'pinned' : 'inspect';
  }

  return {
    pins,
    tab,
    unpinned,
    isPinned,
    pinFor,
    stillOf,
    setStill,
    pin,
    unpin,
    clearAll,
    toggle,
    undo,
    show,
    clearNotice,
    holdNotice,
    releaseNotice,
  };
});
