/**
 * A layer's clock: the time it reads and the timers it sets.
 *
 * A layer that takes one (`parts.clock`) reads its time and sets its timers
 * through it, so a host can run the layer as of another moment: one that
 * takes the answers it polled for later than they came, say. A layer given
 * none uses `realClock`, the page's own clocks and timers, read when called,
 * so a test's fake timers drive it as they drive the page.
 *
 * @typedef {object} LayerClock
 * @property {() => number} wall Unix ms.
 * @property {() => number} mono Monotonic ms, as `performance.now()`.
 * @property {(run: Function, ms: number) => unknown} timeout Run `run` once
 *   after `ms`; returns an id for `clear`.
 * @property {(id: unknown) => void} clear Cancel a `timeout`.
 */

/** @type {LayerClock} The page's own clocks and timers. */
export const realClock = Object.freeze({
  wall: () => Date.now(),
  mono: () => performance.now(),
  timeout: (run, ms) => setTimeout(run, ms),
  clear: (id) => clearTimeout(id),
});

/**
 * A layer's `afterTakes` when its host gives none: the job runs at once.
 * @param {() => void} job
 */
export function runAtOnce(job) {
  job();
}
