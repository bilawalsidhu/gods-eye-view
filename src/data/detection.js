import { alignOverlayAnchor } from '../overlays/pixelSnap.js';
import { governorRequestRender } from '../renderGovernor.js';
import {
  DETECTION_ENABLE_FADE_MS,
  countAnimatingRenderEntries,
  detectionNeedsFollowUpFrame,
  shouldSkipDetectionPaint,
  scanlineOffsetPx,
} from './detectionRenderDemand.js';
import {
  acquireAlpha,
  appendCornerBracket,
  appendDetectionFrame,
  appendSnappedHalfBracket,
  appendTransitBracket,
  mixColorTowardWhite,
  strokeDetectionBracket,
  strokeDetectionFrame,
  resolveTier,
  measureTrackLabel,
  nearFarScale,
  rectIntersectsAny,
} from './detectionDraw.js';
import { getKeyholeFadeTuning } from '../celestialRing.js';
import { keyholeFadeAlphaAt } from '../keyholeFade.js';
import {
  getOverlayProjectedAnchor,
  getQueuedOverlayEntryAlpha,
  registerWorldOverlayPaintLane,
  setLiveContactLookup,
  setOverlayTheme,
  setProtectedBracketLookup,
} from '../overlays/worldOverlay.js';
import {
  DETECTION_STYLE,
  DETECTION_THEME_MAP,
  onOverlayLook,
  SKY_PLATE_SCALE,
} from '../overlays/worldOverlayTokens.js';
import { skyBackdropFactorInto } from './iconOrientation.js';
import { openingPlaying, subscribeOpeningState } from '../app/openingState.js';
import { paintDetectionCallout } from '../overlays/worldOverlayDraw.js';
import { LabelArbiter, SpatialHash } from './labelArbiter.js';
import { stableIdentityHash } from './detectionCohort.js';
import { iconNearFarScale } from './iconTrueSize.js';
import { declareDetectionFields } from './detectionFields.js';
import { FarContacts } from './detectionFar.js';
import { DetectionOffView } from './detectionOffView.js';
import {
  DetectionRowReader,
  FLAG_ALERT,
  FLAG_CASING,
  FLAG_DEPTH_TESTED,
  FLAG_HALF_SHAPE,
  FLAG_HAS_CARD,
  FLAG_HIDDEN,
  FLAG_METRIC_DIM,
  FLAG_NOT_TRACKED,
  FLAG_PIP_LOD,
  FLAG_SKIP_LABEL,
  FLAG_TRACKED,
  FLAG_UNCULLED,
  MOTION_STRIDE,
  NUM_BRACKET_ALPHA,
  NUM_FRP,
  NUM_HEADING,
  NUM_INTEREST,
  NUM_MAGNITUDE,
  NUM_SALIENCE,
  NUM_STRIDE,
  OUT_HALF_HEIGHT,
  OUT_HALF_WIDTH,
  PARAM_HORIZON_COUNTS,
  PARAM_HORIZON_CULLS,
  PARAM_HORIZON_LIFT_M,
  PARAM_TAKE_FIRST,
  DetectionColumns,
  PackedDetectionColumns,
  SIZE_FIXED,
  SIZE_STRIDE,
} from './detectionSource.js';
import {
  PHASE_COLLECT,
  PHASE_LABELS,
  PHASE_PAINT,
  PHASE_SOLVE,
  PHASE_SWEEP,
  phaseBegin,
  phaseEnd,
} from './detectionPhases.js';
import {
  SPOTLIGHT_MATCH_COLOR_CSS,
  getSpotlightMode,
  getSpotlightRevision,
  hasLayerSpotlight,
  isSpotlightActive,
  isSpotlightReconciledHiddenAt,
  isSpotlightReconciledMatch,
  isSpotlightReconciledMatchAt,
  subscribeSpotlight,
} from './spotlight.js';
import {
  AIRCRAFT_BRACKET_ALPHA_FLOOR,
  ALLOCATION_ELASTIC,
  ALLOCATION_WEIGHTED,
  BRACKET_ALPHA_STEPS,
  aircraftBracketAlphaFloor,
  apertureFloorsSuspended,
  boxBudgetFor,
  bracketAlphaBand,
  canonicalizeDensity,
  deepSpaceSurfaceFactor,
  defaultDensityForProfile,
  detectionBracketAlphaAt,
  detectionHorizontalSector,
  flightBracketAlphaScale,
  flightCalloutCapFor,
  isSubordinatedFlightLayer,
  labelBudgetFor,
  layerWeightFor,
  normalizeAllocationStrategy,
  profileForDensity,
  unbudgetedGlyphAlphaFor,
  viewRegimeFor,
  viewportAreaFactor,
  viewScaleForAltitude,
  wideMapLabelOutsideFloor,
} from './detectionPolicy.js';
import { detectionBracketOpacity } from './detectionPresentation.js';
import {
  flightSubordinationStrength,
  hasActiveStaticLayer,
} from './staticLayerPresence.js';
import { SurfaceOcclusion } from './detectionOcclusion.js';
import { DetectionBracketGroups } from './detectionBracketGroups.js';
import {
  DetectionSolveInput,
  DetectionSolveOutput,
  MOTION_FAST,
  MOTION_MOVING,
  MOTION_REST,
  OP_KEEP,
  P_ALL_GLYPHS,
  P_ALLOCATION,
  P_ALTITUDE,
  P_BOX_BUDGET,
  P_DENSITY,
  P_FLOW,
  P_HEIGHT,
  P_KEYHOLE_RADIUS,
  P_KEYHOLE_X,
  P_KEYHOLE_Y,
  P_LABEL_BUDGET,
  P_LABEL_OUTSIDE_FLOOR,
  P_LABELS_HELD,
  P_LAST_BOX_BUDGET,
  P_LAST_LABEL_BUDGET,
  P_LAST_SOLVE_ALTITUDE,
  P_LAST_SOLVE_AT,
  P_METERS_PER_PX,
  P_MOTION,
  P_NOW,
  P_ORBITAL,
  P_OUTSIDE_OPACITY,
  P_PROTECTED,
  P_SENSOR_TUBE,
  P_SETTLE_RAMP,
  P_TELEPORTED,
  P_VIEW_REGIME,
  P_WIDTH,
  P_WORLD_LEVEL,
  P_ZOOMING,
  RELEASE_REASONS,
  ROW_CELL_HELD,
  ROW_HOLDS_LABEL,
  ROW_LABEL_ELIGIBLE,
  ROW_OUT_OF_ADMISSION,
  ROW_RENDER_LABEL,
  ROW_SELECTED_LABEL,
  allocationCode,
  packBoxState,
  solveDetection,
} from './detectionSolve.js';
import { VIEW_BAND_IDS } from './viewBands.js';
import {
  TUBE_ANCHOR_CULL_RADIUS,
  TUBE_OVERLAY_CLIP_RADIUS,
  createSensorOptics,
  insideAperture,
  warpScenePixel,
} from '../styles/sensorWarp.js';
import { toLonLatH } from '../geo/ellipsoid.js';
import { hypot2, Rect, Vec3 } from '../geo/vector.js';
import { inputFor } from '../input/dispatcher.js';
import {
  registerClickClaim,
  unregisterClickClaim,
  clickCard,
} from './pickRegistry.js';
import { isTrackingSelectionGesture } from './trackingClickGesture.js';
import { findCamera, rendererOf } from '../render/rendererOf.js';
import {
  cyberSonarFrameDelay,
  readCyberSonarSettings,
  isCyberContactSonarActive as isCyberSonarActive,
  isCyberContactThemeActive as isCyberMapThemeActive,
} from '../cyberSonar.js';
import {
  CyberSonarSample,
  cyberSonarAt,
  cyberSonarLabel,
  cyberSonarSampleInto,
} from '../cyberSonarSample.js';
import {
  awarenessEchoActive,
  awarenessEchoBracket,
  awarenessEchoColor,
  getAwarenessEchoField,
} from '../awarenessEcho.js';

// Scratch points and counts written per object or per frame are instances of
// classes of their own: every `{x, y}` (or `{x, y, z}`) literal in the page
// shares one hidden shape whose fields hold their numbers boxed, so each
// write to one would allocate a new heap number.

/** A screen point, CSS pixels. */
class ScreenPoint {
  constructor() {
    this.x = 0;
    this.y = 0;
  }
}

/** A frame's aircraft brackets by sector. */
class BracketSectors {
  constructor() {
    this.left = 0;
    this.front = 0;
    this.right = 0;
  }
}

/** A frame's brackets by opacity. */
class BracketOpacityCounts {
  constructor() {
    this.full = 0;
    this.partial = 0;
    this.hidden = 0;
  }
}

/**
 * @module detection
 * @description Universal Detection Overlay — renders styled screen-space bounding boxes
 * over tracked objects (vehicles, flights, satellites) through the shared world-overlay
 * host. Supports five-stop density-derived profiles:
 *
 *   - OFF      — overlay disabled, canvas hidden
 *   - SPARSE   — stable minimum label cohort at 0/25
 *   - BALANCED — stable mixed-layer label cohort at 50
 *   - DENSE    — broad stable mixed-layer label cohort at 75/100
 *
 * Theming is driven by THEME_MAP presets (retro, surveillance, thermal, default).
 * Density tuning and suspension allow external callers (scene transitions, UI)
 * to throttle or pause rendering without tearing down the overlay.
 */

/** @constant {number} MODE_OFF - Detection disabled */
const MODE_OFF = 0;
/** @constant {number} MODE_SPARSE - Curated sparse sampling mode */
const MODE_SPARSE = 1;
/** @constant {number} MODE_BALANCED - Balanced mixed-layer mode */
const MODE_BALANCED = 2;
/** @constant {number} MODE_DENSE - Broad dense mode (legacy Panoptic) */
const MODE_DENSE = 3;
/** @constant {string[]} MODE_LABELS - Human-readable labels indexed by mode value */
const MODE_LABELS = ['OFF', 'SPARSE', 'BALANCED', 'DENSE'];

/** @constant {Object<string,string>} LEGACY_MODE_ALIAS - Maps deprecated mode names to current labels */
const LEGACY_MODE_ALIAS = {
  SURVEY: 'SPARSE',
  GOD: 'DENSE',
  PANOPTIC: 'DENSE',
  NORMAL: 'BALANCED',
  ON: 'DENSE',
};

/**
 * @constant {Object<string, {line: string, label: string, labelBg: string, glow: string, blend: string, filter: string, scanline: number}>}
 * THEME_MAP - Visual theme presets controlling box stroke color, label styling,
 * glow intensity, CSS blend mode, filter chain, and scanline overlay opacity.
 */
const THEME_MAP = DETECTION_THEME_MAP;

/** Solve cadence at rest; accepted identities still reproject every frame. */
const LABEL_SOLVE_INTERVAL_MS = 125;
/** Calm moving solve cadence (~15 Hz) so incoming brackets lock without 20 Hz label thrash. */
const MOVING_SOLVE_INTERVAL_MS = 65;
/** Quantized alpha steps for ambient brackets (matches BRACKET_ALPHA_STEPS = 16 with pooled band arrays). */
const AMBIENT_BRACKET_ALPHA_STEPS = BRACKET_ALPHA_STEPS;
/** Own-card opacity that fully hides a callout; below it the callout fades in. */
const CARD_ALPHA_HIDING_CALLOUT = 0.2;
/** Finer bands for Global Context echo brackets, whose fade is animated. */
const ECHO_ALPHA_STEPS = 8;
/** Bracket geometry codes stored in zero-allocation typed sweep arrays. */
const BRACKET_SHAPE_CORNER = 0;
const BRACKET_SHAPE_TRANSIT = 1;
const BRACKET_SHAPE_HALF = 2;
const BRACKET_SHAPE_FRAME = 3;
/** Explicit 3D altitude strata for back-to-front Z-layering & orbital fly-over compositing. */
const STRATUM_SURFACE = 0;
const STRATUM_MARITIME = 1;
const STRATUM_AIR = 2;
const STRATUM_ORBITAL = 3;
const STRATUM_HERO = 4;
/** Box hysteresis timings: crisp 90 ms optical lock-in, calm fade-out, rest-only competition cooldown. */
const BOX_FADE_IN_MS = 90;
const BOX_FADE_OUT_MS = 220;
const BOX_LOST_FADE_MS = 120;
const BOX_COOLDOWN_MS = 1200;
/** Continuous clearance required before fading a released plate back in. */
const CALLOUT_CLEAR_DWELL_MS = 180;
const MOVING_COLLISION_HOLD_MS = 1500;
// Finish before the lost bracket's last opacity band rounds down to zero.
const CALLOUT_EXIT_MS = 100;
const CALLOUT_REENTRY_HOLD_MS = 2000;
/** Minimum opacity of the bracket attached to a readable label. */
const CALLOUT_BRACKET_FLOOR = 0.55;
/** Camera motion damping constants with explicit enter/exit hysteresis. */
const MOTION_EMA_TAU_MS = 90;
const MOTION_MOVING_ENTER_PX_S = 12;
const MOTION_MOVING_EXIT_PX_S = 4;
const MOTION_REST_SETTLE_MS = 220;
const MOTION_FAST_ENTER_PX_S = 750;
const MOTION_FAST_EXIT_PX_S = 450;
const MOTION_SETTLE_STAGGER_STEP_MS = 8;
const MOTION_SETTLE_STAGGER_CAP_MS = 220;
const MOTION_SETTLE_RAMP_MS = 160;
const NEIGHBOR_FAN_RADIUS_PX = 96;
// Cardinal 4-side unit vectors: TOP, BOTTOM, RIGHT, LEFT (TOP aligns with clicked cards).
const CARDINAL_UX = [0, 0, 1, -1];
const CARDINAL_UY = [-1, 1, 0, 0];
const CARDINAL_TIE_PENALTY = [0, 0.06, 0.12, 0.16];
// Ground-resolution AR Shelf (>= 100 m/px) -> Cockpit Glass (<= 20 m/px) log bounds.
const GLASS_WIDE_LOG_MPP = Math.log10(100);
const GLASS_CLOSE_LOG_MPP = Math.log10(20);
const GLASS_MPP_LOG_SPAN = GLASS_WIDE_LOG_MPP - GLASS_CLOSE_LOG_MPP;
/** Fallback AIR icon curve (matches airliner class curve when a source omits bracketHalfWidth). */
const AIR_FALLBACK_CURVE = Object.freeze({
  near: 1000,
  nearValue: 1.7,
  far: 8_000_000,
  farValue: 0.5,
});
/** Its near and far distances, as numbers of their own. */
const AIR_FALLBACK_NEAR = AIR_FALLBACK_CURVE.near;
const AIR_FALLBACK_FAR = AIR_FALLBACK_CURVE.far;
/** 4-bit reversal table for centre-out angular spreading (0°, 180°, 90°, 270°, …). */
/** Stable per-layer candidate safety cap; independent of density and camera bearing. */
const LAYER_CANDIDATE_CAP = 2600;
/**
 * Layers asked for every contact they draw, never a sample. Their feeds run to
 * tens of thousands worldwide (vessels up to 50,000), and a layer samples its
 * whole list before looking at what is in view, so under the cap only one
 * contact in many on screen got a bracket, and rarely the selected one.
 */
const UNCAPPED_CANDIDATE_LAYERS = new Set([
  'flights',
  'military',
  'ais-live-vessels',
  'satellites',
]);

/** @constant {string} FONT - Monospace font used for callsign/overlay text. */
const FONT = DETECTION_STYLE.font;
/** @constant {string} MICRO_FONT - Slightly smaller font for the dim altitude micro-field. */
const MICRO_FONT = DETECTION_STYLE.microFont;
/** Billboard scale-by-distance curve (mirrors the flight billboards' NearFarScalar) — grows the AIR reticle with the plane as you zoom in. */
const BILL_NEAR = 1000;
const BILL_NEAR_SCALE = 3.0;
const BILL_FAR = 8000000;
const BILL_FAR_SCALE = 0.5;
/**
 * Query-string gate for the detection mode banner, mirroring `trafficDebug` in
 * `traffic.js` — the app's existing convention for a developer-only affordance.
 *
 * The banner ("DENSE VIS:15 SRC:1036 DENS:100% ELASTIC 0.4ms") is engine
 * telemetry, but it painted for every user: CRT/NVG/FLIR auto-enable detection,
 * so an orange debug readout was the first thing a visitor saw, colliding with
 * the cockpit callsign block. It is kept — the same numbers also ship
 * programmatically via `getDetectionDiagnostics()` — but now defaults OFF and
 * paints only under `?detectDebug=1`.
 *
 * Deliberately NOT also gated on `import.meta.env.DEV`, unlike `trafficDebug`:
 * that gate exists there so Vite can strip per-road timing instrumentation from
 * production builds. This banner installs no machinery, and being able to read
 * detection telemetry against a production build is the point of keeping it.
 *
 * @param {string} search A `location.search` string.
 * @returns {boolean}
 */
export function detectionDebugRequested(search) {
  try {
    return new URLSearchParams(String(search ?? '')).get('detectDebug') === '1';
  } catch {
    return false;
  }
}

/** Resolved once per `initDetection` — never re-read per frame. */
let _debugBanner = false;

/** @constant {number} FADE_MS - Duration of the subtle fade-in when detection (re)activates.
 *  Shared with the render-demand policy, which owes the scene a frame for exactly
 *  as long as this window is open (`detectionRenderDemand.js`). */
const FADE_MS = DETECTION_ENABLE_FADE_MS;
/** @constant {number} GLOW_PX - Soft glow radius, applied once via a CSS drop-shadow (not per-primitive). */
const GLOW_PX = DETECTION_STYLE.glowPx;

/**
 * The clock the render-demand model runs on: monotonic, and the SAME source the
 * world-overlay host samples once per frame into `frame.timestamp`.
 *
 * Detection used to mix this with `Date.now()`, which meant the paint and the
 * "do I need another frame" question could land on different milliseconds inside
 * a single frame and disagree about whether an animation had finished. Every
 * timestamp that feeds a fade — this module's and the label arbiter's — now
 * comes from here or from `frame.timestamp`, which is the same clock.
 * @returns {number}
 */
function _nowMs() {
  return globalThis.performance?.now?.() ?? Date.now();
}

/**
 * Count rendered entries that are in their fade-out tail.
 * @param {Array<{selected?: boolean}>} renderEntries - Arbiter render rows.
 * @returns {number} Number of rendered rows no longer selected.
 */
export function countFadingRenderEntries(renderEntries) {
  let count = 0;
  for (let i = 0; i < renderEntries.length; i++) {
    if (!renderEntries[i].selected) count++;
  }
  return count;
}
// ---------------------------------------------------------------------------
// Module-level state — singleton lifecycle tied to the shared overlay host
// ---------------------------------------------------------------------------

/** @type {number} Current mode index into MODE_LABELS */
let _mode = MODE_OFF;
/** @type {HTMLCanvasElement|null} Shared host canvas used for QA diagnostics. */
let _hostCanvas = null;
/** @type {HTMLCanvasElement|null} Host-owned scene-blend isolation surface. */
let _hostSurface = null;
/** @type {CanvasRenderingContext2D|null} Current host-owned paint target. */
let _ctx = null;
/** @type {Array} Registered data layers that may expose detectable objects */
let _layers = [];
/** @type {Array} Explicit layers provided to initDetection() */
let _initLayers = [];
/** @type {Array} Manager/dynamic layers synced via registerDetectionLayers() */
let _managedLayers = [];
/** @type {Set<string>} Layer ids ever reconciled via a manager Map snapshot */
const _everManagedIds = new Set();
/**
 * Layer modules ever reconciled via a manager Map snapshot: held weakly, so
 * a module replaced or taken away (and what its closures hold) goes.
 * @type {WeakSet<object>}
 */
let _everManagedMods = new WeakSet();
/** @type {number} Monotonic frame counter for frame-skip gating and scanline animation */
let _frameCount = 0;
/** @type {number} Wall-clock ms spent in the last _drawOverlay call (used for adaptive throttling) */
let _lastRenderMs = 0;
let _lastPaintMs = 0;
let _lastSolveMs = 0;
let _throttleSkipCount = 0;
let _lastCyberSonarPaintAt = Number.NEGATIVE_INFINITY;
let _cyberSonarRenderTimer = null;
/** @type {Function|null} External callback invoked when the detection mode changes */
let _onModeChange = null;
/** @type {{surface:HTMLCanvasElement|null,setActive:Function,requestPaint:Function,unregister:Function}|null} */
let _hostLane = null;
/**
 * Second host lane for the SAME logical z-slot, targeting the shared
 * normal-blend canvas. Callouts live here so their dark backing plate can
 * actually darken bright ground; brackets, scanlines, the focus ring and the
 * debug banner stay on `_hostLane`'s screen-blended sensor surface, where
 * additive blending is the whole point. See `paintDetectionCallout`.
 * @type {{surface:HTMLCanvasElement|null,setActive:Function,requestPaint:Function,unregister:Function}|null}
 */
let _surfaceBracketLane = null;
let _calloutLane = null;
const _ambientSurfaceBracketPaths = new Map();
const _ambientBracketPaths = new Map();
const _ambientOrbitalPaths = new Map();
const _protectedBracketPaths = new Map();
const _maskClipA = new Float64Array(64);
const _maskClipB = new Float64Array(64);
const _maskUnwarpedX = new Float64Array(16);
const _maskUnwarpedY = new Float64Array(16);
const _maskScreenX = new Float64Array(256);
const _maskScreenY = new Float64Array(256);
const _maskWarpPt = new ScreenPoint();
const _bandArrayPool = [];
const _bracketGroups = new DetectionBracketGroups();
const GROUP_CLICK_SOURCE = 'detection-bracket-group';
let _offGroupClick = null;

function stopGroupClicks() {
  _offGroupClick?.();
  _offGroupClick = null;
  unregisterClickClaim(GROUP_CLICK_SOURCE);
  _bracketGroups.clear();
}

function bindGroupClicks(viewer, runNavigation) {
  stopGroupClicks();
  if (!runNavigation) return;
  registerClickClaim(GROUP_CLICK_SOURCE, (event) => {
    if (
      _suspended ||
      _mode === MODE_OFF ||
      !isTrackingSelectionGesture(event.gesture)
    )
      return null;
    const at = event.screenPosition;
    if (!at || !_bracketGroups.badges.length) return null;
    // Past an NVG / FLIR tube's rim nothing is drawn, so nothing is hit.
    const surface = _hostSurface || _hostCanvas;
    const surfaceW = surface?.clientWidth || surface?.width || 0;
    const surfaceH = surface?.clientHeight || surface?.height || 0;
    if (
      _sensor.tube &&
      surfaceW > 0 &&
      !insideAperture(at.x, at.y, surfaceW, surfaceH, TUBE_OVERLAY_CLIP_RADIUS)
    )
      return null;
    const contains = (rect) =>
      at.x >= rect.x &&
      at.x <= rect.x + rect.w &&
      at.y >= rect.y &&
      at.y <= rect.y + rect.h;
    if (_bracketGroups.uiRects.some(contains)) return null;
    for (let i = 0; i < _calloutCount; i++)
      if (_calloutPool[i].paintAlpha > 0.001 && contains(_calloutPool[i]))
        return null;
    for (const c of _bracketGroups.badges) {
      if (Math.abs(c.x - at.x) <= c.hw && Math.abs(c.y - at.y) <= c.hh) {
        return { sourceId: GROUP_CLICK_SOURCE, entryId: c.key };
      }
    }
    return null;
  });
  _offGroupClick = inputFor(viewer).onOverlayClick((event) => {
    const card = clickCard(event);
    if (card?.sourceId !== GROUP_CLICK_SOURCE) return false;
    const cell = _bracketGroups.cells.get(card.entryId);
    const at = cell && toLonLatH(cell.position);
    if (!at) return false;
    const camera = findCamera(viewer);
    const height = Math.max(100, camera.pose().height / 3);
    runNavigation(() =>
      camera.flyTo({ lon: at.lon, lat: at.lat, height }, { durationS: 0.7 }),
    );
    return true;
  });
}
let _bracketPresentationAlpha = 1;
/**
 * The sensor optics of the frame being painted (`styles/sensorWarp.js`, set
 * by the overlay host): contacts are drawn where the lens draws them, and
 * under an NVG / FLIR tube only inside its aperture.
 */
const NO_SENSOR = Object.freeze(createSensorOptics());
let _sensor = NO_SENSOR;
let _paintedSensorK1 = 0;
let _paintedSensorK2 = 0;
let _paintedSensorTube = false;

/** Whether a screen point is drawn: anywhere, or inside a sensor tube. */
function _insideSensorAperture(x, y, width, height) {
  return (
    !_sensor.tube ||
    insideAperture(x, y, width, height, TUBE_ANCHOR_CULL_RADIUS)
  );
}
let _currentGlassWeight = 0;
let _brightBasemapFloor = 0;
const _lastPaintedVP = new Float64Array(16);
let _hasLastPaintedVP = false;

/** Estimate screen-center ground resolution (metres per CSS pixel) from eye height and viewport. */
function _groundMetersPerPx(altitudeM, viewportHeight) {
  if (!Number.isFinite(altitudeM) || !(viewportHeight > 0)) return Number.NaN;
  // Standard 60° vertical FOV (`2 * tan(30°) ≈ 1.1547`), matching nadir 80 km ≈ 100 m/px at 900 px.
  return (Math.max(1, altitudeM) * 1.1547005383792515) / viewportHeight;
}

function _glassWeightForResolution(metersPerPx) {
  let scaleTerm = 0;
  if (Number.isFinite(metersPerPx) && metersPerPx > 0) {
    if (metersPerPx <= 20) scaleTerm = 1;
    else if (metersPerPx < 100) {
      scaleTerm = _clamp(
        (GLASS_WIDE_LOG_MPP - Math.log10(metersPerPx)) / GLASS_MPP_LOG_SPAN,
        0,
        1,
      );
    }
  }
  return scaleTerm > _brightBasemapFloor ? scaleTerm : _brightBasemapFloor;
}

/** Optional basemap hint so bright raster maps (e.g. OSM) hold crisp glass at any zoom. */
export function setDetectionBrightBasemap(bright) {
  _brightBasemapFloor = bright ? 1 : 0;
}

/** Altitude stratum for physically faithful back-to-front Z-layering. */
function _stratumFor(type, isProtected, isEmphasis) {
  if (isProtected || isEmphasis) return STRATUM_HERO;
  if (type === 'SAT') return STRATUM_ORBITAL;
  if (type === 'AIR') return STRATUM_AIR;
  if (type === 'SEA') return STRATUM_MARITIME;
  return STRATUM_SURFACE;
}

function _releaseBandMap(map) {
  map.forEach((bands) => {
    for (let i = 0; i < bands.length; i++) bands[i] = undefined;
    if (_bandArrayPool.length < 64) _bandArrayPool.push(bands);
  });
  map.clear();
}

/** Pooled orbital satellite screen-space records for 3D fly-over compositing. */
let _orbitalScreenX = new Float64Array(64);
let _orbitalScreenY = new Float64Array(64);
let _orbitalScreenR = new Float32Array(64);
let _orbitalScreenCount = 0;
// `_recordOrbitalScreen`'s numbers (x, y, radius), written by its caller
// just before the call: passed as numbers they would be boxed.
const _orbitalArgs = new Float64Array(3);

function _recordOrbitalScreen() {
  const sx = _orbitalArgs[0];
  const sy = _orbitalArgs[1];
  const r = _orbitalArgs[2];
  const idx = _orbitalScreenCount++;
  if (_orbitalScreenX.length < _orbitalScreenCount) {
    let cap = _orbitalScreenX.length * 2;
    while (cap < _orbitalScreenCount) cap *= 2;
    const nx = new Float64Array(cap);
    const ny = new Float64Array(cap);
    const nr = new Float32Array(cap);
    nx.set(_orbitalScreenX);
    ny.set(_orbitalScreenY);
    nr.set(_orbitalScreenR);
    _orbitalScreenX = nx;
    _orbitalScreenY = ny;
    _orbitalScreenR = nr;
  }
  _orbitalScreenX[idx] = sx;
  _orbitalScreenY[idx] = sy;
  _orbitalScreenR[idx] = r;
}

/**
 * Between solves, the satellites' source is collected by its slots (those
 * tracked, boxed or labelled: `_pushOrbitalRows`), and where each of its
 * other satellites lies on the screen is worked out only when the fly-over
 * aperture is to be cut (`_fillOrbitalScreen`): that is all a row of one
 * would have done in the sweep. What the paint was (its view, size,
 * horizon, lens and spotlight) is kept here for it, until it is filled.
 *
 * Nothing but the aperture reads `_orbitalScreen*` between solves, and the
 * callout lane that cuts it paints before the next collection: a paint of
 * the detection lane is skipped (`_shouldPaintDetectionLane`) only with no
 * moving glyph collected or under the sonar, and in neither case is the
 * source read by its slots (`_orbitalSlotsReadable`).
 */
const _orbitalSlots = {
  /** The satellites' source, read by its slots this paint; else null. */
  source: null,
  layerId: '',
  mod: null,
  /** Whether its other satellites are still to be placed. */
  pending: false,
  occluder: null,
  collectOccluder: null,
  camPos: null,
  sensor: NO_SENSOR,
  spotlightActive: false,
  width: 0,
  height: 0,
  vp: new Float64Array(16),
};
/** The source's slots collected as rows this paint: those stamped so. */
let _orbitalRowMarks = new Uint32Array(256);
let _orbitalRowStamp = 0;
/**
 * Where the sweep put each of those rows (x, y, radius), for those it
 * stamped (`_orbitalKeptAt`): the aperture takes them in the source's order
 * with the rest.
 */
let _orbitalKept = new Float64Array(256 * 3);
let _orbitalKeptAt = new Uint32Array(256);
/**
 * Whether the collection, by the satellites' slots, made no row where
 * collecting them all would have made one (`_anyOrbitalRow`): a paint with
 * no rows at all paints otherwise.
 */
let _orbitalRowsElided = false;
/**
 * Whether the last collection left out a contact past the horizon whose
 * source counts it all the same (`PARAM_HORIZON_COUNTS`).
 */
let _farRowsElided = false;

/** Nothing of a paint's satellites' source kept. */
function _releaseOrbitalSlots() {
  _orbitalSlots.source = null;
  _orbitalSlots.mod = null;
  _orbitalSlots.pending = false;
  _orbitalSlots.occluder = null;
  _orbitalSlots.collectOccluder = null;
  _orbitalSlots.camPos = null;
  _orbitalSlots.sensor = NO_SENSOR;
}

/** Pooled live aircraft screen-space records for 3D fly-over compositing over z4/z6 cluster badges. */
let _airScreenX = new Float64Array(128);
let _airScreenY = new Float64Array(128);
let _airScreenR = new Float32Array(128);
let _airScreenCount = 0;
const _airScreenHash = new SpatialHash(64);
const _airRectPool = [];
let _airRectCount = 0;
const _airCheckRect = new Rect();
const _airCheckObj = { position: null };

/**
 * Dedicated viewport-clipped flat buffer of visible aircraft sprite footprints,
 * populated by each solve only, so unselected vessel callouts yield to
 * aircraft without altering flight grouping or allocating spatial-hash cells.
 * Read only by vessel labels on the solve's frame: its placements
 * (`_buildLabelPlacementsInto`), the paint's (`_vesselOverlapsAir` in
 * `rectHardBlocked`) and exit fades'. Every paint empties it, so between
 * solves no aircraft blocks a vessel label: a label shown as of the solve
 * stays until the next one decides again.
 */
let _vesselAirLeft = new Float64Array(128);
let _vesselAirTop = new Float64Array(128);
let _vesselAirRight = new Float64Array(128);
let _vesselAirBottom = new Float64Array(128);
let _vesselAirCount = 0;
const _vesselAirArgs = new Float64Array(6);

function _recordVesselAir() {
  const sx = _vesselAirArgs[0];
  const sy = _vesselAirArgs[1];
  const hw = _vesselAirArgs[2];
  const hh = _vesselAirArgs[3];
  const width = _vesselAirArgs[4];
  const height = _vesselAirArgs[5];
  const left = sx - hw;
  const top = sy - hh;
  const right = sx + hw;
  const bottom = sy + hh;
  if (right <= 0 || bottom <= 0 || left >= width || top >= height) return;
  const cLeft = left < 0 ? 0 : left;
  const cTop = top < 0 ? 0 : top;
  const cRight = right > width ? width : right;
  const cBottom = bottom > height ? height : bottom;
  const idx = _vesselAirCount++;
  if (_vesselAirLeft.length < _vesselAirCount) {
    let cap = _vesselAirLeft.length * 2;
    while (cap < _vesselAirCount) cap *= 2;
    const nl = new Float64Array(cap);
    const nt = new Float64Array(cap);
    const nr = new Float64Array(cap);
    const nb = new Float64Array(cap);
    nl.set(_vesselAirLeft);
    nt.set(_vesselAirTop);
    nr.set(_vesselAirRight);
    nb.set(_vesselAirBottom);
    _vesselAirLeft = nl;
    _vesselAirTop = nt;
    _vesselAirRight = nr;
    _vesselAirBottom = nb;
  }
  _vesselAirLeft[idx] = cLeft;
  _vesselAirTop[idx] = cTop;
  _vesselAirRight[idx] = cRight;
  _vesselAirBottom[idx] = cBottom;
}

function _rectHitsVesselAir(rect, pad) {
  const rLeft = rect.x - pad;
  const rTop = rect.y - pad;
  const rRight = rect.x + rect.w + pad;
  const rBottom = rect.y + rect.h + pad;
  for (let i = 0; i < _vesselAirCount; i++) {
    if (_vesselAirRight[i] <= rLeft || _vesselAirLeft[i] >= rRight) continue;
    if (_vesselAirBottom[i] <= rTop || _vesselAirTop[i] >= rBottom) continue;
    return true;
  }
  return false;
}

/** The aircraft rects one label's sides can touch (`_gatherVesselAirNear`). */
let _vesselAirNear = new Int32Array(128);
let _vesselAirNearCount = 0;

/**
 * Keep the aircraft rects that reach into the box from `left`, `top` to
 * `right`, `bottom` (each side a label tries lies within it): only those
 * can touch one of its sides (`_rectHitsVesselAirNear`).
 */
function _gatherVesselAirNear(left, top, right, bottom) {
  if (_vesselAirNear.length < _vesselAirCount)
    _vesselAirNear = new Int32Array(_vesselAirLeft.length);
  let n = 0;
  for (let i = 0; i < _vesselAirCount; i++) {
    if (_vesselAirRight[i] <= left || _vesselAirLeft[i] >= right) continue;
    if (_vesselAirBottom[i] <= top || _vesselAirTop[i] >= bottom) continue;
    _vesselAirNear[n++] = i;
  }
  _vesselAirNearCount = n;
}

/** Whether `rect`, padded by `pad`, touches an aircraft rect kept near. */
function _rectHitsVesselAirNear(rect, pad) {
  const rLeft = rect.x - pad;
  const rTop = rect.y - pad;
  const rRight = rect.x + rect.w + pad;
  const rBottom = rect.y + rect.h + pad;
  for (let k = 0; k < _vesselAirNearCount; k++) {
    const i = _vesselAirNear[k];
    if (_vesselAirRight[i] <= rLeft || _vesselAirLeft[i] >= rRight) continue;
    if (_vesselAirBottom[i] <= rTop || _vesselAirTop[i] >= rBottom) continue;
    return true;
  }
  return false;
}

/** Pooled live aircraft refs from the latest solve for 60 fps non-solve reprojection. */
const _airCacheLayerIds = [];
const _airCacheSourceIds = [];
const _airCachePositions = [];
// A source row's columns and slot, read where the row is when the cache is.
const _airCacheCols = [];
const _airCacheSlots = [];
// And the layer module it was collected from (`_rowMod`).
const _airCacheMods = [];
// The cache's runs of one layer module, as the rows' (`_spanIds`).
const _airSpanIds = [];
const _airSpanMods = [];
let _airSpanEnds = new Int32Array(32);
let _airSpanCount = 0;
// And its slot's generation then (`DetectionColumns.gen`): a slot let go and
// taken again since, by any id, is passed over until the next solve.
let _airCacheGens = new Uint32Array(128);
/** Where a cached source row is, read. */
const _airCacheXYZ = new Float64Array(3);
const _airCachePos = new Vec3();
let _airCacheRadii = new Float32Array(128);
let _airCacheCount = 0;

// `_recordAirScreen`'s numbers (x, y, radius), written by its caller just
// before the call: passed as numbers they would be boxed.
const _airArgs = new Float64Array(3);

function _recordAirScreen() {
  const sx = _airArgs[0];
  const sy = _airArgs[1];
  const r = _airArgs[2];
  const idx = _airScreenCount++;
  if (_airScreenX.length < _airScreenCount) {
    let cap = _airScreenX.length * 2;
    while (cap < _airScreenCount) cap *= 2;
    const nx = new Float64Array(cap);
    const ny = new Float64Array(cap);
    const nr = new Float32Array(cap);
    nx.set(_airScreenX);
    ny.set(_airScreenY);
    nr.set(_airScreenR);
    _airScreenX = nx;
    _airScreenY = ny;
    _airScreenR = nr;
  }
  _airScreenX[idx] = sx;
  _airScreenY[idx] = sy;
  _airScreenR[idx] = r;
  const rIdx = _airRectCount++;
  let rect = _airRectPool[rIdx];
  if (!rect) {
    rect = new Rect();
    _airRectPool[rIdx] = rect;
  }
  rect.x = sx - r;
  rect.y = sy - r;
  rect.w = r * 2;
  rect.h = r * 2;
  _airScreenHash.add(rect);
}

// `_recordAirCache`'s radius, written by its caller just before the call:
// passed as a number it would be boxed.
const _airCacheArgs = new Float64Array(1);

/**
 * `_recordAirCache` of row `row`: a packed object's position, or its slot.
 */
function _recordAirCacheRow(layerId, sourceId, cols, slot, row) {
  if (cols.packed)
    _recordAirCache(layerId, sourceId, cols.records[slot].position);
  else {
    _recordAirCache(layerId, sourceId, null);
    _airCacheCols[_airCacheCount - 1] = cols;
    _airCacheSlots[_airCacheCount - 1] = slot;
    _airCacheGens[_airCacheCount - 1] = cols.gen[slot];
  }
  const mod = _rowMod[row];
  _airCacheMods[_airCacheCount - 1] = mod;
  if (
    _airSpanCount === 0 ||
    _airSpanIds[_airSpanCount - 1] !== layerId ||
    _airSpanMods[_airSpanCount - 1] !== mod
  ) {
    if (_airSpanCount >= _airSpanEnds.length) {
      const ends = new Int32Array(_airSpanEnds.length * 2);
      ends.set(_airSpanEnds);
      _airSpanEnds = ends;
    }
    _airSpanIds[_airSpanCount] = layerId;
    _airSpanMods[_airSpanCount] = mod;
    _airSpanCount++;
  }
  _airSpanEnds[_airSpanCount - 1] = _airCacheCount;
}

function _recordAirCache(layerId, sourceId, pos) {
  const r = _airCacheArgs[0];
  const idx = _airCacheCount++;
  if (_airCacheRadii.length < _airCacheCount) {
    let cap = _airCacheRadii.length * 2;
    while (cap < _airCacheCount) cap *= 2;
    const nr = new Float32Array(cap);
    nr.set(_airCacheRadii);
    _airCacheRadii = nr;
    const ng = new Uint32Array(cap);
    ng.set(_airCacheGens);
    _airCacheGens = ng;
  }
  _airCacheLayerIds[idx] = layerId;
  _airCacheSourceIds[idx] = sourceId;
  _airCachePositions[idx] = pos;
  _airCacheCols[idx] = null;
  _airCacheMods[idx] = null;
  _airCacheRadii[idx] = r;
}

function _overlapsAirBadge(cx, cy, hw, hh) {
  if (_airScreenCount === 0) return false;
  _airCheckRect.x = cx - hw;
  _airCheckRect.y = cy - hh;
  _airCheckRect.w = hw * 2;
  _airCheckRect.h = hh * 2;
  return _airScreenHash.collides(_airCheckRect, 2);
}

// Keep the last painted geometry and fade clock by identity, independent of
// which contacts the current solve or paint-only query happened to collect.
const _paintedCallouts = new Map();
let _calloutPaintOrder = 0;
const _priorLabelKeys = new Set();
const _releasePaths = new Map();
const _recentReleases = [];
const _releaseCounts = {
  panel: 0,
  edge: 0,
  budget: 0,
  collision: 0,
  outranked: 0,
  layerQuota: 0,
  stale: 0,
  'hidden-at-paint': 0,
};

// Preserve the cumulative, stage-specific trace alongside the read-and-reset
// count of distinct label losses.
const _evictions = [];
const _evictionCounts = { ..._releaseCounts };

function markRelease(key, reason, path = 'label-solve', x, y) {
  if (_priorLabelKeys.has(key) || _paintedCallouts.has(key))
    _releasePaths.set(key, { reason, path, x, y });
}

function recordRelease(key, fallback, stage = 'paint') {
  const row = _paintedCallouts.get(key);
  const candidate = _candidateCache.get(key);
  const cause = _releasePaths.get(key);
  const reason = cause?.reason ?? fallback;
  if (stage === 'selection') _evictionCounts[reason]++;
  if (_evictions.length === 128) _evictions.shift();
  _evictions.push({
    key,
    label: row?.primary ?? candidate?.primary ?? '',
    stage,
    reason,
    path: cause?.path ?? (reason === 'stale' ? 'source-missing' : stage),
    atMs: _nowMs(),
    frame: _paintFrameStamp,
  });
  if (row?.releaseRecorded) return;
  _releaseCounts[reason]++;
  if (_recentReleases.length === 20) _recentReleases.shift();
  _recentReleases.push({
    sourceId: row?.sourceId ?? candidate?.sourceId,
    reason,
    x: cause?.x ?? candidate?.screenX ?? row?.anchorX,
    y: cause?.y ?? candidate?.screenY ?? row?.anchorY,
  });
  if (row) row.releaseRecorded = true;
}

/** Last known protected bracket + ambient callout rect lookup for Native Selected Card alignment. */
const _protectedBracketByEntity = new Map();
const _lastCalloutRectByEntity = new Map();
let _activeTrackedBracket = null;
export function lookupDetectionBracketForEntity(sourceId, entryId, out) {
  const key = _detectionKey(sourceId, entryId);
  let br = _protectedBracketByEntity.get(key) || null;
  let callout = _lastCalloutRectByEntity.get(key) || null;
  // Singleton tracked readout (`sourceId === 'tracked'`) shares its target with
  // whichever layer painted the active protected bracket (flights, military, satellites).
  if (!br && sourceId === 'tracked' && _activeTrackedBracket) {
    br = _activeTrackedBracket;
    if (!callout) {
      callout =
        _lastCalloutRectByEntity.get(_detectionKey(br.layerId, br.sourceId)) ||
        null;
    }
  }
  if (!br && !callout) return false;
  if (out) {
    out.halfW = br ? br.halfW : 0;
    out.halfH = br ? br.halfH : 0;
    out.sx = br ? br.sx : 0;
    out.sy = br ? br.sy : 0;
    out.hasBracket = !!br;
    out.side = callout ? callout.side : '';
    out.calloutX = callout ? callout.x : 0;
    out.calloutY = callout ? callout.y : 0;
    out.calloutW = callout ? callout.w : 0;
    out.calloutH = callout ? callout.h : 0;
    out.hasCallout = !!callout;
    if (out.rect) {
      if (callout) {
        out.rect.x = callout.x;
        out.rect.y = callout.y;
        out.rect.w = callout.w;
        out.rect.h = callout.h;
      } else {
        out.rect.x = 0;
        out.rect.y = 0;
        out.rect.w = 0;
        out.rect.h = 0;
      }
    }
  }
  return true;
}
const _primaryColorCache = new Map();
function _primaryColorFor(accent) {
  let tinted = _primaryColorCache.get(accent);
  if (tinted === undefined) {
    tinted = mixColorTowardWhite(accent, 0.28);
    _primaryColorCache.set(accent, tinted);
  }
  return tinted;
}
const _badgeTextColorCache = new Map();
function _badgeTextColorFor(accent) {
  let tinted = _badgeTextColorCache.get(accent);
  if (tinted === undefined) {
    tinted = mixColorTowardWhite(accent, 0.48);
    _badgeTextColorCache.set(accent, tinted);
  }
  return tinted;
}

function _rectOverlapsPrevBadges(rect, pad = 2) {
  const prevBadges = _bracketGroups.prevBadges;
  const count = _bracketGroups.prevBadgeCount;
  for (let i = 0; i < count; i++) {
    const b = prevBadges[i];
    if (
      rect.x - pad < b.x + b.w &&
      rect.x + rect.w + pad > b.x &&
      rect.y - pad < b.y + b.h &&
      rect.y + rect.h + pad > b.y
    ) {
      return true;
    }
  }
  return false;
}

function _rectOverlapsActiveBadges(rect, pad = 2) {
  const badges = _bracketGroups.badges;
  for (let i = 0; i < badges.length; i++) {
    const b = badges[i];
    const bx = b.x - b.hw - pad;
    const by = b.y - b.hh - pad;
    const bw = (b.hw + pad) * 2;
    const bh = (b.hh + pad) * 2;
    if (
      rect.x < bx + bw &&
      rect.x + rect.w > bx &&
      rect.y < by + bh &&
      rect.y + rect.h > by
    ) {
      return true;
    }
  }
  return false;
}
/**
 * Callouts solved by the sensor lane this frame, replayed by the callout lane.
 * The array holds the current paint order of identity-owned rows, with
 * `_calloutCount` as its live length. Retaining the previous frame's
 * rows is deliberate: `_shouldPaintDetectionLane` can skip the sensor lane
 * under load while the host clears the shared canvas every frame, so replaying
 * the last solve is what keeps plates from strobing against persistent
 * brackets.
 * @type {Array<Object>}
 */
const _calloutPool = [];
let _calloutCount = 0;
/** Cached per-theme plate fills, resolved on style change (never per label). */
let _platePaint = DETECTION_THEME_MAP._default.calloutPlate;
let _platePaintSpace = DETECTION_THEME_MAP._default.calloutPlateSpace;
/** @type {Object} Active theme palette from THEME_MAP */
let _theme = THEME_MAP._default;
/** @type {string} Name of the active theme */
let _themeName = 'normal';
/** @type {number} Canonical density stop (0, 25, 50, 75, or 100). */
let _densityPct = 50;
/** @type {'ELASTIC'|'WEIGHTED'} Active layer-capacity splitter. */
let _allocationStrategy = ALLOCATION_WEIGHTED;
/** @type {number} Last enabled profile, restored by the Off/On toggle. */
let _lastNonOffMode = MODE_BALANCED;
/** @type {LabelArbiter} Shared stable callout selector. */
const _labelArbiter = new LabelArbiter();
/**
 * A probe that tests nothing: a renderer without an occlusion probe of its
 * own draws every depth-tested contact's bracket and callout.
 */
const NO_OCCLUSION_PROBE = Object.freeze({
  mode: 'off',
  maxPerFrame: 0,
  lastFrameMs: 0,
  lastFrameTests: 0,
  beginFrame() {},
  add: () => false,
  endFrame() {},
  reset() {},
  destroy() {},
});
/**
 * Hides the bracket and callout of a depth-tested contact (a street vehicle)
 * that the scene drew something in front of. `_occlusionProbe` asks the GPU
 * about each such contact without waiting for the answer (the renderer's
 * `query.occlusionTest()`, where it has the `occlusionTest` capability);
 * `_surfaceOcclusion` remembers the answers and decides, every frame, who is
 * drawn.
 */
let _occlusionProbe = NO_OCCLUSION_PROBE;
const _surfaceOcclusion = new SurfaceOcclusion(_occlusionProbe);

/** Use the occlusion probe of `viewer`'s renderer, or none. */
function _useOcclusionProbe(viewer) {
  _occlusionProbe.destroy();
  const renderer = rendererOf(viewer);
  _occlusionProbe =
    (renderer?.capabilities?.has('occlusionTest') &&
      renderer.query.occlusionTest?.()) ||
    NO_OCCLUSION_PROBE;
  _surfaceOcclusion.clear();
  _surfaceOcclusion.probe = _occlusionProbe;
}
/**
 * Keys of callouts the label arbiter still holds for contacts last seen
 * hidden. A key stays here until its contact is seen drawn again or the
 * arbiter lets the callout go, so the callout cannot come back at its old
 * place just because its contact has since left the view.
 */
const _surfaceSuppressedKeys = new Set();
// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------
// A paint's candidates, collected as rows: each the columns it is read from
// (a layer's detection source, `getDetectionSource()`, or the columns
// detection packs a layer's objects into, `PackedDetectionColumns`), its
// slot there, and its layer, in collection order. Refilled by
// `_collectDetectableObjects` and `_collectNonSolveDetectableObjects`.
const _rowCols = [];
const _rowLayer = [];
/**
 * Each row's layer module (a registered entry's `_module`, else the entry):
 * a layer replaced by another module under its id is told apart by it.
 */
const _rowMod = [];
/**
 * The module of the layer a collection is collecting (`_rowMod`). A
 * collection that threw part way leaves it set: what lets go of the rows
 * lets go of it too (`_releaseRows`, `_dropOffLayers`).
 */
let _collectingMod = null;
/**
 * The rows' runs, one a layer collected (rows are collected a layer at a
 * time): its id, its module and the row after its last, so a layer
 * switched off is found by its run, not row by row.
 */
const _spanIds = [];
const _spanMods = [];
let _spanEnds = new Int32Array(32);
let _spanCount = 0;
let _rowSlot = new Int32Array(256);
/**
 * Each row's slot generation when it was collected (`DetectionColumns.gen`):
 * a paint that reads the collection again passes over a row whose slot was
 * let go or taken by another contact since.
 */
let _rowGen = new Uint32Array(256);
/** A source row's position, read where it was collected (x, y, z a row). */
let _rowXYZ = new Float64Array(256 * 3);
/**
 * Each row's detection pass (`_detectionPass`) whose collection found it on
 * this side of the horizon by the pass's numbers (`_rowHorizonHides`) at its
 * own point, unlifted, against `_seenAboveOf`: that pass's first horizon test
 * of it (`_rowAboveHorizon`) is the same test, and passes. 0 for none.
 */
let _rowSeenAbove = new Float64Array(256);
/** The occluder the collection tested the rows `_rowSeenAbove` marks by. */
let _seenAboveOf = null;
/** Whether the last `_slotPastHorizon` kept its slot by that test. */
let _slotSeenAbove = false;
let _rowCount = 0;
/** The horizon a paint's collection leaves contacts out past, or null. */
let _collectOccluder = null;
const _collectPos = new Vec3();
/**
 * Each layer's packed columns, kept between paints, by its module (two
 * layers under one id each pack into their own).
 */
const _packedByMod = new Map();
/** Reads a source's slots: where each is, and its bracket. */
const _rowReader = new DetectionRowReader();
/** The viewer detection paints over (the camera icons are sized against). */
let _viewer = null;
/** A row's point as an object, where a test takes one. */
const _candPos = new Vec3();

function _pushRow(cols, slot, layerId) {
  if (_rowCount >= _rowSlot.length) {
    const next = new Int32Array(_rowSlot.length * 2);
    next.set(_rowSlot);
    _rowSlot = next;
    const gen = new Uint32Array(_rowSlot.length);
    gen.set(_rowGen);
    _rowGen = gen;
    const xyz = new Float64Array(_rowSlot.length * 3);
    xyz.set(_rowXYZ);
    _rowXYZ = xyz;
    const seen = new Float64Array(_rowSlot.length);
    seen.set(_rowSeenAbove);
    _rowSeenAbove = seen;
  }
  _rowCols[_rowCount] = cols;
  _rowLayer[_rowCount] = layerId;
  _rowMod[_rowCount] = _collectingMod;
  if (
    _spanCount === 0 ||
    _spanIds[_spanCount - 1] !== layerId ||
    _spanMods[_spanCount - 1] !== _collectingMod
  ) {
    if (_spanCount >= _spanEnds.length) {
      const ends = new Int32Array(_spanEnds.length * 2);
      ends.set(_spanEnds);
      _spanEnds = ends;
    }
    _spanIds[_spanCount] = layerId;
    _spanMods[_spanCount] = _collectingMod;
    _spanCount++;
  }
  _spanEnds[_spanCount - 1] = _rowCount + 1;
  _rowSlot[_rowCount] = slot;
  _rowGen[_rowCount] = cols.gen[slot];
  _rowSeenAbove[_rowCount] = 0;
  _rowCount++;
}

/**
 * Rows a collection began over and has not yet cleared past its own count
 * (`_beginRows`, `_endRows`): their columns, layers and modules still held.
 */
let _rowsHeld = 0;

/** Let go of the rows' columns and objects (the slots emptied, not cut). */
function _releaseRows() {
  _rowsHeld = Math.max(_rowsHeld, _rowCount);
  _clearRowsFrom(0);
  _beginRowsKept();
  _collectingMod = null;
}

/** Empty the rows' slots from `from` up to the last held. */
function _clearRowsFrom(from) {
  for (let i = from; i < _rowsHeld; i++) {
    _rowCols[i] = undefined;
    _rowLayer[i] = undefined;
    _rowMod[i] = undefined;
  }
  _rowsHeld = from;
}

/**
 * Begin a collection over the last one's rows: they are written again in
 * place, and those past the new count emptied when it ends (`_endRows`),
 * rather than each emptied first and then written.
 */
function _beginRows() {
  _rowsHeld = Math.max(_rowsHeld, _rowCount);
  _beginRowsKept();
}

/** A collection's end: the rows past its count emptied. */
function _endRows() {
  if (_rowsHeld > _rowCount) _clearRowsFrom(_rowCount);
  else _rowsHeld = _rowCount;
}

function _beginRowsKept() {
  _rowCount = 0;
  _farRowsElided = false;
  for (let s = 0; s < _spanCount; s++) {
    _spanIds[s] = undefined;
    _spanMods[s] = undefined;
  }
  _spanCount = 0;
  // The ranges of the last collection too: a collection that makes none
  // (`_collectNonSolveDetectableObjects`) would leave them holding the
  // layers and columns of the one before.
  for (let r = 0; r < _collectedRanges.length; r++) {
    const range = _collectedRanges[r];
    range.layer = null;
    range.cols = null;
    range.query = null;
  }
  for (const packed of _packedByMod.values()) {
    packed.begin();
    packed.trim();
  }
}

/**
 * The columns an off layer's kept rows are pointed at: none of its slots
 * holds a contact. A paint that reads the last collection again passes over
 * an off layer's rows before it reads them (`_collectedRanges`).
 */
const _OFF_COLUMNS = new DetectionColumns();
/** The layer an off layer's kept range is given: switched off. */
const _OFF_LAYER = Object.freeze({
  id: undefined,
  _record: Object.freeze({ enabled: false }),
});

/**
 * Whether `layerId` is registered and not switched off: given `mod`, that
 * module under it (one replaced by another under its id is not; two layers
 * on under one id are each judged by their own), else its first.
 */
function _layerOn(layerId, mod = undefined) {
  for (let l = 0; l < _layers.length; l++) {
    const layer = _layers[l];
    if (layer.id !== layerId) continue;
    if (mod !== undefined && (layer._module ?? layer) !== mod) continue;
    return layer._record?.enabled !== false;
  }
  return false;
}

/** The empty air cache: its last solve's columns and positions let go. */
function _clearAirCache() {
  for (let i = 0; i < _airCacheCount; i++) {
    _airCachePositions[i] = null;
    _airCacheCols[i] = null;
    _airCacheMods[i] = null;
  }
  _airCacheCount = 0;
  for (let s = 0; s < _airSpanCount; s++) {
    _airSpanIds[s] = undefined;
    _airSpanMods[s] = undefined;
  }
  _airSpanCount = 0;
}

/**
 * Let go at once of what the last collection kept of a layer switched off,
 * no longer registered or replaced by another module under its id: its
 * rows (pointed at `_OFF_COLUMNS`), its range, its cached aircraft and its
 * packed objects (the columns themselves dropped once it is gone). A paint
 * passes over such a layer's rows, so nothing drawn changes; the next
 * collection leaves it out (or collects its new module).
 */
function _dropOffLayers() {
  // Rows a collection that threw left past its count belong to no run:
  // they go now (after a finished collection there are none).
  if (_rowsHeld > _rowCount) _clearRowsFrom(_rowCount);
  // And the module it was reading when it threw (none after one finished).
  _collectingMod = null;
  // The satellites' source a paint kept for the fly-over aperture, let go
  // with its layer: no callout lane paints before the next collection.
  if (
    _orbitalSlots.source !== null &&
    !_layerOn(_orbitalSlots.layerId, _orbitalSlots.mod)
  )
    _releaseOrbitalSlots();
  // The rows, a run (a layer's) at a time: a layer still on costs one
  // lookup, whatever its rows.
  let dropped = false;
  let start = 0;
  for (let s = 0; s < _spanCount; s++) {
    const end = _spanEnds[s];
    const mod = _spanMods[s];
    if (mod === undefined || _layerOn(_spanIds[s], mod ?? undefined)) {
      start = end;
      continue;
    }
    for (let i = start; i < end; i++) {
      const cols = _rowCols[i];
      // A replaced layer's packed objects let go with its rows: its slots
      // only (another layer on under its id may hold the others).
      if (cols.packed) {
        cols.records[_rowSlot[i]] = undefined;
        cols.sourceIds[_rowSlot[i]] = undefined;
      }
      _rowCols[i] = _OFF_COLUMNS;
      _rowMod[i] = undefined;
    }
    _spanMods[s] = undefined;
    dropped = true;
    start = end;
  }
  for (let r = 0; r < _collectedRanges.length; r++) {
    const range = _collectedRanges[r];
    if (range.layer === null || range.layer === _OFF_LAYER) continue;
    if (_layerOn(range.layer.id, range.layer._module ?? range.layer)) continue;
    range.layer = _OFF_LAYER;
    range.cols = _OFF_COLUMNS;
    dropped = true;
  }
  // The cached aircraft, likewise a run at a time.
  start = 0;
  for (let s = 0; s < _airSpanCount; s++) {
    const end = _airSpanEnds[s];
    const mod = _airSpanMods[s];
    if (mod === undefined || _layerOn(_airSpanIds[s], mod ?? undefined)) {
      start = end;
      continue;
    }
    for (let i = start; i < end; i++) {
      _airCachePositions[i] = null;
      _airCacheCols[i] = null;
      _airCacheMods[i] = null;
    }
    _airSpanMods[s] = undefined;
    dropped = true;
    start = end;
  }
  for (const [mod, packed] of _packedByMod) {
    const layer = _layerOfMod(mod);
    if (layer !== null && layer._record?.enabled !== false) continue;
    packed.begin();
    packed.trim();
    if (layer === null) _packedByMod.delete(mod);
  }
  // What the last collection kept is no longer whole: the next paint
  // solves and collects afresh, as a layer switched on or off makes it.
  if (dropped) _labelSolveDirty = true;
}

/** The registered layer of module `mod`, or null. */
function _layerOfMod(mod) {
  for (let l = 0; l < _layers.length; l++)
    if ((_layers[l]._module ?? _layers[l]) === mod) return _layers[l];
  return null;
}

/** A layer module's packed columns, started afresh for a collection. */
function _packedFor(mod) {
  let packed = _packedByMod.get(mod);
  if (packed === undefined) {
    packed = new PackedDetectionColumns();
    _packedByMod.set(mod, packed);
  }
  packed.begin();
  return packed;
}

/**
 * A layer's detection source for a paint (`getDetectionSource(query)`), or
 * null when it hands objects (`getDetectableObjects`) this paint.
 */
function _sourceOf(layer, query) {
  if (typeof layer.getDetectionSource !== 'function') return null;
  const source = layer.getDetectionSource(query);
  if (source?.listing === true) _listingSource = source;
  return source && typeof source === 'object' && source.packed === false
    ? source
    : null;
}

/**
 * Collect a source's slot as a row unless the layer leaves it out: where it
 * is is read now (into the row's place in `_rowXYZ`), and a layer that
 * leaves out contacts past the horizon (`PARAM_HORIZON_CULLS`) leaves it
 * out there, but for its tracked contact. Whether it was collected.
 */
function _collectSourceSlot(source, slot, layerId) {
  // Tested before it is pushed: about half a globe's rows are past the
  // horizon, and a row pushed and taken back wrote its columns twice.
  _rowReader.position(source, slot, _candXYZ);
  if (_slotPastHorizon(source, slot, _collectOccluder)) return false;
  const r = _rowCount;
  const o = r * 3;
  _pushRow(source, slot, layerId);
  _rowXYZ[o] = _candXYZ[0];
  _rowXYZ[o + 1] = _candXYZ[1];
  _rowXYZ[o + 2] = _candXYZ[2];
  if (_slotSeenAbove) _rowSeenAbove[r] = _detectionPass;
  return true;
}

/**
 * Whether the collection leaves the slot's contact (its point in
 * `_candXYZ`) out as past the horizon: its source culls so, and it is
 * neither tracked nor unculled.
 */
function _slotPastHorizon(source, slot, occluder) {
  _slotSeenAbove = false;
  if (
    occluder === null ||
    source.params[PARAM_HORIZON_CULLS] !== 1 ||
    (source.flags[slot] & (FLAG_TRACKED | FLAG_UNCULLED)) !== 0
  )
    return false;
  if (!_liftedVisible(source, occluder)) {
    if (source.params[PARAM_HORIZON_COUNTS] === 1) _farRowsElided = true;
    return true;
  }
  // Kept by the pass's numbers at its own point (`horizonPoint` copies it
  // with no lift): the sweep's first horizon test of the row.
  _slotSeenAbove =
    _rowHorizonNumeric && !(source.params[PARAM_HORIZON_LIFT_M] > 0);
  return false;
}

/** The point `_liftedVisible` judges. */
const _horizonXYZ = new Float64Array(3);
/** A kept glyph's point, as the paint's horizon tests it. */
const _airTestXYZ = new Float64Array(3);

/**
 * Whether the point in `_candXYZ` is on this side of the horizon, lifted as
 * its source's own test lifts it (`horizonPoint`).
 */
function _liftedVisible(source, occluder) {
  _rowReader.horizonPoint(source, _candXYZ, _horizonXYZ);
  if (_takeRowHorizon(occluder)) return !_rowHorizonHides(_horizonXYZ);
  if (typeof occluder.isPointVisibleAt === 'function')
    return occluder.isPointVisibleAt(_horizonXYZ);
  _collectPos.x = _horizonXYZ[0];
  _collectPos.y = _horizonXYZ[1];
  _collectPos.z = _horizonXYZ[2];
  return occluder.isPointVisible(_collectPos);
}

/**
 * The source's contacts noted far past the paint's horizon, for a whole
 * collection of it, or null where none can be: it leaves none out there, it
 * is packed anew from objects each paint (its slots not marked as written),
 * or the horizon is not in numbers.
 */
function _farOf(source) {
  if (
    _collectOccluder === null ||
    source.packed ||
    source.params[PARAM_HORIZON_CULLS] !== 1 ||
    !_takeRowHorizon(_collectOccluder)
  )
    return null;
  if (source.far === null) source.far = new FarContacts();
  return source.far.begin(source, _rowHorizon) ? source.far : null;
}

/**
 * A source's rows, as the layers sample objects: `maxCount` at most, every
 * `ceil(count / maxCount)`-th of its order from `seed` modulo that stride,
 * passing over those hidden and those the layer leaves out.
 */
function _pushSourceRows(source, layerId, query) {
  const n = source.count;
  const order = source.order;
  const flags = source.flags;
  const ids = source.ids;
  // Worked out with no number but a small integer where none is needed (a
  // paint's cap is mostly none, or past the count): each other is boxed.
  const max = query.maxCount;
  const cap = !(max < n) ? n : Math.max(1, Math.floor(max));
  const stride =
    cap === n || source.params[PARAM_TAKE_FIRST] === 1
      ? 1
      : Math.max(1, Math.ceil(n / cap));
  const seed = query.seed;
  const start =
    seed === 0 ? 0 : (Number.isFinite(seed) ? Math.floor(seed) : 0) % stride;
  const far = _farOf(source);
  const counts = source.params[PARAM_HORIZON_COUNTS] === 1;
  let taken = 0;
  for (let i = start; i < n && taken < cap; i += stride) {
    const slot = order[i];
    if ((flags[slot] & FLAG_HIDDEN) !== 0 || ids[slot] === undefined) continue;
    // Known to be past the horizon: not read where it is.
    if (far !== null && far.has(source, slot)) {
      if (counts) _farRowsElided = true;
      continue;
    }
    if (_collectSourceSlot(source, slot, layerId)) taken++;
    // Left out as past the horizon, the only reason it is.
    else if (far !== null) far.note(source, slot, _candXYZ);
  }
}

/**
 * The slots of the source being collected by id between solves that are
 * rows already: a slot is seen when its stamp is `_seenSlotStamp`. A set of
 * ids would make a new table each time it is cleared and grown again.
 */
let _seenSlots = new Uint32Array(256);
let _seenSlotStamp = 0;

/** A new source to collect by slot: none of its slots seen. */
function _beginSeenSlots(source) {
  if (_seenSlots.length < source.capacity) {
    _seenSlots = new Uint32Array(source.capacity);
    _seenSlotStamp = 0;
  }
  _seenSlotStamp = (_seenSlotStamp + 1) >>> 0;
  if (_seenSlotStamp === 0) {
    _seenSlots.fill(0);
    _seenSlotStamp = 1;
  }
}

/** A source's slot as a row, unless hidden, gone, seen or left out. */
function _pushSourceSlot(source, slot, layerId) {
  if (slot < 0 || (source.flags[slot] & FLAG_HIDDEN) !== 0) return;
  if (source.ids[slot] === undefined || _seenSlots[slot] === _seenSlotStamp)
    return;
  if (_collectSourceSlot(source, slot, layerId))
    _seenSlots[slot] = _seenSlotStamp;
}

/**
 * Whether the satellites' source can be read by its slots between solves
 * (`_pushOrbitalRows`): its rows would be all it has (the paint's cap is
 * past its count), the horizon is there to test the rest against, and no
 * paint of the detection lane is skipped before the next collection, so
 * the callout lane reads what this paint saw (`_orbitalSlots`).
 */
function _orbitalSlotsReadable(source, query) {
  return (
    _orbitalSlots.source === null &&
    !(query.maxCount < source.count) &&
    _collectOccluder !== null &&
    _hasMovingGlyphs &&
    !isCyberSonarActive()
  );
}

/** Mark the slot of a satellite's id as one collected as a row. */
function _markOrbitalRow(_value, id) {
  const slot = _orbitalSlots.source.slotOf(id);
  if (slot >= 0) _orbitalRowMarks[slot] = _orbitalRowStamp;
}

/**
 * The satellites' rows between solves: those tracked, boxed or labelled,
 * as collecting every row (`_pushSourceRows`) would make them, in its
 * order. The rest only mark the screen for the fly-over aperture, worked
 * out when it is cut (`_fillOrbitalScreen`).
 */
function _pushOrbitalRows(source, layerId, renderIdentities) {
  const capacity = source.capacity;
  if (_orbitalRowMarks.length < capacity) {
    _orbitalRowMarks = new Uint32Array(capacity);
    _orbitalKeptAt = new Uint32Array(capacity);
    _orbitalKept = new Float64Array(capacity * 3);
    _orbitalRowStamp = 0;
  }
  _orbitalRowStamp = (_orbitalRowStamp + 1) >>> 0;
  if (_orbitalRowStamp === 0) {
    _orbitalRowMarks.fill(0);
    _orbitalKeptAt.fill(0);
    _orbitalRowStamp = 1;
  }
  _orbitalSlots.source = source;
  _orbitalSlots.layerId = layerId;
  _orbitalSlots.mod = _collectingMod;
  const marks = _orbitalRowMarks;
  const stamp = _orbitalRowStamp;
  for (const slot of source.trackedSlots) marks[slot] = stamp;
  // A callback of the module's: iterating by entries makes an array each.
  _boxStatesByLayer.get(layerId)?.forEach(_markOrbitalRow);
  renderIdentities?.get(layerId)?.forEach(_markOrbitalRow);
  const n = source.count;
  const order = source.order;
  const flags = source.flags;
  const ids = source.ids;
  for (let i = 0; i < n; i++) {
    const slot = order[i];
    if (marks[slot] !== stamp) continue;
    if ((flags[slot] & FLAG_HIDDEN) !== 0 || ids[slot] === undefined) continue;
    _collectSourceSlot(source, slot, layerId);
  }
}

/**
 * Whether a row from `from` on needs the satellites' source collected
 * whole: a packed object with no id, named by its row's index, which the
 * satellites' rows left out would move to another (and so to another's
 * box and label); or a satellite, whose point the sweep gives the fly-over
 * aperture at once, before those of the source's satellites
 * (`_fillOrbitalScreen`), where collecting them all gives it after.
 */
function _rowsAfterOrbitalNeedWhole(from) {
  for (let r = from; r < _rowCount; r++) {
    const cols = _rowCols[r];
    const slot = _rowSlot[r];
    if (cols.packed) {
      const obj = cols.records[slot];
      if ((obj.sourceId ?? obj.id) == null || obj.type === 'SAT') return true;
    } else if (cols.types[cols.type[slot]] === 'SAT') return true;
  }
  return false;
}

/** The rows after the satellites', kept while those are collected whole. */
const _keptRowCols = [];
const _keptRowLayer = [];
const _keptRowMod = [];
let _keptRowSlot = new Int32Array(64);
let _keptRowGen = new Uint32Array(64);
let _keptRowXYZ = new Float64Array(64 * 3);
let _keptRowSeenAbove = new Float64Array(64);

/**
 * Collect the satellites' source whole (`_pushSourceRows`, by `query`) in
 * place of its rows read by its slots (`start` to before `end`), the rows
 * after them pushed again after it as they were: the rows a collection of
 * every satellite has, in its order and at its indexes. Its satellites are
 * then placed by the sweep, as every row is, none left for the aperture.
 */
function _collectOrbitalWhole(start, end, query) {
  const source = _orbitalSlots.source;
  const layerId = _orbitalSlots.layerId;
  const mod = _orbitalSlots.mod;
  _releaseOrbitalSlots();
  const n = _rowCount;
  const kept = n - end;
  if (_keptRowSlot.length < kept) {
    let cap = _keptRowSlot.length * 2;
    while (cap < kept) cap *= 2;
    _keptRowSlot = new Int32Array(cap);
    _keptRowGen = new Uint32Array(cap);
    _keptRowXYZ = new Float64Array(cap * 3);
    _keptRowSeenAbove = new Float64Array(cap);
  }
  for (let k = 0; k < kept; k++) {
    const r = end + k;
    _keptRowCols[k] = _rowCols[r];
    _keptRowLayer[k] = _rowLayer[r];
    _keptRowMod[k] = _rowMod[r];
    _keptRowSlot[k] = _rowSlot[r];
    _keptRowGen[k] = _rowGen[r];
    _keptRowXYZ[k * 3] = _rowXYZ[r * 3];
    _keptRowXYZ[k * 3 + 1] = _rowXYZ[r * 3 + 1];
    _keptRowXYZ[k * 3 + 2] = _rowXYZ[r * 3 + 2];
    _keptRowSeenAbove[k] = _rowSeenAbove[r];
  }
  // Back to the rows before the satellites', and their runs. The rows held
  // past them stay counted, for the collection's end to empty.
  _rowsHeld = Math.max(_rowsHeld, n);
  _rowCount = start;
  while (
    _spanCount > 0 &&
    (_spanCount === 1 ? 0 : _spanEnds[_spanCount - 2]) >= start
  ) {
    _spanCount--;
    _spanIds[_spanCount] = undefined;
    _spanMods[_spanCount] = undefined;
  }
  if (_spanCount > 0 && _spanEnds[_spanCount - 1] > start)
    _spanEnds[_spanCount - 1] = start;
  _collectingMod = mod;
  try {
    _pushSourceRows(source, layerId, query);
  } catch (error) {
    // Rare (the fallback), so a try here costs nothing on the common path:
    // the kept rows' objects are not held past a collection that threw.
    for (let k = 0; k < kept; k++) {
      _keptRowCols[k] = undefined;
      _keptRowLayer[k] = undefined;
      _keptRowMod[k] = undefined;
    }
    throw error;
  }
  for (let k = 0; k < kept; k++) {
    _collectingMod = _keptRowMod[k];
    const at = _rowCount;
    _pushRow(_keptRowCols[k], _keptRowSlot[k], _keptRowLayer[k]);
    _rowGen[at] = _keptRowGen[k];
    _rowXYZ[at * 3] = _keptRowXYZ[k * 3];
    _rowXYZ[at * 3 + 1] = _keptRowXYZ[k * 3 + 1];
    _rowXYZ[at * 3 + 2] = _keptRowXYZ[k * 3 + 2];
    _rowSeenAbove[at] = _keptRowSeenAbove[k];
    _keptRowCols[k] = undefined;
    _keptRowLayer[k] = undefined;
    _keptRowMod[k] = undefined;
  }
}

/**
 * Whether collecting every row of the satellites' source would have made
 * one (`_pushSourceRows`).
 */
function _anyOrbitalRow(source) {
  const n = source.count;
  const order = source.order;
  const flags = source.flags;
  const ids = source.ids;
  for (let i = 0; i < n; i++) {
    const slot = order[i];
    if ((flags[slot] & FLAG_HIDDEN) !== 0 || ids[slot] === undefined) continue;
    _rowReader.position(source, slot, _candXYZ);
    if (!_slotPastHorizon(source, slot, _collectOccluder)) return true;
  }
  return false;
}

/** Whether a source row's contact moves (as `_collectDetectableObjects` asks). */
function _sourceRowMoves(source, slot) {
  const type = source.types[source.type[slot]];
  if (type === 'AIR' || type === 'SAT' || type === 'SEA' || type === 'VEH')
    return true;
  const tier = source.tiers[source.tier[slot]];
  return tier !== undefined && tier.startsWith('transit_');
}

/**
 * A source row's contact as an object, for what reads one past the tests
 * every row takes: kept with the slot and filled again when the slot
 * changes, its position the row's as read (`_readRow`, into `_candXYZ`).
 */
/**
 * A source record's point: its own class, holding numbers only, so each is
 * written in place (a class shared with code that writes other values into
 * it would box each number written).
 */
class RecordPoint {
  constructor() {
    this.x = 0.5;
    this.y = 0.5;
    this.z = 0.5;
  }
}

class SourceRecord {
  constructor() {
    this.sourceId = undefined;
    this.id = undefined;
    this.metric = undefined;
    this.metricDim = false;
    this.type = undefined;
    this.tier = undefined;
    // Its point only: nothing reads a record's `positionXYZ` (rows are read
    // from detection's own `_rowXYZ`), so it keeps no array of its own.
    this.position = new RecordPoint();
    this.skipLabel = false;
    this.tracked = undefined;
    this.pipLod = false;
    this.depthTested = false;
    this.alert = false;
    this.salience = Number.NaN;
    this.interest = Number.NaN;
    this.headingDeg = Number.NaN;
    this.frp = Number.NaN;
    this.magnitude = Number.NaN;
    // Numbers from the start (a field made with a small integer takes a
    // fraction written later boxed).
    this.bracketHalfWidth = 0.5;
    this.bracketHalfHeight = 0.5;
    this.bracketShape = undefined;
    this.bracketCasing = false;
    this.bracketAlpha = Number.NaN;
    this.cardSourceId = undefined;
    this.cardEntryId = undefined;
    // The slot's revision and the source's dictionaries it was filled from.
    this._rev = -1;
    this._dict = -1;
    this._of = null;
    // The paint frame it was last read in (`_dropUnreadRecords`).
    this._readFrame = 0;
    declareDetectionFields(this);
  }
}

/** Paint frames a source's record is kept for after it was last read. */
const RECORD_KEPT_FRAMES = 120;
/** The fewest records a source makes between two looks for unread ones. */
const RECORD_ROOM_MIN = 256;

/**
 * Let go of a source's records not read in the last `RECORD_KEPT_FRAMES`
 * paints: a view moved over the globe made one for every contact it ever
 * showed, and kept them all. A record is a reading of its slot's columns,
 * made again when the slot is next read. Called as records are made, once
 * as many were made as the last call left (`recordRoom`), so a source holds
 * about twice those in use while its view moves; and every
 * `RECORD_KEPT_FRAMES` paints (`_dropAllUnreadRecords`), so a view that went
 * from many contacts to few, and stays, keeps those few. Returns how many
 * it keeps.
 */
function _dropUnreadRecords(cols) {
  const records = cols.records;
  const oldest = _paintFrameStamp - RECORD_KEPT_FRAMES;
  let kept = 0;
  for (let slot = 0; slot < records.length; slot++) {
    const rec = records[slot];
    if (rec === undefined) continue;
    if (rec._readFrame < oldest) records[slot] = undefined;
    else kept++;
  }
  cols.recordRoom = Math.max(RECORD_ROOM_MIN, kept);
  return kept;
}

/** The sources with records (`recordsListed`), held weakly: a layer switched
 *  off is not kept by it. */
const _recordSources = new Set();

/** `_dropUnreadRecords` for each source with records, collected or not. */
function _dropAllUnreadRecords() {
  for (const ref of _recordSources) {
    const cols = ref.deref();
    if (cols !== undefined && _dropUnreadRecords(cols) > 0) continue;
    if (cols !== undefined) cols.recordsListed = false;
    _recordSources.delete(ref);
  }
}

function _fillRecord(rec, cols, slot) {
  const flags = cols.flags[slot];
  const num = cols.num;
  const o = slot * NUM_STRIDE;
  rec.sourceId = cols.ids[slot];
  rec.id = cols.stringAt(cols.label[slot]);
  rec.metric = cols.stringAt(cols.metric[slot]);
  rec.metricDim = (flags & FLAG_METRIC_DIM) !== 0;
  rec.type = cols.types[cols.type[slot]];
  const tier = cols.tier[slot];
  rec.tier = tier === 0 ? undefined : cols.tiers[tier];
  rec.skipLabel = (flags & (FLAG_SKIP_LABEL | FLAG_TRACKED)) !== 0;
  rec.tracked =
    (flags & FLAG_TRACKED) !== 0
      ? true
      : (flags & FLAG_NOT_TRACKED) !== 0
        ? false
        : undefined;
  rec.pipLod = (flags & FLAG_PIP_LOD) !== 0;
  rec.depthTested = (flags & FLAG_DEPTH_TESTED) !== 0;
  rec.alert = (flags & FLAG_ALERT) !== 0;
  rec.salience = num[o + NUM_SALIENCE];
  rec.interest = num[o + NUM_INTEREST];
  rec.headingDeg = num[o + NUM_HEADING];
  rec.frp = num[o + NUM_FRP];
  rec.magnitude = num[o + NUM_MAGNITUDE];
  rec.bracketAlpha = num[o + NUM_BRACKET_ALPHA];
  rec.bracketShape = (flags & FLAG_HALF_SHAPE) !== 0 ? 'half' : undefined;
  rec.bracketCasing = (flags & FLAG_CASING) !== 0;
  rec.cardSourceId = cols.stringAt(cols.cardSource[slot]);
  rec.cardEntryId = cols.stringAt(cols.cardEntry[slot]);
  rec._rev = cols.rev[slot];
  rec._dict = cols.dictionaryRevision;
  rec._of = cols;
}

/** Write the row read (`_candXYZ`) into a record's point. */
function _placeRecord(point) {
  point.x = _candXYZ[0];
  point.y = _candXYZ[1];
  point.z = _candXYZ[2];
}

/**
 * A row's object: a packed layer's own, or a source slot's record placed
 * where the row was read (`_candXYZ`).
 */
function _rowRecord(cols, slot) {
  if (cols.packed) return cols.records[slot];
  let rec = cols.records[slot];
  if (rec === undefined) {
    if (cols.recordRoom-- <= 0) _dropUnreadRecords(cols);
    rec = new SourceRecord();
    cols.records[slot] = rec;
    if (!cols.recordsListed) {
      cols.recordsListed = true;
      _recordSources.add(new WeakRef(cols));
    }
  }
  rec._readFrame = _paintFrameStamp;
  if (
    rec._rev !== cols.rev[slot] ||
    rec._dict !== cols.dictionaryRevision ||
    rec._of !== cols
  )
    _fillRecord(rec, cols, slot);
  _placeRecord(rec.position);
  return rec;
}

/** The record a row's spotlight tests read: the layer's own where it has one. */
function _spotRecord(cols, slot) {
  if (cols.packed) return cols.records[slot];
  const own = cols.describe !== null ? cols.describe(slot) : null;
  return own ?? _rowRecord(cols, slot);
}

/**
 * Read a row: a packed one packed from its object (false when it has no
 * position), then its position into `_candXYZ` (`_readCandidate`'s).
 */
function _readRow(cols, slot, rowIndex) {
  if (cols.packed) {
    if (!cols.pack(slot, rowIndex)) return false;
    const o = slot * MOTION_STRIDE;
    _candXYZ[0] = cols.motion[o];
    _candXYZ[1] = cols.motion[o + 1];
    _candXYZ[2] = cols.motion[o + 2];
    return true;
  }
  if (cols.ids[slot] === undefined) return false;
  const o = rowIndex * 3;
  _candXYZ[0] = _rowXYZ[o];
  _candXYZ[1] = _rowXYZ[o + 1];
  _candXYZ[2] = _rowXYZ[o + 2];
  return true;
}

/** Which rows a sweep passes over as well outside the view. */
const _offView = new DetectionOffView();

/**
 * Start `_offView` for this paint's sweep of its rows, the high contacts in
 * view noted where group cells are drawn. A sensor that warps the view has
 * every row read.
 */
function _beginOffView(vp, width, height, groupBrackets, rowCount) {
  // Only a source's rows are passed over, a layer's rows being all of a kind.
  let sourced = false;
  for (let s = 0, start = 0; s < _spanCount && !sourced; s++) {
    sourced = start < _spanEnds[s] && !_rowCols[start].packed;
    start = _spanEnds[s];
  }
  if (_sensor.warp || !sourced) {
    _offView.on = false;
    return;
  }
  const cellMeters = groupBrackets ? _bracketGroups.cellMeters : 0;
  if (!_offView.begin(vp, width, height, cellMeters)) return;
  for (let i = 0; i < rowCount && _offView.on; i++) {
    const cols = _rowCols[i];
    if (cols.packed) {
      const obj = cols.records[_rowSlot[i]];
      if (!obj?.position) continue;
      _readCandidate(obj);
    } else {
      const o = i * 3;
      _candXYZ[0] = _rowXYZ[o];
      _candXYZ[1] = _rowXYZ[o + 1];
      _candXYZ[2] = _rowXYZ[o + 2];
    }
    _offView.noteHigh(cols, _rowSlot[i], _candXYZ);
  }
}

/** A row's source id: a packed object's as detection names it, a slot's id. */
function _rowSourceId(cols, slot, rowIndex) {
  if (!cols.packed) return cols.ids[slot];
  const obj = cols.records[slot];
  return obj.sourceId ?? obj.id ?? rowIndex;
}
/**
 * The detection pass, counted: handed to every `getDetectableObjectById` and
 * `getTrackedDetectableObject` a pass makes, so a layer reads the camera once
 * per pass rather than once per object (the camera does not move within one).
 */
let _detectionPass = 0;
let _collectedAllGlyphs = false;
// Rows are contiguous by layer. Keep one end index per nonempty layer so
// non-solve paints can refresh visible handles without another catalog scan.
const _collectedRanges = [];
let _hasMovingGlyphs = false;
/** What each paint asks the layers for, kept rather than made per layer. */
const _cappedQuery = { mode: '', maxCount: LAYER_CANDIDATE_CAP, seed: 0 };
const _uncappedQuery = {
  mode: '',
  maxCount: Number.POSITIVE_INFINITY,
  seed: 0,
};
// Some layer APIs use their default cap for non-finite limits.
const _allGlyphQuery = {
  mode: '',
  maxCount: Number.MAX_SAFE_INTEGER,
  seed: 0,
  drawnOnly: true,
};
/** Per-paint containers, emptied and refilled rather than made per paint. */
const _selectedIdentities = new Map();
const _renderIdentities = new Map();
const _candidateMap = new Map();
/**
 * This paint's candidates are those in `_candidateMap` with its stamp
 * (`_candStamp`): the map is not cleared each paint (a Map cleared is made
 * anew, and grows again as it fills); those of an earlier paint are let go
 * before the map is read (`_dropStaleCandidates`).
 */
let _candidateStamp = 1;

/** Whether `key` is one of this paint's candidates. */
function _isCurrentCandidate(key) {
  const cand = _candidateMap.get(key);
  // Its own (a candidate let go is taken again under another key).
  return (
    cand !== undefined &&
    cand._candStamp === _candidateStamp &&
    cand.key === key
  );
}

/** `cand` among this paint's candidates. */
function _addCandidate(cand) {
  cand._candStamp = _candidateStamp;
  if (_candidateMap.get(cand.key) !== cand) _candidateMap.set(cand.key, cand);
}

const _staleCandidateKeys = [];
let _staleCandidateCount = 0;
function _noteStaleCandidate(cand, key) {
  if (cand._candStamp !== _candidateStamp || cand.key !== key)
    _staleCandidateKeys[_staleCandidateCount++] = key;
}

/** Let go of the candidates of earlier paints (none in steady frames). */
function _dropStaleCandidates() {
  _staleCandidateCount = 0;
  _candidateMap.forEach(_noteStaleCandidate);
  for (let i = 0; i < _staleCandidateCount; i++) {
    _candidateMap.delete(_staleCandidateKeys[i]);
    _staleCandidateKeys[i] = undefined;
  }
}
const _candidateCache = new Map();
const _candidateFreeList = [];
const _renderEntries = [];
const _bracketOpacityCounts = new BracketOpacityCounts();
const _aircraftBracketSectors = new BracketSectors();
/** Pooled BoxState registry: Map<layerId, Map<sourceId, BoxState>> + free list. */
const _boxStatesByLayer = new Map();
const _boxStatePool = [];
const _boxActiveList = [];
let _boxActiveDirty = true;
let _paintFrameStamp = 0;
/** The echo paths of a paint, one a band (see `_drawOverlay`). */
const _echoPaths = new Array(ECHO_ALPHA_STEPS + 1);

let _unsubscribeLook = null;
/** Bumped by every detection style change (`setDetectionStyle`). */
let _styleRevision = 0;
let _boxSolveStamp = 0;
/** Pooled scratch rect for paint-time callout occlusion & collision checks. */
const _paintCheckRect = new Rect();
/** Pooled entity-icon spatial hash for 4-corner fanning & icon avoidance. */
const _iconObstacleHash = new SpatialHash(64);
/** Pooled spatial hash of live moving air/maritime/orbital contacts so static surface markers yield. */
const _liveContactObstacleHash = new SpatialHash(64);
const LIVE_CONTACT_LAYER_IDS = new Set([
  'flights',
  'military',
  'local-adsb',
  'ais-live-vessels',
  'satellites',
]);
const _iconRectPool = [];
let _iconRectCount = 0;
const _neighborScratch = { dx: 0, dy: 0, magnitude: 0, count: 0 };
const _cornerScores = new Float64Array(4);
let _protectedIconXs = new Float64Array(16);
let _protectedIconYs = new Float64Array(16);
let _protectedIconHalfWs = new Float64Array(16);
let _protectedIconHalfHs = new Float64Array(16);
const _protectedIconLayerIds = [];
const _protectedIconSourceIds = [];
let _protectedIconCount = 0;
/** Camera motion estimator state (zero per-frame allocations). */
const _prevVP = new Float64Array(16);
let _hasPrevCamera = false;
let _didCameraCut = false;
let _prevCamX = 0;
let _prevCamY = 0;
let _prevCamZ = 0;
let _prevHeight = 0;
let _prevMotionTs = 0;
let _flowEma = 0;
let _isZooming = false;
let _motionState = 'REST';
let _lowFlowSince = Number.NEGATIVE_INFINITY;
let _settleRampUntil = 0;
let _flowDirX = 0;
let _flowDirY = 0;
let _effectiveBoxBudget = 0;
let _effectiveLabelBudget = 0;
let _currentViewRegime = null;
let _currentLabelOutsideFloor = 0;
let _worldBoxLevel = -1;
const _prevBoxQuotas = new Map();

/** Pooled sweep & world-hierarchy buffers for solve ticks (Float64 coords match non-solve precision). */
const _sweepObj = [];
let _sweepX = new Float64Array(256);
let _sweepY = new Float64Array(256);
let _sweepBaseHalfW = new Float64Array(256);
let _sweepBaseHalfH = new Float64Array(256);
let _sweepKeyholeAlpha = new Float32Array(256);
let _sweepApertureAlpha = new Float64Array(256);
// Float64, as frames between solves work them out: a float32 copy could
// round a box's alpha into the band below on a solve frame alone.
let _sweepSonarFactor = new Float64Array(256);
let _sweepSonarLabelFactor = new Float64Array(256);
let _sweepBand = new Uint8Array(256);
let _sweepPriority = new Int16Array(256);
let _sweepHash = new Uint32Array(256);
let _sweepLayerIdx = new Int16Array(256);
let _sweepBracketShape = new Uint8Array(256);
let _sweepSpotlight = new Uint8Array(256);
/**
 * What the solve's input reads of a candidate's object (`_packSolveInput`),
 * read by the sweep while the object is at hand: its point, its `ROW_*`
 * flags and its held label cell.
 */
let _sweepWX = new Float64Array(256);
let _sweepWY = new Float64Array(256);
let _sweepWZ = new Float64Array(256);
let _sweepRowFlags = new Uint8Array(256);
let _sweepCellX = new Int32Array(256);
let _sweepCellY = new Int32Array(256);
let _unsubscribeSpotlight = null;
let _unsubscribeOpening = null;
let _spotlightChanged = false;
const _sweepColor = [];
const _sweepSourceId = [];
/** Each sweep entry's layer id, admission candidate or not. */
const _sweepLayerId = [];
const _sweepBoxState = [];
const _layerWeightsMap = new Map();
const _layerLimitsMap = new Map();
let _lastFlightSubordination = -1;
const _demandByLayer = new Map();
const _boxLayerIds = [];
/**
 * The layers a solve's sweep met, counted as it meets them: `_boxLayerIds`
 * is written by index and its length set only when the count changes (an
 * array cleared by its length gives its store back, and is made again).
 */
let _boxLayerCount = 0;
const _boxLayerIdxById = new Map();
/**
 * Each layer a solve has met, kept between solves (the maps above are not
 * cleared each solve: a Map cleared is made anew, and grows again): by its
 * slot (`_boxLayerIdxById`'s value), the solve that last met it
 * (`_layerSolveStamp`, `_layerSweepStamp` this one) and its index in that
 * solve (`_layerSolveIdx`).
 */
let _layerSolveStamp = new Uint32Array(16);
let _layerSolveIdx = new Int32Array(16);
let _layerSlotCount = 0;
let _layerSweepStamp = 0;

/** Start the solves' layer stamp at `stamp` (tests: its wrap past 2^32 − 1). */
export function _setLayerSweepStampForTest(stamp) {
  _layerSweepStamp = stamp;
}
/** Each of the solve's layers' weight and demand, by its index. */
let _boxLayerWeight = new Float64Array(16);
let _boxLayerDemand = new Float64Array(16);
/**
 * The solve's label cohort by layer, in the order its layers first had a
 * candidate: their indices (`_cohortLayerOrder`, `_cohortLayerCount` of
 * them) and each one's count (`_cohortByLayerIdx`).
 */
let _cohortByLayerIdx = new Int32Array(16);
let _cohortLayerOrder = new Int32Array(16);
let _cohortLayerCount = 0;
/** The stale layers `_dropStaleLayers` deletes from the maps. */
const _staleLayerIds = [];
let _staleLayerCount = 0;
function _noteStaleLayer(_value, layerId) {
  const slot = _boxLayerIdxById.get(layerId);
  if (slot === undefined || _layerSolveStamp[slot] !== _layerSweepStamp)
    _staleLayerIds[_staleLayerCount++] = layerId;
}

/**
 * Let go of the layers this solve did not meet from the demand the label
 * arbiter reads (none where the solve's layers are those of the last).
 */
function _dropStaleLayers() {
  _staleLayerCount = 0;
  _demandByLayer.forEach(_noteStaleLayer);
  for (let i = 0; i < _staleLayerCount; i++) {
    _demandByLayer.delete(_staleLayerIds[i]);
    _staleLayerIds[i] = undefined;
  }
}

/** A layer's slot (`_boxLayerIdxById`), made the first time it is met. */
function _layerSlot(layerId) {
  let slot = _boxLayerIdxById.get(layerId);
  if (slot !== undefined) return slot;
  slot = _layerSlotCount++;
  if (slot >= _layerSolveStamp.length) {
    const stamps = new Uint32Array(_layerSolveStamp.length * 2);
    stamps.set(_layerSolveStamp);
    _layerSolveStamp = stamps;
    const idx = new Int32Array(_layerSolveIdx.length * 2);
    idx.set(_layerSolveIdx);
    _layerSolveIdx = idx;
  }
  _boxLayerIdxById.set(layerId, slot);
  return slot;
}

/** Room for `n` layers in a solve's arrays by layer index. */
function _ensureLayerArrays(n) {
  if (_boxLayerWeight.length >= n) return;
  let cap = _boxLayerWeight.length;
  while (cap < n) cap *= 2;
  const grow = (a, Type) => {
    const next = new Type(cap);
    next.set(a);
    return next;
  };
  _boxLayerWeight = grow(_boxLayerWeight, Float64Array);
  _boxLayerDemand = grow(_boxLayerDemand, Float64Array);
  _cohortByLayerIdx = grow(_cohortByLayerIdx, Int32Array);
  _cohortLayerOrder = grow(_cohortLayerOrder, Int32Array);
}
/** Pooled flat 2D spatial grid for physical bracket-rect clearance (zero Map lookups / GC). */
let _boxSelectedIndices = new Int32Array(512);
let _boxStateGeneration = 1;
let _cooldownRetryTimer = null;
let _cooldownRetryAt = Number.POSITIVE_INFINITY;
let _labelCellStamp = 0;
const _solveCandidates = [];
/** `_labelArbiter.solve`'s options, kept and written each solve. */
const _labelSolveOptions = {
  capacity: 0,
  strategy: '',
  layerWeights: null,
  limitsByLayer: undefined,
  demandByLayer: null,
  now: 0.5,
  preserveIncumbents: true,
  spread: 'radial',
  incumbentOverlap: 'yield',
  checkLeaders: true,
  freezeCorners: false,
  onReject: markRelease,
  retainAcrossQuotas: false,
  holdAllIncumbents: false,
  holdOnMotionConflict: false,
  maxNewAdmissions: 0,
  staggerStepMs: 0,
  staggerCapMs: 0,
};
/** `_labelArbiter.liveIdentities`' options after a solve, kept. */
const _liveIdentityOptions = { includeFading: true, now: 0.5 };
const _boxesByLayerCounts = new Map();

let _surfaceDepthFallbackReported = false;
/**
 * When the last label solve ran (ms), in an array: a module variable set to
 * a fraction is boxed each time, and it is set every solve.
 */
const _lastLabelSolve = new Float64Array(1);
let _labelSolveDirty = true;
// The source still listing (`listing`) when last asked, or none: asked for
// again at each solve, as a layer let go of may never say it has listed all.
let _listingSource = null;
let _lastDiagnostics = null;
let _lastSolveSnapshot = {
  demandByLayer: {},
  cohortByLayer: {},
  cohortCount: 0,
};
/**
 * The last solve's numbers, kept in one object (`_lastSolveSnapshot` once a
 * solve has run): its demand and cohort by layer are the maps the solve
 * left (`_boxLayerDemand`, `_cohortByLayerIdx`, changed only by a solve),
 * made into objects where diagnostics read them (`_snapshotByLayer`).
 */
const _solveSnapshot = {
  altitude: 0.5,
  demandByLayer: null,
  cohortByLayer: null,
  cohortCount: 0,
};

/** The snapshot's demand or cohort by layer, as an object. */
function _snapshotByLayer(field) {
  if (_lastSolveSnapshot !== _solveSnapshot) return _lastSolveSnapshot[field];
  const out = {};
  if (field === 'demandByLayer')
    for (let l = 0; l < _boxLayerIds.length; l++)
      out[_boxLayerIds[l]] = _boxLayerDemand[l];
  else
    for (let k = 0; k < _cohortLayerCount; k++) {
      const l = _cohortLayerOrder[k];
      out[_boxLayerIds[l]] = _cohortByLayerIdx[l];
    }
  return out;
}
let _hostLayoutRevision = -1;
/** @type {boolean} Whether overlay rendering is temporarily suspended */
let _suspended = false;
/** Why detection is suspended: each reason held until it is resumed. */
const _suspendReasons = new Set();
/** @type {string} Human-readable reason the overlay is suspended */
let _suspendReason = '';
/** @type {number} Timestamp (ms) detection last activated — drives the fade-in ramp. */
let _enableTime = 0;
/** @type {number} Cached monospace glyph advance width (px); measured once on first draw. */
let _charWidth = 0;
/** @type {boolean} Whether Cockpit view currently owns the viewport. */
let _cockpitActive = false;
/**
 * @type {boolean} Whether the Cockpit rides a satellite. Seen from orbit,
 * the ellipsoid hides far-side contacts and scene depth tests grazing rays
 * against the terrain silhouette.
 */
let _orbitalActive = false;
/** @type {((event: CustomEvent) => void)|null} */
let _cockpitModeListener = null;

function _ensureSweepCapacity(needed) {
  if (_sweepX.length >= needed) return;
  let cap = Math.max(256, _sweepX.length);
  while (cap < needed) cap *= 2;
  const growF64 = (old) => {
    const next = new Float64Array(cap);
    next.set(old);
    return next;
  };
  const growF32 = (old) => {
    const next = new Float32Array(cap);
    next.set(old);
    return next;
  };
  const growU8 = (old) => {
    const next = new Uint8Array(cap);
    next.set(old);
    return next;
  };
  const growI16 = (old) => {
    const next = new Int16Array(cap);
    next.set(old);
    return next;
  };
  const growU32 = (old) => {
    const next = new Uint32Array(cap);
    next.set(old);
    return next;
  };
  const growI32 = (old) => {
    const next = new Int32Array(cap);
    next.set(old);
    return next;
  };
  _sweepX = growF64(_sweepX);
  _sweepY = growF64(_sweepY);
  _sweepBaseHalfW = growF64(_sweepBaseHalfW);
  _sweepBaseHalfH = growF64(_sweepBaseHalfH);
  _sweepKeyholeAlpha = growF32(_sweepKeyholeAlpha);
  _sweepApertureAlpha = growF64(_sweepApertureAlpha);
  _sweepSonarFactor = growF64(_sweepSonarFactor);
  _sweepSonarLabelFactor = growF64(_sweepSonarLabelFactor);
  _sweepBand = growU8(_sweepBand);
  _sweepBracketShape = growU8(_sweepBracketShape);
  _sweepSpotlight = growU8(_sweepSpotlight);
  _sweepPriority = growI16(_sweepPriority);
  _sweepLayerIdx = growI16(_sweepLayerIdx);
  _sweepHash = growU32(_sweepHash);
  _sweepWX = growF64(_sweepWX);
  _sweepWY = growF64(_sweepWY);
  _sweepWZ = growF64(_sweepWZ);
  _sweepRowFlags = growU8(_sweepRowFlags);
  _sweepCellX = growI32(_sweepCellX);
  _sweepCellY = growI32(_sweepCellY);
}

function _ensureInt32(arr, needed) {
  if (arr.length >= needed) return arr;
  let cap = Math.max(256, arr.length);
  while (cap < needed) cap *= 2;
  const next = new Int32Array(cap);
  next.set(arr);
  return next;
}

function _resetMotionState() {
  _hasPrevCamera = false;
  _didCameraCut = false;
  _prevCamX = 0;
  _prevCamY = 0;
  _prevCamZ = 0;
  _prevHeight = 0;
  _prevMotionTs = 0;
  _flowEma = 0;
  _isZooming = false;
  _motionState = 'REST';
  _lowFlowSince = Number.NEGATIVE_INFINITY;
  _settleRampUntil = 0;
  _flowDirX = 0;
  _flowDirY = 0;
  _effectiveBoxBudget = 0;
  _effectiveLabelBudget = 0;
  _currentViewRegime = null;
  _worldBoxLevel = -1;
  _prevBoxQuotas.clear();
}

function _clearBoxStates() {
  _boxStateGeneration++;
  _clearCooldownRetryTimer();
  _boxStatesByLayer.clear();
  _boxActiveList.length = 0;
  _boxActiveDirty = true;
  _boxStatePool.length = 0;
  _liveContactObstacleHash.clear();
  _airScreenCount = 0;
  _airRectCount = 0;
  _airScreenHash.clear();
  _vesselAirCount = 0;
  _airCacheCount = 0;
  _airCacheLayerIds.length = 0;
  _airCacheSourceIds.length = 0;
  _airCachePositions.length = 0;
  _airCacheCols.length = 0;
  _airCacheMods.length = 0;
  _airSpanIds.length = 0;
  _airSpanMods.length = 0;
  _airSpanCount = 0;
  _airCheckObj.position = null;
  _paintedCallouts.clear();
  _calloutPool.length = 0;
  _protectedBracketByEntity.clear();
  _lastCalloutRectByEntity.clear();
  _activeTrackedBracket = null;
  _candidateCache.clear();
  _candidateFreeList.length = 0;
}

/**
 * Single authoritative retirement path for a BoxState. Always invalidates
 * `state.active` and `state.gen` alongside deleting from `_boxStatesByLayer`
 * so cached `obj._boxState` pointers can never survive a camera cut.
 */
function _retireBoxState(state, bySource = null) {
  const map = bySource || _boxStatesByLayer.get(state.layerId);
  if (map) {
    map.delete(state.sourceId);
    if (map.size === 0) _boxStatesByLayer.delete(state.layerId);
  }
  state.active = false;
  state.gen = 0;
  state.selected = false;
  state.paintedStamp = 0;
  state.sourceId = null;
  state.fadeStartAlpha = 0;
  _boxStatePool.push(state);
  _boxActiveDirty = true;
}

function _releaseSweepRefs() {
  _releasePaintRows();
  // Each entry the last solve wrote let go, the arrays kept: an array
  // cleared by its length gives its store back, and the next solve makes
  // it again.
  for (let i = 0; i < _sweepUsed; i++) {
    _sweepObj[i] = undefined;
    _sweepColor[i] = undefined;
    _sweepSourceId[i] = undefined;
    _sweepBoxState[i] = undefined;
  }
  _sweepUsed = 0;
  for (let i = 0; i < _solveCandidates.length; i++)
    _solveCandidates[i] = undefined;
}

/** The sweep's entries the last solve wrote (`_releaseSweepRefs`). */
let _sweepUsed = 0;

function _lookupBoxState(obj, layerId, sourceId) {
  const cached = obj._boxState;
  if (
    cached &&
    cached.active &&
    cached.gen === _boxStateGeneration &&
    cached.layerId === layerId &&
    cached.sourceId === sourceId
  ) {
    return cached;
  }
  if (cached) obj._boxState = null;
  const bySource = _boxStatesByLayer.get(layerId);
  if (!bySource) return null;
  const state = bySource.get(sourceId) || null;
  if (state) obj._boxState = state;
  return state;
}

/**
 * A source's slots whose ids a sweep reads in a set or a map by id (its
 * layer's box states, its live labels), marked for that sweep: a row reads
 * its slot, not the set by its id (looking up each of every row by id,
 * most of them in none, cost the sweep more than the rest of its tests on
 * such a row). Kept with the source, its arrays grown.
 */
class SlotMarks {
  constructor() {
    /** The sweep (`_slotMarkSweep`) each slot was marked in. */
    this.sweep = new Uint32Array(0);
    /** Each marked slot's value: its state (a map's), or true (a set's). */
    this.value = [];
    /** The slots marked, to let their values go at the next marking. */
    this.marked = new Int32Array(0);
    this.markedCount = 0;
    /** The sweep and the map or set marked from last. */
    this.at = 0;
    this.of = null;
  }
}

/** A source's marks: of its layer's box states, and of its live labels. */
class SourceMarks {
  constructor() {
    this.boxes = new SlotMarks();
    this.labels = new SlotMarks();
  }
}

/** Each source's marks (`_slotMarks`), by its columns. */
let _sourceMarksByCols = new WeakMap();
/** The sweep the marks are for, counted: a slot of another is not marked. */
let _slotMarkSweep = 0;

/** A new sweep: no slot marked for it yet. */
function _beginSlotMarks() {
  _slotMarkSweep = (_slotMarkSweep + 1) >>> 0;
  if (_slotMarkSweep === 0) {
    // Past 2^32 − 1 it starts again at 1, every source's marks dropped.
    _sourceMarksByCols = new WeakMap();
    _slotMarkSweep = 1;
  }
}

/**
 * Source `cols`' marks of the ids in `ids` (a map's keys, each slot given
 * its value, or a set's, each given true) this sweep: `labels` picks which
 * of its two. Null when its rows are to be looked up by id: packed columns
 * (slots by call, not by contact), or an id not where the source says.
 * Neither a set nor a map is added to during a sweep; what one lets go of
 * after its slots were marked, the caller tests (`_markedBoxState`).
 */
function _slotMarks(cols, ids, labels) {
  if (cols.packed) return null;
  let source = _sourceMarksByCols.get(cols);
  if (source === undefined) {
    source = new SourceMarks();
    _sourceMarksByCols.set(cols, source);
  }
  const marks = labels ? source.labels : source.boxes;
  if (marks.at === _slotMarkSweep && marks.of === ids) return marks;
  const value = marks.value;
  for (let k = 0; k < marks.markedCount; k++) {
    const slot = marks.marked[k];
    value[slot] = null;
    marks.sweep[slot] = 0;
  }
  marks.markedCount = 0;
  marks.at = 0;
  marks.of = null;
  if (marks.sweep.length < cols.capacity) {
    const sweep = new Uint32Array(cols.capacity);
    sweep.set(marks.sweep);
    marks.sweep = sweep;
  }
  if (marks.marked.length < ids.size)
    marks.marked = new Int32Array(ids.size * 2);
  _marking.cols = cols;
  _marking.marks = marks;
  _marking.labels = labels;
  _marking.lost = false;
  // A callback of the module's: iterating by entries makes an array each.
  ids.forEach(_markSlotOf);
  const lost = _marking.lost;
  _marking.cols = null;
  _marking.marks = null;
  if (lost) return null;
  marks.at = _slotMarkSweep;
  marks.of = ids;
  return marks;
}

/** What `_markSlotOf` marks into: a source's columns and their marks. */
const _marking = { cols: null, marks: null, labels: false, lost: false };

/** Mark the slot of `id` (a map's key with its `value`, or a set's). */
function _markSlotOf(value, id) {
  if (_marking.lost) return;
  const cols = _marking.cols;
  const marks = _marking.marks;
  const slot = cols.slotOf(id);
  if (slot < 0) return;
  if (cols.ids[slot] !== id) {
    _marking.lost = true;
    return;
  }
  marks.sweep[slot] = _slotMarkSweep;
  marks.value[slot] = _marking.labels ? true : value;
  marks.marked[marks.markedCount++] = slot;
}

/**
 * The state box marks hold for a source row (`slot`, its `sourceId`), as
 * its layer's states by id give it this sweep: undefined when none.
 */
function _markedBoxState(marks, slot, layerId, sourceId) {
  if (marks.sweep[slot] !== _slotMarkSweep) return undefined;
  const state = marks.value[slot];
  return state.active &&
    state.sourceId === sourceId &&
    state.layerId === layerId
    ? state
    : undefined;
}

/** Whether label marks hold a source row's id this sweep. */
function _markedLabel(marks, slot) {
  return marks.sweep[slot] === _slotMarkSweep;
}

function _acquireBoxState(layerId, sourceId) {
  let bySource = _boxStatesByLayer.get(layerId);
  if (!bySource) {
    bySource = new Map();
    _boxStatesByLayer.set(layerId, bySource);
  }
  let state = bySource.get(sourceId);
  if (state) return state;
  state = _boxStatePool.pop() || {
    active: false,
    gen: 0,
    layerId: '',
    sourceId: null,
    selected: false,
    selectedAt: 0,
    enterStartedAt: 0,
    exitStartedAt: Number.NEGATIVE_INFINITY,
    fadeStartAlpha: 0,
    cooldownUntil: 0,
    lostAt: Number.NEGATIVE_INFINITY,
    outside: 0,
    lastX: 0,
    lastY: 0,
    lastZ: 0,
    lastBaseHalfW: 11,
    lastBaseHalfH: 7,
    lastColor: '',
    lastType: '',
    lastBracketShape: BRACKET_SHAPE_CORNER,
    lastAdmissionAlpha: 1,
    lastSonarFactor: 1,
    lastSpotMatch: false,
    lastBracketAlpha: 1,
    lastCasing: false,
    lastAlert: false,
    lastSkipLabel: false,
    lastSpotRevision: 0,
    lastLayerSpotlit: false,
    lastStyleRevision: 0,
    seenStamp: 0,
    selectedStamp: 0,
    paintedStamp: 0,
  };
  state.active = true;
  state.gen = _boxStateGeneration;
  state.layerId = layerId;
  state.sourceId = sourceId;
  state.selected = false;
  state.selectedAt = 0;
  state.enterStartedAt = 0;
  state.exitStartedAt = Number.NEGATIVE_INFINITY;
  state.fadeStartAlpha = 0;
  state.cooldownUntil = 0;
  state.lostAt = Number.NEGATIVE_INFINITY;
  state.seenStamp = 0;
  state.selectedStamp = 0;
  state.paintedStamp = 0;
  bySource.set(sourceId, state);
  _boxActiveDirty = true;
  return state;
}

function _refreshBoxActiveList() {
  if (!_boxActiveDirty) return _boxActiveList;
  let index = 0;
  for (const bySource of _boxStatesByLayer.values()) {
    for (const state of bySource.values()) {
      _boxActiveList[index++] = state;
    }
  }
  _boxActiveList.length = index;
  _boxActiveDirty = false;
  return _boxActiveList;
}

function _boxTemporalAlpha(state, now) {
  if (state.selected) {
    const startA = Number.isFinite(state.fadeStartAlpha)
      ? state.fadeStartAlpha
      : 0.25;
    const age = now - state.enterStartedAt;
    if (age < 0) return startA > 0.25 ? startA : 0; // waiting for settle stagger
    if (age >= BOX_FADE_IN_MS) return 1;
    return startA + (1 - startA) * (age / BOX_FADE_IN_MS);
  }
  const exitStart = Number.isFinite(state.fadeStartAlpha)
    ? state.fadeStartAlpha
    : 1;
  if (Number.isFinite(state.lostAt)) {
    const age = now - state.lostAt;
    if (age < 0 || age >= BOX_LOST_FADE_MS) return 0;
    return exitStart * (1 - age / BOX_LOST_FADE_MS);
  }
  if (Number.isFinite(state.exitStartedAt)) {
    const age = now - state.exitStartedAt;
    if (age < 0 || age >= BOX_FADE_OUT_MS) return 0;
    return exitStart * (1 - age / BOX_FADE_OUT_MS);
  }
  return 0;
}

function _countAnimatingBoxes(now) {
  const list = _refreshBoxActiveList();
  let count = 0;
  for (let i = 0; i < list.length; i++) {
    const state = list[i];
    if (state.selected) {
      if (now < state.enterStartedAt + BOX_FADE_IN_MS) count++;
    } else if (Number.isFinite(state.lostAt)) {
      const age = now - state.lostAt;
      if (age >= 0 && age < BOX_LOST_FADE_MS) count++;
    } else if (Number.isFinite(state.exitStartedAt)) {
      const age = now - state.exitStartedAt;
      if (age >= 0 && age < BOX_FADE_OUT_MS) count++;
    }
  }
  return count;
}

function _recycleExpiredBoxStates(now) {
  const list = _refreshBoxActiveList();
  for (let i = 0; i < list.length; i++) {
    const state = list[i];
    if (state.selected) continue;
    const fadeDone = Number.isFinite(state.lostAt)
      ? now - state.lostAt >= BOX_LOST_FADE_MS
      : now - state.exitStartedAt >= BOX_FADE_OUT_MS;
    if (!fadeDone || now < state.cooldownUntil) continue;
    _retireBoxState(state);
  }
}

/**
 * Initializes detection inside the shared world-overlay host and stores
 * references to data layers. The host owns the canvas and render listener.
 * @param {object} viewer - The host the renderer is bound to. The
 *   world-overlay host hands each paint its camera; the renderer's occlusion
 *   probe, where it has one, tests depth-tested contacts.
 * @param {Array} layers - Data layer modules that may implement getDetectableObjects().
 * @param {Function} onModeChange - Callback invoked with the new mode label string on mode changes.
 * @param {Function} [runNavigation] - Shell navigation handoff for a group click.
 */
export function initDetection(viewer, layers, onModeChange, runNavigation) {
  _viewer = viewer;
  bindGroupClicks(viewer, runNavigation);
  if (_cockpitModeListener && typeof window !== 'undefined') {
    window.removeEventListener(
      'gev:cockpit-mode-changed',
      _cockpitModeListener,
    );
  }
  _hostLane?.unregister?.();
  _surfaceBracketLane?.unregister?.();
  _calloutLane?.unregister?.();
  _releaseKeptPaintState();
  _initLayers = Array.isArray(layers) ? layers.slice() : [];
  _rebuildActiveLayers();
  _dropOffLayers();
  _onModeChange = onModeChange;
  _recentReleases.length = _evictions.length = 0;
  for (const reason in _evictionCounts) _evictionCounts[reason] = 0;
  for (const reason in _releaseCounts) _releaseCounts[reason] = 0;
  _useOcclusionProbe(viewer);
  _debugBanner = detectionDebugRequested(
    typeof window !== 'undefined' ? window.location?.search : '',
  );
  _hostLayoutRevision = -1;
  _releaseBandMap(_ambientSurfaceBracketPaths);
  _releaseBandMap(_ambientBracketPaths);
  _releaseBandMap(_ambientOrbitalPaths);
  _releaseBandMap(_protectedBracketPaths);
  _calloutCount = 0;
  _resetMotionState();
  _clearBoxStates();
  _hostLane = registerWorldOverlayPaintLane('detection', _paintDetectionLane, {
    id: 'detection',
    active: _lanesWanted(),
    target: 'detection',
    shouldPaint: _shouldPaintDetectionLane,
  });
  // Surface-stratum ambient brackets (street traffic vehicles, ground markers)
  // replay in the 'detection' lane BEFORE ambient CCTV thumbnails so dense
  // traffic brackets stay strictly behind camera preview cards while retaining
  // normal-blend daytime contrast on the shared canvas.
  _surfaceBracketLane = registerWorldOverlayPaintLane(
    'detection',
    _paintSurfaceBracketLane,
    {
      id: 'detection-surface-brackets',
      active: _lanesWanted(),
      target: 'shared',
    },
  );
  // Registered in 'ambient-label' (whose custom painters run strictly AFTER
  // ambient CCTV thumbnails and strictly BEFORE ambient labels/cards) so live
  // Flight/Vessel/Satellite brackets, airport cluster badges, and callouts
  // remain on top of ambient CCTV thumbnails while still sitting below ordinary
  // overlay labels, cards, hover/active thumbnails, and the tracked readout.
  _calloutLane = registerWorldOverlayPaintLane(
    'ambient-label',
    _paintCalloutLane,
    {
      id: 'detection-callouts',
      active: _lanesWanted(),
      target: 'shared',
    },
  );
  _hostSurface = _hostLane.surface;
  _cockpitModeListener = (event) => {
    _cockpitActive = event?.detail?.active === true;
    const orbital = _cockpitActive && event.detail.layerId === 'satellites';
    if (_orbitalActive !== orbital) {
      _orbitalActive = orbital;
      _surfaceOcclusion.clear();
      _surfaceSuppressedKeys.clear();
      _occlusionProbe.reset();
    }
    // Entering, leaving, or hopping between subjects in Cockpit cuts the camera
    // abruptly; reset motion damping so the new windshield settles immediately.
    _resetMotionState();
    _labelSolveDirty = true;
    _hostLane?.requestPaint();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('gev:cockpit-mode-changed', _cockpitModeListener);
  }

  if (_unsubscribeSpotlight) {
    _unsubscribeSpotlight();
    _unsubscribeSpotlight = null;
  }
  _unsubscribeSpotlight = subscribeSpotlight(() => {
    _spotlightChanged = true;
    _labelSolveDirty = true;
    _hostLane?.requestPaint();
    governorRequestRender('detection-spotlight');
  });

  // Detection sits out the opening as it does a suspension (_lanesWanted).
  _unsubscribeOpening?.();
  _unsubscribeOpening = subscribeOpeningState((active) => {
    _syncSurfaceVisibility();
    _setLanesActive(_lanesWanted());
    if (active) return;
    _labelSolveDirty = true;
    _hostLane?.requestPaint();
    governorRequestRender('detection-opening-ended');
  });

  setProtectedBracketLookup(lookupDetectionBracketForEntity);
  setLiveContactLookup(_overlapsLiveContact);
  setDetectionStyle('normal');
  _unsubscribeLook = onOverlayLook(_onOverlayLook);
  _syncSurfaceVisibility();
  console.log('[Detection] Initialized');
}

/**
 * Rebuild the active `_layers` list from explicit `initDetection` layers and
 * reconciled `_managedLayers`. Managed entries supersede explicit init layers
 * sharing the same id or module reference so manager lifecycle (`enabled`,
 * replacement, unregistration) stays authoritative.
 */
function _rebuildActiveLayers() {
  const managedIds = new Set();
  const managedMods = new Set();
  for (let i = 0; i < _managedLayers.length; i++) {
    const entry = _managedLayers[i];
    if (entry.id) managedIds.add(entry.id);
    managedMods.add(entry._module ?? entry);
  }
  const next = [];
  for (let i = 0; i < _initLayers.length; i++) {
    const entry = _initLayers[i];
    if (!entry) continue;
    const mod = entry._module ?? entry;
    if (managedMods.has(mod) || _everManagedMods.has(mod)) continue;
    if (entry.id && (managedIds.has(entry.id) || _everManagedIds.has(entry.id)))
      continue;
    next.push(entry);
  }
  for (let i = 0; i < _managedLayers.length; i++) {
    next.push(_managedLayers[i]);
  }
  _layers = next;
}

/**
 * Whether `mod` gives detection anything: objects (`getDetectableObjects`)
 * or a source of columns (`getDetectionSource`), or both.
 */
function _isDetectableModule(mod) {
  return (
    !!mod &&
    (typeof mod.getDetectableObjects === 'function' ||
      typeof mod.getDetectionSource === 'function')
  );
}

/**
 * Wrap a detectable layer module with its resolved id and optional live
 * DataManager record (for `enabled` gating).
 * @param {object} mod
 * @param {string|undefined} explicitId
 * @param {object|null} record
 * @returns {object}
 */
function _makeDetectionLayerEntry(mod, explicitId, record) {
  const resolvedId = explicitId || mod.id;
  if (!record && (!resolvedId || mod.id === resolvedId)) {
    return mod;
  }
  return {
    id: resolvedId,
    _module: mod,
    _record: record || null,
    getDetectableObjects:
      typeof mod.getDetectableObjects === 'function'
        ? (opts) => mod.getDetectableObjects(opts)
        : undefined,
    // A layer's detection source (`getDetectionSource`) is carried through,
    // so a managed layer reads its port as it does registered directly.
    getDetectionSource:
      typeof mod.getDetectionSource === 'function'
        ? (query) => mod.getDetectionSource(query)
        : undefined,
    getDetectableObjectById:
      typeof mod.getDetectableObjectById === 'function'
        ? (id, pass) => mod.getDetectableObjectById(id, pass)
        : undefined,
    getTrackedDetectableObject:
      typeof mod.getTrackedDetectableObject === 'function'
        ? (pass) => mod.getTrackedDetectableObject(pass)
        : undefined,
  };
}

/**
 * Reconcile or merge detectable layer modules into the active detection layer
 * registry.
 * - When given a `Map<id, { module, enabled? }>` (such as `dataManager.layers`),
 *   reconciles manager-owned entries authoritatively by layer id (adding new
 *   layers, replacing swapped instances, and removing unregistered ones) and
 *   tracks each record's live `enabled` flag.
 * - When given an Array/iterable of layer modules or `{ id, module }` records,
 *   merges them into the managed registry deduplicated by id/module reference.
 *
 * Registrations made before `initDetection()` are preserved across
 * initialization and cleared on `destroyDetection()`.
 * @param {Iterable|Map|Array} layers - Candidate layer modules or entries.
 * @returns {number} Count of newly added or replaced detectable layers.
 */
export function registerDetectionLayers(layers) {
  if (!layers) return 0;
  const isMap = layers instanceof Map;
  const entries = isMap
    ? layers.entries()
    : typeof layers[Symbol.iterator] === 'function'
      ? layers
      : null;
  if (!entries) return 0;

  if (isMap) {
    const prevById = new Map();
    const prevMods = new Set();
    for (let i = 0; i < _initLayers.length; i++) {
      const existing = _initLayers[i];
      if (!existing) continue;
      prevMods.add(existing._module ?? existing);
    }
    for (let i = 0; i < _managedLayers.length; i++) {
      const existing = _managedLayers[i];
      const mod = existing._module ?? existing;
      if (existing.id) prevById.set(existing.id, mod);
      prevMods.add(mod);
    }
    const nextManaged = [];
    const seenIds = new Set();
    const seenMods = new Set();
    let added = 0;
    let changed = false;

    for (const [id, record] of entries) {
      const mod = record?.module ?? record;
      if (id) _everManagedIds.add(id);
      if (mod && typeof mod === 'object') _everManagedMods.add(mod);
      if (!_isDetectableModule(mod)) continue;
      const resolvedId = id || mod.id;
      if (resolvedId) _everManagedIds.add(resolvedId);
      if (seenMods.has(mod) || (resolvedId && seenIds.has(resolvedId))) {
        continue;
      }
      if (resolvedId) seenIds.add(resolvedId);
      seenMods.add(mod);
      const prevMod = resolvedId ? prevById.get(resolvedId) : undefined;
      if (prevMod !== mod && !prevMods.has(mod)) {
        added++;
        changed = true;
      } else if (prevMod !== undefined && prevMod !== mod) {
        added++;
        changed = true;
      }
      nextManaged.push(
        _makeDetectionLayerEntry(
          mod,
          resolvedId,
          record && typeof record === 'object' && 'module' in record
            ? record
            : null,
        ),
      );
    }

    if (nextManaged.length !== _managedLayers.length) {
      changed = true;
    } else if (!changed) {
      for (let i = 0; i < nextManaged.length; i++) {
        const a = nextManaged[i];
        const b = _managedLayers[i];
        if (
          (a._module ?? a) !== (b._module ?? b) ||
          a.id !== b.id ||
          a._record !== b._record
        ) {
          changed = true;
          break;
        }
      }
    }

    _managedLayers = nextManaged;
    _rebuildActiveLayers();
    _dropOffLayers();
    if (changed) {
      _labelSolveDirty = true;
      _hostLane?.requestPaint();
    }
    return added;
  }

  let added = 0;
  // A module taken from another id (`modIndex`), whatever comes of it.
  let moved = false;
  for (const raw of entries) {
    let explicitId;
    let mod;
    let record = null;
    if (raw && typeof raw === 'object' && 'module' in raw) {
      explicitId = raw.id;
      mod = raw.module;
      record = raw;
    } else {
      mod = raw;
    }
    if (!_isDetectableModule(mod)) continue;
    const resolvedId = explicitId || mod.id;
    let matchedIndex = -1;
    let modIndex = -1;
    for (let i = 0; i < _managedLayers.length; i++) {
      const existing = _managedLayers[i];
      if ((existing._module ?? existing) === mod) modIndex = i;
      else if (resolvedId && existing.id === resolvedId && matchedIndex < 0)
        matchedIndex = i;
    }
    if (modIndex >= 0) {
      // Registered already: under this id, nothing changes; under another,
      // the later registration wins (a module is under one id only: two
      // would share its packed columns).
      if (!resolvedId || _managedLayers[modIndex].id === resolvedId) continue;
      _managedLayers.splice(modIndex, 1);
      moved = true;
      if (matchedIndex > modIndex) matchedIndex--;
    }
    if (matchedIndex < 0) {
      let inInit = false;
      for (let i = 0; i < _initLayers.length; i++) {
        const existing = _initLayers[i];
        if ((existing?._module ?? existing) === mod) {
          inInit = true;
          break;
        }
      }
      // Moved here from another id (`modIndex`), it is registered here.
      if (inInit && !record && modIndex < 0) continue;
    }
    const entry = _makeDetectionLayerEntry(mod, resolvedId, record);
    if (matchedIndex >= 0) {
      _managedLayers[matchedIndex] = entry;
    } else {
      _managedLayers.push(entry);
    }
    added++;
  }
  if (added > 0 || moved) {
    _rebuildActiveLayers();
    _dropOffLayers();
    _labelSolveDirty = true;
    _hostLane?.requestPaint();
  }
  return added;
}

/**
 * Empty the containers kept between paints. They hold the last paint's
 * contacts (the layers' own objects and the candidates made from them), so
 * whenever no paint will refill them — detection off, torn down, or a paint
 * that found nothing — they are emptied rather than keeping those alive.
 */
function _releaseKeptPaintState() {
  _listingSource = null;
  _bracketGroups.clear();
  _releaseRows();
  _releaseOrbitalSlots();
  _collectedAllGlyphs = false;
  _collectedRanges.length = 0;
  _hasMovingGlyphs = false;
  _candidateMap.clear();
  _renderEntries.length = 0;
  _selectedIdentities.clear();
  _renderIdentities.clear();
  _iconObstacleHash.clear();
  _liveContactObstacleHash.clear();
  _airScreenCount = 0;
  _airRectCount = 0;
  _airScreenHash.clear();
  _vesselAirCount = 0;
  _airCacheCount = 0;
  _airCacheLayerIds.length = 0;
  _airCacheSourceIds.length = 0;
  _airCachePositions.length = 0;
  _airCacheCols.length = 0;
  _airCacheMods.length = 0;
  _airSpanIds.length = 0;
  _airSpanMods.length = 0;
  _airSpanCount = 0;
  _airCheckObj.position = null;
  _iconRectCount = 0;
  _protectedIconCount = 0;
  _protectedIconLayerIds.length = 0;
  _protectedIconSourceIds.length = 0;
  _releaseSweepRefs();
}

function _recordProtectedIcon(sx, sy, halfW, halfH, layerId, sourceId) {
  const idx = _protectedIconCount++;
  if (_protectedIconXs.length < _protectedIconCount) {
    let cap = _protectedIconXs.length;
    while (cap < _protectedIconCount) cap *= 2;
    const nextX = new Float64Array(cap);
    const nextY = new Float64Array(cap);
    const nextW = new Float64Array(cap);
    const nextH = new Float64Array(cap);
    nextX.set(_protectedIconXs);
    nextY.set(_protectedIconYs);
    nextW.set(_protectedIconHalfWs);
    nextH.set(_protectedIconHalfHs);
    _protectedIconXs = nextX;
    _protectedIconYs = nextY;
    _protectedIconHalfWs = nextW;
    _protectedIconHalfHs = nextH;
  }
  _protectedIconXs[idx] = sx;
  _protectedIconYs[idx] = sy;
  _protectedIconHalfWs[idx] = halfW;
  _protectedIconHalfHs[idx] = halfH;
  _protectedIconLayerIds[idx] = layerId;
  _protectedIconSourceIds[idx] = sourceId;
}

// `_addIconObstacle`'s numbers (x, y, half width, half height), written by
// its caller just before the call: passed as numbers they would be boxed.
const _obstacleArgs = new Float64Array(4);
// A glyph's x, y, half width and half height for `_bracketGroups.sampleAt`.
const _glyphArgs = new Float64Array(4);
// An off-screen contact's x, y, half width and half height for
// `_bracketGroups.sampleAt`.
const _sampleBox = new Float64Array(4);
// A contact's label (x, y) in, its keyhole alpha out, then the bracket
// alpha (keyholeFadeAlphaAt, detectionBracketAlphaAt): numbers passed or
// returned per contact would be boxed.
const _alphaSlots = new Float64Array(5);

function _addIconObstacle(layerId, sourceId) {
  const sx = _obstacleArgs[0];
  const sy = _obstacleArgs[1];
  const halfW = _obstacleArgs[2];
  const halfH = _obstacleArgs[3];
  const hw = halfW < 11 ? halfW : 11;
  const hh = halfH < 9 ? halfH : 9;
  const idx = _iconRectCount++;
  let rect = _iconRectPool[idx];
  if (!rect) {
    rect = new CornerRect();
    _iconRectPool[idx] = rect;
  }
  rect.x = sx - hw;
  rect.y = sy - hh;
  rect.w = hw * 2;
  rect.h = hh * 2;
  _iconObstacleHash.addTagged(rect, layerId, sourceId);
  if (LIVE_CONTACT_LAYER_IDS.has(layerId)) {
    _liveContactObstacleHash.add(rect);
  }
}

/** Zero-allocation overlap query for static z4 surface markers yielding to live moving contacts. */
function _overlapsLiveContact(rect) {
  if (_mode === MODE_OFF || _suspended || !rect) return false;
  return (
    _airScreenHash.collides(rect, 3) ||
    _liveContactObstacleHash.collides(rect, 3)
  );
}

/** Release the host lane and all retained detection runtime state. */
export function destroyDetection() {
  _viewer = null;
  stopGroupClicks();
  _clearCyberSonarRenderTimer();
  setProtectedBracketLookup(null);
  setLiveContactLookup(null);
  if (_unsubscribeSpotlight) {
    _unsubscribeSpotlight();
    _unsubscribeSpotlight = null;
  }
  _unsubscribeOpening?.();
  _unsubscribeOpening = null;
  _unsubscribeLook?.();
  _unsubscribeLook = null;
  if (_cockpitModeListener && typeof window !== 'undefined') {
    window.removeEventListener(
      'gev:cockpit-mode-changed',
      _cockpitModeListener,
    );
  }
  _cockpitModeListener = null;
  _cockpitActive = false;
  _orbitalActive = false;
  _debugBanner = false;
  if (_hostSurface) _hostSurface.style.display = 'none';
  _hostLane?.unregister?.();
  _hostLane = null;
  _surfaceBracketLane?.unregister?.();
  _surfaceBracketLane = null;
  _calloutLane?.unregister?.();
  _calloutLane = null;
  _releaseBandMap(_ambientSurfaceBracketPaths);
  _releaseBandMap(_ambientBracketPaths);
  _releaseBandMap(_ambientOrbitalPaths);
  _releaseBandMap(_protectedBracketPaths);
  _hasLastPaintedVP = false;
  _currentGlassWeight = 0;
  _primaryColorCache.clear();
  _calloutCount = 0;
  _initLayers = [];
  _managedLayers = [];
  _packedByMod.clear();
  _everManagedIds.clear();
  _everManagedMods = new WeakSet();
  _layers = [];
  _onModeChange = null;
  _hostCanvas = null;
  _hostSurface = null;
  _ctx = null;
  _mode = MODE_OFF;
  _suspended = false;
  _suspendReasons.clear();
  _suspendReason = '';
  _labelArbiter.clear();
  _surfaceOcclusion.clear();
  _surfaceSuppressedKeys.clear();
  _clearBoxStates();
  _resetMotionState();
  _releaseKeptPaintState();
  _useOcclusionProbe(null);
  _lastLabelSolve[0] = 0;
  _labelSolveDirty = true;
  _lastDiagnostics = null;
  _lastSolveSnapshot = { demandByLayer: {}, cohortByLayer: {}, cohortCount: 0 };
  _hostLayoutRevision = -1;
  _charWidth = 0;
  _frameCount = 0;
  _lastRenderMs = 0;
  _lastPaintMs = 0;
  _lastSolveMs = 0;
  _throttleSkipCount = 0;
  _lastCyberSonarPaintAt = Number.NEGATIVE_INFINITY;
}

function _clearCyberSonarRenderTimer() {
  if (_cyberSonarRenderTimer != null) {
    globalThis.clearTimeout?.(_cyberSonarRenderTimer);
    _cyberSonarRenderTimer = null;
  }
}

function _clearCooldownRetryTimer() {
  if (_cooldownRetryTimer != null) {
    globalThis.clearTimeout?.(_cooldownRetryTimer);
    _cooldownRetryTimer = null;
  }
  _cooldownRetryAt = Number.POSITIVE_INFINITY;
}

function _scheduleCooldownRetry(targetMs, nowMs) {
  if (!Number.isFinite(targetMs)) {
    _clearCooldownRetryTimer();
    return;
  }
  if (_cooldownRetryTimer != null && _cooldownRetryAt <= targetMs + 1) {
    return;
  }
  _clearCooldownRetryTimer();
  _cooldownRetryAt = targetMs;
  if (!globalThis.setTimeout) return;
  const delay = Math.max(16, Math.ceil(targetMs - nowMs));
  _cooldownRetryTimer = globalThis.setTimeout(() => {
    _cooldownRetryTimer = null;
    _cooldownRetryAt = Number.POSITIVE_INFINITY;
    if (_mode !== MODE_OFF && !_suspended) {
      _labelSolveDirty = true;
      _hostLane?.requestPaint();
      governorRequestRender('detection-cooldown-retry');
    }
  }, delay);
  _cooldownRetryTimer?.unref?.();
}

function _scheduleCyberSonarRender(nowMs) {
  if (_cyberSonarRenderTimer != null || !globalThis.setTimeout) return;
  const delay = cyberSonarFrameDelay(_lastCyberSonarPaintAt, nowMs);
  _cyberSonarRenderTimer = globalThis.setTimeout(() => {
    _cyberSonarRenderTimer = null;
    if (isCyberSonarActive()) {
      governorRequestRender('cyber-sonar-cadence');
    }
  }, delay);
}

/**
 * Clamps a numeric value between min and max (inclusive).
 * @param {number} value - The value to clamp.
 * @param {number} min - Lower bound.
 * @param {number} max - Upper bound.
 * @returns {number} The clamped value.
 */
function _clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function _modeForDensity(densityPct = _densityPct) {
  return MODE_LABELS.indexOf(profileForDensity(densityPct));
}

/** Toggles detection Off/restore without cycling an independent mode. */
export function cycleMode() {
  if (_mode === MODE_OFF) {
    _mode = _lastNonOffMode || _modeForDensity();
  } else {
    _lastNonOffMode = _mode;
    _mode = MODE_OFF;
  }
  _applyModeState();
}

/**
 * Sets the detection mode by label string. Accepts current names and legacy aliases.
 * @param {string} modeLabel - Mode name (e.g. 'SPARSE', 'PANOPTIC', 'OFF', or legacy 'SURVEY'/'GOD').
 */
export function setMode(modeLabel) {
  if (!modeLabel) return;
  const target = _normalizeModeLabel(modeLabel);
  if (!target) return;
  if (target === 'OFF') {
    if (_mode !== MODE_OFF) _lastNonOffMode = _mode;
    _mode = MODE_OFF;
  } else {
    const requestedDensity = defaultDensityForProfile(target);
    if (profileForDensity(_densityPct) !== target)
      _densityPct = requestedDensity;
    _mode = _modeForDensity();
    _lastNonOffMode = _mode;
  }
  _labelSolveDirty = true;
  _applyModeState();
}

/**
 * Returns the current detection mode as a human-readable label.
 * @returns {string} One of 'OFF', 'SPARSE', 'BALANCED', or 'DENSE'.
 */
export function getMode() {
  return MODE_LABELS[_mode];
}

/**
 * Suspends the detection lane: nothing is solved or painted, and the boxes the
 * icon sets draw are hidden, until every reason it was suspended for is
 * resumed. A scene transition suspends it while it flies; a host suspends it
 * while it hides the overlay, so no frame pays for what nobody sees.
 * @param {string} [reason='transition'] - Why, shown in the mode banner; resumed by the same reason.
 */
export function suspendDetection(reason = 'transition') {
  const why = String(reason || 'transition');
  _suspendReasons.add(why);
  _suspended = true;
  _suspendReason = why;
  _syncSurfaceVisibility();
  _setLanesActive(false);
}

/**
 * Resumes detection after `suspendDetection(reason)`: it paints again once no
 * other reason holds it.
 * @param {string} [reason='transition'] - The reason it was suspended for.
 */
export function resumeDetection(reason = 'transition') {
  _suspendReasons.delete(String(reason || 'transition'));
  if (_suspendReasons.size > 0) {
    for (const why of _suspendReasons) _suspendReason = why;
    return;
  }
  _suspended = false;
  _suspendReason = '';
  _syncSurfaceVisibility();
  _setLanesActive(_lanesWanted());
}

/**
 * Whether detection's lanes should paint: a mode is on, nothing suspended it,
 * and no opening plays. The opening flies in from far out; callouts solved and
 * painted for contacts racing across its frames would cost those frames time
 * while nobody can read them, so detection sits it out as it does a suspension
 * and paints on the frame after it ends (the subscription in initDetection).
 */
function _lanesWanted() {
  return _mode !== MODE_OFF && !_suspended && !openingPlaying();
}

/**
 * Detection owns two host lanes that must arm and disarm together: the
 * screen-blended sensor surface and the shared normal-blend callout lane.
 * Letting them diverge would leave callouts painted over a dead sensor field
 * (or brackets with no callsigns).
 * @param {boolean} active
 */
function _setLanesActive(active) {
  const next = active === true;
  _hostLane?.setActive(next);
  _surfaceBracketLane?.setActive(next);
  _calloutLane?.setActive(next);
  if (!next) {
    _bracketGroups.clear();
    _releaseBandMap(_ambientSurfaceBracketPaths);
    _releaseBandMap(_ambientBracketPaths);
    _releaseBandMap(_ambientOrbitalPaths);
    _releaseBandMap(_protectedBracketPaths);
    _calloutCount = 0;
  }
}

/**
 * Checks whether overlay rendering is currently suspended.
 * @returns {boolean} True if suspended.
 */
export function isDetectionSuspended() {
  return _suspended;
}

/**
 * Adjusts runtime tuning parameters for the detection overlay.
 * @param {Object} [options={}] - Tuning options.
 * @param {number} [options.densityPct] - Density percentage canonicalized to 0/25/50/75/100.
 * @param {'ELASTIC'|'WEIGHTED'} [options.allocationStrategy] - Layer-capacity split policy.
 */
export function setDetectionTuning(options = {}) {
  let modeChanged = false;
  if (
    typeof options.densityPct === 'number' &&
    Number.isFinite(options.densityPct)
  ) {
    const nextDensity = canonicalizeDensity(options.densityPct);
    if (nextDensity !== _densityPct) {
      _densityPct = nextDensity;
      if (_mode !== MODE_OFF) {
        _mode = _modeForDensity();
        _lastNonOffMode = _mode;
        modeChanged = true;
      } else {
        _lastNonOffMode = _modeForDensity();
      }
      _labelSolveDirty = true;
    }
  }
  if (options.allocationStrategy != null) {
    const nextStrategy = normalizeAllocationStrategy(
      options.allocationStrategy,
      _allocationStrategy,
    );
    if (nextStrategy !== _allocationStrategy) {
      _allocationStrategy = nextStrategy;
      _labelSolveDirty = true;
    }
  }
  if (modeChanged && _onModeChange) _onModeChange(MODE_LABELS[_mode]);
  _hostLane?.requestPaint();
}

/**
 * Returns the current runtime tuning state.
 * @returns {{densityPct: number, allocationStrategy: 'ELASTIC'|'WEIGHTED'}} Current tuning.
 */
export function getDetectionTuning() {
  return { densityPct: _densityPct, allocationStrategy: _allocationStrategy };
}

/**
 * Tell detection that the set of detectable objects may have changed.
 *
 * Detection PULLS its candidates (`getDetectableObjects()`) on each paint, so a
 * layer that swaps its contents does not announce itself — and the label solve
 * behind those candidates runs on a private 125 ms throttle. Between the two, a
 * layer tick that requested exactly ONE frame in idle mode could be consumed by
 * a paint that declined to re-solve, leaving the departed contact labelled and
 * the arriving one unlabelled with nothing left to ask for another frame.
 *
 * Marking the solve dirty makes that single requested frame do the work it was
 * requested for. It is called from discrete layer events only — a poll tick or a
 * visibility change, seconds apart — never per frame, so it cannot reintroduce a
 * hot loop. It deliberately does NOT request a render itself: the caller already
 * does that, and detection asking again would double the request.
 *
 * @param {string} [reason] - Diagnostic label for the caller's benefit.
 * @returns {void}
 */
export function markDetectionSourcesChanged(reason = 'sources-changed') {
  // A layer switched off or taken away is let go of now, not at the next
  // collection (which a still scene may never paint).
  _dropOffLayers();
  if (_mode === MODE_OFF) return;
  _labelSolveDirty = true;
  if (_lastDiagnostics) _lastDiagnostics.lastSourceChangeReason = reason;
}

/** Read-only diagnostics for unit/browser QA. */
export function getDetectionDiagnostics() {
  if (!_lastDiagnostics) return null;
  const result = JSON.parse(JSON.stringify(_lastDiagnostics));
  result.labeledKeys = Array.from(_labelArbiter.selectedKeys);
  // Readback only: expose painted plates with exact IDs & committed sides so
  // replay QA can verify per-ID painted continuity. Zero cost on normal frames.
  result.bracketGroups = _bracketGroups.badges.map((c) => ({
    key: c.key,
    level: _bracketGroups.level,
    count: c.count,
    x: c.x,
    y: c.y,
  }));
  result.labelReleasesByReason = { ..._releaseCounts };
  result.evictions = {
    byReason: { ..._evictionCounts },
    recent: _evictions.map((event) => ({ ...event })),
  };
  result.recentLabelReleases = _recentReleases.map((row) => ({ ...row }));
  for (const reason in _releaseCounts) _releaseCounts[reason] = 0;
  result.calloutRects = _calloutPool
    .slice(0, _calloutCount)
    .filter((row) => row.paintAlpha > 0.001)
    .map(({ x, y, w, h, paintAlpha, layerId, sourceId, side }) => ({
      x,
      y,
      w,
      h,
      alpha: paintAlpha,
      layerId,
      sourceId,
      side,
    }));
  return result;
}

function _publishDiagnostics() {
  if (!_hostCanvas?.dataset || !_lastDiagnostics) return;
  const dataset = _hostCanvas.dataset;
  dataset.profile = _lastDiagnostics.profile || 'OFF';
  dataset.densityPct = String(_lastDiagnostics.densityPct ?? _densityPct);
  dataset.allocationStrategy =
    _lastDiagnostics.allocationStrategy || _allocationStrategy;
  dataset.solveRevision = String(_lastDiagnostics.solveRevision ?? 0);
  dataset.viewRegime = String(_lastDiagnostics.viewRegime || '');
  dataset.boxBudget = String(_lastDiagnostics.boxBudget ?? 0);
  dataset.boxCount = String(_lastDiagnostics.boxCount ?? 0);
  dataset.contactCount = String(_lastDiagnostics.contactCount ?? 0);
  dataset.motionState = String(_lastDiagnostics.motionState || 'REST');
  dataset.labelFill = String(_lastDiagnostics.labelFill ?? 0);
  dataset.labelLimit = String(_lastDiagnostics.labelLimit || 'demand');
  dataset.collectiveLabelBudget = String(
    _lastDiagnostics.collectiveLabelBudget ?? 0,
  );
  dataset.selectedCount = String(_lastDiagnostics.selectedCount ?? 0);
  dataset.fadingCount = String(_lastDiagnostics.fadingCount ?? 0);
  dataset.paintMs = String(_lastDiagnostics.paintMs ?? 0);
  dataset.solveMs = String(_lastDiagnostics.solveMs ?? 0);
  dataset.frameTotalMs = String(_lastDiagnostics.frameTotalMs ?? 0);
  // Gate heavy JSON DOM serializations behind `?detectDebug=1` so normal
  // production frames avoid 7× JSON.stringify allocations on every solve.
  if (!_debugBanner) return;
  dataset.boxesByLayer = JSON.stringify(_lastDiagnostics.boxesByLayer || {});
  dataset.labelsByLayer = JSON.stringify(_lastDiagnostics.labelsByLayer || {});
  dataset.entitlementByLayer = JSON.stringify(
    _lastDiagnostics.entitlementByLayer || {},
  );
  dataset.labeledKeys = JSON.stringify(_lastDiagnostics.labeledKeys || []);
  dataset.labelAlphaByKey = JSON.stringify(
    _lastDiagnostics.labelAlphaByKey || {},
  );
  dataset.bracketOpacityCounts = JSON.stringify(
    _lastDiagnostics.bracketOpacityCounts || {},
  );
  dataset.keyholeRadius = String(_lastDiagnostics.keyholeRadius ?? 0);
  dataset.keyholeFeatherPx = String(_lastDiagnostics.keyholeFeatherPx ?? 0);
  dataset.demandByLayer = JSON.stringify(_lastDiagnostics.demandByLayer || {});
  dataset.cohortByLayer = JSON.stringify(_lastDiagnostics.cohortByLayer || {});
  dataset.placementBuildCount = String(
    _lastDiagnostics.placementBuildCount ?? 0,
  );
  dataset.observationCount = String(_lastDiagnostics.observationCount ?? 0);
  dataset.throttleSkipCount = String(_lastDiagnostics.throttleSkipCount ?? 0);
}

/**
 * Switches the visual theme for detection's host paint lane.
 * @param {string} styleName - Theme key from THEME_MAP (e.g. 'retro', 'surveillance', 'thermal').
 *   Falls back to '_default' for unrecognized names.
 */
export function setDetectionStyle(styleName) {
  const previous = _theme;
  _themeName = styleName || 'normal';
  _theme = THEME_MAP[_themeName] || THEME_MAP._default;
  if (_theme !== previous) _styleRevision++;
  _primaryColorCache.clear();
  // Resolve the plate fills once per style change. The callout painter reads
  // these strings directly, so the hot path never builds a colour.
  _platePaint = _theme.calloutPlate || THEME_MAP._default.calloutPlate;
  _platePaintSpace = _theme.calloutPlateSpace || _platePaint;
  _applySurfaceTheme();
  setOverlayTheme(_themeName);
  // Host invalidation is frame-global, so one request repaints both lanes.
  _hostLane?.requestPaint();
}

/** The page changed theme: its brackets and labels are drawn again in it. */
function _onOverlayLook() {
  _styleRevision++;
  setDetectionStyle(_themeName);
}

function _applySurfaceTheme() {
  if (!_hostSurface) return;
  _hostSurface.style.mixBlendMode = _theme.blend;
  // This exact CSS chain is one compositor pass over the finished layer.
  _hostSurface.style.filter = `${_theme.filter} drop-shadow(0 0 ${GLOW_PX}px ${_theme.glow})`;
}

function _syncSurfaceVisibility() {
  // Detection does NOT hold continuous render. It repaints on CHANGE — every
  // mode/suspend/tuning transition routes through this chokepoint or through
  // `_hostLane.requestPaint()`, both of which ask the governor for a frame — and
  // owes itself follow-up frames only while a bounded animation is in flight
  // (see `detectionRenderDemand.js` for why a hold was wrong here, and why
  // removing it is safe).
  governorRequestRender('detection-visibility');
  if (!_hostSurface) return;
  _hostSurface.style.display = _mode === MODE_OFF ? 'none' : 'block';
  _hostSurface.style.opacity = _suspended || openingPlaying() ? '0' : '1';
}

/**
 * Returns the active theme's key colors so other overlays (e.g. the tracked-target
 * readout) can match the current visual mode (cyan/green/amber/white-hot).
 * @returns {{label: string, line: string, dim: string, glow: string, labelBg: string}}
 */
export function getDetectionTheme() {
  return {
    label: _theme.label,
    line: _theme.line,
    dim: _theme.dim || _theme.label,
    glow: _theme.glow,
    labelBg: _theme.labelBg,
  };
}

/**
 * Normalizes a mode label string, resolving legacy aliases to current names.
 * @param {string} label - Raw mode label (case-insensitive).
 * @returns {string|null} Canonical mode label or null if unrecognized.
 */
function _normalizeModeLabel(label) {
  const upper = String(label).toUpperCase();
  if (LEGACY_MODE_ALIAS[upper]) return LEGACY_MODE_ALIAS[upper];
  if (MODE_LABELS.includes(upper)) return upper;
  return null;
}

/**
 * Applies the current mode to the registered host lane.
 */
function _applyModeState() {
  const label = MODE_LABELS[_mode];
  if (_mode === MODE_OFF) {
    _syncSurfaceVisibility();
    _setLanesActive(false);
    _labelArbiter.clear();
    _surfaceOcclusion.clear();
    _surfaceSuppressedKeys.clear();
    _clearBoxStates();
    _resetMotionState();
    _releaseKeptPaintState();
    _occlusionProbe.reset();
    _lastLabelSolve[0] = 0;
    _labelSolveDirty = true;
    _lastSolveSnapshot = {
      demandByLayer: {},
      cohortByLayer: {},
      cohortCount: 0,
    };
  } else {
    _enableTime = _nowMs(); // restart the subtle fade-in on (re)activation
    _syncSurfaceVisibility();
    _setLanesActive(_lanesWanted());
    _labelSolveDirty = true;
  }

  if (_onModeChange) _onModeChange(label);
  console.log(`[Detection] Mode: ${label}`);
}

/**
 * Host gate for the shipped pathological-load relief valve. Returning false
 * preserves the dedicated surface's previous pixels while every shared lane
 * continues through the same host frame.
 */
function _shouldPaintDetectionLane(frame) {
  if (_mode === MODE_OFF || _suspended) return false;
  let cameraMoved = false;
  const vp = frame.viewProjectionMatrix;
  if (_hasLastPaintedVP && vp) {
    for (let i = 0; i < 16; i++) {
      if (vp[i] !== _lastPaintedVP[i]) {
        cameraMoved = true;
        break;
      }
    }
  }
  const sensor = frame.sensor || NO_SENSOR;
  const opticsChanged =
    sensor.k1 !== _paintedSensorK1 ||
    sensor.k2 !== _paintedSensorK2 ||
    sensor.tube !== _paintedSensorTube;
  const layoutChanged =
    frame.layoutRevision !== _hostLayoutRevision ||
    frame.cameraMoveEnd === true ||
    cameraMoved ||
    opticsChanged;
  const nowMs = Number.isFinite(frame.timestamp) ? frame.timestamp : _nowMs();
  _frameCount++;
  if (isCyberSonarActive()) {
    const sonarDelay = cyberSonarFrameDelay(_lastCyberSonarPaintAt, nowMs);
    if (!layoutChanged && sonarDelay > 0) {
      _scheduleCyberSonarRender(nowMs);
      return false;
    }
  } else {
    _clearCyberSonarRenderTimer();
    _lastCyberSonarPaintAt = Number.NEGATIVE_INFINITY;
  }
  // A skip is a deferral, never a cancellation: every skipped paint requests
  // the next frame.
  if (
    shouldSkipDetectionPaint({
      layoutChanged,
      movingGlyphs: _hasMovingGlyphs || _labelSolveDirty || _orbitalActive,
      lastPaintMs: _lastPaintMs,
      frameCount: _frameCount,
    })
  ) {
    _throttleSkipCount++;
    if (_lastDiagnostics)
      _lastDiagnostics.throttleSkipCount = _throttleSkipCount;
    governorRequestRender('detection-paint-skipped');
    return false;
  }
  return true;
}

/** Paint detection into the host-owned blend-isolation target. */
function _paintDetectionLane(frame) {
  if (_mode === MODE_OFF || _suspended) return;
  _ctx = frame.ctx;
  _hostCanvas = frame.canvas;
  if (_hostSurface !== frame.surface) {
    _hostSurface = frame.surface;
    _applySurfaceTheme();
    _syncSurfaceVisibility();
  }
  if (frame.layoutRevision !== _hostLayoutRevision) {
    _hostLayoutRevision = frame.layoutRevision;
    _labelSolveDirty = true;
  }
  _sensor = frame.sensor || NO_SENSOR;
  if (
    _sensor.k1 !== _paintedSensorK1 ||
    _sensor.k2 !== _paintedSensorK2 ||
    _sensor.tube !== _paintedSensorTube
  ) {
    // The lens moved every contact on screen: place the labels again.
    _paintedSensorK1 = _sensor.k1;
    _paintedSensorK2 = _sensor.k2;
    _paintedSensorTube = _sensor.tube;
    _labelSolveDirty = true;
  }
  const start = performance.now();
  const result = _drawOverlay(frame) || {
    didSolve: false,
    solveMs: 0,
    fadingCount: 0,
    animatingCount: 0,
    animatingBoxCount: 0,
    solvePending: false,
  };
  _lastRenderMs = performance.now() - start;
  _lastSolveMs = result.solveMs || 0;
  _lastPaintMs = Math.max(0, _lastRenderMs - _lastSolveMs);
  const nowMs = Number.isFinite(frame.timestamp) ? frame.timestamp : _nowMs();
  if (isCyberSonarActive() && _lastDiagnostics?.visibleCount > 0) {
    _lastCyberSonarPaintAt = nowMs;
    _scheduleCyberSonarRender(nowMs);
  } else {
    _clearCyberSonarRenderTimer();
    _lastCyberSonarPaintAt = Number.NEGATIVE_INFINITY;
  }
  if (_lastDiagnostics) {
    _lastDiagnostics.frameTotalMs = _lastRenderMs;
    _lastDiagnostics.paintMs = _lastPaintMs;
    _lastDiagnostics.solveMs = _lastSolveMs;
    _lastDiagnostics.throttleSkipCount = _throttleSkipCount;
  }
  if (result.didSolve) {
    _publishDiagnostics();
  }
  if (Number.isFinite(result.nextCooldownRetryAt)) {
    _scheduleCooldownRetry(result.nextCooldownRetryAt, nowMs);
  } else if (result.didSolve) {
    _clearCooldownRetryTimer();
  }
  // Detection holds nothing, so a time-based animation has to ask for its own
  // next frame. This chain is self-terminating BY CONSTRUCTION — every animation
  // it covers ends (the enable fade closes, labels finish fading out) — which is
  // exactly what makes it safe where the old blanket hold was not. On a parked
  // scene with nothing animating it asks for nothing, and the governor stays
  // idle. See `detectionRenderDemand.js`.
  if (
    detectionNeedsFollowUpFrame({
      active: _lanesWanted(),
      // The frame's OWN timestamp, not a fresh sample — re-reading the clock here
      // is what dropped the terminal frame of a fade (paint at 219 ms, policy at
      // 220 ms, and the settled alpha never painted).
      nowMs,
      enabledAtMs: _enableTime,
      fadeMs: FADE_MS,
      animatingLabelCount: result.animatingCount || 0,
      animatingBoxCount: result.animatingBoxCount || 0,
      solvePending: result.solvePending === true,
    })
  ) {
    governorRequestRender('detection-animation');
  }
}

/**
 * Queries all registered layers for detectable objects. Candidate collection is
 * deliberately independent of density and camera bearing; the central arbiter
 * is the only owner of callout selection.
 * @returns {Array<Object>} Aggregated detectable objects across all layers.
 *   Each object is annotated with a `_layerId` property.
 */
const _nonSolveSeenIds = new Set();

/**
 * Compact O(B + L) non-solve object collector: for dense layers that expose
 * `getDetectableObjectById` (flights, military, vessels), refreshes ONLY the
 * active/fading box handles, live label identities, and tracked target instead
 * of scanning 4,000–50,000 rows on every 60 fps non-solve frame. A layer with
 * a detection source is read so by its slots.
 */
function _collectNonSolveDetectableObjects(renderIdentities) {
  _detectionPass += 1;
  _collectedAllGlyphs = false;
  const label = MODE_LABELS[_mode];
  _beginRows();
  _cappedQuery.mode = label;
  _uncappedQuery.mode = label;
  // The rows of the satellites' source read by its slots, and its query.
  let orbitalStart = 0;
  let orbitalEnd = 0;
  let orbitalQuery = null;

  for (let i = 0; i < _layers.length; i++) {
    const layer = _layers[i];
    if (layer._record && layer._record.enabled === false) continue;
    _collectingMod = layer._module ?? layer;
    const layerId = layer.id;
    const query = UNCAPPED_CANDIDATE_LAYERS.has(layerId)
      ? _uncappedQuery
      : _cappedQuery;
    // Satellites handing objects are collected in full between solves too,
    // so every passing satellite marks the screen for the 3D fly-over
    // cutout; a satellites' source is read by its slots, the rest of it
    // placed only when the cutout is made (`_pushOrbitalRows`), and asked
    // as when it is read in full.
    // Aircraft are read by id like the rest: vessel labels yield to them as
    // each solve places them (`_solveOverlay`), not between solves.
    const byId =
      layerId !== 'satellites' &&
      typeof layer.getDetectableObjectById === 'function';
    let source = null;
    try {
      // Read by its slots: asked to be current, not for a sample.
      source = _sourceOf(layer, byId ? null : query);
    } catch {
      // layer skipped
      continue;
    }
    if (source !== null) {
      if (!byId) {
        if (layerId === 'satellites' && _orbitalSlotsReadable(source, query)) {
          orbitalStart = _rowCount;
          _pushOrbitalRows(source, layerId, renderIdentities);
          orbitalEnd = _rowCount;
          orbitalQuery = query;
        } else _pushSourceRows(source, layerId, query);
        continue;
      }
      _beginSeenSlots(source);
      for (const slot of source.trackedSlots)
        _pushSourceSlot(source, slot, layerId);
      const bySource = _boxStatesByLayer.get(layerId);
      if (bySource)
        for (const sourceId of bySource.keys())
          _pushSourceSlot(source, source.slotOf(sourceId), layerId);
      const renderSet = renderIdentities?.get(layerId);
      if (renderSet)
        for (const sourceId of renderSet)
          _pushSourceSlot(source, source.slotOf(sourceId), layerId);
      continue;
    }
    if (byId) {
      const packed = _packedFor(_collectingMod);
      // clear() allocates a new table even when the set is empty.
      if (_nonSolveSeenIds.size > 0) _nonSolveSeenIds.clear();
      try {
        if (typeof layer.getTrackedDetectableObject === 'function') {
          const tracked = layer.getTrackedDetectableObject(_detectionPass);
          if (tracked && tracked.sourceId != null) {
            tracked._layerId = layerId;
            _nonSolveSeenIds.add(tracked.sourceId);
            _pushRow(packed, packed.add(tracked), layerId);
          }
        }
        const bySource = _boxStatesByLayer.get(layerId);
        if (bySource) {
          for (const sourceId of bySource.keys()) {
            if (_nonSolveSeenIds.has(sourceId)) continue;
            const item = layer.getDetectableObjectById(
              sourceId,
              _detectionPass,
            );
            if (item) {
              item._layerId = layerId;
              _nonSolveSeenIds.add(sourceId);
              _pushRow(packed, packed.add(item), layerId);
            }
          }
        }
        const renderSet = renderIdentities?.get(layerId);
        if (renderSet) {
          for (const sourceId of renderSet) {
            if (_nonSolveSeenIds.has(sourceId)) continue;
            const item = layer.getDetectableObjectById(
              sourceId,
              _detectionPass,
            );
            if (item) {
              item._layerId = layerId;
              _nonSolveSeenIds.add(sourceId);
              _pushRow(packed, packed.add(item), layerId);
            }
          }
        }
      } catch {
        // layer skipped
      }
      packed.trim();
      continue;
    }
    if (typeof layer.getDetectableObjects !== 'function') continue;
    const packed = _packedFor(_collectingMod);
    try {
      const items = layer.getDetectableObjects(query);
      if (items && items.length > 0) {
        for (let j = 0; j < items.length; j++) {
          const item = items[j];
          item._layerId = layerId;
          _pushRow(packed, packed.add(item), layerId);
        }
      }
    } catch {
      // layer skipped
    }
    packed.trim();
  }
  // A row after the satellites' that their rows left out would move, or
  // whose point the fly-over aperture would take before theirs: every
  // satellite is collected as before (`_collectOrbitalWhole`).
  if (_orbitalSlots.source !== null && _rowsAfterOrbitalNeedWhole(orbitalEnd))
    _collectOrbitalWhole(orbitalStart, orbitalEnd, orbitalQuery);
  _collectingMod = null;
  _orbitalRowsElided =
    _rowCount === 0 &&
    _orbitalSlots.source !== null &&
    _anyOrbitalRow(_orbitalSlots.source);
  _endRows();
  return _rowCount;
}

function _collectDetectableObjects(allGlyphs = false) {
  const label = MODE_LABELS[_mode];
  _allGlyphQuery.mode = label;
  // One options object per cap, reused for each collection. The layers hand
  // back their own kept objects (or sources), so a paint's collection makes
  // no garbage of its own.
  _beginRows();
  _cappedQuery.mode = label;
  _uncappedQuery.mode = label;

  _collectedAllGlyphs = allGlyphs;
  _hasMovingGlyphs = false;
  let rangeCount = 0;
  for (let i = 0; i < _layers.length; i++) {
    const layer = _layers[i];
    if (layer._record && layer._record.enabled === false) continue;
    _collectingMod = layer._module ?? layer;
    const query = allGlyphs
      ? _allGlyphQuery
      : UNCAPPED_CANDIDATE_LAYERS.has(layer.id)
        ? _uncappedQuery
        : _cappedQuery;
    const start = _rowCount;
    let source = null;
    try {
      source = _sourceOf(layer, query);
    } catch {
      // A layer can be unavailable during teardown.
      continue;
    }
    let cols = source;
    if (source !== null) {
      _pushSourceRows(source, layer.id, query);
      if (!_hasMovingGlyphs)
        for (let r = start; r < _rowCount; r++)
          if (_sourceRowMoves(source, _rowSlot[r])) {
            _hasMovingGlyphs = true;
            break;
          }
    } else {
      if (typeof layer.getDetectableObjects !== 'function') continue;
      const packed = _packedFor(_collectingMod);
      cols = packed;
      try {
        const items = layer.getDetectableObjects(query);
        if (items && items.length > 0) {
          const layerId = layer.id;
          for (let j = 0; j < items.length; j++) {
            const item = items[j];
            if (!item) continue;
            item._layerId = layerId;
            if (
              !_hasMovingGlyphs &&
              (item.type === 'AIR' ||
                item.type === 'SAT' ||
                item.type === 'SEA' ||
                item.type === 'VEH' ||
                item.tier?.startsWith('transit_'))
            )
              _hasMovingGlyphs = true;
            _pushRow(packed, packed.add(item), layerId);
          }
        }
      } catch {
        // A layer can be unavailable during teardown.
      }
      packed.trim();
    }
    if (allGlyphs && (_rowCount > start || source?.listing === true)) {
      const range = (_collectedRanges[rangeCount] ??= {});
      rangeCount++;
      range.layer = layer;
      range.cols = cols;
      range.query = query;
      range.end = _rowCount;
    }
  }

  _collectedRanges.length = rangeCount;
  _collectingMod = null;
  _endRows();
  return _rowCount;
}

/**
 * On a paint that reads the last collection again, have each layer that
 * gave a source make it current (its clock, its overrides): its rows read it
 * where they are. A layer handing objects is read again by its rows.
 */
function _refreshSources() {
  let start = 0;
  for (let r = 0; r < _collectedRanges.length; r++) {
    const range = _collectedRanges[r];
    const from = start;
    start = range.end;
    if (range.cols.packed) continue;
    const layer = range.layer;
    if (layer._record?.enabled === false) continue;
    try {
      const asked = layer.getDetectionSource(null);
      if (asked?.listing === true) _listingSource = asked;
    } catch {
      // A layer can be unavailable during teardown.
      continue;
    }
    const source = range.cols;
    for (let i = from; i < range.end; i++) {
      const slot = _rowSlot[i];
      if (source.ids[slot] === undefined || source.gen[slot] !== _rowGen[i])
        continue;
      _rowReader.position(source, slot, _candXYZ);
      const o = i * 3;
      _rowXYZ[o] = _candXYZ[0];
      _rowXYZ[o + 1] = _candXYZ[1];
      _rowXYZ[o + 2] = _candXYZ[2];
    }
  }
}

/** Whether `_viewRows` ran this paint. */
let _rowsViewed = false;
/** The paint's height (CSS px) the rows' icons are sized at. */
let _rowsHeight = 0;

/** The camera the rows' icons are sized against this paint (`_rowReader`). */
function _viewRows() {
  _rowsViewed = true;
  const camera = _viewer ? findCamera(_viewer) : null;
  const pose = camera?.pose?.() ?? null;
  const eye = pose?.position ?? camera?.position ?? null;
  // The paint's height in CSS px: the page's, as the layers read it.
  _rowReader.view(pose, eye, _rowsHeight);
}

/**
 * Draws a CRT-style scanline overlay across the entire canvas.
 *
 * The scroll offset comes from the CLOCK, not from `_frameCount`. Those look
 * identical while the scene is rendering — `SCANLINE_STEP_MS` is one 60 fps
 * frame — but they differ in what they DEMAND. A frame counter only advances if
 * something keeps rendering, so tying decorative texture to it meant detection
 * had to hold the scene in continuous mode forever to keep its own shimmer
 * alive. Off the clock, the pattern scrolls whenever the scene is rendering for
 * any real reason and simply rests on a parked view. The lines are always
 * painted; only the shimmer pauses.
 *
 * Opacity is controlled by the theme's scanline property.
 * @param {number} width - Canvas width in pixels.
 * @param {number} height - Canvas height in pixels.
 * @param {number} nowMs - Wall-clock time of this frame.
 */
function _drawScanlines(width, height, nowMs) {
  if (!_theme.scanline || !_ctx) return;
  _ctx.save();
  _ctx.globalAlpha = _theme.scanline;
  _ctx.fillStyle = _theme.labelBg;
  for (let y = scanlineOffsetPx(nowMs); y < height; y += 4) {
    _ctx.fillRect(0, y, width, 1);
  }
  _ctx.restore();
}

// Corner-bracket geometry (appendCornerBracket) and label composition
// (composeLabel) now live in detectionDraw.js. _drawOverlay batches brackets by
// tier color + radial-opacity band and draws labels as one background fill plus
// two text passes, avoiding per-object strokes while preserving keyhole fading.

/**
 * Draws the top-left status banner showing the current mode, visible/source counts,
 * density tuning value, frame render time, and suspension state.
 *
 * Developer telemetry: paints only under `?detectDebug=1` (see
 * `detectionDebugRequested`). The same numbers are always available through
 * `getDetectionDiagnostics()`.
 * @param {number} visibleCount - Number of objects that passed all visibility checks this frame.
 * @param {number} sampledCount - Total number of objects collected from layers before filtering.
 */
function _drawModeBanner(visibleCount, sampledCount) {
  if (!_debugBanner) return;
  const mode = MODE_LABELS[_mode];
  const paused = _suspended ? `  PAUSED:${_suspendReason || 'transition'}` : '';
  const allocation =
    _allocationStrategy === ALLOCATION_ELASTIC ? 'ELASTIC' : 'WEIGHTED';
  const text = `${mode}  VIS:${visibleCount}  SRC:${sampledCount}  DENS:${_densityPct}%  ${allocation}  ${_lastRenderMs.toFixed(1)}ms${paused}`;
  _ctx.fillStyle = _theme.labelBg;
  _ctx.fillRect(12, 12, Math.max(180, _ctx.measureText(text).width + 12), 16);
  _ctx.fillStyle = _theme.label;
  _ctx.fillText(text, 18, 23);
}

function _detectionKey(layerId, sourceId) {
  return `${layerId || 'unknown'}:${String(sourceId)}`;
}

// Most layers suppress a callout only when its selected card owns the contact.
// Flights also suppress unnamed ground callouts and report tracking separately.
function _isTracked(obj) {
  return obj.skipLabel === true && obj.tracked !== false;
}

function _detectionSpotlightMatched(
  spotlightActive,
  layerHasSpot,
  layerId,
  sourceId,
  obj,
) {
  return (
    spotlightActive &&
    layerHasSpot &&
    isSpotlightReconciledMatch(layerId, sourceId, obj)
  );
}

/** `_detectionSpotlightMatched` for a row, whose record is read if needed. */
function _rowSpotlightMatched(
  spotlightActive,
  layerHasSpot,
  layerId,
  sourceId,
  cols,
  slot,
) {
  return (
    spotlightActive &&
    layerHasSpot &&
    isSpotlightReconciledMatchAt(layerId, sourceId, _spotRecord, cols, slot)
  );
}

function _detectionSpotlightColor(
  isMatched,
  obj,
  baseColor,
  isTracked = false,
) {
  return isMatched &&
    !isTracked &&
    obj.tier !== 'emergency' &&
    getSpotlightMode() === 'spotlight'
    ? SPOTLIGHT_MATCH_COLOR_CSS
    : baseColor;
}

/**
 * `_semanticPriority`'s layer weight, written by its caller just before the
 * call: passed as a number it would be boxed (it is a fraction for most
 * layers), for every contact a solve sweeps.
 */
const _priorityArgs = new Float64Array(1);

function _semanticPriority(obj, isSpotlightMatched = false) {
  const layerWeight = _priorityArgs[0];
  const salience = Number.isFinite(obj.salience)
    ? Math.max(0, Math.min(3, Math.floor(obj.salience)))
    : 0;
  if (
    obj.tier === 'emergency' ||
    (salience >= 3 &&
      (obj.type === 'FIRE' ||
        obj.type === 'QUAKE' ||
        obj.type === 'LAUNCH' ||
        obj.type === 'AQI'))
  ) {
    return 130;
  }
  if (isSpotlightMatched) return 125;
  if (obj.tier === 'military') return 120;
  const interest = Number.isFinite(obj.interest)
    ? Math.max(0, Math.min(15, Math.floor(obj.interest)))
    : 0;
  return Math.round(20 + 15 * layerWeight) + 4 * salience + interest;
}

const _textOrigin = new ScreenPoint();

/**
 * Record one solved callout into the pooled replay buffer consumed by
 * `_paintCalloutLane`. Nothing is painted here: the sensor lane owns the
 * screen-blended surface, and a dark plate cannot darken through `screen`.
 *
 * Each painted identity reuses its row through its exit fade and re-entry hold.
 * @param {Object} entry Arbiter render row.
 * @param {number} acquireFade Detection's activation fade.
 * @param {object} paintedRect Plate position after collision handling.
 * @param {number} dpr Backing pixels per CSS pixel.
 * @param {number} now Frame timestamp in milliseconds.
 */
function _stashCallout(entry, acquireFade, paintedRect, dpr, now) {
  const { candidate, placement, temporalAlpha } = entry;
  const alpha = acquireFade * temporalAlpha * (candidate.sonarFactor ?? 1);
  if (alpha <= 0.001) return;

  const shiftX = paintedRect.x - placement.cardX;
  const shiftY = paintedRect.y - placement.cardY;

  let row = _paintedCallouts.get(candidate.key);
  if (!row) {
    row = {
      x: 0,
      y: 0,
      w: 0,
      h: 0,
      primaryX: 0,
      microX: 0,
      baseline: 0,
      leadFromX: 0,
      leadFromY: 0,
      leadToX: 0,
      leadToY: 0,
      plate: '',
      plateScale: 1,
      accent: '',
      primaryColor: '',
      emphasis: false,
      deepSpaceSurface: false,
      side: '',
      glassWeight: 0,
      label: '',
      primary: '',
      micro: '',
      font: FONT,
      microFont: MICRO_FONT,
      alpha: 1,
      stratum: STRATUM_SURFACE,
      key: '',
      layerId: '',
      sourceId: null,
      cardSourceId: '',
      cardEntryId: '',
      paintAlpha: 1,
      paintOrder: ++_calloutPaintOrder,
    };
    _paintedCallouts.set(candidate.key, row);
  }
  row.seenStamp = _paintFrameStamp;
  row.anchorX = candidate.screenX;
  row.anchorY = candidate.screenY;
  _calloutPool[_calloutCount] = row;
  row.x = placement.cardX + shiftX;
  row.y = placement.cardY + shiftY;
  row.w = placement.rect.w;
  row.h = placement.rect.h;
  row.primaryX = placement.primaryX + shiftX;
  row.microX = placement.microX + shiftX;
  row.baseline = placement.baseline + shiftY;
  // Align stationary ink on the backing store. The solver, plate and leader
  // keep the precise projected geometry. The ink carries its local offset
  // through motion, so crossing a pixel boundary never moves it on its plate.
  _textOrigin.x = row.primaryX;
  _textOrigin.y = row.baseline;
  alignOverlayAnchor(_textOrigin, row, dpr, now);
  row.microX += _textOrigin.x - row.primaryX;
  row.primaryX = _textOrigin.x;
  row.baseline = _textOrigin.y;
  row.leadFromX = placement.leadFromX;
  row.leadFromY = placement.leadFromY;
  row.leadToX = placement.leadToX + shiftX;
  row.leadToY = placement.leadToY + shiftY;
  // Satellites sit over the high-albedo lit Earth disc far more often than
  // aircraft do, so the space tier carries the heavier plate.
  row.plate = candidate.type === 'SAT' ? _platePaintSpace : _platePaint;
  // Ground-resolution Glass Shelf: airy AR Shelf (0.90×) wide out -> crisp
  // smoked Cockpit Glass (1.00× + hairline glass border) close-in.
  row.plateScale =
    (candidate.plateScale ?? 1) * (0.9 + 0.1 * _currentGlassWeight);
  row.accent = candidate.color;
  row.primaryColor = _primaryColorFor(candidate.color);
  row.emphasis = candidate.emphasis === true;
  row.deepSpaceSurface =
    candidate.type !== 'SAT' && candidate.spotlightMatch !== true;
  row.side = placement.corner || '';
  row.glassWeight = _currentGlassWeight;
  row.label = _theme.label;
  row.primary = candidate.primary;
  row.micro = candidate.hasMicro ? candidate.micro : '';
  row.font = FONT;
  row.microFont = MICRO_FONT;
  const spotCalloutDim =
    isSpotlightActive() && hasLayerSpotlight(candidate.layerId) && !row.emphasis
      ? 0.38
      : 1;
  row.alpha = (candidate.dimMicro ? alpha * 0.6 : alpha) * spotCalloutDim;
  row.stratum = _stratumFor(candidate.type, false, row.emphasis);
  row.key = candidate.key || '';
  row.layerId = candidate.layerId || '';
  row.sourceId = candidate.sourceId ?? null;
  row.cardSourceId = candidate.cardSourceId;
  row.cardEntryId = candidate.cardEntryId;
  // Record latest ambient callout rect so Native Selected Card can inherit the
  // callout's exact side and smoothly morph from its rect on click.
  const storeCalloutRect = (ck) => {
    let rec = _lastCalloutRectByEntity.get(ck);
    if (!rec) {
      rec = { x: 0, y: 0, w: 0, h: 0, side: '' };
      _lastCalloutRectByEntity.set(ck, rec);
    }
    rec.x = row.x;
    rec.y = row.y;
    rec.w = row.w;
    rec.h = row.h;
    rec.side = row.side;
  };
  if (candidate.layerId && candidate.sourceId != null) {
    storeCalloutRect(_detectionKey(candidate.layerId, candidate.sourceId));
  }
  if (candidate.cardSourceId && candidate.cardEntryId) {
    storeCalloutRect(
      _detectionKey(candidate.cardSourceId, candidate.cardEntryId),
    );
  }
  _calloutCount++;
}

/** A path map's keys in the order they are drawn, kept between paints. */
const _bracketMapKeys = [];
let _bracketMapKeyCount = 0;

/**
 * Where a path map key is drawn among the others: 2 for the style's
 * emergency colour (on top), 1 for the spotlight match colour, 0 for regular
 * brackets, and -4..-1 for vehicle frames (`sim -> free -> slow -> jam`) so
 * red jam frames always sit on top of yellow slow and green free frames.
 */
function _bracketKeyRank(key) {
  const emergency = _theme.tiers?.emergency;
  if (emergency && (key === emergency || key === _casedKey(emergency)))
    return 2;
  if (
    key === SPOTLIGHT_MATCH_COLOR_CSS ||
    key === _casedKey(SPOTLIGHT_MATCH_COLOR_CSS) ||
    key === _frameKey(SPOTLIGHT_MATCH_COLOR_CSS)
  )
    return 1;
  if (key.endsWith('|frame')) {
    const jam = _theme.tiers?.veh_jam;
    if (jam && key === _frameKey(jam)) return -1;
    const slow = _theme.tiers?.veh_slow;
    if (slow && key === _frameKey(slow)) return -2;
    const free = _theme.tiers?.veh_free;
    if (free && key === _frameKey(free)) return -3;
    return -4;
  }
  return 0;
}

/**
 * Whether path map key `a` is drawn after `b`: by rank, then in
 * alphabetical order ignoring case, so `#FF5A36` and `#ff5a36` sit alike.
 */
function _bracketKeyAfter(a, b) {
  const ra = _bracketKeyRank(a);
  const rb = _bracketKeyRank(b);
  if (ra !== rb) return ra > rb;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    let ca = a.charCodeAt(i);
    let cb = b.charCodeAt(i);
    if (ca >= 65 && ca <= 90) ca += 32;
    if (cb >= 65 && cb <= 90) cb += 32;
    if (ca !== cb) return ca > cb;
  }
  return a.length > b.length;
}

/** `Map#forEach` callback: insert a key into the kept list, in draw order. */
function _collectBracketMapKey(_bands, key) {
  const keys = _bracketMapKeys;
  let j = _bracketMapKeyCount++;
  while (j > 0 && _bracketKeyAfter(keys[j - 1], key)) {
    keys[j] = keys[j - 1];
    j--;
  }
  keys[j] = key;
}

/**
 * Draw a path map's colours in a fixed order (`_bracketKeyAfter`): every
 * other colour first, then the spotlight's, then the emergency colour on
 * top, rather than in the order they were first added. That order is the
 * order boxes were painted in, which differs between a solve frame (the
 * sweep's order) and the frames between solves (by-id layers are looked up
 * in their boxes' order), and would swap which of two overlapping boxes is
 * drawn over the other. Keys are gathered by `forEach` with a function of
 * the module, so no iterator or closure is made.
 */
function _paintBracketMap(ctx, map, coreWidth) {
  const keys = _bracketMapKeys;
  _bracketMapKeyCount = 0;
  map.forEach(_collectBracketMapKey);
  const count = _bracketMapKeyCount;
  if (count === 0) return;
  // Once for the map, not once a path: Chrome makes an object for each save.
  ctx.save?.();
  for (let k = 0; k < count; k++) {
    const bands = map.get(keys[k]);
    keys[k] = undefined;
    for (const entry of bands) {
      if (entry) {
        if (entry.isFrame) {
          strokeDetectionFrame(
            ctx,
            entry.path,
            entry.color,
            entry.alpha * _bracketPresentationAlpha,
            entry.cornerPath,
            coreWidth,
          );
        } else if (entry.strongCasing) {
          strokeDetectionBracket(
            ctx,
            entry.path,
            entry.color,
            entry.alpha * _bracketPresentationAlpha,
            Math.max(coreWidth, 1.2),
            0.56,
            2.6,
          );
        } else {
          strokeDetectionBracket(
            ctx,
            entry.path,
            entry.color,
            entry.alpha * _bracketPresentationAlpha,
            coreWidth,
          );
        }
      }
    }
  }
  ctx.restore?.();
}

function calloutPaintAlpha(row, cardAlpha, width = 0, height = 0) {
  // A plate whose centre is past an NVG / FLIR tube's rim is clipped away:
  // it paints nothing and keeps no hit area.
  const clipped =
    _sensor.tube &&
    width > 0 &&
    !insideAperture(
      row.x + row.w * 0.5,
      row.y + row.h * 0.5,
      width,
      height,
      TUBE_OVERLAY_CLIP_RADIUS,
    );
  const alpha = clipped
    ? 0
    : row.alpha * Math.max(0, 1 - cardAlpha / CARD_ALPHA_HIDING_CALLOUT);
  if (row.exitAt == null) {
    if (alpha > 0.001) row.releaseRecorded = false;
    else if (row.paintAlpha > 0.001) recordRelease(row.key, 'hidden-at-paint');
  }
  row.paintAlpha = alpha;
  return alpha;
}

// `appendBandedBracket`'s numbers (alpha, x, y, half width, half height),
// written by its caller just before the call: passed as numbers, each
// bracket of each frame would box them.
const _bandArgs = new Float64Array(5);

/** A cased colour's path map key, made once a colour. */
const _casedKeys = new Map();
function _casedKey(color) {
  let key = _casedKeys.get(color);
  if (key === undefined) {
    key = `${color}|hi`;
    _casedKeys.set(color, key);
  }
  return key;
}

/** A closed frame colour's path map key, made once a colour. */
const _frameKeys = new Map();
function _frameKey(color) {
  let key = _frameKeys.get(color);
  if (key === undefined) {
    key = `${color}|frame`;
    _frameKeys.set(color, key);
  }
  return key;
}

function appendBandedBracket(
  map,
  color,
  bracketShape,
  steps = AMBIENT_BRACKET_ALPHA_STEPS,
  strongCasing = false,
) {
  const alpha = _bandArgs[0];
  const sx = _bandArgs[1];
  const sy = _bandArgs[2];
  const halfW = _bandArgs[3];
  const halfH = _bandArgs[4];
  const band = bracketAlphaBand(alpha, steps);
  if (band === 0) return false;
  const isFrame = bracketShape === BRACKET_SHAPE_FRAME;
  const mapKey = isFrame
    ? _frameKey(color)
    : strongCasing
      ? _casedKey(color)
      : color;
  let bands = map.get(mapKey);
  if (!bands) {
    bands = _bandArrayPool.pop() || new Array(BRACKET_ALPHA_STEPS + 1);
    map.set(mapKey, bands);
  }
  let entry = bands[band];
  if (!entry) {
    entry = {
      color,
      alpha: band / steps,
      strongCasing: isFrame ? false : strongCasing,
      isFrame,
      path: new Path2D(),
      cornerPath: isFrame ? new Path2D() : null,
    };
    bands[band] = entry;
  }
  if (isFrame) {
    appendDetectionFrame(entry.path, sx, sy, halfW, halfH, entry.cornerPath);
  } else if (bracketShape === BRACKET_SHAPE_HALF) {
    appendSnappedHalfBracket(entry.path, sx, sy, halfW, halfH);
  } else {
    appendTransitBracket(entry.path, sx, sy, halfW, halfH);
  }
  return true;
}

function _ambientBracketMapForType(type, orbitalOrMatched) {
  if (orbitalOrMatched || type === 'SAT') return _ambientOrbitalPaths;
  if (type === 'AIR' || type === 'SEA') return _ambientBracketPaths;
  return _ambientSurfaceBracketPaths;
}

/**
 * The numbers of one ambient box for `_paintAmbientBox`, so a call allocates
 * nothing: screen x and y, base half width and height, admission alpha, sonar
 * factor (with depth) and the box's temporal alpha.
 */
const _boxPaintArgs = new Float64Array(7);
/**
 * The echo a box or a protected bracket asks for, kept so an echo allocates
 * nothing; each is read at once.
 */
const _boxEcho = { band: 0, spreadPx: 0 };

/**
 * Keep on a box what its contact looked like when last seen, beyond its
 * place and colour, so `_paintAmbientBox` paints the box of a lost contact
 * by the same rules: whether the spotlight matched it, its own bracket
 * alpha, its casing, whether it alerts (flight subordination spares it),
 * and whether it withdrew its label.
 */
function _rememberLooks(state, obj, isSpotMatch) {
  state.lastSpotMatch = isSpotMatch;
  state.lastSpotRevision = getSpotlightRevision();
  state.lastLayerSpotlit =
    isSpotlightActive() && hasLayerSpotlight(state.layerId);
  state.lastStyleRevision = _styleRevision;
  state.lastBracketAlpha = obj.bracketAlpha ?? 1;
  state.lastCasing = Boolean(obj.bracketCasing);
  state.lastAlert = Boolean(obj.alert);
  state.lastSkipLabel = Boolean(obj.skipLabel);
}

/**
 * The contact a lost box is painted for (`_paintAmbientBox`), one kept
 * object written from the box (`_rememberLooks`) for each.
 */
const _lostBoxObj = {
  type: '',
  bracketAlpha: 1,
  bracketCasing: false,
  alert: false,
  position: null,
};
const BOX_SX = 0;
const BOX_SY = 1;
const BOX_HW = 2;
const BOX_HH = 3;
const BOX_ADMISSION = 4;
const BOX_SONAR = 5;
const BOX_TEMPORAL = 6;

/**
 * Paint one untracked contact's ambient box, held or fading, by the same rules
 * on every frame, a solve's or one between solves: a box without a live label
 * at 0.6, dimmed to 0.35 when its layer is in a spotlight it does not match,
 * faded with the deep-space surface handoff, scaled by the layer's bracket
 * alpha and flight subordination, cased when asked, its lane chosen by type,
 * and counted with its echo, sector and opacity. Its numbers are read from
 * `_boxPaintArgs`.
 * @param {OverlayPass} pass
 */
function _paintAmbientBox(
  pass,
  obj,
  state,
  layerId,
  color,
  bracketShape,
  isSpotMatch,
  liveForRender,
) {
  const sx = _boxPaintArgs[BOX_SX];
  const sy = _boxPaintArgs[BOX_SY];
  const halfW = _boxPaintArgs[BOX_HW];
  const halfH = _boxPaintArgs[BOX_HH];
  let drawW = halfW;
  let drawH = halfH;
  let rungAlpha = 1;
  if (!liveForRender) {
    rungAlpha = 0.6;
    drawW = _t2HalfW(obj.type, drawW, bracketShape);
    drawH = _t2HalfH(obj.type, drawH, bracketShape);
  }
  const spotDim =
    pass.spotlightActive && hasLayerSpotlight(layerId) && !isSpotMatch
      ? 0.35
      : 1;
  const surfaceAtten =
    pass.surfaceFactor < 0.999 && obj.type !== 'SAT' && !isSpotMatch
      ? pass.surfaceFactor
      : 1;
  const bracketMul =
    typeof obj.bracketAlpha === 'number' && Number.isFinite(obj.bracketAlpha)
      ? Math.max(0, Math.min(1, obj.bracketAlpha))
      : 1;
  const subMult = pass.flightBracketMult(layerId, obj, isSpotMatch);
  const rawAlpha =
    _boxPaintArgs[BOX_ADMISSION] *
    _boxPaintArgs[BOX_SONAR] *
    rungAlpha *
    _boxPaintArgs[BOX_TEMPORAL] *
    spotDim *
    surfaceAtten *
    bracketMul;
  const alpha = rawAlpha * subMult;
  if (
    ((_bandArgs[0] = alpha),
    (_bandArgs[1] = sx),
    (_bandArgs[2] = sy),
    (_bandArgs[3] = drawW),
    (_bandArgs[4] = drawH),
    appendBandedBracket(
      _ambientBracketMapForType(obj.type, isSpotMatch),
      color,
      bracketShape,
      AMBIENT_BRACKET_ALPHA_STEPS,
      Boolean(obj.bracketCasing),
    ))
  ) {
    if (state) state.paintedStamp = _paintFrameStamp;
    pass.visibleCount++;
    pass.boxCount++;
    _boxesByLayerCounts.set(
      layerId,
      (_boxesByLayerCounts.get(layerId) || 0) + 1,
    );
    if (pass.echoPaths) {
      const echo = awarenessEchoBracket(
        layerId,
        obj.position,
        pass.now,
        alpha,
        ECHO_ALPHA_STEPS,
        _boxEcho,
      );
      if (echo)
        appendCornerBracket(
          (pass.echoPaths[echo.band] ??= new Path2D()),
          sx,
          sy,
          drawW + echo.spreadPx,
          drawH + echo.spreadPx,
        );
    }
    if (obj.type === 'AIR')
      pass.aircraftBracketSectors[detectionHorizontalSector(sx, pass.width)]++;
    if (alpha >= 1) pass.bracketOpacityCounts.full++;
    else pass.bracketOpacityCounts.partial++;
  } else if (
    subMult < 1 &&
    liveForRender &&
    state &&
    bracketAlphaBand(rawAlpha, BRACKET_ALPHA_STEPS) > 0
  ) {
    state.paintedStamp = _paintFrameStamp;
  }
}

function _appendGroupedBracket(item, shape, bucket) {
  const map =
    bucket === 2 || bucket === true
      ? _ambientOrbitalPaths
      : bucket === 0
        ? _ambientSurfaceBracketPaths
        : _ambientBracketPaths;
  _bandArgs[0] = item.alpha;
  _bandArgs[1] = item.x;
  _bandArgs[2] = item.y;
  _bandArgs[3] = item.hw;
  _bandArgs[4] = item.hh;
  appendBandedBracket(map, item.color, shape);
}

/**
 * Call `each` with every region of the HUD and chrome the detection lanes keep
 * clear of. The host caches HUD text and chrome bounds until layout changes.
 * HUD text uses the padded box; frosted/solid chrome uses its painted surface
 * box (inset from the 6 px occluder padding) so brackets and badges never
 * bleed through translucent chrome while adjacent callouts stay intact.
 */
function forEachHudRegion(frame, each) {
  const rects = frame.uiRects;
  const fw = frame.width;
  const fh = frame.height;
  for (let i = 0; i < rects.length; i++) {
    const rect = rects[i];
    if (rect.hudText) {
      each(rect.x, rect.y, rect.w, rect.h);
      continue;
    }
    const x0 = rect.x <= 0 ? 0 : rect.x + 6;
    const y0 = rect.y <= 0 ? 0 : rect.y + 6;
    const x1 = rect.x + rect.w >= fw ? fw : rect.x + rect.w - 6;
    const y1 = rect.y + rect.h >= fh ? fh : rect.y + rect.h - 6;
    if (x1 > x0 && y1 > y0) each(x0, y0, x1 - x0, y1 - y0);
  }
}

/**
 * Keep what is drawn next off the HUD, on a canvas that already holds other
 * marks (the sensor surface's scan lines). One full-canvas clip per region is
 * slow to draw through, so a canvas holding only detection marks erases the
 * regions afterwards instead (`eraseHudRegions`).
 */
function clipHudText(ctx, frame) {
  // Intersect each inverse clip separately so overlapping HUD regions never
  // reopen a hole.
  forEachHudRegion(frame, (x, y, w, h) => {
    ctx.beginPath();
    ctx.rect(0, 0, frame.width, frame.height);
    ctx.rect(x, y, w, h);
    ctx.clip('evenodd');
  });
}

/** Erase what this lane painted over the HUD, one fill per region. */
function eraseHudRegions(ctx, frame) {
  ctx.globalCompositeOperation = 'destination-out';
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#000';
  forEachHudRegion(frame, (x, y, w, h) => ctx.fillRect(x, y, w, h));
  ctx.globalCompositeOperation = 'source-over';
}

function _clipPlaneEval(plane, x, y, z, w) {
  if (plane === 0) return w - 1e-3;
  if (plane === 1) return z + w;
  if (plane === 2) return x + w;
  if (plane === 3) return w - x;
  if (plane === 4) return y + w;
  return w - y;
}

function _clipMaskPolyAgainstPlane(src, inCount, dst, plane) {
  if (inCount < 3) return 0;
  let outCount = 0;
  let prevIdx = (inCount - 1) * 4;
  let px = src[prevIdx];
  let py = src[prevIdx + 1];
  let pz = src[prevIdx + 2];
  let pw = src[prevIdx + 3];
  let prevDist = _clipPlaneEval(plane, px, py, pz, pw);
  for (let i = 0; i < inCount; i++) {
    const idx = i * 4;
    const cx = src[idx];
    const cy = src[idx + 1];
    const cz = src[idx + 2];
    const cw = src[idx + 3];
    const curDist = _clipPlaneEval(plane, cx, cy, cz, cw);
    const prevIn = prevDist >= 0;
    const curIn = curDist >= 0;
    if (prevIn !== curIn) {
      const denom = prevDist - curDist;
      const t = Math.abs(denom) > 1e-12 ? prevDist / denom : 0;
      const outIdx = outCount * 4;
      dst[outIdx] = px + (cx - px) * t;
      dst[outIdx + 1] = py + (cy - py) * t;
      dst[outIdx + 2] = pz + (cz - pz) * t;
      dst[outIdx + 3] = pw + (cw - pw) * t;
      outCount++;
    }
    if (curIn) {
      const outIdx = outCount * 4;
      dst[outIdx] = cx;
      dst[outIdx + 1] = cy;
      dst[outIdx + 2] = cz;
      dst[outIdx + 3] = cw;
      outCount++;
    }
    px = cx;
    py = cy;
    pz = cz;
    pw = cw;
    prevDist = curDist;
  }
  return outCount;
}

/**
 * Project the active 3D CCTV monitor plane's four world-space corners into
 * clipped CSS screen coordinates for `evenodd` surface-bracket masking.
 * Uses Sutherland-Hodgman frustum clipping in homogeneous clip space so close
 * views where one or more quad corners lie behind the near plane never invert.
 * @param {Object} frame Host paint frame.
 * @returns {number} Clipped polygon vertex count (`>= 3` when active & visible).
 */
function _projectMonitorMaskQuad(frame) {
  const q = frame.surfaceBracketMaskQuad;
  const vp = frame.viewProjectionMatrix;
  const width = frame.width;
  const height = frame.height;
  if (!q || !vp || !(width > 0) || !(height > 0)) return 0;
  const vp0 = vp[0];
  const vp1 = vp[1];
  const vp2 = vp[2];
  const vp3 = vp[3];
  const vp4 = vp[4];
  const vp5 = vp[5];
  const vp6 = vp[6];
  const vp7 = vp[7];
  const vp8 = vp[8];
  const vp9 = vp[9];
  const vp10 = vp[10];
  const vp11 = vp[11];
  const vp12 = vp[12];
  const vp13 = vp[13];
  const vp14 = vp[14];
  const vp15 = vp[15];
  const p0 = q.tl;
  _maskClipA[0] = vp0 * p0.x + vp4 * p0.y + vp8 * p0.z + vp12;
  _maskClipA[1] = vp1 * p0.x + vp5 * p0.y + vp9 * p0.z + vp13;
  _maskClipA[2] = vp2 * p0.x + vp6 * p0.y + vp10 * p0.z + vp14;
  _maskClipA[3] = vp3 * p0.x + vp7 * p0.y + vp11 * p0.z + vp15;
  const p1 = q.tr;
  _maskClipA[4] = vp0 * p1.x + vp4 * p1.y + vp8 * p1.z + vp12;
  _maskClipA[5] = vp1 * p1.x + vp5 * p1.y + vp9 * p1.z + vp13;
  _maskClipA[6] = vp2 * p1.x + vp6 * p1.y + vp10 * p1.z + vp14;
  _maskClipA[7] = vp3 * p1.x + vp7 * p1.y + vp11 * p1.z + vp15;
  const p2 = q.br;
  _maskClipA[8] = vp0 * p2.x + vp4 * p2.y + vp8 * p2.z + vp12;
  _maskClipA[9] = vp1 * p2.x + vp5 * p2.y + vp9 * p2.z + vp13;
  _maskClipA[10] = vp2 * p2.x + vp6 * p2.y + vp10 * p2.z + vp14;
  _maskClipA[11] = vp3 * p2.x + vp7 * p2.y + vp11 * p2.z + vp15;
  const p3 = q.bl;
  _maskClipA[12] = vp0 * p3.x + vp4 * p3.y + vp8 * p3.z + vp12;
  _maskClipA[13] = vp1 * p3.x + vp5 * p3.y + vp9 * p3.z + vp13;
  _maskClipA[14] = vp2 * p3.x + vp6 * p3.y + vp10 * p3.z + vp14;
  _maskClipA[15] = vp3 * p3.x + vp7 * p3.y + vp11 * p3.z + vp15;
  let src = _maskClipA;
  let dst = _maskClipB;
  let count = 4;
  for (let plane = 0; plane < 6; plane++) {
    count = _clipMaskPolyAgainstPlane(src, count, dst, plane);
    if (count < 3) return 0;
    const tmp = src;
    src = dst;
    dst = tmp;
  }
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    const invW = 1 / src[o + 3];
    const sx = (src[o] * invW * 0.5 + 0.5) * width;
    const sy = (0.5 - src[o + 1] * invW * 0.5) * height;
    if (!Number.isFinite(sx) || !Number.isFinite(sy)) return 0;
    _maskUnwarpedX[i] = sx;
    _maskUnwarpedY[i] = sy;
  }
  let outCount = 0;
  if (_sensor.warp) {
    for (let i = 0; i < count; i++) {
      const next = i + 1 < count ? i + 1 : 0;
      const x0 = _maskUnwarpedX[i];
      const y0 = _maskUnwarpedY[i];
      const x1 = _maskUnwarpedX[next];
      const y1 = _maskUnwarpedY[next];
      const edgePx = hypot2(x1 - x0, y1 - y0);
      const steps = Math.max(1, Math.min(16, Math.ceil(edgePx / 32)));
      for (let s = 0; s < steps && outCount < 256; s++) {
        const t = s / steps;
        _maskWarpPt.x = x0 + (x1 - x0) * t;
        _maskWarpPt.y = y0 + (y1 - y0) * t;
        warpScenePixel(_maskWarpPt, width, height, _sensor.k1, _sensor.k2);
        if (!Number.isFinite(_maskWarpPt.x) || !Number.isFinite(_maskWarpPt.y))
          return 0;
        _maskScreenX[outCount] = _maskWarpPt.x;
        _maskScreenY[outCount] = _maskWarpPt.y;
        outCount++;
      }
    }
  } else {
    for (let i = 0; i < count; i++) {
      _maskScreenX[i] = _maskUnwarpedX[i];
      _maskScreenY[i] = _maskUnwarpedY[i];
    }
    outCount = count;
  }
  let area2 = 0;
  for (let i = 0; i < outCount; i++) {
    const next = i + 1 < outCount ? i + 1 : 0;
    area2 +=
      _maskScreenX[i] * _maskScreenY[next] -
      _maskScreenX[next] * _maskScreenY[i];
  }
  return Math.abs(area2) > 4 ? outCount : 0;
}

/**
 * Replay surface-stratum ambient brackets (street traffic vehicles, ground
 * markers) onto the shared normal-blend canvas in the 'detection' lane so they
 * sit strictly beneath ambient CCTV thumbnail cards. When an active 3D CCTV
 * monitor plane is visible, unselected surface brackets are clipped cleanly
 * around its exact projected quad (matching WebGL compositing where the
 * translucent monitor quad paints above `traffic:gpu:dots`).
 *
 * @param {Object} frame Host paint frame.
 */
function _paintSurfaceBracketLane(frame) {
  if (_mode === MODE_OFF || _suspended) return;
  if (_ambientSurfaceBracketPaths.size === 0) return;
  const ctx = frame.ctx;
  if (!ctx) return;
  _sensor = frame.sensor || NO_SENSOR;
  const maskVerts =
    typeof ctx.clip === 'function' &&
    typeof ctx.rect === 'function' &&
    typeof ctx.beginPath === 'function' &&
    typeof ctx.save === 'function' &&
    typeof ctx.restore === 'function'
      ? _projectMonitorMaskQuad(frame)
      : 0;
  if (maskVerts >= 3) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, frame.width, frame.height);
    ctx.moveTo(_maskScreenX[0], _maskScreenY[0]);
    for (let i = 1; i < maskVerts; i++) {
      ctx.lineTo(_maskScreenX[i], _maskScreenY[i]);
    }
    ctx.closePath();
    ctx.clip('evenodd');
    _paintBracketMap(ctx, _ambientSurfaceBracketPaths, 1.05);
    ctx.restore();
  } else {
    _paintBracketMap(ctx, _ambientSurfaceBracketPaths, 1.05);
  }
  ctx.globalAlpha = 1;
  eraseHudRegions(ctx, frame);
}

/**
 * Between solves, where the satellites' source marks the screen for the
 * fly-over aperture (`_orbitalScreen*`), in its order: its rows where the
 * sweep put them, each other satellite where its row would have been put,
 * by the same tests (hidden, drawn at level of detail only, past the
 * horizon, behind the camera, outside the lens, off the screen, hidden by
 * the spotlight) on what the paint saw (`_orbitalSlots`). Only those that
 * reach a sub-orbital callout (the first `splitIdx` of `_calloutPool`), as
 * the aperture tests them, are kept: it cuts nothing for the rest, whatever
 * callouts it paints. No test changes anything, so they are taken cheapest
 * first, and those of the horizon, the lens and the spotlight only for a
 * satellite that reaches a callout.
 */
function _fillOrbitalScreen(splitIdx) {
  const kept = _orbitalSlots;
  const source = kept.source;
  kept.pending = false;
  // The callouts' reach, for the test of each point against them.
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < splitIdx; i++) {
    const row = _calloutPool[i];
    if (row.x < minX) minX = row.x;
    if (row.y < minY) minY = row.y;
    if (row.x + row.w > maxX) maxX = row.x + row.w;
    if (row.y + row.h > maxY) maxY = row.y + row.h;
  }
  const n = source.count;
  const order = source.order;
  const flags = source.flags;
  const ids = source.ids;
  const marks = _orbitalRowMarks;
  const stamp = _orbitalRowStamp;
  const width = kept.width;
  const height = kept.height;
  const spotlightActive = kept.spotlightActive;
  const sensor = _sensor;
  _sensor = kept.sensor;
  try {
    for (let i = 0; i < n; i++) {
      const slot = order[i];
      const isRow = marks[slot] === stamp;
      let sx = 0.5;
      let sy = 0.5;
      let r = 0.5;
      if (isRow) {
        // Where the sweep put it, if it got so far.
        if (_orbitalKeptAt[slot] !== stamp) continue;
        const o = slot * 3;
        sx = _orbitalKept[o];
        sy = _orbitalKept[o + 1];
        r = _orbitalKept[o + 2];
      } else {
        // Neither tracked, boxed nor labelled: a row of one goes no further
        // than marking the screen, and only a satellite's does that.
        if (
          (flags[slot] & (FLAG_HIDDEN | FLAG_PIP_LOD)) !== 0 ||
          ids[slot] === undefined ||
          source.types[source.type[slot]] !== 'SAT'
        )
          continue;
        // Where it is (`_collectSourceSlot`), then on the screen.
        _rowReader.position(source, slot, _candXYZ);
        const screen = _projectRowAt(source, slot, kept.vp, width, height);
        if (!screen) continue;
        sx = screen.x;
        sy = screen.y;
        _rowBaseHalfExtents(
          source,
          slot,
          'SAT',
          kept.camPos,
          false,
          _extentScratch,
        );
        const halfW = _extentScratch.halfW;
        const halfH = _extentScratch.halfH;
        if (
          sx < -halfW ||
          sx > width + halfW ||
          sy < -halfH ||
          sy > height + halfH
        )
          continue;
        r = Math.max(5.5, Math.min(halfW, halfH) * 0.65);
      }
      // As the aperture reads it back (`_orbitalScreenR`, 32 bits).
      const outerR = Math.fround(r) + 4.5;
      if (
        sx < minX - outerR ||
        sx > maxX + outerR ||
        sy < minY - outerR ||
        sy > maxY + outerR
      )
        continue;
      let reaches = false;
      for (let c = 0; c < splitIdx; c++) {
        const row = _calloutPool[c];
        if (
          sx >= row.x - outerR &&
          sx <= row.x + row.w + outerR &&
          sy >= row.y - outerR &&
          sy <= row.y + row.h + outerR
        ) {
          reaches = true;
          break;
        }
      }
      if (!reaches) continue;
      if (!isRow) {
        // The collection's horizon test, then the sweep's, at its point
        // (still in `_candXYZ`).
        if (_slotPastHorizon(source, slot, kept.collectOccluder)) continue;
        if (
          !_rowAboveHorizon(
            kept.occluder,
            source,
            slot,
            'SAT',
            null,
            _slotSeenAbove && kept.occluder === kept.collectOccluder,
          )
        )
          continue;
        if (!_insideSensorAperture(sx, sy, width, height)) continue;
        if (
          spotlightActive &&
          isSpotlightReconciledHiddenAt(
            kept.layerId,
            ids[slot],
            _spotRecord,
            source,
            slot,
          )
        )
          continue;
      }
      _orbitalArgs[0] = sx;
      _orbitalArgs[1] = sy;
      _orbitalArgs[2] = r;
      _recordOrbitalScreen();
    }
  } finally {
    _sensor = sensor;
    _releaseOrbitalSlots();
  }
}

/** The fly-over aperture's gradients about (0, 0), by radius. */
const _apertureGradients = new Map();
const APERTURE_GRADIENTS_MAX = 256;

/**
 * The feathered hole for a satellite of radius `r`, about (0, 0): kept, since
 * a gradient made for each satellite of each frame is garbage in Chrome's own
 * heap, some 700 a second over a busy globe.
 */
function _apertureGradient(ctx, r) {
  let grad = _apertureGradients.get(r);
  if (grad === undefined) {
    grad = ctx.createRadialGradient(0, 0, r + 1.4, 0, 0, r + 4.5);
    grad.addColorStop(0, 'rgba(0,0,0,1)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    if (_apertureGradients.size >= APERTURE_GRADIENTS_MAX)
      _apertureGradients.clear();
    _apertureGradients.set(r, grad);
  }
  return grad;
}

/**
 * Replay this frame's unified brackets and callouts onto the shared
 * normal-blend canvas in strict back-to-front 3D Altitude Strata:
 *   1. Sub-orbital (Surface / Sea / Air) brackets & callouts
 *   2. Tight feathered radial `destination-out` aperture ONLY where a visible
 *      WebGL orbital satellite crosses a painted sub-orbital callout — so
 *      satellites physically fly OVER plane labels instead of disappearing
 *      behind them
 *   3. Orbital (Satellites) + Hero (Tracked / Emergency / Spotlight) brackets & callouts
 *
 * @param {Object} frame Host paint frame.
 */
function _paintCalloutLane(frame) {
  if (_mode === MODE_OFF || _suspended) return;
  const ctx = frame.ctx;
  if (!ctx) return;
  _sensor = frame.sensor || NO_SENSOR;

  // Sort active callout rows back-to-front by altitude stratum (zero-alloc
  // insertion sort over bounded `_calloutCount <= 140`).
  for (let i = 1; i < _calloutCount; i++) {
    const cur = _calloutPool[i];
    const st = cur.stratum;
    let j = i - 1;
    while (j >= 0 && _calloutPool[j].stratum > st) {
      _calloutPool[j + 1] = _calloutPool[j];
      j--;
    }
    _calloutPool[j + 1] = cur;
  }

  // Pass 1: Airport/metro cluster badges first (stepped off live aircraft
  // fuselages via DetectionBracketGroups), followed by sub-orbital brackets
  // (Surface / Sea / Air) and callouts cleanly ON TOP.
  const groupBadges = _bracketGroups.badges;
  for (const c of groupBadges) {
    const bx = c.x - c.hw + 1;
    const by = c.y - c.hh + 1;
    const bw = c.hw * 2 - 2;
    const bh = c.hh * 2 - 2;
    // Dark translucent backing pill keeps cluster counts legible over dots and
    // bright daytime satellite imagery without muddying the corner brackets.
    ctx.globalAlpha = Math.max(c.alpha, 0.9) * _bracketPresentationAlpha;
    ctx.fillStyle =
      c.count >= 30
        ? 'rgba(6, 12, 20, 0.9)'
        : c.count >= 10
          ? 'rgba(6, 12, 20, 0.84)'
          : 'rgba(6, 12, 20, 0.78)';
    if (typeof ctx.roundRect === 'function') {
      ctx.beginPath();
      ctx.roundRect(bx, by, bw, bh, 3);
      ctx.fill();
    } else {
      ctx.fillRect(bx, by, bw, bh);
    }
    ctx.globalAlpha =
      Math.min(1, Math.max(c.alpha, 0.94)) * _bracketPresentationAlpha;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = FONT;
    ctx.fillStyle = _badgeTextColorFor(c.color);
    ctx.fillText(c.text, c.x, c.y);
  }
  _paintBracketMap(ctx, _ambientBracketPaths, 1.05);
  ctx.globalAlpha = 1;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  let splitIdx = _calloutCount;
  let subOrbitalPainted = 0;
  for (let i = 0; i < _calloutCount; i++) {
    const row = _calloutPool[i];
    if (row.stratum >= STRATUM_ORBITAL) {
      splitIdx = i;
      break;
    }
    const cardAlpha =
      row.cardEntryId === ''
        ? 0
        : getQueuedOverlayEntryAlpha(row.cardSourceId, row.cardEntryId);
    const paintAlpha = calloutPaintAlpha(
      row,
      cardAlpha,
      frame.width,
      frame.height,
    );
    if (paintAlpha > 0.001) {
      paintDetectionCallout(ctx, row, paintAlpha);
      subOrbitalPainted++;
    }
  }

  // Pass 2: 3D Orbital Fly-Over Aperture — punch a tight feathered radial window
  // in the sub-orbital 2D canvas strictly where a visible WebGL satellite glides
  // over a painted sub-orbital callout, so satellites always fly OVER plane tags
  // without dimming the entire callout text.
  if (
    subOrbitalPainted > 0 &&
    _orbitalSlots.pending &&
    typeof ctx.createRadialGradient === 'function'
  )
    _fillOrbitalScreen(splitIdx);
  if (
    subOrbitalPainted > 0 &&
    _orbitalScreenCount > 0 &&
    typeof ctx.createRadialGradient === 'function'
  ) {
    let saved = false;
    for (let s = 0; s < _orbitalScreenCount; s++) {
      const ox = _orbitalScreenX[s];
      const oy = _orbitalScreenY[s];
      const r = _orbitalScreenR[s];
      const outerR = r + 4.5;
      let hitsPlate = false;
      for (let i = 0; i < splitIdx; i++) {
        const row = _calloutPool[i];
        if (row.paintAlpha <= 0.001) continue;
        if (
          ox >= row.x - outerR &&
          ox <= row.x + row.w + outerR &&
          oy >= row.y - outerR &&
          oy <= row.y + row.h + outerR
        ) {
          hitsPlate = true;
          break;
        }
      }
      if (!hitsPlate) continue;
      if (!saved) {
        ctx.save?.();
        ctx.globalCompositeOperation = 'destination-out';
        ctx.globalAlpha = 1;
        saved = true;
      }
      ctx.translate(ox, oy);
      ctx.fillStyle = _apertureGradient(ctx, r);
      ctx.beginPath();
      ctx.arc(0, 0, outerR, 0, Math.PI * 2);
      ctx.fill();
      ctx.translate(-ox, -oy);
    }
    if (saved) ctx.restore?.();
  }

  // Pass 3: Orbital + Hero brackets & callouts cleanly ON TOP.
  _paintBracketMap(ctx, _ambientOrbitalPaths, 1.05);
  _paintBracketMap(ctx, _protectedBracketPaths, 1.3);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  for (let i = splitIdx; i < _calloutCount; i++) {
    const row = _calloutPool[i];
    const cardAlpha =
      row.cardEntryId === ''
        ? 0
        : getQueuedOverlayEntryAlpha(row.cardSourceId, row.cardEntryId);
    calloutPaintAlpha(row, cardAlpha, frame.width, frame.height);
    if (row.paintAlpha > 0.001) paintDetectionCallout(ctx, row, row.paintAlpha);
  }
  // This lane paints first on the shared canvas, cleared just before it, so
  // only its own brackets and callouts lie under the HUD yet.
  eraseHudRegions(ctx, frame);
}

/**
 * The sky's share behind a callout, 0 (ground) to 1 (sky), from
 * `skyBackdropFactorInto`: its plate is scaled by `1 + (SKY_PLATE_SCALE - 1)`
 * times it. Ground keeps the full per-theme plate; sky feathers down to
 * `SKY_PLATE_SCALE` of it, because the plate's whole job — holding small mono
 * text off busy sunlit imagery — does not exist against an empty horizon. See
 * `SKY_PLATE_SCALE` for the taste call.
 */
const _skyBehind = new Float64Array(1);

/**
 * The eye's height above the ellipsoid (m) for this paint, from the host
 * frame (the camera port's pose); undefined when the pose has none.
 */
function _eyeHeight(frame) {
  const height = frame.cameraHeight;
  return Number.isFinite(height) ? height : undefined;
}

/**
 * Give a layer's object its cohort hash, kept on it while its identity holds:
 * hashing builds strings, and this runs per contact on every solve. Out of
 * `_drawOverlay`'s own body so the per-contact paint loop stays as small as
 * the optimizer inlines it.
 */
function _stampCohortHash(obj, layerId, sourceId) {
  if (obj._cohortHashLayer === layerId && obj._cohortHashSource === sourceId)
    return;
  obj._cohortHash = stableIdentityHash(layerId, sourceId);
  obj._cohortHashLayer = layerId;
  obj._cohortHashSource = sourceId;
}

/**
 * Update camera motion state from screen flow (px/s) using two projections of
 * the previous ground point plus a zoom term, smoothed by a 120 ms EMA.
 * Zero allocations. Returns `{ isSettle: boolean }`.
 */
function _updateCameraMotion(frame, now, altitude, width, height) {
  _didCameraCut = false;
  const camPos = frame.cameraPosition;
  const vp = frame.viewProjectionMatrix;
  if (!camPos || !vp) return false;

  const prevState = _motionState;
  if (!_hasPrevCamera) {
    for (let i = 0; i < 16; i++) _prevVP[i] = vp[i];
    _prevCamX = camPos.x;
    _prevCamY = camPos.y;
    _prevCamZ = camPos.z;
    _prevHeight = altitude;
    _prevMotionTs = now;
    _hasPrevCamera = true;
    _flowEma = 0;
    _motionState = 'REST';
    _lowFlowSince = Number.NEGATIVE_INFINITY;
    return false;
  }

  const dtMs = now - _prevMotionTs;
  if (dtMs > 0) {
    // Detect single-frame camera teleports / scene cuts (e.g. Cockpit Next hop
    // or instant location jump): treat as a fresh settled frame rather than
    // locking the EMA in FAST.
    const jumpDx = camPos.x - _prevCamX;
    const jumpDy = camPos.y - _prevCamY;
    const jumpDz = camPos.z - _prevCamZ;
    const camJumpM = Math.sqrt(
      jumpDx * jumpDx + jumpDy * jumpDy + jumpDz * jumpDz,
    );
    const teleportThresholdM = Math.max(5_000, Math.max(0, _prevHeight) * 1.5);
    if (camJumpM > teleportThresholdM) {
      _didCameraCut = true;
      _flowEma = 0;
      _motionState = 'REST';
      _lowFlowSince = Number.NEGATIVE_INFINITY;
      _labelSolveDirty = true;
      for (let i = 0; i < 16; i++) _prevVP[i] = vp[i];
      _prevCamX = camPos.x;
      _prevCamY = camPos.y;
      _prevCamZ = camPos.z;
      _prevHeight = altitude;
      _prevMotionTs = now;
      return prevState === 'MOVING' || prevState === 'FAST';
    }

    // Ground point beneath the previous frame's camera position, plus an
    // off-center tangent point so top-down heading rotation also registers
    // real screen velocity. Only sample reference points that actually
    // projected near/inside the previous viewport (avoids w->0 explosions when
    // pitched forward toward the horizon in Cockpit / Bridge / oblique views).
    const r = Math.sqrt(
      _prevCamX * _prevCamX + _prevCamY * _prevCamY + _prevCamZ * _prevCamZ,
    );
    const maxPanPx = hypot2(width, height) * 2;
    const minVisX = -width * 0.25;
    const maxVisX = width * 1.25;
    const minVisY = -height * 0.25;
    const maxVisY = height * 1.25;
    let panPx = 0;
    let dx = 0;
    let dy = 0;
    let nadirVisible = false;
    if (r > 1) {
      const surfaceR = Math.max(1, r - Math.max(0, _prevHeight));
      const scale = surfaceR / r;
      const gx = _prevCamX * scale;
      const gy = _prevCamY * scale;
      const gz = _prevCamZ * scale;

      const w0 =
        _prevVP[3] * gx + _prevVP[7] * gy + _prevVP[11] * gz + _prevVP[15];
      const w1 = vp[3] * gx + vp[7] * gy + vp[11] * gz + vp[15];
      if (w0 > 1e-3 && w1 > 1e-3) {
        const inv0 = 1 / w0;
        const sx0 =
          ((_prevVP[0] * gx + _prevVP[4] * gy + _prevVP[8] * gz + _prevVP[12]) *
            inv0 *
            0.5 +
            0.5) *
          width;
        const sy0 =
          (0.5 -
            (_prevVP[1] * gx +
              _prevVP[5] * gy +
              _prevVP[9] * gz +
              _prevVP[13]) *
              inv0 *
              0.5) *
          height;
        if (
          sx0 >= minVisX &&
          sx0 <= maxVisX &&
          sy0 >= minVisY &&
          sy0 <= maxVisY
        ) {
          nadirVisible = true;
          const inv1 = 1 / w1;
          const sx1 =
            ((vp[0] * gx + vp[4] * gy + vp[8] * gz + vp[12]) * inv1 * 0.5 +
              0.5) *
            width;
          const sy1 =
            (0.5 -
              (vp[1] * gx + vp[5] * gy + vp[9] * gz + vp[13]) * inv1 * 0.5) *
            height;
          dx = sx1 - sx0;
          dy = sy1 - sy0;
          panPx = Math.min(maxPanPx, Math.sqrt(dx * dx + dy * dy));
        }
      }

      // Off-center reference point along a unit tangent perpendicular to nadir.
      const ux = _prevCamX / r;
      const uy = _prevCamY / r;
      const uz = _prevCamZ / r;
      let tx;
      let ty;
      let tz;
      if (Math.abs(uz) < 0.9) {
        tx = uy;
        ty = -ux;
        tz = 0;
      } else {
        tx = 0;
        ty = uz;
        tz = -uy;
      }
      const tLen = Math.sqrt(tx * tx + ty * ty + tz * tz);
      if (tLen > 1e-6) {
        const offsetM = Math.min(
          surfaceR * 0.5,
          Math.max(10, _prevHeight * 0.35),
        );
        const invT = offsetM / tLen;
        const px2 = gx + tx * invT;
        const py2 = gy + ty * invT;
        const pz2 = gz + tz * invT;
        const pw0 =
          _prevVP[3] * px2 + _prevVP[7] * py2 + _prevVP[11] * pz2 + _prevVP[15];
        const pw1 = vp[3] * px2 + vp[7] * py2 + vp[11] * pz2 + vp[15];
        if (pw0 > 1e-3 && pw1 > 1e-3) {
          const pinv0 = 1 / pw0;
          const psx0 =
            ((_prevVP[0] * px2 +
              _prevVP[4] * py2 +
              _prevVP[8] * pz2 +
              _prevVP[12]) *
              pinv0 *
              0.5 +
              0.5) *
            width;
          const psy0 =
            (0.5 -
              (_prevVP[1] * px2 +
                _prevVP[5] * py2 +
                _prevVP[9] * pz2 +
                _prevVP[13]) *
                pinv0 *
                0.5) *
            height;
          if (
            psx0 >= minVisX &&
            psx0 <= maxVisX &&
            psy0 >= minVisY &&
            psy0 <= maxVisY
          ) {
            const pinv1 = 1 / pw1;
            const psx1 =
              ((vp[0] * px2 + vp[4] * py2 + vp[8] * pz2 + vp[12]) *
                pinv1 *
                0.5 +
                0.5) *
              width;
            const psy1 =
              (0.5 -
                (vp[1] * px2 + vp[5] * py2 + vp[9] * pz2 + vp[13]) *
                  pinv1 *
                  0.5) *
              height;
            const pdx = psx1 - psx0;
            const pdy = psy1 - psy0;
            const periphPx = Math.min(
              maxPanPx,
              Math.sqrt(pdx * pdx + pdy * pdy),
            );
            if (periphPx > panPx) {
              panPx = periphPx;
              if (hypot2(dx, dy) <= 0.5) {
                dx = pdx;
                dy = pdy;
              }
            }
          }
        }
      }

      // Forward look-ray fallback for horizon / Cockpit / Bridge / oblique views
      // where nadir sits outside the viewport: row 3 of a perspective VP matrix
      // gives the camera's forward axis, so a point ahead along that ray tracks
      // real angular look speed without false ground-parallax spikes.
      if (!nadirVisible) {
        const fxRaw = _prevVP[3];
        const fyRaw = _prevVP[7];
        const fzRaw = _prevVP[11];
        const fLen = Math.sqrt(fxRaw * fxRaw + fyRaw * fyRaw + fzRaw * fzRaw);
        if (fLen > 1e-6) {
          const fx = fxRaw / fLen;
          const fy = fyRaw / fLen;
          const fz = fzRaw / fLen;
          const downDot = -(fx * ux + fy * uy + fz * uz);
          const lookDistM =
            downDot > 0.2
              ? Math.min(
                  surfaceR * 0.5,
                  Math.max(100, Math.max(0, _prevHeight) / downDot),
                )
              : Math.max(Math.max(0, _prevHeight) * 2, 25_000);
          const lx = _prevCamX + fx * lookDistM;
          const ly = _prevCamY + fy * lookDistM;
          const lz = _prevCamZ + fz * lookDistM;
          const lw0 =
            _prevVP[3] * lx + _prevVP[7] * ly + _prevVP[11] * lz + _prevVP[15];
          const lw1 = vp[3] * lx + vp[7] * ly + vp[11] * lz + vp[15];
          if (lw0 > 1e-3 && lw1 > 1e-3) {
            const linv0 = 1 / lw0;
            const lsx0 =
              ((_prevVP[0] * lx +
                _prevVP[4] * ly +
                _prevVP[8] * lz +
                _prevVP[12]) *
                linv0 *
                0.5 +
                0.5) *
              width;
            const lsy0 =
              (0.5 -
                (_prevVP[1] * lx +
                  _prevVP[5] * ly +
                  _prevVP[9] * lz +
                  _prevVP[13]) *
                  linv0 *
                  0.5) *
              height;
            const linv1 = 1 / lw1;
            const lsx1 =
              ((vp[0] * lx + vp[4] * ly + vp[8] * lz + vp[12]) * linv1 * 0.5 +
                0.5) *
              width;
            const lsy1 =
              (0.5 -
                (vp[1] * lx + vp[5] * ly + vp[9] * lz + vp[13]) * linv1 * 0.5) *
              height;
            const ldx = lsx1 - lsx0;
            const ldy = lsy1 - lsy0;
            const lookPx = Math.min(maxPanPx, Math.sqrt(ldx * ldx + ldy * ldy));
            if (lookPx > panPx) {
              panPx = lookPx;
              dx = ldx;
              dy = ldy;
            }
          }
        }
      }
    }
    const altDeltaFrac =
      _prevHeight > 0 && altitude > 0
        ? Math.abs(_prevHeight / altitude - 1)
        : 0;
    const zoomPx =
      altDeltaFrac > 0
        ? Math.min(height * 3, altDeltaFrac * (height * 0.22))
        : 0;
    const vInst = ((panPx + zoomPx) * 1000) / dtMs;
    _isZooming =
      zoomPx > 1.5 && (zoomPx >= panPx * 0.4 || altDeltaFrac > 0.015);
    const alpha = 1 - Math.exp(-dtMs / MOTION_EMA_TAU_MS);
    _flowEma = _flowEma + alpha * (vInst - _flowEma);
    if (panPx > 0.5) {
      // Incoming side is opposite screen drift of ground points.
      const dirLen = Math.sqrt(dx * dx + dy * dy);
      if (dirLen > 0.5) {
        _flowDirX = -dx / dirLen;
        _flowDirY = -dy / dirLen;
      }
    }

    // A steady orbital scroll is slower than a hand pan. Keep the moving
    // solve policy throughout that drift, including between Cesium move-end events.
    const movingEnter = _orbitalActive ? 4 : MOTION_MOVING_ENTER_PX_S;
    const movingExit = _orbitalActive ? 1 : MOTION_MOVING_EXIT_PX_S;
    if (frame.cameraMoveEnd !== true || _orbitalActive) {
      if (_motionState === 'FAST') {
        if (_flowEma < MOTION_FAST_EXIT_PX_S) {
          if (_flowEma < movingExit) {
            if (!Number.isFinite(_lowFlowSince)) _lowFlowSince = now;
            if (now - _lowFlowSince >= MOTION_REST_SETTLE_MS) {
              _motionState = 'REST';
              _isZooming = false;
              _lowFlowSince = Number.NEGATIVE_INFINITY;
            } else {
              _motionState = 'MOVING';
            }
          } else {
            _motionState = 'MOVING';
            _lowFlowSince = Number.NEGATIVE_INFINITY;
          }
        }
      } else if (_flowEma >= MOTION_FAST_ENTER_PX_S) {
        _motionState = 'FAST';
        _lowFlowSince = Number.NEGATIVE_INFINITY;
      } else if (_flowEma >= movingEnter) {
        _motionState = 'MOVING';
        _lowFlowSince = Number.NEGATIVE_INFINITY;
      } else if (_motionState === 'MOVING') {
        if (_flowEma < movingExit) {
          if (!Number.isFinite(_lowFlowSince)) _lowFlowSince = now;
          if (now - _lowFlowSince >= MOTION_REST_SETTLE_MS) {
            _motionState = 'REST';
            _isZooming = false;
            _lowFlowSince = Number.NEGATIVE_INFINITY;
          }
        } else {
          _lowFlowSince = Number.NEGATIVE_INFINITY;
        }
      }
    }

    for (let i = 0; i < 16; i++) _prevVP[i] = vp[i];
    _prevCamX = camPos.x;
    _prevCamY = camPos.y;
    _prevCamZ = camPos.z;
    _prevHeight = altitude;
    _prevMotionTs = now;
  }

  if (frame.cameraMoveEnd === true && !_orbitalActive) {
    _flowEma = 0;
    _isZooming = false;
    _motionState = 'REST';
    _lowFlowSince = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < 16; i++) _prevVP[i] = vp[i];
    _prevCamX = camPos.x;
    _prevCamY = camPos.y;
    _prevCamZ = camPos.z;
    _prevHeight = altitude;
    _prevMotionTs = now;
  }

  return (
    (prevState === 'MOVING' || prevState === 'FAST') && _motionState === 'REST'
  );
}

const _glyphEcho = { band: 0, spreadPx: 0 };
const _glyphScreen = new ScreenPoint();

// Include a guard band for a contact crossing an edge between label solves.
function nearViewport(position, m) {
  const { x, y, z } = position;
  const w = m[3] * x + m[7] * y + m[11] * z + m[15];
  return (
    w > 0 &&
    Math.abs(m[0] * x + m[4] * y + m[8] * z + m[12]) < w * 1.25 &&
    Math.abs(m[1] * x + m[5] * y + m[9] * z + m[13]) < w * 1.25
  );
}

function _projectGlyph(obj, vp, width, height) {
  if (obj.cardEntryId) {
    const screen = getOverlayProjectedAnchor(
      obj.cardSourceId,
      obj.cardEntryId,
      obj.position,
    );
    if (screen) return screen;
  }
  // For a GPU-only glyph the layer supplies its drawn world anchor. Project
  // it once and feed the same CSS point to both the path and text placement.
  const { x, y, z } = obj.position;
  const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
  if (w <= 0) return null;
  const invW = 1 / w;
  _glyphScreen.x =
    ((vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) * invW * 0.5 + 0.5) * width;
  _glyphScreen.y =
    (0.5 - (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) * invW * 0.5) * height;
  // A host-projected anchor above is already on the lens; this one moves to
  // where the sensor's lens draws it (rejecting out-of-texture source UVs).
  if (_sensor.warp) {
    if (
      _glyphScreen.x < 0 ||
      _glyphScreen.x > width ||
      _glyphScreen.y < 0 ||
      _glyphScreen.y > height
    )
      return null;
    warpScenePixel(_glyphScreen, width, height, _sensor.k1, _sensor.k2);
  }
  return _glyphScreen;
}

/** `_projectGlyph` of a candidate read into `_candXYZ`: the same sums. */
function _projectGlyphAt(obj, vp, width, height) {
  if (obj.cardEntryId) {
    const screen = getOverlayProjectedAnchor(
      obj.cardSourceId,
      obj.cardEntryId,
      obj.position,
    );
    if (screen) return screen;
  }
  // For a GPU-only glyph the layer supplies its drawn world anchor. Project
  // it once and feed the same CSS point to both the path and text placement.
  const x = _candXYZ[0];
  const y = _candXYZ[1];
  const z = _candXYZ[2];
  const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
  if (w <= 0) return null;
  const invW = 1 / w;
  _glyphScreen.x =
    ((vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) * invW * 0.5 + 0.5) * width;
  _glyphScreen.y =
    (0.5 - (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) * invW * 0.5) * height;
  // A host-projected anchor above is already on the lens; this one moves to
  // where the sensor's lens draws it (rejecting out-of-texture source UVs).
  if (_sensor.warp) {
    if (
      _glyphScreen.x < 0 ||
      _glyphScreen.x > width ||
      _glyphScreen.y < 0 ||
      _glyphScreen.y > height
    )
      return null;
    warpScenePixel(_glyphScreen, width, height, _sensor.k1, _sensor.k2);
  }
  return _glyphScreen;
}

function _bracketShapeFor(obj) {
  if (obj.bracketShape === 'frame') return BRACKET_SHAPE_FRAME;
  if (obj.bracketShape === 'half') return BRACKET_SHAPE_HALF;
  if (obj.tier?.startsWith('transit_') === true) return BRACKET_SHAPE_TRANSIT;
  const type = obj.type;
  if (type === 'CAM' || type === 'ALPR' || type === 'BIKE' || type === 'SITE') {
    return BRACKET_SHAPE_HALF;
  }
  return BRACKET_SHAPE_CORNER;
}

/**
 * Unlabeled (T2) brackets now share the exact same icon-hugging extents as
 * labeled (T1) brackets (differentiated cleanly by alpha only) — eliminating
 * both the unlabeled SEA 18×12 bloat and the 1-frame size pop on label enter/exit.
 */
function _t2HalfW(_type, baseW, _bracketShape) {
  return baseW;
}

function _t2HalfH(_type, baseH, _bracketShape) {
  return baseH;
}

/** Compute icon-hugging base half-extents (renderer-owned footprints win for every type). */
function _baseHalfExtents(obj, camPos, isProtected, out) {
  const type = obj.type;
  // 1. Any layer supplying its exact GPU-matched drawn icon footprint wins!
  if (obj.bracketHalfWidth > 0 && obj.bracketHalfHeight > 0) {
    if (type === 'AIR' || type === 'SEA') {
      out.halfW = obj.bracketHalfWidth;
      out.halfH = obj.bracketHalfHeight;
      return;
    }
    const pad = isProtected ? 3 : 0;
    const minH =
      obj.bracketShape === 'frame'
        ? 3
        : type === 'SAT'
          ? isProtected
            ? 11
            : 8
          : 6;
    out.halfW = Math.max(minH, obj.bracketHalfWidth + pad);
    out.halfH = Math.max(minH, obj.bracketHalfHeight + pad);
    return;
  }
  if (type === 'AIR') {
    // Tightened fallback when a flight source omits bracketHalfWidth: uses the
    // actual nonlinear 1.7 -> 0.5 airliner class curve instead of legacy 3.0x.
    const dx = camPos.x - obj.position.x;
    const dy = camPos.y - obj.position.y;
    const dz = camPos.z - obj.position.z;
    const s = iconNearFarScale(
      AIR_FALLBACK_CURVE,
      Math.sqrt(dx * dx + dy * dy + dz * dz),
    );
    const half = _clamp(
      Math.ceil(20 * s * 0.46) + (isProtected ? 5 : 2),
      6,
      36,
    );
    out.halfW = half;
    out.halfH = half;
  } else if (type === 'SAT') {
    // Comfortable optical breathing room around small orbital satellite dots.
    const half = isProtected ? 11 : 8;
    out.halfW = half;
    out.halfH = half;
  } else if (type === 'FIRE') {
    const base = _clamp(
      6 + 2.5 * Math.log10(1 + Math.max(0, Number(obj.frp) || 0)),
      6,
      18,
    );
    const half = isProtected ? base + 3 : base;
    out.halfW = half;
    out.halfH = half;
  } else if (type === 'QUAKE') {
    const base = _clamp(
      6 + 2.5 * Math.max(0, (Number(obj.magnitude) || 3) - 3),
      6,
      18,
    );
    const half = isProtected ? base + 3 : base;
    out.halfW = half;
    out.halfH = half;
  } else if (type === 'LAUNCH') {
    const half = isProtected ? 15 : 12;
    out.halfW = half;
    out.halfH = half;
  } else if (
    type === 'AQI' ||
    type === 'CAM' ||
    type === 'ALPR' ||
    type === 'BIKE'
  ) {
    const half = isProtected ? 10 : 7;
    out.halfW = half;
    out.halfH = half;
  } else if (type === 'SITE') {
    const half = isProtected ? 13 : 10;
    out.halfW = half;
    out.halfH = half;
  } else if (isProtected) {
    out.halfW = 14;
    out.halfH = 12;
  } else {
    out.halfW = 11;
    out.halfH = 7;
  }
}
/**
 * The half extents `_baseHalfExtents` writes, a class of its own holding
 * numbers from the start: an object literal shares its shape with every
 * literal of the same fields, and one of those holding anything else would
 * box each number written here.
 */
class Extents {
  constructor() {
    this.halfW = 11.5;
    this.halfH = 7.5;
  }
}
const _extentScratch = new Extents();
const _lostBoxPosition = new Vec3();

// At orbital scale, acquire a bracket only when its anchor clears the limb by
// one radial metre. Once visible it stays so until the renderer culls the anchor.
const HORIZON_ENTRY_MARGIN_M = 1;
const _horizonEntryPoint = new Vec3();

function _aboveDetectionHorizon(occluder, position, state, obj) {
  if (!occluder.isPointVisible(position)) return false;
  if (
    obj?.type === 'SAT' ||
    (!_orbitalActive &&
      _currentViewRegime !== 'globe' &&
      _currentViewRegime !== 'continental')
  )
    return true;
  const previous = _paintFrameStamp - 1;
  if (
    state?.paintedStamp === previous ||
    obj?._protectedPaintStamp === previous
  )
    return true;
  const { x, y, z } = position;
  const scale = 1 - HORIZON_ENTRY_MARGIN_M / Math.sqrt(x * x + y * y + z * z);
  _horizonEntryPoint.x = x * scale;
  _horizonEntryPoint.y = y * scale;
  _horizonEntryPoint.z = z * scale;
  return occluder.isPointVisible(_horizonEntryPoint);
}

/**
 * The candidate's position this pass, read once into numbers
 * (`_readCandidate`) for the horizon test, the projection and the bracket
 * groups' sample: each read of a point at code that reads points of every
 * kind boxes its numbers, so it is read here once rather than there each time.
 */
const _candXYZ = new Float64Array(3);
/** `_aboveDetectionHorizonAt`'s point a metre inside the candidate's. */
const _entryXYZ = new Float64Array(3);

/** The bracket groups' sample of the candidate in `_candXYZ` (`_sampleBox`). */
function _sampleCandidate(frame, type) {
  return _bracketGroups.sampleAtXYZ(frame, _candXYZ, _sampleBox, type);
}

/**
 * Read a candidate's position into `_candXYZ`: from its `positionXYZ` when it
 * carries one (a `Float64Array` of x, y and z that its layer keeps equal to
 * `position`), else from `position`. A typed array is read here with nothing
 * boxed, where `position` stored as a class has its numbers boxed: this line
 * reads the points of every layer.
 */
function _readCandidate(obj) {
  const xyz = obj.positionXYZ;
  // An array shorter than a point is not one: `position` it is.
  if (xyz !== undefined && xyz !== null && xyz.length >= 3) {
    _candXYZ[0] = xyz[0];
    _candXYZ[1] = xyz[1];
    _candXYZ[2] = xyz[2];
    return;
  }
  const position = obj.position;
  _candXYZ[0] = position.x;
  _candXYZ[1] = position.y;
  _candXYZ[2] = position.z;
}

/**
 * `_aboveDetectionHorizon` of the candidate in `_candXYZ`, through the
 * occluder's numeric test where it has one: the same tests in the same order.
 */
function _aboveDetectionHorizonAt(occluder, position, state, obj) {
  if (typeof occluder.isPointVisibleAt !== 'function')
    return _aboveDetectionHorizon(occluder, position, state, obj);
  if (!occluder.isPointVisibleAt(_candXYZ)) return false;
  if (
    obj?.type === 'SAT' ||
    (!_orbitalActive &&
      _currentViewRegime !== 'globe' &&
      _currentViewRegime !== 'continental')
  )
    return true;
  const previous = _paintFrameStamp - 1;
  if (
    state?.paintedStamp === previous ||
    obj?._protectedPaintStamp === previous
  )
    return true;
  const x = _candXYZ[0];
  const y = _candXYZ[1];
  const z = _candXYZ[2];
  const scale = 1 - HORIZON_ENTRY_MARGIN_M / Math.sqrt(x * x + y * y + z * z);
  _entryXYZ[0] = x * scale;
  _entryXYZ[1] = y * scale;
  _entryXYZ[2] = z * scale;
  return occluder.isPointVisibleAt(_entryXYZ);
}

/** `_contactAboveHorizon` of a candidate read into `_candXYZ`. */
function _contactAboveHorizonAt(occluder, obj, state) {
  if (_aboveDetectionHorizonAt(occluder, obj.position, state, obj)) return true;
  return _releaseBelowHorizon(obj, state);
}

function _contactAboveHorizon(occluder, obj, state) {
  if (_aboveDetectionHorizon(occluder, obj.position, state, obj)) return true;
  return _releaseBelowHorizon(obj, state);
}

/**
 * `_aboveDetectionHorizon` of a contact of `type`, protected on the paint
 * frame `protectedStamp`, at `position`.
 */
function _aboveDetectionHorizonOf(
  occluder,
  position,
  state,
  type,
  protectedStamp,
) {
  if (!occluder.isPointVisible(position)) return false;
  if (
    type === 'SAT' ||
    (!_orbitalActive &&
      _currentViewRegime !== 'globe' &&
      _currentViewRegime !== 'continental')
  )
    return true;
  const previous = _paintFrameStamp - 1;
  if (state?.paintedStamp === previous || protectedStamp === previous)
    return true;
  const { x, y, z } = position;
  const scale = 1 - HORIZON_ENTRY_MARGIN_M / Math.sqrt(x * x + y * y + z * z);
  _horizonEntryPoint.x = x * scale;
  _horizonEntryPoint.y = y * scale;
  _horizonEntryPoint.z = z * scale;
  return occluder.isPointVisible(_horizonEntryPoint);
}

/**
 * The pass's horizon in numbers (the occluder's `horizonInto`), for the
 * rows' tests: taken once a detection pass (`_detectionPass`; the eye does
 * not move within one), for the occluder it was taken from.
 */
const _rowHorizon = new Float64Array(7);
let _rowHorizonOf = null;
let _rowHorizonPass = -1;
let _rowHorizonNumeric = false;

/**
 * Take the pass's horizon numbers from `occluder` if not taken yet.
 * @returns {boolean} Whether they are there (`_rowHorizonHides` answers);
 *   else the occluder's own test is asked.
 */
function _takeRowHorizon(occluder) {
  if (_rowHorizonOf !== occluder || _rowHorizonPass !== _detectionPass) {
    _rowHorizonOf = occluder;
    _rowHorizonPass = _detectionPass;
    _rowHorizonNumeric =
      typeof occluder.horizonInto === 'function' &&
      occluder.horizonInto(_rowHorizon) === true;
  }
  return _rowHorizonNumeric;
}

/**
 * Whether the paint's horizon (`_rowHorizon`) hides the point in
 * `xyz[0..2]`: the renderer's `isOccludedAt`, its sums in its order.
 */
function _rowHorizonHides(xyz) {
  const h = _rowHorizon;
  const tx = xyz[0] * h[0] - h[3];
  const ty = xyz[1] * h[1] - h[4];
  const tz = xyz[2] * h[2] - h[5];
  const dot = -(tx * h[3] + ty * h[4] + tz * h[5]);
  const limb = h[6];
  return limb < 0
    ? dot > 0
    : dot > limb && (dot * dot) / (tx * tx + ty * ty + tz * tz) > limb;
}

/**
 * `_contactAboveHorizonAt` of a row read into `_candXYZ` (`_readRow`), of
 * type `type`: the same tests in the same order, its box let go below.
 * `seenAbove`: its collection this pass found it on this side by the same
 * first test (`_rowSeenAbove`), not made again.
 */
function _rowAboveHorizon(occluder, cols, slot, type, state, seenAbove) {
  _takeRowHorizon(occluder);
  let above;
  if (typeof occluder.isPointVisibleAt !== 'function') {
    // A packed object, or a source slot's record where one was made.
    const rec = cols.records[slot];
    const protectedStamp =
      rec === undefined ? undefined : rec._protectedPaintStamp;
    let position = _candPos;
    if (cols.packed) position = rec.position;
    else {
      _candPos.x = _candXYZ[0];
      _candPos.y = _candXYZ[1];
      _candPos.z = _candXYZ[2];
    }
    above = _aboveDetectionHorizonOf(
      occluder,
      position,
      state,
      type,
      protectedStamp,
    );
  } else if (
    _rowHorizonNumeric
      ? !seenAbove && _rowHorizonHides(_candXYZ)
      : !occluder.isPointVisibleAt(_candXYZ)
  )
    above = false;
  else if (
    type === 'SAT' ||
    (!_orbitalActive &&
      _currentViewRegime !== 'globe' &&
      _currentViewRegime !== 'continental')
  )
    above = true;
  else if (_rowHorizonNumeric) {
    // Clear of the horizon by the entry margin, or painted last frame (its
    // own or its record's stamp): the numbers first, as most rows are clear
    // by them, and the record (a load from the heap) only for one they hide.
    const x = _candXYZ[0];
    const y = _candXYZ[1];
    const z = _candXYZ[2];
    const scale = 1 - HORIZON_ENTRY_MARGIN_M / Math.sqrt(x * x + y * y + z * z);
    _entryXYZ[0] = x * scale;
    _entryXYZ[1] = y * scale;
    _entryXYZ[2] = z * scale;
    if (!_rowHorizonHides(_entryXYZ)) above = true;
    else {
      const previous = _paintFrameStamp - 1;
      if (state?.paintedStamp === previous) above = true;
      else {
        const rec = cols.records[slot];
        above = rec !== undefined && rec._protectedPaintStamp === previous;
      }
    }
  } else {
    // Read only here: most rows are judged by the horizon alone.
    const rec = cols.records[slot];
    const protectedStamp =
      rec === undefined ? undefined : rec._protectedPaintStamp;
    const previous = _paintFrameStamp - 1;
    if (state?.paintedStamp === previous || protectedStamp === previous)
      above = true;
    else {
      const x = _candXYZ[0];
      const y = _candXYZ[1];
      const z = _candXYZ[2];
      const scale =
        1 - HORIZON_ENTRY_MARGIN_M / Math.sqrt(x * x + y * y + z * z);
      _entryXYZ[0] = x * scale;
      _entryXYZ[1] = y * scale;
      _entryXYZ[2] = z * scale;
      above = occluder.isPointVisibleAt(_entryXYZ);
    }
  }
  if (above) return true;
  return _releaseBelowHorizon(state ? _rowRecord(cols, slot) : null, state);
}

/** `_projectGlyphAt` of a row read into `_candXYZ`: the same sums. */
function _projectRowAt(cols, slot, vp, width, height) {
  const hasCard = cols.packed
    ? (cols.flags[slot] & FLAG_HAS_CARD) !== 0
    : cols.cardEntry[slot] >= 0;
  if (hasCard) {
    let screen;
    if (cols.packed) {
      const rec = cols.records[slot];
      screen = getOverlayProjectedAnchor(
        rec.cardSourceId,
        rec.cardEntryId,
        rec.position,
      );
    } else {
      // A slot's card by its columns, at the row's point: its record (a
      // load from the heap, made and placed) only once it is on the screen.
      _candPos.x = _candXYZ[0];
      _candPos.y = _candXYZ[1];
      _candPos.z = _candXYZ[2];
      screen = getOverlayProjectedAnchor(
        cols.stringAt(cols.cardSource[slot]),
        cols.stringAt(cols.cardEntry[slot]),
        _candPos,
      );
    }
    if (screen) return screen;
  }
  const x = _candXYZ[0];
  const y = _candXYZ[1];
  const z = _candXYZ[2];
  const w = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
  if (w <= 0) return null;
  const invW = 1 / w;
  _glyphScreen.x =
    ((vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) * invW * 0.5 + 0.5) * width;
  _glyphScreen.y =
    (0.5 - (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) * invW * 0.5) * height;
  if (_sensor.warp) {
    if (
      _glyphScreen.x < 0 ||
      _glyphScreen.x > width ||
      _glyphScreen.y < 0 ||
      _glyphScreen.y > height
    )
      return null;
    warpScenePixel(_glyphScreen, width, height, _sensor.k1, _sensor.k2);
  }
  return _glyphScreen;
}

/**
 * The bracket a row's columns gave (`_rowBaseHalfExtents`), before padding:
 * its half width and height (in an array: each number written to a module
 * variable is boxed).
 */
const _rowBracket = new Float64Array(2);

/**
 * `_baseHalfExtents` of a row read into `_candXYZ`, of type `type`: its
 * bracket from its columns (a packed object's own, a source slot's sized by
 * `_rowReader`), the rest as there.
 */
function _rowBaseHalfExtents(cols, slot, type, camPos, isProtected, out) {
  let bw = 0;
  let bh = 0;
  if (cols.packed) {
    if (cols.sizeKind[slot] === SIZE_FIXED) {
      bw = cols.size[slot * SIZE_STRIDE];
      bh = cols.size[slot * SIZE_STRIDE + 1];
    }
  } else {
    if (!_rowsViewed) _viewRows();
    _rowReader.bracket(cols, slot, _candXYZ);
    bw = _rowReader.out[OUT_HALF_WIDTH];
    bh = _rowReader.out[OUT_HALF_HEIGHT];
  }
  _rowBracket[0] = bw;
  _rowBracket[1] = bh;
  if (bw > 0 && bh > 0) {
    if (type === 'AIR' || type === 'SEA') {
      out.halfW = bw;
      out.halfH = bh;
      return;
    }
    const isFrame = cols.packed && cols.records[slot]?.bracketShape === 'frame';
    const pad = isProtected ? 3 : 0;
    const minH = isFrame ? 3 : type === 'SAT' ? (isProtected ? 11 : 8) : 6;
    out.halfW = Math.max(minH, bw + pad);
    out.halfH = Math.max(minH, bh + pad);
    return;
  }
  // The sums of `iconNearFarScale` and `_clamp` written out: a number
  // passed to a call is boxed, and this runs for every row in view.
  if (type === 'AIR') {
    const dx = camPos.x - _candXYZ[0];
    const dy = camPos.y - _candXYZ[1];
    const dz = camPos.z - _candXYZ[2];
    const distanceM = Math.sqrt(dx * dx + dy * dy + dz * dz);
    let s = 1;
    if (Number.isFinite(distanceM)) {
      const nearSq = AIR_FALLBACK_NEAR * AIR_FALLBACK_NEAR;
      const farSq = AIR_FALLBACK_FAR * AIR_FALLBACK_FAR;
      const rawT = (distanceM * distanceM - nearSq) / (farSq - nearSq);
      const t = Math.pow(Math.max(0, Math.min(1, rawT)), 0.2);
      s =
        AIR_FALLBACK_CURVE.nearValue +
        (AIR_FALLBACK_CURVE.farValue - AIR_FALLBACK_CURVE.nearValue) * t;
    }
    const half = Math.max(
      6,
      Math.min(36, Math.ceil(20 * s * 0.46) + (isProtected ? 5 : 2)),
    );
    out.halfW = half;
    out.halfH = half;
  } else if (type === 'SAT') {
    const half = isProtected ? 11 : 8;
    out.halfW = half;
    out.halfH = half;
  } else if (type === 'FIRE') {
    const frp = cols.num[slot * NUM_STRIDE + NUM_FRP];
    const base = Math.max(
      6,
      Math.min(18, 6 + 2.5 * Math.log10(1 + Math.max(0, frp || 0))),
    );
    const half = isProtected ? base + 3 : base;
    out.halfW = half;
    out.halfH = half;
  } else if (type === 'QUAKE') {
    const magnitude = cols.num[slot * NUM_STRIDE + NUM_MAGNITUDE];
    const base = Math.max(
      6,
      Math.min(18, 6 + 2.5 * Math.max(0, (magnitude || 3) - 3)),
    );
    const half = isProtected ? base + 3 : base;
    out.halfW = half;
    out.halfH = half;
  } else if (type === 'LAUNCH') {
    const half = isProtected ? 15 : 12;
    out.halfW = half;
    out.halfH = half;
  } else if (
    type === 'AQI' ||
    type === 'CAM' ||
    type === 'ALPR' ||
    type === 'BIKE'
  ) {
    const half = isProtected ? 10 : 7;
    out.halfW = half;
    out.halfH = half;
  } else if (type === 'SITE') {
    const half = isProtected ? 13 : 10;
    out.halfW = half;
    out.halfH = half;
  } else if (isProtected) {
    out.halfW = 14;
    out.halfH = 12;
  } else {
    out.halfW = 11;
    out.halfH = 7;
  }
}

/** A row's object for what reads one past the bracket: placed and sized. */
function _rowObject(cols, slot) {
  const rec = _rowRecord(cols, slot);
  if (!cols.packed) {
    rec.bracketHalfWidth = _rowBracket[0];
    rec.bracketHalfHeight = _rowBracket[1];
  }
  return rec;
}

/**
 * Whether a contact is an ambient surface one in deep space
 * (`isAmbientSurfaceInDeepSpace`), its spotlight record read only when the
 * spotlight is on.
 */
function _rowAmbientSurface(
  spotlightActive,
  type,
  isTracked,
  layerId,
  sourceId,
  cols,
  slot,
) {
  return (
    type !== 'SAT' &&
    !isTracked &&
    !_rowSpotlightMatched(
      spotlightActive,
      hasLayerSpotlight(layerId),
      layerId,
      sourceId,
      cols,
      slot,
    )
  );
}

/** A candidate below the horizon: its box let go, as `_contactAboveHorizon` does. */
function _releaseBelowHorizon(obj, state) {
  // This contact supplied a current position. Replaying its old visible
  // position as a missing contact would flash a bracket through the limb.
  if (state) {
    const key = _detectionKeyForObj(obj, state.layerId, state.sourceId);
    markRelease(key, 'edge', 'horizon');
    _labelArbiter.remove(key);
    _retireBoxState(state);
  }
  return false;
}

// Translate a sliding or fading plate to the nearest edge of each blocker. The caller
// validates the final rectangle against all blockers, including higher lanes.
function _clearCalloutRect(rect, ui, plates, count) {
  for (let i = 0; i < ui.length + count; i++) {
    const other = i < ui.length ? ui[i] : plates[i - ui.length];
    const left = rect.x + rect.w - other.x;
    const right = other.x + other.w - rect.x;
    const up = rect.y + rect.h - other.y;
    const down = other.y + other.h - rect.y;
    const shift = Math.min(left, right, up, down);
    if (shift <= 0) continue;
    if (shift === left) rect.x = other.x - rect.w;
    else if (shift === right) rect.x = other.x + other.w;
    else if (shift === up) rect.y = other.y - rect.h;
    else rect.y = other.y + other.h;
  }
}

// Both sweeps retire a contact crossing panel chrome through the same lost-box
// fade. Keep its world position current so the exit stays attached to the glyph.
// `_anchorBehindUi`'s anchor (x, y), written by its caller just before the
// call: passed as numbers, every contact of every frame would box them.
const _anchorArgs = new Float64Array(2);

function _anchorBehindUi(rects, state, position) {
  const x = _anchorArgs[0];
  const y = _anchorArgs[1];
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) {
      if (state) {
        state.lastX = position.x;
        state.lastY = position.y;
        state.lastZ = position.z;
      }
      return true;
    }
  }
  return false;
}

/** Zero-allocation in-place introsort/quicksort over an Int32Array cell list. */

// `_computeSpreadRank`'s numbers (x, y, cell size), written by its caller just
// before the call: passed as numbers they would be boxed.

function _detectionKeyForObj(obj, layerId, sourceId) {
  if (obj._detKeyLayer === layerId && obj._detKeySource === sourceId) {
    return obj._detKey;
  }
  const key = _detectionKey(layerId, sourceId);
  obj._detKey = key;
  obj._detKeyLayer = layerId;
  obj._detKeySource = sourceId;
  return key;
}

/**
 * A label candidate (`_acquireCandidateRecord`), every field in its own
 * class from the start: a candidate is written every paint, and fields
 * added later, or numbers a shape holds as any value, have each number
 * written boxed. Its numbers' starting values are written as they were.
 */
class CandidateRecord {
  constructor() {
    this._candStamp = 0;
    this.key = '';
    this.layerId = '';
    this.sourceId = null;
    this.type = 'UNK';
    this.priority = 0;
    this.screenX = 0;
    this.screenY = 0;
    this.centerDistance = 0;
    this.keyholeAlpha = 0;
    this.spreadRank = 0;
    this.placements = NO_PLACEMENTS;
    // Its placements by how many it has: an array of each length, made
    // once and written (`_buildLabelPlacementsInto`).
    this._placementsByCount = [
      [null],
      [null, null],
      [null, null, null],
      [null, null, null, null],
    ];
    this._slots = [
      {
        corner: 'TOP',
        leadToSide: 'BOTTOM',
        obstructed: false,
        cardX: 0,
        cardY: 0,
        leadFromX: 0,
        leadFromY: 0,
        leadToX: 0,
        leadToY: 0,
        centerX: 0,
        centerY: 0,
        keyholeAlpha: 0,
        primaryX: 0,
        microX: 0,
        baseline: 0,
        rect: new CornerRect(),
      },
      {
        corner: 'BOTTOM',
        leadToSide: 'TOP',
        obstructed: false,
        cardX: 0,
        cardY: 0,
        leadFromX: 0,
        leadFromY: 0,
        leadToX: 0,
        leadToY: 0,
        centerX: 0,
        centerY: 0,
        keyholeAlpha: 0,
        primaryX: 0,
        microX: 0,
        baseline: 0,
        rect: new CornerRect(),
      },
      {
        corner: 'RIGHT',
        leadToSide: 'LEFT',
        obstructed: false,
        cardX: 0,
        cardY: 0,
        leadFromX: 0,
        leadFromY: 0,
        leadToX: 0,
        leadToY: 0,
        centerX: 0,
        centerY: 0,
        keyholeAlpha: 0,
        primaryX: 0,
        microX: 0,
        baseline: 0,
        rect: new CornerRect(),
      },
      {
        corner: 'LEFT',
        leadToSide: 'RIGHT',
        obstructed: false,
        cardX: 0,
        cardY: 0,
        leadFromX: 0,
        leadFromY: 0,
        leadToX: 0,
        leadToY: 0,
        centerX: 0,
        centerY: 0,
        keyholeAlpha: 0,
        primaryX: 0,
        microX: 0,
        baseline: 0,
        rect: new CornerRect(),
      },
    ];
    this._anchorX = 0;
    this._anchorY = 0;
    this.color = '';
    this.sonarFactor = 1;
    this.plateScale = 1;
    this.primary = '';
    this.micro = '';
    this.hasMicro = false;
    this.dimMicro = false;
    this.cardSourceId = '';
    this.cardEntryId = '';
    this._cardCharW = 0;
    this._cardW = 0;
    this._cardH = 0;
    this._cardPrimaryX = 0;
    this._cardMicroX = 0;
    this._cardBaseline = 0;
    this.spotlightMatch = false;
    this.emphasis = false;
  }
}

function _acquireCandidateRecord(key) {
  let rec = _candidateCache.get(key);
  if (rec) return rec;
  rec = _candidateFreeList.pop();
  if (!rec) {
    rec = new CandidateRecord();
  }
  rec.key = key;
  _candidateCache.set(key, rec);
  return rec;
}

function _pruneCandidateCache() {
  if (_candidateCache.size <= _labelArbiter.states.size * 2 + 64) return;
  for (const [key, rec] of _candidateCache) {
    if (_isCurrentCandidate(key) || _labelArbiter.states.has(key)) continue;
    _candidateCache.delete(key);
    rec.sourceId = null;
    rec.placements = NO_PLACEMENTS;
    if (_candidateFreeList.length < 512) _candidateFreeList.push(rec);
  }
}

/** Populate pooled candidate placements in place (zero per-frame allocations). */
/**
 * A candidate's placements where it has none: one empty array, never written.
 * Where it has some, `_buildLabelPlacementsInto` sorts them in
 * `_placementSort` and copies them into the candidate's array of that
 * length (`_placementsByCount`): no array's length changes (one cut back
 * gives its store back, and grows again).
 */
/**
 * A label corner's card rectangle, of its own class with numbers as doubles
 * from the start: written for every corner of every candidate each paint,
 * where a shape other code also stores other values in would have each
 * number boxed.
 */
class CornerRect {
  constructor() {
    this.x = 0.5;
    this.y = 0.5;
    this.w = 0.5;
    this.h = 0.5;
  }
}

const NO_PLACEMENTS = [];
const _placementSort = [null, null, null, null];

/**
 * `_buildLabelPlacementsInto`'s numbers (`PLACE_*`), written by its caller
 * just before the call: passed as numbers they would be boxed.
 */
const _placeArgs = new Float64Array(8);
const PLACE_SX = 0;
const PLACE_SY = 1;
const PLACE_HALF_W = 2;
const PLACE_HALF_H = 3;
const PLACE_WIDTH = 4;
const PLACE_HEIGHT = 5;
/** The contact's heading, NaN for one that is not a number. */
const PLACE_HEADING = 6;
const PLACE_CAMERA_HEADING = 7;
/** A corner's centre for `keyholeFadeAlphaAt`, and its alpha. */
const _placeKeyhole = new Float64Array(4);

function _buildLabelPlacementsInto(
  rec,
  keyhole,
  occlusionRects,
  occupied,
  cardSourceId,
  cardEntryId,
  stickyCorner,
  isIncumbent,
  layerId,
  sourceId,
  iconObstacles,
  emphasis,
) {
  const sx = _placeArgs[PLACE_SX];
  const sy = _placeArgs[PLACE_SY];
  const halfW = _placeArgs[PLACE_HALF_W];
  const halfH = _placeArgs[PLACE_HALF_H];
  const width = _placeArgs[PLACE_WIDTH];
  const height = _placeArgs[PLACE_HEIGHT];
  const headingDeg = _placeArgs[PLACE_HEADING];
  const cameraHeadingRad = _placeArgs[PLACE_CAMERA_HEADING];
  const tickLen = 8;
  const cardW = rec._cardW;
  const cardH = rec._cardH;
  const slots = rec._slots;
  const placements = _placementSort;
  let count = 0,
    inBounds = 0,
    offChrome = 0;
  // Never spawn a fresh ambient label whose anchor sits clipped within 20 px
  // of the viewport edge (prevents orphaned half-offscreen labels like `104`).
  if (
    !isIncumbent &&
    (sx < 20 || sx > width - 20 || sy < 20 || sy > height - 20)
  ) {
    rec.placements = NO_PLACEMENTS;
    return 0;
  }

  let hasHeading = false;
  let hx = 0;
  let hy = 0;
  if (Number.isFinite(headingDeg)) {
    const screenRad = headingDeg * (Math.PI / 180) - cameraHeadingRad;
    hx = Math.sin(screenRad);
    hy = -Math.cos(screenRad);
    hasHeading = true;
  }
  let hasNeighbors = false;
  let crowdX = 0;
  let crowdY = 0;
  let crowdMag = 0;
  if (iconObstacles) {
    iconObstacles.neighborVectorExcludingOwnerAt(
      _placeArgs,
      NEIGHBOR_FAN_RADIUS_PX,
      layerId,
      sourceId,
      _neighborScratch,
    );
    if (_neighborScratch.count > 0 && _neighborScratch.magnitude > 0) {
      hasNeighbors = true;
      crowdX = _neighborScratch.dx;
      crowdY = _neighborScratch.dy;
      crowdMag = _neighborScratch.magnitude;
    }
  }

  // The aircraft rects near enough to touch a side are gathered once, at
  // the first side asked.
  let vesselAirGathered = false;
  for (let i = 0; i < 4; i++) {
    const slot = slots[i];
    let cardX;
    let cardY;
    let leadFromX;
    let leadFromY;
    let leadToX;
    let leadToY;
    if (i === 0) {
      // TOP (default — aligns with selected cards centered above the bracket)
      cardX = sx - cardW * 0.5;
      cardY = sy - halfH - tickLen - cardH;
      leadFromX = sx;
      leadFromY = sy - halfH;
      leadToX = sx;
      leadToY = cardY + cardH;
    } else if (i === 1) {
      // BOTTOM
      cardX = sx - cardW * 0.5;
      cardY = sy + halfH + tickLen;
      leadFromX = sx;
      leadFromY = sy + halfH;
      leadToX = sx;
      leadToY = cardY;
    } else if (i === 2) {
      // RIGHT
      cardX = sx + halfW + tickLen;
      cardY = sy - cardH * 0.5;
      leadFromX = sx + halfW;
      leadFromY = sy;
      leadToX = cardX;
      leadToY = sy;
    } else {
      // LEFT
      cardX = sx - halfW - tickLen - cardW;
      cardY = sy - cardH * 0.5;
      leadFromX = sx - halfW;
      leadFromY = sy;
      leadToX = cardX + cardW;
      leadToY = sy;
    }

    const isSticky = stickyCorner !== undefined && slot.corner === stickyCorner;
    const margin = isIncumbent ? 0 : 4;
    // Keep a consistent 18 px top-bezel safe margin for both new and incumbent
    // callouts so moving badges never drift into the top header strip.
    const topMargin = 18;
    if (
      cardX < margin ||
      cardY < topMargin ||
      cardX + cardW > width - margin ||
      cardY + cardH > height - margin
    ) {
      continue;
    }
    inBounds++;
    const cardRect = slot.rect;
    cardRect.x = cardX;
    cardRect.y = cardY;
    cardRect.w = cardW;
    cardRect.h = cardH;
    if (
      (occlusionRects.length > 0 &&
        rectIntersectsAny(cardRect, occlusionRects)) ||
      _rectIntersectsAnnotationCallouts(cardRect, _frameAnnotationRects)
    )
      continue;
    offChrome++;
    if (
      occupied &&
      occupied.collidesExcludingOwner(
        cardRect,
        cardSourceId,
        cardEntryId,
        isSticky ? 0 : 4,
      )
    ) {
      continue;
    }
    if (layerId === 'alpr-cameras' && _rectOverlapsPrevBadges(cardRect, 2)) {
      continue;
    }
    if (
      !isIncumbent &&
      layerId === 'ais-live-vessels' &&
      !emphasis &&
      _vesselAirCount > 0
    ) {
      if (!vesselAirGathered) {
        // Every side lies within this box (a pixel wider each way), padded
        // as each side is.
        const reachX = halfW + tickLen + cardW + 7;
        const reachY = halfH + tickLen + cardH + 7;
        _gatherVesselAirNear(
          sx - reachX,
          sy - reachY,
          sx + reachX,
          sy + reachY,
        );
        vesselAirGathered = true;
      }
      if (_rectHitsVesselAirNear(cardRect, 6)) continue;
    }
    let hitsNeighborIcon = false;
    if (iconObstacles) {
      hitsNeighborIcon = iconObstacles.collidesExcludingOwner(
        cardRect,
        layerId,
        sourceId,
        isSticky ? 1 : 2,
      );
    }
    // Tag EVERY side honestly so the arbiter only leaves an obstructed sticky
    // side when another side is strictly clear (eliminates dense-cluster ping-pong).
    slot.obstructed = hitsNeighborIcon;
    const centerX = cardX + cardW * 0.5;
    const centerY = cardY + cardH * 0.5;
    _placeKeyhole[0] = centerX;
    _placeKeyhole[1] = centerY;
    _placeKeyhole[3] = _keyholeOutsideOpacity;
    keyholeFadeAlphaAt(keyhole, _placeKeyhole);
    const radialAlpha = Math.max(_placeKeyhole[2], _currentLabelOutsideFloor);
    // The aperture guides acquisition. It has no say in retaining a label.
    if (!isIncumbent && radialAlpha < 0.2) continue;
    slot.cardX = cardX;
    slot.cardY = cardY;
    slot.leadFromX = leadFromX;
    slot.leadFromY = leadFromY;
    slot.leadToX = leadToX;
    slot.leadToY = leadToY;
    slot.centerX = centerX;
    slot.centerY = centerY;
    slot.keyholeAlpha = radialAlpha;
    slot.primaryX = cardX + rec._cardPrimaryX;
    slot.microX = cardX + rec._cardMicroX;
    slot.baseline = cardY + rec._cardBaseline;

    let score = CARDINAL_TIE_PENALTY[i] + (hitsNeighborIcon ? 100 : 0);
    const ux = CARDINAL_UX[i];
    const uy = CARDINAL_UY[i];
    if (hasHeading) {
      const noseDot = ux * hx + uy * hy;
      if (noseDot > 0.45) score += 2.0 * noseDot;
      else if (noseDot < -0.55) score += 0.5 * -noseDot;
    }
    if (hasNeighbors) {
      // Magnitude-preserving crowd repulsion: symmetrically surrounded icons
      // feel zero noise, while a tightly stacked vertical pair (strong vertical
      // crowd vector, |crowdY| > 0.65) deterministically fans upper -> TOP and
      // lower -> BOTTOM without oscillation!
      score += 2.4 * crowdMag * (ux * crowdX + uy * crowdY);
      if (Math.abs(crowdY) > 0.65 && crowdMag > 0.35) {
        if (crowdY > 0 && i === 0)
          score -= 1.6 * crowdMag; // neighbor below -> strongly prefer TOP
        else if (crowdY < 0 && i === 1) score -= 1.6 * crowdMag; // neighbor above -> strongly prefer BOTTOM
      }
    }

    // Insertion-sort up to 4 slots in ascending penalty order (zero allocation).
    let pos = count;
    while (pos > 0 && _cornerScores[pos - 1] > score) {
      _cornerScores[pos] = _cornerScores[pos - 1];
      placements[pos] = placements[pos - 1];
      pos--;
    }
    _cornerScores[pos] = score;
    placements[pos] = slot;
    count++;
  }
  if (!count && isIncumbent)
    markRelease(
      rec.key,
      !inBounds ? 'edge' : !offChrome ? 'panel' : 'collision',
      'no-clear-corner',
    );
  if (count === 0) rec.placements = NO_PLACEMENTS;
  else {
    const out = rec._placementsByCount[count - 1];
    for (let i = 0; i < count; i++) {
      out[i] = placements[i];
      placements[i] = null;
    }
    rec.placements = out;
  }
  return count;
}

let _frameAnnotationRects = null;
/** The keyhole's tuned outside opacity, read once a pass. */
let _keyholeOutsideOpacity = 0;
/** The Cyber sweep's sample, written once a pass. */
const _sonarSample = new CyberSonarSample();

function _rectIntersectsAnnotationCallouts(rect, list) {
  if (!list || !(list.count > 0)) return false;
  const rects = list.rects;
  if (!rects) return false;
  const rx1 = rect.x + rect.w;
  const ry1 = rect.y + rect.h;
  for (let i = 0, n = list.count; i < n; i++) {
    const b = rects[i];
    if (!b) continue;
    if (rect.x < b.x + b.w && rx1 > b.x && rect.y < b.y + b.h && ry1 > b.y) {
      return true;
    }
  }
  return false;
}

// `_materializeCandidate`'s numbers, written by its caller just before the
// call: a number passed to a call the optimizer does not inline is boxed into
// a new heap number, and this runs for every candidate of every solve.
const _matArgs = new Float64Array(11);
const MAT_SX = 0;
const MAT_SY = 1;
const MAT_HALF_W = 2;
const MAT_HALF_H = 3;
const MAT_SONAR = 4;
const MAT_PRIORITY = 5;
const MAT_WIDTH = 6;
const MAT_HEIGHT = 7;
const MAT_SPREAD_RANK = 8;
const MAT_HEADING = 9;
const MAT_NOW = 10;

/** Materialize one bounded rich-callout candidate into pooled storage. */
function _materializeCandidate(
  obj,
  color,
  layerId,
  sourceId,
  keyhole,
  occlusionRects,
  occupied,
  cameraPosition,
  isIncumbent,
  iconObstacles,
  precomputedSpotMatch,
) {
  const sx = _matArgs[MAT_SX];
  const sy = _matArgs[MAT_SY];
  const halfW = _matArgs[MAT_HALF_W];
  const halfH = _matArgs[MAT_HALF_H];
  const sonarLabelFactor = _matArgs[MAT_SONAR];
  const priority = _matArgs[MAT_PRIORITY];
  const width = _matArgs[MAT_WIDTH];
  const height = _matArgs[MAT_HEIGHT];
  const spreadRank = _matArgs[MAT_SPREAD_RANK];
  const cameraHeadingRad = _matArgs[MAT_HEADING];
  const now = _matArgs[MAT_NOW];
  const rawPrimary = obj.id;
  const rawMicro = obj.metric;
  const primary =
    typeof rawPrimary === 'string'
      ? rawPrimary
      : rawPrimary
        ? String(rawPrimary)
        : '';
  const micro =
    typeof rawMicro === 'string' ? rawMicro : rawMicro ? String(rawMicro) : '';
  if (!primary && !micro) return null;
  const key = _detectionKeyForObj(obj, layerId, sourceId);
  const held = isIncumbent && _candidateCache.get(key);
  if (held) {
    held.screenX = sx;
    held.screenY = sy;
  }
  const stickyState = isIncumbent ? _labelArbiter.states.get(key) : null;
  const stickyCorner = stickyState?.corner;
  const rawCardSrc = obj.cardSourceId;
  const rawCardId = obj.cardEntryId;
  const cardSourceId =
    typeof rawCardSrc === 'string'
      ? rawCardSrc
      : rawCardSrc
        ? String(rawCardSrc)
        : '';
  const cardEntryId =
    typeof rawCardId === 'string'
      ? rawCardId
      : rawCardId
        ? String(rawCardId)
        : '';
  // When the contact's own worldOverlay card is already visibly painting, skip
  // materializing a competing detection callout so it neither double-labels
  // nor wastes an ambient callout slot.
  if (
    cardSourceId !== '' &&
    cardEntryId !== '' &&
    getQueuedOverlayEntryAlpha(cardSourceId, cardEntryId) >=
      CARD_ALPHA_HIDING_CALLOUT
  ) {
    if (isIncumbent) markRelease(key, 'hidden-at-paint', 'own-overlay-card');
    return null;
  }
  const rec = _acquireCandidateRecord(key);
  if (
    rec.primary !== primary ||
    rec.micro !== micro ||
    rec._cardCharW !== _charWidth
  ) {
    const card = measureTrackLabel(primary, micro, _charWidth);
    rec.primary = primary;
    rec.micro = micro;
    rec.hasMicro = card.hasMicro;
    rec._cardCharW = _charWidth;
    rec._cardW = card.w;
    rec._cardH = card.h;
    rec._cardPrimaryX = card.primaryX;
    rec._cardMicroX = card.microX;
    rec._cardBaseline = card.baseline;
  }
  _placeArgs[PLACE_SX] = sx;
  _placeArgs[PLACE_SY] = sy;
  _placeArgs[PLACE_HALF_W] = halfW;
  _placeArgs[PLACE_HALF_H] = halfH;
  _placeArgs[PLACE_WIDTH] = width;
  _placeArgs[PLACE_HEIGHT] = height;
  const heading = obj.headingDeg;
  _placeArgs[PLACE_HEADING] =
    typeof heading === 'number' ? heading : Number.NaN;
  _placeArgs[PLACE_CAMERA_HEADING] = cameraHeadingRad;
  const isSpotMatch =
    precomputedSpotMatch !== undefined
      ? precomputedSpotMatch
      : _detectionSpotlightMatched(
          isSpotlightActive(),
          hasLayerSpotlight(layerId),
          layerId,
          sourceId,
          obj,
        );
  const emphasis = obj.tier === 'emergency' || isSpotMatch;
  const placementCount = _buildLabelPlacementsInto(
    rec,
    keyhole,
    occlusionRects,
    occupied,
    cardSourceId,
    cardEntryId,
    stickyCorner,
    isIncumbent,
    layerId,
    sourceId,
    iconObstacles,
    emphasis,
  );
  if (placementCount === 0) return null;
  let centerDistance = Number.POSITIVE_INFINITY;
  let keyholeAlpha = 0;
  const placements = rec.placements;
  for (let i = 0; i < placementCount; i++) {
    const placement = placements[i];
    const dx = placement.centerX - keyhole.centerX;
    const dy = placement.centerY - keyhole.centerY;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < centerDistance) centerDistance = d;
    if (placement.keyholeAlpha > keyholeAlpha)
      keyholeAlpha = placement.keyholeAlpha;
  }
  rec.layerId = layerId;
  rec.sourceId = sourceId;
  rec.type = obj.type || 'UNK';
  // A contact whose metric says its data is old (transit's fix age) is drawn
  // dimmed.
  rec.dimMicro = obj.metricDim === true;
  rec.priority = priority;
  rec.screenX = sx;
  rec.screenY = sy;
  rec.centerDistance = centerDistance;
  // Stored apart, not one value of the two (an integer and a fraction
  // merged are carried boxed).
  if (isIncumbent) rec.keyholeAlpha = 1;
  else rec.keyholeAlpha = keyholeAlpha;
  rec.spreadRank = spreadRank;
  rec.color = _detectionSpotlightColor(isSpotMatch, obj, color);
  rec.spotlightMatch = isSpotMatch;
  rec.emphasis = emphasis;
  rec.sonarFactor = sonarLabelFactor;
  // The sky's share behind it read from an array (a number returned is
  // boxed), its plate scaled by it (`_skyBehind`).
  skyBackdropFactorInto(cameraPosition, obj.position, _skyBehind);
  rec.plateScale = 1 + (SKY_PLATE_SCALE - 1) * _skyBehind[0];
  rec.cardSourceId = cardSourceId;
  rec.cardEntryId = cardEntryId;
  return rec;
}

// ---------------------------------------------------------------------------
// Paint rows
// ---------------------------------------------------------------------------
// What a pass's collection (the solve's sweep, or the refresh between
// solves) hands its paint: one row a bracket-group sample, protected
// bracket, glyph or held box, in collection order. Every frame paints them
// through `_paintDetectionRows`; the solve decides and paints nothing, and a
// solve frame paints its glyphs and boxes by what the solve left.

/** An off-screen contact counted by its bracket group. */
const PAINT_ROW_SAMPLE = 1;
/** A tracked or selected contact's protected bracket. */
const PAINT_ROW_PROTECTED = 2;
/** A glyph of a paint that draws every glyph. */
const PAINT_ROW_GLYPH = 3;
/** A held box of a frame between solves. */
const PAINT_ROW_BOX = 4;
/** A row's numbers: x, y, half width and half height, then four by kind. */
const PAINT_ROW_STRIDE = 8;
const ROW_SX = 0;
const ROW_SY = 1;
const ROW_HW = 2;
const ROW_HH = 3;
/**
 * The numbers after the extents: a sample's world x, y and z; a protected
 * bracket's alpha; a glyph's sonar factor, its keyhole alpha (a solve's
 * glyph: its aperture alpha) and deep-space fade; a box's admission alpha
 * and sonar factor.
 */
const ROW_A = 4;
const ROW_B = 5;
const ROW_C = 6;
/** A glyph whose contact held a selected box when it was collected. */
const ROW_FLAG_SELECTED = 1;
/** A contact with a live or fading label when it was collected. */
const ROW_FLAG_LABEL = 2;
/** A box whose contact the spotlight matches. */
const ROW_FLAG_SPOT = 4;
/**
 * A glyph of a solve's sweep: drawn by the box and label the solve left
 * (`_paintGlyphRow`), as the next frame between solves draws it.
 */
const ROW_FLAG_SOLVED = 8;

let _paintRowKind = new Uint8Array(256);
let _paintRowFlags = new Uint8Array(256);
let _paintRowShape = new Uint8Array(256);
let _paintRowNum = new Float64Array(256 * PAINT_ROW_STRIDE);
const _paintRowObj = [];
const _paintRowLayerId = [];
const _paintRowSourceId = [];
const _paintRowState = [];
const _paintRowColor = [];
/** A sample row's type. */
const _paintRowType = [];
let _paintRowCount = 0;

/**
 * Append a row and return its index; the caller writes its numbers at
 * `index * PAINT_ROW_STRIDE`.
 */
function _pushPaintRow(
  kind,
  obj,
  state,
  layerId,
  sourceId,
  color,
  shape,
  flags,
) {
  const r = _paintRowCount++;
  if (_paintRowKind.length < _paintRowCount) {
    const cap = _paintRowKind.length * 2;
    const kinds = new Uint8Array(cap);
    const rowFlags = new Uint8Array(cap);
    const shapes = new Uint8Array(cap);
    const nums = new Float64Array(cap * PAINT_ROW_STRIDE);
    kinds.set(_paintRowKind);
    rowFlags.set(_paintRowFlags);
    shapes.set(_paintRowShape);
    nums.set(_paintRowNum);
    _paintRowKind = kinds;
    _paintRowFlags = rowFlags;
    _paintRowShape = shapes;
    _paintRowNum = nums;
  }
  _paintRowKind[r] = kind;
  _paintRowFlags[r] = flags;
  _paintRowShape[r] = shape;
  _paintRowObj[r] = obj;
  _paintRowState[r] = state;
  _paintRowLayerId[r] = layerId;
  _paintRowSourceId[r] = sourceId;
  _paintRowColor[r] = color;
  return r;
}

/**
 * An off-screen contact's sample, of type `type`, its position as
 * `_readRow` read it.
 */
function _pushSampleRow(type) {
  const r = _pushPaintRow(PAINT_ROW_SAMPLE, null, null, '', null, '', 0, 0);
  _paintRowType[r] = type;
  return r;
}

function _pushProtectedRow(obj, layerId, sourceId, color, shape) {
  const r = _pushPaintRow(
    PAINT_ROW_PROTECTED,
    obj,
    null,
    layerId,
    sourceId,
    color,
    shape,
    0,
  );
  return r;
}

/**
 * A glyph, with whether its contact held a selected box and a label as it
 * was collected; a solve's glyph is marked `ROW_FLAG_SOLVED` instead, and
 * drawn by what its solve left.
 */
function _pushGlyphRow(
  obj,
  state,
  layerId,
  sourceId,
  color,
  shape,
  hasRenderLabel,
) {
  const r = _pushPaintRow(
    PAINT_ROW_GLYPH,
    obj,
    state,
    layerId,
    sourceId,
    color,
    shape,
    (state?.selected ? ROW_FLAG_SELECTED : 0) |
      (hasRenderLabel ? ROW_FLAG_LABEL : 0),
  );
  return r;
}

function _pushBoxRow(
  obj,
  state,
  layerId,
  sourceId,
  color,
  shape,
  hasRenderLabel,
  spotMatch,
) {
  const r = _pushPaintRow(
    PAINT_ROW_BOX,
    obj,
    state,
    layerId,
    sourceId,
    color,
    shape,
    (hasRenderLabel ? ROW_FLAG_LABEL : 0) | (spotMatch ? ROW_FLAG_SPOT : 0),
  );
  return r;
}

/** Let go of the rows' contacts, states and strings. */
function _releasePaintRows() {
  // The slots are emptied, not the arrays truncated: a truncated array
  // drops its backing store and grows it again on the next paint.
  for (let r = 0; r < _paintRowCount; r++) {
    _paintRowObj[r] = undefined;
    _paintRowState[r] = undefined;
    _paintRowLayerId[r] = undefined;
    _paintRowSourceId[r] = undefined;
    _paintRowColor[r] = undefined;
    _paintRowType[r] = undefined;
  }
  _paintRowCount = 0;
}

/**
 * Mark row `r`'s box painted this frame: `state` while it is still that
 * contact's box (a box let go of during the solve is not, nor one taken
 * again by another contact since).
 */
function _stampRowBox(r, state) {
  if (
    state &&
    state.active &&
    state.layerId === _paintRowLayerId[r] &&
    state.sourceId === _paintRowSourceId[r]
  )
    state.paintedStamp = _paintFrameStamp;
}

/**
 * The per-frame paint: every row in collection order; on a solve frame, its
 * glyphs after the rest (the solve settled their boxes and labels), then the
 * boxes the solve left (`_paintSolvedBoxes`).
 */
function _paintDetectionRows(pass) {
  const solved = pass.didSolve;
  for (let r = 0; r < _paintRowCount; r++) {
    switch (_paintRowKind[r]) {
      case PAINT_ROW_SAMPLE: {
        const base = r * PAINT_ROW_STRIDE;
        _sampleBox[0] = _paintRowNum[base + ROW_SX];
        _sampleBox[1] = _paintRowNum[base + ROW_SY];
        _sampleBox[2] = _paintRowNum[base + ROW_HW];
        _sampleBox[3] = _paintRowNum[base + ROW_HH];
        _candXYZ[0] = _paintRowNum[base + ROW_A];
        _candXYZ[1] = _paintRowNum[base + ROW_B];
        _candXYZ[2] = _paintRowNum[base + ROW_C];
        _sampleCandidate(pass.frame, _paintRowType[r]);
        break;
      }
      case PAINT_ROW_PROTECTED:
        _paintProtectedRow(pass, r);
        break;
      case PAINT_ROW_GLYPH:
        if (!solved) _paintGlyphRow(pass, r);
        break;
      case PAINT_ROW_BOX:
        _paintBoxRow(pass, r);
        break;
    }
  }
  if (!solved) return;
  for (let r = 0; r < _paintRowCount; r++)
    if (_paintRowKind[r] === PAINT_ROW_GLYPH) _paintGlyphRow(pass, r);
  if (!pass.allGlyphs) _paintSolvedBoxes(pass);
}

function _paintProtectedRow(pass, r) {
  const base = r * PAINT_ROW_STRIDE;
  const sx = _paintRowNum[base + ROW_SX];
  const sy = _paintRowNum[base + ROW_SY];
  const halfW = _paintRowNum[base + ROW_HW];
  const halfH = _paintRowNum[base + ROW_HH];
  const alpha = _paintRowNum[base + ROW_A];
  const obj = _paintRowObj[r];
  const layerId = _paintRowLayerId[r];
  const sourceId = _paintRowSourceId[r];
  _bandArgs[0] = alpha;
  _bandArgs[1] = sx;
  _bandArgs[2] = sy;
  _bandArgs[3] = halfW;
  _bandArgs[4] = halfH;
  if (
    !appendBandedBracket(
      pass.protectedPaths,
      _paintRowColor[r],
      _paintRowShape[r],
      BRACKET_ALPHA_STEPS,
    )
  ) {
    pass.bracketOpacityCounts.hidden++;
    return;
  }
  // Export protected bracket extents so Native Selected Cards snap their
  // 10 px cardinal tick directly to the bracket perimeter.
  const pKey = _detectionKey(
    obj.cardSourceId || layerId,
    obj.cardEntryId || sourceId,
  );
  const brRecord = { sx, sy, halfW, halfH, layerId, sourceId };
  _protectedBracketByEntity.set(pKey, brRecord);
  _activeTrackedBracket = brRecord;
  if (obj.cardSourceId && obj.cardEntryId) {
    _protectedBracketByEntity.set(_detectionKey(layerId, sourceId), brRecord);
  }
  pass.visibleCount++;
  pass.protectedVisibleCount++;
  obj._protectedPaintStamp = _paintFrameStamp;
  if (pass.echoPaths) {
    const echo = awarenessEchoBracket(
      layerId,
      obj.position,
      pass.now,
      alpha,
      ECHO_ALPHA_STEPS,
      _boxEcho,
    );
    if (echo)
      appendCornerBracket(
        (pass.echoPaths[echo.band] ??= new Path2D()),
        sx,
        sy,
        halfW + echo.spreadPx,
        halfH + echo.spreadPx,
      );
  }
  if (obj.type === 'AIR')
    pass.aircraftBracketSectors[detectionHorizontalSector(sx, pass.width)]++;
  if (alpha >= 1) pass.bracketOpacityCounts.full++;
  else pass.bracketOpacityCounts.partial++;
}

/**
 * A glyph, by whether its contact held a selected box and a label as it was
 * collected, its box marked painted. A solve's glyph is drawn by the box and
 * label its solve left, as the next frame between solves draws it: the box
 * state now, the label as it renders now, and the admission alpha of those
 * (its aperture alpha, raised to the callout floor while the label renders,
 * else to the held-box floor while the box is held).
 */
function _paintGlyphRow(pass, r) {
  const base = r * PAINT_ROW_STRIDE;
  const sx = _paintRowNum[base + ROW_SX];
  const sy = _paintRowNum[base + ROW_SY];
  const hw = _paintRowNum[base + ROW_HW];
  const hh = _paintRowNum[base + ROW_HH];
  const sonar = _paintRowNum[base + ROW_A];
  let keyholeAlpha = _paintRowNum[base + ROW_B];
  const surfaceAtten = _paintRowNum[base + ROW_C];
  const obj = _paintRowObj[r];
  const layerId = _paintRowLayerId[r];
  const sourceId = _paintRowSourceId[r];
  const color = _paintRowColor[r];
  const shape = _paintRowShape[r];
  let flags = _paintRowFlags[r];
  let state = _paintRowState[r];
  if ((flags & ROW_FLAG_SOLVED) !== 0) {
    state = _boxStatesByLayer.get(layerId)?.get(sourceId) || null;
    const rendered = pass.renderIdentities.get(layerId)?.has(sourceId) || false;
    const admission = Math.max(
      keyholeAlpha,
      pass.floorsSuspended
        ? 0
        : !obj.skipLabel && rendered
          ? CALLOUT_BRACKET_FLOOR
          : state?.selected
            ? pass.heldBoxFloor
            : 0,
    );
    keyholeAlpha = Math.max(AIRCRAFT_BRACKET_ALPHA_FLOOR, admission);
    flags =
      (state?.selected ? ROW_FLAG_SELECTED : 0) |
      (rendered ? ROW_FLAG_LABEL : 0);
  }
  const hasRenderLabel = (flags & ROW_FLAG_LABEL) !== 0;
  const spotlightActive = pass.spotlightActive;
  const unbudgetedGlyphAlpha = pass.unbudgetedGlyphAlpha;
  const highlighted = spotlightActive && hasLayerSpotlight(layerId);
  const matched = _detectionSpotlightMatched(
    spotlightActive,
    highlighted,
    layerId,
    sourceId,
    obj,
  );
  const glyphRamp =
    unbudgetedGlyphAlpha >= 0.999 ||
    (flags & ROW_FLAG_SELECTED) !== 0 ||
    matched ||
    hasRenderLabel
      ? 1
      : unbudgetedGlyphAlpha;
  const apertureDim = pass.floorsSuspended
    ? keyholeAlpha
    : Math.max(
        hasRenderLabel ? CALLOUT_BRACKET_FLOOR : AIRCRAFT_BRACKET_ALPHA_FLOOR,
        keyholeAlpha,
      );
  const bracketMul =
    typeof obj.bracketAlpha === 'number' && Number.isFinite(obj.bracketAlpha)
      ? Math.max(0, Math.min(1, obj.bracketAlpha))
      : 1;
  const subMult = pass.flightBracketMult(layerId, obj, matched);
  const rawAlpha =
    sonar *
    (highlighted && !matched ? 0.35 : 1) *
    glyphRamp *
    surfaceAtten *
    apertureDim *
    bracketMul;
  const alpha = rawAlpha * subMult;
  if (alpha <= 0.01) {
    if (subMult < 1 && rawAlpha > 0.01 && hasRenderLabel)
      _stampRowBox(r, state);
    return;
  }
  const paths = _ambientBracketMapForType(obj.type, matched);
  const glyphColor = _detectionSpotlightColor(
    matched,
    obj,
    color,
    _isTracked(obj),
  );
  if (
    pass.groupBrackets &&
    bracketAlphaBand(alpha, AMBIENT_BRACKET_ALPHA_STEPS) > 0
  ) {
    _glyphArgs[0] = sx;
    _glyphArgs[1] = sy;
    _glyphArgs[2] = hw;
    _glyphArgs[3] = hh;
    const cell = _bracketGroups.sampleAt(
      pass.frame,
      obj.position,
      _glyphArgs,
      obj.type,
    );
    _bracketGroups.add(
      cell,
      layerId,
      sourceId,
      glyphColor,
      alpha,
      sx,
      sy,
      hw,
      hh,
      shape,
      paths === _ambientOrbitalPaths
        ? 2
        : paths === _ambientSurfaceBracketPaths
          ? 0
          : 1,
    );
  } else if (
    !((_bandArgs[0] = alpha),
    (_bandArgs[1] = sx),
    (_bandArgs[2] = sy),
    (_bandArgs[3] = hw),
    (_bandArgs[4] = hh),
    appendBandedBracket(
      paths,
      glyphColor,
      shape,
      AMBIENT_BRACKET_ALPHA_STEPS,
      Boolean(obj.bracketCasing),
    ))
  ) {
    pass.bracketOpacityCounts.hidden++;
    return;
  }
  _stampRowBox(r, state);
  pass.visibleCount++;
  pass.boxCount++;
  if (layerId === pass.lastGlyphLayerId) {
    pass.lastGlyphLayerCount++;
  } else {
    if (pass.lastGlyphLayerCount > 0) {
      _boxesByLayerCounts.set(
        pass.lastGlyphLayerId,
        (_boxesByLayerCounts.get(pass.lastGlyphLayerId) || 0) +
          pass.lastGlyphLayerCount,
      );
    }
    pass.lastGlyphLayerId = layerId;
    pass.lastGlyphLayerCount = 1;
  }
  if (alpha >= 1) pass.bracketOpacityCounts.full++;
  else pass.bracketOpacityCounts.partial++;
  if (obj.type === 'AIR')
    pass.aircraftBracketSectors[detectionHorizontalSector(sx, pass.width)]++;
  if (pass.echoPaths) {
    const echo = awarenessEchoBracket(
      layerId,
      obj.position,
      pass.now,
      alpha,
      ECHO_ALPHA_STEPS,
      _glyphEcho,
    );
    if (echo)
      appendCornerBracket(
        (pass.echoPaths[echo.band] ??= new Path2D()),
        sx,
        sy,
        hw + echo.spreadPx,
        hh + echo.spreadPx,
      );
  }
}

/**
 * A held or fading box of a frame between solves, in collection order, by
 * the rules every box is painted by (`_paintAmbientBox`). A contact without
 * a box has none to paint, as on a solve frame: a label still fading after
 * its lost box expired does not bring one back.
 */
function _paintBoxRow(pass, r) {
  const state = _paintRowState[r];
  const tempAlpha = state ? _boxTemporalAlpha(state, pass.now) : 0;
  if (!(tempAlpha > 0)) return;
  const base = r * PAINT_ROW_STRIDE;
  const flags = _paintRowFlags[r];
  _boxPaintArgs[BOX_SX] = _paintRowNum[base + ROW_SX];
  _boxPaintArgs[BOX_SY] = _paintRowNum[base + ROW_SY];
  _boxPaintArgs[BOX_HW] = _paintRowNum[base + ROW_HW];
  _boxPaintArgs[BOX_HH] = _paintRowNum[base + ROW_HH];
  _boxPaintArgs[BOX_ADMISSION] = _paintRowNum[base + ROW_A];
  _boxPaintArgs[BOX_SONAR] = _paintRowNum[base + ROW_B];
  _boxPaintArgs[BOX_TEMPORAL] = tempAlpha;
  _paintAmbientBox(
    pass,
    _paintRowObj[r],
    state,
    _paintRowLayerId[r],
    _paintRowColor[r],
    _paintRowShape[r],
    (flags & ROW_FLAG_SPOT) !== 0,
    (flags & ROW_FLAG_LABEL) !== 0,
  );
}

/**
 * What one `_drawOverlay` pass shares with its solve (`_solveOverlay`): the
 * pass's own variables the solve reads or writes (counts, budgets, whether and
 * how long it solved, the cooldown and glyph-layer bookkeeping), kept here for
 * the whole pass, and the values the solve only reads, copied in before it
 * runs. One kept object of its own shape;
 * one pass at a time, as painting the detection lane is never re-entered.
 */
class OverlayPass {
  constructor() {
    this.effectiveBoxBudget = undefined;
    this.visibleCount = undefined;
    this.protectedVisibleCount = undefined;
    this.contactCount = undefined;
    this.ambientLabelBudget = undefined;
    this.effectiveLabelBudget = undefined;
    this.nextCooldownRetryAt = undefined;
    this.totalLabelEligibleDemand = undefined;
    this.placementBuildCount = undefined;
    this.settleRampPending = undefined;
    this.solveMs = undefined;
    this.didSolve = undefined;
    this.boxCount = undefined;
    this.lastGlyphLayerId = undefined;
    this.lastGlyphLayerCount = undefined;
    this.sweepCount = 0;
    this.collectiveBoxBudget = undefined;
    this.keyholeOutsideOpacity = undefined;
    this.width = undefined;
    this.height = undefined;
    this.keyhole = undefined;
    this.altitude = undefined;
    this.metersPerPx = undefined;
    this.rowCount = 0;
    this.groupBrackets = undefined;
    this.frame = undefined;
    this.occluder = undefined;
    this.viewProjection = undefined;
    this.spotlightActive = undefined;
    this.allGlyphs = undefined;
    this.camPos = undefined;
    this.renderIdentities = undefined;
    this.colorFor = undefined;
    this.sonarActive = undefined;
    this.sonarSample = undefined;
    this.floorsSuspended = undefined;
    this.selectedIdentities = undefined;
    this.heldBoxFloor = undefined;
    this.protectedPaths = undefined;
    this.echoPaths = undefined;
    this.now = undefined;
    this.aircraftBracketSectors = undefined;
    this.bracketOpacityCounts = undefined;
    this.surfaceFactor = undefined;
    this.isAmbientSurfaceInDeepSpace = undefined;
    this.suppressAmbientSurface = undefined;
    this.unbudgetedGlyphAlpha = undefined;
    this.calloutOcclusionRects = undefined;
    this.calloutsOnly = undefined;
    this.flightSub = undefined;
    this.collectiveLabelBudget = undefined;
    this.viewRegime = undefined;
    this.inSettleRamp = undefined;
    this.cameraTeleported = undefined;
    this.occupied = undefined;
    this.cameraHeadingRad = undefined;
    this.candidateMap = undefined;
    this.isSettle = undefined;
    this.flightBracketMult = undefined;
  }

  /** Let go of what the solve was copied (see `_drawOverlay`). */
  release() {
    this.collectiveBoxBudget = undefined;
    this.keyholeOutsideOpacity = undefined;
    this.height = undefined;
    this.keyhole = undefined;
    this.altitude = undefined;
    this.metersPerPx = undefined;
    this.rowCount = 0;
    this.groupBrackets = undefined;
    this.frame = undefined;
    this.occluder = undefined;
    this.viewProjection = undefined;
    this.allGlyphs = undefined;
    this.camPos = undefined;
    this.renderIdentities = undefined;
    this.colorFor = undefined;
    this.sonarActive = undefined;
    this.sonarSample = undefined;
    this.floorsSuspended = undefined;
    this.selectedIdentities = undefined;
    this.heldBoxFloor = undefined;
    this.protectedPaths = undefined;
    this.isAmbientSurfaceInDeepSpace = undefined;
    this.suppressAmbientSurface = undefined;
    this.unbudgetedGlyphAlpha = undefined;
    this.calloutOcclusionRects = undefined;
    this.calloutsOnly = undefined;
    this.flightSub = undefined;
    this.collectiveLabelBudget = undefined;
    this.viewRegime = undefined;
    this.inSettleRamp = undefined;
    this.cameraTeleported = undefined;
    this.occupied = undefined;
    this.cameraHeadingRad = undefined;
    this.candidateMap = undefined;
    this.isSettle = undefined;
  }

  /**
   * Let go of what every box paint reads (`_paintAmbientBox`), copied in
   * for the whole pass: the solve's, the frames between solves' and the
   * lost boxes' paint.
   */
  releasePaint() {
    this.spotlightActive = undefined;
    this.echoPaths = undefined;
    this.now = undefined;
    this.width = undefined;
    this.aircraftBracketSectors = undefined;
    this.bracketOpacityCounts = undefined;
    this.surfaceFactor = undefined;
    this.flightBracketMult = undefined;
  }
}

const _overlayPass = new OverlayPass();

/**
 * Paint detection against the shared host frame. Density and allocation select
 * text at every altitude, and ambient brackets above Regional.
 */
/**
 * This paint's tier colours and flight subordination, read by the functions
 * the pass hands the solve and the paint (`pass.colorFor`,
 * `pass.flightBracketMult`): the same functions every paint (a function made
 * each paint is a new call target where the solve calls it, and V8 lets go
 * of the solve's optimized code for it, the code that keeps its numbers
 * unboxed).
 */
let _passTiers = null;
let _passFlightSub = 0;
let _passFlightBracketScale = 1;

function _colorForTier(key) {
  return (_passTiers && _passTiers[key]) || _theme.line;
}

function _hasEnabledVesselLayer() {
  for (let l = 0; l < _layers.length; l++) {
    const layer = _layers[l];
    if (layer.id === 'ais-live-vessels' && layer._record?.enabled !== false) {
      return true;
    }
  }
  return false;
}

function _vesselOverlapsAir(rect, entry) {
  return (
    _vesselAirCount > 0 &&
    entry.layerId === 'ais-live-vessels' &&
    !entry.emphasis &&
    _rectHitsVesselAir(rect, 6)
  );
}

function _flightBracketMultFor(layerId, obj, matched) {
  return _passFlightSub > 0 &&
    isSubordinatedFlightLayer(layerId) &&
    !matched &&
    !obj?.alert
    ? _passFlightBracketScale
    : 1;
}

function _drawOverlay(frame) {
  const pass = _overlayPass;
  _detectionPass += 1;
  _releaseBandMap(_ambientSurfaceBracketPaths);
  _releaseBandMap(_ambientBracketPaths);
  _releaseBandMap(_ambientOrbitalPaths);
  _releaseBandMap(_protectedBracketPaths);
  _orbitalScreenCount = 0;
  _releaseOrbitalSlots();
  _orbitalRowsElided = false;
  _airScreenCount = 0;
  _airRectCount = 0;
  _airScreenHash.reset();
  _vesselAirCount = 0;
  _protectedBracketByEntity.clear();
  _activeTrackedBracket = null;
  const { width, height } = frame;
  if (!_ctx || width <= 0 || height <= 0) {
    return {
      didSolve: false,
      solveMs: 0,
      fadingCount: 0,
      animatingCount: 0,
      animatingBoxCount: 0,
      solvePending: false,
    };
  }

  const now = Number.isFinite(frame.timestamp) ? frame.timestamp : _nowMs();
  const rawAltitude = _eyeHeight(frame);
  const altitude = rawAltitude ?? 1e9;
  const metersPerPx = _groundMetersPerPx(altitude, height);
  _currentGlassWeight = _glassWeightForResolution(metersPerPx);
  const viewRegime = viewRegimeFor(altitude, _currentViewRegime);
  _currentViewRegime = viewRegime;
  const calloutOcclusionRects = frame.calloutUiRects;
  _frameAnnotationRects = frame.annotationCalloutRects || null;
  let openArea = width * height;
  if (calloutOcclusionRects && calloutOcclusionRects.length > 0) {
    let occluded = 0;
    for (let i = 0; i < calloutOcclusionRects.length; i++) {
      const r = calloutOcclusionRects[i];
      if (!r || r.hudText) continue;
      const x0 = Math.max(0, r.x);
      const y0 = Math.max(0, r.y);
      const x1 = Math.min(width, r.x + r.w);
      const y1 = Math.min(height, r.y + r.h);
      if (x1 > x0 && y1 > y0) occluded += (x1 - x0) * (y1 - y0);
    }
    openArea = Math.max(width * height * 0.62, width * height - occluded);
  }
  const areaFactor = viewportAreaFactor(
    width,
    height * (openArea / Math.max(1, width * height)),
  );
  const collectiveLabelBudget = labelBudgetFor(
    altitude,
    _densityPct,
    areaFactor,
    viewRegime,
  );
  const collectiveBoxBudget = boxBudgetFor(
    altitude,
    _densityPct,
    areaFactor,
    viewRegime,
  );

  const isSettle = _updateCameraMotion(frame, now, altitude, width, height);
  const cameraTeleported = frame.cameraTeleported === true || _didCameraCut;
  if (cameraTeleported) {
    _settleRampUntil = 0;
  } else if (isSettle && now - _enableTime > FADE_MS) {
    _settleRampUntil = now + MOTION_SETTLE_RAMP_MS;
  }
  const inSettleRamp =
    _motionState === 'REST' && !cameraTeleported && now < _settleRampUntil;
  if (now >= _cooldownRetryAt) {
    _clearCooldownRetryTimer();
    _labelSolveDirty = true;
  }
  const solveInterval =
    _motionState === 'REST'
      ? LABEL_SOLVE_INTERVAL_MS
      : MOVING_SOLVE_INTERVAL_MS;
  if (cameraTeleported) {
    // Instantaneous cross-continent teleport: flush stale fading brackets and
    // callouts via the unified retirement path so object-local `_boxState`
    // pointers can never drift out of sync with `_boxStatesByLayer`.
    _paintedCallouts.clear();
    _prevBoxQuotas.clear();
    _worldBoxLevel = -1;
    for (const [key, state] of _labelArbiter.states) {
      if (!state.selected) {
        _labelArbiter.states.delete(key);
        _labelArbiter._stateListDirty = true;
      }
    }
    const activeForCut = _refreshBoxActiveList();
    for (let i = 0; i < activeForCut.length; i++) {
      const state = activeForCut[i];
      if (!state.selected) _retireBoxState(state);
    }
    _labelSolveDirty = true;
  }
  let shouldSolve =
    _labelSolveDirty ||
    isSettle ||
    cameraTeleported ||
    now - _lastLabelSolve[0] >= solveInterval;
  const surfaceFactor =
    rawAltitude !== undefined ? deepSpaceSurfaceFactor(rawAltitude) : 1;
  const suppressAmbientSurface = surfaceFactor <= 0.02;
  const unbudgetedGlyphAlpha = unbudgetedGlyphAlphaFor(altitude);
  const allGlyphs =
    (viewRegime !== 'globe' && viewRegime !== 'continental') ||
    unbudgetedGlyphAlpha > 0.001;
  const groupBrackets =
    allGlyphs &&
    (viewRegime === 'continental' ||
      viewRegime === 'country' ||
      viewRegime === 'regional' ||
      viewRegime === 'metro' ||
      viewRegime === 'city');
  if (groupBrackets) {
    const groupOptions =
      viewRegime === 'continental' || viewRegime === 'country'
        ? { minCount: 10, minNamedCount: 6, maxBadges: 12, targetPx: 96 }
        : viewRegime === 'regional'
          ? { minCount: 5, minNamedCount: 4, maxBadges: 14, targetPx: 72 }
          : { minCount: 2, minNamedCount: 2, maxBadges: 16, targetPx: 72 };
    groupOptions.orbital = _orbitalActive;
    _bracketGroups.begin(frame, metersPerPx, groupOptions);
  } else if (_bracketGroups.level >= 0) {
    _bracketGroups.clear();
  }
  const calloutsOnly = _densityPct === 0;
  pass.nextCooldownRetryAt = Number.POSITIVE_INFINITY;

  const spotlightActive = isSpotlightActive();
  const isAmbientSurfaceInDeepSpace = (obj, layerId, sourceId, isTracked) =>
    obj.type !== 'SAT' &&
    !isTracked &&
    !_detectionSpotlightMatched(
      spotlightActive,
      hasLayerSpotlight(layerId),
      layerId,
      sourceId,
      obj,
    );
  const sonarActive = isCyberSonarActive();
  const cyberMapActive = isCyberMapThemeActive();
  const sonarSample = cyberSonarSampleInto(
    _sonarSample,
    readCyberSonarSettings(),
    width,
    height,
    now,
  );
  const bracketPresentationOpacity = detectionBracketOpacity(_cockpitActive);
  const occupied = frame.occupied || null;
  const renderIdentities = _labelArbiter.liveIdentities(
    { includeFading: true, now },
    _renderIdentities,
  );
  const reuseCollected = allGlyphs && !shouldSolve && _collectedAllGlyphs;
  phaseBegin(PHASE_COLLECT);
  if (shouldSolve) _listingSource = null;
  _rowsViewed = false;
  _rowsHeight = height;
  _collectOccluder = frame.occluder ?? null;
  _seenAboveOf = _collectOccluder;
  if (reuseCollected) _refreshSources();
  else if (
    allGlyphs ||
    shouldSolve ||
    (_boxStatesByLayer.size === 0 && _labelArbiter.states.size === 0)
  )
    _collectDetectableObjects(allGlyphs);
  else {
    _collectNonSolveDetectableObjects(renderIdentities);
    if (_orbitalSlots.source !== null) {
      // What the satellites' other slots are placed by, when the fly-over
      // aperture asks (`_fillOrbitalScreen`): as the sweep would place them.
      const kept = _orbitalSlots;
      kept.pending = true;
      kept.occluder = frame.occluder;
      kept.collectOccluder = _collectOccluder;
      kept.camPos = frame.cameraPosition;
      kept.sensor = _sensor;
      kept.spotlightActive = spotlightActive;
      kept.width = width;
      kept.height = height;
      const vp = frame.viewProjectionMatrix;
      for (let i = 0; i < 16; i++) kept.vp[i] = vp[i];
    }
  }
  phaseEnd(PHASE_COLLECT);
  _collectOccluder = null;
  const rowCount = _rowCount;
  // Whether collecting every row would have made one: the satellites' rows
  // not made between solves count (`_orbitalRowsElided`), as do contacts
  // left out past the horizon that their source counts (`_farRowsElided`).
  const hasRows = rowCount > 0 || _orbitalRowsElided || _farRowsElided;
  const sampledCount =
    shouldSolve || allGlyphs
      ? rowCount
      : (_lastDiagnostics?.observationCount ?? rowCount);

  // When all contacts disappear while detection is still enabled, preserve any
  // active/fading BoxStates so the final contact completes its 120 ms lost fade.
  if (
    rowCount === 0 &&
    !_farRowsElided &&
    _boxStatesByLayer.size === 0 &&
    _labelArbiter.states.size === 0
  ) {
    // Drop the replay buffer with it: no paint refills it while nothing is
    // detectable, and leaving rows here would strand callsigns on screen.
    _calloutCount = 0;
    if (!reuseCollected) {
      _clearBoxStates();
      _releaseKeptPaintState();
      // An empty solve is also a valid collection. Keep the solve clock
      // running so a newly arrived contact is discovered at the next solve.
      _collectedAllGlyphs = allGlyphs;
      _lastLabelSolve[0] = now;
    }
    _ctx.font = FONT;
    _drawScanlines(width, height, now);
    _drawModeBanner(0, 0);
    _lastDiagnostics = {
      profile: MODE_LABELS[_mode],
      densityPct: _densityPct,
      allocationStrategy: _allocationStrategy,
      viewScale: viewScaleForAltitude(altitude),
      viewRegime,
      boxBudget: collectiveBoxBudget,
      boxCoverage: allGlyphs ? 'all-visible' : 'budgeted',
      boxCount: 0,
      boxesByLayer: {},
      contactCount: 0,
      motionState: _motionState,
      labelFill: 0,
      labelLimit: 'demand',
      candidateCount: 0,
      observationCount: 0,
      visibleCount: 0,
      bracketPresentationOpacity,
      collectiveLabelBudget,
      ambientLabelBudget: collectiveLabelBudget,
      labelBudget: 0,
      labelsByLayer: {},
      labeledKeys: [],
      solveRevision: _labelArbiter.solveRevision,
      demandByLayer: {},
      cohortByLayer: {},
      cohortCount: 0,
      placementBuildCount: 0,
      selectedCount: 0,
      fadingCount: 0,
      didSolve: false,
    };
    _labelSolveDirty = false;
    return {
      didSolve: false,
      solveMs: 0,
      fadingCount: 0,
      animatingCount: 0,
      animatingBoxCount: 0,
      solvePending: false,
    };
  }
  if (!hasRows && _labelArbiter.selectedKeys.size > 0) {
    shouldSolve = true;
    // With no rows, the satellites have none to place either.
    _releaseOrbitalSlots();
  }
  const selectedIdentities = shouldSolve
    ? _labelArbiter.liveIdentities(
        { includeFading: false, now },
        _selectedIdentities,
      )
    : null;

  _priorLabelKeys.clear();
  for (const key of _labelArbiter.selectedKeys) _priorLabelKeys.add(key);
  _releasePaths.clear();
  _paintFrameStamp++;
  if (_paintFrameStamp % RECORD_KEPT_FRAMES === 0) _dropAllUnreadRecords();
  const occluder = frame.occluder;
  const camPos = frame.cameraPosition;
  const cameraHeadingRad = Number.isFinite(frame.cameraHeading)
    ? frame.cameraHeading
    : 0;
  _surfaceOcclusion.beginFrame(now);
  _occlusionProbe.beginFrame(_surfaceOcclusion.now);
  const keyhole = frame.keyhole;
  const keyholeOutsideOpacity = getKeyholeFadeTuning().outsideOpacity;
  _keyholeOutsideOpacity = keyholeOutsideOpacity;
  // The Cyber map and an NVG / FLIR tube lift nothing outside the aperture.
  const floorsSuspended = apertureFloorsSuspended({
    cyberMap: cyberMapActive,
    sensorTube: _sensor.tube,
  });
  _currentLabelOutsideFloor = floorsSuspended
    ? 0
    : wideMapLabelOutsideFloor(altitude, keyholeOutsideOpacity);
  // An acquired box can dim at the aperture without disappearing on alternate
  // solve and paint frames. Respect a deliberately opaque mask / zero outside.
  const heldBoxFloor = floorsSuspended
    ? 0
    : aircraftBracketAlphaFloor(keyholeOutsideOpacity);
  const viewProjection = frame.viewProjectionMatrix;
  const vp0 = viewProjection[0];
  const vp1 = viewProjection[1];
  const vp3 = viewProjection[3];
  const vp4 = viewProjection[4];
  const vp5 = viewProjection[5];
  const vp7 = viewProjection[7];
  const vp8 = viewProjection[8];
  const vp9 = viewProjection[9];
  const vp11 = viewProjection[11];
  const vp12 = viewProjection[12];
  const vp13 = viewProjection[13];
  const vp15 = viewProjection[15];

  _ctx.font = FONT;
  if (!_charWidth) _charWidth = _ctx.measureText('0000000000').width / 10 || 6;
  _passTiers = _theme.tiers || null;
  const colorFor = _colorForTier;
  const ambientPaths = _ambientBracketPaths;
  const ambientOrbitalPaths = _ambientOrbitalPaths;
  const protectedPaths = _protectedBracketPaths;
  const echoField = awarenessEchoActive(now) ? getAwarenessEchoField() : null;
  // Kept between paints, its bands emptied for this one.
  const echoPaths = echoField ? _echoPaths.fill(undefined) : null;

  pass.visibleCount = 0;
  pass.boxCount = 0;
  pass.lastGlyphLayerId = '';
  pass.lastGlyphLayerCount = 0;
  const flushGlyphLayerCount = () => {
    if (pass.lastGlyphLayerCount > 0) {
      _boxesByLayerCounts.set(
        pass.lastGlyphLayerId,
        (_boxesByLayerCounts.get(pass.lastGlyphLayerId) || 0) +
          pass.lastGlyphLayerCount,
      );
      pass.lastGlyphLayerCount = 0;
    }
  };
  const bracketOpacityCounts = _bracketOpacityCounts;
  bracketOpacityCounts.full = 0;
  bracketOpacityCounts.partial = 0;
  bracketOpacityCounts.hidden = 0;
  const aircraftBracketSectors = _aircraftBracketSectors;
  aircraftBracketSectors.left = 0;
  aircraftBracketSectors.front = 0;
  aircraftBracketSectors.right = 0;
  pass.protectedVisibleCount = 0;
  pass.placementBuildCount = 0;
  pass.contactCount = _lastDiagnostics?.contactCount ?? 0;
  const candidateMap = _candidateMap;
  _candidateStamp++;
  _boxesByLayerCounts.clear();

  pass.didSolve = false;
  pass.solveMs = 0;
  pass.settleRampPending = false;
  pass.ambientLabelBudget = collectiveLabelBudget;
  pass.effectiveBoxBudget = collectiveBoxBudget;
  pass.effectiveLabelBudget = collectiveLabelBudget;
  pass.totalLabelEligibleDemand = 0;

  // Regional and closer: record every drawn glyph during the existing projection
  // sweep. Label admission still uses its bounded cohort and spatial checks.
  const flightSub = flightSubordinationStrength(
    altitude,
    hasActiveStaticLayer(),
  );
  const flightBracketScale = flightBracketAlphaScale(flightSub);
  if (flightSub !== _lastFlightSubordination) {
    _lastFlightSubordination = flightSub;
    _labelSolveDirty = true;
  }
  _passFlightSub = flightSub;
  _passFlightBracketScale = flightBracketScale;
  const flightBracketMult = _flightBracketMultFor;

  // What the solve and the paint read is copied onto the pass first: the
  // solve, a function of its own (`_solveOverlay`), and this pass together
  // were too big for V8 to optimize. Every box paint (`_paintAmbientBox`),
  // on solve frames, between them and for lost boxes, reads it too.
  _releasePaintRows();
  pass.unbudgetedGlyphAlpha = unbudgetedGlyphAlpha;
  pass.spotlightActive = spotlightActive;
  pass.surfaceFactor = surfaceFactor;
  pass.flightBracketMult = flightBracketMult;
  pass.echoPaths = echoPaths;
  pass.now = now;
  pass.width = width;
  pass.aircraftBracketSectors = aircraftBracketSectors;
  pass.bracketOpacityCounts = bracketOpacityCounts;
  pass.collectiveBoxBudget = collectiveBoxBudget;
  pass.keyholeOutsideOpacity = keyholeOutsideOpacity;
  pass.height = height;
  pass.keyhole = keyhole;
  pass.altitude = altitude;
  pass.metersPerPx = metersPerPx;
  pass.rowCount = rowCount;
  pass.groupBrackets = groupBrackets;
  pass.frame = frame;
  pass.occluder = occluder;
  pass.viewProjection = viewProjection;
  pass.allGlyphs = allGlyphs;
  pass.camPos = camPos;
  pass.renderIdentities = renderIdentities;
  pass.colorFor = colorFor;
  pass.sonarActive = sonarActive;
  pass.sonarSample = sonarSample;
  pass.floorsSuspended = floorsSuspended;
  pass.selectedIdentities = selectedIdentities;
  pass.heldBoxFloor = heldBoxFloor;
  pass.protectedPaths = protectedPaths;
  pass.isAmbientSurfaceInDeepSpace = isAmbientSurfaceInDeepSpace;
  pass.suppressAmbientSurface = suppressAmbientSurface;
  pass.calloutOcclusionRects = calloutOcclusionRects;
  pass.calloutsOnly = calloutsOnly;
  pass.flightSub = flightSub;
  pass.collectiveLabelBudget = collectiveLabelBudget;
  pass.viewRegime = viewRegime;
  pass.inSettleRamp = inSettleRamp;
  pass.cameraTeleported = cameraTeleported;
  pass.occupied = occupied;
  pass.cameraHeadingRad = cameraHeadingRad;
  pass.candidateMap = candidateMap;
  pass.isSettle = isSettle;
  try {
    if (shouldSolve) {
      _solveOverlay(pass);
    } else {
      // Above Regional, only refresh the bounded cohort between text solves.
      phaseBegin(PHASE_SWEEP);
      // No aircraft is measured for vessel labels here: they yield to
      // aircraft as each solve places them (`_solveOverlay`).
      let cachedLayerId = '';
      let cachedBoxMap = null;
      let cachedRenderSet = null;
      // The source its rows' states and labels are read by slot (`_slotMarks`).
      let markedCols = null;
      let marks = null;
      let labelMarks = null;
      _beginSlotMarks();
      let rangeIndex = 0;
      // The range a source's row was last found in: its end, its layer.
      let rangeEnd = 0;
      let rangeLayer = null;
      _beginOffView(viewProjection, width, height, groupBrackets, rowCount);
      for (let i = 0; i < rowCount; i++) {
        const cols = _rowCols[i];
        const slot = _rowSlot[i];
        const layerId = _rowLayer[i];
        let sourceId;
        if (cols.packed) {
          let packedObj = cols.records[slot];
          if (!packedObj.position) continue;
          sourceId = packedObj.sourceId ?? packedObj.id ?? i;
          if (reuseCollected) {
            while (i >= _collectedRanges[rangeIndex].end) rangeIndex++;
            const layer = _collectedRanges[rangeIndex].layer;
            if (layer._record?.enabled === false) continue;
            // Most regional candidates are outside the viewport. Only refresh
            // snapshot-backed anchors near it. Live position references (e.g.
            // satellite dots) already hold this paint's world position.
            if (
              layer.getDetectableObjectById &&
              (_isTracked(packedObj) ||
                nearViewport(packedObj.position, viewProjection))
            ) {
              try {
                packedObj = layer.getDetectableObjectById(
                  sourceId,
                  _detectionPass,
                );
              } catch {
                continue;
              }
              if (!packedObj?.position) continue;
              packedObj._layerId = layerId;
              cols.records[slot] = packedObj;
            }
          }
        } else {
          if (reuseCollected) {
            if (i >= rangeEnd) {
              while (i >= _collectedRanges[rangeIndex].end) rangeIndex++;
              rangeEnd = _collectedRanges[rangeIndex].end;
              rangeLayer = _collectedRanges[rangeIndex].layer;
            }
            if (rangeLayer._record?.enabled === false) continue;
          }
          // A slot let go, taken by another contact or hidden since it was
          // collected is passed over (its contact is gone, as a layer looked
          // up by id gives none), until the next collection.
          if (
            cols.gen[slot] !== _rowGen[i] ||
            (cols.flags[slot] & FLAG_HIDDEN) !== 0
          )
            continue;
          sourceId = cols.ids[slot];
        }
        // Its position read once into numbers for the tests below.
        if (!_readRow(cols, slot, i)) continue;
        const flags = cols.flags[slot];
        const type = cols.types[cols.type[slot]];
        const isTracked = (flags & FLAG_TRACKED) !== 0;
        if (!allGlyphs && (flags & FLAG_PIP_LOD) !== 0 && !isTracked) continue;
        let state = null;
        let liveForRender = false;
        let inRenderSet = false;
        if (!isTracked) {
          if (layerId !== cachedLayerId) {
            cachedLayerId = layerId;
            cachedBoxMap = _boxStatesByLayer.get(layerId) || null;
            cachedRenderSet = renderIdentities.get(layerId) || null;
            markedCols = null;
          }
          if (cols !== markedCols) {
            markedCols = cols;
            marks =
              cachedBoxMap === null
                ? null
                : _slotMarks(cols, cachedBoxMap, false);
            labelMarks =
              cachedRenderSet === null
                ? null
                : _slotMarks(cols, cachedRenderSet, true);
          }
          if (marks !== null) {
            // Its state by its slot: its record (as a source's slot has, once
            // on the screen) is not read for the state it last held.
            state = _markedBoxState(marks, slot, layerId, sourceId) || null;
          } else if (cachedBoxMap !== null || cols.packed) {
            const held = cols.records[slot];
            const cached = held === undefined ? undefined : held._boxState;
            if (
              cached &&
              cached.active &&
              cached.gen === _boxStateGeneration &&
              cached.layerId === layerId &&
              cached.sourceId === sourceId
            ) {
              state = cached;
            } else {
              if (cached) held._boxState = null;
              if (cachedBoxMap) {
                state = cachedBoxMap.get(sourceId) || null;
                if (state && held !== undefined) held._boxState = state;
              }
            }
          }
          // Whether its label renders is read here only where it decides
          // whether the row goes on: with every glyph drawn, once the row
          // is on the screen (below), as nothing before reads it.
          if (!allGlyphs) {
            inRenderSet =
              cachedRenderSet !== null &&
              (labelMarks !== null
                ? _markedLabel(labelMarks, slot)
                : cachedRenderSet.has(sourceId));
            liveForRender =
              (flags & (FLAG_SKIP_LABEL | FLAG_TRACKED)) === 0 && inRenderSet;
            // Satellites still project on non-solve frames so passing orbital
            // icons update the 3D fly-over aperture smoothly at 60 fps.
            if (!state && !liveForRender && type !== 'SAT') continue;
          }
        } else {
          state = _lookupBoxState(_rowRecord(cols, slot), layerId, sourceId);
        }
        // As a solve passes it over (`_solveOverlay`).
        if (
          !state &&
          _offView.on &&
          !cols.packed &&
          !isTracked &&
          _offView.passes(cols, slot, _candXYZ)
        )
          continue;

        // Spotlight isolate/exclude: skip hidden contacts on non-solve frames too
        // BEFORE `_bracketGroups.sample()` and bracket/glyph painting so cluster
        // badges never strobe between solve and non-solve frames.
        if (
          spotlightActive &&
          !isTracked &&
          isSpotlightReconciledHiddenAt(
            layerId,
            sourceId,
            _spotRecord,
            cols,
            slot,
          )
        ) {
          if (state) _retireBoxState(state);
          continue;
        }

        if (
          !_rowAboveHorizon(
            occluder,
            cols,
            slot,
            type,
            state,
            _rowSeenAbove[i] === _detectionPass && occluder === _seenAboveOf,
          )
        )
          continue;
        const screen = _projectRowAt(cols, slot, viewProjection, width, height);
        if (!screen) {
          if (state)
            markRelease(
              _detectionKeyForObj(_rowRecord(cols, slot), layerId, sourceId),
              'edge',
              'behind-camera',
            );
          continue;
        }
        const sx = screen.x;
        const sy = screen.y;
        if (!_insideSensorAperture(sx, sy, width, height)) {
          if (state)
            markRelease(
              _detectionKeyForObj(_rowRecord(cols, slot), layerId, sourceId),
              'edge',
              'aperture',
              sx,
              sy,
            );
          continue;
        }
        const isSurfaceInDeepSpace =
          surfaceFactor < 0.999 &&
          _rowAmbientSurface(
            spotlightActive,
            type,
            isTracked,
            layerId,
            sourceId,
            cols,
            slot,
          );
        const surfaceAtten = isSurfaceInDeepSpace ? surfaceFactor : 1;
        if (suppressAmbientSurface && isSurfaceInDeepSpace) {
          if (state) _retireBoxState(state);
          continue;
        }

        _rowBaseHalfExtents(
          cols,
          slot,
          type,
          camPos,
          isTracked,
          _extentScratch,
        );
        const halfW = _extentScratch.halfW;
        const halfH = _extentScratch.halfH;
        if (
          sx < -halfW ||
          sx > width + halfW ||
          sy < -halfH ||
          sy > height + halfH
        ) {
          if (groupBrackets && !isTracked) {
            const base = _pushSampleRow(type) * PAINT_ROW_STRIDE;
            _paintRowNum[base + ROW_SX] = sx;
            _paintRowNum[base + ROW_SY] = sy;
            _paintRowNum[base + ROW_HW] = halfW;
            _paintRowNum[base + ROW_HH] = halfH;
            _paintRowNum[base + ROW_A] = _candXYZ[0];
            _paintRowNum[base + ROW_B] = _candXYZ[1];
            _paintRowNum[base + ROW_C] = _candXYZ[2];
          }
          if (state)
            markRelease(
              _detectionKeyForObj(_rowRecord(cols, slot), layerId, sourceId),
              'edge',
              'viewport',
              sx,
              sy,
            );
          continue;
        }
        if (allGlyphs && !isTracked) {
          inRenderSet =
            cachedRenderSet !== null &&
            (labelMarks !== null
              ? _markedLabel(labelMarks, slot)
              : cachedRenderSet.has(sourceId));
          liveForRender = (flags & FLAG_SKIP_LABEL) === 0 && inRenderSet;
        }
        if (type === 'SAT') {
          const r = Math.max(5.5, Math.min(halfW, halfH) * 0.65);
          if (cols === _orbitalSlots.source) {
            // Taken with the source's other satellites, in its order
            // (`_fillOrbitalScreen`).
            const o = slot * 3;
            _orbitalKept[o] = sx;
            _orbitalKept[o + 1] = sy;
            _orbitalKept[o + 2] = r;
            _orbitalKeptAt[slot] = _orbitalRowStamp;
          } else {
            _orbitalArgs[0] = sx;
            _orbitalArgs[1] = sy;
            _orbitalArgs[2] = r;
            _recordOrbitalScreen();
          }
          if (!allGlyphs && !isTracked && !state && !liveForRender) continue;
        }
        // On the screen: read as an object from here.
        const obj = _rowObject(cols, slot);

        let depthAlpha = 1;
        if (obj.depthTested === true || _orbitalActive) {
          depthAlpha = _surfaceOcclusion.opacity(
            layerId,
            sourceId,
            obj.position,
            _orbitalActive ? camPos : null,
          );
          const hidden = depthAlpha === 0;
          if ((hidden || _surfaceSuppressedKeys.size > 0) && liveForRender) {
            const key = _detectionKey(layerId, sourceId);
            if (hidden) {
              _surfaceSuppressedKeys.add(key);
              markRelease(key, 'hidden-at-paint');
            } else {
              _surfaceSuppressedKeys.delete(key);
            }
          }
          if (hidden) {
            if (state) {
              state.seenStamp = _paintFrameStamp;
              state.selected = false;
              state.exitStartedAt = Number.NEGATIVE_INFINITY;
              state.lostAt = Number.NEGATIVE_INFINITY;
              state.cooldownUntil = 0;
            }
            continue;
          }
        }

        const bracketShape = _bracketShapeFor(obj);
        const color = colorFor(resolveTier(obj));
        _alphaSlots[0] = sx;
        _alphaSlots[1] = sy;
        keyholeFadeAlphaAt(keyhole, _alphaSlots, keyholeOutsideOpacity);
        const keyholeAlpha = _alphaSlots[2];
        const sonar =
          sonarActive && !isTracked ? cyberSonarAt(sonarSample, sx, sy) : 1;
        const sonarFactor = sonar * depthAlpha;
        const sonarLabelFactor = cyberSonarLabel(sonar) * depthAlpha;
        _alphaSlots[4] = Number(keyholeOutsideOpacity);
        detectionBracketAlphaAt(obj.type, _alphaSlots, floorsSuspended);
        const apertureAlpha = _alphaSlots[3];
        const admissionAlpha = Math.max(
          apertureAlpha,
          floorsSuspended
            ? 0
            : liveForRender
              ? CALLOUT_BRACKET_FLOOR
              : state?.selected && !isTracked
                ? heldBoxFloor
                : 0,
        );
        if (allGlyphs && !isTracked) {
          const base =
            _pushGlyphRow(
              obj,
              state,
              layerId,
              sourceId,
              color,
              bracketShape,
              inRenderSet,
            ) * PAINT_ROW_STRIDE;
          _paintRowNum[base + ROW_SX] = sx;
          _paintRowNum[base + ROW_SY] = sy;
          _paintRowNum[base + ROW_HW] = halfW;
          _paintRowNum[base + ROW_HH] = halfH;
          _paintRowNum[base + ROW_A] = sonarFactor;
          _paintRowNum[base + ROW_B] = Math.max(
            AIRCRAFT_BRACKET_ALPHA_FLOOR,
            admissionAlpha,
          );
          _paintRowNum[base + ROW_C] = surfaceAtten;
          if (obj.pipLod === true || (!state && !liveForRender)) continue;
        }

        if (obj.skipLabel) {
          const key = _detectionKeyForObj(obj, layerId, sourceId);
          markRelease(key, 'stale', 'layer-withdrew-label');
          _labelArbiter.remove(key);
          if (_paintedCallouts.has(key)) {
            recordRelease(
              key,
              'stale',
              _priorLabelKeys.has(key) ? 'selection' : 'paint',
            );
            _priorLabelKeys.delete(key);
          }
          _paintedCallouts.delete(key);
        }
        if (isTracked) {
          if (state) {
            state.seenStamp = _paintFrameStamp;
            state.selected = false;
            state.exitStartedAt = Number.NEGATIVE_INFINITY;
            state.lostAt = Number.NEGATIVE_INFINITY;
            state.cooldownUntil = 0;
            state.paintedStamp = 0;
          }
          const base =
            _pushProtectedRow(obj, layerId, sourceId, color, bracketShape) *
            PAINT_ROW_STRIDE;
          _paintRowNum[base + ROW_SX] = sx;
          _paintRowNum[base + ROW_SY] = sy;
          _paintRowNum[base + ROW_HW] = halfW;
          _paintRowNum[base + ROW_HH] = halfH;
          _paintRowNum[base + ROW_A] =
            (allGlyphs ? 1 : admissionAlpha) * sonarFactor;
          continue;
        }

        _anchorArgs[0] = sx;
        _anchorArgs[1] = sy;
        if (_anchorBehindUi(calloutOcclusionRects, state, obj.position)) {
          if (state)
            markRelease(
              _detectionKeyForObj(obj, layerId, sourceId),
              'hidden-at-paint',
              'anchor-under-chrome',
              sx,
              sy,
            );
          continue;
        }

        const isSpotMatchNonSolve = _rowSpotlightMatched(
          spotlightActive,
          hasLayerSpotlight(layerId),
          layerId,
          sourceId,
          cols,
          slot,
        );
        const nonSolveColor = _detectionSpotlightColor(
          isSpotMatchNonSolve,
          obj,
          color,
        );
        if (state) {
          state.seenStamp = _paintFrameStamp;
          state.lastX = obj.position.x;
          state.lastY = obj.position.y;
          state.lastZ = obj.position.z;
          state.lastBaseHalfW = halfW;
          state.lastBaseHalfH = halfH;
          state.lastColor = nonSolveColor;
          state.lastType = obj.type || '';
          state.lastBracketShape = bracketShape;
          state.lastAdmissionAlpha = admissionAlpha;
          state.lastSonarFactor = sonarFactor;
          _rememberLooks(state, obj, isSpotMatchNonSolve);
        }

        if (state && !allGlyphs && (!calloutsOnly || liveForRender)) {
          const base =
            _pushBoxRow(
              obj,
              state,
              layerId,
              sourceId,
              nonSolveColor,
              bracketShape,
              liveForRender,
              isSpotMatchNonSolve,
            ) * PAINT_ROW_STRIDE;
          _paintRowNum[base + ROW_SX] = sx;
          _paintRowNum[base + ROW_SY] = sy;
          _paintRowNum[base + ROW_HW] = halfW;
          _paintRowNum[base + ROW_HH] = halfH;
          _paintRowNum[base + ROW_A] = admissionAlpha;
          _paintRowNum[base + ROW_B] = sonarFactor;
        }

        if (liveForRender) {
          _priorityArgs[0] = layerWeightFor(layerId, altitude, flightSub);
          const priority = _semanticPriority(obj, isSpotMatchNonSolve);
          pass.placementBuildCount++;
          _matArgs[MAT_SX] = sx;
          _matArgs[MAT_SY] = sy;
          _matArgs[MAT_HALF_W] = halfW;
          _matArgs[MAT_HALF_H] = halfH;
          _matArgs[MAT_SONAR] = sonarLabelFactor ?? 1;
          _matArgs[MAT_PRIORITY] = priority;
          _matArgs[MAT_WIDTH] = width;
          _matArgs[MAT_HEIGHT] = height;
          _matArgs[MAT_SPREAD_RANK] = 0;
          _matArgs[MAT_HEADING] = cameraHeadingRad;
          _matArgs[MAT_NOW] = now;
          const cand = _materializeCandidate(
            obj,
            color,
            layerId,
            sourceId,
            keyhole,
            calloutOcclusionRects,
            occupied,
            camPos,
            true,
            null,
            isSpotMatchNonSolve,
          );
          if (cand && !_isCurrentCandidate(cand.key)) _addCandidate(cand);
        }
      }
      _occlusionProbe.endFrame();
      phaseEnd(PHASE_SWEEP);
    }

    // Every frame paints what its collection handed over, and a solve frame
    // the glyphs and boxes its solve left; the solve itself paints nothing.
    phaseBegin(PHASE_PAINT);
    _paintDetectionRows(pass);

    // Reproject lost/exiting BoxStates whose contacts disappeared from the viewport/limb.
    // A box whose contact was last seen under another spotlight or another
    // detection style is retired: whether the spotlight matched it, and so
    // its colour, lane and exemptions, and its colour and casing under the
    // style (a layer cases its brackets by the style and the camera), are
    // its contact's to say, and the contact is gone.
    const spotRevNow = getSpotlightRevision();
    const activeBoxesNow = _refreshBoxActiveList();
    for (let i = 0; i < activeBoxesNow.length; i++) {
      const state = activeBoxesNow[i];
      if (state.seenStamp === _paintFrameStamp) continue;
      if (
        (state.lastSpotRevision !== spotRevNow &&
          (state.lastLayerSpotlit ||
            (spotlightActive && hasLayerSpotlight(state.layerId)))) ||
        state.lastStyleRevision !== _styleRevision
      ) {
        _retireBoxState(state);
        continue;
      }
      if (state.selected && !Number.isFinite(state.lostAt)) {
        state.fadeStartAlpha = _boxTemporalAlpha(state, now);
        state.selected = false;
        state.lostAt = now;
        state.exitStartedAt = now;
        state.cooldownUntil = 0;
      }
      if (state.paintedStamp === _paintFrameStamp) continue;
      const tempAlpha = _boxTemporalAlpha(state, now);
      if (tempAlpha <= 0) continue;
      // At Stop 0 (callouts only), never materialize a lost bracket for a contact
      // that did not have a live or fading label.
      if (
        calloutsOnly &&
        !(_renderIdentities.get(state.layerId)?.has(state.sourceId) || false)
      ) {
        continue;
      }
      const px = state.lastX;
      const py = state.lastY;
      const pz = state.lastZ;
      _lostBoxPosition.x = px;
      _lostBoxPosition.y = py;
      _lostBoxPosition.z = pz;
      if (!_aboveDetectionHorizon(occluder, _lostBoxPosition, state)) continue;
      const clipW = vp3 * px + vp7 * py + vp11 * pz + vp15;
      if (clipW <= 0) continue;
      const invW = 1 / clipW;
      _glyphScreen.x =
        ((vp0 * px + vp4 * py + vp8 * pz + vp12) * invW * 0.5 + 0.5) * width;
      _glyphScreen.y =
        (0.5 - (vp1 * px + vp5 * py + vp9 * pz + vp13) * invW * 0.5) * height;
      if (_sensor.warp) {
        if (
          _glyphScreen.x < 0 ||
          _glyphScreen.x > width ||
          _glyphScreen.y < 0 ||
          _glyphScreen.y > height
        )
          continue;
        warpScenePixel(_glyphScreen, width, height, _sensor.k1, _sensor.k2);
      }
      const sx = _glyphScreen.x;
      const sy = _glyphScreen.y;
      if (!_insideSensorAperture(sx, sy, width, height)) continue;
      const liveForRender =
        !state.lastSkipLabel &&
        (_renderIdentities.get(state.layerId)?.has(state.sourceId) || false);
      // Culled at the size it is painted at (`_paintAmbientBox`): its full
      // size while its label shows, else the unlabelled one.
      const drawW = liveForRender
        ? state.lastBaseHalfW
        : _t2HalfW(state.lastType, state.lastBaseHalfW, state.lastBracketShape);
      const drawH = liveForRender
        ? state.lastBaseHalfH
        : _t2HalfH(state.lastType, state.lastBaseHalfH, state.lastBracketShape);
      if (
        sx < -drawW ||
        sx > width + drawW ||
        sy < -drawH ||
        sy > height + drawH
      ) {
        continue;
      }
      // By the rules of the box while its contact was seen, with what the
      // contact looked like then.
      _lostBoxObj.type = state.lastType;
      _lostBoxObj.bracketAlpha = state.lastBracketAlpha;
      _lostBoxObj.bracketCasing = state.lastCasing;
      _lostBoxObj.alert = state.lastAlert;
      _lostBoxObj.position = _lostBoxPosition;
      _boxPaintArgs[BOX_SX] = sx;
      _boxPaintArgs[BOX_SY] = sy;
      _boxPaintArgs[BOX_HW] = state.lastBaseHalfW;
      _boxPaintArgs[BOX_HH] = state.lastBaseHalfH;
      _boxPaintArgs[BOX_ADMISSION] = state.lastAdmissionAlpha;
      _boxPaintArgs[BOX_SONAR] = state.lastSonarFactor;
      _boxPaintArgs[BOX_TEMPORAL] = tempAlpha;
      _paintAmbientBox(
        pass,
        _lostBoxObj,
        state,
        state.layerId,
        state.lastColor || _theme.line,
        state.lastBracketShape,
        state.lastSpotMatch,
        liveForRender,
      );
      _lostBoxObj.position = null;
    }
  } finally {
    // What was copied in is let go, so nothing of this pass is kept to the
    // next.
    pass.release();
    pass.releasePaint();
  }
  phaseEnd(PHASE_PAINT);
  const fade = acquireAlpha(_enableTime, now, FADE_MS);
  _bracketPresentationAlpha = fade * bracketPresentationOpacity;
  for (let i = 0; i < 16; i++) _lastPaintedVP[i] = viewProjection[i];
  _hasLastPaintedVP = true;

  // Brackets now paint on the shared normal-blend lane via `_paintCalloutLane`
  // using the unified Light-Casing stroke, so the screen-blended sensor surface
  // carries only scanlines, echoes, and the optional debug banner.
  if (echoPaths) {
    _ctx.save();
    clipHudText(_ctx, frame);
    _ctx.lineWidth = echoField.echo.lineWidth;
    _ctx.strokeStyle = awarenessEchoColor(
      _theme.line,
      _theme === THEME_MAP._default,
    );
    for (let band = 1; band <= ECHO_ALPHA_STEPS; band++) {
      if (!echoPaths[band]) continue;
      _ctx.globalAlpha =
        fade * (band / ECHO_ALPHA_STEPS) * bracketPresentationOpacity;
      _ctx.stroke(echoPaths[band]);
    }
    _ctx.restore();
  }
  _ctx.lineWidth = 1;

  _dropStaleCandidates();
  let renderEntries = _labelArbiter.renderEntries(
    candidateMap,
    now,
    _renderEntries,
  );
  if (_surfaceSuppressedKeys.size > 0) {
    const allEntries = renderEntries;
    renderEntries = allEntries.filter(
      (entry) => !_surfaceSuppressedKeys.has(entry.candidate.key),
    );
    if (
      allEntries.length - renderEntries.length !==
      _surfaceSuppressedKeys.size
    ) {
      const held = new Set();
      for (const entry of allEntries) held.add(entry.candidate.key);
      for (const key of _surfaceSuppressedKeys)
        if (!held.has(key)) {
          _surfaceSuppressedKeys.delete(key);
        }
    }
  }

  // Selection survives temporary paint collisions. During motion reserve space
  // in continuous visibility order, including on frames between solves. A
  // selected but hidden plate competes with newcomers until it paints again.
  if (_motionState !== 'REST') {
    for (const entry of renderEntries) {
      const row = _paintedCallouts.get(entry.candidate.key);
      entry.paintOrder = row && row.exitAt == null ? row.paintOrder : Infinity;
    }
    renderEntries.sort(
      (a, b) => a.paintOrder - b.paintOrder || a.solveRank - b.solveRank,
    );
  }

  // Per-frame cross-tier + HUD chrome check: never paint a detection callout
  // over visible worldOverlay cards (`frame.occupied`) or HUD chrome
  // (`calloutOcclusionRects`). If the active corner collides, dodge to a clear
  // alternate placement. Omitted rows enter the common fade and hold below.
  let blockedAnimatingCount = 0;
  _calloutCount = 0;
  const checkRect = _paintCheckRect;
  const rectHardBlocked = (rect, cand) => {
    if (_vesselOverlapsAir(rect, cand)) return true;
    if (
      rect.x < 0 ||
      rect.y < 10 ||
      rect.x + rect.w > width ||
      rect.y + rect.h > height ||
      rectIntersectsAny(rect, calloutOcclusionRects) ||
      _rectIntersectsAnnotationCallouts(rect, _frameAnnotationRects)
    ) {
      return true;
    }
    if (
      _sensor.tube &&
      (!insideAperture(
        rect.x,
        rect.y,
        width,
        height,
        TUBE_OVERLAY_CLIP_RADIUS,
      ) ||
        !insideAperture(
          rect.x + rect.w,
          rect.y,
          width,
          height,
          TUBE_OVERLAY_CLIP_RADIUS,
        ) ||
        !insideAperture(
          rect.x,
          rect.y + rect.h,
          width,
          height,
          TUBE_OVERLAY_CLIP_RADIUS,
        ) ||
        !insideAperture(
          rect.x + rect.w,
          rect.y + rect.h,
          width,
          height,
          TUBE_OVERLAY_CLIP_RADIUS,
        ))
    ) {
      return true;
    }
    if (
      occupied &&
      occupied.collidesExcludingOwner(
        rect,
        cand.cardSourceId,
        cand.cardEntryId,
        2,
      )
    ) {
      return true;
    }
    if (cand.layerId === 'alpr-cameras' && _rectOverlapsPrevBadges(rect, 2)) {
      return true;
    }
    return false;
  };
  const overlappingSibling = (rect, gap = 0) => {
    for (let j = 0; j < _calloutCount; j++) {
      const other = _calloutPool[j];
      if (
        rect.x - gap < other.x + other.w &&
        rect.x + rect.w + gap > other.x &&
        rect.y - gap < other.y + other.h &&
        rect.y + rect.h + gap > other.y
      ) {
        return other;
      }
    }
    return null;
  };
  const rectBlocked = (rect, cand) =>
    rectHardBlocked(rect, cand) || overlappingSibling(rect);
  // Drop the callout replay buffer immediately when the detectable field is
  // empty (even while the last disappearing bracket completes its 120 ms lost
  // fade), so no callsign ever paints after the last data layer goes empty.
  if (hasRows) {
    for (let i = 0; i < renderEntries.length; i++) {
      const entry = renderEntries[i];
      const cand = entry.candidate;
      // Strict coherence invariant (`paintedCallouts ⊆ paintedBrackets`): never
      // emit a callout on a frame where its contact's bracket was not painted
      // (e.g. lost contact finished its 120 ms fade, stagger delay, or band 0).
      const boxState =
        _boxStatesByLayer.get(cand.layerId)?.get(cand.sourceId) || null;
      if (!boxState || boxState.paintedStamp !== _paintFrameStamp) continue;
      if (!entry.selected || !candidateMap.has(cand.key)) continue;
      const previous = _paintedCallouts.get(cand.key);
      let placement = entry.placement;
      const labelState = _labelArbiter.states.get(cand.key);
      const sibling = overlappingSibling(placement.rect);
      // A higher-ranked plate can take another side between solves. A clear
      // neighbor can dodge that moving plate without fading and reacquiring.
      if (
        rectHardBlocked(placement.rect, cand) ||
        (sibling &&
          (placement.corner !== labelState?.corner ||
            now - sibling.slideStart < CALLOUT_CLEAR_DWELL_MS ||
            !previous ||
            previous.exitAt != null ||
            (!entry.motionYield && _motionState === 'REST')))
      ) {
        placement = cand.placements.find((alt) => !rectBlocked(alt.rect, cand));
        if (!placement) {
          if (previous && previous.exitAt == null)
            markRelease(cand.key, 'collision', 'paint-no-clear-corner');
          continue;
        }
        entry.placement = placement;
        if (labelState && labelState.corner !== placement.corner) {
          labelState.corner = placement.corner;
          labelState.cornerChangedAt = now;
          labelState.lastPlacement = placement;
        }
      }
      Object.assign(checkRect, placement.rect);
      if (previous && previous.exitAt == null) {
        if (previous.side !== placement.corner) {
          previous.slideStart = now;
          previous.slideFromX = previous.x - previous.anchorX;
          previous.slideFromY = previous.y - previous.anchorY;
        }
        const progress = (now - previous.slideStart) / CALLOUT_CLEAR_DWELL_MS;
        if (progress < 1) {
          const remaining = (1 - progress) ** 3;
          checkRect.x +=
            remaining * (cand.screenX + previous.slideFromX - checkRect.x);
          checkRect.y +=
            remaining * (cand.screenY + previous.slideFromY - checkRect.y);
          _clearCalloutRect(
            checkRect,
            calloutOcclusionRects,
            _calloutPool,
            _calloutCount,
          );
          checkRect.x = _clamp(checkRect.x, 0, width - checkRect.w);
          checkRect.y = _clamp(checkRect.y, 0, height - checkRect.h);
          // A plate changing sides can sweep across a stationary incumbent
          // that paints later. The solver left room at the destination.
          let crossesHeldPlate = false;
          for (let j = i + 1; j < renderEntries.length; j++) {
            const next = renderEntries[j];
            if (!next.selected || !candidateMap.has(next.candidate.key))
              continue;
            const held = _paintedCallouts.get(next.candidate.key);
            if (!held || held.exitAt != null) continue;
            const rect = next.placement.rect;
            if (
              checkRect.x < rect.x + rect.w &&
              checkRect.x + checkRect.w > rect.x &&
              checkRect.y < rect.y + rect.h &&
              checkRect.y + checkRect.h > rect.y
            ) {
              crossesHeldPlate = true;
              break;
            }
          }
          if (crossesHeldPlate || rectBlocked(checkRect, cand))
            Object.assign(checkRect, placement.rect);
          blockedAnimatingCount++;
        }
      }
      if (overlappingSibling(checkRect, previous?.holdUntil != null ? 4 : 0)) {
        if (previous && previous.exitAt == null)
          markRelease(cand.key, 'collision', 'paint-sibling');
        continue;
      }
      // Suppress duplicate route primaries within 200 px (e.g. two `34E` buses
      // or two `BLUE` trains right beside each other) so the same route ID does
      // not repeat across a single corridor.
      if (cand.primary && !cand.emphasis && cand.layerId === 'transit') {
        let duplicateNearby = false;
        for (let j = 0; j < _calloutCount; j++) {
          const other = _calloutPool[j];
          if (other.layerId !== 'transit' || other.primary !== cand.primary)
            continue;
          const dx = placement.cardX - other.x;
          const dy = placement.cardY - other.y;
          if (dx * dx + dy * dy < 40000) {
            duplicateNearby = true;
            break;
          }
        }
        if (duplicateNearby) {
          markRelease(cand.key, 'collision', 'duplicate-route');
          continue;
        }
      }
      if (previous?.exitAt != null) {
        previous.clearStamp = _paintFrameStamp;
        previous.clearSince ??= now;
        const fullDwell = previous.collisionExit || previous.holdUntil != null;
        const enterDuration = fullDwell
          ? CALLOUT_CLEAR_DWELL_MS
          : CALLOUT_CLEAR_DWELL_MS / 2;
        const ready = Math.max(
          previous.holdUntil ?? 0,
          previous.clearSince + enterDuration,
          previous.collisionExit && _motionState !== 'REST'
            ? previous.exitAt + CALLOUT_EXIT_MS + MOVING_COLLISION_HOLD_MS
            : 0,
        );
        if (now < ready) {
          pass.nextCooldownRetryAt = Math.min(pass.nextCooldownRetryAt, ready);
          continue;
        }
        // Settling can lift the motion hold after the clearance deadline.
        // Start the fade on the actual first clear, eligible frame.
        previous.enterAt = now;
        previous.enterDuration = enterDuration;
        previous.paintOrder = ++_calloutPaintOrder;
        previous.holdUntil = null;
        previous.exitAt = null;
      }
      let entryFade = fade;
      if (
        surfaceFactor < 0.999 &&
        cand.type !== 'SAT' &&
        cand.spotlightMatch !== true
      ) {
        entryFade *= surfaceFactor;
      }
      if (previous?.enterAt != null) {
        const progress = (now - previous.enterAt) / previous.enterDuration;
        if (progress < 1) {
          entryFade *= Math.max(0, progress);
          previous.alpha = 0;
          previous.seenStamp = _paintFrameStamp;
          blockedAnimatingCount++;
        } else {
          previous.enterAt = null;
        }
      }
      _stashCallout(entry, entryFade, checkRect, frame.dpr, now);
    }
  }

  for (const key of _priorLabelKeys) {
    if (_labelArbiter.selectedKeys.has(key)) continue;
    recordRelease(
      key,
      candidateMap.has(key) ? 'outranked' : 'stale',
      'selection',
    );
  }
  // Every omission of a previously painted identity takes this path, including
  // the first solve dropping its box or its label. Keep the outgoing geometry
  // welded to the same reprojected bracket until its short fade completes.
  // Keys, then each row: destructuring entries builds an array per callout.
  for (const key of _paintedCallouts.keys()) {
    const row = _paintedCallouts.get(key);
    if (row.seenStamp === _paintFrameStamp) continue;
    if (row.clearStamp !== _paintFrameStamp) row.clearSince = null;
    if (row.exitAt == null) {
      const box = _boxStatesByLayer.get(row.layerId)?.get(row.sourceId);
      recordRelease(
        key,
        box?.seenStamp === _paintFrameStamp ? 'hidden-at-paint' : 'stale',
      );
      row.collisionExit = _releasePaths.get(key)?.reason === 'collision';
      row.exitAt = now;
      row.exitAlpha = row.alpha;
      row.exitSurfaceFactor = surfaceFactor;
      row.exitOffsetX = row.x - row.anchorX;
      row.exitOffsetY = row.y - row.anchorY;
      row.enterAt = null;
    }
    if (!_labelArbiter.selectedKeys.has(key)) {
      row.holdUntil ??= now + CALLOUT_EXIT_MS + CALLOUT_REENTRY_HOLD_MS;
    }
    const age = now - row.exitAt;
    if (age >= CALLOUT_EXIT_MS) {
      if (now >= (row.holdUntil ?? 0) && !_labelArbiter.states.has(key))
        _paintedCallouts.delete(key);
      continue;
    }
    const box = _boxStatesByLayer.get(row.layerId)?.get(row.sourceId);
    if (!row.exitAlpha) continue;
    if (suppressAmbientSurface && row.deepSpaceSurface) {
      row.exitAlpha = 0;
      continue;
    }
    if (!hasRows || box?.paintedStamp !== _paintFrameStamp) {
      row.exitAlpha = 0;
      continue;
    }
    const x = box.lastX,
      y = box.lastY,
      z = box.lastZ;
    const w = vp3 * x + vp7 * y + vp11 * z + vp15;
    if (w <= 0) {
      row.exitAlpha = 0;
      continue;
    }
    _glyphScreen.x =
      (((vp0 * x + vp4 * y + vp8 * z + vp12) / w) * 0.5 + 0.5) * width;
    _glyphScreen.y =
      (0.5 - ((vp1 * x + vp5 * y + vp9 * z + vp13) / w) * 0.5) * height;
    if (_sensor.warp) {
      if (
        _glyphScreen.x < 0 ||
        _glyphScreen.x > width ||
        _glyphScreen.y < 0 ||
        _glyphScreen.y > height
      ) {
        row.exitAlpha = 0;
        continue;
      }
      warpScenePixel(_glyphScreen, width, height, _sensor.k1, _sensor.k2);
    }
    const sx = _glyphScreen.x;
    const sy = _glyphScreen.y;
    if (!_insideSensorAperture(sx, sy, width, height)) {
      row.exitAlpha = 0;
      continue;
    }
    const dx = sx - row.anchorX,
      dy = sy - row.anchorY;
    checkRect.x = sx + row.exitOffsetX;
    checkRect.y = sy + row.exitOffsetY;
    checkRect.w = row.w;
    checkRect.h = row.h;
    // Keep the departing plate just clear of a panel edge or another label as
    // its anchor crosses the boundary. Only the leader follows the full motion.
    _clearCalloutRect(
      checkRect,
      calloutOcclusionRects,
      _calloutPool,
      _calloutCount,
    );
    checkRect.x = _clamp(checkRect.x, 0, width - row.w);
    checkRect.y = _clamp(checkRect.y, 0, height - row.h);
    if (_vesselOverlapsAir(checkRect, row)) {
      row.exitAlpha = 0;
      continue;
    }
    if (
      (rectIntersectsAny(checkRect, calloutOcclusionRects) ||
        _rectIntersectsAnnotationCallouts(checkRect, _frameAnnotationRects) ||
        (occupied &&
          occupied.collidesExcludingOwner(
            checkRect,
            row.cardSourceId,
            row.cardEntryId,
            2,
          )) ||
        Math.abs(checkRect.x - sx - row.exitOffsetX) > row.w ||
        Math.abs(checkRect.y - sy - row.exitOffsetY) > row.h) &&
      row.exitAlpha * (1 - age / CALLOUT_EXIT_MS) > 0.35
    ) {
      // Occluded by UI chrome, an open card, or a live sibling callout.
      // A later clear frame must still honor the re-entry hold.
      row.exitAlpha = 0;
      continue;
    }
    const plateDx = checkRect.x - row.x,
      plateDy = checkRect.y - row.y;
    row.x = checkRect.x;
    row.y = checkRect.y;
    row.primaryX += plateDx;
    row.microX += plateDx;
    row.baseline += plateDy;
    row.leadToX += plateDx;
    row.leadToY += plateDy;
    row.leadFromX += dx;
    row.leadFromY += dy;
    row.anchorX = sx;
    row.anchorY = sy;
    const exitSurfaceAtten =
      row.deepSpaceSurface && surfaceFactor < (row.exitSurfaceFactor ?? 1)
        ? surfaceFactor / Math.max(0.01, row.exitSurfaceFactor ?? 1)
        : 1;
    row.alpha = row.exitAlpha * (1 - age / CALLOUT_EXIT_MS) * exitSurfaceAtten;
    _calloutPool[_calloutCount++] = row;
    blockedAnimatingCount++;
  }

  flushGlyphLayerCount();
  if (
    !pass.didSolve &&
    _airCacheCount > 0 &&
    (groupBrackets || Boolean(frame.hasSurfaceMarkers))
  ) {
    let cachedLayerId = '';
    let cachedLayerMod = null;
    let cachedLayerEnabled = true;
    for (let i = 0; i < _airCacheCount; i++) {
      const layerId = _airCacheLayerIds[i];
      // Judged by the layer it was cached from (`_airCacheMods`): another
      // layer under its id switched off leaves it be.
      const mod = _airCacheMods[i] ?? null;
      if (i === 0 || layerId !== cachedLayerId || mod !== cachedLayerMod) {
        cachedLayerId = layerId;
        cachedLayerMod = mod;
        cachedLayerEnabled = _layerOn(layerId, mod ?? undefined);
      }
      if (!cachedLayerEnabled) continue;
      let pos = _airCachePositions[i];
      const cachedCols = _airCacheCols[i];
      if (cachedCols) {
        const cachedSlot = _airCacheSlots[i];
        if (
          cachedCols.ids[cachedSlot] !== _airCacheSourceIds[i] ||
          cachedCols.gen[cachedSlot] !== _airCacheGens[i]
        )
          continue;
        _rowReader.position(cachedCols, cachedSlot, _airCacheXYZ);
        _airCachePos.x = _airCacheXYZ[0];
        _airCachePos.y = _airCacheXYZ[1];
        _airCachePos.z = _airCacheXYZ[2];
        pos = _airCachePos;
      }
      if (!pos) continue;
      if (occluder) {
        if (_takeRowHorizon(occluder)) {
          _airTestXYZ[0] = pos.x;
          _airTestXYZ[1] = pos.y;
          _airTestXYZ[2] = pos.z;
          if (_rowHorizonHides(_airTestXYZ)) continue;
        } else if (!occluder.isPointVisible(pos)) continue;
      }
      _airCheckObj.position = pos;
      const screen = _projectGlyph(_airCheckObj, viewProjection, width, height);
      // Not kept past the test: it may be a layer's own point.
      _airCheckObj.position = null;
      if (!screen) continue;
      const sx = screen.x;
      const sy = screen.y;
      const r = _airCacheRadii[i];
      if (
        sx >= -r &&
        sx <= width + r &&
        sy >= -r &&
        sy <= height + r &&
        _insideSensorAperture(sx, sy, width, height)
      ) {
        _airArgs[0] = sx;
        _airArgs[1] = sy;
        _airArgs[2] = r;
        _recordAirScreen();
      }
    }
  }
  let groupedGlyphCount = 0;
  if (groupBrackets) {
    const projectBadge =
      _sensor.warp || _sensor.tube
        ? (badge) => {
            if (_sensor.warp) {
              if (
                badge.x < 0 ||
                badge.x > width ||
                badge.y < 0 ||
                badge.y > height
              )
                return false;
              warpScenePixel(badge, width, height, _sensor.k1, _sensor.k2);
            }
            return _insideSensorAperture(badge.x, badge.y, width, height);
          }
        : null;
    groupedGlyphCount = _bracketGroups.finish(
      frame,
      _renderIdentities,
      _appendGroupedBracket,
      _boxesByLayerCounts,
      frame.uiRects,
      occupied,
      projectBadge,
      _overlapsAirBadge,
    );
    pass.boxCount += _bracketGroups.badges.length - groupedGlyphCount;
    // Never let untracked ALPR directional labels (ALPR N/S/E/W) paint on top
    // of same-frame cluster-count badges.
    if (_bracketGroups.badges.length > 0 && _calloutCount > 0) {
      let writeIdx = 0;
      for (let i = 0; i < _calloutCount; i++) {
        const row = _calloutPool[i];
        if (
          !row.emphasis &&
          row.layerId === 'alpr-cameras' &&
          _rectOverlapsActiveBadges(row, 2)
        ) {
          continue;
        }
        _calloutPool[writeIdx++] = row;
      }
      _calloutCount = writeIdx;
    }
  }
  const fadingCount = countFadingRenderEntries(renderEntries);
  const animatingCount = countAnimatingRenderEntries(renderEntries);
  const totalAnimatingLabels =
    Math.max(animatingCount, _labelArbiter.animatingStateCount(now)) +
    blockedAnimatingCount;
  const animatingBoxCount = _countAnimatingBoxes(now);
  _ctx.font = FONT;
  _ctx.globalAlpha = 1;

  const selectedCount = _labelArbiter.selectedKeys.size;
  const labelFill =
    pass.ambientLabelBudget > 0 ? selectedCount / pass.ambientLabelBudget : 0;
  const labelLimit =
    pass.ambientLabelBudget > 0 && selectedCount >= pass.ambientLabelBudget
      ? 'budget'
      : pass.didSolve &&
          pass.totalLabelEligibleDemand <= pass.ambientLabelBudget &&
          selectedCount >= pass.totalLabelEligibleDemand
        ? 'demand'
        : !pass.didSolve && _lastDiagnostics?.labelLimit
          ? _lastDiagnostics.labelLimit
          : 'collision';

  if (pass.didSolve || !_lastDiagnostics) {
    const arbiterDiagnostics = _labelArbiter.diagnostics() || {};
    _lastDiagnostics = {
      profile: MODE_LABELS[_mode],
      densityPct: _densityPct,
      allocationStrategy: _allocationStrategy,
      viewScale: viewScaleForAltitude(altitude),
      viewRegime,
      boxBudget: collectiveBoxBudget,
      boxCoverage: allGlyphs ? 'all-visible' : 'budgeted',
      boxCount: pass.boxCount,
      boxesByLayer: Object.fromEntries(_boxesByLayerCounts),
      contactCount: pass.contactCount,
      motionState: _motionState,
      labelFill,
      labelLimit,
      candidateCount: _lastSolveSnapshot.cohortCount,
      observationCount: sampledCount,
      candidatesByLayer: _snapshotByLayer('cohortByLayer'),
      demandByLayer: _snapshotByLayer('demandByLayer'),
      cohortByLayer: _snapshotByLayer('cohortByLayer'),
      cohortCount: _lastSolveSnapshot.cohortCount,
      placementBuildCount: pass.placementBuildCount,
      selectedCount,
      fadingCount,
      didSolve: pass.didSolve,
      visibleCount: pass.visibleCount,
      bracketOpacityCounts,
      aircraftBracketSectors,
      bracketPresentationOpacity,
      protectedVisibleCount: pass.protectedVisibleCount,
      collectiveLabelBudget,
      ambientLabelBudget: pass.ambientLabelBudget,
      labelsByLayer: arbiterDiagnostics.labelsByLayer || {},
      entitlementByLayer: arbiterDiagnostics.quotas || {},
      labeledKeys: Array.from(_labelArbiter.selectedKeys),
      labelAlphaByKey: Object.fromEntries(
        renderEntries.map((entry) => [
          entry.candidate.key,
          entry.temporalAlpha,
        ]),
      ),
      solveRevision: _labelArbiter.solveRevision,
      keyholeRadius: keyhole.radius,
      keyholeFeatherPx: keyhole.featherPx,
      calloutOcclusionCount: calloutOcclusionRects.length,
      surfaceTestedCount: _surfaceOcclusion.testedCount,
      surfaceHiddenCount: _surfaceOcclusion.hiddenCount,
      surfaceDepthMode: _occlusionProbe.mode,
      surfaceProbeTests: _occlusionProbe.lastFrameTests,
      surfaceProbeMs: _occlusionProbe.lastFrameMs,
    };
  } else {
    _lastDiagnostics.viewRegime = viewRegime;
    _lastDiagnostics.boxBudget = collectiveBoxBudget;
    _lastDiagnostics.boxCoverage = allGlyphs ? 'all-visible' : 'budgeted';
    _lastDiagnostics.boxCount = pass.boxCount;
    const diagBoxes = _lastDiagnostics.boxesByLayer;
    for (const key in diagBoxes) diagBoxes[key] = 0;
    _boxesByLayerCounts.forEach((count, layerId) => {
      diagBoxes[layerId] = count;
    });
    _lastDiagnostics.contactCount = pass.contactCount;
    _lastDiagnostics.motionState = _motionState;
    _lastDiagnostics.labelFill = labelFill;
    _lastDiagnostics.labelLimit = labelLimit;
    _lastDiagnostics.placementBuildCount = pass.placementBuildCount;
    _lastDiagnostics.observationCount = sampledCount;
    _lastDiagnostics.selectedCount = selectedCount;
    _lastDiagnostics.fadingCount = fadingCount;
    _lastDiagnostics.didSolve = false;
    _lastDiagnostics.visibleCount = pass.visibleCount;
    _lastDiagnostics.bracketOpacityCounts = bracketOpacityCounts;
    _lastDiagnostics.aircraftBracketSectors = aircraftBracketSectors;
    _lastDiagnostics.bracketPresentationOpacity = bracketPresentationOpacity;
    _lastDiagnostics.protectedVisibleCount = pass.protectedVisibleCount;
  }

  _lastDiagnostics.groupedGlyphCount = groupedGlyphCount;
  _drawScanlines(width, height, now);
  _drawModeBanner(pass.visibleCount, sampledCount);
  _releaseSweepRefs();
  // A source's new list is all there: labels are picked from it even if
  // nothing else asks for a paint.
  if (_listingSource !== null && !_listingSource.listing) {
    _listingSource = null;
    if (!pass.didSolve) _labelSolveDirty = true;
  }
  return {
    didSolve: pass.didSolve,
    solveMs: pass.solveMs,
    fadingCount,
    animatingCount: totalAnimatingLabels,
    animatingBoxCount,
    solvePending:
      _labelSolveDirty || pass.settleRampPending || _listingSource !== null,
    nextCooldownRetryAt: pass.nextCooldownRetryAt,
  };
}

/** The solve's columns, packed from each solve's sweep (`_packSolveInput`). */
const _solveInput = new DetectionSolveInput();
/** What each solve writes, read back by `_solveOverlay`. */
const _solveOutput = new DetectionSolveOutput();

/**
 * Pack the sweep's `rowCount` rows, their layers, their box states and the
 * pass's parameters into `_solveInput`: typed columns only, the layer ids
 * the one string table. A row's key id is its sweep index.
 * @param {OverlayPass} pass
 * @param {number} rowCount
 * @param {number} protectedPainted
 */
function _packSolveInput(pass, rowCount, protectedPainted) {
  const input = _solveInput;
  input.ensureRows(rowCount);
  const layerCount = _boxLayerIds.length;
  input.ensureLayers(layerCount);
  input.rowCount = rowCount;
  // The layers' string table keeps its length: a slot past this solve's
  // layers is emptied, not the array truncated.
  for (let l = layerCount; l < input.layerCount; l++)
    input.layerIds[l] = undefined;
  input.layerCount = layerCount;
  for (let l = 0; l < layerCount; l++) {
    const layerId = _boxLayerIds[l];
    input.layerIds[l] = layerId;
    input.layerWeight[l] = _layerWeightsMap.get(layerId);
    const quota = _prevBoxQuotas.get(layerId);
    input.layerPrevQuota[l] = quota === undefined ? Number.NaN : quota;
  }
  for (let idx = 0; idx < rowCount; idx++) {
    const layer = _sweepLayerIdx[idx];
    if (layer < 0) {
      // Out of admission, kept in the sweep for its box (see the sweep).
      input.flags[idx] = ROW_OUT_OF_ADMISSION;
      continue;
    }
    input.x[idx] = _sweepX[idx];
    input.y[idx] = _sweepY[idx];
    input.halfW[idx] = _sweepBaseHalfW[idx];
    input.halfH[idx] = _sweepBaseHalfH[idx];
    input.wx[idx] = _sweepWX[idx];
    input.wy[idx] = _sweepWY[idx];
    input.wz[idx] = _sweepWZ[idx];
    input.keyholeAlpha[idx] = _sweepKeyholeAlpha[idx];
    input.band[idx] = _sweepBand[idx];
    input.priority[idx] = _sweepPriority[idx];
    input.hash[idx] = _sweepHash[idx];
    input.layer[idx] = layer;
    const flags = _sweepRowFlags[idx];
    if ((flags & ROW_CELL_HELD) !== 0) {
      input.labelCellX[idx] = _sweepCellX[idx];
      input.labelCellY[idx] = _sweepCellY[idx];
    }
    input.flags[idx] = flags;
    packBoxState(input, idx, _sweepBoxState[idx]);
  }
  const p = input.params;
  p[P_WIDTH] = pass.width;
  p[P_HEIGHT] = pass.height;
  p[P_KEYHOLE_X] = pass.keyhole.centerX;
  p[P_KEYHOLE_Y] = pass.keyhole.centerY;
  p[P_KEYHOLE_RADIUS] = pass.keyhole.radius;
  p[P_OUTSIDE_OPACITY] = pass.keyholeOutsideOpacity;
  p[P_LABEL_OUTSIDE_FLOOR] = _currentLabelOutsideFloor;
  p[P_ALTITUDE] = pass.altitude;
  p[P_METERS_PER_PX] = pass.metersPerPx;
  p[P_BOX_BUDGET] = pass.collectiveBoxBudget;
  p[P_LABEL_BUDGET] = pass.collectiveLabelBudget;
  p[P_PROTECTED] = protectedPainted;
  p[P_NOW] = pass.now;
  p[P_LAST_SOLVE_AT] = _lastLabelSolve[0];
  p[P_LAST_SOLVE_ALTITUDE] = _lastSolveSnapshot.altitude;
  p[P_MOTION] =
    _motionState === 'MOVING'
      ? MOTION_MOVING
      : _motionState === 'FAST'
        ? MOTION_FAST
        : MOTION_REST;
  p[P_ZOOMING] = _isZooming ? 1 : 0;
  p[P_FLOW] = _flowEma;
  p[P_DENSITY] = _densityPct;
  p[P_ALLOCATION] = allocationCode(_allocationStrategy);
  p[P_ORBITAL] = _orbitalActive ? 1 : 0;
  p[P_SENSOR_TUBE] = _sensor.tube ? 1 : 0;
  p[P_VIEW_REGIME] = VIEW_BAND_IDS.indexOf(pass.viewRegime);
  p[P_SETTLE_RAMP] = pass.inSettleRamp ? 1 : 0;
  p[P_TELEPORTED] = pass.cameraTeleported ? 1 : 0;
  p[P_LABELS_HELD] = _labelArbiter.selectedKeys.size;
  p[P_LAST_BOX_BUDGET] = _effectiveBoxBudget;
  p[P_LAST_LABEL_BUDGET] = _effectiveLabelBudget;
  p[P_WORLD_LEVEL] = _worldBoxLevel;
  p[P_ALL_GLYPHS] = pass.allGlyphs ? 1 : 0;
}

/**
 * The solve of a `_drawOverlay` pass, moved out of it whole: what it shares
 * with the pass is on `pass` (see OverlayPass).
 * @param {OverlayPass} pass
 */
function _solveOverlay(pass) {
  // Kept within a Uint32, as `_layerSolveStamp` holds it: past 2^32 − 1 it
  // starts again at 1, every slot's stamp cleared, so none can match.
  _layerSweepStamp = (_layerSweepStamp + 1) >>> 0;
  if (_layerSweepStamp === 0) {
    _layerSolveStamp.fill(0);
    _layerSweepStamp = 1;
  }
  _boxLayerCount = 0;
  _ensureSweepCapacity(pass.rowCount);

  // Every contact the sweep keeps, and those of them up for admission.
  let sweepCount = 0;
  let candidateCount = 0;
  let protectedPainted = 0;
  _protectedIconCount = 0;
  _clearAirCache();
  const trackAirAperture =
    pass.groupBrackets || Boolean(pass.frame.hasSurfaceMarkers);
  const trackVesselAir = _hasEnabledVesselLayer();
  let boxStateLayerId;
  let layerBoxStates;
  // The source its rows' states and labels are read by slot (`_slotMarks`).
  let markedCols = null;
  let marks = null;
  let layerLabels;
  let labelMarks = null;
  // The layer's selected labels (`selectedIdentities`), for the solve input.
  let layerSelected = null;
  _beginSlotMarks();
  let prevSweepLayerId = '';
  let prevSweepLayerIdx = -1;
  let prevSweepLayerWeight = 1;
  let prevSweepHasSpot = false;

  // 1. O(N) sweep: project, filter, and collect each contact that may hold a
  // box into the sweep's columns; protected contacts and glyphs into paint
  // rows. Each row is read from its columns; its object (a packed layer's
  // own, a source slot's record) only once it is on the screen, or where a
  // test it takes before needs one.
  const rowCount = pass.rowCount;
  phaseBegin(PHASE_SWEEP);
  _beginOffView(
    pass.viewProjection,
    pass.width,
    pass.height,
    pass.groupBrackets,
    rowCount,
  );
  for (let i = 0; i < rowCount; i++) {
    const cols = _rowCols[i];
    const slot = _rowSlot[i];
    // Its position read once into numbers for the tests below.
    if (!_readRow(cols, slot, i)) continue;
    const layerId = _rowLayer[i];
    const sourceId = _rowSourceId(cols, slot, i);
    const flags = cols.flags[slot];
    const type = cols.types[cols.type[slot]];
    // Rows are collected in layer order. Reuse the source map for the sweep;
    // admission creates any new states after the sweep has finished.
    if (layerId !== boxStateLayerId) {
      boxStateLayerId = layerId;
      layerBoxStates = _boxStatesByLayer.get(layerId);
      layerLabels = pass.renderIdentities.get(layerId);
      layerSelected = pass.selectedIdentities.get(layerId) || null;
      markedCols = null;
    }
    if (cols !== markedCols) {
      markedCols = cols;
      marks =
        layerBoxStates === undefined
          ? null
          : _slotMarks(cols, layerBoxStates, false);
      labelMarks =
        layerLabels === undefined ? null : _slotMarks(cols, layerLabels, true);
    }
    const state =
      marks !== null
        ? _markedBoxState(marks, slot, layerId, sourceId)
        : layerBoxStates?.get(sourceId);
    if (marks === null) {
      // Its record keeps the state it holds; one read by its slot is not.
      const held = cols.records[slot];
      if (held !== undefined && held._boxState !== state)
        held._boxState = state;
    }
    // Well outside the view, with no box to let go: nothing below is drawn
    // or counted for it.
    if (
      !state &&
      _offView.on &&
      !cols.packed &&
      (flags & FLAG_TRACKED) === 0 &&
      _offView.passes(cols, slot, _candXYZ)
    )
      continue;
    // A glyph drawn at its level of detail, untracked, with no box and no
    // aircraft rect to give: the tests below only let a box go, and it has
    // none, before it is passed over (below).
    if (
      !state &&
      !pass.allGlyphs &&
      (flags & FLAG_PIP_LOD) !== 0 &&
      (flags & FLAG_TRACKED) === 0 &&
      !(type === 'AIR' && (trackAirAperture || trackVesselAir))
    )
      continue;
    if (
      !_rowAboveHorizon(
        pass.occluder,
        cols,
        slot,
        type,
        state,
        _rowSeenAbove[i] === _detectionPass && pass.occluder === _seenAboveOf,
      )
    )
      continue;

    const screen = _projectRowAt(
      cols,
      slot,
      pass.viewProjection,
      pass.width,
      pass.height,
    );
    if (!screen) {
      if (state)
        markRelease(
          _detectionKeyForObj(_rowRecord(cols, slot), layerId, sourceId),
          'edge',
          'behind-camera',
        );
      continue;
    }
    const sx = screen.x;
    const sy = screen.y;
    if (!_insideSensorAperture(sx, sy, pass.width, pass.height)) {
      if (state)
        markRelease(
          _detectionKeyForObj(_rowRecord(cols, slot), layerId, sourceId),
          'edge',
          'aperture',
          sx,
          sy,
        );
      continue;
    }

    const isTracked = (flags & FLAG_TRACKED) !== 0;
    // Spotlight isolate/exclude: retire and skip hidden contacts BEFORE
    // viewport-clipped `_bracketGroups.sample()` and glyph/label sweeps.
    if (
      pass.spotlightActive &&
      !isTracked &&
      isSpotlightReconciledHiddenAt(layerId, sourceId, _spotRecord, cols, slot)
    ) {
      if (state) _retireBoxState(state);
      continue;
    }
    if (!pass.allGlyphs && (flags & FLAG_PIP_LOD) !== 0 && !isTracked) {
      if ((trackAirAperture || trackVesselAir) && type === 'AIR') {
        _rowBaseHalfExtents(
          cols,
          slot,
          type,
          pass.camPos,
          false,
          _extentScratch,
        );
        const pw = _extentScratch.halfW;
        const ph = _extentScratch.halfH;
        if (
          sx >= -pw &&
          sx <= pass.width + pw &&
          sy >= -ph &&
          sy <= pass.height + ph
        ) {
          if (trackAirAperture) {
            const airR = Math.max(6.5, Math.min(pw, ph) * 0.85);
            _airArgs[0] = sx;
            _airArgs[1] = sy;
            _airArgs[2] = airR;
            _recordAirScreen();
            _airCacheArgs[0] = airR;
            _recordAirCacheRow(layerId, sourceId, cols, slot, i);
          }
          if (trackVesselAir) {
            _vesselAirArgs[0] = sx;
            _vesselAirArgs[1] = sy;
            _vesselAirArgs[2] = Math.max(6.5, pw);
            _vesselAirArgs[3] = Math.max(6.5, ph);
            _vesselAirArgs[4] = pass.width;
            _vesselAirArgs[5] = pass.height;
            _recordVesselAir();
          }
        }
      }
      continue;
    }
    _rowBaseHalfExtents(
      cols,
      slot,
      type,
      pass.camPos,
      isTracked,
      _extentScratch,
    );
    const halfW = _extentScratch.halfW;
    const halfH = _extentScratch.halfH;
    if (
      sx < -halfW ||
      sx > pass.width + halfW ||
      sy < -halfH ||
      sy > pass.height + halfH
    ) {
      if (pass.groupBrackets && !isTracked) {
        const base = _pushSampleRow(type) * PAINT_ROW_STRIDE;
        _paintRowNum[base + ROW_SX] = sx;
        _paintRowNum[base + ROW_SY] = sy;
        _paintRowNum[base + ROW_HW] = halfW;
        _paintRowNum[base + ROW_HH] = halfH;
        _paintRowNum[base + ROW_A] = _candXYZ[0];
        _paintRowNum[base + ROW_B] = _candXYZ[1];
        _paintRowNum[base + ROW_C] = _candXYZ[2];
      }
      if (state)
        markRelease(
          _detectionKeyForObj(_rowRecord(cols, slot), layerId, sourceId),
          'edge',
          'viewport',
          sx,
          sy,
        );
      continue;
    }
    // On the screen: read as an object from here.
    const obj = _rowObject(cols, slot);
    if (type === 'AIR') {
      if (trackAirAperture) {
        const airR = Math.max(6.5, Math.min(halfW, halfH) * 0.85);
        _airArgs[0] = sx;
        _airArgs[1] = sy;
        _airArgs[2] = airR;
        _recordAirScreen();
        _airCacheArgs[0] = airR;
        _recordAirCacheRow(layerId, sourceId, cols, slot, i);
      }
      if (trackVesselAir) {
        _vesselAirArgs[0] = sx;
        _vesselAirArgs[1] = sy;
        _vesselAirArgs[2] = Math.max(6.5, halfW);
        _vesselAirArgs[3] = Math.max(6.5, halfH);
        _vesselAirArgs[4] = pass.width;
        _vesselAirArgs[5] = pass.height;
        _recordVesselAir();
      }
    }

    let depthAlpha = 1;
    if (obj.depthTested === true || _orbitalActive) {
      depthAlpha = _surfaceOcclusion.opacity(
        layerId,
        sourceId,
        obj.position,
        _orbitalActive ? pass.camPos : null,
      );
      const hidden = depthAlpha === 0;
      if (
        (hidden || _surfaceSuppressedKeys.size > 0) &&
        layerLabels !== undefined &&
        (labelMarks !== null
          ? _markedLabel(labelMarks, slot)
          : layerLabels.has(sourceId))
      ) {
        const key = _detectionKey(layerId, sourceId);
        if (hidden) {
          _surfaceSuppressedKeys.add(key);
          markRelease(key, 'hidden-at-paint');
        } else {
          _surfaceSuppressedKeys.delete(key);
        }
      }
      if (hidden) {
        // Depth-occluded contacts must not leave a lost-contact ghost bracket
        // fading on top of the occluding building/terrain.
        if (state) {
          state.seenStamp = _paintFrameStamp;
          state.selected = false;
          state.exitStartedAt = Number.NEGATIVE_INFINITY;
          state.lostAt = Number.NEGATIVE_INFINITY;
          state.cooldownUntil = 0;
        }
        continue;
      }
    }

    const bracketShape = _bracketShapeFor(obj);
    const color = pass.colorFor(resolveTier(obj));
    _alphaSlots[0] = sx;
    _alphaSlots[1] = sy;
    keyholeFadeAlphaAt(pass.keyhole, _alphaSlots, pass.keyholeOutsideOpacity);
    const keyholeAlpha = _alphaSlots[2];
    const sonar =
      pass.sonarActive && !isTracked
        ? cyberSonarAt(pass.sonarSample, sx, sy)
        : 1;
    const sonarFactor = sonar * depthAlpha;
    const sonarLabelFactor = cyberSonarLabel(sonar) * depthAlpha;
    _alphaSlots[4] = Number(pass.keyholeOutsideOpacity);
    detectionBracketAlphaAt(obj.type, _alphaSlots, pass.floorsSuspended);
    const apertureAlpha = _alphaSlots[3];
    const admissionAlpha = Math.max(
      apertureAlpha,
      pass.floorsSuspended
        ? 0
        : !obj.skipLabel &&
            layerLabels !== undefined &&
            (labelMarks !== null
              ? _markedLabel(labelMarks, slot)
              : layerLabels.has(sourceId))
          ? CALLOUT_BRACKET_FLOOR
          : // A tracked contact's ambient box is let go as it is tracked
            // (below, and between solves), so its held floor is not its.
            state?.selected && !isTracked
            ? pass.heldBoxFloor
            : 0,
    );
    const bracketAlpha =
      (pass.allGlyphs && isTracked ? 1 : admissionAlpha) * sonarFactor;
    const admissionBand = bracketAlphaBand(admissionAlpha, BRACKET_ALPHA_STEPS);
    const isOrbitalSat = obj.type === 'SAT';
    if (isOrbitalSat) {
      _orbitalArgs[0] = sx;
      _orbitalArgs[1] = sy;
      _orbitalArgs[2] = Math.max(5.5, Math.min(halfW, halfH) * 0.65);
      _recordOrbitalScreen();
    }

    if (obj.skipLabel) {
      const key = _detectionKeyForObj(obj, layerId, sourceId);
      markRelease(key, 'stale', 'layer-withdrew-label');
      _labelArbiter.remove(key);
      if (_paintedCallouts.has(key)) {
        recordRelease(
          key,
          'stale',
          _priorLabelKeys.has(key) ? 'selection' : 'paint',
        );
        _priorLabelKeys.delete(key);
      }
      _paintedCallouts.delete(key);
    }
    if (isTracked) {
      // Retire any ambient box/callout owned by this contact before it became
      // protected so selecting a moving contact never leaves a duplicate fade.
      if (state) {
        state.seenStamp = _paintFrameStamp;
        state.selected = false;
        state.exitStartedAt = Number.NEGATIVE_INFINITY;
        state.lostAt = Number.NEGATIVE_INFINITY;
        state.cooldownUntil = 0;
        state.paintedStamp = 0;
      }
      // Painted with the rest (`_paintDetectionRows`); the solve counts it
      // here, as the label budget leaves room for it.
      if (bracketAlphaBand(bracketAlpha, BRACKET_ALPHA_STEPS) > 0) {
        protectedPainted++;
        _recordProtectedIcon(sx, sy, halfW, halfH, layerId, sourceId);
      }
      const base =
        _pushProtectedRow(obj, layerId, sourceId, color, bracketShape) *
        PAINT_ROW_STRIDE;
      _paintRowNum[base + ROW_SX] = sx;
      _paintRowNum[base + ROW_SY] = sy;
      _paintRowNum[base + ROW_HW] = halfW;
      _paintRowNum[base + ROW_HH] = halfH;
      _paintRowNum[base + ROW_A] = bracketAlpha;
      continue;
    }

    // Deep-space satellite handoff (15–25 Mm): ambient non-satellite surface
    // contacts yield smoothly to satellites so GEO space views stay clean.
    const isSurfaceInDeepSpace =
      pass.surfaceFactor < 0.999 &&
      _rowAmbientSurface(
        pass.spotlightActive,
        type,
        isTracked,
        layerId,
        sourceId,
        cols,
        slot,
      );
    const surfaceAtten = isSurfaceInDeepSpace ? pass.surfaceFactor : 1;
    if (pass.suppressAmbientSurface && isSurfaceInDeepSpace) {
      if (state) _retireBoxState(state);
      continue;
    }

    // Drawn after the solve (`_paintGlyphRow`), by the box and label it
    // left, as the next frame draws it.
    if (pass.allGlyphs) {
      const glyphRow = _pushGlyphRow(
        obj,
        null,
        layerId,
        sourceId,
        color,
        bracketShape,
        false,
      );
      _paintRowFlags[glyphRow] = ROW_FLAG_SOLVED;
      const base = glyphRow * PAINT_ROW_STRIDE;
      _paintRowNum[base + ROW_SX] = sx;
      _paintRowNum[base + ROW_SY] = sy;
      _paintRowNum[base + ROW_HW] = halfW;
      _paintRowNum[base + ROW_HH] = halfH;
      _paintRowNum[base + ROW_A] = sonarFactor;
      _paintRowNum[base + ROW_B] = apertureAlpha;
      _paintRowNum[base + ROW_C] = surfaceAtten;
    }
    if (obj.pipLod === true) continue;

    // Demand and cohort admission depend only on admissionAlpha (never sonarFactor),
    // counting contacts with paintable alpha >= 1/32.
    if (admissionBand === 0) {
      // A current anchor below the paint threshold is known invisible.
      // The lost-contact fade would replay its previous, brighter sample.
      if (state) _retireBoxState(state);
      if (!pass.allGlyphs) pass.bracketOpacityCounts.hidden++;
      continue;
    }
    // Never admit ambient contacts whose anchor sits behind solid UI chrome
    // (e.g. an open Visual/Data Layers drawer), so no tether peeks out from
    // behind a panel to a hidden target.
    _anchorArgs[0] = sx;
    _anchorArgs[1] = sy;
    if (_anchorBehindUi(pass.calloutOcclusionRects, state, obj.position)) {
      if (state)
        markRelease(
          _detectionKeyForObj(obj, layerId, sourceId),
          'hidden-at-paint',
          'anchor-under-chrome',
          sx,
          sy,
        );
      continue;
    }
    // In callouts-only mode, reserve slots for contacts eligible for text. A
    // contact that is not (it lost its callsign, say) but has a box stays in
    // the sweep, out of admission, so its box is seen where it is now and
    // painted as between solves.
    const candidate = !(
      pass.calloutsOnly &&
      (obj.skipLabel || (!obj.id && !obj.metric))
    );
    if (!candidate && !state) continue;

    let layerIdx = -1;
    let layerWeight = 1;
    let layerHasSpot = false;
    if (!candidate) {
      // Out of admission: no layer entry, demand or cohort.
      layerHasSpot = pass.spotlightActive && hasLayerSpotlight(layerId);
    } else if (layerId === prevSweepLayerId && prevSweepLayerIdx >= 0) {
      layerIdx = prevSweepLayerIdx;
      layerWeight = prevSweepLayerWeight;
      layerHasSpot = prevSweepHasSpot;
    } else {
      const slot = _layerSlot(layerId);
      if (_layerSolveStamp[slot] !== _layerSweepStamp) {
        // Met first this solve.
        _layerSolveStamp[slot] = _layerSweepStamp;
        layerIdx = _boxLayerCount++;
        _layerSolveIdx[slot] = layerIdx;
        _ensureLayerArrays(_boxLayerCount);
        _boxLayerIds[layerIdx] = layerId;
        layerWeight = layerWeightFor(layerId, pass.altitude, pass.flightSub);
        _boxLayerWeight[layerIdx] = layerWeight;
        // Set where it changed (a number set in a Map is boxed): the label
        // arbiter reads the weights of this solve's layers by id.
        if (_layerWeightsMap.get(layerId) !== layerWeight)
          _layerWeightsMap.set(layerId, layerWeight);
      } else {
        layerIdx = _layerSolveIdx[slot];
        layerWeight = _boxLayerWeight[layerIdx];
      }
      layerHasSpot = pass.spotlightActive && hasLayerSpotlight(layerId);
      prevSweepLayerId = layerId;
      prevSweepLayerIdx = layerIdx;
      prevSweepLayerWeight = layerWeight;
      prevSweepHasSpot = layerHasSpot;
    }
    if (candidate) {
      obj._cohortBand =
        admissionAlpha >= 0.999 ? 8 : Math.floor(admissionAlpha * 8);
      _stampCohortHash(obj, layerId, sourceId);
    }
    const isSpotMatch = _rowSpotlightMatched(
      pass.spotlightActive,
      layerHasSpot,
      layerId,
      sourceId,
      cols,
      slot,
    );
    const sweepColor = _detectionSpotlightColor(isSpotMatch, obj, color);
    if (state) {
      state.seenStamp = _paintFrameStamp;
      state.lastX = obj.position.x;
      state.lastY = obj.position.y;
      state.lastZ = obj.position.z;
      state.lastBaseHalfW = halfW;
      state.lastBaseHalfH = halfH;
      state.lastColor = sweepColor;
      state.lastType = obj.type || '';
      state.lastBracketShape = bracketShape;
      state.lastAdmissionAlpha = admissionAlpha;
      state.lastSonarFactor = sonarFactor;
      _rememberLooks(state, obj, isSpotMatch);
    }

    const idx = sweepCount++;
    _sweepObj[idx] = obj;
    _sweepX[idx] = sx;
    _sweepY[idx] = sy;
    _sweepBaseHalfW[idx] = halfW;
    _sweepBaseHalfH[idx] = halfH;
    _sweepKeyholeAlpha[idx] = keyholeAlpha;
    _sweepApertureAlpha[idx] = apertureAlpha;
    _sweepSonarFactor[idx] = sonarFactor;
    _sweepSonarLabelFactor[idx] = sonarLabelFactor;
    _sweepBand[idx] = admissionBand;
    _sweepBracketShape[idx] = bracketShape;
    _sweepSpotlight[idx] = isSpotMatch ? 1 : 0;
    _sweepColor[idx] = sweepColor;
    _sweepSourceId[idx] = sourceId;
    _sweepLayerId[idx] = layerId;
    _sweepBoxState[idx] = state;
    // -1 out of admission (`_packSolveInput`).
    _sweepLayerIdx[idx] = layerIdx;
    if (!candidate) continue;
    candidateCount++;
    // What the solve input reads of it (`_packSolveInput`), read now.
    const position = obj.position;
    _sweepWX[idx] = position.x;
    _sweepWY[idx] = position.y;
    _sweepWZ[idx] = position.z;
    const selectedLabel = layerSelected !== null && layerSelected.has(sourceId);
    let rowFlags = selectedLabel ? ROW_SELECTED_LABEL : 0;
    if (selectedLabel && !obj.skipLabel) rowFlags |= ROW_HOLDS_LABEL;
    if (
      layerLabels !== undefined &&
      (labelMarks !== null
        ? _markedLabel(labelMarks, slot)
        : layerLabels.has(sourceId))
    )
      rowFlags |= ROW_RENDER_LABEL;
    if (!obj.skipLabel && (obj.id || obj.metric))
      rowFlags |= ROW_LABEL_ELIGIBLE;
    if (obj._labelCellStamp === _labelCellStamp) {
      rowFlags |= ROW_CELL_HELD;
      _sweepCellX[idx] = obj._labelCellX;
      _sweepCellY[idx] = obj._labelCellY;
    }
    _sweepRowFlags[idx] = rowFlags;
    _priorityArgs[0] = layerWeight;
    _sweepPriority[idx] = _semanticPriority(obj, isSpotMatch);
    _sweepHash[idx] = obj._cohortHash;
  }
  if (_boxLayerIds.length !== _boxLayerCount)
    _boxLayerIds.length = _boxLayerCount;
  if (sweepCount > _sweepUsed) _sweepUsed = sweepCount;
  _occlusionProbe.endFrame();
  _surfaceOcclusion.prune();
  if (_occlusionProbe.mode === 'sync' && !_surfaceDepthFallbackReported) {
    _surfaceDepthFallbackReported = true;
    console.info(
      '[detection] No occlusion queries here (WebGL 1); street-vehicle label occlusion reads the frame depth back synchronously, about 8 times a second.',
    );
  }

  pass.contactCount = candidateCount;
  phaseEnd(PHASE_SWEEP);

  const solveStarted = performance.now();
  phaseBegin(PHASE_SOLVE);

  // 2. Box selection and the label cohort (`solveDetection`), over the sweep
  // packed into columns: it decides, and what it writes is applied here.
  _packSolveInput(pass, sweepCount, protectedPainted);
  const out = solveDetection(_solveInput, _solveOutput);
  pass.effectiveBoxBudget = out.effectiveBoxBudget;
  _effectiveBoxBudget = out.effectiveBoxBudget;
  pass.ambientLabelBudget = out.ambientLabelBudget;
  pass.effectiveLabelBudget = out.effectiveLabelBudget;
  _effectiveLabelBudget = out.effectiveLabelBudget;
  _worldBoxLevel = out.worldLevel;
  // The demand the label arbiter reads: this solve's layers, each set where
  // it changed, the others let go.
  for (let l = 0; l < _boxLayerIds.length; l++) {
    const layerId = _boxLayerIds[l];
    const demand = out.layerDemand[l];
    _boxLayerDemand[l] = demand;
    if (_demandByLayer.get(layerId) !== demand)
      _demandByLayer.set(layerId, demand);
    if (out.layerQuotaSet[l]) _prevBoxQuotas.set(layerId, out.layerQuota[l]);
  }
  _dropStaleLayers();
  // Its releases, in the order it made them: a kept incumbent's clears one
  // made earlier in the solve.
  for (let r = 0; r < out.releaseCount; r++) {
    const idx = out.releaseRow[r];
    const obj = _sweepObj[idx];
    if (out.releaseOp[r] === OP_KEEP) {
      if (_releasePaths.size) _releasePaths.delete(obj._detKey);
    } else {
      markRelease(
        _detectionKeyForObj(
          obj,
          _boxLayerIds[_sweepLayerIdx[idx]],
          _sweepSourceId[idx],
        ),
        RELEASE_REASONS[out.releaseReason[r]],
      );
    }
  }
  pass.nextCooldownRetryAt = out.nextCooldownRetryAt;
  const selectedBoxCount = out.selectedCount;
  _boxSelectedIndices = _ensureInt32(_boxSelectedIndices, selectedBoxCount);
  for (let k = 0; k < selectedBoxCount; k++)
    _boxSelectedIndices[k] = out.selected[k];
  const newBoxesAdmitted = out.newBoxesAdmitted;
  const maxNewBoxes = Number.POSITIVE_INFINITY;
  const maxNewLabels = out.maxNewLabels;
  // The label cells it wrote, kept on the contacts for the next solve.
  const lblStamp = ++_labelCellStamp;
  for (let k = 0; k < selectedBoxCount; k++) {
    const idx = out.selected[k];
    if (!out.cellWritten[idx]) continue;
    const obj = _sweepObj[idx];
    obj._labelCellX = out.cellX[idx];
    obj._labelCellY = out.cellY[idx];
    obj._labelCellStamp = lblStamp;
  }

  // 3a. Commit selected BoxStates with interruptible fade start alpha.
  const solveStamp = ++_boxSolveStamp;
  for (let k = 0; k < selectedBoxCount; k++) {
    const idx = _boxSelectedIndices[k];
    const obj = _sweepObj[idx];
    const layerId = _boxLayerIds[_sweepLayerIdx[idx]];
    const srcId = _sweepSourceId[idx];
    let state = _sweepBoxState[idx];
    if (!state) {
      state = _acquireBoxState(layerId, srcId);
      obj._boxState = state;
      _sweepBoxState[idx] = state;
    }
    if (!state.selected) {
      const curA = _boxTemporalAlpha(state, pass.now);
      state.fadeStartAlpha = curA > 0.25 ? curA : 0.25;
      state.selected = true;
      state.selectedAt = pass.now;
      state.enterStartedAt = pass.now;
      state.exitStartedAt = Number.NEGATIVE_INFINITY;
      state.lostAt = Number.NEGATIVE_INFINITY;
      state.cooldownUntil = 0;
    }
    state.seenStamp = _paintFrameStamp;
    state.selectedStamp = solveStamp;
    state.outside = out.outside[idx];
    state.lastX = obj.position.x;
    state.lastY = obj.position.y;
    state.lastZ = obj.position.z;
    state.lastBaseHalfW = _sweepBaseHalfW[idx];
    state.lastBaseHalfH = _sweepBaseHalfH[idx];
    state.lastColor = _sweepColor[idx];
    state.lastType = obj.type || '';
    state.lastBracketShape = _sweepBracketShape[idx];
    state.lastSonarFactor = _sweepSonarFactor[idx];
    _rememberLooks(state, obj, _sweepSpotlight[idx] === 1);
  }

  // 4. Populate visible entity-icon obstacles for 4-corner fanning and build
  // the label cohort strictly from selected box members (T1 ⊂ box set).
  _iconObstacleHash.reset();
  _liveContactObstacleHash.reset();
  _iconRectCount = 0;
  for (let p = 0; p < _protectedIconCount; p++) {
    _obstacleArgs[0] = _protectedIconXs[p];
    _obstacleArgs[1] = _protectedIconYs[p];
    _obstacleArgs[2] = _protectedIconHalfWs[p];
    _obstacleArgs[3] = _protectedIconHalfHs[p];
    _addIconObstacle(_protectedIconLayerIds[p], _protectedIconSourceIds[p]);
  }
  for (let k = 0; k < selectedBoxCount; k++) {
    const idx = _boxSelectedIndices[k];
    _obstacleArgs[0] = _sweepX[idx];
    _obstacleArgs[1] = _sweepY[idx];
    _obstacleArgs[2] = _sweepBaseHalfW[idx];
    _obstacleArgs[3] = _sweepBaseHalfH[idx];
    _addIconObstacle(_boxLayerIds[_sweepLayerIdx[idx]], _sweepSourceId[idx]);
  }
  // Register every visible orbital satellite as an icon obstacle so newly
  // solved lower-altitude aircraft callouts actively fan away from passing
  // satellites in the first place.
  for (let s = 0; s < _orbitalScreenCount; s++) {
    const r = _orbitalScreenR[s] + 4;
    _obstacleArgs[0] = _orbitalScreenX[s];
    _obstacleArgs[1] = _orbitalScreenY[s];
    _obstacleArgs[2] = r;
    _obstacleArgs[3] = r;
    _addIconObstacle('satellites', -1 - s);
  }
  // Also register last paint's group count badges as soft icon obstacles at
  // rest so labels prefer a clear corner away from `BOS 76` / `ORD 42`
  // without ever shifting or evicting a held label during pans.
  if (pass.groupBrackets && _motionState === 'REST') {
    const prevBadges = _bracketGroups.prevBadges;
    const badgeCount = _bracketGroups.prevBadgeCount;
    for (let b = 0; b < badgeCount; b++) {
      const badge = prevBadges[b];
      _obstacleArgs[0] = badge.x + badge.w * 0.5;
      _obstacleArgs[1] = badge.y + badge.h * 0.5;
      _obstacleArgs[2] = badge.w * 0.5;
      _obstacleArgs[3] = badge.h * 0.5;
      _addIconObstacle(GROUP_CLICK_SOURCE, b);
    }
  }
  phaseEnd(PHASE_SOLVE);
  phaseBegin(PHASE_LABELS);
  // The cohort the solve chose, built into label candidates in its order:
  // every incumbent label, then each label cell's winner.
  _cohortLayerCount = 0;
  for (let l = 0; l < _boxLayerCount; l++) _cohortByLayerIdx[l] = 0;
  let solveCandCount = 0;
  pass.totalLabelEligibleDemand = out.totalLabelEligibleDemand;
  for (let c = 0; c < out.cohortCount; c++) {
    const idx = out.cohortRow[c];
    const obj = _sweepObj[idx];
    const layerId = _boxLayerIds[_sweepLayerIdx[idx]];
    const srcId = _sweepSourceId[idx];
    pass.placementBuildCount++;
    _matArgs[MAT_SX] = _sweepX[idx];
    _matArgs[MAT_SY] = _sweepY[idx];
    _matArgs[MAT_HALF_W] = _sweepBaseHalfW[idx];
    _matArgs[MAT_HALF_H] = _sweepBaseHalfH[idx];
    _matArgs[MAT_SONAR] = _sweepSonarLabelFactor[idx];
    _matArgs[MAT_PRIORITY] = _sweepPriority[idx];
    _matArgs[MAT_WIDTH] = pass.width;
    _matArgs[MAT_HEIGHT] = pass.height;
    _matArgs[MAT_SPREAD_RANK] = out.cohortSpreadRank[c];
    _matArgs[MAT_HEADING] = pass.cameraHeadingRad;
    _matArgs[MAT_NOW] = pass.now;
    const cand = _materializeCandidate(
      obj,
      _sweepColor[idx],
      layerId,
      srcId,
      pass.keyhole,
      pass.calloutOcclusionRects,
      pass.occupied,
      pass.camPos,
      c < out.cohortIncumbentCount,
      _iconObstacleHash,
      _sweepSpotlight[idx] === 1,
    );
    if (cand && !_isCurrentCandidate(cand.key)) {
      _addCandidate(cand);
      _solveCandidates[solveCandCount++] = cand;
      const l = _sweepLayerIdx[idx];
      if (_cohortByLayerIdx[l]++ === 0)
        _cohortLayerOrder[_cohortLayerCount++] = l;
    }
  }
  if (_solveCandidates.length !== solveCandCount)
    _solveCandidates.length = solveCandCount;

  // Keep ownership during a moving-corner conflict. Paint checks the actual
  // plate rectangles and waits for clearance before showing the loser again.
  const spotlightChangedNow = _spotlightChanged;
  _spotlightChanged = false;
  // Read only where flights are thinned (`limitsByLayer`), and then it holds
  // these two alone: set where they changed, never cleared.
  if (pass.flightSub > 0) {
    const flightCap = flightCalloutCapFor(
      pass.effectiveLabelBudget,
      pass.flightSub,
    );
    if (_layerLimitsMap.get('flights') !== flightCap)
      _layerLimitsMap.set('flights', flightCap);
    if (_layerLimitsMap.get('local-adsb') !== flightCap)
      _layerLimitsMap.set('local-adsb', flightCap);
  }
  // Its options written into one object kept for every solve (a literal
  // each solve is made anew).
  const options = _labelSolveOptions;
  options.capacity = pass.effectiveLabelBudget;
  options.strategy = _allocationStrategy;
  options.layerWeights = _layerWeightsMap;
  options.limitsByLayer = pass.flightSub > 0 ? _layerLimitsMap : undefined;
  options.demandByLayer = _demandByLayer;
  options.now = pass.now;
  options.preserveIncumbents = !pass.cameraTeleported && !spotlightChangedNow;
  options.freezeCorners = !pass.cameraTeleported && _motionState !== 'REST';
  options.retainAcrossQuotas = pass.allGlyphs;
  options.holdAllIncumbents =
    (!pass.allGlyphs || _orbitalActive) &&
    !pass.cameraTeleported &&
    _motionState !== 'REST';
  options.holdOnMotionConflict =
    !pass.cameraTeleported && _motionState !== 'REST';
  options.maxNewAdmissions = maxNewLabels;
  options.staggerStepMs = pass.isSettle ? MOTION_SETTLE_STAGGER_STEP_MS : 0;
  options.staggerCapMs = pass.isSettle ? MOTION_SETTLE_STAGGER_CAP_MS : 0;
  _labelArbiter.solve(_solveCandidates, options);
  if (
    pass.inSettleRamp &&
    (newBoxesAdmitted >= maxNewBoxes ||
      (_labelArbiter.selectedKeys.size < pass.effectiveLabelBudget &&
        solveCandCount > _labelArbiter.selectedKeys.size))
  ) {
    pass.settleRampPending = true;
  }
  if (pass.cameraTeleported) {
    for (const [key, state] of _labelArbiter.states) {
      if (!state.selected) {
        _labelArbiter.states.delete(key);
        _labelArbiter._stateListDirty = true;
      }
    }
  }
  if (
    _labelArbiter.selectedKeys.size <
      Math.floor(pass.effectiveLabelBudget * 0.9) &&
    Number.isFinite(_labelArbiter.nextCooldownRetryAt) &&
    _labelArbiter.nextCooldownRetryAt < pass.nextCooldownRetryAt
  ) {
    pass.nextCooldownRetryAt = _labelArbiter.nextCooldownRetryAt;
  }
  phaseEnd(PHASE_LABELS);
  pass.solveMs = performance.now() - solveStarted;
  _lastLabelSolve[0] = pass.now;
  _labelSolveDirty = false;
  _solveSnapshot.altitude = pass.altitude;
  _solveSnapshot.cohortCount = solveCandCount;
  _lastSolveSnapshot = _solveSnapshot;
  pass.didSolve = true;

  // Refresh live render identities right after solve so T1 vs T2 brackets match.
  _liveIdentityOptions.now = pass.now;
  _labelArbiter.liveIdentities(_liveIdentityOptions, _renderIdentities);
  _pruneCandidateCache();

  // 3b. Commit exited/lost BoxStates with interruptible fade-out alpha.
  const activeBoxes = _refreshBoxActiveList();
  for (let i = 0; i < activeBoxes.length; i++) {
    const state = activeBoxes[i];
    if (!state.selected || state.selectedStamp === solveStamp) continue;
    if (pass.cameraTeleported && state.seenStamp !== _paintFrameStamp) {
      _retireBoxState(state);
      continue;
    }
    state.fadeStartAlpha = _boxTemporalAlpha(state, pass.now);
    state.selected = false;
    if (state.seenStamp !== _paintFrameStamp) {
      state.lostAt = pass.now;
      state.exitStartedAt = pass.now;
      state.cooldownUntil = 0;
    } else {
      state.lostAt = Number.NEGATIVE_INFINITY;
      state.exitStartedAt = pass.now;
      state.cooldownUntil = pass.now + BOX_FADE_OUT_MS + BOX_COOLDOWN_MS;
    }
  }
  _recycleExpiredBoxStates(pass.now);

  // Every box's admission alpha as the frames between solves work it out
  // from what this solve left, kept whether or not its box is painted (it is
  // not when every glyph is drawn): a box lost later is replayed with it.
  for (let i = 0; i < sweepCount; i++) {
    const state = _sweepBoxState[i];
    if (state) state.lastAdmissionAlpha = _solvedAdmissionAlpha(pass, i, state);
  }

  // What the paint of solved boxes reads (`_paintSolvedBoxes`).
  pass.sweepCount = sweepCount;
}

/**
 * A solve frame's boxes, painted after its solve and its glyphs, held and
 * fading, by the rules of the frames between solves (`_paintSolvedBox`), in
 * the sweep's order (a path map draws its colours in a fixed order whatever
 * order they are added in, see `_paintBracketMap`). Every box held after
 * the solve was admitted by it, so it has a state in the sweep.
 * @param {OverlayPass} pass
 */
function _paintSolvedBoxes(pass) {
  const sweepCount = pass.sweepCount;
  for (let i = 0; i < sweepCount; i++) {
    const state = _sweepBoxState[i];
    // A state let go by the solve has no box to paint, as between solves.
    if (state?.active) _paintSolvedBox(pass, i, state);
  }
}

/** Whether sweep entry `idx`'s label renders after this solve. */
function _solvedLabelRenders(obj, layerId, idx) {
  return (
    !obj.skipLabel &&
    (_renderIdentities.get(layerId)?.has(_sweepSourceId[idx]) || false)
  );
}

/**
 * The admission alpha the frames between solves give sweep entry `idx`
 * after this solve: its aperture alpha, raised to the callout floor while
 * its label renders, else to the held-box floor while its box is held.
 * @param {OverlayPass} pass
 */
function _solvedAdmissionAlpha(pass, idx, state) {
  const obj = _sweepObj[idx];
  const layerId = _sweepLayerId[idx];
  return Math.max(
    _sweepApertureAlpha[idx],
    pass.floorsSuspended
      ? 0
      : _solvedLabelRenders(obj, layerId, idx)
        ? CALLOUT_BRACKET_FLOOR
        : state?.selected
          ? pass.heldBoxFloor
          : 0,
  );
}

/**
 * Paint the box of sweep entry `idx` on a solve frame, held or fading, as a
 * frame between solves would (`_paintAmbientBox`): its label and its box as
 * this solve left them, so its admission alpha is the one the next frame
 * paints with, not the one the sweep admitted it by before the solve.
 * @param {OverlayPass} pass
 */
function _paintSolvedBox(pass, idx, state) {
  const obj = _sweepObj[idx];
  const layerId = _sweepLayerId[idx];
  const liveForRender = _solvedLabelRenders(obj, layerId, idx);
  const tempAlpha = state ? _boxTemporalAlpha(state, pass.now) : 1;
  if (tempAlpha <= 0) return;
  if (pass.calloutsOnly && !liveForRender) return;
  _boxPaintArgs[BOX_SX] = _sweepX[idx];
  _boxPaintArgs[BOX_SY] = _sweepY[idx];
  _boxPaintArgs[BOX_HW] = _sweepBaseHalfW[idx];
  _boxPaintArgs[BOX_HH] = _sweepBaseHalfH[idx];
  _boxPaintArgs[BOX_ADMISSION] = state
    ? state.lastAdmissionAlpha
    : _solvedAdmissionAlpha(pass, idx, state);
  _boxPaintArgs[BOX_SONAR] = _sweepSonarFactor[idx];
  _boxPaintArgs[BOX_TEMPORAL] = tempAlpha;
  _paintAmbientBox(
    pass,
    obj,
    state,
    layerId,
    _sweepColor[idx],
    _sweepBracketShape[idx],
    _sweepSpotlight[idx] === 1,
    liveForRender,
  );
}
