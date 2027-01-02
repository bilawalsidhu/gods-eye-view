/**
 * @module detectionPolicy
 * @description Pure detection density/profile and collective-budget helpers.
 * The five-stop UI, share links, voice actions, and renderer all use this
 * module so density cannot drift into contradictory mode semantics again.
 */

import { VIEW_BAND_IDS, bandFor, nextBand } from './viewBands.js';

export const ALLOCATION_ELASTIC = 'ELASTIC';
export const ALLOCATION_WEIGHTED = 'WEIGHTED';
export const ALLOCATION_STRATEGIES = Object.freeze([
  ALLOCATION_ELASTIC,
  ALLOCATION_WEIGHTED,
]);

// AIR brackets get an alpha floor outside the keyhole so side aircraft stay
// visible at the default 1% outside opacity. The floor scales with the OUTSIDE
// slider; a flat floor would make that slider a no-op for aircraft.
export const AIRCRAFT_BRACKET_ALPHA_FLOOR = 0.35;

/**
 * Mirror of celestialRing's KEYHOLE_OUTSIDE_OPACITY_DEFAULT, the OUTSIDE setting where
 * AIRCRAFT_BRACKET_ALPHA_FLOOR applies exactly. Mirroring keeps this policy free of
 * Cesium. detectionPolicy.test.mjs pins the two together. The anchor follows the default
 * so bracket brightness stays fixed there.
 */
export const AIRCRAFT_BRACKET_FLOOR_ANCHOR = 0.01;

/**
 * The AIR bracket alpha floor for a given OUTSIDE opacity setting.
 *
 * Piecewise linear through three fixed points, chosen so the control is honest
 * across its whole travel while the shipped look does not move:
 *
 *   slider 0    → 0     off means off; the operator's zero stays authoritative
 *   slider 0.01 → 0.35  EXACTLY the shipped constant at the default, so the
 *                       approved look is reproduced unchanged (above the
 *                       anchor the floor rises smoothly — 0.05 ≈ 0.376)
 *   slider 1.0  → 1.0   the boost decays to nothing: at full opacity the floor
 *                       equals the label alpha and stops overriding at all
 *
 * Strictly increasing, so every step of the slider changes the picture and
 * there is no dead zone at either end — which was the whole complaint.
 *
 * A non-finite input falls back to the anchor: an unreadable setting should
 * reproduce the approved default, never silently blank the brackets.
 *
 * @param {number} outsideOpacity - Keyhole outside opacity, 0-1.
 * @returns {number} Alpha floor for AIR brackets, 0-1.
 */
export function aircraftBracketAlphaFloor(outsideOpacity) {
  const raw = Number(outsideOpacity);
  const outside = Number.isFinite(raw)
    ? Math.max(0, Math.min(1, raw))
    : AIRCRAFT_BRACKET_FLOOR_ANCHOR;
  if (outside <= 0) return 0;
  if (outside <= AIRCRAFT_BRACKET_FLOOR_ANCHOR) {
    return (
      AIRCRAFT_BRACKET_ALPHA_FLOOR * (outside / AIRCRAFT_BRACKET_FLOOR_ANCHOR)
    );
  }
  const progress =
    (outside - AIRCRAFT_BRACKET_FLOOR_ANCHOR) /
    (1 - AIRCRAFT_BRACKET_FLOOR_ANCHOR);
  return (
    AIRCRAFT_BRACKET_ALPHA_FLOOR + (1 - AIRCRAFT_BRACKET_ALPHA_FLOOR) * progress
  );
}

/**
 * Resolve the paint alpha for a detection bracket without altering admission.
 * @param {string} type - Detection object type; only AIR is floored.
 * @param {number} keyholeAlpha - Radial keyhole alpha for this contact.
 * @param {number} [outsideOpacity] - Live OUTSIDE slider value. Omitted means
 *   the default, so a caller that does not know it reproduces the shipped look.
 * @param {boolean} [strictKeyholeFade] - When true, do not apply the AIR
 *   readability floor; the bracket follows the radial keyhole alpha exactly.
 * @returns {number} Paint alpha, 0-1.
 */
