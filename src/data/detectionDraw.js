/**
 * @module detectionDraw
 * @description Pure, renderer-agnostic helpers for the detection overlay.
 *
 * Deliberately free of Cesium and DOM dependencies so the metric formatting,
 * glyph-width estimation, fade ramp, and corner-bracket geometry can be
 * unit-tested in isolation. The Canvas2D overlay (detection.js) imports these
 * and supplies the actual drawing surface.
 */
import { formatNumber, t } from '../i18n/index.js';
import { snapToHalfPixel, strokeCenter } from '../overlays/pixelSnap.js';
import { NATIVE_CARD_STYLE } from '../overlays/worldOverlayTokens.js';

/** @constant {number} Metres-to-feet conversion factor. */
const M_TO_FT = 3.28084;

/**
 * Formats an altitude in metres as an aviation flight level (hundreds of feet),
 * zero-padded to three digits. Returns '' for missing/zero/negative altitude so
 * the label gracefully degrades to id-only.
 * @param {number} altitudeMeters - Altitude above sea level in metres.
 * @returns {string} e.g. 'FL340', or '' when not applicable.
 */
export function formatFlightLevel(altitudeMeters) {
  if (!Number.isFinite(altitudeMeters) || altitudeMeters <= 0) return '';
  const fl = Math.round((altitudeMeters * M_TO_FT) / 100);
  return 'FL' + String(fl).padStart(3, '0');
}

/**
 * Formats a speed in knots as a short rounded label in the UI language.
 * Returns '' below 0.5 kn, as the vessel rows do, or for a non-finite speed.
 * @param {number} knots - Speed over ground in knots.
 * @returns {string} e.g. '14 kt' (ru '14 уз'), or '' when not applicable.
 */
export function formatKnots(knots) {
  if (!Number.isFinite(knots) || knots < 0.5) return '';
  return t('{n} kt', { n: formatNumber(Math.round(knots)) });
}

/**
 * Estimates the pixel width of a monospace string without touching the canvas.
 * For a fixed-advance font, width is exactly length × advance — this avoids a
 * per-label measureText() call (the old per-frame hot-path stall).
 * @param {string} text - The string to measure.
 * @param {number} charWidth - Per-glyph advance width in pixels.
 * @returns {number} Estimated width in pixels (0 for empty/null).
 */
export function monoTextWidth(text, charWidth) {
  if (!text) return 0;
  return text.length * charWidth;
}

/**
 * Computes a 0→1 fade-in alpha for a subtle "acquire" animation, ramping over
 * fadeMs from the first-seen timestamp. Defaults to fully visible (1) when the
 * timestamp is unknown or the fade window is non-positive.
 * @param {number} firstSeenMs - Timestamp the target first appeared.
 * @param {number} nowMs - Current timestamp.
 * @param {number} fadeMs - Fade-in duration in milliseconds.
 * @returns {number} Alpha in [0, 1].
 */
export function acquireAlpha(firstSeenMs, nowMs, fadeMs) {
  if (!Number.isFinite(firstSeenMs) || !(fadeMs > 0)) return 1;
  const elapsed = nowMs - firstSeenMs;
  if (elapsed <= 0) return 0;
  if (elapsed >= fadeMs) return 1;
  return elapsed / fadeMs;
}

/**
 * Appends one bracket-style bounding box (four L-shaped corner segments only)
 * to a path-like sink exposing moveTo(x, y) / lineTo(x, y). Designed so many
 * boxes accumulate into a single Path2D for one batched stroke() — replacing
 * the old per-box beginPath/stroke. Geometry matches the prior reticle exactly.
 * @param {{moveTo: Function, lineTo: Function}} sink - Path2D or compatible recorder.
 * @param {number} sx - Screen X centre of the box.
 * @param {number} sy - Screen Y centre of the box.
 * @param {number} halfW - Half-width of the box.
 * @param {number} halfH - Half-height of the box.
 */
export function appendCornerBracket(sink, sx, sy, halfW, halfH) {
  const x0 = sx - halfW;
  const y0 = sy - halfH;
  const x1 = sx + halfW;
  const y1 = sy + halfH;
  // Crisp refined corner arms: 30% of smaller half-extent, bounded [3, 7] px,
  // so tight boxes read as precision optical reticles rather than heavy frames.
  const seg = Math.max(
    3,
    Math.min(7, Math.round(Math.min(halfW, halfH) * 0.3)),
  );

  // top-left
  sink.moveTo(x0, y0 + seg);
  sink.lineTo(x0, y0);
  sink.lineTo(x0 + seg, y0);
  // top-right
  sink.moveTo(x1 - seg, y0);
  sink.lineTo(x1, y0);
  sink.lineTo(x1, y0 + seg);
  // bottom-right
  sink.moveTo(x1, y1 - seg);
  sink.lineTo(x1, y1);
  sink.lineTo(x1 - seg, y1);
  // bottom-left
  sink.moveTo(x0 + seg, y1);
  sink.lineTo(x0, y1);
  sink.lineTo(x0, y1 - seg);
}

