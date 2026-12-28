/**
 * The keyhole's label fade as arithmetic only: opaque inside the keyhole,
 * fading linearly through its feather band to the outside opacity. It
 * imports nothing that touches the page, so a worker can import it too; the
 * tuned outside opacity is passed in (`celestialRing.js` keeps the tuning
 * and wraps these with it).
 */
import { clamp, hypot2 } from './geo/vector.js';

/**
 * The alpha of a label at (`labelX`, `labelY`) through the keyhole
 * `geometry` (`{centerX, centerY, radius, featherPx}`): 1 inside, then a
 * linear fade to `outsideOpacity` across the feather band; 0 for no keyhole
 * or a point that is not a number.
 * @param {number} labelX
 * @param {number} labelY
 * @param {object} geometry
 * @param {number} outsideOpacity
 * @returns {number}
 */
export function keyholeFadeAlpha(labelX, labelY, geometry, outsideOpacity) {
  if (
    !geometry ||
    !(geometry.radius > 0) ||
    !Number.isFinite(labelX) ||
    !Number.isFinite(labelY)
  )
    return 0;
  const feather = geometry.featherPx;
  const distance = hypot2(labelX - geometry.centerX, labelY - geometry.centerY);
  if (distance <= geometry.radius) return 1;
  if (!(feather > 0) || distance >= geometry.radius + feather)
    return outsideOpacity;
  const progress = clamp((distance - geometry.radius) / feather, 0, 1);
  return 1 - (1 - outsideOpacity) * progress;
}

/**
 * `keyholeFadeAlpha` through a caller's kept slots: the label at
 * (`slots[0]`, `slots[1]`), its alpha written to `slots[2]`; the opacity
 * outside, where none is given, from `slots[3]`. A per-contact caller hands
 * numbers over this way: passed or returned they are boxed.
 * @param {object} geometry
 * @param {Float64Array} slots
 * @param {number} [outsideOpacity]
 */
export function keyholeFadeAlphaAt(geometry, slots, outsideOpacity) {
  const labelX = slots[0];
  const labelY = slots[1];
  if (outsideOpacity === undefined) outsideOpacity = slots[3];
  if (
    !geometry ||
    !(geometry.radius > 0) ||
    !Number.isFinite(labelX) ||
    !Number.isFinite(labelY)
  ) {
    slots[2] = 0;
    return;
  }
  const feather = geometry.featherPx;
  const distance = hypot2(labelX - geometry.centerX, labelY - geometry.centerY);
  if (distance <= geometry.radius) {
    slots[2] = 1;
    return;
  }
  if (!(feather > 0) || distance >= geometry.radius + feather) {
    slots[2] = outsideOpacity;
    return;
  }
  const progress = clamp((distance - geometry.radius) / feather, 0, 1);
  slots[2] = 1 - (1 - outsideOpacity) * progress;
}