export function detectionBracketAlpha(
  type,
  keyholeAlpha,
  outsideOpacity = AIRCRAFT_BRACKET_FLOOR_ANCHOR,
  strictKeyholeFade = false,
) {
  const alpha = Math.max(0, Math.min(1, Number(keyholeAlpha) || 0));
  if (strictKeyholeFade) return alpha;
  if (String(type || '').toUpperCase() !== 'AIR' || alpha <= 0) return alpha;
  return Math.max(aircraftBracketAlphaFloor(outsideOpacity), alpha);
}

/**
 * `detectionBracketAlpha` through a caller's kept slots: the keyhole alpha in
 * `slots[2]`, the outside opacity in `slots[4]`, the paint alpha written to
 * `slots[3]`. A per-contact caller hands numbers over this way: passed or
 * returned they are boxed.
 * @param {string} type
 * @param {Float64Array} slots
 * @param {boolean} [strictKeyholeFade]
 */
export function detectionBracketAlphaAt(
  type,
  slots,
  strictKeyholeFade = false,
) {
  // Both inputs read before `type` is turned into a string, which could run
  // code of its own.
  const alpha = Math.max(0, Math.min(1, slots[2] || 0));
  const outside = slots[4];
  if (strictKeyholeFade) {
    slots[3] = alpha;
    return;
  }
  if (String(type || '').toUpperCase() !== 'AIR' || alpha <= 0) {
    slots[3] = alpha;
    return;
  }
  // The floor for the outside opacity, worked out again only when it changes
  // (it is the same for every contact of a pass): a number passed to or
  // returned from the call each contact would be boxed.
  if (!Object.is(outside, _floorFor[0])) {
    _floorFor[0] = outside;
    _floorFor[1] = aircraftBracketAlphaFloor(outside);
  }
  slots[3] = Math.max(_floorFor[1], alpha);
}

// The outside opacity the floor was last worked out for, and the floor.
const _floorFor = Float64Array.of(Number.NaN, 0);
_floorFor[1] = aircraftBracketAlphaFloor(_floorFor[0]);

/** Stable left/front/right bucket for bracket coverage diagnostics and QA. */
export function detectionHorizontalSector(screenX, viewportWidth) {
  const width = Number(viewportWidth);
  const x = Number(screenX);
  if (!(width > 0) || !Number.isFinite(x)) return 'front';
  if (x < width / 3) return 'left';
  if (x > (width * 2) / 3) return 'right';
  return 'front';
}

/** Number of quantized alpha bands for detection brackets (0 skips painting). */
export const BRACKET_ALPHA_STEPS = 16;

/**
 * Quantize a bracket paint alpha into `0..steps` using nearest rounding.
 * Band 0 means skip painting completely (anything below `1 / (2 * steps)`).
 * @param {number} alpha - Paint alpha, 0-1.
 * @param {number} [steps=16] - Quantization step count.
 * @returns {number} Integer band in `[0, steps]`.
 */
export function bracketAlphaBand(alpha, steps = BRACKET_ALPHA_STEPS) {
  const clamped = Math.max(0, Math.min(1, Number(alpha) || 0));
  return Math.round(clamped * steps);
}

/** Ordered 7-band altitude regimes (closest first), unified with `viewBands.js`. */
export const VIEW_REGIMES = Object.freeze([...VIEW_BAND_IDS].reverse());

/** Deep-space satellite handoff: ambient surface detection tapers to 0 across 15–25 Mm. */
export const DEEP_SPACE_HANDOFF_START_M = 15_000_000;
export const DEEP_SPACE_HANDOFF_END_M = 25_000_000;

/** Country all-visible bracket dissolve window (smoothstep across 2,400 → 1,100 km). */
export const ALL_GLYPHS_FADE_START_M = 2_400_000;
export const ALL_GLYPHS_FADE_FULL_M = 1_100_000;

function logSmoothstep(lo, hi, value) {
  if (!(value > lo)) return 0;
  if (value >= hi) return 1;
  const t = Math.log(value / lo) / Math.log(hi / lo);
  return t * t * (3 - 2 * t);
}

/**
 * Multiplier (0–1) for ambient non-satellite detection as the camera pulls
 * into deep space. Full (`1`) through 15,000 km; smoothly `0` by 25,000 km so
 * GEO/deep-space views hand detection cleanly over to satellites.
 */
