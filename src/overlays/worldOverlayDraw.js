/**
 * @module worldOverlayDraw
 * @description Pure geometry, measurement, and Canvas2D painters for the
 * shared world overlay. This module owns presentation only: no layer state,
 * fetching, Cesium scene queries, or source selection policy belongs here.
 */

import {
  GLASS_CALLOUT_THEME_PLATES,
  glassCalloutPlateForTheme,
  mixColorTowardWhite,
  NATIVE_CARD_STYLE,
  NATIVE_CARD_THEME_PLATES,
  nativeCardPlateForTheme,
  normalizeOverlayColor,
  WORLD_OVERLAY_STYLE,
} from './worldOverlayTokens.js';
import { strokeCenter } from './pixelSnap.js';

// Two high-cardinality infrastructure sources share this cache; 1024 avoids
// repeated O(n) eviction scans while keeping host-lifetime retention bounded.
const TEXT_MEASURE_CACHE_LIMIT = 1024;
const _textMeasureCache = new Map();
const _fittedNativeTextCache = new Map();
const FITTED_NATIVE_TEXT_CACHE_LIMIT = 256;
let _textMeasureCacheSize = 0;
let _textMeasureEpoch = 0;
// Recency is a monotonic integer stamp rather than a doubly linked list: a
// cache hit happens twice per painted entry per frame, and re-linking four
// object pointers on every hit costs real write-barrier traffic. A Smi store
// costs nothing, and eviction (only above the cap) can afford a scan.
let _textMeasureClock = 0;
let _fontInvalidationInstalled = false;
let _fontInvalidationGeneration = 0;
let _observedFontSet = null;
let _activeThemeName = 'normal';
let _activeNativeCardPlate = NATIVE_CARD_THEME_PLATES._default;
let _activeGlassCalloutPlate = GLASS_CALLOUT_THEME_PLATES._default;
let _activeGlassWeight = 0;

/**
 * Update the active visual theme used by `paintNativeCard` and glass callouts
 * so selected cards and harmonized ambient callouts share the exact
 * `calloutPlate` hue family as `paintDetectionCallout`.
 * @param {string|null|undefined} themeName
 */
export function setWorldOverlayDrawTheme(themeName) {
  const normalized = String(themeName || 'normal').trim() || 'normal';
  _activeThemeName = normalized;
  _activeNativeCardPlate = nativeCardPlateForTheme(normalized);
  _activeGlassCalloutPlate = glassCalloutPlateForTheme(normalized);
}

/**
 * Set the frame-level zoom-adaptive Cockpit Glass weight [0, 1] used by
 * harmonized `cardStyle: 'glass'` ambient labels and cards.
 * @param {number} weight
 */
export function setWorldOverlayGlassWeight(weight) {
  _activeGlassWeight = Number.isFinite(weight)
    ? Math.max(0, Math.min(1, weight))
    : 0;
}

/** @returns {string} Currently active overlay theme name. */
export function getWorldOverlayDrawTheme() {
  return _activeThemeName;
}

function PlacementRect() {
  this.x = 0.5;
  this.y = 0.5;
  this.w = 0.5;
  this.h = 0.5;
  this.x = 0;
  this.y = 0;
  this.w = 0;
  this.h = 0;
}
// Keep `Object.prototype` so structural equality checks treat rects as plain
// `{x, y, w, h}` records while preserving a dedicated V8 double-field map.
PlacementRect.prototype = Object.prototype;

function createPlacementRect() {
  return new PlacementRect();
}

function OverlayPlacement() {
  this.corner = '';
  this.rect = createPlacementRect();
  this.centerX = 0.5;
  this.centerY = 0.5;
  this.anchorX = 0.5;
  this.anchorY = 0.5;
  this.leaderOffset = 0.5;
  this.leadFromX = 0.5;
  this.leadFromY = 0.5;
  this.leadToX = 0.5;
  this.leadToY = 0.5;
  this.paintScale = 1.5;
  this.centerX = 0;
  this.centerY = 0;
  this.anchorX = 0;
  this.anchorY = 0;
  this.leaderOffset = 0;
  this.leadFromX = 0;
  this.leadFromY = 0;
  this.leadToX = 0;
  this.leadToY = 0;
  this.paintScale = 1.0;
}
// Keep `Object.prototype` so structural equality checks treat placements as
// plain records while preserving a dedicated V8 double-field map.
OverlayPlacement.prototype = Object.prototype;

/** Create a pre-shaped placement object so V8 keeps double fields unboxed. */
export function createOverlayPlacement() {
  return new OverlayPlacement();
}

/** Create a pre-shaped layout object for `measureOverlayEntry`. */
export function createOverlayLayout() {
  return {
    w: 0,
    h: 0,
    padX: 0,
    padY: 0,
    padBottom: 0,
    titleGap: 0,
    titleH: 0,
    lineH: 0,
    dividerH: 0,
    thumbW: 0,
    thumbH: 0,
  };
}

function evictOldestTextMeasureEntry() {
  let oldestFont = null;
  let oldestText = null;
  let oldestUsedAt = Number.POSITIVE_INFINITY;
  _textMeasureCache.forEach((fontCache, font) => {
    fontCache.forEach((entry, text) => {
      if (entry.usedAt >= oldestUsedAt) return;
      oldestUsedAt = entry.usedAt;
      oldestFont = font;
      oldestText = text;
    });
  });
  if (oldestFont === null) return;
  const fontCache = _textMeasureCache.get(oldestFont);
  fontCache.delete(oldestText);
  if (fontCache.size === 0) _textMeasureCache.delete(oldestFont);
  _textMeasureCacheSize--;
}

/** Clear cached text widths after web-font availability changes. */
export function clearWorldOverlayTextMeasureCache() {
  _textMeasureCache.clear();
  _textMeasureCacheSize = 0;
  _textMeasureClock = 0;
  _textMeasureEpoch++;
  _fittedNativeTextCache?.clear?.();
}

/** Install the font-loading invalidation hooks once, when the API exists. */
export function installWorldOverlayFontInvalidation() {
  if (
    _fontInvalidationInstalled ||
    typeof document === 'undefined' ||
    !document.fonts
  )
    return;
  _fontInvalidationInstalled = true;
  _observedFontSet = document.fonts;
  const generation = ++_fontInvalidationGeneration;
  Promise.resolve(document.fonts.ready)
    .then(() => {
      if (generation === _fontInvalidationGeneration)
        clearWorldOverlayTextMeasureCache();
    })
    .catch(() => {});
  _observedFontSet.addEventListener?.(
    'loadingdone',
    clearWorldOverlayTextMeasureCache,
  );
}

/** Remove font hooks and cached measurements when the overlay host is destroyed. */
export function destroyWorldOverlayDraw() {
  _fontInvalidationGeneration++;
  _observedFontSet?.removeEventListener?.(
    'loadingdone',
    clearWorldOverlayTextMeasureCache,
  );
  _observedFontSet = null;
  _fontInvalidationInstalled = false;
  _activeThemeName = 'normal';
  _activeNativeCardPlate = NATIVE_CARD_THEME_PLATES._default;
  _activeGlassCalloutPlate = GLASS_CALLOUT_THEME_PLATES._default;
  _activeGlassWeight = 0;
  clearWorldOverlayTextMeasureCache();
}

/** The most of a card's content width its status chip may take. */
const CHIP_SHARE = 0.48;

/**
 * Measure text with a font-aware cache.
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} text
 * @param {string} font
 * @returns {number}
 */
export function measureWorldOverlayText(ctx, text, font) {
  if (!_fontInvalidationInstalled) installWorldOverlayFontInvalidation();
  const normalizedText = String(text ?? '');
  const normalizedFont = String(font || WORLD_OVERLAY_STYLE.fontLabel);
  let fontCache = _textMeasureCache.get(normalizedFont);
  const cached = fontCache?.get(normalizedText);
  if (cached) {
    cached.usedAt = ++_textMeasureClock;
    return cached.width;
  }
  ctx.font = normalizedFont;
  const width = Number(ctx.measureText(normalizedText)?.width) || 0;
  if (!fontCache) {
    fontCache = new Map();
    _textMeasureCache.set(normalizedFont, fontCache);
  }
  fontCache.set(normalizedText, { width, usedAt: ++_textMeasureClock });
  _textMeasureCacheSize++;
  if (_textMeasureCacheSize > TEXT_MEASURE_CACHE_LIMIT)
    evictOldestTextMeasureEntry();
  return width;
}

/**
 * Append a rounded rectangle to the current Canvas2D path.
 * @param {CanvasRenderingContext2D|Path2D} path
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @param {number} radius
 */
export function roundedRectPath(
  path,
  x,
  y,
  w,
  h,
  radius = WORLD_OVERLAY_STYLE.radius,
) {
  if (typeof path.roundRect === 'function') {
    path.roundRect(x, y, w, h, radius);
    return;
  }
  const r = Math.max(0, Math.min(Number(radius) || 0, w / 2, h / 2));
  path.moveTo(x + r, y);
  path.arcTo(x + w, y, x + w, y + h, r);
  path.arcTo(x + w, y + h, x, y + h, r);
  path.arcTo(x, y + h, x, y, r);
  path.arcTo(x, y, x + w, y, r);
  path.closePath();
}

/**
 * Cover-fit an image, video or canvas into a box, cropping the overflow
 * evenly; a source without dimensions draws nothing.
 */
export function drawCover(ctx, image, x, y, w, h) {
  const iw = image?.naturalWidth || image?.videoWidth || image?.width;
  const ih = image?.naturalHeight || image?.videoHeight || image?.height;
  if (!iw || !ih) return;
  const s = Math.max(w / iw, h / ih);
  const sw = w / s;
  const sh = h / s;
  ctx.drawImage(image, (iw - sw) / 2, (ih - sh) / 2, sw, sh, x, y, w, h);
}

/**
 * FIRMS-compatible distance fade: full through 70% of the far range, then a
 * linear ramp to zero. A finite minimum is a hard near-range policy boundary.
 * @param {number} distanceM
 * @param {object} [options]
 * @param {number} [options.minDistance]
 * @param {number} [options.maxDistance]
 * @param {number} [options.fadeStartRatio]
 * @returns {number}
 */
export function distanceFade(
  distanceM,
  {
    minDistance = 0,
    maxDistance = Number.POSITIVE_INFINITY,
    fadeStartRatio = 0.7,
  } = {},
) {
  if (!Number.isFinite(distanceM)) return 0;
  const min = Number.isFinite(minDistance) ? Math.max(0, minDistance) : 0;
  if (distanceM < min) return 0;
  if (!Number.isFinite(maxDistance)) return 1;
  const max = Math.max(min, maxDistance);
  if (distanceM >= max) return 0;
  const ratio = Math.max(0, Math.min(1, Number(fadeStartRatio) || 0));
  const fadeStart = min + (max - min) * ratio;
  if (distanceM <= fadeStart || fadeStart >= max) return 1;
  return 1 - (distanceM - fadeStart) / (max - fadeStart);
}

/**
 * Cesium NearFarScalar-compatible distance scale for a complete overlay card.
 * Values clamp outside the curve and interpolate linearly between its stops.
 * @param {number} distanceM
 * @param {object|null} [curve]
 * @param {number} [curve.near]
 * @param {number} [curve.nearValue]
 * @param {number} [curve.far]
 * @param {number} [curve.farValue]
 * @returns {number}
 */
export function distanceScale(distanceM, curve = null) {
  if (!curve || !Number.isFinite(distanceM)) return 1;
  const near = Math.max(0, Number(curve.near) || 0);
  const far = Math.max(near, Number(curve.far) || near);
  const nearValue = Math.max(0, Number(curve.nearValue) || 0);
  const farValue = Math.max(0, Number(curve.farValue) || 0);
  if (distanceM <= near || far === near) return nearValue;
  if (distanceM >= far) return farValue;
  const progress = (distanceM - near) / (far - near);
  return nearValue + (farValue - nearValue) * progress;
}

/**
 * Source-configurable camera-altitude scale for a complete overlay card.
 * The first leg may use smoothstep to preserve CCTV's shipped street-to-city
 * transition; the second leg is linear and clamps at the source's minimum.
 * @param {number} altitudeM
 * @param {object|null} [curve]
 * @returns {number}
 */
