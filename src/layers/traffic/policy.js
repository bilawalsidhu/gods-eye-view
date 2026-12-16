import { hexColor } from '../../render/color.js';
import {
  VIEW_BAND_BOUNDS_M,
  VIEW_BAND_HYSTERESIS,
} from '../../data/viewBands.js';

/**
 * @file Street Traffic selects TomTom, OpenMapTiles or Hybrid motor roads,
 * with directional TomTom congestion in live mode. Tile acquisition is
 * bounded and camera-driven; animation lerps precomputed ECEF waypoints.
 */

/**
 * @const {number} Meters — upper ceiling for street-level traffic detail:
 * the height a climbing view leaves District (8.96 km), so street dots and
 * lines draw throughout District and cross-fade with city arterial strokes.
 */

export const ACTIVATION_ALTITUDE = Math.round(
  VIEW_BAND_BOUNDS_M[5] * (1 + VIEW_BAND_HYSTERESIS),
);

/**
 * @const {number} Meters — upper ceiling for city-scale arterial road flow:
 * the height a climbing view leaves City (50.4 km).
 */

export const CITY_OVERVIEW_MAX_ALTITUDE = Math.round(
  VIEW_BAND_BOUNDS_M[4] * (1 + VIEW_BAND_HYSTERESIS),
);

/** @const {number} Meters — lower edge of the dual-alpha city↔street cross-fade band. */
export const CITY_XFADE_FLOOR_M = 2_000;

/** @const {number} Meters — upper edge of the dual-alpha city↔street cross-fade band. */
export const CITY_XFADE_TOP_M = ACTIVATION_ALTITUDE;

/** @const {number} Meters — max altitude where cold District→City ascent holds detail awaiting city tiles. */
export const CITY_ASCENT_HOLD_MAX_M = 18_000;

/** @const {number} Milliseconds — arrival ease-in duration when an incoming scale lands. */
export const CITY_XFADE_EASE_MS = 650;

/** @const {number} Milliseconds — fade-out duration when climbing past CITY_ASCENT_HOLD_MAX_M without city tiles. */
export const CITY_ASCENT_FADE_MS = 250;

/** @const {number} CSS px — CPU click-claim radius for thin arterial strokes. */
export const CITY_PICK_RADIUS_PX = 9;

/** @const {number} Minimum effective city alpha (0..1) required for city segments to claim clicks. */
export const CITY_PICK_MIN_ALPHA = 0.5;

/** @const {number} Minimum street dots required to fade out city arterials while a progressive load is still fetching (no projector fallback). */
export const CITY_DETAIL_HANDOFF_MIN_DOTS = 40;

/** @const {number} Minimum street heat lines required to fade out city arterials while a progressive load is still fetching (no projector fallback). */
export const CITY_DETAIL_HANDOFF_MIN_HEAT_LINES = 20;

/** @const {number} Minimum visible street dots inside the central 50% viewport to hand off mid-fetch on desktop. */
export const CITY_DETAIL_HANDOFF_CENTER_MIN_DOTS = 8;

/** @const {number} Minimum visible street dots inside the central 50% viewport to hand off mid-fetch on narrow viewports. */
export const CITY_DETAIL_HANDOFF_CENTER_MIN_DOTS_NARROW = 4;

/** @const {number} CSS px — viewport width threshold for narrow/mobile handoff dot count. */
export const CITY_DETAIL_HANDOFF_NARROW_VIEWPORT_PX = 500;

/** @const {number} Minimum street heat lines required to hand off mid-fetch when a screen projector is available. */
export const CITY_DETAIL_HANDOFF_CENTER_MIN_HEAT_LINES = 2;

/**
 * Whether loaded street-level traffic is populated enough to hand off from
 * active city arterials. While a progressive detail load is still fetching,
 * keeps city arterials visible until a meaningful batch of street geometry has
 * landed inside the central 50% of the viewport (when a projector is available)
 * or meets the raw dot/line fallback counts, so off-screen trickles never leave
 * an empty visual gap. Once `!state._fetching`, any raw detail qualifies so
 * sparse towns always hand off.
 *
 * @param {object} state Traffic layer state.
 * @param {{ project?: (pos: object) => ({x:number,y:number}|null), width?: number, height?: number, pose?: object }|null} [view]
 * @returns {boolean}
 */