/**
 * Appends a diagonal half-bracket (top-left and bottom-right L-corners only,
 * 2 moveTo + 4 lineTo) to a path-like sink for fixed infrastructure fixtures
 * (`CAM`, `ALPR`, `BIKE`, `SITE`), keeping them visually distinct from
 * 4-corner tracked vehicles and events.
 * @param {{moveTo: Function, lineTo: Function}} sink - Path2D or compatible recorder.
 * @param {number} sx - Screen X centre of the box.
 * @param {number} sy - Screen Y centre of the box.
 * @param {number} halfW - Half-width of the box.
 * @param {number} halfH - Half-height of the box.
 */
export function appendHalfBracket(sink, sx, sy, halfW, halfH) {
  const x0 = sx - halfW;
  const y0 = sy - halfH;
  const x1 = sx + halfW;
  const y1 = sy + halfH;
  const seg = Math.max(
    3,
    Math.min(7, Math.round(Math.min(halfW, halfH) * 0.3)),
  );

  // top-left
  sink.moveTo(x0, y0 + seg);
  sink.lineTo(x0, y0);
  sink.lineTo(x0 + seg, y0);
  // bottom-right
  sink.moveTo(x1, y1 - seg);
  sink.lineTo(x1, y1);
  sink.lineTo(x1 - seg, y1);
}

/**
 * Resolves a detectable object's semantic tier — the key into a theme's color
 * ramp. A layer-supplied `tier` wins; otherwise it derives from the coarse
 * `type` so hazards, launches, air quality, and fixed infrastructure never
 * fall through to civil cyan.
 * @param {{type?: string, tier?: string}} obj - Detectable object.
 * @returns {string} Tier key.
 */
export function resolveTier(obj) {
  if (obj && obj.tier) return obj.tier;
  const t = obj && obj.type;
  if (t === 'SEA') return 'sea';
  if (t === 'SAT') return 'space';
  if (t === 'VEH') return 'vehicle';
  if (t === 'FIRE') return 'fire';
  if (t === 'QUAKE') return 'seismic';
  if (t === 'LAUNCH') return 'launch';
  if (t === 'SITE') return 'site';
  if (t === 'AQI') return 'aq_good';
  if (t === 'CAM' || t === 'ALPR' || t === 'BIKE') return 'fixture';
  return 'civil';
}

/**
 * Computes the geometry of a SINGLE-LINE track label: callsign (bright) followed
 * on the same baseline by a dim altitude/metric micro-field. This is the
 * persistent label — type is carried by the platform icon, not text.
 * @param {string} primary - Callsign / id (bright).
 * @param {string} micro - Short metric, e.g. flight level digits or '14 kt' ('' = none).
 * @param {number} charWidth - Monospace glyph advance for the primary text, px.
 * @returns {{w: number, h: number, baseline: number, primaryX: number, microX: number, hasMicro: boolean}}
 */
export function measureTrackLabel(primary, micro, charWidth) {
  const padL = 5;
  const padR = 5;
  const padY = 2;
  const ASC = 8;
  const DESC = 3;
  const microGap = 5; // space between callsign and the micro-field
  const MICRO_SCALE = 0.9; // micro renders slightly smaller than the callsign
  const hasMicro = !!(micro && micro.length);
  const wPrimary = monoTextWidth(primary, charWidth);
  const wMicro = hasMicro ? monoTextWidth(micro, charWidth * MICRO_SCALE) : 0;
  const textW = wPrimary + (hasMicro ? microGap + wMicro : 0);
  const w = Math.ceil(padL + textW + padR);
  const baseline = padY + ASC + 0.5;
  const h = Math.ceil(padY + ASC + DESC + padY);
  const primaryX = padL;
  const microX = primaryX + wPrimary + microGap;
  return { w, h, baseline, primaryX, microX, hasMicro };
}

/**
 * Returns whether a screen-space card intersects any reserved UI rectangle.
 * Touching edges are allowed; positive padding expands the exclusion gap.
 * @param {{x:number,y:number,w:number,h:number}} rect - Candidate card rectangle.
 * @param {Array<{x:number,y:number,w:number,h:number}>} obstacles - HUD rectangles.
 * @param {number} [padding=0] - Additional separation in CSS pixels.
 * @returns {boolean} True when the card would be covered by a HUD rectangle.
 */
