/**
 * @module styles/sensorWarp
 * @description The optics the sensor styles draw through, in one place: the
 * barrel distortion of each style's lens and the circular aperture of the
 * night-vision and thermal tubes. The GLSL of those styles, the click pick
 * (`input/sensorPick.js`) and the 2D overlays (`overlays/worldOverlay.js`,
 * `data/detection.js`) all read it, so a label sits on the warped picture
 * exactly where its target is drawn and nothing is placed where a tube shows
 * black.
 *
 * Coordinates. A style's shader takes the pixel at screen `uv` (0..1) from the
 * scene at `distort(uv)`. In centred units `c = uv * 2 - 1` (-1..1 on each axis,
 * not corrected for aspect, as the shaders compute it) the lens is radial:
 *
 *   scene = screen * (1 + k1 * r² + k2 * r⁴),   r = |screen|
 *
 * `screenToScene` is that forward map (what a click hits); `sceneToScreen`
 * inverts it with Newton-Raphson on the radius (where a projected world
 * point is drawn). The aperture is measured on the screen, corrected for
 * aspect: radius = |(c.x * width / height, c.y)|. The tube fades from
 * TUBE_VIGNETTE_INNER_RADIUS to TUBE_VIGNETTE_OUTER_RADIUS.
 *
 * No imports and no state: plain numbers in, plain numbers out.
 */

/** The celestial keyhole's outer radius, in half-heights of the screen. */
export const KEYHOLE_OUTER_RADIUS = 1.05;
/** Where the tube's edge vignette starts darkening, in half-heights. */
export const TUBE_VIGNETTE_INNER_RADIUS = 1.0;
/** Where the tube's edge vignette reaches black, in half-heights. */
export const TUBE_VIGNETTE_OUTER_RADIUS = 1.45;
/** Visible tube radius inside which overlay anchors are admitted. */
export const TUBE_ANCHOR_CULL_RADIUS = 1.17;
/** Visible tube radius used to clip overlay canvases and callout corners. */
export const TUBE_OVERLAY_CLIP_RADIUS = 1.31;
/** Below this a style draws nothing (the effects port's own threshold). */
export const SENSOR_INTENSITY_OFF = 0.001;

/**
 * Barrel coefficients per style at full intensity. `param` names the
 * style's uniform that scales them as well (CRT's Distortion slider); NVG's
 * lens is fixed. FLIR's germanium optics are drawn without distortion but
 * keep their entry so every sensor style reads its lens from here.
 */
export const SENSOR_LENSES = Object.freeze({
  surveillance: Object.freeze({ k1: 0.25, k2: 0.075, param: null }),
  retro: Object.freeze({ k1: 0.4, k2: 0, param: 'distortion' }),
  thermal: Object.freeze({ k1: 0, k2: 0, param: null }),
});

/** Styles whose picture is a round tube, black outside the aperture. */
export const TUBE_STYLES = Object.freeze(['surveillance', 'thermal']);

/** Styles whose lens may warp the picture. */
export const WARP_STYLES = Object.freeze(Object.keys(SENSOR_LENSES));

const NEWTON_STEPS = 6;
const NEWTON_TOLERANCE = 1e-10;

/**
 * A style's barrel coefficients for its uniforms as they stand.
 * @param {string} style
 * @param {Record<string, number>} uniforms Holds `intensity` and the lens's
 *   `param` when it has one.
 * @param {{k1: number, k2: number}} [out]
 * @returns {{k1: number, k2: number}}
 */
export function lensCoefficients(style, uniforms, out = { k1: 0, k2: 0 }) {
  const lens = SENSOR_LENSES[style];
  const intensity = Number(uniforms?.intensity) || 0;
  let scale = lens ? Math.max(0, Math.min(1, intensity)) : 0;
  if (lens?.param) scale *= Math.max(0, Number(uniforms?.[lens.param]) || 0);
  out.k1 = lens ? lens.k1 * scale : 0;
  out.k2 = lens ? lens.k2 * scale : 0;
  return out;
}

/** The lens's radial gain at squared centred radius `r2`. */
export function barrelGain(r2, k1, k2) {
  return 1 + k1 * r2 + k2 * r2 * r2;
}