export function altitudeScale(altitudeM, curve = null) {
  if (!curve || !Number.isFinite(altitudeM)) return 1;
  const fullEnd = Number(curve.fullEnd);
  const midEnd = Number(curve.midEnd);
  const end = Number(curve.end);
  const midValue = Number(curve.midValue);
  const endValue = Number(curve.endValue);
  if (
    !Number.isFinite(fullEnd) ||
    !Number.isFinite(midEnd) ||
    !Number.isFinite(end) ||
    !Number.isFinite(midValue) ||
    !Number.isFinite(endValue)
  )
    return 1;
  if (altitudeM <= fullEnd) return 1;
  if (altitudeM <= midEnd) {
    const span = Math.max(1, midEnd - fullEnd);
    let progress = Math.max(0, Math.min(1, (altitudeM - fullEnd) / span));
    if (curve.smoothToMid === true)
      progress = progress * progress * (3 - 2 * progress);
    return 1 + (midValue - 1) * progress;
  }
  if (altitudeM >= end) return endValue;
  const progress = Math.max(
    0,
    Math.min(1, (altitudeM - midEnd) / Math.max(1, end - midEnd)),
  );
  return midValue + (endValue - midValue) * progress;
}

/**
 * Linear camera-altitude fade. Sources opt in with finite fade boundaries.
 * @param {number} altitudeM
 * @param {object} [options]
 * @param {number} [options.minAltitude]
 * @param {number} [options.fadeStart]
 * @param {number} [options.fadeEnd]
 * @returns {number}
 */
export function altitudeFade(
  altitudeM,
  {
    minAltitude = Number.NEGATIVE_INFINITY,
    fadeStart = Number.POSITIVE_INFINITY,
    fadeEnd = Number.POSITIVE_INFINITY,
  } = {},
) {
  if (!Number.isFinite(altitudeM)) return 1;
  if (Number.isFinite(minAltitude) && altitudeM < minAltitude) return 0;
  if (!Number.isFinite(fadeEnd)) return 1;
  const end = fadeEnd;
  const start = Number.isFinite(fadeStart) ? Math.min(fadeStart, end) : end;
  if (altitudeM <= start) return 1;
  if (altitudeM >= end || start === end) return 0;
  return 1 - (altitudeM - start) / (end - start);
}

/** Multiply the five independent opacity channels in the binding order. */
export function combinedOverlayAlpha({
  sourceAlpha = 1,
  temporalFade = 1,
  distanceFade: distanceAlpha = 1,
  altitudeFade: altitudeAlpha = 1,
  keyholeEdgeFade = 1,
} = {}) {
  return (
    clampUnit(sourceAlpha) *
    clampUnit(temporalFade) *
    clampUnit(distanceAlpha) *
    clampUnit(altitudeAlpha) *
    clampUnit(keyholeEdgeFade)
  );
}

function clampUnit(value) {
  return Number.isFinite(Number(value))
    ? Math.max(0, Math.min(1, Number(value)))
    : 1;
}

function trackDisplayText(entry) {
  const title = entry?.title || '';
  const detail = Array.isArray(entry?.details) ? entry.details[0] || '' : '';
  if (
    entry._overlayTrackDisplayTitle !== title ||
    entry._overlayTrackDisplayDetail !== detail
  ) {
    entry._overlayTrackDisplayTitle = title;
    entry._overlayTrackDisplayDetail = detail;
    entry._overlayTrackDisplayText =
      title && detail ? `${title} · ${detail}` : title || detail;
  }
  return entry._overlayTrackDisplayText || '';
}

function detailRowText(detail) {
  if (detail && typeof detail === 'object') {
    const label = String(detail.label ?? '').trim();
    const value = String(detail.value ?? '').trim();
    return label && value ? `${label} ${value}` : label || value;
  }
  return String(detail ?? '');
}

/**
 * Resolve and cache the structured header/chip/accent model for a native card.
 * Recomputed only when the entry's header/status/accent fields change, keeping
 * steady frames allocation-free.
 */
function resolveNativeCardCache(entry) {
  const rawTitle = String(entry?.title ?? '');
  const rawMicro = String(entry?.micro ?? entry?.meta ?? '');
  const rawStatus = String(entry?.status ?? '');
  const rawEmphasis =
    entry?.emphasis === true
      ? true
      : typeof entry?.emphasis === 'string'
        ? entry.emphasis
        : false;
  const rawAccent = String(entry?.accent || WORLD_OVERLAY_STYLE.accent);
  let cache = entry?._overlayNativeCache;
  if (
    cache &&
    cache.rawTitle === rawTitle &&
    cache.rawMicro === rawMicro &&
    cache.rawStatus === rawStatus &&
    cache.rawEmphasis === rawEmphasis &&
    cache.rawAccent === rawAccent
  ) {
    return cache;
  }
  const accent = normalizeOverlayColor(rawAccent);
  const titleColor = mixColorTowardWhite(accent, 0.28);
  let chip = '';
  if (rawStatus.trim()) {
    chip = rawStatus.trim().toUpperCase();
  } else if (typeof rawEmphasis === 'string' && rawEmphasis.trim()) {
    chip = rawEmphasis.trim().toUpperCase();
  } else if (rawEmphasis === true) {
    chip = 'EMERGENCY';
  }
  const trimmedTitle = rawTitle.trim();
  const trimmedMicro = rawMicro.trim();
  let primary = trimmedTitle;
  let micro = trimmedMicro;
  if (!trimmedMicro && trimmedTitle.includes(' · ')) {
    const parts = trimmedTitle.split(' · ');
    primary = parts[0].trim();
    const rest = [];
    for (let i = 1; i < parts.length; i++) {
      const part = parts[i].trim();
      if (part) rest.push(part);
    }
    // A status the entry carries (`status`: a tracked plane's age or SIGNAL
    // LOST, already worded) is its chip; only a bare EMERGENCY word at the
    // end of the title is lifted into one here.
    if (rest.length > 0) {
      const lastUpper = rest[rest.length - 1].toUpperCase();
      if (lastUpper === 'EMERGENCY') {
        if (!chip) chip = lastUpper;
        if (chip === lastUpper) rest.pop();
      }
    }
    micro = rest.join(' · ');
  }
  cache = {
    rawTitle,
    rawMicro,
    rawStatus,
    rawEmphasis,
    rawAccent,
    accent,
    titleColor,
    primary,
    micro,
    chip,
  };
  if (entry && typeof entry === 'object') entry._overlayNativeCache = cache;
  return cache;
}

const LABEL_BADGE_H = 16;
const LABEL_BADGE_RADIUS = 8;
const LABEL_BADGE_PAD_X = 5;
const LABEL_BADGE_MIN_W = 22;
const LABEL_BADGE_GAP = 5;
const LABEL_BADGE_RING = 'rgba(4, 12, 20, 0.7)';
const _badgeInkCache = new Map();

function badgeInkColor(color) {
  if (typeof color !== 'string' || !color) return '#ffffff';
  const cached = _badgeInkCache.get(color);
  if (cached) return cached;
  let r = 0;
  let g = 0;
  let b = 0;
  const hex = color.trim();
  if (hex.startsWith('#')) {
    const raw = hex.slice(1);
    if (raw.length === 3) {
      r = parseInt(raw[0] + raw[0], 16);
      g = parseInt(raw[1] + raw[1], 16);
      b = parseInt(raw[2] + raw[2], 16);
    } else if (raw.length >= 6) {
      r = parseInt(raw.slice(0, 2), 16);
      g = parseInt(raw.slice(2, 4), 16);
      b = parseInt(raw.slice(4, 6), 16);
    }
  } else {
    const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(hex);
    if (m) {
      r = Number(m[1]);
      g = Number(m[2]);
      b = Number(m[3]);
    }
  }
  const toLinear = (c) => {
    const s = Math.max(0, Math.min(255, Number.isFinite(c) ? c : 0)) / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const lum =
    0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
  // Pick whichever ink yields the higher WCAG contrast ratio against the pill fill
  // (#06130b relative luminance ~0.0044 vs #ffffff 1.0).
  const darkContrast = (lum + 0.05) / 0.0544;
  const lightContrast = 1.05 / (lum + 0.05);
  const ink = darkContrast >= lightContrast ? '#06130b' : '#ffffff';
  if (_badgeInkCache.size < 128) _badgeInkCache.set(color, ink);
  return ink;
}

function measureLabelBadgeWidth(ctx, badge) {
  if (typeof badge?.text !== 'string' || !badge.text) return 0;
  const textW = measureWorldOverlayText(
    ctx,
    badge.text,
    WORLD_OVERLAY_STYLE.fontTrack,
  );
  return Math.max(LABEL_BADGE_MIN_W, Math.ceil(textW) + LABEL_BADGE_PAD_X * 2);
}

function drawLabelBadge(ctx, badge, bx, by, bw, bh, alpha, paintScale = 1) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  roundedRectPath(ctx, bx, by, bw, bh, LABEL_BADGE_RADIUS);
  ctx.fillStyle = badge.color || WORLD_OVERLAY_STYLE.accent;
  ctx.fill();
  ctx.strokeStyle = LABEL_BADGE_RING;
  ctx.lineWidth = 1 / (paintScale || 1);
  ctx.stroke();
  ctx.font = WORLD_OVERLAY_STYLE.fontTrack;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = badgeInkColor(badge.color || WORLD_OVERLAY_STYLE.accent);
  ctx.fillText(badge.text, bx + bw * 0.5, by + bh * 0.5 + 0.5);
  ctx.restore();
}

/**
 * Measure the selected entry variant into a caller-owned layout object.
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} entry
 * @param {object} [out]
 * @returns {{w:number,h:number,padX:number,padY:number,titleH:number,lineH:number,dividerH?:number,thumbW:number,thumbH:number}}
 */