export function deepSpaceSurfaceFactor(altitudeM) {
  const raw = Number(altitudeM);
  if (!Number.isFinite(raw)) return 0;
  if (raw <= DEEP_SPACE_HANDOFF_START_M) return 1;
  if (raw >= DEEP_SPACE_HANDOFF_END_M) return 0;
  return (
    1 - logSmoothstep(DEEP_SPACE_HANDOFF_START_M, DEEP_SPACE_HANDOFF_END_M, raw)
  );
}

/**
 * Opacity ramp (0–1) for newly revealed unbudgeted `allGlyphs` brackets when
 * descending from Continental into Country (`2,600 → 1,900 km`). Eliminates
 * any 1-frame box pop at the 2,400 km band crossing while keeping full boxes
 * everywhere at or below 1,900 km.
 */
export function unbudgetedGlyphAlphaFor(altitudeM) {
  const raw = Number(altitudeM);
  if (!Number.isFinite(raw)) return 0;
  if (raw <= ALL_GLYPHS_FADE_FULL_M) return 1;
  if (raw >= ALL_GLYPHS_FADE_START_M) return 0;
  return (
    1 - logSmoothstep(ALL_GLYPHS_FADE_FULL_M, ALL_GLYPHS_FADE_START_M, raw)
  );
}

/**
 * Outside-keyhole label readability floor for wide-desktop Country and lower
 * views (`< 2,600 km`). Preserves strict zero when the user cranks OUTSIDE to
 * 0, and stays `0` at Continental/Globe where circular globe framing applies.
 */
export function wideMapLabelOutsideFloor(
  altitudeM,
  outsideOpacity = AIRCRAFT_BRACKET_FLOOR_ANCHOR,
) {
  const raw = Number(outsideOpacity);
  const outside = Number.isFinite(raw)
    ? Math.max(0, Math.min(1, raw))
    : AIRCRAFT_BRACKET_FLOOR_ANCHOR;
  if (outside <= 0) return 0;
  const scale =
    outside >= AIRCRAFT_BRACKET_FLOOR_ANCHOR
      ? 1
      : outside / AIRCRAFT_BRACKET_FLOOR_ANCHOR;
  const ramp = unbudgetedGlyphAlphaFor(altitudeM);
  return Math.max(outside, 0.85 * scale * ramp);
}

/**
 * Monotonically non-increasing label budgets across the 7 canonical bands
 * (district → globe), giving Country and Regional rich edge-to-edge coverage
 * while staying calm at Continental and Globe.
 */
export const VIEW_SCALE_BUDGETS = Object.freeze({
  district: Object.freeze({ 0: 9, 25: 25, 50: 48, 75: 74, 100: 140 }),
  city: Object.freeze({ 0: 8, 25: 22, 50: 42, 75: 66, 100: 112 }),
  metro: Object.freeze({ 0: 7, 25: 20, 50: 38, 75: 60, 100: 84 }),
  regional: Object.freeze({ 0: 7, 25: 19, 50: 36, 75: 56, 100: 78 }),
  country: Object.freeze({ 0: 6, 25: 17, 50: 34, 75: 52, 100: 74 }),
  continental: Object.freeze({ 0: 5, 25: 13, 50: 26, 75: 38, 100: 68 }),
  globe: Object.freeze({ 0: 4, 25: 11, 50: 22, 75: 30, 100: 64 }),
});

/** Monotonically non-increasing bounding-box budgets from district → globe. */
export const VIEW_SCALE_BOX_BUDGETS = Object.freeze({
  district: Object.freeze({ 0: 9, 25: 70, 50: 320, 75: 520, 100: 760 }),
  city: Object.freeze({ 0: 8, 25: 66, 50: 290, 75: 470, 100: 620 }),
  metro: Object.freeze({ 0: 7, 25: 62, 50: 260, 75: 420, 100: 500 }),
  regional: Object.freeze({ 0: 7, 25: 60, 50: 240, 75: 380, 100: 440 }),
  country: Object.freeze({ 0: 6, 25: 56, 50: 220, 75: 350, 100: 400 }),
  continental: Object.freeze({ 0: 5, 25: 40, 50: 185, 75: 295, 100: 340 }),
  globe: Object.freeze({ 0: 4, 25: 22, 50: 145, 75: 235, 100: 300 }),
});

const REFERENCE_VIEWPORT_AREA = 1_440_000;

/**
 * Viewport area multiplier normalized against a 1600x900 reference viewport,
 * clamped to `[0.4, 1.5]`. Invalid dimensions fall back to 1.
 */
