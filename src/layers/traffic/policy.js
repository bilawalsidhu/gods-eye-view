import { hexColor } from '../../render/color.js';

/**
 * @file Street Traffic selects TomTom, OpenMapTiles or Hybrid motor roads,
 * with directional TomTom congestion in live mode. Tile acquisition is
 * bounded and camera-driven; animation lerps precomputed ECEF waypoints.
 */

/** @const {number} Meters — hide all traffic dots above this camera altitude */

export const ACTIVATION_ALTITUDE = 8000;

/**
 * How far the view moves before the camera tells the layer (the camera's
 * `changed` threshold): fine, so it notices entering a coverage area.
 */

export const CAMERA_CHANGED_THRESHOLD = 0.05;

/** @const {number} Meters — above this altitude, only major roads are fetched */

export const FAST_FETCH_ALTITUDE = 4500;

/** @const {number} Milliseconds — debounce delay before fetching after camera settles */

export const FETCH_DEBOUNCE = 320;

/** @const {number} Meters — vertical offset to keep dots above clamped terrain surface */

export const DOT_HEIGHT_OFFSET = 3.0;

/** @const {number} Fraction (0-1) — skip re-fetch when viewport overlap exceeds this */

export const OVERLAP_THRESHOLD = 0.6;

/** @const {number} Hard cap on total rendered dot primitives for GPU/CPU performance */

export const MAX_DOTS = 6000;

/**
 * Per-quality-tier budgets for Street Traffic. Lower tiers scale vehicle count,
 * synchronous surface-height stations, draped line volume, and idle animation
 * pace so lower-end Macs and mobile GPUs stay responsive without changing user
 * controls.
 */
export const TRAFFIC_TIER_BUDGETS = Object.freeze({
  low: Object.freeze({
    maxDots: 1200,
    stationCap: 250,
    flowLineCap: 300,
    heatLineCap: 150,
    paceMaxHz: 15,
    depthPickAttempts: 2,
    revalidateSurface: false,
  }),
  balanced: Object.freeze({
    maxDots: 2500,
    stationCap: 500,
    flowLineCap: 750,
    heatLineCap: 250,
    paceMaxHz: 20,
    depthPickAttempts: 2,
    revalidateSurface: true,
  }),
  high: Object.freeze({
    maxDots: 4500,
    stationCap: 800,
    flowLineCap: 1200,
    heatLineCap: 350,
    paceMaxHz: 30,
    depthPickAttempts: 3,
    revalidateSurface: true,
  }),
  ultra: Object.freeze({
    maxDots: MAX_DOTS,
    stationCap: 1000,
    flowLineCap: 1500,
    heatLineCap: 400,
    paceMaxHz: 30,
    depthPickAttempts: 4,
    revalidateSurface: true,
  }),
});

/** Resolve the traffic budget for a quality tier name (defaults to ultra). */
export function trafficTierBudget(tier) {
  return TRAFFIC_TIER_BUDGETS[tier] || TRAFFIC_TIER_BUDGETS.ultra;
}

/** Keep a dense street view while bounding both dot and surface work at city scale. */
export function roadDotBudget(altitude, maxDots = MAX_DOTS) {
  const cap = Number.isFinite(maxDots) && maxDots > 0 ? maxDots : MAX_DOTS;
  const floor = Math.min(400, Math.round(cap * 0.25));
  return Math.max(
    floor,
    Math.round(cap * Math.pow(1000 / Math.max(1000, altitude), 2)),
  );
}

/** @const {number} Polylines longer than this are simplified by sub-sampling */

export const MAX_WAYPOINTS_PER_ROAD = 80;

/** @const {number} Km — minimum viewport center shift before allowing refresh */

export const MIN_CENTER_SHIFT_KM = 0.35;

/**
 * @const {number} Km — max great-circle distance the fetch center may sit from
 * the camera nadir. Traffic only activates below ACTIVATION_ALTITUDE (8 km),
 * so a look-at ground point farther than this is horizon-gazing and gets
 * pulled back toward nadir (C4 oblique-bounds fix).
 */

export const MAX_LOOKAT_PULL_KM = 12;

/**
 * Development-only causal timing. Vite folds `import.meta.env.DEV` to false
 * in production, so the query-string read, nullable trace branches, and every
 * debug helper are removed from production builds. The remaining load-path
 * selectors point directly at the original functions: no marks, listeners,
 * observers, timers, counters, or per-road timing checks are installed.
 */

export const TRAFFIC_TIMING_ENABLED =
  import.meta.env?.DEV &&
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('trafficDebug') === '1';

