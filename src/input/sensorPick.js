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
  WARP_STYLES,
  lensCoefficients,
  unwarpScreenPixel,
} from '../styles/sensorWarp.js';

const _lens = { k1: 0, k2: 0 };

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