export function viewportAreaFactor(width, height) {
  const w = Number(width);
  const h = Number(height);
  if (!(w > 0) || !(h > 0) || !Number.isFinite(w) || !Number.isFinite(h))
    return 1;
  return Math.max(0.4, Math.min(1.5, (w * h) / REFERENCE_VIEWPORT_AREA));
}

const LAYER_WEIGHT_LOG_ANCHORS = Object.freeze([
  Math.log10(3_000),
  Math.log10(20_000),
  Math.log10(75_000),
  Math.log10(350_000),
  Math.log10(1_400_000),
  Math.log10(4_500_000),
  Math.log10(12_000_000),
]);

const FIRMS_WEIGHT_CURVE = Object.freeze([0.5, 0.7, 1.0, 1.3, 1.45, 1.4, 1.1]);
const LAUNCHES_WEIGHT_CURVE = Object.freeze([
  1.2, 1.2, 1.3, 1.4, 1.5, 1.6, 1.6,
]);
const AIR_QUALITY_WEIGHT_CURVE = Object.freeze([
  0.9, 1.1, 1.2, 0.8, 0.3, 0.1, 0.05,
]);
const ALPR_WEIGHT_CURVE = Object.freeze([
  1.4, 1.1, 0.5, 0.15, 0.05, 0.05, 0.05,
]);

const LAYER_WEIGHT_CURVES = Object.freeze({
  traffic: Object.freeze([1.6, 0.9, 0.3, 0.1, 0.05, 0.05, 0.05]),
  transit: Object.freeze([1.5, 1.3, 0.8, 0.25, 0.05, 0.05, 0.05]),
  rail: Object.freeze([1.2, 1.3, 1.3, 1.0, 0.5, 0.15, 0.05]),
  cctv: Object.freeze([1.5, 1.1, 0.5, 0.15, 0.05, 0.05, 0.05]),
  bikeshare: Object.freeze([1.2, 0.7, 0.2, 0.05, 0.05, 0.05, 0.05]),
  'alpr-cameras': ALPR_WEIGHT_CURVE,
  alpr: ALPR_WEIGHT_CURVE,
  'air-quality': AIR_QUALITY_WEIGHT_CURVE,
  airQuality: AIR_QUALITY_WEIGHT_CURVE,
  flights: Object.freeze([1.0, 1.0, 1.2, 1.4, 1.35, 0.78, 0.7]),
  'local-adsb': Object.freeze([1.0, 1.0, 1.2, 1.4, 1.35, 0.78, 0.7]),
  localAdsb: Object.freeze([1.0, 1.0, 1.2, 1.4, 1.35, 0.78, 0.7]),
  military: Object.freeze([1.4, 1.4, 1.5, 1.6, 1.55, 1.2, 0.9]),
  'military-installations': Object.freeze([0.5, 0.6, 0.9, 1.2, 1.3, 1.15, 0.6]),
  'ais-live-vessels': Object.freeze([0.8, 0.9, 1.1, 1.3, 1.2, 0.8, 0.6]),
  'local-firms': FIRMS_WEIGHT_CURVE,
  firms: FIRMS_WEIGHT_CURVE,
  wildfire: FIRMS_WEIGHT_CURVE,
  earthquakes: Object.freeze([0.3, 0.4, 0.7, 1.1, 1.4, 1.6, 1.7]),
  'rocket-launches': LAUNCHES_WEIGHT_CURVE,
  launches: LAUNCHES_WEIGHT_CURVE,
  satellites: Object.freeze([0.1, 0.1, 0.2, 0.4, 1.0, 1.87, 1.9]),
});

/** Whether a detection layer id is a civilian flight layer subject to subordination. */
export function isSubordinatedFlightLayer(layerId) {
  return (
    layerId === 'flights' || layerId === 'local-adsb' || layerId === 'localAdsb'
  );
}

/** Hard callout cap for subordinated flight layers: unconstrained at s = 0, 3 at s = 1. */
export const SUBORDINATED_FLIGHT_CALLOUT_CAP = 3;

/**
 * Per-layer callout cap for subordinated flight layers, interpolated linearly
 * from `baseBudget` at `s = 0` (returns `Infinity` so unsubordinated behaviour
 * is untouched) to `3` at `s = 1`.
 * @param {number} baseBudget Collective label budget.
 * @param {number} [subordination=0] Flight subordination strength `s` in `[0, 1]`.
 * @returns {number}
 */