export function rectIntersectsAny(rect, obstacles, padding = 0) {
  if (!rect || !Array.isArray(obstacles)) return false;
  return obstacles.some(
    (obstacle) =>
      obstacle &&
      rect.x < obstacle.x + obstacle.w + padding &&
      rect.x + rect.w + padding > obstacle.x &&
      rect.y < obstacle.y + obstacle.h + padding &&
      rect.y + rect.h + padding > obstacle.y,
  );
}

/**
 * Linear near/far interpolation matching Cesium's NearFarScalar — maps a camera
 * distance to a scale, clamped to the near value when closer than `near` and the
 * far value when beyond `far`. Lets the detection reticle track a billboard's
 * on-screen size (which uses the same scaleByDistance curve).
 * @param {number} distance - Camera-to-object distance, metres.
 * @param {number} near - Near distance, metres.
 * @param {number} nearValue - Scale at/under the near distance.
 * @param {number} far - Far distance, metres.
 * @param {number} farValue - Scale at/over the far distance.
 * @returns {number} Interpolated scale.
 */
export function nearFarScale(distance, near, nearValue, far, farValue) {
  if (!(far > near)) return nearValue;
  if (distance <= near) return nearValue;
  if (distance >= far) return farValue;
  const t = (distance - near) / (far - near);
  return nearValue + t * (farValue - nearValue);
}

/**
 * Mix a hex colour `#RRGGBB` toward white by `pct` (0..1) so tier-tinted
 * primary callsigns read crisply over dark glass while preserving hue identity.
 * Non-hex inputs pass through unchanged.
 * @param {string} color - Hex colour string.
 * @param {number} [pct=0.28] - White mix fraction in `[0, 1]`.
 * @returns {string} Mixed RGB string or original color.
 */
