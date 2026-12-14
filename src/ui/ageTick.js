// One clock for every shown age ("3M AGO", "Updated 3 min ago"): each age a
// surface words notes itself here, and a single timer fires when the
// soonest of them would read differently (each second under a minute, each
// minute under an hour, then each hour, then each day). Surfaces listening
// re-word only what shows an age. With no age shown, nothing runs.

const SECOND_MS = 1000;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAYS_AFTER_MS = 48 * HOUR_MS;
const DAY_MS = 86_400_000;

const listeners = new Set();
let timer = null;
let dueAt = Infinity;
let noted = 0;

/** How long until an age of `ms` reads differently, ms. */
function untilNextCount(ms) {
  const step =
    ms < MINUTE_MS
      ? SECOND_MS
      : ms < HOUR_MS
        ? MINUTE_MS
        : ms < DAYS_AFTER_MS
          ? HOUR_MS
          : DAY_MS;
  return step - (ms % step);
}

function fire() {
  timer = null;
  dueAt = Infinity;
  for (const listener of [...listeners]) listener();
}

/**
 * Note an age a surface is showing, so the clock fires when it would read
 * differently. Cheap enough for a per-frame caller: it re-arms only for a
 * sooner change.
 * @param {number} ms The age shown, ms.
 * @param {number} [now] Wall clock, ms.
 */
export function noteShownAge(ms, now = Date.now()) {
  if (!Number.isFinite(ms)) return;
  noted++;
  if (listeners.size === 0) return;
  // A little past the change, so the age is read after it.
  const at = now + untilNextCount(Math.max(0, ms)) + 20;
  if (at >= dueAt - 20) return;
  if (timer !== null) clearTimeout(timer);
  dueAt = at;
  timer = setTimeout(fire, at - now);
  timer?.unref?.();
}

/**
 * How many ages have been noted so far: a surface compares it before and
 * after wording a row to learn whether that row shows an age.
 * @returns {number}
 */
export function shownAgeCount() {
  return noted;
}

/**
 * Listen for the moment a shown age would read differently.
 * @param {() => void} listener
 * @returns {() => void} Stops listening.
 */
export function onAgeTick(listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== null) {
      clearTimeout(timer);
      timer = null;
      dueAt = Infinity;
    }
  };
}