export function measureOverlayEntry(ctx, entry, out = createOverlayLayout()) {
  const variant =
    entry?.selected && entry?.variant !== 'thumbnail'
      ? 'selected'
      : String(entry?.variant || 'label');
  const details = Array.isArray(entry?.details) ? entry.details : [];
  const selected = variant === 'selected';
  const tracked = variant === 'tracked';
  const isNative = selected || tracked;

  if (isNative) {
    const header = resolveNativeCardCache(entry);
    const primaryW = measureWorldOverlayText(
      ctx,
      header.primary,
      NATIVE_CARD_STYLE.fontTitle,
    );
    const microW = header.micro
      ? measureWorldOverlayText(ctx, header.micro, NATIVE_CARD_STYLE.fontMicro)
      : 0;
    // A chip whose text runs (an age) is sized by its widest form
    // (`statusSizer`), so the card keeps one width while it counts.
    const chipW = header.chip
      ? Math.ceil(
          Math.max(
            measureWorldOverlayText(
              ctx,
              header.chip,
              NATIVE_CARD_STYLE.fontChip,
            ),
            entry?.statusSizer
              ? measureWorldOverlayText(
                  ctx,
                  entry.statusSizer,
                  NATIVE_CARD_STYLE.fontChip,
                )
              : 0,
          ),
        ) +
        NATIVE_CARD_STYLE.chipPadX * 2
      : 0;
    const headerW =
      primaryW +
      (microW > 0 ? NATIVE_CARD_STYLE.microGap + microW : 0) +
      (chipW > 0 ? NATIVE_CARD_STYLE.chipGap + chipW : 0);
    let detailWidth = 0;
    for (let i = 0; i < details.length; i++) {
      detailWidth = Math.max(
        detailWidth,
        measureWorldOverlayText(
          ctx,
          detailRowText(details[i]),
          NATIVE_CARD_STYLE.fontDetail,
        ),
      );
    }
    out.padX = NATIVE_CARD_STYLE.padX;
    out.padY = NATIVE_CARD_STYLE.padY;
    out.titleH = NATIVE_CARD_STYLE.titleHeight;
    out.lineH = NATIVE_CARD_STYLE.lineHeight;
    out.dividerH = details.length > 0 ? NATIVE_CARD_STYLE.dividerHeight : 0;
    out.thumbW = 0;
    out.thumbH = 0;
    // The chip may take at most CHIP_SHARE of the content width, so the card
    // grows until its chip ("SIGNAL LOST", "IL Y A 59 MIN") reads whole.
    const naturalW =
      Math.ceil(Math.max(headerW, detailWidth, chipW / CHIP_SHARE)) +
      out.padX * 2;
    const minW = details.length > 0 ? NATIVE_CARD_STYLE.minWidth : 24;
    out.w = Math.max(minW, Math.min(NATIVE_CARD_STYLE.maxWidth, naturalW));
    out.h =
      out.padY * 2 + out.titleH + out.dividerH + details.length * out.lineH;
    return out;
  }

  const tactical = entry?.cardStyle === 'tactical';
  const glass = entry?.cardStyle === 'glass';
  const titleFont = glass
    ? variant === 'label'
      ? WORLD_OVERLAY_STYLE.fontTrack
      : WORLD_OVERLAY_STYLE.fontTitle
    : WORLD_OVERLAY_STYLE.fontTitle;
  let titleWidth = measureWorldOverlayText(
    ctx,
    entry?.title || '',
    glass
      ? titleFont
      : variant === 'label'
        ? WORLD_OVERLAY_STYLE.fontLabel
        : titleFont,
  );
  if (variant === 'track' && details[0]) {
    titleWidth = measureWorldOverlayText(
      ctx,
      trackDisplayText(entry),
      WORLD_OVERLAY_STYLE.fontTrack,
    );
  }
  let detailWidth = 0;
  for (let i = 0; i < details.length; i++) {
    detailWidth = Math.max(
      detailWidth,
      measureWorldOverlayText(ctx, details[i], WORLD_OVERLAY_STYLE.fontDetail),
    );
  }

  if (glass && variant === 'label') {
    const hasBadge =
      typeof entry?.badge?.text === 'string' && entry.badge.text.length > 0;
    const hasTitle = Boolean(entry?.title);
    const badgeW = hasBadge ? measureLabelBadgeWidth(ctx, entry.badge) : 0;
    out.lineH = 13;
    out.dividerH = 0;
    out.thumbW = 0;
    out.thumbH = 0;
    if (hasBadge && !hasTitle) {
      out.padX = 0;
      out.padY = 0;
      out.titleH = LABEL_BADGE_H;
      out.w = badgeW;
      out.h = LABEL_BADGE_H;
      return out;
    }
    // 15 px compact HUD callout silhouette matching `paintDetectionCallout`.
    out.padX = 5;
    out.padY = 2;
    out.titleH = 11;
    const contentW = hasBadge
      ? badgeW + LABEL_BADGE_GAP + titleWidth
      : titleWidth;
    out.w = Math.max(8, Math.ceil(contentW) + out.padX * 2);
    out.h = hasBadge ? Math.max(18, LABEL_BADGE_H + 2) : 15;
    return out;
  }

  out.padX = variant === 'label' || variant === 'track' ? 6 : glass ? 8 : 9;
  out.padY = variant === 'label' || variant === 'track' ? 4 : glass ? 5 : 6;
  out.titleH =
    tactical || glass
      ? 12
      : variant === 'label' || variant === 'track'
        ? 11
        : 13;
  out.lineH = 13;
  out.dividerH = 0;
  out.thumbW = 0;
  out.thumbH = 0;

  if (variant === 'thumbnail') {
    out.padX = Math.max(0, Number(entry?.thumbnailPadX) || 0);
    out.padY = Math.max(0, Number(entry?.thumbnailPadTop) || 0);
    out.padBottom = Math.max(0, Number(entry?.thumbnailPadBottom) || 0);
    out.titleGap = Math.max(0, Number(entry?.thumbnailTitleGap) || 0);
    const thumbnailTitleHeight = Number(entry?.thumbnailTitleHeight);
    out.titleH = Number.isFinite(thumbnailTitleHeight)
      ? Math.max(0, thumbnailTitleHeight)
      : out.titleH;
    out.thumbW = Math.max(1, Number(entry?.thumbnailWidth) || 96);
    out.thumbH = Math.max(1, Number(entry?.thumbnailHeight) || 54);
    out.w = out.thumbW + out.padX * 2;
    out.h =
      out.padY +
      out.thumbH +
      out.titleGap +
      out.titleH +
      details.length * out.lineH +
      out.padBottom;
  } else if (
    variant === 'label' &&
    typeof entry?.badge?.text === 'string' &&
    entry.badge.text.length > 0
  ) {
    const badgeW = measureLabelBadgeWidth(ctx, entry.badge);
    const hasTitle = Boolean(entry?.title);
    if (!hasTitle) {
      out.padX = 0;
      out.padY = 0;
      out.w = badgeW;
      out.h = LABEL_BADGE_H;
    } else {
      out.w =
        Math.ceil(
          Math.max(badgeW + LABEL_BADGE_GAP + titleWidth, detailWidth),
        ) +
        out.padX * 2;
      out.h = Math.max(
        out.padY * 2 + out.titleH + details.length * out.lineH,
        LABEL_BADGE_H + 4,
      );
    }
  } else {
    out.w = Math.ceil(Math.max(titleWidth, detailWidth)) + out.padX * 2;
    out.h = out.padY * 2 + out.titleH + details.length * out.lineH;
  }
  out.w = Math.max(8, out.w);
  out.h = Math.max(8, out.h);
  return out;
}

const PLACEMENT_ORDERS = Object.freeze({
  above: Object.freeze(['above', 'below', 'right', 'left']),
  below: Object.freeze(['below', 'above', 'right', 'left']),
  right: Object.freeze(['right', 'above', 'below', 'left']),
  left: Object.freeze(['left', 'above', 'below', 'right']),
});

const VERTICAL_PLACEMENT_ORDERS = Object.freeze({
  above: Object.freeze(['above', 'below']),
  below: Object.freeze(['below', 'above']),
});

/**
 * Build deterministic above/below/right/left placements, clamped to the live
 * viewport. The caller may reuse `out` and its placement objects every frame.
 * @param {object} input
 * @param {number} input.anchorX
 * @param {number} input.anchorY
 * @param {number} input.width
 * @param {number} input.height
 * @param {number} input.viewportWidth
 * @param {number} input.viewportHeight
 * @param {number} [input.gap]
 * @param {number} [input.gapX]
 * @param {number} [input.gapY]
 * @param {string} [input.preferred]
 * @param {number} [input.leaderOffset]
 * @param {number} [input.leaderOffsetX]
 * @param {number} [input.leaderOffsetY]
 * @param {boolean} [input.verticalOnly]
 * @param {number} [input.viewportMargin]
 * @param {Array<object>} [out]
 * @returns {Array<object>}
 */
export function placementVariants(
  {
    anchorX,
    anchorY,
    width,
    height,
    viewportWidth,
    viewportHeight,
    gap = 12,
    gapX = gap,
    gapY = gap,
    preferred = 'auto',
    leaderOffset = 0,
    leaderOffsetX = leaderOffset,
    leaderOffsetY = leaderOffset,
    verticalOnly = false,
    viewportMargin = 4,
  },
  out = [],
) {
  const automatic = anchorY - gapY - height >= 4 ? 'above' : 'below';
  const orders = verticalOnly ? VERTICAL_PLACEMENT_ORDERS : PLACEMENT_ORDERS;
  const order = orders[preferred] || orders[automatic];
  const posOffsetV = leaderOffsetY;
  const negOffsetV = -posOffsetV;
  const posOffsetH = leaderOffsetX;
  const negOffsetH = -posOffsetH;
  const maxX = Math.max(viewportMargin, viewportWidth - width - viewportMargin);
  const maxY = Math.max(
    viewportMargin,
    viewportHeight - height - viewportMargin,
  );
  for (let i = 0; i < order.length; i++) {
    const corner = order[i];
    let x = anchorX - width * 0.5;
    let y = anchorY - gapY - height;
    let signedOffset = negOffsetV;
    if (corner === 'below') {
      y = anchorY + gapY;
      signedOffset = posOffsetV;
    } else if (corner === 'right') {
      x = anchorX + gapX;
      y = anchorY - height * 0.5;
      signedOffset = posOffsetH;
    } else if (corner === 'left') {
      x = anchorX - gapX - width;
      y = anchorY - height * 0.5;
      signedOffset = negOffsetH;
    }
    const cx = x < viewportMargin ? viewportMargin : x > maxX ? maxX : x;
    const cy = y < viewportMargin ? viewportMargin : y > maxY ? maxY : y;
    const placement = out[i] || createOverlayPlacement();
    placement.corner = corner;
    let rect = placement.rect;
    if (!rect) {
      rect = createPlacementRect();
      placement.rect = rect;
    }
    rect.x = cx;
    rect.y = cy;
    rect.w = width;
    rect.h = height;
    placement.centerX = cx + width * 0.5;
    placement.centerY = cy + height * 0.5;
    placement.anchorX = anchorX;
    placement.anchorY = anchorY;
    placement.leaderOffset = signedOffset;
    placement.paintScale = 1.0;
    placement.leadFromX = anchorX;
    placement.leadFromY = anchorY;
    if (corner === 'above' || corner === 'below') {
      // Strictly vertical, always — the shipped leader ran from the anchor's sx to
      // the card edge at the same sx with no clamp. Clamping the endpoint into the
      // card rect made the stub visibly diagonal whenever a viewport-edge clamp had
      // pushed the card sideways off its anchor, which reads as "the card isn't
      // attached to that camera".
      placement.leadToX = anchorX;
      placement.leadToY = corner === 'above' ? cy + height : cy;
    } else {
      placement.leadToX = corner === 'left' ? cx + width : cx;
      placement.leadToY =
        anchorY < cy ? cy : anchorY > cy + height ? cy + height : anchorY;
    }
    out[i] = placement;
  }
  out.length = order.length;
  return out;
}

function drawLeader(
  ctx,
  placement,
  accent,
  progress = 1,
  width = 1,
  style = 'straight',
) {
  const reveal = Math.max(0, Math.min(1, Number(progress) || 0));
  if (reveal <= 0) return;
  ctx.strokeStyle = accent || WORLD_OVERLAY_STYLE.leader;
  // Leaders are screen-space strokes. Card content may be painted inside an
  // altitude/distance scale transform, so counter-scale the canvas width to
  // retain the shipped one-CSS-pixel leader at every card size.
  ctx.lineWidth = width / (placement.paintScale || 1);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  let startX = placement.leadFromX;
  let startY = placement.leadFromY;
  if (placement.leaderOffset !== 0) {
    if (placement.corner === 'above' || placement.corner === 'below') {
      startY += placement.leaderOffset;
    } else {
      startX += placement.leaderOffset;
    }
  }
  ctx.beginPath();
  ctx.moveTo(startX, startY);
  if (
    style === 'elbow' &&
    (placement.corner === 'left' || placement.corner === 'right')
  ) {
    const elbowY =
      placement.rect.y + Math.min(Math.max(12, placement.rect.h * 0.12), 26);
    const verticalLength = Math.abs(elbowY - startY);
    const horizontalLength = Math.abs(placement.leadToX - startX);
    const totalLength = verticalLength + horizontalLength;
    const visibleLength = totalLength * reveal;
    if (visibleLength <= verticalLength && verticalLength > 0) {
      const direction = Math.sign(elbowY - startY);
      ctx.lineTo(startX, startY + visibleLength * direction);
    } else {
      ctx.lineTo(startX, elbowY);
      const remaining = Math.max(0, visibleLength - verticalLength);
      const direction = Math.sign(placement.leadToX - startX);
      ctx.lineTo(
        startX + Math.min(horizontalLength, remaining) * direction,
        elbowY,
      );
    }
    ctx.stroke();
    return;
  }
  ctx.lineTo(
    startX + (placement.leadToX - startX) * reveal,
    startY + (placement.leadToY - startY) * reveal,
  );
  ctx.stroke();
}

function drawAnchorDot(ctx, entry, placement) {
  if (!entry.anchorDot) return;
  const paintScale = placement.paintScale || 1;
  const radius = WORLD_OVERLAY_STYLE.anchorDotRadius / paintScale;
  ctx.beginPath();
  ctx.arc(placement.anchorX, placement.anchorY, radius, 0, Math.PI * 2);
  ctx.fillStyle = entry.accent || WORLD_OVERLAY_STYLE.accent;
  ctx.fill();
  ctx.strokeStyle = WORLD_OVERLAY_STYLE.anchorDotStroke;
  ctx.lineWidth = WORLD_OVERLAY_STYLE.anchorDotStrokeWidth / paintScale;
  ctx.stroke();
}