export function flightCalloutCapFor(baseBudget, subordination = 0) {
  const s = Number.isFinite(subordination)
    ? Math.max(0, Math.min(1, subordination))
    : 0;
  if (s <= 0) return Number.POSITIVE_INFINITY;
  if (s >= 1) return SUBORDINATED_FLIGHT_CALLOUT_CAP;
  const budget = Number.isFinite(baseBudget)
    ? Math.max(SUBORDINATED_FLIGHT_CALLOUT_CAP, baseBudget)
    : SUBORDINATED_FLIGHT_CALLOUT_CAP;
  return Math.max(
    SUBORDINATED_FLIGHT_CALLOUT_CAP,
    Math.round(budget + (SUBORDINATED_FLIGHT_CALLOUT_CAP - budget) * s),
  );
}

/** Corner-bracket alpha multiplier for subordinated flight layers: `1 - s`. */
export function flightBracketAlphaScale(subordination = 0) {
  const s = Number.isFinite(subordination)
    ? Math.max(0, Math.min(1, subordination))
    : 0;
  return 1 - s;
}

/**
 * Continuous log-altitude relevance weight for a detection layer.
 * Piecewise-linear in `log10(altitudeM)` across the seven band anchor heights,
 * plus the 15–25 Mm deep-space satellite handoff for non-satellite layers.
 * When `subordination > 0`, civilian flight layers (`flights`, `local-adsb`)
 * are scaled by `(1 - 0.8 * subordination)`.
 * @param {string} layerId
 * @param {number} altitudeM
 * @param {number} [subordination=0]
 * @returns {number}
 */
export function layerWeightFor(layerId, altitudeM, subordination = 0) {
  const curve = LAYER_WEIGHT_CURVES[layerId];
  const raw = Number(altitudeM);
  const alt = Number.isFinite(raw) ? Math.max(1, raw) : 12_000_000;
  let base = 1;
  if (curve) {
    const logH = Math.log10(alt);
    const last = LAYER_WEIGHT_LOG_ANCHORS.length - 1;
    if (logH <= LAYER_WEIGHT_LOG_ANCHORS[0]) base = curve[0];
    else if (logH >= LAYER_WEIGHT_LOG_ANCHORS[last]) base = curve[last];
    else {
      base = curve[last];
      for (let i = 0; i < last; i++) {
        const a = LAYER_WEIGHT_LOG_ANCHORS[i];
        const b = LAYER_WEIGHT_LOG_ANCHORS[i + 1];
        if (logH <= b) {
          const t = (logH - a) / (b - a);
          base = curve[i] + (curve[i + 1] - curve[i]) * t;
          break;
        }
      }
    }
  }
  if (layerId === 'satellites') {
    const handoff = 1 - deepSpaceSurfaceFactor(alt);
    return base + 0.4 * handoff;
  }
  let weight = base * deepSpaceSurfaceFactor(alt);
  if (subordination > 0 && isSubordinatedFlightLayer(layerId)) {
    const s = Math.max(0, Math.min(1, subordination));
    weight *= 1 - 0.8 * s;
  }
  return weight;
}

/** Clamp and canonicalize arbitrary input onto the five approved density stops. */
export function canonicalizeDensity(inputPct, fallback = 50) {
  const raw = Number(inputPct);
  if (!Number.isFinite(raw)) return canonicalizeDensity(fallback, 50);
  const pct = Math.max(0, Math.min(100, raw));
  if (pct <= 25) return pct < 12.5 ? 0 : 25;
  if (pct < 75) return 50;
  return pct < 87.5 ? 75 : 100;
}

/** Derive the only valid enabled profile from a canonical density stop. */
export function profileForDensity(inputPct) {
  const stop = canonicalizeDensity(inputPct);
  if (stop <= 25) return 'SPARSE';
  if (stop >= 75) return 'DENSE';
  return 'BALANCED';
}

/** Return the canonical default stop for an enabled profile or legacy alias. */
export function defaultDensityForProfile(profile) {
  const normalized = normalizeProfile(profile);
  if (normalized === 'SPARSE') return 25;
  if (normalized === 'DENSE') return 75;
  return 50;
}