/**
 * Screen to scene, in centred units: where the shader samples the scene for
 * the screen point `(x, y)`.
 * @param {number} x
 * @param {number} y
 * @param {number} k1
 * @param {number} k2
 * @param {{x: number, y: number}} [out]
 */
export function screenToScene(x, y, k1, k2, out = { x: 0, y: 0 }) {
  const gain = barrelGain(x * x + y * y, k1, k2);
  out.x = x * gain;
  out.y = y * gain;
  return out;
}

/**
 * Scene to screen, in centred units: where the scene point `(x, y)` shows on
 * the warped picture. Newton-Raphson on the radius; the lens is monotonic
 * and convex for k1, k2 >= 0, so starting at the scene radius it converges
 * from above in a few steps.
 * @param {number} x
 * @param {number} y
 * @param {number} k1
 * @param {number} k2
 * @param {{x: number, y: number}} [out]
 */
export function sceneToScreen(x, y, k1, k2, out = { x: 0, y: 0 }) {
  const target = Math.sqrt(x * x + y * y);
  if (!(target > 0) || (k1 === 0 && k2 === 0)) {
    out.x = x;
    out.y = y;
    return out;
  }
  let r = target;
  for (let i = 0; i < NEWTON_STEPS; i++) {
    const r2 = r * r;
    const f = r * barrelGain(r2, k1, k2) - target;
    const df = 1 + 3 * k1 * r2 + 5 * k2 * r2 * r2;
    const step = f / df;
    r -= step;
    if (Math.abs(step) < NEWTON_TOLERANCE) break;
  }
  const scale = r / target;
  out.x = x * scale;
  out.y = y * scale;
  return out;
}

/**
 * A projected scene point, in CSS pixels, moved to where the lens draws it.
 * @param {{x: number, y: number}} point Changed in place.
 * @param {number} width
 * @param {number} height
 * @param {number} k1
 * @param {number} k2
 */
export function warpScenePixel(point, width, height, k1, k2) {
  if ((k1 === 0 && k2 === 0) || !(width > 0) || !(height > 0)) return point;
  const cx = (point.x / width) * 2 - 1;
  const cy = (point.y / height) * 2 - 1;
  const r2 = cx * cx + cy * cy;
  if (!(r2 > 0)) return point;
  const target = Math.sqrt(r2);
  let r = target;
  for (let i = 0; i < NEWTON_STEPS; i++) {
    const rr = r * r;
    const step =
      (r * barrelGain(rr, k1, k2) - target) /
      (1 + 3 * k1 * rr + 5 * k2 * rr * rr);
    r -= step;
    if (Math.abs(step) < NEWTON_TOLERANCE) break;
  }
  const scale = r / target;
  point.x = ((cx * scale + 1) / 2) * width;
  point.y = ((cy * scale + 1) / 2) * height;
  return point;
}

/**
 * A screen point, in CSS pixels, moved to the scene point the lens shows
 * there (what a click on it means).
 * @param {{x: number, y: number}} point Changed in place.
 * @param {number} width
 * @param {number} height
 * @param {number} k1
 * @param {number} k2
 */
export function unwarpScreenPixel(point, width, height, k1, k2) {
  if ((k1 === 0 && k2 === 0) || !(width > 0) || !(height > 0)) return point;
  const cx = (point.x / width) * 2 - 1;
  const cy = (point.y / height) * 2 - 1;
  const gain = barrelGain(cx * cx + cy * cy, k1, k2);
  point.x = ((cx * gain + 1) / 2) * width;
  point.y = ((cy * gain + 1) / 2) * height;
  return point;
}

/**
 * The aperture radius of a screen point, in half-heights from the centre.
 * @param {number} x CSS pixels.
 * @param {number} y CSS pixels.
 * @param {number} width
 * @param {number} height
 */
