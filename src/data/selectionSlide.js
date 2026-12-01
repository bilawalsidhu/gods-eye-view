/**
 * @module data/selectionSlide
 * @description A click's centring slides the selected contact to the middle
 * of the view (src/data/clickSelect.js), and every layer picks a click
 * against the frame drawn now. A second click on the contact soon after the
 * first lands where the contact was, which the slide has moved it away
 * from: a miss, and a clean miss deselects. So while the slide runs, and a
 * moment after, a click near where the contact stood when the slide began
 * is a click on it. A pick of something there still wins: this answers only
 * for a click that found nothing.
 */

/** How long after the slide lands its start point still counts, ms. */
export const SLIDE_GRACE_MS = 150;
/**
 * How far from the start point a click counts, CSS px: the reach of a
 * contact's icon (the largest are 32 px) and a finger's landing.
 */
export const SLIDE_HIT_RADIUS_PX = 24;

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
 * @returns {SelectionSlide|null} The record (to end it by), or null when
 *   there is nothing to note.
 */
export function noteSelectionSlide(selection, start, durationMs) {
  slide = null;
  if (
    !selection?.layerId ||
    selection.id === null ||
    selection.id === undefined
  )
    return null;
  if (!Number.isFinite(start?.x) || !Number.isFinite(start?.y)) return null;
  slide = {
    layerId: String(selection.layerId),
    id: String(selection.id),
    start: { x: start.x, y: start.y },
    endsAtMs: now() + Math.max(0, Number(durationMs) || 0),
  };
  return slide;
}

/**
 * Forget the slide: `record` only, when given (a stale flight's end must
 * not end a newer slide), else whichever there is.
 * @param {SelectionSlide|null} [record]
 */
export function endSelectionSlide(record) {
  if (record === undefined || record === slide) slide = null;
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
  if (!Number.isFinite(position?.x) || !Number.isFinite(position?.y))
    return null;
  const near =
    Math.hypot(position.x - slide.start.x, position.y - slide.start.y) <=
    SLIDE_HIT_RADIUS_PX;
  return near ? { layerId: slide.layerId, id: slide.id } : null;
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
