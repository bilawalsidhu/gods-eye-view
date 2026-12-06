/**
 * The point under the mouse, for the Intel HUD's cursor line and the key
 * that copies it.
 *
 * `cursorReadout` is pure: a picked point and its MGRS square give the HUD
 * line and the "lat, lon" text that is copied. `createCursorTracker` follows
 * the pointer over the scene and reports the ground point under it, picking
 * at most once per interval (a pick redraws the scene for the depth buffer),
 * and null when the pointer leaves the scene or points at sky.
 * `trackHudCursor` binds it to a viewer's pointer, canvas and camera.
 */
import { canvasOf, findCamera } from './render/rendererOf.js';
import { inputFor, pickGroundPosition } from './input/dispatcher.js';
import { toLonLatH } from './geo/ellipsoid.js';

/** The longest wait between a move and its pick. */
export const CURSOR_PICK_INTERVAL_MS = 100;

/** Five places of a degree: about a metre, finer than a pick lands. */
const fixed = (deg) => {
  const text = deg.toFixed(5);
  return /^-0\.0+$/.test(text) ? text.slice(1) : text;
};

/**
 * @param {?{lat: number, lon: number}} point
 * @param {?string} [mgrs] The point's MGRS square, formatted; null where MGRS
 *   has none (past 84°N and 80°S).
 * @returns {?{line: string, copy: string}}
 */
export function cursorReadout(point, mgrs = null) {
  const lat = point?.lat;
  const lon = point?.lon;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const copy = `${fixed(lat)}, ${fixed(lon)}`;
  // i18n-ignore: sensor codes
  const line = mgrs ? `CURSOR ${copy} · ${mgrs}` : `CURSOR ${copy}`;
  return { line, copy };
}

/**
 * @param {object} options
 * @param {(fn: (event: object) => void) => () => void} options.subscribeMove
 *   Pointer moves over the scene; an event has `endPosition`.
 * @param {(fn: () => void) => () => void} [options.subscribeLeave] The
 *   pointer leaving the scene.
 * @param {(fn: () => void) => () => void} [options.subscribeSettle] The
 *   camera coming to rest, which moves the ground under a still pointer.
 * @param {(event: object) => ?{lat: number, lon: number}} options.pick
 * @param {(point: ?{lat: number, lon: number}) => void} options.onPoint
 * @param {() => boolean} [options.isActive] False while nothing shows the
 *   point: no pick is made.
 * @returns {{destroy: () => void}}
 */
export function createCursorTracker({
  subscribeMove,
  subscribeLeave = () => () => {},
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
  let due = false;
  let timer = null;
  let last = -Infinity;
  let shown = false;

  const emit = (point) => {
    if (!point && !shown) return;
    shown = Boolean(point);
    onPoint(point);
  };
  const run = () => {
    timer = null;
    due = false;
    if (!latest) return;
    last = now();
    if (!isActive()) return emit(null);
    let point = null;
    try {
      point = pick(latest) ?? null;
    } catch {
      point = null;
    }
    emit(point);
  };
  const request = () => {
    due = true;
    if (timer !== null) return;
    const wait = last + intervalMs - now();
    if (wait <= 0) run();
    else timer = setTimer(run, wait);
  };
  const cancel = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
    due = false;
  };

  const offs = [
    subscribeMove((event) => {
      latest = event;
      request();
    }),
    subscribeLeave(() => {
      latest = null;
      cancel();
      emit(null);
    }),
    subscribeSettle(() => {
      if (latest && !due) request();
    }),
  ];

  return {
    destroy() {
      cancel();
      latest = null;
      for (const off of offs.splice(0)) off?.();
    },
  };
}

/**
 * The tracker over a viewer: its pointer moves, its canvas, its camera.
 * @param {object} viewer
 * @param {{onPoint: Function, isActive?: () => boolean}} options
 */
export function trackHudCursor(viewer, { onPoint, isActive }) {
  const input = inputFor(viewer);
  const camera = findCamera(viewer);
  return createCursorTracker({
    subscribeMove: (fn) => input.onPointer('move', fn),
    subscribeLeave: (fn) => {
      const canvas = canvasOf(viewer);
      canvas?.addEventListener?.('pointerleave', fn);
      return () => canvas?.removeEventListener?.('pointerleave', fn);
    },
    subscribeSettle: (fn) => camera?.on?.('moveEnd', fn) ?? (() => {}),
    // The click's own position is sensor-corrected; the point read here is
    // the one a click at the same place would land on.
    pick: (event) => {
      const at = pickGroundPosition(
        viewer,
        event.pickPosition ?? event.endPosition,
      );
      const place = at ? toLonLatH(at) : null;
      return place ? { lat: place.lat, lon: place.lon } : null;
    },
    onPoint,
    isActive,
  });
}
