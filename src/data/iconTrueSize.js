/**
 * @module data/iconTrueSize
 * @description Shared maths (JS + GLSL) for true-size icon handoffs:
 * finite-support C¹ quadratic smooth-max between symbolic readability size and
 * perspective true world size, wall-clock opacity dissolve across 2D↔3D model
 * handoffs, distance-driven tint matching, and far-zoom flat-glyph ↔ 3D-view
 * cross-fade weights.
 *
 * Portable: no Cesium, DOM or renderer imports. The Cesium GPU icon shader
 * includes {@link ICON_TRUE_SIZE_GLSL} directly so CPU eligibility, GPU
 * drawing and third-party renderers agree to the pixel.
 */

import { smoothstep } from '../geo/vector.js';

/** Smoothing band (CSS px) of the finite-support quadratic smooth-max. */
export const ICON_SMOOTH_MAX_K_PX = 8;

/** Drawn size (CSS px) where a view sprite starts fading in from its flat glyph. */
export const VIEW_GLYPH_FADE_MIN_PX = 10;

/** Drawn size (CSS px) where a view sprite reaches 100% (no flat glyph mixed). */
export const VIEW_GLYPH_FADE_MAX_PX = 16;

/** Minimum apparent world diameter (CSS px) to pre-warm a hidden 3D model. */
export const MODEL_HANDOFF_MIN_PREWARM_PX = 12;

/** Minimum apparent world diameter (CSS px) to add (show) a 3D model. */
export const MODEL_HANDOFF_MIN_ADD_PX = 20;

/** Minimum apparent world diameter (CSS px) to keep an active 3D model. */
export const MODEL_HANDOFF_MIN_KEEP_PX = 16;

/** Maximum temporary boost applied to a 3D model inside the smooth-max handoff band. */
export const MODEL_HANDOFF_MAX_BOOST = 1.6;

/** Default wall-clock dissolve duration (seconds) across a 2D↔3D handoff. */
export const MODEL_DISSOLVE_S = 0.18;

/** Default wall-clock dissolve duration (milliseconds) when silhouette matches (aircraft, vessels). */
export const MODEL_DISSOLVE_MS = 180;

/** Wall-clock dissolve duration (milliseconds) when shape changes (transit/rail badge ↔ 3D vehicle). */
export const MODEL_DISSOLVE_SHAPE_CHANGE_MS = 260;

/**
 * Process-local wall-clock epoch (ms) so float32 seconds sent to the GPU stay
 * small (sub-millisecond precision across long sessions) and never stall when
 * a story pauses the scene clock.
 */
const WALL_EPOCH_MS = Date.now();

/** Wall-clock seconds since the shared wall epoch. */
export function wallClockSeconds(nowMs = Date.now()) {
  return (nowMs - WALL_EPOCH_MS) / 1000;
}

/**
 * Finite-support C¹ quadratic smooth-max of `a` and `b` over band `k`:
 * - Exact (`Math.max(a, b)`) whenever `|a - b| >= k`.
 * - `a + k / 4` when `a === b` (+2 px at `k = 8`).
 * - Both partial derivatives lie in `[0, 1]`, guaranteeing monotonic growth
 *   when zooming in.
 * @param {number} a
 * @param {number} b
 * @param {number} [k=ICON_SMOOTH_MAX_K_PX]
 * @returns {number}
 */
export function iconSmoothMax(a, b, k = ICON_SMOOTH_MAX_K_PX) {
  if (!(k > 0)) return Math.max(a, b);
  const h = Math.max(k - Math.abs(a - b), 0);
  return Math.max(a, b) + (h * h) / (4 * k);
}

/**
 * Perspective world diameter projected to CSS pixels, or 0 when inputs are
 * unavailable.
 * @param {number} trueSizeM Quad diameter in world metres.
 * @param {number} metersPerPixel CSS metres per pixel at the icon's eye depth.
 * @returns {number}
 */
