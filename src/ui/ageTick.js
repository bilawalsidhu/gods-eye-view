// One clock for the ages surfaces show against the wall clock ("3M AGO",
// "Updated 3 min ago"). A surface that shows ages words them inside
// `collectShownAges`; each age worded there arms a single timer for when the
// soonest of them would read differently (each second under a minute, each
// minute under an hour, then each hour, then each day), and the surface
// re-words what showed one when it fires. Wording an age anywhere else
// registers nothing, and an age counted to a world time that does not move
// with the wall clock is not collected: it re-words when that time changes.
// Nothing runs with no age shown, or while the page is hidden.

const SECOND_MS = 1000;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAYS_AFTER_MS = 48 * HOUR_MS;
const DAY_MS = 86_400_000;
/** The soonest the clock fires again, so it can never spin. */
const MIN_DELAY_MS = SECOND_MS;
/** Read the age a little past its change, so it reads the new count. */
const SETTLE_MS = 20;

const listeners = new Set();
let timer = null;
let dueAt = Infinity;
let owedWhileHidden = false;
let collecting = 0;
let collected = false;
// Inside a world-clock collection: ages are noted, never armed.
let worldClockAges = false;
let watchingVisibility = false;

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

const pageHidden = () =>
  typeof document !== 'undefined' && document.hidden === true;

function fire() {
  timer = null;
  dueAt = Infinity;
  if (pageHidden()) {
    owedWhileHidden = true;
    return;
  }
  for (const listener of [...listeners]) listener();
}

function onVisibility() {
  if (pageHidden() || !owedWhileHidden) return;
  owedWhileHidden = false;
  fire();
}

function watchVisibility(on) {
  if (
    typeof globalThis.document?.addEventListener !== 'function' ||
    on === watchingVisibility
  )
    return;
  watchingVisibility = on;
  if (on) document.addEventListener('visibilitychange', onVisibility);
  else document.removeEventListener('visibilitychange', onVisibility);
}

function arm(ms, now) {
  const delay = Math.max(MIN_DELAY_MS, untilNextCount(ms) + SETTLE_MS);
  const at = now + delay;
  if (at >= dueAt) return;
  if (timer !== null) clearTimeout(timer);
  dueAt = at;
  timer = setTimeout(fire, delay);
  timer?.unref?.();
}

/**
 * Note an age being worded. It counts only inside `collectShownAges`, where
 * a surface showing it against the wall clock words it; anywhere else this
 * does nothing, so wording an age stays free of side effects.
 * @param {number} ms The age, ms.
 * @param {number} [now] Wall clock, ms.
 */
export function noteShownAge(ms, now = Date.now()) {
  if (collecting === 0 || !Number.isFinite(ms)) return;
  collected = true;
  if (!worldClockAges && listeners.size > 0) arm(Math.max(0, ms), now);
}

/**
 * Word what a surface shows, noting the ages worded in it.
 * @template T
 * @param {() => T} run Words the surface's text.
 * @param {{ worldClock?: boolean }} [options] `worldClock`: the ages count
 *   to a world time, which re-words them when it changes, so they never arm
 *   the wall-clock timer; `showsAge` still says whether there were any.
 * @returns {{ result: T, showsAge: boolean }}
 */
export function collectShownAges(run, { worldClock = false } = {}) {
  const outer = collected;
  const outerWorld = worldClockAges;
  collecting++;
  collected = false;
  worldClockAges = outerWorld || worldClock;
  try {
    const result = run();
    return { result, showsAge: collected };
  } finally {
    collecting--;
    collected = outer || collected;
    worldClockAges = outerWorld;
  }
}

/**
 * Listen for the moment a collected age would read differently.
 * @param {() => void} listener
 * @returns {() => void} Stops listening.
 */
export function onAgeTick(listener) {
  listeners.add(listener);
  watchVisibility(true);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    watchVisibility(false);
    owedWhileHidden = false;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    dueAt = Infinity;
  };
}