export function isDetailReadyForCityHandoff(state, view = null) {
  const dotList = state?._dots;
  const dots = dotList?.length ?? 0;
  const heat = state?._heatLineCount ?? 0;
  if (dots === 0 && heat === 0) return false;
  if (!state._fetching) return true;

  const hasProjector =
    typeof view?.project === 'function' &&
    Number.isFinite(view.width) &&
    view.width > 0 &&
    Number.isFinite(view.height) &&
    view.height > 0;
  if (hasProjector) {
    const minX = view.width * 0.25;
    const maxX = view.width * 0.75;
    const minY = view.height * 0.25;
    const maxY = view.height * 0.75;
    const pose = view.pose;
    const checkNear = Boolean(pose?.position && pose?.direction);
    const eye = checkNear ? pose.position : null;
    const dir = checkNear ? pose.direction : null;
    const nearPlane = checkNear ? pose.near || 0 : 0;

    if (heat >= CITY_DETAIL_HANDOFF_CENTER_MIN_HEAT_LINES) {
      const heatLines = state?._heatLinePositions;
      if (Array.isArray(heatLines) && heatLines.length > 0) {
        let centerHeatLines = 0;
        for (let i = 0; i < heatLines.length; i++) {
          const pts = heatLines[i];
          if (!Array.isArray(pts) || pts.length < 2) continue;
          let prev = null;
          let hit = false;
          for (let j = 0; j < pts.length; j++) {
            const p = pts[j];
            if (!p) continue;
            if (checkNear) {
              const depth =
                dir.x * (p.x - eye.x) +
                dir.y * (p.y - eye.y) +
                dir.z * (p.z - eye.z);
              if (depth <= nearPlane) {
                prev = null;
                continue;
              }
            }
            const s = view.project(p);
            if (!s || !Number.isFinite(s.x) || !Number.isFinite(s.y)) {
              prev = null;
              continue;
            }
            if (s.x >= minX && s.x <= maxX && s.y >= minY && s.y <= maxY) {
              hit = true;
              break;
            }
            if (prev) {
              const segMinX = Math.min(prev.x, s.x);
              const segMaxX = Math.max(prev.x, s.x);
              const segMinY = Math.min(prev.y, s.y);
              const segMaxY = Math.max(prev.y, s.y);
              if (
                segMaxX >= minX &&
                segMinX <= maxX &&
                segMaxY >= minY &&
                segMinY <= maxY
              ) {
                hit = true;
                break;
              }
            }
            prev = s;
          }
          if (hit) {
            centerHeatLines += 1;
            if (centerHeatLines >= CITY_DETAIL_HANDOFF_CENTER_MIN_HEAT_LINES) {
              return true;
            }
          }
        }
      }
    }
    if (state._showDots === false || dots === 0) return false;
    const requiredDots =
      view.width <= CITY_DETAIL_HANDOFF_NARROW_VIEWPORT_PX
        ? CITY_DETAIL_HANDOFF_CENTER_MIN_DOTS_NARROW
        : CITY_DETAIL_HANDOFF_CENTER_MIN_DOTS;
    let centerCount = 0;
    for (let i = 0; i < dots; i++) {
      const dot = dotList[i];
      if (!dot || dot.retiring || dot.point?.show === false) continue;
      const pos = dot.point?.pos;
      if (!pos) continue;
      if (checkNear) {
        const depth =
          dir.x * (pos.x - eye.x) +
          dir.y * (pos.y - eye.y) +
          dir.z * (pos.z - eye.z);
        if (depth <= nearPlane) continue;
      }
      const screen = view.project(pos);
      if (
        screen &&
        Number.isFinite(screen.x) &&
        Number.isFinite(screen.y) &&
        screen.x >= minX &&
        screen.x <= maxX &&
        screen.y >= minY &&
        screen.y <= maxY
      ) {
        centerCount += 1;
        if (centerCount >= requiredDots) return true;
      }
    }
    return false;
  }

  return (
    dots >= CITY_DETAIL_HANDOFF_MIN_DOTS ||
    heat >= CITY_DETAIL_HANDOFF_MIN_HEAT_LINES
  );
}