export function iconTrueSizePx(trueSizeM, metersPerPixel) {
  if (!(trueSizeM > 0) || !(metersPerPixel > 0)) return 0;
  return trueSizeM / metersPerPixel;
}

/**
 * Drawn sprite size (CSS px) combining symbolic readability size `symPx` and
 * true world diameter `trueSizeM` through {@link iconSmoothMax}.
 * @param {number} symPx Symbolic size in CSS px (`basePx * scale * distanceScale`).
 * @param {number} trueSizeM Quad diameter in world metres (`<= 0` disables).
 * @param {number} metersPerPixel CSS metres per pixel at the icon's eye depth.
 * @param {number} [k=ICON_SMOOTH_MAX_K_PX]
 * @returns {number}
 */
export function iconDrawnPx(
  symPx,
  trueSizeM,
  metersPerPixel,
  k = ICON_SMOOTH_MAX_K_PX,
) {
  const truePx = iconTrueSizePx(trueSizeM, metersPerPixel);
  if (!(truePx > 0)) return symPx;
  return iconSmoothMax(symPx, truePx, k);
}

/**
 * Apparent-size thresholds (CSS px of `truePx`) for pre-warming, adding and
 * keeping a 3D model:
 * - `prewarmPx = max(12, symPx - 2k)`: admit the record hidden (`show: false`)
 *   so the GLB uploads and compiles before the visual swap.
 * - `addPx = max(20, symPx)`: swap to the 3D model while the sprite stays
 *   crisp (`drawnPx ≈ symPx + 2`, <= 40 CSS px on Retina).
 * - `keepPx = max(16, symPx - k)`: hysteresis floor on zoom-out (`drawnPx === symPx`).
 * @param {number} symPx Symbolic sprite size in CSS px at this range.
 * @param {number} [k=ICON_SMOOTH_MAX_K_PX]
 * @returns {{prewarmPx: number, addPx: number, keepPx: number}}
 */
export function iconModelHandoffThresholds(symPx, k = ICON_SMOOTH_MAX_K_PX) {
  const s = Math.max(0, symPx);
  return {
    prewarmPx: Math.max(MODEL_HANDOFF_MIN_PREWARM_PX, s - 2 * k),
    addPx: Math.max(MODEL_HANDOFF_MIN_ADD_PX, s),
    keepPx: Math.max(MODEL_HANDOFF_MIN_KEEP_PX, s - k),
  };
}

/**
 * Per-frame `minPixelSize` (CSS px of the 3D model's bounding sphere) so a
 * model inside the smooth-max handoff band `[keepPx, symPx + k)` matches its
 * sprite's drawn size seamlessly, then drops explicitly to `0` (strict 1.0×
 * real-world scale) once `truePx >= symPx + k`.
 * @param {{symPx: number, truePx: number, trueSizeM: number, modelDiameterM: number,
 *   k?: number, maxBoost?: number}} params
 * @returns {number}
 */
export function iconModelMatchMinPixelSize({
  symPx,
  truePx,
  trueSizeM,
  modelDiameterM,
  k = ICON_SMOOTH_MAX_K_PX,
  maxBoost = MODEL_HANDOFF_MAX_BOOST,
}) {
  if (!(truePx > 0) || !(trueSizeM > 0) || !(modelDiameterM > 0)) return 0;
  const s = Math.max(0, symPx);
  // Exact true-size region: strictly 1.0× scale (guarantees minPixelSize === 0 at deep zoom).
  if (truePx >= s + k) return 0;
  const drawnPx = iconSmoothMax(s, truePx, k);
  const spherePerQuad = modelDiameterM / trueSizeM;
  const naturalModelPx = truePx * spherePerQuad;
  const matchedPx = drawnPx * spherePerQuad;
  return Math.min(matchedPx, naturalModelPx * maxBoost);
}

/**
 * Distance-driven blend weight in `[0, 1]` over `[symPx - 2k, symPx]` so tint
 * matching (amber military sprite → natural white PBR model) and vessel
 * ground-plane alignment finish cleanly by the `addPx` handoff point.
 * @param {number} symPx
 * @param {number} truePx
 * @param {number} [k=ICON_SMOOTH_MAX_K_PX]
 * @returns {number}
 */