/** Normalize current and legacy profile labels. OFF remains an enabled-state value. */
export function normalizeProfile(profile) {
  const raw = String(profile || '')
    .trim()
    .toUpperCase();
  if (raw === 'OFF') return 'OFF';
  if (raw === 'SPARSE' || raw === 'SURVEY') return 'SPARSE';
  if (raw === 'BALANCED' || raw === 'NORMAL') return 'BALANCED';
  if (raw === 'DENSE' || raw === 'PANOPTIC' || raw === 'GOD' || raw === 'ON')
    return 'DENSE';
  return null;
}

/** Normalize the user-selectable layer allocation strategy. */
export function normalizeAllocationStrategy(
  strategy,
  fallback = ALLOCATION_ELASTIC,
) {
  const raw = String(strategy || '')
    .trim()
    .toUpperCase();
  if (ALLOCATION_STRATEGIES.includes(raw)) return raw;
  const normalizedFallback = String(fallback || '')
    .trim()
    .toUpperCase();
  return ALLOCATION_STRATEGIES.includes(normalizedFallback)
    ? normalizedFallback
    : ALLOCATION_ELASTIC;
}

/** Classify camera altitude into the five legacy view-scale names. */
export function viewScaleForAltitude(altitudeM) {
  const altitude = Number.isFinite(Number(altitudeM))
    ? Math.max(0, Number(altitudeM))
    : 1e9;
  if (altitude < 1200) return 'street';
  if (altitude < 4500) return 'city';
  if (altitude < 20000) return 'metro';
  if (altitude < 150000) return 'regional';
  return 'global';
}

/**
 * Classify camera altitude into the seven canonical view bands (`viewBands.js`)
 * with shared ±12% boundary hysteresis. Accepts legacy aliases (`street` →
 * `district`, `orbital` → `globe`) for smooth migration.
 * @param {number} altitudeM - Camera altitude in metres.
 * @param {string|null} [previousRegime] - Last active band id for hysteresis.
 * @returns {'district'|'city'|'metro'|'regional'|'country'|'continental'|'globe'}
 */
export function viewRegimeFor(altitudeM, previousRegime = null) {
  const altitude = Number.isFinite(Number(altitudeM))
    ? Math.max(0, Number(altitudeM))
    : 1e9;
  const normalizedPrev =
    previousRegime === 'street'
      ? 'district'
      : previousRegime === 'orbital'
        ? 'globe'
        : previousRegime;
  const prevIdx = normalizedPrev ? VIEW_BAND_IDS.indexOf(normalizedPrev) : -1;
  const idx = prevIdx >= 0 ? nextBand(prevIdx, altitude) : bandFor(altitude);
  return VIEW_BAND_IDS[idx ?? 0];
}

function clampAreaFactor(areaFactor) {
  if (areaFactor === undefined || areaFactor === null) return 1;
  const raw = Number(areaFactor);
  return Number.isFinite(raw) ? Math.max(0.4, Math.min(1.5, raw)) : 1;
}

/** Continuous log10-altitude interpolation across the six regime anchor heights. */
function interpolateBudgetTable(table, altitudeM, stop) {
  const raw = Number(altitudeM);
  const alt = Number.isFinite(raw) ? Math.max(1, raw) : 5_000_000;
  const logH = Math.log10(alt);
  const last = LAYER_WEIGHT_LOG_ANCHORS.length - 1;
  if (logH <= LAYER_WEIGHT_LOG_ANCHORS[0]) return table[VIEW_REGIMES[0]][stop];
  if (logH >= LAYER_WEIGHT_LOG_ANCHORS[last])
    return table[VIEW_REGIMES[last]][stop];
  for (let i = 0; i < last; i++) {
    const a = LAYER_WEIGHT_LOG_ANCHORS[i];
    const b = LAYER_WEIGHT_LOG_ANCHORS[i + 1];
    if (logH <= b) {
      const t = (logH - a) / (b - a);
      const va = table[VIEW_REGIMES[i]][stop];
      const vb = table[VIEW_REGIMES[i + 1]][stop];
      return va + (vb - va) * t;
    }
  }
  return table[VIEW_REGIMES[last]][stop];
}

