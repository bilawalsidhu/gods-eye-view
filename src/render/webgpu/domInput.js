/**
 * @module render/webgpu/domInput
 * @description The canvas' DOM pointer events as the contract's input
 * events, fed to the stub renderer (`testing.pointer`), which routes them to
 * the input port (picks, clicks, behaviours). A press and release within
 * `CLICK_TOLERANCE_PX` is a click, as Cesium's ScreenSpaceEventHandler
 * decides (its default tolerance is 5 px).
 *
 * shortcut: touch pinch is not fed (GlobeControls zooms on it); upgrade when
 * a layer listens for `pinch`.
 */
import { wheelLines } from '../input/wheel.js';

export const CLICK_TOLERANCE_PX = 5;

/**
 * Whether a press from `down` to `up` is a click.
 * @param {{x: number, y: number}} down
 * @param {{x: number, y: number}} up
 */
export const isClick = (down, up) =>
  Math.hypot(up.x - down.x, up.y - down.y) < CLICK_TOLERANCE_PX;

/**
 * @param {HTMLCanvasElement} canvas
 * @param {(type: string, x: number, y: number, extra?: object) => void} feed
 * @param {() => number} now Milliseconds, for a click's duration.
 * @returns {() => void} Detaches the listeners.
 */
export function attachDomInput(canvas, feed, now = () => performance.now()) {
  const at = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const modifiers = (e) => ({
    shift: e.shiftKey,
    ctrl: e.ctrlKey,
    alt: e.altKey,
    meta: e.metaKey,
  });
  const extra = (e) => ({
    button: e.button,
    modifiers: modifiers(e),
    pointerType: e.pointerType ?? 'mouse',
  });
  const presses = new Map(); // button → { x, y, t }
  let last = null;

  const onDown = (e) => {
    const p = at(e);
    presses.set(e.button, { ...p, t: now() });
    feed('down', p.x, p.y, extra(e));
  };
  const onMove = (e) => {
    const p = at(e);
    feed('move', (last ?? p).x, (last ?? p).y, {
      ...extra(e),
      button: undefined,
      endPosition: p,
    });
    last = p;
  };
  const onUp = (e) => {
    const p = at(e);
    feed('up', p.x, p.y, extra(e));
    const press = presses.get(e.button);
    presses.delete(e.button);
    if (press && isClick(press, p))
      feed('click', p.x, p.y, {
        ...extra(e),
        gesture: {
          travelPx: Math.hypot(p.x - press.x, p.y - press.y),
          durationMs: now() - press.t,
        },
      });
  };
  const onDblClick = (e) => {
    const p = at(e);
    feed('dblclick', p.x, p.y, extra(e));
  };
  const onWheel = (e) => {
    const p = at(e);
    feed('wheel', p.x, p.y, { ...extra(e), delta: wheelLines(e) });
  };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('dblclick', onDblClick);
  canvas.addEventListener('wheel', onWheel, { passive: true });
  return () => {
    canvas.removeEventListener('pointerdown', onDown);
    canvas.removeEventListener('pointermove', onMove);
    canvas.removeEventListener('pointerup', onUp);
    canvas.removeEventListener('dblclick', onDblClick);
    canvas.removeEventListener('wheel', onWheel);
  };
}
