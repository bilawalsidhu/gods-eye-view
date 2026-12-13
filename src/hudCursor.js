/**
 * The point under the mouse, for the Intel HUD's cursor line and the P key
 * that copies it. A pick reads the depth buffer back from the GPU, so the
 * line picks at most once per interval; the key picks when it is pressed.
 */
import { canvasOf, findCamera } from './render/rendererOf.js';
import { inputFor, pickGroundPosition } from './input/dispatcher.js';
import { sensorPickMasked, sensorPickPosition } from './input/sensorPick.js';
import { toLonLatH } from './geo/ellipsoid.js';

/** Minimum time between two picks for the line. */
export const CURSOR_PICK_INTERVAL_MS = 100;

/** Five places of a degree: about a metre, finer than a pick lands. */
const fixed = (deg) => {
  const text = deg.toFixed(5);
  return /^-0\.0+$/.test(text) ? text.slice(1) : text;
};

/**
 * The cursor line's width in characters: the longest point,
 * "CURSOR -90.00000, -180.00000". Every line is padded to it with no-break
 * spaces (the HUD does not collapse them; its font is monospace), so the
 * corner keeps its size as the mouse moves.
 */
const LINE_CHARS = 28;
const pad = (text) => text.padEnd(LINE_CHARS, '\u00a0');

/** The cursor line with no point, hidden in its place. */
export const CURSOR_LINE_BLANK = pad('CURSOR');

/**
 * @param {?{lat: number, lon: number}} point
 * @returns {?{line: string, copy: string}} The HUD line and the "lat, lon"
 *   text P copies; null for no point or one off the globe.
 */
export function cursorReadout(point) {
  const lat = point?.lat;
  const lon = point?.lon;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const copy = `${fixed(lat)}, ${fixed(lon)}`;
  // i18n-ignore: sensor codes
  return { line: pad(`CURSOR ${copy}`), copy };
}

/**
 * @param {object} options
 * @param {(fn: (event: object) => void) => () => void} options.subscribeMove
 *   Pointer moves over the scene; an event has `endPosition`.
 * @param {(fn: () => void) => () => void} [options.subscribeLeave] The
 *   pointer leaving the scene.
 * @param {(fn: () => void) => () => void} [options.subscribeMoveStart] The
 *   camera starting to move: picking pauses while the camera is in motion so
 *   pan/zoom does not stall on GPU readbacks or visibility checks.
 * @param {(fn: () => void) => () => void} [options.subscribeSettle] The
 *   camera coming to rest, sampling once under the current pointer.
 * @param {(event: object) => ?{lat: number, lon: number}} options.pick
 * @param {(point: ?{lat: number, lon: number}) => void} options.onPoint
 * @param {() => boolean} [options.isActive] False while nothing shows the
 *   point: the line makes no pick.
 * @returns {{destroy: () => void, refresh: () => void,
 *   pointNow: () => ?{lat: number, lon: number}}} `refresh` re-reads the
 *   point after `isActive` changes; `pointNow` picks at once, whether or
 *   not the line is shown.
 */
export function createCursorTracker({
  subscribeMove,
  subscribeLeave = () => () => {},
  subscribeMoveStart = () => () => {},
  subscribeSettle = () => () => {},
  pick,
  onPoint,
  isActive = () => true,
  intervalMs = CURSOR_PICK_INTERVAL_MS,
  now = () => performance.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
}) {
  let latest = null; // the last move over the scene; null after a leave
  let timer = null;
  let last = -Infinity;
  let lastPickedX = Number.NaN;
  let lastPickedY = Number.NaN;
  let shown = false;
  let moving = false;

  const emit = (point) => {
    if (!point && !shown) return;
    shown = Boolean(point);
    onPoint(point);
  };
  const pickLatest = () => {
    try {
      return pick(latest) ?? null;
    } catch {
      return null;
    }
  };
  const clearLastPicked = () => {
    lastPickedX = Number.NaN;
    lastPickedY = Number.NaN;
  };
  const run = () => {
    timer = null;
    if (!latest || moving) return;
    if (!isActive()) {
      clearLastPicked();
      return emit(null);
    }
    last = now();
    const pos = latest.endPosition;
    lastPickedX = pos ? pos.x : Number.NaN;
    lastPickedY = pos ? pos.y : Number.NaN;
    emit(pickLatest());
  };
  const request = () => {
    if (moving || timer !== null) return;
    const wait = last + intervalMs - now();
    if (wait <= 0) run();
    else timer = setTimer(run, wait);
  };
  const cancel = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };

  const offs = [
    subscribeMove((event) => {
      const pos = event?.endPosition;
      const samePos =
        pos &&
        latest?.endPosition &&
        pos.x === latest.endPosition.x &&
        pos.y === latest.endPosition.y &&
        pos.x === lastPickedX &&
        pos.y === lastPickedY;
      latest = event;
      if (moving || samePos) return;
      request();
    }),
    subscribeLeave(() => {
      latest = null;
      clearLastPicked();
      cancel();
      emit(null);
    }),
    subscribeMoveStart(() => {
      moving = true;
      clearLastPicked();
      cancel();
    }),
    subscribeSettle(() => {
      moving = false;
      clearLastPicked();
      if (latest) request();
    }),
  ];

  return {
    refresh() {
      clearLastPicked();
      if (!latest) return emit(null);
      if (moving) {
        if (!isActive()) emit(null);
        return;
      }
      request();
    },
    pointNow() {
      const point = latest ? pickLatest() : null;
      if (isActive()) emit(point);
      return point;
    },
    destroy() {
      cancel();
      latest = null;
      for (const off of offs.splice(0)) off?.();
    },
  };
}

/**
 * The tracker over a viewer: its pointer moves (with Shift, Ctrl or Alt held
 * too, so P after them copies where the pointer is), its canvas and camera.
 * @param {object} viewer
 * @param {{onPoint: Function, isActive?: () => boolean}} options
 * @returns {{destroy: () => void, refresh: () => void,
 *   copyText: () => ?string}} `copyText` is "lat, lon" of the ground under
 *   the pointer now, or null.
 */
export function trackHudCursor(viewer, { onPoint, isActive }) {
  const input = inputFor(viewer);
  const camera = findCamera(viewer);
  const tracker = createCursorTracker({
    subscribeMove: (fn) => input.onPointer('move', fn, { modified: true }),
    subscribeLeave: (fn) => {
      const canvas = canvasOf(viewer);
      canvas?.addEventListener?.('pointerleave', fn);
      return () => canvas?.removeEventListener?.('pointerleave', fn);
    },
    subscribeMoveStart: (fn) => camera?.on?.('moveStart', fn) ?? (() => {}),
    subscribeSettle: (fn) => camera?.on?.('moveEnd', fn) ?? (() => {}),
    // As a click there would land: nothing on a sensor style's black mask,
    // else through the style's lens as it is drawn now.
    pick: ({ endPosition }) => {
      const canvas = canvasOf(viewer);
      if (sensorPickMasked(viewer, endPosition, canvas)) return null;
      const at = pickGroundPosition(
        viewer,
        sensorPickPosition(viewer, endPosition, canvas),
      );
      const place = at ? toLonLatH(at) : null;
      return place ? { lat: place.lat, lon: place.lon } : null;
    },
    onPoint,
    isActive,
  });
  return {
    destroy: tracker.destroy,
    refresh: tracker.refresh,
    copyText: () => cursorReadout(tracker.pointNow())?.copy ?? null,
  };
}
