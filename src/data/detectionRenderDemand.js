

export const DETECTION_ENABLE_FADE_MS = 220;

export const SCANLINE_STEP_MS = 1000 / 60;

export const SCANLINE_PERIOD_PX = 4;

/**
 * Scanline scroll offset for a monotonic frame timestamp.
 *
 * @param {number} nowMs - Frame timestamp in ms (`performance.now()`).
 * @returns {number} Vertical offset in px, within [0, SCANLINE_PERIOD_PX).
 */
export function scanlineOffsetPx(nowMs) {
  if (!Number.isFinite(nowMs)) return 0;
  return (Math.floor(nowMs / SCANLINE_STEP_MS) * 2) % SCANLINE_PERIOD_PX;
}

/**
 * Whether detection still has work spanning frames, and therefore needs one more
 * frame after the one it just painted.
 *
 * Returns false for everything change-driven: those paths already request their
 * own frame through `invalidateHost()`, and asking here as well would turn a
 * bounded chain into a permanent one.
 *
 * @param {object} input
 * @param {boolean} input.active - Detection is on and not suspended.
 * @param {number} input.nowMs - The frame's monotonic timestamp (see header).
 * @param {number} input.enabledAtMs - When detection last (re)activated, same clock.
 * @param {number} [input.fadeMs] - Enable fade-in duration.
 * @param {number} [input.animatingLabelCount] - Labels mid-fade, IN or out.
 * @param {boolean} [input.solvePending] - A label solve is owed but did not run.
 * @returns {boolean} True when one more frame is owed.
 */
export function detectionNeedsFollowUpFrame({
  active,
  nowMs,
  enabledAtMs,
  fadeMs = DETECTION_ENABLE_FADE_MS,
  animatingLabelCount = 0,
  solvePending = false,
} = {}) {
  if (!active) return false;
  if (Number(animatingLabelCount) > 0) return true;
  if (solvePending === true) return true;
  if (!Number.isFinite(nowMs) || !Number.isFinite(enabledAtMs)) return false;
  const age = nowMs - enabledAtMs;

  return age >= 0 && age < fadeMs;
}

export const DETECTION_PAINT_SKIP_THRESHOLD_MS = 22;

/**
 * The pathological-load relief valve: may this frame's detection paint be
 * skipped, and if so, what does the skip owe?
 *
 * Extracted as a pure decision because the answer has two halves that MUST stay
 * welded together. Under the old continuous hold a skip cost nothing — the next
 * frame was guaranteed — so the valve could simply return false and forget. With
 * no hold, the frame it declines may be the only one anybody asked for, and a
 * skip that forgets strands whatever requested it: a reactivation, a new label,
 * a fresh solve. Skipping is a DEFERRAL, never a cancellation.
 *
 * `requestFollowUp` is therefore exactly `skip`, and that equality is the
 * invariant worth pinning — a wrapper cannot skip without re-requesting, because
 * the same decision produces both.
 *
 * @param {object} input
 * @param {boolean} input.layoutChanged - The host's layout revision moved this frame.
 * @param {number} input.lastPaintMs - Cost of the previous detection paint.
 * @param {number} input.frameCount - Monotonic detection frame counter.
 * @param {number} [input.thresholdMs]
 * @returns {{skip: boolean, requestFollowUp: boolean}}
 */
export function detectionPaintSkipDecision({
  layoutChanged,
  lastPaintMs,
  frameCount,
  thresholdMs = DETECTION_PAINT_SKIP_THRESHOLD_MS,
} = {}) {
  const skip = !layoutChanged
    && Number(lastPaintMs) > thresholdMs
    && Number(frameCount) % 2 !== 0;
  return { skip, requestFollowUp: skip };
}

/**
 * Whether a rendered label row's alpha will still change on a later frame.
 *
 * A `selected` row is still climbing while its alpha is below 1. An unselected
 * row only survives the arbiter's render pass while its exit tail is above 0, so
 * any that reaches here is by definition still moving. Stateless rows have hard
 * cliffs (exactly 1, or gone) and never animate.
 *
 * @param {{selected?: boolean, temporalAlpha?: number}} entry - Arbiter render row.
 * @returns {boolean}
 */
export function renderEntryIsAnimating(entry) {
  if (!entry) return false;
  if (!entry.selected) return true;
  return Number(entry.temporalAlpha) < 1;
}

/**
 * Count rendered rows whose alpha is still moving, in either direction.
 * @param {Array<{selected?: boolean, temporalAlpha?: number}>} renderEntries
 * @returns {number}
 */
export function countAnimatingRenderEntries(renderEntries) {
  let count = 0;
  for (let i = 0; i < renderEntries.length; i++) {
    if (renderEntryIsAnimating(renderEntries[i])) count++;
  }
  return count;
}