function drawCardChrome(
  ctx,
  entry,
  placement,
  selected = false,
  drawLeaderLine = true,
) {
  const { x, y, w, h } = placement.rect;
  const accent = entry.accent || WORLD_OVERLAY_STYLE.accent;
  if (drawLeaderLine)
    drawLeader(ctx, placement, accent, 1, 1, entry.leaderStyle);
  ctx.beginPath();
  roundedRectPath(ctx, x, y, w, h);
  ctx.fillStyle = selected
    ? WORLD_OVERLAY_STYLE.selectedBackground
    : WORLD_OVERLAY_STYLE.background;
  ctx.fill();
  ctx.strokeStyle = selected
    ? WORLD_OVERLAY_STYLE.selectedBorder
    : WORLD_OVERLAY_STYLE.border;
  ctx.lineWidth = selected ? 1.25 : 1;
  ctx.stroke();
  ctx.fillStyle = accent;
  ctx.fillRect(x, y + 3, selected ? 3 : 2, Math.max(1, h - 6));
}

function drawCardText(ctx, entry, placement, selected = false, topOffset = 0) {
  const details = Array.isArray(entry.details) ? entry.details : [];
  const x = placement.rect.x + (selected ? 12 : 9);
  let y = placement.rect.y + (selected ? 8 : 6) + topOffset;
  ctx.fillStyle = WORLD_OVERLAY_STYLE.title;
  ctx.font = selected
    ? WORLD_OVERLAY_STYLE.fontSelected
    : WORLD_OVERLAY_STYLE.fontTitle;
  ctx.textBaseline = 'top';
  ctx.fillText(String(entry.title || ''), x, y);
  y += selected ? 15 : 13;
  ctx.fillStyle = WORLD_OVERLAY_STYLE.detail;
  ctx.font = WORLD_OVERLAY_STYLE.fontDetail;
  for (let i = 0; i < details.length; i++) {
    ctx.fillText(String(details[i]), x, y);
    y += selected ? 15 : 13;
  }
}

function colorWithAlpha(color, alpha) {
  const text = String(color || WORLD_OVERLAY_STYLE.accent).trim();
  const triplet = text.match(/^(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})$/);
  if (triplet)
    return `rgba(${triplet[1]}, ${triplet[2]}, ${triplet[3]}, ${alpha})`;
  const hex = text.match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const value = Number.parseInt(hex[1], 16);
    return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
  }
  return text;
}

function tacticalAccentColors(entry) {
  const accent = entry.accent || WORLD_OVERLAY_STYLE.accent;
  let colors = entry._overlayTacticalAccentColors;
  if (!colors || colors.accent !== accent) {
    colors = {
      accent,
      leader: colorWithAlpha(accent, 0.65),
      border: colorWithAlpha(accent, 0.85),
      rule: colorWithAlpha(accent, 0.95),
    };
    entry._overlayTacticalAccentColors = colors;
  }
  return colors;
}

function animationLinearProgress(entry, timestamp) {
  const duration = Math.max(0, Number(entry?.leaderAnimationMs) || 0);
  if (!duration) return 1;
  const startedAt = Number(entry?.leaderAnimationStartedAt);
  if (!Number.isFinite(startedAt)) return 1;
  return Math.max(0, Math.min(1, (timestamp - startedAt) / duration));
}

function leaderDrawRatio(entry) {
  const ratio = Number(entry?.leaderDrawRatio);
  return Number.isFinite(ratio) ? Math.max(0.1, Math.min(0.9, ratio)) : 0.68;
}

/** Now, for a reveal given no time. Not a parameter default: an optional
 * method call in a default parameter is compiled for older browsers into code
 * that throws (esbuild). */
function revealNow() {
  return globalThis.performance?.now?.() ?? Date.now();
}

export function leaderRevealProgress(entry, timestamp) {
  const at = timestamp === undefined ? revealNow() : timestamp;
  const linear = Math.min(
    1,
    animationLinearProgress(entry, at) / leaderDrawRatio(entry),
  );
  return 1 - Math.pow(1 - linear, 3);
}

export function tacticalCardRevealAlpha(entry, timestamp) {
  if (!(Math.max(0, Number(entry?.leaderAnimationMs) || 0) > 0)) return 1;
  const at = timestamp === undefined ? revealNow() : timestamp;
  const start = leaderDrawRatio(entry);
  const linear = Math.max(
    0,
    Math.min(
      1,
      (animationLinearProgress(entry, at) - start) / Math.max(0.1, 1 - start),
    ),
  );
  return linear * linear * (3 - 2 * linear);
}

function fitNativeText(ctx, text, font, maxWidth) {
  const value = String(text ?? '');
  if (!value || !(maxWidth > 0)) return '';
  if (measureWorldOverlayText(ctx, value, font) <= maxWidth) return value;
  const key = `${_textMeasureEpoch}\u0000${font}\u0000${Math.round(maxWidth)}\u0000${value}`;
  const cached = _fittedNativeTextCache.get(key);
  if (cached !== undefined) return cached;
  const glyphs = Array.from(value);
  let low = 0;
  let high = glyphs.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = `${glyphs.slice(0, mid).join('')}…`;
    if (measureWorldOverlayText(ctx, candidate, font) <= maxWidth) low = mid;
    else high = mid - 1;
  }
  const fitted = low > 0 ? `${glyphs.slice(0, low).join('')}…` : '…';
  if (_fittedNativeTextCache.size >= FITTED_NATIVE_TEXT_CACHE_LIMIT) {
    _fittedNativeTextCache.clear();
  }
  _fittedNativeTextCache.set(key, fitted);
  return fitted;
}

/**
 * Shared AR Shelf + Cardinal Tick T-junction chrome used by both
 * `paintDetectionCallout` and `paintNativeCard` (and harmonized ambient
 * tactical cards). Builds ONE path for the continuous tick and
 * target-facing full-width shelf, then strokes dark casing and tier accent
 * hairline on that same path (allocation-free).
 */
function drawShelfAndTickChrome(
  ctx,
  x,
  y,
  w,
  h,
  side,
  leadFromX,
  leadFromY,
  leadToX,
  leadToY,
  accent,
  alpha,
  casingAlpha,
  casingWidth,
  accentAlpha,
  accentWidth,
  paintScale = 1,
  drawTick = true,
  drawShelf = true,
  tickProgress = 1,
) {
  const fx = strokeCenter(leadFromX);
  const fy = strokeCenter(leadFromY);
  const tx = strokeCenter(leadToX);
  const ty = strokeCenter(leadToY);
  const reveal = Math.max(0, Math.min(1, Number(tickProgress) || 0));

  let shelfX1;
  let shelfY1;
  let shelfX2;
  let shelfY2;
  let tickEndX = tx;
  let tickEndY = ty;
  let elbowMode = 0; // 0 = straight cardinal, 1 = vertical-horizontal-vertical, 2 = horizontal-vertical-horizontal
  let elbowMid = 0;
  let elbowClamp = 0;

  if (side === 'TOP' || side === 'above') {
    const sy = strokeCenter(y + h);
    shelfX1 = strokeCenter(x);
    shelfY1 = sy;
    shelfX2 = strokeCenter(x + w);
    shelfY2 = sy;
    tickEndY = sy;
    if (tx < shelfX1 || tx > shelfX2) {
      elbowMode = 1;
      elbowClamp = tx < shelfX1 ? shelfX1 : shelfX2;
      elbowMid = (fy + sy) * 0.5;
      tickEndX = elbowClamp;
    }
  } else if (side === 'BOTTOM' || side === 'below') {
    const sy = strokeCenter(y);
    shelfX1 = strokeCenter(x);
    shelfY1 = sy;
    shelfX2 = strokeCenter(x + w);
    shelfY2 = sy;
    tickEndY = sy;
    if (tx < shelfX1 || tx > shelfX2) {
      elbowMode = 1;
      elbowClamp = tx < shelfX1 ? shelfX1 : shelfX2;
      elbowMid = (fy + sy) * 0.5;
      tickEndX = elbowClamp;
    }
  } else if (side === 'RIGHT' || side === 'right') {
    const sx = strokeCenter(x);
    shelfX1 = sx;
    shelfY1 = strokeCenter(y);
    shelfX2 = sx;
    shelfY2 = strokeCenter(y + h);
    tickEndX = sx;
    if (ty < shelfY1 || ty > shelfY2) {
      elbowMode = 2;
      elbowClamp = ty < shelfY1 ? shelfY1 : shelfY2;
      elbowMid = (fx + sx) * 0.5;
      tickEndY = elbowClamp;
    }
  } else if (side === 'LEFT' || side === 'left') {
    const sx = strokeCenter(x + w);
    shelfX1 = sx;
    shelfY1 = strokeCenter(y);
    shelfX2 = sx;
    shelfY2 = strokeCenter(y + h);
    tickEndX = sx;
    if (ty < shelfY1 || ty > shelfY2) {
      elbowMode = 2;
      elbowClamp = ty < shelfY1 ? shelfY1 : shelfY2;
      elbowMid = (fx + sx) * 0.5;
      tickEndY = elbowClamp;
    }
  } else {
    const isNorth = leadToY >= y + h * 0.5;
    const sy = strokeCenter(isNorth ? y + h : y);
    const elbowX =
      Math.abs(leadToX - x) <= Math.abs(leadToX - (x + w)) ? x : x + w;
    shelfX1 = strokeCenter(elbowX);
    shelfY1 = sy;
    shelfX2 = strokeCenter(elbowX === x ? x + w : x);
    shelfY2 = sy;
    tickEndX = shelfX1;
    tickEndY = sy;
  }

  const invScale = 1 / (paintScale || 1);
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  ctx.beginPath();
  if (drawTick && reveal > 0) {
    ctx.moveTo(fx, fy);
    if (elbowMode === 1 && reveal >= 1) {
      ctx.lineTo(fx, elbowMid);
      ctx.lineTo(elbowClamp, elbowMid);
      ctx.lineTo(elbowClamp, tickEndY);
    } else if (elbowMode === 2 && reveal >= 1) {
      ctx.lineTo(elbowMid, fy);
      ctx.lineTo(elbowMid, elbowClamp);
      ctx.lineTo(tickEndX, elbowClamp);
    } else {
      ctx.lineTo(fx + (tickEndX - fx) * reveal, fy + (tickEndY - fy) * reveal);
    }
  }
  if (drawShelf) {
    ctx.moveTo(shelfX1, shelfY1);
    ctx.lineTo(shelfX2, shelfY2);
  }

  // Pass 1: dialed-back dark casing (reusing the exact same path for pass 2).
  ctx.globalAlpha = alpha * casingAlpha;
  ctx.strokeStyle = NATIVE_CARD_STYLE.shelfCasingColor;
  ctx.lineWidth = casingWidth * invScale;
  ctx.stroke();

  // Pass 2: tier-colored hairline shelf + cardinal tick.
  ctx.globalAlpha = alpha * accentAlpha;
  ctx.strokeStyle = accent;
  ctx.lineWidth = accentWidth * invScale;
  ctx.stroke();
}

/**
 * Elbow-style leader + target-facing shelf chrome for sources with explicit
 * `leaderStyle: 'elbow'` (such as ALPR camera cards) and staged leader reveal.
 */