export function iconTrueSizeTintMix(symPx, truePx, k = ICON_SMOOTH_MAX_K_PX) {
  if (!(symPx > 0) || !(truePx > 0)) return 0;
  const lo = Math.max(0, symPx - 2 * k);
  return smoothstep(lo, symPx, truePx);
}

/**
 * Far-zoom weight in `[0, 1]` for blending from crisp flat glyph (`0`) to 3D
 * angle view sprite (`1`) over `[VIEW_GLYPH_FADE_MIN_PX, VIEW_GLYPH_FADE_MAX_PX]`.
 * @param {number} drawnPx
 * @returns {number}
 */
export function iconViewGlyphWeight(drawnPx) {
  return smoothstep(VIEW_GLYPH_FADE_MIN_PX, VIEW_GLYPH_FADE_MAX_PX, drawnPx);
}

/**
 * Wall-clock dissolve multiplier in `[0, 1]`.
 * - `rate === 0`: `1` (no dissolve)
 * - `rate < 0`: fades out `1 -> 0` starting at `t0`
 * - `rate > 0`: fades in `0 -> 1` starting at `t0`
 * @param {number} wallTime Current wall-clock seconds ({@link wallClockSeconds}).
 * @param {number} t0 Start wall-clock seconds.
 * @param {number} rate Signed rate (`±1 / durationS`), or 0.
 * @returns {number}
 */
export function iconDissolveAlpha(wallTime, t0, rate) {
  if (!rate) return 1;
  const elapsed = Math.max(0, wallTime - t0);
  if (rate < 0) return Math.max(0, Math.min(1, 1 + elapsed * rate));
  return Math.max(0, Math.min(1, elapsed * rate));
}

/**
 * Start a wall-clock dissolve toward `nextDirection` ('in' | 'out') starting
 * continuously from `existing`'s current opacity at `nowMs`, so reversing
 * mid-transition never jumps opacity.
 * @param {{startedAtMs: number, durationMs: number, direction: 'in'|'out'}|null|undefined} existing
 * @param {'in'|'out'} nextDirection
 * @param {number} [nowMs=Date.now()]
 * @param {number} [durationMs=MODEL_DISSOLVE_MS]
 * @returns {{startedAtMs: number, durationMs: number, direction: 'in'|'out'}}
 */
export function iconDissolveReverse(
  existing,
  nextDirection,
  nowMs = Date.now(),
  durationMs = MODEL_DISSOLVE_MS,
) {
  let alpha = nextDirection === 'out' ? 1 : 0;
  if (existing && existing.durationMs > 0) {
    const durS = existing.durationMs / 1000;
    const rate = existing.direction === 'in' ? 1 / durS : -1 / durS;
    alpha = iconDissolveAlpha(
      wallClockSeconds(nowMs),
      wallClockSeconds(existing.startedAtMs),
      rate,
    );
  }
  const startedAtMs =
    nextDirection === 'out'
      ? nowMs - (1 - alpha) * durationMs
      : nowMs - alpha * durationMs;
  return { startedAtMs, durationMs, direction: nextDirection };
}

/**
 * CSS metres per pixel at `position` along `pose.direction`, matching
 * Cesium's `czm_metersPerPixel(positionEC)` for a perspective camera.
 * Returns `NaN` when the point is behind the eye or camera/viewport info is
 * missing.
 * @param {{position: {x:number,y:number,z:number}, direction: {x:number,y:number,z:number}, fovy: number}|null|undefined} pose
 * @param {{x:number,y:number,z:number}|null|undefined} position
 * @param {number} viewportHeightCssPx
 * @returns {number}
 */
