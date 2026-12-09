/**
 * @module sensorPick
 * @description Where a click lands in the pick buffer while a sensor style
 * distorts the picture. Picks read the scene before post-processing, so under
 * the thermal, surveillance (NVG) or retro (CRT) shader the pixel the user
 * clicked shows a different spot of the scene: map it back through the
 * style's lens (`styles/sensorWarp.js`, the coefficients the shaders draw
 * with) and its pixel grid first.
 */
import { styleStagesOf } from '../styles/styleStages.js';
import {
  SENSOR_INTENSITY_OFF,
  TUBE_STYLES,
  TUBE_VIGNETTE_OUTER_RADIUS,
  WARP_STYLES,
  insideAperture,
  lensCoefficients,
  unwarpScreenPixel,
} from '../styles/sensorWarp.js';

const _lens = { k1: 0, k2: 0 };
const _probe = { x: 0, y: 0 };
/** Intensity at which a sensor style's outer mask is fully black (opaque). */
const OPAQUE_MASK_INTENSITY = 0.99;

/**
 * Whether a screen click lands on black pixels masked out by an active sensor
 * tube aperture or lens bezel, where no world geometry is visible.
 * @param {object} host
 * @param {{x: number, y: number}} position CSS pixels on the canvas.
 * @param {{clientWidth: number, clientHeight: number}|null} canvas
 * @returns {boolean}
 */
export function sensorPickMasked(host, position, canvas) {
  const stages = styleStagesOf(host);
  if (!stages || !canvas || !position) return false;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!(w > 0) || !(h > 0)) return false;
  let style = null;
  let strongest = SENSOR_INTENSITY_OFF;
  for (const name of WARP_STYLES) {
    const stage = stages[name];
    if (!stage?.enabled) continue;
    const intensity = Number(stage.uniforms?.intensity) || 0;
    if (!(intensity > SENSOR_INTENSITY_OFF)) continue;
    if (
      TUBE_STYLES.includes(name) &&
      intensity >= OPAQUE_MASK_INTENSITY &&
      !insideAperture(position.x, position.y, w, h, TUBE_VIGNETTE_OUTER_RADIUS)
    )
      return true;
    if (intensity > strongest) {
      strongest = intensity;
      style = name;
    }
  }
  if (!style || strongest < OPAQUE_MASK_INTENSITY) return false;
  lensCoefficients(style, stages[style].uniforms, _lens);
  if (_lens.k1 === 0 && _lens.k2 === 0) return false;
  _probe.x = position.x;
  _probe.y = position.y;
  unwarpScreenPixel(_probe, w, h, _lens.k1, _lens.k2);
  return _probe.x < 0 || _probe.x > w || _probe.y < 0 || _probe.y > h;
}

/**
 * The pick-buffer position for a screen click.
 * @param {object} host The scene object the styles are recorded on (the
 *   viewer the application's visual effects are made for).
 * @param {{x: number, y: number}} position CSS pixels on the canvas.
 * @param {{width: number, height: number, clientWidth: number,
 *   clientHeight: number}} canvas The canvas the scene draws in.
 * @returns {{x: number, y: number}} A new position; the click's own is left
 *   alone.
 */
export function sensorPickPosition(host, position, canvas) {
  const out = { x: position.x, y: position.y };
  const stages = styleStagesOf(host);
  if (!stages || !canvas) return out;
  // The strongest drawing sensor style is the picture (two draw only while
  // they cross-fade).
  let style = null;
  let strongest = SENSOR_INTENSITY_OFF;
  for (const name of WARP_STYLES) {
    const stage = stages[name];
    if (!stage?.enabled) continue;
    const intensity = Number(stage.uniforms.intensity) || 0;
    if (intensity > strongest) {
      strongest = intensity;
      style = name;
    }
  }
  if (!style) return out;
  const { uniforms } = stages[style];
  const intensity = uniforms.intensity;
  const w = canvas.clientWidth,
    h = canvas.clientHeight;
  lensCoefficients(style, uniforms, _lens);
  unwarpScreenPixel(out, w, h, _lens.k1, _lens.k2);
  let u = out.x / w,
    v = 1 - out.y / h;
  // The shaders snap to their pixel grid in drawing-buffer pixels.
  const grid = 1 + ((Number(uniforms.pixelation) || 1) - 1) * intensity;
  u +=
    ((Math.floor((u * canvas.width) / grid) * grid) / canvas.width - u) *
    intensity;
  v +=
    ((Math.floor((v * canvas.height) / grid) * grid) / canvas.height - v) *
    intensity;
  out.x = u * w;
  out.y = (1 - v) * h;
  return out;
}