function drawShelfAndElbowChrome(
  ctx,
  entry,
  placement,
  x,
  y,
  w,
  h,
  accent,
  alpha,
  reveal,
  drawShelf,
) {
  const corner = placement.corner || 'above';
  const paintScale = placement.paintScale || 1;
  const invScale = 1 / paintScale;
  const clampedReveal = Math.max(0, Math.min(1, Number(reveal) || 0));

  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  ctx.beginPath();

  if (corner === 'above' || corner === 'below') {
    const sy = strokeCenter(corner === 'above' ? y + h : y);
    const cardX = strokeCenter(x + Math.max(18, Math.min(w - 18, w * 0.22)));
    const anchorRadius = Math.abs(placement.leaderOffset || 0);
    const anchorX = strokeCenter(placement.leadFromX - anchorRadius);
    const anchorY = strokeCenter(placement.leadFromY);
    const horizontalLength = Math.abs(anchorX - cardX);
    const verticalLength = Math.abs(anchorY - sy);
    let remaining = clampedReveal * (horizontalLength + verticalLength);
    if (clampedReveal > 0) {
      ctx.moveTo(anchorX, anchorY);
      if (remaining <= horizontalLength) {
        const direction = Math.sign(cardX - anchorX) || -1;
        ctx.lineTo(anchorX + direction * remaining, anchorY);
      } else {
        ctx.lineTo(cardX, anchorY);
        remaining -= horizontalLength;
        const direction = Math.sign(sy - anchorY) || -1;
        ctx.lineTo(
          cardX,
          anchorY + direction * Math.min(verticalLength, remaining),
        );
      }
    }
    if (drawShelf) {
      ctx.moveTo(strokeCenter(x), sy);
      ctx.lineTo(strokeCenter(x + w), sy);
    }
  } else {
    const sx = strokeCenter(corner === 'left' ? x + w : x);
    const startX = strokeCenter(
      placement.leadFromX + (placement.leaderOffset || 0),
    );
    const startY = strokeCenter(placement.leadFromY);
    const elbowY = strokeCenter(y + Math.min(Math.max(12, h * 0.12), 26));
    const verticalLength = Math.abs(elbowY - startY);
    const horizontalLength = Math.abs(sx - startX);
    let remaining = clampedReveal * (verticalLength + horizontalLength);
    if (clampedReveal > 0) {
      ctx.moveTo(startX, startY);
      if (remaining <= verticalLength && verticalLength > 0) {
        const direction = Math.sign(elbowY - startY);
        ctx.lineTo(startX, startY + remaining * direction);
      } else {
        ctx.lineTo(startX, elbowY);
        remaining = Math.max(0, remaining - verticalLength);
        const direction = Math.sign(sx - startX);
        ctx.lineTo(
          startX + Math.min(horizontalLength, remaining) * direction,
          elbowY,
        );
      }
    }
    if (drawShelf) {
      ctx.moveTo(sx, strokeCenter(y));
      ctx.lineTo(sx, strokeCenter(y + h));
    }
  }

  ctx.globalAlpha = alpha * NATIVE_CARD_STYLE.shelfCasingAlpha;
  ctx.strokeStyle = NATIVE_CARD_STYLE.shelfCasingColor;
  ctx.lineWidth = NATIVE_CARD_STYLE.shelfCasingWidth * invScale;
  ctx.stroke();

  ctx.globalAlpha = alpha * NATIVE_CARD_STYLE.shelfAccentAlpha;
  ctx.strokeStyle = accent;
  ctx.lineWidth = NATIVE_CARD_STYLE.shelfAccentWidth * invScale;
  ctx.stroke();
}

function drawNativeDetailRow(ctx, detail, x, baselineY, maxWidth, alpha) {
  ctx.globalAlpha = alpha;
  if (detail && typeof detail === 'object') {
    const label = String(detail.label ?? '').trim();
    const value = String(detail.value ?? '').trim();
    if (label && value) {
      const prefix = `${label} `;
      const prefixW = measureWorldOverlayText(
        ctx,
        prefix,
        NATIVE_CARD_STYLE.fontDetail,
      );
      if (prefixW < maxWidth - 16) {
        ctx.fillStyle = NATIVE_CARD_STYLE.mutedColor;
        ctx.fillText(prefix, x, baselineY);
        ctx.fillStyle = NATIVE_CARD_STYLE.detailColor;
        ctx.fillText(
          fitNativeText(
            ctx,
            value,
            NATIVE_CARD_STYLE.fontDetail,
            maxWidth - prefixW,
          ),
          x + prefixW,
          baselineY,
        );
        return;
      }
    }
    ctx.fillStyle = NATIVE_CARD_STYLE.detailColor;
    ctx.fillText(
      fitNativeText(
        ctx,
        detailRowText(detail),
        NATIVE_CARD_STYLE.fontDetail,
        maxWidth,
      ),
      x,
      baselineY,
    );
    return;
  }

  const text = String(detail ?? '');
  if (!text) return;
  const colonIdx = text.indexOf(': ');
  if (
    colonIdx > 0 &&
    colonIdx <= 20 &&
    !text.startsWith('http://') &&
    !text.startsWith('https://')
  ) {
    const keyPart = text.slice(0, colonIdx + 1);
    const valPart = text.slice(colonIdx + 1);
    const keyW = measureWorldOverlayText(
      ctx,
      keyPart,
      NATIVE_CARD_STYLE.fontDetail,
    );
    if (keyW < maxWidth - 16) {
      ctx.fillStyle = NATIVE_CARD_STYLE.mutedColor;
      ctx.fillText(keyPart, x, baselineY);
      ctx.fillStyle = NATIVE_CARD_STYLE.detailColor;
      ctx.fillText(
        fitNativeText(
          ctx,
          valPart,
          NATIVE_CARD_STYLE.fontDetail,
          maxWidth - keyW,
        ),
        x + keyW,
        baselineY,
      );
      return;
    }
  }
  ctx.fillStyle = NATIVE_CARD_STYLE.detailColor;
  ctx.fillText(
    fitNativeText(ctx, text, NATIVE_CARD_STYLE.fontDetail, maxWidth),
    x,
    baselineY,
  );
}

/**
 * Unified Cockpit Glass / AR Shelf painter for every selected and tracked map
 * card (`paintTracked`, `paintSelected`, and selected `paintTacticalCard`).
 * Shares the target-facing shelf + cardinal tick T-junction chrome with
 * `paintDetectionCallout`, adapts to the active visual theme palette, and
 * supports smooth 160 ms morph / 80–200 ms detail fade-in with zero `shadowBlur`.
 */
export function paintNativeCard(
  ctx,
  entry,
  placement,
  alpha = 1,
  leaderProgress = 1,
  contentAlpha = 1,
  morphProgress = 1,
  detailAlpha = 1,
) {
  const cache = resolveNativeCardCache(entry);
  const details = Array.isArray(entry.details) ? entry.details : [];
  const x = placement.rect.x;
  const y = placement.rect.y;
  const w = Math.round(placement.rect.w);
  const h = Math.round(placement.rect.h);
  const corner = placement.corner || 'above';
  const paintScale = placement.paintScale || 1;
  const hasLeaderAnimation =
    Math.max(0, Number(entry?.leaderAnimationMs) || 0) > 0;
  const animationTimestamp = hasLeaderAnimation ? revealNow() : 0;
  const tickReveal = hasLeaderAnimation
    ? leaderRevealProgress(entry, animationTimestamp)
    : Math.max(0, Math.min(1, Number(leaderProgress) || 0));
  const plateReveal = hasLeaderAnimation
    ? tacticalCardRevealAlpha(entry, animationTimestamp)
    : Math.max(0, Math.min(1, Number(contentAlpha) || 0));
  const morphT = Number.isFinite(Number(morphProgress))
    ? Math.max(0, Math.min(1, Number(morphProgress)))
    : 1;
  const detailT = Number.isFinite(Number(detailAlpha))
    ? Math.max(0, Math.min(1, Number(detailAlpha)))
    : 1;

  ctx.save();
  if (ctx.direction !== undefined) ctx.direction = 'ltr';

  // Compute leader start point (including bracket/anchor offset).
  const hasLeadCoords =
    Number.isFinite(placement.leadFromX) &&
    Number.isFinite(placement.leadFromY) &&
    Number.isFinite(placement.leadToX) &&
    Number.isFinite(placement.leadToY);
  let startX = hasLeadCoords ? placement.leadFromX : x + w * 0.5;
  let startY = hasLeadCoords ? placement.leadFromY : y + h;
  if (hasLeadCoords && placement.leaderOffset) {
    if (corner === 'above' || corner === 'below') {
      startY += placement.leaderOffset;
    } else {
      startX += placement.leaderOffset;
    }
  }

  // Fresh-open smooth scale ease (0.94 -> 1.0) anchored on the target-facing
  // shelf midpoint so the T-junction stays welded to the tick while expanding.
  const applyScaleEase = morphT < 1 && entry._overlayMorphFromRect !== true;
  if (applyScaleEase) {
    const easeScale = 0.94 + 0.06 * morphT;
    let pivotX = x + w * 0.5;
    let pivotY = y + h;
    if (corner === 'below') pivotY = y;
    else if (corner === 'right') {
      pivotX = x;
      pivotY = y + h * 0.5;
    } else if (corner === 'left') {
      pivotX = x + w;
      pivotY = y + h * 0.5;
    }
    ctx.translate(pivotX, pivotY);
    ctx.scale(easeScale, easeScale);
    ctx.translate(-pivotX, -pivotY);
  }

  const cardAlpha = alpha * plateReveal;
  if (cardAlpha > 0.001) {
    // 1. Themed smoked Cockpit Glass plate (radius 2, active theme hue @ 0.84 alpha).
    ctx.globalAlpha = cardAlpha;
    ctx.beginPath();
    roundedRectPath(ctx, x, y, w, h, NATIVE_CARD_STYLE.radius);
    ctx.fillStyle = _activeNativeCardPlate;
    ctx.fill();

    // 2. Crisp 0.85 px #e8f4ff whisper hairline perimeter border @ 0.18 alpha.
    ctx.globalAlpha = cardAlpha * NATIVE_CARD_STYLE.borderAlpha;
    ctx.strokeStyle = NATIVE_CARD_STYLE.borderColor;
    ctx.lineWidth = NATIVE_CARD_STYLE.borderWidth / paintScale;
    ctx.stroke();
  }

  // 3. Shared target-facing tier hairline shelf + cardinal tick T-junction chrome.
  if (entry.leaderStyle === 'elbow') {
    drawShelfAndElbowChrome(
      ctx,
      entry,
      placement,
      x,
      y,
      w,
      h,
      cache.accent,
      alpha,
      tickReveal,
      cardAlpha > 0.001,
    );
  } else {
    drawShelfAndTickChrome(
      ctx,
      x,
      y,
      w,
      h,
      corner,
      startX,
      startY,
      hasLeadCoords ? placement.leadToX : startX,
      hasLeadCoords ? placement.leadToY : startY,
      cache.accent,
      alpha,
      NATIVE_CARD_STYLE.shelfCasingAlpha,
      NATIVE_CARD_STYLE.shelfCasingWidth,
      NATIVE_CARD_STYLE.shelfAccentAlpha,
      NATIVE_CARD_STYLE.shelfAccentWidth,
      paintScale,
      hasLeadCoords,
      cardAlpha > 0.001,
      tickReveal,
    );
  }
  drawAnchorDot(ctx, entry, placement);

  if (cardAlpha > 0.001) {
    // When morphing from a smaller prior ambient callout rect, clip text cleanly
    // inside the expanding plate silhouette.
    if (
      morphT < 1 &&
      entry._overlayMorphFromRect === true &&
      typeof ctx.clip === 'function'
    ) {
      ctx.beginPath();
      roundedRectPath(ctx, x, y, w, h, NATIVE_CARD_STYLE.radius);
      ctx.clip();
    }

    const padX = NATIVE_CARD_STYLE.padX;
    const padY = NATIVE_CARD_STYLE.padY;
    const contentW = Math.max(16, w - padX * 2);
    const headerBaseline = y + padY + 11.5;

    // 4. Optional inline compact inverse-video status / emergency pill.
    let headerAvailW = contentW;
    if (cache.chip) {
      const chipTextW = measureWorldOverlayText(
        ctx,
        cache.chip,
        NATIVE_CARD_STYLE.fontChip,
      );
      const chipW = Math.min(
        contentW * CHIP_SHARE,
        Math.ceil(chipTextW) + NATIVE_CARD_STYLE.chipPadX * 2,
      );
      const chipH = NATIVE_CARD_STYLE.chipHeight;
      const chipX = x + w - padX - chipW;
      const chipY = y + padY + 1;
      ctx.globalAlpha = cardAlpha;
      ctx.beginPath();
      roundedRectPath(
        ctx,
        chipX,
        chipY,
        chipW,
        chipH,
        NATIVE_CARD_STYLE.radius,
      );
      ctx.fillStyle = cache.accent;
      ctx.fill();
      ctx.strokeStyle = NATIVE_CARD_STYLE.emphasisStroke;
      ctx.lineWidth = 1 / paintScale;
      ctx.stroke();

      ctx.fillStyle = NATIVE_CARD_STYLE.emphasisInk;
      ctx.font = NATIVE_CARD_STYLE.fontChip;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(
        fitNativeText(
          ctx,
          cache.chip,
          NATIVE_CARD_STYLE.fontChip,
          Math.max(8, chipW - NATIVE_CARD_STYLE.chipPadX * 2),
        ),
        chipX + chipW * 0.5,
        chipY + 9.5,
      );
      headerAvailW = Math.max(24, contentW - chipW - NATIVE_CARD_STYLE.chipGap);
    }

    // 5. Left-aligned header row: white-tinted 600 12 px title + inline 500 10 px micro.
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.globalAlpha = cardAlpha;
    ctx.fillStyle = cache.titleColor;
    ctx.font = NATIVE_CARD_STYLE.fontTitle;

    let drawnPrimary = cache.primary;
    let drawnMicro = cache.micro;
    let drawnPrimaryW = 0;
    if (drawnPrimary) {
      const rawPrimaryW = measureWorldOverlayText(
        ctx,
        drawnPrimary,
        NATIVE_CARD_STYLE.fontTitle,
      );
      if (drawnMicro) {
        const rawMicroW = measureWorldOverlayText(
          ctx,
          drawnMicro,
          NATIVE_CARD_STYLE.fontMicro,
        );
        if (
          rawPrimaryW + NATIVE_CARD_STYLE.microGap + rawMicroW <=
          headerAvailW
        ) {
          drawnPrimaryW = rawPrimaryW;
        } else {
          const maxPrimaryW = Math.max(
            48,
            headerAvailW -
              Math.min(rawMicroW, headerAvailW * 0.45) -
              NATIVE_CARD_STYLE.microGap,
          );
          drawnPrimary = fitNativeText(
            ctx,
            drawnPrimary,
            NATIVE_CARD_STYLE.fontTitle,
            maxPrimaryW,
          );
          drawnPrimaryW = measureWorldOverlayText(
            ctx,
            drawnPrimary,
            NATIVE_CARD_STYLE.fontTitle,
          );
          const remMicroW =
            headerAvailW - drawnPrimaryW - NATIVE_CARD_STYLE.microGap;
          drawnMicro =
            remMicroW >= 16
              ? fitNativeText(
                  ctx,
                  drawnMicro,
                  NATIVE_CARD_STYLE.fontMicro,
                  remMicroW,
                )
              : '';
        }
      } else if (rawPrimaryW > headerAvailW) {
        drawnPrimary = fitNativeText(
          ctx,
          drawnPrimary,
          NATIVE_CARD_STYLE.fontTitle,
          headerAvailW,
        );
        drawnPrimaryW = measureWorldOverlayText(
          ctx,
          drawnPrimary,
          NATIVE_CARD_STYLE.fontTitle,
        );
      } else {
        drawnPrimaryW = rawPrimaryW;
      }
      ctx.fillText(drawnPrimary, x + padX, headerBaseline);
    }

    if (drawnMicro) {
      ctx.globalAlpha = cardAlpha * 0.86;
      ctx.fillStyle = NATIVE_CARD_STYLE.microColor;
      ctx.font = NATIVE_CARD_STYLE.fontMicro;
      const microX =
        x +
        padX +
        (drawnPrimary ? drawnPrimaryW + NATIVE_CARD_STYLE.microGap : 0);
      ctx.fillText(drawnMicro, microX, headerBaseline);
    }

    // 6. Subtle 1 px divider hairline + 14 px-pitch detail rows (ease in 80-200 ms).
    if (details.length > 0 && detailT > 0.001) {
      const rowAlpha = cardAlpha * detailT;
      const dividerY = strokeCenter(
        y + padY + NATIVE_CARD_STYLE.titleHeight + 2.5,
      );
      ctx.globalAlpha = rowAlpha;
      ctx.strokeStyle = NATIVE_CARD_STYLE.dividerColor;
      ctx.lineWidth = 1 / paintScale;
      ctx.beginPath();
      ctx.moveTo(x + padX, dividerY);
      ctx.lineTo(x + w - padX, dividerY);
      ctx.stroke();

      ctx.font = NATIVE_CARD_STYLE.fontDetail;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      const firstDetailBaseline =
        y +
        padY +
        NATIVE_CARD_STYLE.titleHeight +
        NATIVE_CARD_STYLE.dividerHeight +
        10.5;
      for (let i = 0; i < details.length; i++) {
        drawNativeDetailRow(
          ctx,
          details[i],
          x + padX,
          firstDetailBaseline + i * NATIVE_CARD_STYLE.lineHeight,
          contentW,
          rowAlpha,
        );
      }
    }
  }

  ctx.restore();
  return placement.rect;
}