export function cssMetersPerPixel(pose, position, viewportHeightCssPx) {
  if (
    !pose?.position ||
    !pose?.direction ||
    !position ||
    !(pose.fovy > 0) ||
    !(viewportHeightCssPx > 0)
  )
    return Number.NaN;
  const dx = position.x - pose.position.x;
  const dy = position.y - pose.position.y;
  const dz = position.z - pose.position.z;
  const depth =
    dx * pose.direction.x + dy * pose.direction.y + dz * pose.direction.z;
  if (!(depth > 0)) return Number.NaN;
  return (2 * depth * Math.tan(pose.fovy / 2)) / viewportHeightCssPx;
}

/** Screen half-extent, in CSS pixels, of a posed model about its anchor.
 * The placed frame columns are across, along and up. Project each physical
 * half-axis onto camera right or up; the fitted bracket has a 2 px margin.
 */
function modelBracketHalfExtent(
  axis,
  frame,
  beam,
  length,
  verticalHalfExtent,
  mpp,
) {
  const component = (i) =>
    Math.abs(axis.x * frame[i] + axis.y * frame[i + 1] + axis.z * frame[i + 2]);
  const halfSpan =
    (component(0) * beam) / 2 +
    (component(4) * length) / 2 +
    component(8) * verticalHalfExtent;
  return Math.ceil(halfSpan / mpp) + 2;
}

/** Fit a two-pixel bracket around the across, along and vertical dimensions
 * of the visual, expressed in the same units as unitsPerPixel.
 */
export function sizeOrientedBracket(
  out,
  pose,
  frame,
  beam,
  length,
  verticalHalfExtent,
  unitsPerPixel,
) {
  out.bracketHalfWidth = modelBracketHalfExtent(
    pose.right,
    frame,
    beam,
    length,
    verticalHalfExtent,
    unitsPerPixel,
  );
  out.bracketHalfHeight = modelBracketHalfExtent(
    pose.up,
    frame,
    beam,
    length,
    verticalHalfExtent,
    unitsPerPixel,
  );
}

/**
 * Match Cesium's shader-side `czm_nearFarScalar` interpolation (squared camera
 * distance with a 0.2 exponent) so CPU model-handoff eligibility agrees with
 * the GPU icon shader's symbolic size at every distance.
 * @param {{near:number,nearValue:number,far:number,farValue:number}|null|undefined} curve
 * @param {number} distanceM
 * @returns {number}
 */
export function iconNearFarScale(curve, distanceM) {
  if (!curve || !Number.isFinite(distanceM)) return 1;
  const nearSq = curve.near * curve.near;
  const farSq = curve.far * curve.far;
  if (!Number.isFinite(nearSq) || !Number.isFinite(farSq) || farSq <= nearSq) {
    return 1;
  }
  const rawT = (distanceM * distanceM - nearSq) / (farSq - nearSq);
  const t = Math.pow(Math.max(0, Math.min(1, rawT)), 0.2);
  return curve.nearValue + (curve.farValue - curve.nearValue) * t;
}

/**
 * Sizes many icons against one camera, allocating nothing: what
 * `cssMetersPerPixel`, `iconNearFarScale`, `iconDrawnPx` and the recession
 * scale (`render/recession.js` `recedeFactors`) give, worked out bit for bit
 * in the same order of operations, read and written through its own fields.
 * A number passed to or returned from a call the optimizer does not inline
 * is boxed into a new heap number, and a detection pass sizes every icon in
 * view. Set the camera once a pass (`view`, and `recedeBy` for icons that
 * recede), then for each icon `measure` it and read the fields.
 */
