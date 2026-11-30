/**
 * @module detectionPolicy
 * @description Pure detection density/profile and collective-budget helpers.
 * The five-stop UI, share links, voice actions, and renderer all use this
 * module so density cannot drift into contradictory mode semantics again.
 */

export const ALLOCATION_ELASTIC = 'ELASTIC';
export const ALLOCATION_WEIGHTED = 'WEIGHTED';
export const ALLOCATION_STRATEGIES = Object.freeze([
  ALLOCATION_ELASTIC,
  ALLOCATION_WEIGHTED,
]);

// The keyhole's default 1% outside opacity is appropriate for text, but it
// made side aircraft brackets effectively disappear while the same contacts
// remained eligible. AIR geometry therefore gets a readable floor, without
// changing label budgets.
//
// The floor is 0.35 AT THE DEFAULT OUTSIDE OPACITY, and it SCALES with the
// OUTSIDE slider rather than overriding it. A flat 0.35 made that slider a
// no-op for aircraft: dialling it down to 1% still painted brackets at 35%, so
// the control did nothing across a third of its travel while visibly working
// for labels. A setting that moves everything except the thing the operator is
// looking at is a broken control, not a safety net.
export const AIRCRAFT_BRACKET_ALPHA_FLOOR = 0.35;

/**
 * Mirror of celestialRing's KEYHOLE_OUTSIDE_OPACITY_DEFAULT — the OUTSIDE
 * setting the bracket look is calibrated at, so `AIRCRAFT_BRACKET_ALPHA_FLOOR`
 * lands EXACTLY at the shipped default. Mirrored rather than imported so this
 * stays a pure policy module with no Cesium dependency; detectionPolicy.test.mjs
 * imports the real constant and pins the two together so they cannot drift.
 *
 * It MOVES WITH THE DEFAULT (0.05 → 0.03 → 0.01; owner final lock 2026-08-24).
 * That pin is the tripwire
 * for exactly this change, and the decision it forces is which of two things the
 * approval attaches to: the bracket BRIGHTNESS, or the slider POSITION. It is
 * the brightness — the floor exists so side aircraft brackets stay readable at
 * whatever the default is, and the owner's directive moved the label default,
 * not the bracket look. Holding the anchor at 0.05 instead would dim brackets to
 * 0.07 on a first run at the 1% default, which is the dead-zone complaint in
 * reverse.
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

/** Ordered altitude regimes for unified box + label budgeting. */
export const VIEW_REGIMES = Object.freeze([
  'street',
  'city',
  'metro',
  'regional',
  'continental',
  'orbital',
]);

const VIEW_REGIME_THRESHOLDS_M = Object.freeze([
  1200, 4500, 20000, 150000, 1500000,
]);

const VIEW_REGIME_HYSTERESIS = 1.15;

/**
 * Monotonically non-increasing label budgets from street -> orbital.
 * Zooming out never adds labels into a shrinking keyhole disc, eliminating
 * high-altitude collision thrash.
 */
export const VIEW_SCALE_BUDGETS = Object.freeze({
  street: Object.freeze({ 0: 9, 25: 23, 50: 45, 75: 68, 100: 140 }),
  city: Object.freeze({ 0: 7, 25: 18, 50: 35, 75: 53, 100: 120 }),
  metro: Object.freeze({ 0: 6, 25: 14, 50: 28, 75: 41, 100: 100 }),
  regional: Object.freeze({ 0: 5, 25: 12, 50: 24, 75: 36, 100: 80 }),
  continental: Object.freeze({ 0: 5, 25: 11, 50: 22, 75: 32, 100: 72 }),
  orbital: Object.freeze({ 0: 4, 25: 10, 50: 20, 75: 28, 100: 64 }),
});

/** Monotonically non-increasing bounding-box budgets from street -> orbital. */
export const VIEW_SCALE_BOX_BUDGETS = Object.freeze({
  street: Object.freeze({ 0: 9, 25: 46, 50: 110, 75: 200, 100: 420 }),
  city: Object.freeze({ 0: 7, 25: 36, 50: 90, 75: 170, 100: 360 }),
  metro: Object.freeze({ 0: 6, 25: 28, 50: 72, 75: 140, 100: 300 }),
  regional: Object.freeze({ 0: 5, 25: 24, 50: 60, 75: 112, 100: 240 }),
  continental: Object.freeze({ 0: 5, 25: 22, 50: 52, 75: 96, 100: 200 }),
  orbital: Object.freeze({ 0: 4, 25: 20, 50: 46, 75: 80, 100: 160 }),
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
  Math.log10(600),
  Math.log10(2500),
  Math.log10(10000),
  Math.log10(60000),
  Math.log10(500000),
  Math.log10(5000000),
]);

const FIRMS_WEIGHT_CURVE = Object.freeze([0.4, 0.6, 1.0, 1.4, 1.5, 1.2]);
const LAUNCHES_WEIGHT_CURVE = Object.freeze([1.2, 1.2, 1.3, 1.5, 1.6, 1.6]);
const AIR_QUALITY_WEIGHT_CURVE = Object.freeze([0.9, 1.1, 1.2, 0.8, 0.2, 0.05]);
const ALPR_WEIGHT_CURVE = Object.freeze([1.4, 1.2, 0.6, 0.1, 0.05, 0.05]);