/** @const {Object<string,number>} Speed in meters per second by highway tag (approximate real-world values) */

export const SPEED_MPS = {
  motorway: 25, // ~90 km/h
  trunk: 20, // ~72 km/h
  primary: 14, // ~50 km/h
  secondary: 11, // ~40 km/h
  tertiary: 8, // ~30 km/h
  residential: 5, // ~18 km/h
  unclassified: 5,
};

/** @const {Object<string,number>} Density multiplier — higher values spawn more dots on important roads */

export const DENSITY_MULT = {
  motorway: 3.0,
  trunk: 2.5,
  primary: 2.0,
  secondary: 1.5,
  tertiary: 1.0,
  residential: 0.5,
  unclassified: 0.4,
};

/** @const {Object<string,number>} Pixel size per road type (scaled up 25% for screen-recording visibility) */

export const SIZE_BY_TYPE = {
  motorway: 6,
  trunk: 6,
  primary: 5,
  secondary: 5,
  tertiary: 4,
  residential: 4,
  unclassified: 4,
};

/**
 * Live-flow bucket colors (thresholds live in `trafficFlowStyle.js`):
 * green free flow / amber slow / red jam, all at 0.9 alpha.
 * Roads without flow data (`road.flow == null`) keep the sim's white.
 * Renderer colours (`[r, g, b, a]`, 0..1), frozen: painted colours are
 * cached by identity.
 * @const {Object<string, number[]>}
 */

export const FLOW_BUCKET_COLORS = Object.freeze({
  free: Object.freeze(hexColor('#2ecc71', 0.9)),
  slow: Object.freeze(hexColor('#f0b23e', 0.9)),
  jam: Object.freeze(hexColor('#e05252', 0.9)),
});

/** @const {number[]} Simulated (no flow data) dot colour: white at 0.85. */

export const SIM_DOT_COLOR = Object.freeze([1, 1, 1, 0.85]);

// ─── Flow road lines (`lines` row toggle, live mode only) ────────────────
/**
 * @const {number} Max flow-colored road lines per render. Jam first, then
 * slow, then free-flow, longest first within a bucket, so a dense city keeps
 * its congestion when the cap trims the free roads.
 */

export const FLOW_LINE_CAP = 1500;

/** @const {number} Px — flow road-line width (every bucket). */

export const FLOW_LINE_WIDTH = 4;

/** @const {number} Flow road-line opacity: the bucket colors, steady. */

export const FLOW_LINE_ALPHA = 0.8;

// ─── Jam-viz prototype (live mode only — see 2026-07-21 design doc) ────────
/** @const {number} Max congestion heat-line polylines per render (jam first). */

export const HEAT_LINE_CAP = 400;

/** @const {number} Px — glowing jam corridor line width. */

export const HEAT_LINE_JAM_WIDTH = 9;

/** @const {number} Px — flat slow corridor line width. */

export const HEAT_LINE_SLOW_WIDTH = 4;

/** @const {number} Jam heat-line alpha midpoint (pulse oscillates around it). */

export const HEAT_JAM_BASE_ALPHA = 0.55;

/** @const {number} Jam heat-line pulse amplitude (±, ~1.6 s period). */

export const HEAT_JAM_PULSE_ALPHA = 0.2;

/** @const {number[]} Jam corridor color (bucket red, alpha pulsed live). */

export const HEAT_JAM_COLOR = Object.freeze(hexColor('#e05252'));

/** @const {number[]} Slow corridor color (bucket amber, faint + static). */

export const HEAT_SLOW_COLOR = Object.freeze(hexColor('#f0b23e', 0.2));

/** @const {number} Far-distance scale floor for jam dots (shipped: 0.3). */

export const JAM_DOT_FAR_SCALE = 0.55;

/** @const {number} Speed multiplier while a stop-and-go jam dot bursts forward. */

export const CREEP_BURST = 2.2;

/** @const {number[]} Ms range a jam dot creeps forward before stopping. */

export const CREEP_MOVE_MS = [1200, 3000];

/** @const {number[]} Ms range a jam dot sits stopped between creeps. */

export const CREEP_STOP_MS = [1500, 5000];

/**
 * @const {number} Minimum base pixel size for COLORED dots while a styled
 * preset is active — residential-road dots spawn at 4 px and vanish into
 * post-FX pixelation; presence is the dots' whole job there (owner round
 * 2). Sim dots and the normal profile keep SIZE_BY_TYPE untouched.
 */

export const STYLED_MIN_BASE_PX = 5;

/** @const {number} Maximum tile cache entries before LRU eviction */

export const TILE_CACHE_MAX_ENTRIES = 64;