/**
 * Compute smoothstep dual-alpha cross-fade weights across the log-altitude
 * transition band `[CITY_XFADE_FLOOR_M, CITY_XFADE_TOP_M]` (midpoint ~4.23 km).
 * Identical on descent and ascent so reversing mid-band never pops.
 *
 * @param {number} altitude Camera height in metres.
 * @returns {{ cityAlpha: number, detailAlpha: number }}
 */
export function cityCrossfadeAlphas(altitude) {
  if (!Number.isFinite(altitude) || altitude <= CITY_XFADE_FLOOR_M) {
    return { cityAlpha: 0, detailAlpha: 1 };
  }
  if (altitude >= CITY_XFADE_TOP_M) {
    return { cityAlpha: 1, detailAlpha: 0 };
  }
  const t =
    Math.log(altitude / CITY_XFADE_FLOOR_M) /
    Math.log(CITY_XFADE_TOP_M / CITY_XFADE_FLOOR_M);
  const s = t * t * (3 - 2 * t);
  return { cityAlpha: s, detailAlpha: 1 - s };
}

/** @const {number} Lowest coarse tile zoom supported by shared live-data (`GEV_FLOW_ZOOMS = 9..=12`). */
export const CITY_OVERVIEW_MIN_ZOOM = 9;

/** @const {number} Highest coarse tile zoom used for city-scale arterial flow lines. */
export const CITY_OVERVIEW_MAX_ZOOM = 10;

/** @const {number} Hard cap on coarse flow tiles fetched per city overview view. */
export const CITY_OVERVIEW_MAX_TILES = 4;

/** A parked overview refreshes on settle once its two-minute tile TTL ages out. */
export const CITY_OVERVIEW_FRESH_MS = 120_000;

/** Retained hidden city overview survives street-level browsing so ascent cross-fades cleanly without a void. */
export const CITY_OVERVIEW_RETAIN_MS = 600_000;

/** @const {number} Milliseconds — settle wait before city overview fetches on camera.changed. */
export const CITY_OVERVIEW_DEBOUNCE_MS = 600;

/** @const {number} Max simplified vertices kept per city overview polyline. */
export const CITY_OVERVIEW_MAX_POINTS_PER_SEGMENT = 16;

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
    jamCalloutCap: 4,
    paceMaxHz: 15,
    depthPickAttempts: 2,
    revalidateSurface: false,
    cityMaxTiles: 2,
    cityMaxSegments: 180,
    cityMaxPoints: 900,
    cityMinRequestIntervalMs: 2500,
    cityMaxZoom: 9,
  }),
  balanced: Object.freeze({
    maxDots: 2500,
    stationCap: 500,
    flowLineCap: 750,
    heatLineCap: 250,
    jamCalloutCap: 6,
    paceMaxHz: 20,
    depthPickAttempts: 2,
    revalidateSurface: true,
    cityMaxTiles: 4,
    cityMaxSegments: 360,
    cityMaxPoints: 2000,
    cityMinRequestIntervalMs: 1500,
    cityMaxZoom: 10,
  }),
  high: Object.freeze({
    maxDots: 4500,
    stationCap: 800,
    flowLineCap: 1200,
    heatLineCap: 350,
    jamCalloutCap: 6,
    paceMaxHz: 30,
    depthPickAttempts: 3,
    revalidateSurface: true,
    cityMaxTiles: 4,
    cityMaxSegments: 550,
    cityMaxPoints: 3200,
    cityMinRequestIntervalMs: 1000,
    cityMaxZoom: 10,
  }),
  ultra: Object.freeze({
    maxDots: MAX_DOTS,
    stationCap: 1000,
    flowLineCap: 1500,
    heatLineCap: 400,
    jamCalloutCap: 6,
    paceMaxHz: 30,
    depthPickAttempts: 4,
    revalidateSurface: true,
    cityMaxTiles: 4,
    cityMaxSegments: 750,
    cityMaxPoints: 4500,
    cityMinRequestIntervalMs: 800,
    cityMaxZoom: 10,
  }),
});

/** Resolve the traffic budget for a quality tier name (defaults to ultra). */
export function trafficTierBudget(tier) {
  return TRAFFIC_TIER_BUDGETS[tier] || TRAFFIC_TIER_BUDGETS.ultra;
}