export class IconSizer {
  constructor() {
    // The camera, from `view`.
    this.eyeX = 0;
    this.eyeY = 0;
    this.eyeZ = 0;
    this.hasEye = false;
    this.poseX = 0;
    this.poseY = 0;
    this.poseZ = 0;
    this.dirX = 0;
    this.dirY = 0;
    this.dirZ = 0;
    this.tanHalfFovy = 0;
    this.viewportHeight = 0;
    this.posed = false;
    // How icons recede, from `recedeBy`.
    this.recedes = false;
    this.limbM = 1;
    this.strength = 0;
    this.shrink = 1;
    this.startLimbRatio = 0;
    this.scaleFloor = 1;
    // In: where the icon is (ECEF m), for `measure`, copied in by the
    // caller from its own position (read here, positions of many classes
    // would make the read box every number).
    this.posX = 0;
    this.posY = 0;
    this.posZ = 0;
    // In: the icon's symbolic size (CSS px) and true diameter (m), for `drawn`.
    this.symPx = 0;
    this.trueSizeM = 0;
    // Out, from `measure`: its distance from the eye, CSS metres per pixel
    // there (NaN as `cssMetersPerPixel` gives it), and its near-far scale.
    this.rangeM = Number.NaN;
    this.metersPerPixel = Number.NaN;
    this.nearFarScale = 1;
    // Out, from `measureRecede`: the recession scale at that distance.
    this.recedeScale = 1;
    // Out, from `drawn`: the drawn size (CSS px).
    this.drawnPx = 0;
  }

  /**
   * The camera for this pass.
   * @param {{position: {x:number,y:number,z:number}, direction: {x:number,y:number,z:number}, fovy: number}|null|undefined} pose
   * @param {{x:number,y:number,z:number}|null|undefined} eye Where distances are measured from.
   * @param {number} viewportHeightCssPx
   */
  view(pose, eye, viewportHeightCssPx) {
    this.hasEye = Boolean(eye);
    if (eye) {
      this.eyeX = eye.x;
      this.eyeY = eye.y;
      this.eyeZ = eye.z;
    }
    this.posed = Boolean(
      pose?.position &&
      pose?.direction &&
      pose.fovy > 0 &&
      viewportHeightCssPx > 0,
    );
    if (!this.posed) return;
    this.poseX = pose.position.x;
    this.poseY = pose.position.y;
    this.poseZ = pose.position.z;
    this.dirX = pose.direction.x;
    this.dirY = pose.direction.y;
    this.dirZ = pose.direction.z;
    this.tanHalfFovy = Math.tan(pose.fovy / 2);
    this.viewportHeight = viewportHeightCssPx;
  }

  /**
   * How icons recede this pass: a `recedeFrame` and its tuning.
   * @param {{active: boolean, limbM: number, strength: number, shrink?: number}} frame
   * @param {{startLimbRatio: number, scaleFloor: number}} params
   */
  recedeBy(frame, params) {
    this.recedes = frame.active;
    this.limbM = frame.limbM;
    this.strength = frame.strength;
    this.shrink = frame.shrink ?? 1;
    this.startLimbRatio = params.startLimbRatio;
    this.scaleFloor = params.scaleFloor;
  }

  /**
   * The icon at (`posX`, `posY`, `posZ`): its `rangeM`, `metersPerPixel`
   * and `nearFarScale` (by `curve`, as `iconNearFarScale`).
   * @param {{near:number,nearValue:number,far:number,farValue:number}|null|undefined} curve
   */
  measure(curve) {
    const px = this.posX;
    const py = this.posY;
    const pz = this.posZ;
    if (this.hasEye) {
      const x = this.eyeX - px;
      const y = this.eyeY - py;
      const z = this.eyeZ - pz;
      this.rangeM = Math.sqrt(x * x + y * y + z * z);
    } else this.rangeM = Number.NaN;
    this.metersPerPixel = Number.NaN;
    if (this.posed) {
      const dx = px - this.poseX;
      const dy = py - this.poseY;
      const dz = pz - this.poseZ;
      const depth = dx * this.dirX + dy * this.dirY + dz * this.dirZ;
      if (depth > 0)
        this.metersPerPixel =
          (2 * depth * this.tanHalfFovy) / this.viewportHeight;
    }
    const distanceM = this.rangeM;
    this.nearFarScale = 1;
    if (!curve || !Number.isFinite(distanceM)) return;
    const nearSq = curve.near * curve.near;
    const farSq = curve.far * curve.far;
    if (!Number.isFinite(nearSq) || !Number.isFinite(farSq) || farSq <= nearSq)
      return;
    const rawT = (distanceM * distanceM - nearSq) / (farSq - nearSq);
    const t = Math.pow(Math.max(0, Math.min(1, rawT)), 0.2);
    this.nearFarScale =
      curve.nearValue + (curve.farValue - curve.nearValue) * t;
  }

