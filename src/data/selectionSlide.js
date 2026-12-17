/**
 * @module data/selectionSlide
 * @description A click's centring slides the selected contact to the middle
 * of the view (src/data/clickSelect.js), while picks read the frame drawn
 * now. So while the slide runs, and a moment after, a click on open map near
 * where the contact stood as it began is a click on it.
 */

import { hypot2 } from '../geo/vector.js';

/** How long after the slide lands its start point still counts, ms. */
export const SLIDE_GRACE_MS = 150;
/**
 * How far from where a contact is drawn a click still lands on it, CSS px:
 * an icon's reach and a finger's landing.
 */
export const CLICK_REACH_PX = 32;

/** Whether screen points `a` and `b` (CSS px) are within CLICK_REACH_PX. */
export function withinClickReach(a, b) {
  const d = hypot2(a?.x - b?.x, a?.y - b?.y);
  return Number.isFinite(d) && d <= CLICK_REACH_PX;
}

const realNow = () => globalThis.performance?.now?.() ?? Date.now();
let now = realNow;

/**
 * @typedef {object} SelectionSlide
 * @property {string} layerId The selected contact's layer.
 * @property {string} id The contact's id in that layer.
 * @property {{x: number, y: number}} start Where it was on screen when the
 *   slide began, in the pick buffer's CSS px.
 * @property {number} endsAtMs When the slide lands.
 */

/** @type {SelectionSlide|null} */
let slide = null;

/**
 * Note that the selected `selection` begins a slide of `durationMs` from
 * screen point `start`. One slide at a time: this replaces any other.
 * @param {{layerId: string, id: string|null}|null} selection
 * @param {{x: number, y: number}|null} start
 * @param {number} durationMs
 */
export function noteSelectionSlide(selection, start, durationMs) {
  slide = null;
  if (
    !selection?.layerId ||
    selection.id === null ||
    selection.id === undefined
  )
    return;
  if (!Number.isFinite(start?.x) || !Number.isFinite(start?.y)) return;
  slide = {
    layerId: String(selection.layerId),
    id: String(selection.id),
    start: { x: start.x, y: start.y },
    endsAtMs: now() + Math.max(0, Number(durationMs) || 0),
  };
}

/** Forget the slide. */
export function endSelectionSlide() {
  slide = null;
}

/**
 * The contact whose slide started near `position`, while that slide runs
 * or just landed; null otherwise.
 * @param {{x: number, y: number}|null|undefined} position The click, in
 *   the pick buffer's CSS px (`event.position`).
 * @returns {{layerId: string, id: string}|null}
 */
export function slidingSelectionAt(position) {
  if (!slide) return null;
  if (now() > slide.endsAtMs + SLIDE_GRACE_MS) {
    slide = null;
    return null;
  }
  return withinClickReach(position, slide.start)
    ? { layerId: slide.layerId, id: slide.id }
    : null;
}

/**
 * Whether a click at `position` is a click on `layerId`'s `id`, which is
 * sliding away from it (`slidingSelectionAt`).
 * @param {string} layerId
 * @param {string|number|null|undefined} id
 * @param {{x: number, y: number}|null|undefined} position
 */
export function isOnSlidingSelection(layerId, id, position) {
  if (id === null || id === undefined) return false;
  const on = slidingSelectionAt(position);
  return Boolean(on) && on.layerId === String(layerId) && on.id === String(id);
}

/** Read the time from `clock` (ms), or the real clock again (tests). */
export function _setSlideClockForTest(clock = null) {
  now = typeof clock === 'function' ? clock : realNow;
}