/**
 * Resolve strict city-overview tile, segment, vertex, zoom, and cadence caps
 * combining the active quality tier with any constrained-device volume cap.
 */
export function cityOverviewBudget(tier, volumeCap = null) {
  const b = trafficTierBudget(tier);
  const posInt = (value, fallback) =>
    Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
  const constrained = Boolean(volumeCap && typeof volumeCap === 'object');
  const maxTiles = Math.max(
    1,
    Math.min(
      CITY_OVERVIEW_MAX_TILES,
      b.cityMaxTiles,
      constrained
        ? posInt(volumeCap.cityMaxTiles, TRAFFIC_TIER_BUDGETS.low.cityMaxTiles)
        : CITY_OVERVIEW_MAX_TILES,
    ),
  );
  const maxSegments = Math.max(
    1,
    Math.min(
      b.cityMaxSegments,
      constrained
        ? posInt(
            volumeCap.cityMaxSegments ?? volumeCap.flowLineCap,
            TRAFFIC_TIER_BUDGETS.low.cityMaxSegments,
          )
        : b.cityMaxSegments,
    ),
  );
  const maxPoints = Math.max(
    2,
    Math.min(
      b.cityMaxPoints,
      constrained
        ? posInt(
            volumeCap.cityMaxPoints,
            TRAFFIC_TIER_BUDGETS.low.cityMaxPoints,
          )
        : b.cityMaxPoints,
    ),
  );
  const minRequestIntervalMs = Math.max(
    b.cityMinRequestIntervalMs,
    constrained
      ? posInt(
          volumeCap.cityMinRequestIntervalMs,
          TRAFFIC_TIER_BUDGETS.low.cityMinRequestIntervalMs,
        )
      : 0,
  );
  const maxZoom = Math.max(
    CITY_OVERVIEW_MIN_ZOOM,
    Math.min(
      CITY_OVERVIEW_MAX_ZOOM,
      b.cityMaxZoom,
      constrained
        ? posInt(volumeCap.cityMaxZoom, TRAFFIC_TIER_BUDGETS.low.cityMaxZoom)
        : CITY_OVERVIEW_MAX_ZOOM,
    ),
  );
  return { maxTiles, maxSegments, maxPoints, minRequestIntervalMs, maxZoom };
}

/**
 * Effective dot cap combining `MAX_DOTS`, the active quality tier, and any
 * constrained-device mobile volume cap so road admission, retention targets,
 * and dot spawning all obey one limit.
 */
