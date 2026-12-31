/**
 * @module data/selectionZoomAnchor
 * @description What a wheel zoom on the selected thing heads for: the camera
 * port's `controls.zoomAnchor` (`render/contract/camera.d.ts`). The layer
 * that selected it says, through its selection's `zoomAnchor`
 * (`data/clickSelect.js`): where the thing is drawn, its follow minimum and
 * its speed from the layer's own data, so the zoom stops far enough off a
 * moving plane, satellite or ship to keep it in view a while. The speed is
 * as fast as it moves on screen: times the playback rate of the layer's
 * clock (`clockId`) while the world plays back, nothing while it is paused
 * or buffering (when a gesture starts then, its stop is the follow minimum).
 * Each selection has its own `key`, so a zoom that started on one thing never
 * carries on toward the next.
 */
import { clockRateFor, currentSelection } from './clickSelect.js';

/**
 * Fastest on-screen speed (m/s) an anchor is given, playback rate included:
 * above low-orbit speed, below nonsense (the stand-off caps sooner anyway).
 */
const MAX_SPEED_MPS = 12_000;

const finitePoint = (p) =>
  Boolean(p) &&
  Number.isFinite(p.x) &&
  Number.isFinite(p.y) &&
  Number.isFinite(p.z);

/**
 * The selected thing as a zoom anchor, or null when nothing is selected or
 * its layer gives no drawn position.
 * @param {{getState: () => object}} [clock] The world clock.
 * @returns {{position: {x: number, y: number, z: number}, key: string,
 *   minRangeM?: number, speedMps?: number}|null}
 */
export function selectionZoomAnchor(clock) {
  const selection = currentSelection();
  const read = selection?.zoomAnchor;
  if (typeof read !== 'function') return null;
  let found;
  try {
    found = read();
  } catch {
    return null;
  }
  const position = found?.position;
  if (!finitePoint(position)) return null;
  const speed = Number(found.speedMps) * clockRateFor(found.clockId, clock);
  return {
    position: { x: position.x, y: position.y, z: position.z },
    key: `${selection.layerId}:${selection.id}`,
    minRangeM: Number.isFinite(found.minRangeM) ? found.minRangeM : undefined,
    speedMps:
      Number.isFinite(speed) && speed >= 0
        ? Math.min(MAX_SPEED_MPS, speed)
        : undefined,
  };
}