  /** The recession scale at the measured icon's `rangeM`, into `recedeScale`. */
  measureRecede() {
    const distanceM = this.rangeM;
    const shrink = this.shrink;
    if (!this.recedes || !Number.isFinite(distanceM) || distanceM < 0) {
      this.recedeScale = shrink;
      return;
    }
    const limbRatio = distanceM / this.limbM;
    if (limbRatio <= this.startLimbRatio) {
      this.recedeScale = shrink;
      return;
    }
    const t = Math.min(
      1,
      Math.max(
        0,
        (limbRatio - this.startLimbRatio) / (1 - this.startLimbRatio),
      ),
    );
    const ease = t * t * (3 - 2 * t) * this.strength;
    this.recedeScale = (1 + (this.scaleFloor - 1) * ease) * shrink;
  }

  /**
   * `iconDrawnPx(symPx, trueSizeM, metersPerPixel)` into `drawnPx`, from the
   * fields `symPx` and `trueSizeM` and the measured `metersPerPixel`.
   */
  drawn() {
    const symPx = this.symPx;
    const trueSizeM = this.trueSizeM;
    const metersPerPixel = this.metersPerPixel;
    const truePx =
      !(trueSizeM > 0) || !(metersPerPixel > 0)
        ? 0
        : trueSizeM / metersPerPixel;
    if (!(truePx > 0)) {
      this.drawnPx = symPx;
      return;
    }
    const k = ICON_SMOOTH_MAX_K_PX;
    const h = Math.max(k - Math.abs(symPx - truePx), 0);
    this.drawnPx = Math.max(symPx, truePx) + (h * h) / (4 * k);
  }
}

/**
 * Eye-space depth (metres) at which a world diameter `trueSizeM` spans
 * `targetPx` CSS pixels on screen.
 * @param {number} trueSizeM
 * @param {number} targetPx
 * @param {{fovy: number}|null|undefined} pose
 * @param {number} viewportHeightCssPx
 * @returns {number}
 */
export function modelHandoffRangeM(
  trueSizeM,
  targetPx,
  pose,
  viewportHeightCssPx,
) {
  if (
    !(trueSizeM > 0) ||
    !(targetPx > 0) ||
    !(pose?.fovy > 0) ||
    !(viewportHeightCssPx > 0)
  )
    return 0;
  return (
    (trueSizeM * viewportHeightCssPx) / (2 * Math.tan(pose.fovy / 2) * targetPx)
  );
}

/**
 * GLSL snippet shared with `IconSetPrimitive`'s vertex shader so GPU sizing,
 * tint matching, glyph/view cross-fade and wall-clock dissolve match JS
 * bit-for-bit.
 */
export const ICON_TRUE_SIZE_GLSL = /* glsl */ `
float iconSmoothMax(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0);
  return max(a, b) + (h * h) / (4.0 * k);
}

float iconTrueSizeTintMix(float symPx, float truePx, float k) {
  if (symPx <= 0.0 || truePx <= 0.0) return 0.0;
  float lo = max(0.0, symPx - 2.0 * k);
  return smoothstep(lo, symPx, truePx);
}

float iconViewGlyphWeight(float drawnPx) {
  return smoothstep(${VIEW_GLYPH_FADE_MIN_PX.toFixed(1)}, ${VIEW_GLYPH_FADE_MAX_PX.toFixed(1)}, drawnPx);
}

float iconDissolveAlpha(float wallTime, float t0, float rate) {
  if (rate == 0.0) return 1.0;
  float elapsed = max(0.0, wallTime - t0);
  return rate < 0.0
    ? clamp(1.0 + elapsed * rate, 0.0, 1.0)
    : clamp(elapsed * rate, 0.0, 1.0);
}
`;