export function effectiveTrafficDotCap(tier, volumeCap = null) {
  const tierCap = trafficTierBudget(tier).maxDots;
  const volumeDotCap =
    Number.isFinite(volumeCap?.maxDots) && volumeCap.maxDots > 0
      ? Math.floor(volumeCap.maxDots)
      : MAX_DOTS;
  return Math.min(MAX_DOTS, tierCap, volumeDotCap);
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

/** @const {number[]} Dot/vehicle colour when glowing congestion lines carry bucket hue. */

export const LINES_ON_DOT_COLOR = Object.freeze([1, 1, 1, 0.92]);

// ─── Lane Separation & Headway by Construction ───────────────────────────────

/** Base lane width (m) before altitude exaggeration. */
export const LANE_WIDTH_M = 3.4;

/** Per-road-class lane count and maximum lateral half-width (m) from centreline. */
export const LANE_SPEC = Object.freeze({
  motorway: Object.freeze({ lanes: 3, maxHalfM: 9 }),
  trunk: Object.freeze({ lanes: 2, maxHalfM: 7.5 }),
  primary: Object.freeze({ lanes: 2, maxHalfM: 7 }),
  secondary: Object.freeze({ lanes: 1, maxHalfM: 4.5 }),
  tertiary: Object.freeze({ lanes: 1, maxHalfM: 3.5 }),
  residential: Object.freeze({ lanes: 1, maxHalfM: 2.6 }),
  unclassified: Object.freeze({ lanes: 1, maxHalfM: 2.6 }),
});

/** Deterministic lane speed factors from centreline outwards (inner lane faster). */
export const LANE_SPEED_FACTORS = Object.freeze([1.1, 1.0, 0.9]);

/** Minimum longitudinal headway (m) between vehicles sharing a lane. */
export const LANE_HEADWAY_M = Object.freeze({
  free: 34,
  sim: 34,
  slow: 22,
  jam: 13,
});

/** Real-world sedan length (m) for fallback ground-plane vehicle rendering. */
export const VEHICLE_TRUE_SIZE_M = 5.4;

/** Distance scale curve for symbolic vehicle readability floor at city zoom. */
export const VEHICLE_SCALE_BY_DISTANCE = Object.freeze({
  near: 300,
  nearValue: 1.0,
  far: 3000,
  farValue: 0.72,
});

/** Shared jam-creep cycle per road+direction (ms): move 2.2 s, stop 3.4 s. */
export const SHARED_CREEP_MOVE_MS = 2200;
export const SHARED_CREEP_STOP_MS = 3400;

/** Quantized altitude lane-width exaggeration factor (1.0 .. 3.2 in 0.25 steps). */
export function laneScaleForAltitude(altitude) {
  const alt = Number.isFinite(altitude) && altitude > 0 ? altitude : 400;
  const raw = Math.min(3.2, Math.max(1, alt / 400));
  return Math.round(raw * 4) / 4;
}

/** Compute active lane count for a road at `laneScale`. */
export function laneCountForRoad(road, laneScale = 1) {
  const spec = LANE_SPEC[road?.type] || LANE_SPEC.unclassified;
  const w = LANE_WIDTH_M * laneScale;
  const span = road?.paired ? spec.maxHalfM : spec.maxHalfM * 2;
  return Math.max(1, Math.min(spec.lanes, Math.floor(span / w)));
}

/**
 * Lateral offset (m) along `vertexRight * direction` for lane `laneIdx`.
 * Positive = right of travel; flipped when `road.leftHandTraffic` is true.
 */
export function laneOffsetForRoad(road, laneIdx, laneScale = 1) {
  const spec = LANE_SPEC[road?.type] || LANE_SPEC.unclassified;
  const w = LANE_WIDTH_M * laneScale;
  const n = laneCountForRoad(road, laneScale);
  const k = ((laneIdx % n) + n) % n;
  const base = road?.paired
    ? Math.min((k + 0.5) * w, spec.maxHalfM)
    : (k - (n - 1) / 2) * w;
  return road?.leftHandTraffic ? -base : base;
}

// ─── Unified Glow Road Lines (live mode only) ────────────────────────────────

/** @const {number} Max flow-colored road lines per render (jam > slow > free, longest first). */

export const FLOW_LINE_CAP = 1500;

/** @const {number} Px — fallback solid flow road-line width. */

export const FLOW_LINE_WIDTH = 4;

/** @const {number} Fallback solid flow road-line opacity. */

export const FLOW_LINE_ALPHA = 0.8;

/** @const {number} Dark casing opacity and extra width (px) under mono & CRT glow lines. */
export const DARK_CASING_ALPHA = 0.45;
export const DARK_CASING_PAD_PX = 3;

/**
 * Glow line styling per post-FX profile (`normal` | `mono` | `crt`) and bucket.
 * Every bucket uses Cesium's batched `PolylineGlow` (`kind: 'glow'`) with normal
 * alpha blending so intersections merge cleanly without additive blowout.
 */
export const GLOW_LINE_SPEC = Object.freeze({
  normal: Object.freeze({
    free: Object.freeze({
      color: Object.freeze(hexColor('#2ecc71', 0.24)),
      widthPx: 12,
      power: 0.2,
      casing: false,
    }),
    slow: Object.freeze({
      color: Object.freeze(hexColor('#f0b23e', 0.42)),
      widthPx: 14,
      power: 0.24,
      casing: false,
    }),
    jam: Object.freeze({
      color: Object.freeze(hexColor('#e05252', 0.58)),
      widthPx: 17,
      power: 0.28,
      casing: false,
    }),
  }),
  mono: Object.freeze({
    free: Object.freeze({
      color: Object.freeze([1, 1, 1, 0.22]),
      widthPx: 10,
      power: 0.18,
      casing: false,
    }),
    slow: Object.freeze({
      color: Object.freeze([1, 1, 1, 0.44]),
      widthPx: 13,
      power: 0.24,
      casing: true,
    }),
    jam: Object.freeze({
      color: Object.freeze([1, 1, 1, 0.72]),
      widthPx: 17,
      power: 0.28,
      casing: true,
    }),
  }),
  crt: Object.freeze({
    free: Object.freeze({
      color: Object.freeze([0, 1, 0.4, 0.34]),
      widthPx: 12,
      power: 0.3,
      casing: true,
    }),
    slow: Object.freeze({
      color: Object.freeze([1, 179 / 255, 0, 0.52]),
      widthPx: 14,
      power: 0.3,
      casing: true,
    }),
    jam: Object.freeze({
      color: Object.freeze([1, 59 / 255, 48 / 255, 0.7]),
      widthPx: 17,
      power: 0.3,
      casing: true,
    }),
  }),
});

/** Low-tier single-primitive solid line fallback (no glow shader, no casing, no pulse). */
export const LOW_TIER_LINE_SPEC = Object.freeze({
  normal: Object.freeze({
    free: Object.freeze({
      color: Object.freeze(hexColor('#2ecc71', 0.5)),
      widthPx: 4,
    }),
    slow: Object.freeze({
      color: Object.freeze(hexColor('#f0b23e', 0.65)),
      widthPx: 4,
    }),
    jam: Object.freeze({
      color: Object.freeze(hexColor('#e05252', 0.8)),
      widthPx: 5,
    }),
  }),
  mono: Object.freeze({
    free: Object.freeze({
      color: Object.freeze([0.45, 0.45, 0.45, 0.5]),
      widthPx: 4,
    }),
    slow: Object.freeze({
      color: Object.freeze([0.7, 0.7, 0.7, 0.65]),
      widthPx: 4,
    }),
    jam: Object.freeze({ color: Object.freeze([1, 1, 1, 0.85]), widthPx: 5 }),
  }),
  crt: Object.freeze({
    free: Object.freeze({
      color: Object.freeze([0, 1, 0.4, 0.55]),
      widthPx: 4,
    }),
    slow: Object.freeze({
      color: Object.freeze([1, 179 / 255, 0, 0.7]),
      widthPx: 4,
    }),
    jam: Object.freeze({
      color: Object.freeze([1, 59 / 255, 48 / 255, 0.85]),
      widthPx: 5,
    }),
  }),
});

/** City-scale single-batched solid overlay line styling per post-FX profile. */
export const CITY_OVERVIEW_LINE_SPEC = Object.freeze({
  normal: Object.freeze({
    free: Object.freeze({
      color: Object.freeze(hexColor('#2ecc71', 0.52)),
      widthPx: 2.5,
    }),
    slow: Object.freeze({
      color: Object.freeze(hexColor('#f0b23e', 0.78)),
      widthPx: 3.2,
    }),
    jam: Object.freeze({
      color: Object.freeze(hexColor('#e05252', 0.92)),
      widthPx: 4,
    }),
  }),
  mono: Object.freeze({
    free: Object.freeze({
      color: Object.freeze([0.65, 0.65, 0.65, 0.48]),
      widthPx: 2.5,
    }),
    slow: Object.freeze({
      color: Object.freeze([0.88, 0.88, 0.88, 0.76]),
      widthPx: 3.2,
    }),
    jam: Object.freeze({
      color: Object.freeze([1, 1, 1, 0.95]),
      widthPx: 4.2,
    }),
  }),
  crt: Object.freeze({
    free: Object.freeze({
      color: Object.freeze([0, 1, 0.4, 0.58]),
      widthPx: 3,
    }),
    slow: Object.freeze({
      color: Object.freeze([1, 179 / 255, 0, 0.84]),
      widthPx: 3.8,
    }),
    jam: Object.freeze({
      color: Object.freeze([1, 59 / 255, 48 / 255, 0.95]),
      widthPx: 4.6,
    }),
  }),
});

/** High-contrast highlight casing colour under a selected city arterial segment. */
export const CITY_PICK_CASING_COLOR = Object.freeze([1, 1, 1, 0.92]);

/** Jam glow set-level alpha modulation: 0.89 + 0.11 * sin(now / 260). */
export const JAM_GLOW_PULSE_BASE = 0.89;
export const JAM_GLOW_PULSE_AMP = 0.11;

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