export function mixColorTowardWhite(color, pct = 0.28) {
  if (typeof color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(color))
    return color;
  const v = Number.parseInt(color.slice(1), 16);
  const r = Math.round(((v >> 16) & 255) * (1 - pct) + 255 * pct);
  const g = Math.round(((v >> 8) & 255) * (1 - pct) + 255 * pct);
  const b = Math.round((v & 255) * (1 - pct) + 255 * pct);
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * Unified Light-Casing bracket painter on the normal-blend shared canvas.
 * Replaces both screen-blended brackets (which washed out on sunlit roofs) and
 * transit's heavy 3.25 px opaque black outline with one cohesive sensor look:
 * a subtle colour feather, a dialed-back 0.27-alpha dark casing, and a crisp
 * core — zero `shadowBlur` passes. Leaves its stroke styles set: a caller saves
 * and restores the context once around all its paths (each `save` makes an
 * object in Chrome), or uses `paintDetectionBracket`.
 * @param {CanvasRenderingContext2D} ctx - Shared normal-blend context.
 * @param {Path2D} path - Batched pixel-snapped bracket geometry.
 * @param {string} color - Tier colour.
 * @param {number} [alpha=1] - Composed bracket opacity in `[0, 1]`.
 * @param {number} [coreWidth=1.05] - Core stroke width (1.05 ambient, 1.3 protected).
 */
export function strokeDetectionBracket(
  ctx,
  path,
  color,
  alpha = 1,
  coreWidth = 1.05,
  casingAlpha = 0.27,
  casingWidth = 2.15,
) {
  ctx.globalCompositeOperation = 'source-over';
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  // Whisper outer colour feather (replaces expensive CSS/Canvas shadowBlur)
  ctx.globalAlpha = alpha * 0.09;
  ctx.strokeStyle = color;
  ctx.lineWidth = 4;
  ctx.stroke(path);
  // Dark casing: vanishes on dark ground, holds contrast on sunlit concrete/roofs
  ctx.globalAlpha = alpha * casingAlpha;
  ctx.strokeStyle = NATIVE_CARD_STYLE.shelfCasingColor;
  ctx.lineWidth = casingWidth;
  ctx.stroke(path);
  // Crisp tier-coloured core
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = coreWidth;
  ctx.stroke(path);
}

/** `strokeDetectionBracket` alone, the context left as it was. */
export function paintDetectionBracket(ctx, ...bracket) {
  ctx.save?.();
  strokeDetectionBracket(ctx, ...bracket);
  ctx.restore?.();
}

/**
 * Additive-feel thin rectangle + strong satellite/plane corner-reticle painter
 * for street vehicle bounding boxes on the normal-blend canvas. Strokes a
 * whisper-thin hairline perimeter beneath strong corner L-ticks with subtle
 * additive corner luminance and zero dark `#05080C` casing so dense corridors
 * stay crisp and unified with orbital and airborne reticles. Leaves its stroke
 * styles set, as `strokeDetectionBracket` does.
 * @param {CanvasRenderingContext2D} ctx - Shared normal-blend context.
 * @param {Path2D} path - Batched pixel-snapped thin rectangle geometry.
 * @param {string} color - Tier colour.
 * @param {number} [alpha=1] - Composed frame opacity in `[0, 1]`.
 * @param {Path2D|null} [cornerPath=null] - Batched strong L-corner geometry.
 * @param {number} [coreWidth=1.05] - Base core width (1.05 ambient, 1.3 protected).
 */
export function strokeDetectionFrame(
  ctx,
  path,
  color,
  alpha = 1,
  cornerPath = null,
  coreWidth = 1.05,
) {
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  ctx.strokeStyle = color;
  // Pass 1: thin hairline perimeter rectangle
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = alpha * 0.34;
  ctx.lineWidth = 0.8;
  ctx.stroke(path);
  const strongPath = cornerPath || path;
  // Pass 2: subtle additive luminance strictly at the strong corners
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = alpha * 0.16;
  ctx.lineWidth = 2.4;
  ctx.stroke(strongPath);
  // Pass 3: crisp strong corners matching satellite/aircraft reticles
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = alpha * 0.96;
  ctx.lineWidth = Math.max(coreWidth, 1.2);
  ctx.stroke(strongPath);
}

/** `strokeDetectionFrame` alone, the context left as it was. */
export function paintDetectionFrame(ctx, ...frame) {
  ctx.save?.();
  strokeDetectionFrame(ctx, ...frame);
  ctx.restore?.();
}

/**
 * Appends one pixel-snapped closed hairline rectangle subpath to `sink`, and
 * when `cornerSink` is provided, appends four matching L-shaped corner arms on
 * the exact same snapped pixel edges so the strong corners align 1:1 with the
 * thin bounding box.
 * @param {{rect: Function}} sink - Path2D or compatible recorder for the thin box.
 * @param {number} sx - Screen X centre of the box.
 * @param {number} sy - Screen Y centre of the box.
 * @param {number} halfW - Half-width of the box.
 * @param {number} halfH - Half-height of the box.
 * @param {{moveTo: Function, lineTo: Function}|null} [cornerSink=null] - Optional recorder for strong L-corners.
 */
export function appendDetectionFrame(
  sink,
  sx,
  sy,
  halfW,
  halfH,
  cornerSink = null,
) {
  const x0 = snapToHalfPixel(sx - halfW);
  const y0 = snapToHalfPixel(sy - halfH);
  const x1 = Math.max(x0 + 1, snapToHalfPixel(sx + halfW));
  const y1 = Math.max(y0 + 1, snapToHalfPixel(sy + halfH));
  const w = x1 - x0;
  const h = y1 - y0;
  sink.rect(x0, y0, w, h);
  if (!cornerSink) return;
  const minSpan = Math.min(w, h);
  const seg = Math.min(
    minSpan * 0.42,
    Math.max(2, Math.min(5, Math.floor(minSpan * 0.28))),
  );
  // top-left
  cornerSink.moveTo(x0, y0 + seg);
  cornerSink.lineTo(x0, y0);
  cornerSink.lineTo(x0 + seg, y0);
  // top-right
  cornerSink.moveTo(x1 - seg, y0);
  cornerSink.lineTo(x1, y0);
  cornerSink.lineTo(x1, y0 + seg);
  // bottom-right
  cornerSink.moveTo(x1, y1 - seg);
  cornerSink.lineTo(x1, y1);
  cornerSink.lineTo(x1 - seg, y1);
  // bottom-left
  cornerSink.moveTo(x0 + seg, y1);
  cornerSink.lineTo(x0, y1);
  cornerSink.lineTo(x0, y1 - seg);
}

/** Backwards-compatible alias routing legacy callers through the unified painter. */
export function paintTransitBracket(ctx, path, color, alpha = 1) {
  paintDetectionBracket(ctx, path, color, alpha, 1.05);
}

/** Use the same hairline offset as the callout leader. */
export function appendTransitBracket(sink, sx, sy, halfW, halfH) {
  appendCornerBracket(sink, strokeCenter(sx), strokeCenter(sy), halfW, halfH);
}

/** Keep diagonal fixture ticks on the same moving origin as full brackets. */
export function appendSnappedHalfBracket(sink, sx, sy, halfW, halfH) {
  appendHalfBracket(sink, strokeCenter(sx), strokeCenter(sy), halfW, halfH);
}