/**
 * Paint a FIRMS/vessel/ALPR tactical card. Selected tactical cards route
 * directly through the unified `paintNativeCard`; ambient tactical cards use
 * a harmonized compact AR Shelf treatment with zero per-frame allocations.
 */
export function paintTacticalCard(
  ctx,
  entry,
  placement,
  alpha = 1,
  leaderProgress = 1,
  contentAlpha = 1,
  morphProgress = 1,
  detailAlpha = 1,
) {
  if (entry.selected || entry.variant === 'selected') {
    return paintNativeCard(
      ctx,
      entry,
      placement,
      alpha,
      leaderProgress,
      contentAlpha,
      morphProgress,
      detailAlpha,
    );
  }
  const details = Array.isArray(entry.details) ? entry.details : [];
  const layout = entry._overlayLayout || {};
  const x = placement.rect.x;
  const y = placement.rect.y;
  const w = Math.round(placement.rect.w);
  const h = Math.round(placement.rect.h);
  const corner = placement.corner || 'above';
  const paintScale = placement.paintScale || 1;
  const accentColors = tacticalAccentColors(entry);
  const solidAccent =
    accentColors.solid ||
    (accentColors.solid = normalizeOverlayColor(accentColors.accent));
  const hasLeadCoords =
    Number.isFinite(placement.leadFromX) &&
    Number.isFinite(placement.leadFromY) &&
    Number.isFinite(placement.leadToX) &&
    Number.isFinite(placement.leadToY);
  let startX = hasLeadCoords ? placement.leadFromX : x + w * 0.5;
  let startY = hasLeadCoords ? placement.leadFromY : y + h;
  if (hasLeadCoords && placement.leaderOffset) {
    if (corner === 'above' || corner === 'below') {
      startY += placement.leaderOffset;
    } else {
      startX += placement.leaderOffset;
    }
  }

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  roundedRectPath(ctx, x, y, w, h, NATIVE_CARD_STYLE.radius);
  ctx.fillStyle = WORLD_OVERLAY_STYLE.background;
  ctx.fill();
  ctx.globalAlpha = alpha * 0.14;
  ctx.strokeStyle = NATIVE_CARD_STYLE.borderColor;
  ctx.lineWidth = NATIVE_CARD_STYLE.borderWidth / paintScale;
  ctx.stroke();

  drawShelfAndTickChrome(
    ctx,
    x,
    y,
    w,
    h,
    corner,
    startX,
    startY,
    hasLeadCoords ? placement.leadToX : startX,
    hasLeadCoords ? placement.leadToY : startY,
    solidAccent,
    alpha,
    NATIVE_CARD_STYLE.shelfCasingAlpha,
    NATIVE_CARD_STYLE.shelfCasingWidth,
    0.84,
    1.05,
    paintScale,
    hasLeadCoords,
    true,
    1,
  );

  ctx.globalAlpha = alpha;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = WORLD_OVERLAY_STYLE.title;
  ctx.font = WORLD_OVERLAY_STYLE.fontTitle;
  const titleBaseline = y + layout.padY + layout.titleH - 2;
  ctx.fillText(String(entry.title || ''), x + layout.padX, titleBaseline);
  ctx.fillStyle = WORLD_OVERLAY_STYLE.detail;
  ctx.font = WORLD_OVERLAY_STYLE.fontDetail;
  for (let i = 0; i < details.length; i++) {
    ctx.fillText(
      String(details[i]),
      x + layout.padX,
      titleBaseline + (i + 1) * layout.lineH,
    );
  }
  ctx.restore();
  return placement.rect;
}

function cachedGlassAccent(entry) {
  const raw = entry.accent || WORLD_OVERLAY_STYLE.accent;
  if (entry._overlayGlassSolidAccent && entry._overlayGlassAccentKey === raw) {
    return entry._overlayGlassSolidAccent;
  }
  const normalized = normalizeOverlayColor(raw);
  entry._overlayGlassAccentKey = raw;
  entry._overlayGlassSolidAccent = normalized;
  return normalized;
}

/**
 * Paint a harmonized translucent Cockpit Glass ambient label (`cardStyle: 'glass'`,
 * `variant: 'label'`), sharing `paintDetectionCallout`'s 15 px silhouette, theme
 * `calloutPlate`, zoom-adaptive `glassWeight`, `drawShelfAndTickChrome` T-junction,
 * and subtle dark optical text casing. Allocation-free on steady frames.
 */
export function paintGlassLabel(ctx, entry, placement, alpha = 1) {
  const { x, y, w, h } = placement.rect;
  const accent = cachedGlassAccent(entry);
  const paintScale = placement.paintScale || 1;
  const glassWeight = _activeGlassWeight;
  const hasBadge =
    typeof entry?.badge?.text === 'string' && entry.badge.text.length > 0;
  const text = String(entry?.title || '');

  if (hasBadge && !text) {
    drawLabelBadge(ctx, entry.badge, x, y, w, h, alpha, paintScale);
    return placement.rect;
  }

  ctx.save();
  if (entry?.emphasis === 'spotlight') {
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    roundedRectPath(ctx, x, y, w, h, NATIVE_CARD_STYLE.radius);
    ctx.fillStyle = accent;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 1 / paintScale;
    ctx.stroke();
    ctx.fillStyle = '#06130b';
    ctx.font = WORLD_OVERLAY_STYLE.fontTrack;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(String(entry.title || ''), x + 5, y + h - 4);
    ctx.restore();
    return placement.rect;
  }

  // 1. Translucent theme-matched smoked glass plate (deepens close-in).
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  roundedRectPath(ctx, x, y, w, h, NATIVE_CARD_STYLE.radius);
  ctx.fillStyle = _activeGlassCalloutPlate;
  ctx.fill();
  if (glassWeight > 0.04) {
    ctx.globalAlpha = alpha * 0.68 * glassWeight;
    ctx.fillStyle = '#050a12';
    ctx.fill();
    ctx.globalAlpha = alpha * 0.24 * glassWeight;
    ctx.strokeStyle = NATIVE_CARD_STYLE.borderColor;
    ctx.lineWidth = 0.85 / paintScale;
    ctx.stroke();
  }

  // 2. Target-facing tier hairline shelf + cardinal tick T-junction.
  const hasLeadCoords =
    Number.isFinite(placement.leadFromX) &&
    Number.isFinite(placement.leadFromY) &&
    Number.isFinite(placement.leadToX) &&
    Number.isFinite(placement.leadToY);
  const corner = placement.corner || 'above';
  let startX = hasLeadCoords ? placement.leadFromX : x + w * 0.5;
  let startY = hasLeadCoords ? placement.leadFromY : y + h;
  if (hasLeadCoords && placement.leaderOffset) {
    if (corner === 'above' || corner === 'below')
      startY += placement.leaderOffset;
    else startX += placement.leaderOffset;
  }
  drawShelfAndTickChrome(
    ctx,
    x,
    y,
    w,
    h,
    corner,
    startX,
    startY,
    hasLeadCoords ? placement.leadToX : startX,
    hasLeadCoords ? placement.leadToY : startY,
    accent,
    alpha,
    NATIVE_CARD_STYLE.shelfCasingAlpha,
    NATIVE_CARD_STYLE.shelfCasingWidth,
    0.78 + 0.16 * glassWeight,
    1.05 + 0.3 * glassWeight,
    paintScale,
    hasLeadCoords,
    true,
    1,
  );

  // 3. Crisp white-tinted monospace label with dark optical casing.
  let titleColor = entry._overlayGlassTitleColor;
  if (!titleColor || entry._overlayGlassTitleAccent !== accent) {
    titleColor = mixColorTowardWhite(accent, 0.65);
    entry._overlayGlassTitleAccent = accent;
    entry._overlayGlassTitleColor = titleColor;
  }
  const badgeW = hasBadge ? measureLabelBadgeWidth(ctx, entry.badge) : 0;
  if (hasBadge) {
    drawLabelBadge(
      ctx,
      entry.badge,
      x + 5,
      y + (h - LABEL_BADGE_H) * 0.5,
      badgeW,
      LABEL_BADGE_H,
      alpha,
      paintScale,
    );
  }
  const textX = hasBadge ? x + 5 + badgeW + LABEL_BADGE_GAP : x + 5;
  const baseline = y + h - 4;
  ctx.font = WORLD_OVERLAY_STYLE.fontTrack;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  if (typeof ctx.strokeText === 'function') {
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.2 / paintScale;
    ctx.strokeStyle = '#04080e';
    ctx.globalAlpha = alpha * 0.78;
    ctx.strokeText(text, textX, baseline);
  }
  ctx.globalAlpha = hasBadge ? alpha * 0.86 : alpha;
  ctx.fillStyle = titleColor;
  ctx.fillText(text, textX, baseline);
  ctx.restore();
  return placement.rect;
}