export function apertureRadius(x, y, width, height) {
  if (!(width > 0) || !(height > 0)) return Number.POSITIVE_INFINITY;
  const dx = (x - width * 0.5) / (height * 0.5);
  const dy = (y - height * 0.5) / (height * 0.5);
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * Whether a screen point lies inside the tube's aperture.
 * @param {number} x CSS pixels.
 * @param {number} y CSS pixels.
 * @param {number} width
 * @param {number} height
 * @param {number} [radius]
 */
export function insideAperture(
  x,
  y,
  width,
  height,
  radius = KEYHOLE_OUTER_RADIUS,
) {
  return (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    apertureRadius(x, y, width, height) < radius
  );
}

/** The aperture circle in CSS pixels, for a canvas clip. */
export function apertureCircle(width, height, radius = KEYHOLE_OUTER_RADIUS) {
  return { x: width * 0.5, y: height * 0.5, r: height * 0.5 * radius };
}

/** Optics with nothing drawn through them. */
export function createSensorOptics() {
  return { style: null, k1: 0, k2: 0, warp: false, tube: false };
}

/**
 * The optics the picture is drawn through now, from the app's style records
 * (`styles/styleStages.js`). The lens is the strongest drawing warp style's
 * (one style draws, two only while they cross-fade); the tube is on while
 * any tube style draws at all, because its shader turns the outside black
 * from the first frame of its fade.
 * @param {Record<string, {enabled: boolean, uniforms: Record<string, number>}> | null} stages
 * @param {ReturnType<typeof createSensorOptics>} [out]
 */
export function readSensorOptics(stages, out = createSensorOptics()) {
  out.style = null;
  out.k1 = 0;
  out.k2 = 0;
  out.warp = false;
  out.tube = false;
  if (!stages) return out;
  let strongest = SENSOR_INTENSITY_OFF;
  for (let i = 0; i < WARP_STYLES.length; i++) {
    const style = WARP_STYLES[i];
    const stage = stages[style];
    if (!stage?.enabled) continue;
    const intensity = Number(stage.uniforms?.intensity) || 0;
    if (!(intensity > SENSOR_INTENSITY_OFF)) continue;
    if (TUBE_STYLES.includes(style)) out.tube = true;
    if (intensity > strongest) {
      strongest = intensity;
      out.style = style;
      lensCoefficients(style, stage.uniforms, out);
    }
  }
  out.warp = out.k1 !== 0 || out.k2 !== 0;
  return out;
}

const glslFloat = (value) => {
  const text = String(value);
  return /[.eE]/.test(text) ? text : `${text}.0`;
};

/**
 * The lens and aperture in GLSL, for a style's fragment shader:
 * `sensorBarrel(uv, k1, k2)` is `screenToScene` on texture coordinates,
 * `sensorApertureRadius(uv, dims)` the aperture radius and
 * `sensorTubeMask(radius)` the tube's vignette (1 inside, 0 at the rim).
 * The `SENSOR_*` constants carry each lens's coefficients.
 */
export const SENSOR_WARP_GLSL = /* glsl */ `
    const float SENSOR_KEYHOLE_OUTER_RADIUS = ${glslFloat(KEYHOLE_OUTER_RADIUS)};
    const float SENSOR_TUBE_INNER_RADIUS = ${glslFloat(TUBE_VIGNETTE_INNER_RADIUS)};
    const float SENSOR_TUBE_OUTER_RADIUS = ${glslFloat(TUBE_VIGNETTE_OUTER_RADIUS)};
    const float SENSOR_NVG_K1 = ${glslFloat(SENSOR_LENSES.surveillance.k1)};
    const float SENSOR_NVG_K2 = ${glslFloat(SENSOR_LENSES.surveillance.k2)};
    const float SENSOR_CRT_K1 = ${glslFloat(SENSOR_LENSES.retro.k1)};
    const float SENSOR_CRT_K2 = ${glslFloat(SENSOR_LENSES.retro.k2)};
    const float SENSOR_FLIR_K1 = ${glslFloat(SENSOR_LENSES.thermal.k1)};
    const float SENSOR_FLIR_K2 = ${glslFloat(SENSOR_LENSES.thermal.k2)};

    vec2 sensorBarrel(vec2 uv, float k1, float k2) {
      vec2 c = uv * 2.0 - 1.0;
      float r2 = dot(c, c);
      c *= 1.0 + k1 * r2 + k2 * r2 * r2;
      return c * 0.5 + 0.5;
    }

    float sensorApertureRadius(vec2 uv, vec2 dims) {
      vec2 c = uv * 2.0 - 1.0;
      c.x *= dims.x / dims.y;
      return length(c);
    }

    float sensorTubeMask(float radius) {
      return pow(1.0 - smoothstep(SENSOR_TUBE_INNER_RADIUS, SENSOR_TUBE_OUTER_RADIUS, radius), 0.7);
    }
`;