/** Resolve the collective text-callout cap for an altitude, stop, and viewport area factor. */
export function labelBudgetFor(
  altitudeM,
  densityPct,
  areaFactor = 1,
  _previousRegime = null,
) {
  const stop = canonicalizeDensity(densityPct);
  const factor = clampAreaFactor(areaFactor);
  const base = interpolateBudgetTable(VIEW_SCALE_BUDGETS, altitudeM, stop);
  return Math.max(1, Math.round(base * factor));
}

/** Resolve the collective bounding-box cap for an altitude, stop, and viewport area factor. */
export function boxBudgetFor(
  altitudeM,
  densityPct,
  areaFactor = 1,
  _previousRegime = null,
) {
  const stop = canonicalizeDensity(densityPct);
  const factor = clampAreaFactor(areaFactor);
  const base = interpolateBudgetTable(VIEW_SCALE_BOX_BUDGETS, altitudeM, stop);
  return Math.max(1, Math.round(base * factor));
}

/**
 * Migrate a persisted/legacy mode+density pair into one canonical state.
 * Legacy Panoptic/God intent resolves to Dense even when its historical
 * density was below 75; legacy Sparse remains inside the Sparse band.
 */
export function migrateDetectionState(mode, densityPct, fallbackDensity = 50) {
  const rawMode = String(mode || '')
    .trim()
    .toUpperCase();
  const normalized = normalizeProfile(rawMode);
  if (normalized === 'OFF') {
    const supplied = Number.isFinite(Number(densityPct))
      ? densityPct
      : fallbackDensity;
    const stop = canonicalizeDensity(supplied, fallbackDensity);
    return {
      enabled: false,
      profile: profileForDensity(stop),
      densityPct: stop,
    };
  }
  if (rawMode === 'PANOPTIC' || rawMode === 'GOD' || rawMode === 'ON') {
    const density = Number.isFinite(Number(densityPct))
      ? Math.max(75, Number(densityPct))
      : 75;
    return {
      enabled: true,
      profile: 'DENSE',
      densityPct: canonicalizeDensity(density),
    };
  }
  if (rawMode === 'SPARSE' || rawMode === 'SURVEY') {
    const density = Number.isFinite(Number(densityPct))
      ? Math.min(25, Number(densityPct))
      : 25;
    const stop = canonicalizeDensity(density, 25);
    return { enabled: true, profile: 'SPARSE', densityPct: stop };
  }
  if (normalized === 'BALANCED' || normalized === 'DENSE') {
    const supplied = Number.isFinite(Number(densityPct))
      ? canonicalizeDensity(densityPct)
      : defaultDensityForProfile(normalized);
    const stop =
      profileForDensity(supplied) === normalized
        ? supplied
        : defaultDensityForProfile(normalized);
    return { enabled: true, profile: normalized, densityPct: stop };
  }
  const stop = canonicalizeDensity(densityPct, fallbackDensity);
  return { enabled: true, profile: profileForDensity(stop), densityPct: stop };
}

/**
 * Whether detection's outside-aperture floors are off. The floors
 * (`wideMapLabelOutsideFloor`, `AIRCRAFT_BRACKET_ALPHA_FLOOR`, the callout
 * bracket floor, the outside box cap) lift brackets and labels beyond the
 * keyhole so a wide map stays readable. The Cyber map draws its own aperture,
 * and an NVG or FLIR tube is black past its rim, so there nothing is lifted
 * (or, under a tube, placed) outside it.
 * @param {{cyberMap?: boolean, sensorTube?: boolean}} [state]
 * @returns {boolean}
 */
export function apertureFloorsSuspended({
  cyberMap = false,
  sensorTube = false,
} = {}) {
  return cyberMap === true || sensorTube === true;
}

/**
 * How many boxes may be admitted outside the keyhole. The globe and
 * continental overviews keep most of the box budget for the aperture; at
 * Country and closer the regular budget applies across the whole viewport.
 * Under an NVG or FLIR tube nothing outside the aperture is drawn, so none.
 * @param {{outsideOpacity: number, viewRegime: string, boxBudget: number,
 *   sensorTube?: boolean}} state
 * @returns {number}
 */
export function outsideKeyholeBoxCap({
  outsideOpacity,
  viewRegime,
  boxBudget,
  sensorTube = false,
}) {
  if (sensorTube) return 0;
  return outsideOpacity < 0.99 &&
    (viewRegime === 'globe' || viewRegime === 'continental')
    ? Math.ceil(0.15 * boxBudget)
    : Number.POSITIVE_INFINITY;
}