/**
 * Paint a harmonized translucent Cockpit Glass ambient card (`cardStyle: 'glass'`,
 * `variant: 'card'`) for infrastructure facilities (Datacenters, Dams), sharing
 * the same smoked-glass plate + target-facing tier shelf + cardinal tick grammar.
 */
export function paintGlassCard(ctx, entry, placement, alpha = 1) {
  if (entry.selected || entry.variant === 'selected') {
    return paintNativeCard(ctx, entry, placement, alpha);
  }
  const details = Array.isArray(entry.details) ? entry.details : [];
  const layout = entry._overlayLayout || {};
  const x = placement.rect.x;
  const y = placement.rect.y;
  const w = Math.round(placement.rect.w);
  const h = Math.round(placement.rect.h);
  const corner = placement.corner || 'above';
  const paintScale = placement.paintScale || 1;
  const glassWeight = _activeGlassWeight;
  const accent = cachedGlassAccent(entry);

  const hasLeadCoords =
    Number.isFinite(placement.leadFromX) &&
    Number.isFinite(placement.leadFromY) &&
    Number.isFinite(placement.leadToX) &&
    Number.isFinite(placement.leadToY);
  let startX = hasLeadCoords ? placement.leadFromX : x + w * 0.5;
  let startY = hasLeadCoords ? placement.leadFromY : y + h;
  if (hasLeadCoords && placement.leaderOffset) {
    if (corner === 'above' || corner === 'below')
      startY += placement.leaderOffset;
    else startX += placement.leaderOffset;
  }

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  roundedRectPath(ctx, x, y, w, h, NATIVE_CARD_STYLE.radius);
  ctx.fillStyle = _activeGlassCalloutPlate;
  ctx.fill();
  if (glassWeight > 0.04) {
    ctx.globalAlpha = alpha * 0.68 * glassWeight;
    ctx.fillStyle = '#050a12';
    ctx.fill();
  }
  ctx.globalAlpha = alpha * (0.14 + 0.2 * glassWeight);
  ctx.strokeStyle = NATIVE_CARD_STYLE.borderColor;
  ctx.lineWidth = NATIVE_CARD_STYLE.borderWidth / paintScale;
  ctx.stroke();

  drawShelfAndTickChrome(
    ctx,
    x,
    y,
    w,
    h,
    corner,
    startX,
    startY,
    hasLeadCoords ? placement.leadToX : startX,
    hasLeadCoords ? placement.leadToY : startY,
    accent,
    alpha,
    NATIVE_CARD_STYLE.shelfCasingAlpha,
    NATIVE_CARD_STYLE.shelfCasingWidth,
    0.8 + 0.14 * glassWeight,
    1.05 + 0.25 * glassWeight,
    paintScale,
    hasLeadCoords,
    true,
    1,
  );

  const padX = Number.isFinite(layout.padX) ? layout.padX : 8;
  const padY = Number.isFinite(layout.padY) ? layout.padY : 5;
  const titleH = Number.isFinite(layout.titleH) ? layout.titleH : 12;
  const lineH = Number.isFinite(layout.lineH) ? layout.lineH : 13;
  const titleBaseline = y + padY + titleH - 2;
  const canStroke = typeof ctx.strokeText === 'function';
  if (canStroke) {
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.0 / paintScale;
    ctx.strokeStyle = '#04080e';
  }
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.font = WORLD_OVERLAY_STYLE.fontTitle;
  const titleText = String(entry.title || '');
  if (canStroke) {
    ctx.globalAlpha = alpha * 0.72;
    ctx.strokeText(titleText, x + padX, titleBaseline);
  }
  ctx.globalAlpha = alpha;
  ctx.fillStyle = WORLD_OVERLAY_STYLE.title;
  ctx.fillText(titleText, x + padX, titleBaseline);

  ctx.fillStyle = WORLD_OVERLAY_STYLE.detail;
  ctx.font = WORLD_OVERLAY_STYLE.fontDetail;
  for (let i = 0; i < details.length; i++) {
    const detailText = String(details[i]);
    const detailY = titleBaseline + (i + 1) * lineH;
    if (canStroke) {
      ctx.lineWidth = 1.8 / paintScale;
      ctx.globalAlpha = alpha * 0.65;
      ctx.strokeText(detailText, x + padX, detailY);
      ctx.globalAlpha = alpha;
    }
    ctx.fillText(detailText, x + padX, detailY);
  }
  ctx.restore();
  return placement.rect;
}

/** Paint a compact ambient label. */
export function paintLabel(ctx, entry, placement, alpha = 1) {
  if (entry?.cardStyle === 'glass') {
    return paintGlassLabel(ctx, entry, placement, alpha);
  }
  const hasBadge =
    typeof entry?.badge?.text === 'string' && entry.badge.text.length > 0;
  const text = String(entry?.title || '');
  if (hasBadge && !text) {
    const { x, y, w, h } = placement.rect;
    drawLabelBadge(ctx, entry.badge, x, y, w, h, alpha, placement.paintScale);
    return placement.rect;
  }
  ctx.save();
  ctx.globalAlpha = alpha;
  if (entry?.emphasis === 'spotlight') {
    const { x, y, w, h } = placement.rect;
    const plate = entry.accent || WORLD_OVERLAY_STYLE.accent;
    ctx.beginPath();
    roundedRectPath(ctx, x, y, w, h);
    ctx.fillStyle = plate;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#06130b';
  } else {
    drawCardChrome(ctx, entry, placement, false);
    ctx.fillStyle = WORLD_OVERLAY_STYLE.title;
  }
  let textX = placement.rect.x + 6;
  if (hasBadge) {
    const badgeW = measureLabelBadgeWidth(ctx, entry.badge);
    drawLabelBadge(
      ctx,
      entry.badge,
      textX,
      placement.rect.y + (placement.rect.h - LABEL_BADGE_H) * 0.5,
      badgeW,
      LABEL_BADGE_H,
      alpha,
      placement.paintScale,
    );
    textX += badgeW + LABEL_BADGE_GAP;
    ctx.globalAlpha = alpha * 0.82;
    ctx.fillStyle = WORLD_OVERLAY_STYLE.title;
  }
  ctx.font = WORLD_OVERLAY_STYLE.fontLabel;
  ctx.textBaseline = hasBadge ? 'middle' : 'top';
  ctx.fillText(
    text,
    textX,
    hasBadge
      ? placement.rect.y + placement.rect.h * 0.5 + 0.5
      : placement.rect.y + 4,
  );
  ctx.restore();
  return placement.rect;
}

/** Paint a compact track label with optional inline detail. */
export function paintTrack(ctx, entry, placement, alpha = 1) {
  ctx.save();
  ctx.globalAlpha = alpha;
  drawCardChrome(ctx, entry, placement, false);
  ctx.fillStyle = WORLD_OVERLAY_STYLE.title;
  ctx.font = WORLD_OVERLAY_STYLE.fontTrack;
  ctx.textBaseline = 'top';
  ctx.fillText(
    trackDisplayText(entry),
    placement.rect.x + 6,
    placement.rect.y + 4,
  );
  ctx.restore();
  return placement.rect;
}

/** Paint a standard detail card, with an opt-in staged anchor/leader reveal. */
export function paintCard(
  ctx,
  entry,
  placement,
  alpha = 1,
  leaderProgress = 1,
  contentAlpha = 1,
) {
  ctx.save();
  ctx.globalAlpha = alpha;
  if (entry.anchorDot) {
    drawLeader(
      ctx,
      placement,
      entry.accent || WORLD_OVERLAY_STYLE.accent,
      leaderProgress,
      WORLD_OVERLAY_STYLE.leaderWidth,
      entry.leaderStyle,
    );
    drawAnchorDot(ctx, entry, placement);
    ctx.globalAlpha =
      alpha * Math.max(0, Math.min(1, Number(contentAlpha) || 0));
    drawCardChrome(ctx, entry, placement, false, false);
  } else {
    drawCardChrome(ctx, entry, placement, false);
  }
  drawCardText(ctx, entry, placement, false);
  ctx.restore();
  return placement.rect;
}

/** Bound a title by code points, preferring a whole word before the ellipsis. */
export function truncateOverlayTitle(value, maxChars) {
  const text = String(value ?? '');
  if (text.length <= maxChars) return text;
  const glyphs = Array.from(text);
  if (glyphs.length <= maxChars) return text;
  const length = Math.max(0, maxChars - 1);
  const prefix = glyphs.slice(0, length).join('');
  const atBoundary = /\s$/u.test(prefix) || /\s/u.test(glyphs[length] || '');
  const words = atBoundary
    ? prefix.trimEnd()
    : prefix.replace(/\s+\S*$/u, '').trimEnd();
  return `${words || prefix.trimEnd()}…`;
}

function fitThumbnailText(ctx, value, font, maxWidth, wordBoundary = false) {
  const text = String(value ?? '');
  if (measureWorldOverlayText(ctx, text, font) <= maxWidth) return text;
  const glyphs = Array.from(text);
  let low = 0;
  let high = glyphs.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = `${glyphs.slice(0, mid).join('')}…`;
    if (measureWorldOverlayText(ctx, candidate, font) <= maxWidth) low = mid;
    else high = mid - 1;
  }
  return wordBoundary
    ? truncateOverlayTitle(text, low + 1)
    : `${glyphs.slice(0, low).join('')}…`;
}

