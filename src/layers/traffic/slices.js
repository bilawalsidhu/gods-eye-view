/** How long one slice of a road pass may hold the page, ms. */
export const PASS_SLICE_MS = 4;
/** The same while the layer draws nothing yet: the first roads come sooner. */
export const FIRST_PASS_SLICE_MS = 12;

/** The slice for a pass, by whether the layer already draws dots. */
export const passSliceMs = (state) =>
  state._dots?.length ? PASS_SLICE_MS : FIRST_PASS_SLICE_MS;

/**
 * The page's next turn, across a paint when it is visible: continuing with
 * task priority instead would keep the frame waiting.
 */
export const nextSlice = () =>
  globalThis.document?.visibilityState === 'visible' &&
  typeof globalThis.requestAnimationFrame === 'function'
    ? new Promise((resolve) => globalThis.requestAnimationFrame(resolve))
    : new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Cut one long loop into slices of about `budgetMs`:
 * `if (slices.spent()) await slices.turn();` before each item. The first item
 * never waits, and a hidden page, which has no frame to keep, is not sliced:
 * its timers may run only once a second. After a turn the view may have moved
 * on, so the caller checks that its pass is still wanted.
 */
export function createSlices(budgetMs = PASS_SLICE_MS) {
  let start = null;
  return {
    spent() {
      if (globalThis.document?.visibilityState === 'hidden') return false;
      if (start !== null) return performance.now() - start >= budgetMs;
      start = performance.now();
      return false;
    },
    async turn() {
      await nextSlice();
      start = performance.now();
    },
  };
}
