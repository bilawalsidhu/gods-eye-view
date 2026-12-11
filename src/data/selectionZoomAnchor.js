/**
 * @module data/selectionZoomAnchor
 * @description What a wheel zoom on the selected thing heads for: the camera
 * port's `controls.zoomAnchor` (`render/contract/camera.d.ts`). The layer
 * that selected it says, through its selection's `zoomAnchor`
 * (`data/clickSelect.js`): where the thing is drawn, its follow minimum and
 * its speed from the layer's own data, so the zoom stops far enough off a
 * moving plane, satellite or ship to keep it in view a while.
 */
import { currentSelection } from './clickSelect.js';

/** Fastest believable speed (m/s): above low-orbit speed, below nonsense. */
const MAX_SPEED_MPS = 12_000;

const finitePoint = (p) =>
  Boolean(p) &&
  Number.isFinite(p.x) &&
  Number.isFinite(p.y) &&
  Number.isFinite(p.z);

/**
 * The selected thing as a zoom anchor, or null when nothing is selected or
 * its layer gives no drawn position.
 * @returns {{position: {x: number, y: number, z: number},
 *   minRangeM?: number, speedMps?: number}|null}
 */
export function selectionZoomAnchor() {
  const read = currentSelection()?.zoomAnchor;
  if (typeof read !== 'function') return null;
  let found;
  try {
    found = read();
  } catch {
    return null;
  }
  const position = found?.position;
  if (!finitePoint(position)) return null;
  const speed = Number(found.speedMps);
  return {
    position: { x: position.x, y: position.y, z: position.z },
    minRangeM: Number.isFinite(found.minRangeM) ? found.minRangeM : undefined,
    speedMps:
      Number.isFinite(speed) && speed >= 0
        ? Math.min(MAX_SPEED_MPS, speed)
        : undefined,
  };
}