const LAYER_WEIGHT_CURVES = Object.freeze({
  traffic: Object.freeze([1.6, 1.4, 0.8, 0.2, 0.05, 0.05]),
  transit: Object.freeze([1.5, 1.4, 1.0, 0.3, 0.05, 0.05]),
  rail: Object.freeze([1.2, 1.3, 1.2, 0.7, 0.15, 0.05]),
  cctv: Object.freeze([1.5, 1.3, 0.8, 0.2, 0.05, 0.05]),
  bikeshare: Object.freeze([1.2, 1.1, 0.6, 0.1, 0.05, 0.05]),
  'alpr-cameras': ALPR_WEIGHT_CURVE,
  alpr: ALPR_WEIGHT_CURVE,
  'air-quality': AIR_QUALITY_WEIGHT_CURVE,
  airQuality: AIR_QUALITY_WEIGHT_CURVE,
  flights: Object.freeze([1.0, 1.0, 1.2, 1.4, 1.2, 0.7]),
  'local-adsb': Object.freeze([1.0, 1.0, 1.2, 1.4, 1.2, 0.7]),
  localAdsb: Object.freeze([1.0, 1.0, 1.2, 1.4, 1.2, 0.7]),
  military: Object.freeze([1.4, 1.4, 1.5, 1.6, 1.5, 1.0]),
  'military-installations': Object.freeze([0.5, 0.6, 0.9, 1.3, 1.3, 0.6]),
  'ais-live-vessels': Object.freeze([0.8, 0.9, 1.1, 1.3, 1.1, 0.6]),
  'local-firms': FIRMS_WEIGHT_CURVE,
  firms: FIRMS_WEIGHT_CURVE,
  wildfire: FIRMS_WEIGHT_CURVE,
  earthquakes: Object.freeze([0.3, 0.4, 0.7, 1.2, 1.6, 1.7]),
  'rocket-launches': LAUNCHES_WEIGHT_CURVE,
  launches: LAUNCHES_WEIGHT_CURVE,
  satellites: Object.freeze([0.1, 0.1, 0.2, 0.5, 1.0, 1.8]),
});

/**
 * Continuous log-altitude relevance weight for a detection layer.
 * Piecewise-linear in `log10(altitudeM)` across the six anchor heights and
 * flat beyond the ends. Unknown layers return `1.0` throughout.
 * @param {string} layerId
 * @param {number} altitudeM
 * @returns {number}
 */
export function layerWeightFor(layerId, altitudeM) {
  const curve = LAYER_WEIGHT_CURVES[layerId];
  if (!curve) return 1;
  const raw = Number(altitudeM);
  const alt = Number.isFinite(raw) ? Math.max(1, raw) : 5_000_000;
  const logH = Math.log10(alt);
  const last = LAYER_WEIGHT_LOG_ANCHORS.length - 1;
  if (logH <= LAYER_WEIGHT_LOG_ANCHORS[0]) return curve[0];
  if (logH >= LAYER_WEIGHT_LOG_ANCHORS[last]) return curve[last];
  for (let i = 0; i < last; i++) {
    const a = LAYER_WEIGHT_LOG_ANCHORS[i];
    const b = LAYER_WEIGHT_LOG_ANCHORS[i + 1];
    if (logH <= b) {
      const t = (logH - a) / (b - a);
      return curve[i] + (curve[i + 1] - curve[i]) * t;
    }
  }
  return curve[last];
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
 * Classify camera altitude into the six unified altitude regimes with ±15%
 * boundary hysteresis (`T * 1.15` going up, `T / 1.15` going down).
 * @param {number} altitudeM - Camera altitude in metres.
 * @param {string|null} [previousRegime] - Last active regime for hysteresis.
 * @returns {'street'|'city'|'metro'|'regional'|'continental'|'orbital'}
 */
export function viewRegimeFor(altitudeM, previousRegime = null) {
  const altitude = Number.isFinite(Number(altitudeM))
    ? Math.max(0, Number(altitudeM))
    : 1e9;
  let index = previousRegime ? VIEW_REGIMES.indexOf(previousRegime) : -1;
  if (index < 0) {
    for (let i = 0; i < VIEW_REGIME_THRESHOLDS_M.length; i++) {
      if (altitude < VIEW_REGIME_THRESHOLDS_M[i]) return VIEW_REGIMES[i];
    }
    return VIEW_REGIMES[VIEW_REGIMES.length - 1];
  }
  while (
    index < VIEW_REGIMES.length - 1 &&
    altitude >= VIEW_REGIME_THRESHOLDS_M[index] * VIEW_REGIME_HYSTERESIS
  ) {
    index++;
  }
  while (
    index > 0 &&
    altitude < VIEW_REGIME_THRESHOLDS_M[index - 1] / VIEW_REGIME_HYSTERESIS
  ) {
    index--;
  }
  return VIEW_REGIMES[index];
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
