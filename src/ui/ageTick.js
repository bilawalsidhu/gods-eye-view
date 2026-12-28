// One clock for the ages surfaces show against the wall clock ("3M AGO",
// "Updated 3 min ago"). A surface words what it shows inside
// `collectShownAges`, which says when the soonest age worded there would
// read differently (each second under a minute, each minute under an hour,
// then each hour, then each day); for what it actually shows, the surface
// arms the clock with `scheduleAgeTick` and re-words that when it fires.
// Wording an age anywhere else registers nothing, and an age counted to a
// world time is not timed here: it re-words as that time moves
// (worldAgeWatch.js). Nothing runs with no age shown, or while the page is
// hidden.

const SECOND_MS = 1000;
export const MINUTE_MS = 60_000;
export const HOUR_MS = 3_600_000;
const DAYS_AFTER_MS = 48 * HOUR_MS;
const DAY_MS = 86_400_000;
/** The soonest the clock fires again, so it can never spin. */
const MIN_DELAY_MS = SECOND_MS;
/** Read the age a little past its change, so it reads the new count. */
const SETTLE_MS = 20;

const listeners = new Set();
let timer = null;
let dueAt = Infinity;
let lastFiredAt = -Infinity;
let owedWhileHidden = false;
let collecting = 0;
let collected = false;
let collectedDue = Infinity;
// Inside a world-clock collection: ages are noted, never timed.
let worldClockAges = false;
let watchingVisibility = false;

/** The step an age of `ms` counts in. */
function stepOf(ms) {
  return ms < MINUTE_MS
    ? SECOND_MS
    : ms < HOUR_MS
      ? MINUTE_MS
      : ms < DAYS_AFTER_MS
        ? HOUR_MS
        : DAY_MS;
}

/** How long until an age of `ms` reads differently, ms. */
function untilNextCount(ms) {
  const step = stepOf(ms);
  return step - (ms % step);
}

/**
 * The ages that word like `ms` does, as the span [from, to) of ms: a shown
 * age re-words only when its age leaves that span.
 * @param {number} ms
 * @returns {{ from: number, to: number }}
 */
export function sameAgeSpan(ms) {
  const age = Math.max(0, ms);
  // Under 2 s every age reads 1 s.
  if (age < 2 * SECOND_MS) return { from: 0, to: 2 * SECOND_MS };
  const to = age + untilNextCount(age);
  return { from: to - stepOf(age), to };
}

const pageHidden = () => globalThis.document?.hidden === true;

function clearTimer() {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  dueAt = Infinity;
}

function fire(now = Date.now()) {
  clearTimer();
  if (pageHidden()) {
    owedWhileHidden = true;
    return;
  }
  lastFiredAt = now;
  for (const listener of [...listeners]) listener();
}

function onVisibility() {
  if (pageHidden() || !owedWhileHidden) return;
  owedWhileHidden = false;
  const now = Date.now();
  // Never two firings within a second: a catch-up that soon waits its turn.
  if (now >= lastFiredAt && now - lastFiredAt < MIN_DELAY_MS)
    scheduleAgeTick(lastFiredAt + MIN_DELAY_MS, now);
  else fire(now);
}

function watchVisibility(on) {
  const page = globalThis.document;
  if (typeof page?.addEventListener !== 'function' || on === watchingVisibility)
    return;
  watchingVisibility = on;
  if (on) page.addEventListener('visibilitychange', onVisibility);
  else page.removeEventListener('visibilitychange', onVisibility);
}

/**
 * Note an age being worded. It counts only inside `collectShownAges`; it
 * arms nothing, so wording an age stays free of side effects.
 * @param {number} ms The age, ms.
 * @param {number} [now] Wall clock, ms.
 */
export function noteShownAge(ms, now = Date.now()) {
  if (collecting === 0 || !Number.isFinite(ms)) return;
  collected = true;
  if (worldClockAges) return;
  const due =
    now + Math.max(MIN_DELAY_MS, untilNextCount(Math.max(0, ms)) + SETTLE_MS);
  if (due < collectedDue) collectedDue = due;
}

/**
 * Word what a surface shows, noting the ages worded in it.
 * @template T
 * @param {() => T} run Words the surface's text.
 * @param {{ worldClock?: boolean }} [options] `worldClock`: the ages count
 *   to a world time; `showsAge` says whether there were any, and `dueAt`
 *   stays Infinity (they re-word as that time moves).
 * @returns {{ result: T, showsAge: boolean, dueAt: number }} `dueAt`: when
 *   the soonest wall-clock age worded would read differently, ms.
 */
export function collectShownAges(run, { worldClock = false } = {}) {
  const outer = collected;
  const outerDue = collectedDue;
  const outerWorld = worldClockAges;
  collecting++;
  collected = false;
  collectedDue = Infinity;
  worldClockAges = outerWorld || worldClock;
  try {
    const result = run();
    return { result, showsAge: collected, dueAt: collectedDue };
  } finally {
    const due = collectedDue;
    collecting--;
    collected = outer || collected;
    collectedDue = Math.min(outerDue, due);
    worldClockAges = outerWorld;
  }
}

/**
 * Arm the clock for an age a surface shows (`collectShownAges`' `dueAt`).
 * Only a sooner time re-arms it; never sooner than a second from now, and
 * not while the page is hidden (it fires when the page shows).
 * @param {number} at When the age would read differently, ms.
 * @param {number} [now] Wall clock, ms.
 */
export function scheduleAgeTick(at, now = Date.now()) {
  if (!Number.isFinite(at) || listeners.size === 0) return;
  if (pageHidden()) {
    owedWhileHidden = true;
    return;
  }
  const due = Math.max(at, now + MIN_DELAY_MS);
  if (due >= dueAt) return;
  clearTimer();
  dueAt = due;
  timer = setTimeout(fire, due - now);
  timer?.unref?.();
}

/**
 * Listen for the moment a shown age would read differently.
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
    lastFiredAt = -Infinity;
    clearTimer();
  };
}
