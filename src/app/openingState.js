/**
 * Whether an opening plays on this page, and who hears it start and end.
 * Kept apart from ./openingIntro.js, which plays Core's own, so renderer code
 * can read it without importing the camera bridge that module reaches.
 */

/** Openings in progress on this page. */
let playing = 0;
const openingListeners = new Set();

/** Tell subscribers whether an opening plays now. */
export function notifyOpeningListeners() {
  const active = playing > 0;
  for (const listener of [...openingListeners]) {
    try {
      listener(active);
    } catch {
      // ignore subscriber errors
    }
  }
}

/**
 * Whether an opening is playing: the far start shows the globe as a speck,
 * which the globe-in-view recovery would otherwise turn the camera back to.
 */
export function openingPlaying() {
  return playing > 0;
}

/**
 * Mark an opening as playing until the returned release is called, for one
 * Core does not play itself (a host's own intro): `openingPlaying()` is true
 * and subscribers hear it start and end. Releasing twice releases once.
 */
export function holdOpening() {
  playing += 1;
  notifyOpeningListeners();
  let held = true;
  return ({ notify = true } = {}) => {
    if (!held) return;
    held = false;
    playing -= 1;
    if (notify) notifyOpeningListeners();
  };
}

/** Subscribe to opening start/end transitions. */
export function subscribeOpeningState(listener) {
  if (typeof listener !== 'function') return () => {};
  openingListeners.add(listener);
  return () => openingListeners.delete(listener);
}