/** Paint a thumbnail card. The image slot remains source-owned. */
export function paintThumbnail(
  ctx,
  entry,
  placement,
  alpha = 1,
  leaderProgress = 1,
  contentAlpha = 1,
) {
  const layout = entry._overlayLayout || {};
  const { x, y, w, h } = placement.rect;
  const padX = Number.isFinite(layout.padX) ? layout.padX : 4;
  const padY = Number.isFinite(layout.padY) ? layout.padY : 4;
  const thumbW = layout.thumbW || Number(entry.thumbnailWidth) || 96;
  const thumbH = layout.thumbH || Number(entry.thumbnailHeight) || 54;
  const titleH = Number.isFinite(layout.titleH) ? layout.titleH : 13;
  const details = Array.isArray(entry.details) ? entry.details : [];
  const image = entry.image?.frame ?? entry.image;
  const paintScale = placement.paintScale || 1;
  const radius = Number.isFinite(Number(entry.thumbnailRadius))
    ? Number(entry.thumbnailRadius)
    : NATIVE_CARD_STYLE.radius;
  ctx.save();
  ctx.globalAlpha = alpha;

  drawLeader(
    ctx,
    placement,
    entry.thumbnailLeaderColor || WORLD_OVERLAY_STYLE.leader,
    leaderProgress,
    entry.anchorDot ? WORLD_OVERLAY_STYLE.leaderWidth : 1,
    entry.leaderStyle,
  );
  drawAnchorDot(ctx, entry, placement);
  const bodyAlpha = alpha * Math.max(0, Math.min(1, Number(contentAlpha) || 0));
  ctx.globalAlpha = bodyAlpha;
  ctx.beginPath();
  roundedRectPath(
    ctx,
    x,
    y,
    w,
    h,
    entry.selected ? NATIVE_CARD_STYLE.radius : radius,
  );
  ctx.fillStyle = entry.selected
    ? _activeNativeCardPlate
    : entry.thumbnailBackground || WORLD_OVERLAY_STYLE.background;
  ctx.fill();
  ctx.globalAlpha = bodyAlpha * NATIVE_CARD_STYLE.borderAlpha;
  ctx.strokeStyle = NATIVE_CARD_STYLE.borderColor;
  ctx.lineWidth = NATIVE_CARD_STYLE.borderWidth / paintScale;
  ctx.stroke();
  ctx.globalAlpha = bodyAlpha;

  const imageX = x + padX;
  const imageY = y + padY;
  if (image && typeof ctx.drawImage === 'function') {
    try {
      const sourceW = Number(
        image.naturalWidth || image.videoWidth || image.width,
      );
      const sourceH = Number(
        image.naturalHeight || image.videoHeight || image.height,
      );
      const scale =
        entry.thumbnailFit === 'contain' && sourceW > 0 && sourceH > 0
          ? Math.min(thumbW / sourceW, thumbH / sourceH)
          : null;
      const width = scale == null ? thumbW : sourceW * scale;
      const height = scale == null ? thumbH : sourceH * scale;
      ctx.drawImage(
        image,
        imageX + (thumbW - width) / 2,
        imageY + (thumbH - height) / 2,
        width,
        height,
      );
    } catch {
      // A source may replace/close a live image slot between frames. Chrome
      // and text remain valid; the next source update supplies the next frame.
    }
  }

  const ruleHeight = Math.max(0, Number(entry.thumbnailRuleHeight) || 0);
  if (ruleHeight > 0) {
    ctx.beginPath();
    roundedRectPath(ctx, x, y, w, ruleHeight, Math.min(1, ruleHeight));
    ctx.fillStyle =
      entry.thumbnailRuleColor || entry.accent || WORLD_OVERLAY_STYLE.accent;
    ctx.fill();
  }

  const titleChars = Math.max(
    0,
    Math.floor(Number(entry.thumbnailTitleChars) || 0),
  );
  const title =
    entry._overlayThumbnailTitle || String(entry.title || '').toUpperCase();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = entry.thumbnailTitleColor || WORLD_OVERLAY_STYLE.title;
  ctx.font = entry.thumbnailTitleFont || WORLD_OVERLAY_STYLE.fontTitle;
  if (title && titleH > 0) {
    const label =
      titleChars > 0
        ? entry.thumbnailTitleWordBoundary
          ? truncateOverlayTitle(title, titleChars)
          : title.slice(0, titleChars)
        : title;
    ctx.fillText(
      entry.thumbnailFixedWidth === true
        ? fitThumbnailText(
            ctx,
            label,
            ctx.font,
            thumbW,
            entry.thumbnailTitleWordBoundary,
          )
        : label,
      imageX,
      imageY + thumbH + titleH - 3,
    );
  }
  if (details.length) {
    ctx.fillStyle = WORLD_OVERLAY_STYLE.detail;
    ctx.font = WORLD_OVERLAY_STYLE.fontDetail;
    const lineH = Number.isFinite(layout.lineH) ? layout.lineH : 13;
    const titleGap = Number.isFinite(layout.titleGap) ? layout.titleGap : 0;
    for (let i = 0; i < details.length; i++) {
      ctx.fillText(
        entry.thumbnailFixedWidth === true
          ? fitThumbnailText(ctx, details[i], ctx.font, thumbW)
          : details[i],
        imageX,
        imageY + thumbH + titleGap + titleH + (i + 1) * lineH - 3,
      );
    }
  }
  ctx.restore();
  return placement.rect;
}

/** Paint the protected selected-card treatment through the unified native card. */
export function paintSelected(
  ctx,
  entry,
  placement,
  alpha = 1,
  leaderProgress = 1,
  contentAlpha = 1,
  morphProgress = 1,
  detailAlpha = 1,
) {
  return paintNativeCard(
    ctx,
    entry,
    placement,
    alpha,
    leaderProgress,
    contentAlpha,
    morphProgress,
    detailAlpha,
  );
}

/** Paint the protected tracked-target readout through the unified native card. */
export function paintTracked(
  ctx,
  entry,
  placement,
  alpha = 1,
  leaderProgress = 1,
  contentAlpha = 1,
  morphProgress = 1,
  detailAlpha = 1,
) {
  return paintNativeCard(
    ctx,
    entry,
    placement,
    alpha,
    leaderProgress,
    contentAlpha,
    morphProgress,
    detailAlpha,
  );
}

/**
 * Paint one ambient detection callout: backing plate, tier accent shelf +
 * cardinal tick T-junction, bright primary text and a dimmer micro-field.
 *
 * Allocation-free by contract: no Path2D, array, or string is constructed here.
 * It is called once per visible callout per frame.
 *
 * @param {CanvasRenderingContext2D} ctx Shared normal-blend canvas context.
 * @param {object} callout Placement + text, supplied by the detection lane.
 * @param {number} alpha Composed opacity; already folded through every fade.
 */
export function paintDetectionCallout(ctx, callout, alpha = 1) {
  const x = callout.x;
  const y = callout.y;
  const w = callout.w;
  const h = callout.h;
  const side = callout.side || '';
  const glassWeight = Number.isFinite(callout.glassWeight)
    ? Math.max(0, Math.min(1, callout.glassWeight))
    : 0;

  if (ctx.direction !== undefined) ctx.direction = 'ltr';

  if (callout.emphasis === true) {
    // Promoted emphasis state (Selected / Hovered / Emergency): solid inverse-video
    // chip using the exact same 15 px silhouette so transitions never change shape.
    const leadFromX = strokeCenter(callout.leadFromX);
    const leadFromY = strokeCenter(callout.leadFromY);
    let tickEndX = strokeCenter(callout.leadToX);
    let tickEndY = strokeCenter(callout.leadToY);
    if (side === 'TOP') tickEndY = strokeCenter(y + h);
    else if (side === 'BOTTOM') tickEndY = strokeCenter(y);
    else if (side === 'RIGHT') tickEndX = strokeCenter(x);
    else if (side === 'LEFT') tickEndX = strokeCenter(x + w);
    else {
      const isNorth = callout.leadToY >= y + h * 0.5;
      tickEndY = strokeCenter(isNorth ? y + h : y);
      const elbowX =
        Math.abs(callout.leadToX - x) <= Math.abs(callout.leadToX - (x + w))
          ? x
          : x + w;
      tickEndX = strokeCenter(elbowX);
    }

    // Single beginPath() reused for both dark casing and tier accent strokes.
    ctx.beginPath();
    ctx.moveTo(leadFromX, leadFromY);
    ctx.lineTo(tickEndX, tickEndY);
    ctx.globalAlpha = alpha * 0.28;
    ctx.strokeStyle = '#05080C';
    ctx.lineWidth = 2.2;
    ctx.stroke();

    ctx.globalAlpha = alpha * 0.95;
    ctx.strokeStyle = callout.accent;
    ctx.lineWidth = 1.1;
    ctx.stroke();

    ctx.globalAlpha = alpha;
    ctx.beginPath();
    roundedRectPath(ctx, x, y, w, h, 2);
    ctx.fillStyle = callout.accent;
    ctx.fill();
    ctx.strokeStyle = 'rgba(3, 8, 12, 0.55)';
    ctx.lineWidth = 1.25;
    ctx.stroke();

    ctx.fillStyle = '#05080C';
    ctx.font = callout.font;
    if (callout.primary)
      ctx.fillText(callout.primary, callout.primaryX, callout.baseline);
    if (callout.micro) {
      ctx.globalAlpha = alpha * 0.78;
      ctx.font = callout.microFont;
      ctx.fillText(callout.micro, callout.microX, callout.baseline);
    }
    return;
  }

  // Zoom-adaptive "Glass Shelf":
  //   - Regional/orbital (`glassWeight = 0`): airy borderless AR Shelf (theme plate)
  //   - City/street (`glassWeight = 1`): deep smoked Cockpit Glass (~0.84α backing
  //     + crisp 0.34α ice-white glass hairline rim) so callouts hold razor-sharp
  //     legibility over blazing white concrete aprons & sunlit 3D rooftops
  const plateScale = callout.plateScale ?? 1;
  ctx.globalAlpha = alpha * plateScale;
  ctx.beginPath();
  roundedRectPath(ctx, x, y, w, h, 2);
  ctx.fillStyle = callout.plate;
  ctx.fill();

  if (glassWeight > 0.04) {
    // Deepen smoked-glass density close-in (scales cleanly with plateScale so
    // sky-backdrop labels keep their airy feather).
    ctx.globalAlpha = alpha * plateScale * 0.68 * glassWeight;
    ctx.fillStyle = '#050a12';
    ctx.fill();

    ctx.globalAlpha = alpha * 0.34 * glassWeight;
    ctx.strokeStyle = '#e8f4ff';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // Shared shelf + cardinal tick T-junction (single beginPath() for casing + accent).
  drawShelfAndTickChrome(
    ctx,
    x,
    y,
    w,
    h,
    side,
    callout.leadFromX,
    callout.leadFromY,
    callout.leadToX,
    callout.leadToY,
    callout.accent,
    alpha,
    0.24,
    2.0,
    0.78 + 0.16 * glassWeight,
    1.05 + 0.3 * glassWeight,
    1,
    true,
    true,
    1,
  );

  // Subtle dark optical text casing under callsign & micro-field: invisible on
  // dark space/ocean/night terrain, prevents white aircraft carpets and sunlit
  // concrete runways from bleeding through bright cyan monospace text.
  const canStrokeText = typeof ctx.strokeText === 'function';
  if (canStrokeText) {
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.2;
    ctx.strokeStyle = '#04080e';
  }
  ctx.font = callout.font;
  if (callout.primary) {
    if (canStrokeText) {
      ctx.globalAlpha = alpha * 0.78;
      ctx.strokeText(callout.primary, callout.primaryX, callout.baseline);
    }
    ctx.globalAlpha = alpha;
    ctx.fillStyle = callout.primaryColor || callout.label;
    ctx.fillText(callout.primary, callout.primaryX, callout.baseline);
  }
  if (callout.micro) {
    ctx.font = callout.microFont;
    if (canStrokeText) {
      ctx.globalAlpha = alpha * 0.78;
      ctx.strokeText(callout.micro, callout.microX, callout.baseline);
    }
    ctx.globalAlpha = alpha * 0.92;
    ctx.fillStyle = callout.label;
    ctx.fillText(callout.micro, callout.microX, callout.baseline);
  }
}

/** Dispatch a normalized entry to its pure variant painter. */
export function paintOverlayEntry(
  ctx,
  entry,
  placement,
  alpha = 1,
  leaderProgress = 1,
  contentAlpha = 1,
  morphProgress = 1,
  detailAlpha = 1,
) {
  if (entry.cardStyle === 'tactical') {
    return paintTacticalCard(
      ctx,
      entry,
      placement,
      alpha,
      leaderProgress,
      contentAlpha,
      morphProgress,
      detailAlpha,
    );
  }
  if (entry.variant === 'tracked') {
    return paintTracked(
      ctx,
      entry,
      placement,
      alpha,
      leaderProgress,
      contentAlpha,
      morphProgress,
      detailAlpha,
    );
  }
  if (entry.variant === 'thumbnail') {
    return paintThumbnail(
      ctx,
      entry,
      placement,
      alpha,
      leaderProgress,
      contentAlpha,
    );
  }
  if (entry.selected || entry.variant === 'selected') {
    return paintSelected(
      ctx,
      entry,
      placement,
      alpha,
      leaderProgress,
      contentAlpha,
      morphProgress,
      detailAlpha,
    );
  }
  if (entry.variant === 'card') {
    if (entry.cardStyle === 'glass') {
      return paintGlassCard(ctx, entry, placement, alpha);
    }
    return paintCard(
      ctx,
      entry,
      placement,
      alpha,
      leaderProgress,
      contentAlpha,
    );
  }
  if (entry.variant === 'track')
    return paintTrack(ctx, entry, placement, alpha);
  return paintLabel(ctx, entry, placement, alpha);
}
