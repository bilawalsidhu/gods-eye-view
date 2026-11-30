import { governorRequestRender } from '../renderGovernor.js';
import {
  DETECTION_ENABLE_FADE_MS,
  countAnimatingRenderEntries,
  detectionNeedsFollowUpFrame,
  detectionPaintSkipDecision,
  scanlineOffsetPx,
} from './detectionRenderDemand.js';
import {
  acquireAlpha,
  appendCornerBracket,
  appendSnappedHalfBracket,
  appendTransitBracket,
  mixColorTowardWhite,
  paintDetectionBracket,
  resolveTier,
  measureTrackLabel,
  nearFarScale,
  rectIntersectsAny,
} from './detectionDraw.js';
import {
  getKeyholeFadeTuning,
  keyholeLabelAlphaFromGeometry,
} from '../celestialRing.js';
import {
  getQueuedOverlayEntryAlpha,
  registerWorldOverlayPaintLane,
  setOverlayTheme,
  setProtectedBracketLookup,
} from '../overlays/worldOverlay.js';
import {
  DETECTION_STYLE,
  DETECTION_THEME_MAP,
  SKY_PLATE_SCALE,
} from '../overlays/worldOverlayTokens.js';
import { skyBackdropFactor } from './iconOrientation.js';
import { paintDetectionCallout } from '../overlays/worldOverlayDraw.js';
import {
  allocateLayerQuotasInto,
  LabelArbiter,
  SpatialHash,
} from './labelArbiter.js';
import { stableIdentityHash } from './detectionCohort.js';
import { iconNearFarScale } from './iconTrueSize.js';
import {
  worldCellKey,
  worldLevelForResolution,
  WorldCellTable,
} from './worldHierarchy.js';
import {
  hasLayerSpotlight,
  isSpotlightActive,
  isSpotlightMatch,
  subscribeSpotlight,
} from './spotlight.js';
import {
  ALLOCATION_ELASTIC,
  ALLOCATION_WEIGHTED,
  BRACKET_ALPHA_STEPS,
  boxBudgetFor,
  bracketAlphaBand,
  canonicalizeDensity,
  defaultDensityForProfile,
  detectionBracketAlpha,
  detectionHorizontalSector,
  labelBudgetFor,
  layerWeightFor,
  normalizeAllocationStrategy,
  profileForDensity,
  viewRegimeFor,
  viewportAreaFactor,
  viewScaleForAltitude,
} from './detectionPolicy.js';
import { detectionBracketOpacity } from './detectionPresentation.js';
import { SurfaceOcclusion } from './detectionOcclusion.js';
import { rendererOf } from '../render/rendererOf.js';
import {
  createCyberSonarSampler,
  cyberSonarFrameDelay,
  isCyberContactSonarActive as isCyberSonarActive,
  isCyberContactThemeActive as isCyberMapThemeActive,
} from '../cyberSonar.js';
import {
  awarenessEchoActive,
  awarenessEchoBracket,
  awarenessEchoColor,
  getAwarenessEchoField,
} from '../awarenessEcho.js';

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
const BOX_MIN_LIFETIME_MS = 2000;
const BOX_COOLDOWN_MS = 1200;
/** Blocked / soft-yield callout ease duration (ms). */
const BLOCKED_CALLOUT_FADE_MS = 140;
/** Camera motion damping constants with explicit enter/exit hysteresis. */
const MOTION_EMA_TAU_MS = 90;
const MOTION_MOVING_ENTER_PX_S = 12;
const MOTION_MOVING_EXIT_PX_S = 4;
const MOTION_REST_SETTLE_MS = 220;
const MOTION_FAST_ENTER_PX_S = 750;
const MOTION_FAST_EXIT_PX_S = 450;
const MOTION_TWIRL_FREEZE_PX_S = 180;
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
const MOTION_SHRINK_FACTOR = 0.88;
const STOP_ADMISSION_MULT = Object.freeze({
  0: 0.5,
  25: 0.5,
  50: 0.75,
  75: 1,
  100: 1.5,
});
/** 4-bit reversal table for centre-out angular spreading (0°, 180°, 90°, 270°, …). */
const BITREV4 = Object.freeze([
  0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15,
]);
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
/** @type {Set<object>} Layer modules ever reconciled via a manager Map snapshot */
const _everManagedMods = new Set();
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
let _calloutLane = null;
const _ambientBracketPaths = new Map();
const _ambientOrbitalPaths = new Map();
const _protectedBracketPaths = new Map();
const _bandArrayPool = [];
let _bracketPresentationAlpha = 1;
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
function _recordOrbitalScreen(sx, sy, r) {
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

/** Smooth per-callout soft-yield alpha state (motion graze & passing satellite dimming). */
const _softYieldState = new Map();
let _lastPaintNowMs = 0;
function _advanceSoftYieldAlpha(key, targetAlpha, nowMs) {
  let st = _softYieldState.get(key);
  if (!st) {
    if (targetAlpha >= 0.999) return 1;
    st = { alpha: 1, lastMs: nowMs };
    _softYieldState.set(key, st);
  }
  const dt = Math.max(0, Math.min(100, nowMs - st.lastMs));
  st.lastMs = nowMs;
  const step = dt / BLOCKED_CALLOUT_FADE_MS;
  if (st.alpha < targetAlpha) {
    st.alpha = Math.min(targetAlpha, st.alpha + step);
  } else if (st.alpha > targetAlpha) {
    st.alpha = Math.max(targetAlpha, st.alpha - step);
  }
  if (targetAlpha >= 0.999 && st.alpha >= 0.999) {
    _softYieldState.delete(key);
    return 1;
  }
  return st.alpha;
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
/**
 * Callouts solved by the sensor lane this frame, replayed by the callout lane.
 * The array and its rows are POOLED — `_calloutCount` is the live length — so a
 * dense field costs no per-frame allocation. Retaining the previous frame's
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
/** The paint's candidates, refilled by `_collectDetectableObjects`. */
const _collected = [];
/** What each paint asks the layers for, kept rather than made per layer. */
const _cappedQuery = { mode: '', maxCount: LAYER_CANDIDATE_CAP, seed: 0 };
const _uncappedQuery = {
  mode: '',
  maxCount: Number.POSITIVE_INFINITY,
  seed: 0,
};
/** Per-paint containers, emptied and refilled rather than made per paint. */
const _selectedIdentities = new Map();
const _renderIdentities = new Map();
const _candidateMap = new Map();
const _candidateCache = new Map();
const _candidateFreeList = [];
const _renderEntries = [];
const _bracketOpacityCounts = { full: 0, partial: 0, hidden: 0 };
const _aircraftBracketSectors = { left: 0, front: 0, right: 0 };
/** Pooled BoxState registry: Map<layerId, Map<sourceId, BoxState>> + free list. */
const _boxStatesByLayer = new Map();
const _boxStatePool = [];
const _boxActiveList = [];
let _boxActiveDirty = true;
let _paintFrameStamp = 0;
let _boxSolveStamp = 0;
/** Per-frame blocked-callout fade timestamps (`Map<key, blockedSinceMs>`). */
const _blockedCalloutSince = new Map();
/** Pooled scratch rect for paint-time callout occlusion & collision checks. */
const _paintCheckRect = { x: 0, y: 0, w: 0, h: 0 };
/** Pooled entity-icon spatial hash for 4-corner fanning & icon avoidance. */
const _iconObstacleHash = new SpatialHash(64);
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
let _worldBoxLevel = -1;
const _prevBoxQuotas = new Map();

/** Pooled sweep & world-hierarchy buffers for solve ticks (Float64 coords match non-solve precision). */
const _sweepObj = [];
let _sweepX = new Float64Array(256);
let _sweepY = new Float64Array(256);
let _sweepBaseHalfW = new Float64Array(256);
let _sweepBaseHalfH = new Float64Array(256);
let _sweepKeyholeAlpha = new Float32Array(256);
let _sweepAdmissionAlpha = new Float32Array(256);
let _sweepSonarFactor = new Float32Array(256);
let _sweepSonarLabelFactor = new Float32Array(256);
let _sweepBand = new Uint8Array(256);
let _sweepOutside = new Uint8Array(256);
let _sweepPriority = new Int16Array(256);
let _sweepHash = new Uint32Array(256);
let _sweepLayerIdx = new Int16Array(256);
let _sweepCellId = new Int32Array(256);
let _sweepBracketShape = new Uint8Array(256);
let _sweepStratum = new Uint8Array(256);
let _sweepSpotlight = new Uint8Array(256);
let _sweepRankStamp = new Int32Array(256);
let _sweepNextInLayer = new Int32Array(256);
let _boxLayerHead = new Int32Array(16);
let _rankListStamp = 0;
let _unsubscribeSpotlight = null;
let _spotlightChanged = false;
const _sweepColor = [];
const _sweepSourceId = [];
const _sweepBoxState = [];
const _layerWeightsMap = new Map();
const _demandByLayer = new Map();
const _boxQuotas = new Map();
const _boxQuotaWeighted = [];
const _boxQuotaPriority = [];
const _boxQuotaRemainders = [];
const _boxLayerIds = [];
const _boxLayerIdxById = new Map();
const _boxLayerWorldTables = [];
const _boxLayerRankOrder = [];
/** Pooled flat 2D spatial grid for physical bracket-rect clearance (zero Map lookups / GC). */
const BOX_CLR_CELL_PX = 48;
let _boxClrCellGen = new Int32Array(1024);
let _boxClrCellHead = new Int32Array(1024);
let _boxClrStamp = 0;
let _boxClrMinX = new Float64Array(512);
let _boxClrMaxX = new Float64Array(512);
let _boxClrMinY = new Float64Array(512);
let _boxClrMaxY = new Float64Array(512);
let _boxClrCount = 0;
let _boxClrNodeBox = new Int32Array(2048);
let _boxClrNodeNext = new Int32Array(2048);
let _boxClrNodeCount = 0;
let _boxClrCols = 1;
let _boxClrRows = 1;
let _boxLayerDemand = new Int32Array(16);
let _incumbentKeyFlags = new Uint8Array(512);
const _boxLayerGrids = [];
let _boxLayerTargets = new Int32Array(16);
let _boxLayerAccepted = new Int32Array(16);
let _boxLayerCursors = new Int32Array(16);
let _boxLayerWeights = new Float64Array(16);
let _boxLayerExhausted = new Uint8Array(16);
let _boxOccGen = new Int32Array(2048);
let _boxOccX = new Float32Array(2048);
let _boxOccY = new Float32Array(2048);
let _boxOccStamp = 0;
let _boxIncumbents = new Int32Array(512);
let _boxOverQuotaIncumbents = new Int32Array(512);
let _boxSelectedIndices = new Int32Array(512);
let _boxStateGeneration = 1;
let _cooldownRetryTimer = null;
let _cooldownRetryAt = Number.POSITIVE_INFINITY;
let _labelCellGen = new Int32Array(2048);
let _labelCellWinner = new Int32Array(2048);
let _labelCellUsed = new Int32Array(2048);
let _labelCellStamp = 0;
const _solveCandidates = [];
const _boxesByLayerCounts = new Map();
const _cohortByLayerCounts = new Map();

let _surfaceDepthFallbackReported = false;
let _lastLabelSolveAt = 0;
let _labelSolveDirty = true;
let _lastDiagnostics = null;
let _lastSolveSnapshot = {
  demandByLayer: {},
  cohortByLayer: {},
  cohortCount: 0,
};
let _hostLayoutRevision = -1;
/** @type {boolean} Whether overlay rendering is temporarily suspended */
let _suspended = false;
/** @type {string} Human-readable reason the overlay is suspended */
let _suspendReason = '';
/** @type {number} Timestamp (ms) detection last activated — drives the fade-in ramp. */
let _enableTime = 0;
/** @type {number} Cached monospace glyph advance width (px); measured once on first draw. */
let _charWidth = 0;
/** @type {boolean} Whether Cockpit view currently owns the viewport. */
let _cockpitActive = false;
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
  const growI32 = (old) => {
    const next = new Int32Array(cap);
    next.set(old);
    return next;
  };
  const growU32 = (old) => {
    const next = new Uint32Array(cap);
    next.set(old);
    return next;
  };
  _sweepX = growF64(_sweepX);
  _sweepY = growF64(_sweepY);
  _sweepBaseHalfW = growF64(_sweepBaseHalfW);
  _sweepBaseHalfH = growF64(_sweepBaseHalfH);
  _sweepKeyholeAlpha = growF32(_sweepKeyholeAlpha);
  _sweepAdmissionAlpha = growF32(_sweepAdmissionAlpha);
  _sweepSonarFactor = growF32(_sweepSonarFactor);
  _sweepSonarLabelFactor = growF32(_sweepSonarLabelFactor);
  _sweepBand = growU8(_sweepBand);
  _sweepOutside = growU8(_sweepOutside);
  _sweepBracketShape = growU8(_sweepBracketShape);
  _sweepStratum = growU8(_sweepStratum);
  _sweepSpotlight = growU8(_sweepSpotlight);
  _sweepPriority = growI16(_sweepPriority);
  _sweepLayerIdx = growI16(_sweepLayerIdx);
  _sweepCellId = growI32(_sweepCellId);
  _sweepRankStamp = growI32(_sweepRankStamp);
  _sweepNextInLayer = growI32(_sweepNextInLayer);
  _sweepHash = growU32(_sweepHash);
}

function _ensureInt32(arr, needed) {
  if (arr.length >= needed) return arr;
  let cap = Math.max(256, arr.length);
  while (cap < needed) cap *= 2;
  const next = new Int32Array(cap);
  next.set(arr);
  return next;
}

function _ensureGridCapacity(cellCount) {
  if (_boxOccGen.length < cellCount) {
    let cap = Math.max(2048, _boxOccGen.length);
    while (cap < cellCount) cap *= 2;
    _boxOccGen = new Int32Array(cap);
    _boxOccX = new Float32Array(cap);
    _boxOccY = new Float32Array(cap);
  }
}

function _ensureLabelCellCapacity(cellCount) {
  if (_labelCellGen.length < cellCount) {
    let cap = Math.max(2048, _labelCellGen.length);
    while (cap < cellCount) cap *= 2;
    _labelCellGen = new Int32Array(cap);
    _labelCellWinner = new Int32Array(cap);
    _labelCellUsed = new Int32Array(cap);
  }
}

function _ensureBoxLayerBuffers(count) {
  if (_boxLayerTargets.length < count) {
    let cap = Math.max(16, _boxLayerTargets.length);
    while (cap < count) cap *= 2;
    _boxLayerTargets = new Int32Array(cap);
    _boxLayerAccepted = new Int32Array(cap);
    _boxLayerCursors = new Int32Array(cap);
    _boxLayerWeights = new Float64Array(cap);
    _boxLayerExhausted = new Uint8Array(cap);
    _boxLayerHead = new Int32Array(cap);
    _boxLayerDemand = new Int32Array(cap);
  }
}

function _resetBoxClearanceGrid(width, height) {
  _boxClrCols = Math.max(1, Math.ceil(width / BOX_CLR_CELL_PX));
  _boxClrRows = Math.max(1, Math.ceil(height / BOX_CLR_CELL_PX));
  const cells = _boxClrCols * _boxClrRows;
  if (_boxClrCellGen.length < cells) {
    let cap = Math.max(1024, _boxClrCellGen.length);
    while (cap < cells) cap *= 2;
    _boxClrCellGen = new Int32Array(cap);
    _boxClrCellHead = new Int32Array(cap);
    _boxClrStamp = 0;
  }
  _boxClrStamp++;
  if (_boxClrStamp >= 0x7ffffff0) {
    _boxClrCellGen.fill(0);
    _boxClrStamp = 1;
  }
  _boxClrCount = 0;
  _boxClrNodeCount = 0;
}

function _boxClrIsClear(idx, pad) {
  const sx = _sweepX[idx];
  const sy = _sweepY[idx];
  const hw = _sweepBaseHalfW[idx];
  const hh = _sweepBaseHalfH[idx];
  const minX = sx - hw - pad;
  const maxX = sx + hw + pad;
  const minY = sy - hh - pad;
  const maxY = sy + hh + pad;
  const cols = _boxClrCols;
  const rows = _boxClrRows;
  let c0 = Math.floor(minX / BOX_CLR_CELL_PX);
  let c1 = Math.floor(maxX / BOX_CLR_CELL_PX);
  let r0 = Math.floor(minY / BOX_CLR_CELL_PX);
  let r1 = Math.floor(maxY / BOX_CLR_CELL_PX);
  if (c0 < 0) c0 = 0;
  else if (c0 >= cols) c0 = cols - 1;
  if (c1 < 0) c1 = 0;
  else if (c1 >= cols) c1 = cols - 1;
  if (r0 < 0) r0 = 0;
  else if (r0 >= rows) r0 = rows - 1;
  if (r1 < 0) r1 = 0;
  else if (r1 >= rows) r1 = rows - 1;
  const stamp = _boxClrStamp;
  for (let r = r0; r <= r1; r++) {
    const rowBase = r * cols;
    for (let c = c0; c <= c1; c++) {
      const cell = rowBase + c;
      if (_boxClrCellGen[cell] !== stamp) continue;
      for (
        let node = _boxClrCellHead[cell];
        node >= 0;
        node = _boxClrNodeNext[node]
      ) {
        const b = _boxClrNodeBox[node];
        if (
          minX < _boxClrMaxX[b] &&
          maxX > _boxClrMinX[b] &&
          minY < _boxClrMaxY[b] &&
          maxY > _boxClrMinY[b]
        ) {
          return false;
        }
      }
    }
  }
  return true;
}

function _boxClrAdd(idx) {
  const b = _boxClrCount++;
  if (_boxClrMinX.length < _boxClrCount) {
    const cap = _boxClrMinX.length * 2;
    const grow = (old) => {
      const next = new Float64Array(cap);
      next.set(old);
      return next;
    };
    _boxClrMinX = grow(_boxClrMinX);
    _boxClrMaxX = grow(_boxClrMaxX);
    _boxClrMinY = grow(_boxClrMinY);
    _boxClrMaxY = grow(_boxClrMaxY);
  }
  const sx = _sweepX[idx];
  const sy = _sweepY[idx];
  const hw = _sweepBaseHalfW[idx];
  const hh = _sweepBaseHalfH[idx];
  const minX = sx - hw;
  const maxX = sx + hw;
  const minY = sy - hh;
  const maxY = sy + hh;
  _boxClrMinX[b] = minX;
  _boxClrMaxX[b] = maxX;
  _boxClrMinY[b] = minY;
  _boxClrMaxY[b] = maxY;
  const cols = _boxClrCols;
  const rows = _boxClrRows;
  let c0 = Math.floor(minX / BOX_CLR_CELL_PX);
  let c1 = Math.floor(maxX / BOX_CLR_CELL_PX);
  let r0 = Math.floor(minY / BOX_CLR_CELL_PX);
  let r1 = Math.floor(maxY / BOX_CLR_CELL_PX);
  if (c0 < 0) c0 = 0;
  else if (c0 >= cols) c0 = cols - 1;
  if (c1 < 0) c1 = 0;
  else if (c1 >= cols) c1 = cols - 1;
  if (r0 < 0) r0 = 0;
  else if (r0 >= rows) r0 = rows - 1;
  if (r1 < 0) r1 = 0;
  else if (r1 >= rows) r1 = rows - 1;
  const stamp = _boxClrStamp;
  for (let r = r0; r <= r1; r++) {
    const rowBase = r * cols;
    for (let c = c0; c <= c1; c++) {
      const cell = rowBase + c;
      const node = _boxClrNodeCount++;
      if (_boxClrNodeBox.length < _boxClrNodeCount) {
        const cap = _boxClrNodeBox.length * 2;
        const nb = new Int32Array(cap);
        const nn = new Int32Array(cap);
        nb.set(_boxClrNodeBox);
        nn.set(_boxClrNodeNext);
        _boxClrNodeBox = nb;
        _boxClrNodeNext = nn;
      }
      _boxClrNodeBox[node] = b;
      if (_boxClrCellGen[cell] !== stamp) {
        _boxClrCellGen[cell] = stamp;
        _boxClrNodeNext[node] = -1;
      } else {
        _boxClrNodeNext[node] = _boxClrCellHead[cell];
      }
      _boxClrCellHead[cell] = node;
    }
  }
}

function _getOrCreateLayerGrid(index, cellCount) {
  let grid = _boxLayerGrids[index];
  if (!grid) {
    const cap = Math.max(2048, cellCount);
    grid = {
      gen: 0,
      cellGen: new Int32Array(cap),
      cellWinner: new Int32Array(cap),
      usedCells: new Int32Array(cap),
      usedCount: 0,
    };
    _boxLayerGrids[index] = grid;
  } else if (grid.cellGen.length < cellCount) {
    let cap = grid.cellGen.length;
    while (cap < cellCount) cap *= 2;
    grid.cellGen = new Int32Array(cap);
    grid.cellWinner = new Int32Array(cap);
    grid.usedCells = new Int32Array(cap);
    grid.gen = 0;
  }
  grid.gen++;
  grid.usedCount = 0;
  return grid;
}

function _getOrCreateLayerWorldTable(index) {
  let table = _boxLayerWorldTables[index];
  if (!table) {
    table = new WorldCellTable(256);
    _boxLayerWorldTables[index] = table;
  } else {
    table.reset();
  }
  return table;
}

function _getOrCreateLayerRankList(index) {
  let list = _boxLayerRankOrder[index];
  if (!list) {
    list = { indices: new Int32Array(256), count: 0 };
    _boxLayerRankOrder[index] = list;
  } else {
    list.count = 0;
  }
  return list;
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
  _blockedCalloutSince.clear();
  _softYieldState.clear();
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
  _sweepObj.length = 0;
  _sweepColor.length = 0;
  _sweepSourceId.length = 0;
  _sweepBoxState.length = 0;
  _solveCandidates.length = 0;
}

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
 */
export function initDetection(viewer, layers, onModeChange) {
  if (_cockpitModeListener && typeof window !== 'undefined') {
    window.removeEventListener(
      'gev:cockpit-mode-changed',
      _cockpitModeListener,
    );
  }
  _hostLane?.unregister?.();
  _calloutLane?.unregister?.();
  _initLayers = Array.isArray(layers) ? layers.slice() : [];
  _rebuildActiveLayers();
  _onModeChange = onModeChange;
  _useOcclusionProbe(viewer);
  _debugBanner = detectionDebugRequested(
    typeof window !== 'undefined' ? window.location?.search : '',
  );
  _hostLayoutRevision = -1;
  _releaseBandMap(_ambientBracketPaths);
  _releaseBandMap(_ambientOrbitalPaths);
  _releaseBandMap(_protectedBracketPaths);
  _calloutCount = 0;
  _resetMotionState();
  _clearBoxStates();
  _hostLane = registerWorldOverlayPaintLane('detection', _paintDetectionLane, {
    id: 'detection',
    active: _mode !== MODE_OFF && !_suspended,
    target: 'detection',
    shouldPaint: _shouldPaintDetectionLane,
  });
  // Registered AFTER the sensor lane so it replays the callouts that lane just
  // solved. Both sit in the 'detection' lane — the host's bottom slot — so
  // callouts still paint under every ordinary overlay card and under the
  // tracked readout, exactly where they sat before.
  _calloutLane = registerWorldOverlayPaintLane('detection', _paintCalloutLane, {
    id: 'detection-callouts',
    active: _mode !== MODE_OFF && !_suspended,
    target: 'shared',
  });
  _hostSurface = _hostLane.surface;
  _cockpitModeListener = (event) => {
    _cockpitActive = event?.detail?.active === true;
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

  setProtectedBracketLookup(lookupDetectionBracketForEntity);
  setDetectionStyle('normal');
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
    getDetectableObjects: (opts) => mod.getDetectableObjects(opts),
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
      if (!mod || typeof mod.getDetectableObjects !== 'function') continue;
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
    if (changed) {
      _labelSolveDirty = true;
      _hostLane?.requestPaint();
    }
    return added;
  }

  let added = 0;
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
    if (!mod || typeof mod.getDetectableObjects !== 'function') continue;
    const resolvedId = explicitId || mod.id;
    let matchedIndex = -1;
    let sameMod = false;
    for (let i = 0; i < _managedLayers.length; i++) {
      const existing = _managedLayers[i];
      const existingMod = existing._module ?? existing;
      if (existingMod === mod) {
        sameMod = true;
        break;
      }
      if (resolvedId && existing.id === resolvedId) {
        matchedIndex = i;
        break;
      }
    }
    if (sameMod) continue;
    if (matchedIndex < 0) {
      let inInit = false;
      for (let i = 0; i < _initLayers.length; i++) {
        const existing = _initLayers[i];
        if ((existing?._module ?? existing) === mod) {
          inInit = true;
          break;
        }
      }
      if (inInit && !record) continue;
    }
    const entry = _makeDetectionLayerEntry(mod, resolvedId, record);
    if (matchedIndex >= 0) {
      _managedLayers[matchedIndex] = entry;
    } else {
      _managedLayers.push(entry);
    }
    added++;
  }
  if (added > 0) {
    _rebuildActiveLayers();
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
  _collected.length = 0;
  _candidateMap.clear();
  _renderEntries.length = 0;
  _selectedIdentities.clear();
  _renderIdentities.clear();
  _iconObstacleHash.clear();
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
    const nextX = new Float32Array(cap);
    const nextY = new Float32Array(cap);
    const nextW = new Float32Array(cap);
    const nextH = new Float32Array(cap);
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

function _addIconObstacle(sx, sy, halfW, halfH, layerId, sourceId) {
  const hw = halfW < 11 ? halfW : 11;
  const hh = halfH < 9 ? halfH : 9;
  const idx = _iconRectCount++;
  let rect = _iconRectPool[idx];
  if (!rect) {
    rect = { x: 0, y: 0, w: 0, h: 0 };
    _iconRectPool[idx] = rect;
  }
  rect.x = sx - hw;
  rect.y = sy - hh;
  rect.w = hw * 2;
  rect.h = hh * 2;
  _iconObstacleHash.addTagged(rect, layerId, sourceId);
}

/** Release the host lane and all retained detection runtime state. */
export function destroyDetection() {
  _clearCyberSonarRenderTimer();
  setProtectedBracketLookup(null);
  if (_unsubscribeSpotlight) {
    _unsubscribeSpotlight();
    _unsubscribeSpotlight = null;
  }
  if (_cockpitModeListener && typeof window !== 'undefined') {
    window.removeEventListener(
      'gev:cockpit-mode-changed',
      _cockpitModeListener,
    );
  }
  _cockpitModeListener = null;
  _cockpitActive = false;
  _debugBanner = false;
  if (_hostSurface) _hostSurface.style.display = 'none';
  _hostLane?.unregister?.();
  _hostLane = null;
  _calloutLane?.unregister?.();
  _calloutLane = null;
  _releaseBandMap(_ambientBracketPaths);
  _releaseBandMap(_ambientOrbitalPaths);
  _releaseBandMap(_protectedBracketPaths);
  _hasLastPaintedVP = false;
  _currentGlassWeight = 0;
  _primaryColorCache.clear();
  _calloutCount = 0;
  _initLayers = [];
  _managedLayers = [];
  _everManagedIds.clear();
  _everManagedMods.clear();
  _layers = [];
  _onModeChange = null;
  _hostCanvas = null;
  _hostSurface = null;
  _ctx = null;
  _mode = MODE_OFF;
  _suspended = false;
  _suspendReason = '';
  _labelArbiter.clear();
  _surfaceOcclusion.clear();
  _surfaceSuppressedKeys.clear();
  _clearBoxStates();
  _resetMotionState();
  _releaseKeptPaintState();
  _useOcclusionProbe(null);
  _lastLabelSolveAt = 0;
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
 * Temporarily suspends the detection lane (e.g. during scene transitions).
 * @param {string} [reason='transition'] - Human-readable suspension reason shown in the mode banner.
 */
export function suspendDetection(reason = 'transition') {
  _suspended = true;
  _suspendReason = String(reason || 'transition');
  _syncSurfaceVisibility();
  _setLanesActive(false);
}

/** Resumes detection-lane rendering after a suspension. */
export function resumeDetection() {
  _suspended = false;
  _suspendReason = '';
  _syncSurfaceVisibility();
  _setLanesActive(_mode !== MODE_OFF);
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
  _calloutLane?.setActive(next);
  if (!next) {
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
  if (_mode === MODE_OFF) return;
  _labelSolveDirty = true;
  if (_lastDiagnostics) _lastDiagnostics.lastSourceChangeReason = reason;
}

/** Read-only diagnostics for unit/browser QA. */
export function getDetectionDiagnostics() {
  if (!_lastDiagnostics) return null;
  const result = JSON.parse(JSON.stringify(_lastDiagnostics));
  // Readback only: expose painted plates with exact IDs & committed sides so
  // replay QA can verify per-ID painted continuity. Zero cost on normal frames.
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
  _themeName = styleName || 'normal';
  _theme = THEME_MAP[_themeName] || THEME_MAP._default;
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
  _hostSurface.style.opacity = _suspended ? '0' : '1';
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
    _lastLabelSolveAt = 0;
    _labelSolveDirty = true;
    _lastSolveSnapshot = {
      demandByLayer: {},
      cohortByLayer: {},
      cohortCount: 0,
    };
  } else {
    _enableTime = _nowMs(); // restart the subtle fade-in on (re)activation
    _syncSurfaceVisibility();
    _setLanesActive(!_suspended);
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
      if (Math.abs(vp[i] - _lastPaintedVP[i]) > 1e-7) {
        cameraMoved = true;
        break;
      }
    }
  }
  const layoutChanged =
    frame.layoutRevision !== _hostLayoutRevision ||
    frame.cameraMoveEnd === true ||
    cameraMoved;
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
  // The skip and the follow-up request come from ONE decision, so the valve
  // cannot drop a frame without handing its request forward — see
  // `detectionPaintSkipDecision`. (Skipping is a deferral, never a cancellation:
  // without a render hold, the frame this declines may be the only one anybody
  // asked for.)
  const decision = detectionPaintSkipDecision({
    layoutChanged,
    lastPaintMs: _lastPaintMs,
    frameCount: _frameCount,
  });
  if (decision.skip) {
    _throttleSkipCount++;
    if (_lastDiagnostics)
      _lastDiagnostics.throttleSkipCount = _throttleSkipCount;
    if (decision.requestFollowUp)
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
    if (Number.isFinite(result.nextCooldownRetryAt)) {
      _scheduleCooldownRetry(result.nextCooldownRetryAt, nowMs);
    } else {
      _clearCooldownRetryTimer();
    }
  }
  // Detection holds nothing, so a time-based animation has to ask for its own
  // next frame. This chain is self-terminating BY CONSTRUCTION — every animation
  // it covers ends (the enable fade closes, labels finish fading out) — which is
  // exactly what makes it safe where the old blanket hold was not. On a parked
  // scene with nothing animating it asks for nothing, and the governor stays
  // idle. See `detectionRenderDemand.js`.
  if (
    detectionNeedsFollowUpFrame({
      active: _mode !== MODE_OFF && !_suspended,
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
 * of scanning 4,000–50,000 rows on every 60 fps non-solve frame.
 */
function _collectNonSolveDetectableObjects(renderIdentities) {
  const label = MODE_LABELS[_mode];
  const objects = _collected;
  objects.length = 0;
  _cappedQuery.mode = label;
  _uncappedQuery.mode = label;

  for (let i = 0; i < _layers.length; i++) {
    const layer = _layers[i];
    if (layer._record && layer._record.enabled === false) continue;
    const layerId = layer.id;
    // Satellites keep full collection on non-solve frames too (usually <= 840)
    // so every passing orbital satellite updates the 3D fly-over cutout buffer.
    if (
      layerId !== 'satellites' &&
      typeof layer.getDetectableObjectById === 'function'
    ) {
      _nonSolveSeenIds.clear();
      try {
        if (typeof layer.getTrackedDetectableObject === 'function') {
          const tracked = layer.getTrackedDetectableObject();
          if (tracked && tracked.sourceId != null) {
            tracked._layerId = layerId;
            _nonSolveSeenIds.add(tracked.sourceId);
            objects.push(tracked);
          }
        }
        const bySource = _boxStatesByLayer.get(layerId);
        if (bySource) {
          for (const sourceId of bySource.keys()) {
            if (_nonSolveSeenIds.has(sourceId)) continue;
            const item = layer.getDetectableObjectById(sourceId);
            if (item) {
              item._layerId = layerId;
              _nonSolveSeenIds.add(sourceId);
              objects.push(item);
            }
          }
        }
        const renderSet = renderIdentities?.get(layerId);
        if (renderSet) {
          for (const sourceId of renderSet) {
            if (_nonSolveSeenIds.has(sourceId)) continue;
            const item = layer.getDetectableObjectById(sourceId);
            if (item) {
              item._layerId = layerId;
              _nonSolveSeenIds.add(sourceId);
              objects.push(item);
            }
          }
        }
      } catch {
        // layer skipped
      }
      continue;
    }
    if (typeof layer.getDetectableObjects !== 'function') continue;
    try {
      const items = layer.getDetectableObjects(
        UNCAPPED_CANDIDATE_LAYERS.has(layerId) ? _uncappedQuery : _cappedQuery,
      );
      if (items && items.length > 0) {
        for (let j = 0; j < items.length; j++) {
          const item = items[j];
          item._layerId = layerId;
          objects.push(item);
        }
      }
    } catch {
      // layer skipped
    }
  }
  return objects;
}

function _collectDetectableObjects() {
  const label = MODE_LABELS[_mode];
  // One array and one options object per cap, refilled on every paint: the
  // layers hand back their own kept objects, so a paint's collection makes no
  // garbage of its own.
  const objects = _collected;
  objects.length = 0;
  _cappedQuery.mode = label;
  _uncappedQuery.mode = label;

  for (let i = 0; i < _layers.length; i++) {
    const layer = _layers[i];
    if (layer._record && layer._record.enabled === false) continue;
    if (typeof layer.getDetectableObjects !== 'function') continue;
    try {
      const items = layer.getDetectableObjects(
        UNCAPPED_CANDIDATE_LAYERS.has(layer.id) ? _uncappedQuery : _cappedQuery,
      );
      if (items && items.length > 0) {
        const layerId = layer.id;
        for (let j = 0; j < items.length; j++) {
          const item = items[j];
          item._layerId = layerId;
          objects.push(item);
        }
      }
    } catch {
      // layer skipped — may not have data or threw an error
    }
  }

  return objects;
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

function _semanticPriority(obj, layerWeight = 1, isSpotlightMatched = false) {
  if (obj.skipLabel) return 1000;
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

/**
 * Record one solved callout into the pooled replay buffer consumed by
 * `_paintCalloutLane`. Nothing is painted here: the sensor lane owns the
 * screen-blended surface, and a dark plate cannot darken through `screen`.
 *
 * Row objects are created once and then only mutated, so a dense field costs
 * no allocation after the first frames that reach a given population.
 * @param {Object} entry Arbiter render row.
 * @param {number} acquireFade Detection's activation fade.
 * @param {Object} keyhole Frame keyhole geometry.
 * @param {number} [blockedAlpha=1] Ease-out multiplier when all corners are blocked by lane >= 1.
 */
function _stashCallout(entry, acquireFade, keyhole, blockedAlpha = 1) {
  const { candidate, placement, temporalAlpha } = entry;
  const radialAlpha = keyholeLabelAlphaFromGeometry(
    placement.centerX,
    placement.centerY,
    keyhole,
  );
  const alpha =
    acquireFade *
    temporalAlpha *
    radialAlpha *
    blockedAlpha *
    (candidate.sonarFactor ?? 1);
  if (alpha <= 0.001) return;

  let shiftX = 0;
  let shiftY = 0;
  if (Number.isFinite(entry.slideT) && entry.slideT < 1) {
    const inv = 1 - entry.slideT;
    const ease = 1 - inv * inv * inv;
    const toDx = placement.cardX - candidate.screenX;
    const toDy = placement.cardY - candidate.screenY;
    const curDx = entry.slideFromDx + (toDx - entry.slideFromDx) * ease;
    const curDy = entry.slideFromDy + (toDy - entry.slideFromDy) * ease;
    shiftX = candidate.screenX + curDx - placement.cardX;
    shiftY = candidate.screenY + curDy - placement.cardY;
  }

  let row = _calloutPool[_calloutCount];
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
    };
    _calloutPool[_calloutCount] = row;
  }
  row.x = placement.cardX + shiftX;
  row.y = placement.cardY + shiftY;
  row.w = placement.rect.w;
  row.h = placement.rect.h;
  row.primaryX = placement.primaryX + shiftX;
  row.microX = placement.microX + shiftX;
  row.baseline = placement.baseline + shiftY;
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
  row.alpha =
    (candidate.micro === 'STALE' ? alpha * 0.6 : alpha) * spotCalloutDim;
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

/** Paint a single band map of Light-Casing brackets. */
function _paintBracketMap(ctx, map, coreWidth) {
  for (const bands of map.values()) {
    for (const entry of bands) {
      if (entry) {
        paintDetectionBracket(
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

  // Pass 1: Sub-orbital brackets (Surface / Sea / Air) + Sub-orbital callouts.
  _paintBracketMap(ctx, _ambientBracketPaths, 1.05);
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
    const paintAlpha =
      row.alpha * Math.max(0, 1 - cardAlpha / CARD_ALPHA_HIDING_CALLOUT);
    row.paintAlpha = paintAlpha;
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
      const grad = ctx.createRadialGradient(ox, oy, r + 1.4, ox, oy, outerR);
      grad.addColorStop(0, 'rgba(0,0,0,1)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(ox, oy, outerR, 0, Math.PI * 2);
      ctx.fill();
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
    row.paintAlpha =
      row.alpha * Math.max(0, 1 - cardAlpha / CARD_ALPHA_HIDING_CALLOUT);
    if (row.paintAlpha > 0.001) paintDetectionCallout(ctx, row, row.paintAlpha);
  }
  ctx.globalAlpha = 1;
}

/**
 * Scale a callout's plate for what sits behind it. Ground keeps the full
 * per-theme plate; sky feathers down to `SKY_PLATE_SCALE` of it, because the
 * plate's whole job — holding small mono text off busy sunlit imagery — does
 * not exist against an empty horizon. See `SKY_PLATE_SCALE` for the taste call.
 * @param {number} skyFactor 0 (ground behind) … 1 (sky behind).
 * @returns {number} Multiplier applied to the plate fill only.
 */
function _plateScaleForBackdrop(skyFactor) {
  return 1 + (SKY_PLATE_SCALE - 1) * skyFactor;
}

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

/** Area of a centered keyhole disc clipped to the W×H viewport (px²). */
function _clippedDiscArea(width, height, radius) {
  if (!(radius > 0)) return Math.max(1, width * height);
  let area = Math.PI * radius * radius;
  const hh = height * 0.5;
  const hw = width * 0.5;
  if (radius > hh) {
    const theta = 2 * Math.acos(hh / radius);
    area -= radius * radius * (theta - Math.sin(theta));
  }
  if (radius > hw) {
    const theta = 2 * Math.acos(hw / radius);
    area -= radius * radius * (theta - Math.sin(theta));
  }
  return Math.max(1, Math.min(width * height, area));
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
    const maxPanPx = Math.hypot(width, height) * 2;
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
              if (Math.hypot(dx, dy) <= 0.5) {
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

    if (frame.cameraMoveEnd !== true) {
      if (_motionState === 'FAST') {
        if (_flowEma < MOTION_FAST_EXIT_PX_S) {
          if (_flowEma < MOTION_MOVING_EXIT_PX_S) {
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
      } else if (_flowEma >= MOTION_MOVING_ENTER_PX_S) {
        _motionState = 'MOVING';
        _lowFlowSince = Number.NEGATIVE_INFINITY;
      } else if (_motionState === 'MOVING') {
        if (_flowEma < MOTION_MOVING_EXIT_PX_S) {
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

  if (frame.cameraMoveEnd === true) {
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

function _bracketShapeFor(obj) {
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
    const pad = isProtected ? 3 : 0;
    const minH = type === 'SAT' ? (isProtected ? 11 : 8) : 6;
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
const _extentScratch = { halfW: 11, halfH: 7 };

/** Compare two sweep indices for box challenger ranking (pan-direction invariant). */
function _compareSweepChallengers(a, b) {
  const prioDelta = _sweepPriority[b] - _sweepPriority[a];
  if (prioDelta !== 0) return prioDelta;
  const bandDelta = _sweepBand[b] - _sweepBand[a];
  if (bandDelta !== 0) return bandDelta;
  const hashA = _sweepHash[a];
  const hashB = _sweepHash[b];
  if (hashA !== hashB) return hashA < hashB ? -1 : 1;
  return a - b;
}

/** Zero-allocation in-place introsort/quicksort over an Int32Array cell list. */
const _sortStackL = new Int32Array(64);
const _sortStackR = new Int32Array(64);
function _sortLayerUsedCells(usedCells, cellWinner, count) {
  if (count <= 1) return;
  let sp = 0;
  _sortStackL[sp] = 0;
  _sortStackR[sp] = count - 1;
  sp++;
  while (sp > 0) {
    sp--;
    let lo = _sortStackL[sp];
    let hi = _sortStackR[sp];
    if (hi - lo <= 16) {
      for (let i = lo + 1; i <= hi; i++) {
        const cell = usedCells[i];
        const idx = cellWinner[cell];
        let j = i - 1;
        while (
          j >= lo &&
          _compareSweepChallengers(cellWinner[usedCells[j]], idx) > 0
        ) {
          usedCells[j + 1] = usedCells[j];
          j--;
        }
        usedCells[j + 1] = cell;
      }
      continue;
    }
    const mid = (lo + hi) >> 1;
    const pivotIdx = cellWinner[usedCells[mid]];
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (_compareSweepChallengers(cellWinner[usedCells[i]], pivotIdx) < 0)
        i++;
      while (_compareSweepChallengers(cellWinner[usedCells[j]], pivotIdx) > 0)
        j--;
      if (i <= j) {
        const tmp = usedCells[i];
        usedCells[i] = usedCells[j];
        usedCells[j] = tmp;
        i++;
        j--;
      }
    }
    if (lo < j) {
      _sortStackL[sp] = lo;
      _sortStackR[sp] = j;
      sp++;
    }
    if (i < hi) {
      _sortStackL[sp] = i;
      _sortStackR[sp] = hi;
      sp++;
    }
  }
}

/** Zero-allocation in-place quicksort over sweep indices by challenger rank. */
function _sortInt32BySweepRank(arr, count) {
  if (count <= 1) return;
  let sp = 0;
  _sortStackL[sp] = 0;
  _sortStackR[sp] = count - 1;
  sp++;
  while (sp > 0) {
    sp--;
    const lo = _sortStackL[sp];
    const hi = _sortStackR[sp];
    if (hi - lo <= 16) {
      for (let i = lo + 1; i <= hi; i++) {
        const idx = arr[i];
        let j = i - 1;
        while (j >= lo && _compareSweepChallengers(arr[j], idx) > 0) {
          arr[j + 1] = arr[j];
          j--;
        }
        arr[j + 1] = idx;
      }
      continue;
    }
    const mid = (lo + hi) >> 1;
    const pivotIdx = arr[mid];
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (_compareSweepChallengers(arr[i], pivotIdx) < 0) i++;
      while (_compareSweepChallengers(arr[j], pivotIdx) > 0) j--;
      if (i <= j) {
        const tmp = arr[i];
        arr[i] = arr[j];
        arr[j] = tmp;
        i++;
        j--;
      }
    }
    if (lo < j) {
      _sortStackL[sp] = lo;
      _sortStackR[sp] = j;
      sp++;
    }
    if (i < hi) {
      _sortStackL[sp] = i;
      _sortStackR[sp] = hi;
      sp++;
    }
  }
}

/** Sort box incumbents in-place: live-label first, then pinned, priority, band, hash. */
function _sortBoxIncumbents(incumbents, count, now, renderIdentities) {
  if (count <= 1) return;
  if (_incumbentKeyFlags.length < _sweepX.length) {
    _incumbentKeyFlags = new Uint8Array(_sweepX.length);
  }
  let cachedL = -1;
  let cachedRenderSet = null;
  for (let i = 0; i < count; i++) {
    const idx = incumbents[i];
    const l = _sweepLayerIdx[idx];
    if (l !== cachedL) {
      cachedL = l;
      cachedRenderSet = renderIdentities.get(_boxLayerIds[l]) || null;
    }
    const lbl =
      cachedRenderSet !== null && cachedRenderSet.has(_sweepSourceId[idx])
        ? 2
        : 0;
    const st = _sweepBoxState[idx];
    const pin = st && now - st.selectedAt < BOX_MIN_LIFETIME_MS ? 1 : 0;
    _incumbentKeyFlags[idx] = lbl | pin;
  }
  const cmpInc = (a, b) => {
    const fDelta = _incumbentKeyFlags[b] - _incumbentKeyFlags[a];
    if (fDelta !== 0) return fDelta;
    const pDelta = _sweepPriority[b] - _sweepPriority[a];
    if (pDelta !== 0) return pDelta;
    const bDelta = _sweepBand[b] - _sweepBand[a];
    if (bDelta !== 0) return bDelta;
    const ha = _sweepHash[a];
    const hb = _sweepHash[b];
    if (ha !== hb) return ha < hb ? -1 : 1;
    return a - b;
  };
  let sp = 0;
  _sortStackL[sp] = 0;
  _sortStackR[sp] = count - 1;
  sp++;
  while (sp > 0) {
    sp--;
    const lo = _sortStackL[sp];
    const hi = _sortStackR[sp];
    if (hi - lo <= 16) {
      for (let i = lo + 1; i <= hi; i++) {
        const idx = incumbents[i];
        let j = i - 1;
        while (j >= lo && cmpInc(incumbents[j], idx) > 0) {
          incumbents[j + 1] = incumbents[j];
          j--;
        }
        incumbents[j + 1] = idx;
      }
      continue;
    }
    const mid = (lo + hi) >> 1;
    const pivotIdx = incumbents[mid];
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (cmpInc(incumbents[i], pivotIdx) < 0) i++;
      while (cmpInc(incumbents[j], pivotIdx) > 0) j--;
      if (i <= j) {
        const tmp = incumbents[i];
        incumbents[i] = incumbents[j];
        incumbents[j] = tmp;
        i++;
        j--;
      }
    }
    if (lo < j) {
      _sortStackL[sp] = lo;
      _sortStackR[sp] = j;
      sp++;
    }
    if (i < hi) {
      _sortStackL[sp] = i;
      _sortStackR[sp] = hi;
      sp++;
    }
  }
}

function _computeSpreadRank(sx, sy, keyhole, cellSize) {
  const dx = sx - keyhole.centerX;
  const dy = sy - keyhole.centerY;
  const dist = Math.sqrt(dx * dx + dy * dy);
  const ring = Math.floor(dist / Math.max(1, cellSize));
  let angle = Math.atan2(dy, dx);
  if (angle < 0) angle += Math.PI * 2;
  const sector16 = Math.floor((angle / (Math.PI * 2)) * 16) & 15;
  return (ring << 4) | BITREV4[sector16];
}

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

function _acquireCandidateRecord(key) {
  let rec = _candidateCache.get(key);
  if (rec) return rec;
  rec = _candidateFreeList.pop();
  if (!rec) {
    rec = {
      key: '',
      layerId: '',
      sourceId: null,
      type: 'UNK',
      priority: 0,
      screenX: 0,
      screenY: 0,
      centerDistance: 0,
      keyholeAlpha: 0,
      spreadRank: 0,
      placements: [],
      _slots: [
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
          rect: { x: 0, y: 0, w: 0, h: 0 },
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
          rect: { x: 0, y: 0, w: 0, h: 0 },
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
          rect: { x: 0, y: 0, w: 0, h: 0 },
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
          rect: { x: 0, y: 0, w: 0, h: 0 },
        },
      ],
      _anchorX: 0,
      _anchorY: 0,
      color: '',
      sonarFactor: 1,
      plateScale: 1,
      primary: '',
      micro: '',
      hasMicro: false,
      cardSourceId: '',
      cardEntryId: '',
      _cardCharW: 0,
      _cardW: 0,
      _cardH: 0,
      _cardPrimaryX: 0,
      _cardMicroX: 0,
      _cardBaseline: 0,
    };
  }
  rec.key = key;
  _candidateCache.set(key, rec);
  return rec;
}

function _pruneCandidateCache() {
  if (_candidateCache.size <= _labelArbiter.states.size * 2 + 64) return;
  for (const [key, rec] of _candidateCache) {
    if (_candidateMap.has(key) || _labelArbiter.states.has(key)) continue;
    _candidateCache.delete(key);
    rec.sourceId = null;
    rec.placements.length = 0;
    if (_candidateFreeList.length < 512) _candidateFreeList.push(rec);
  }
}

/** Populate pooled candidate placements in place (zero per-frame allocations). */
function _buildLabelPlacementsInto(
  rec,
  sx,
  sy,
  halfW,
  halfH,
  width,
  height,
  keyhole,
  occlusionRects,
  occupied,
  cardSourceId,
  cardEntryId,
  stickyCorner,
  isIncumbent,
  layerId,
  sourceId,
  headingDeg,
  cameraHeadingRad,
  iconObstacles,
) {
  const tickLen = 8;
  const minRadialAlpha = isIncumbent ? 0.1 : 0.2;
  const cardW = rec._cardW;
  const cardH = rec._cardH;
  const slots = rec._slots;
  const placements = rec.placements;
  let count = 0;
  // Never spawn a fresh ambient label whose anchor sits clipped within 20 px
  // of the viewport edge (prevents orphaned half-offscreen labels like `104`).
  if (
    !isIncumbent &&
    (sx < 20 || sx > width - 20 || sy < 20 || sy > height - 20)
  ) {
    placements.length = 0;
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
    iconObstacles.neighborVectorExcludingOwner(
      sx,
      sy,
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
    const margin = isSticky ? -24 : 4;
    if (
      cardX < margin ||
      cardY < margin ||
      cardX + cardW > width - margin ||
      cardY + cardH > height - margin
    ) {
      continue;
    }
    const cardRect = slot.rect;
    cardRect.x = cardX;
    cardRect.y = cardY;
    cardRect.w = cardW;
    cardRect.h = cardH;
    if (
      occlusionRects.length > 0 &&
      rectIntersectsAny(cardRect, occlusionRects)
    )
      continue;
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
    const radialAlpha = keyholeLabelAlphaFromGeometry(
      centerX,
      centerY,
      keyhole,
    );
    if (radialAlpha < (isSticky ? 0.05 : minRadialAlpha)) continue;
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
  placements.length = count;
  return count;
}

/** Materialize one bounded rich-callout candidate into pooled storage. */
function _materializeCandidate(
  obj,
  sx,
  sy,
  halfW,
  halfH,
  color,
  sonarLabelFactor,
  priority,
  layerId,
  sourceId,
  width,
  height,
  keyhole,
  occlusionRects,
  occupied,
  cameraPosition,
  spreadRank,
  isIncumbent,
  cameraHeadingRad,
  iconObstacles,
  now,
) {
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
  const placementCount = _buildLabelPlacementsInto(
    rec,
    sx,
    sy,
    halfW,
    halfH,
    width,
    height,
    keyhole,
    occlusionRects,
    occupied,
    cardSourceId,
    cardEntryId,
    stickyCorner,
    isIncumbent,
    layerId,
    sourceId,
    obj.headingDeg,
    cameraHeadingRad,
    iconObstacles,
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
  rec.priority = priority;
  rec.screenX = sx;
  rec.screenY = sy;
  rec.centerDistance = centerDistance;
  rec.keyholeAlpha = keyholeAlpha;
  rec.spreadRank = spreadRank;
  rec.color = color;
  rec.emphasis =
    obj.tier === 'emergency' ||
    (isSpotlightActive() &&
      hasLayerSpotlight(layerId) &&
      isSpotlightMatch(layerId, sourceId, obj));
  rec.sonarFactor = sonarLabelFactor ?? 1;
  rec.plateScale = _plateScaleForBackdrop(
    skyBackdropFactor(cameraPosition, obj.position),
  );
  rec.cardSourceId = cardSourceId;
  rec.cardEntryId = cardEntryId;
  return rec;
}

/**
 * Paint detection against the shared host frame. Density and allocation drive
 * BOTH bounding boxes (jittered grid + 3×3 neighbor rejection, pooled BoxState
 * hysteresis) and text labels (strictly T1 ⊂ box set, centre-out radial spread).
 */
function _drawOverlay(frame) {
  _releaseBandMap(_ambientBracketPaths);
  _releaseBandMap(_ambientOrbitalPaths);
  _releaseBandMap(_protectedBracketPaths);
  _orbitalScreenCount = 0;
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
  _lastPaintNowMs = now;
  const altitude = _eyeHeight(frame) ?? 1e9;
  const metersPerPx = _groundMetersPerPx(altitude, height);
  _currentGlassWeight = _glassWeightForResolution(metersPerPx);
  const viewRegime = viewRegimeFor(altitude, _currentViewRegime);
  _currentViewRegime = viewRegime;
  const areaFactor = viewportAreaFactor(width, height);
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
    _blockedCalloutSince.clear();
    _softYieldState.clear();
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
    now - _lastLabelSolveAt >= solveInterval;
  const calloutsOnly = _densityPct === 0;
  let nextCooldownRetryAt = Number.POSITIVE_INFINITY;

  const spotlightActive = isSpotlightActive();
  const sonarActive = isCyberSonarActive();
  const cyberMapActive = isCyberMapThemeActive();
  const sonarSampler = createCyberSonarSampler(width, height, now);
  const bracketPresentationOpacity = detectionBracketOpacity(_cockpitActive);
  const calloutOcclusionRects = frame.uiRects;
  const occupied = frame.occupied || null;
  const renderIdentities = _labelArbiter.liveIdentities(
    { includeFading: true, now },
    _renderIdentities,
  );
  const objects =
    shouldSolve ||
    (_boxStatesByLayer.size === 0 && _labelArbiter.states.size === 0)
      ? _collectDetectableObjects()
      : _collectNonSolveDetectableObjects(renderIdentities);
  const sampledCount = shouldSolve
    ? objects.length
    : (_lastDiagnostics?.observationCount ?? objects.length);

  // When all contacts disappear while detection is still enabled, preserve any
  // active/fading BoxStates so the final contact completes its 120 ms lost fade.
  if (
    objects.length === 0 &&
    _boxStatesByLayer.size === 0 &&
    _labelArbiter.states.size === 0
  ) {
    // Drop the replay buffer with it: no paint refills it while nothing is
    // detectable, and leaving rows here would strand callsigns on screen.
    _calloutCount = 0;
    _clearBoxStates();
    _releaseKeptPaintState();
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
    _lastLabelSolveAt = now;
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
  if (objects.length === 0 && _labelArbiter.selectedKeys.size > 0) {
    shouldSolve = true;
  }
  const selectedIdentities = shouldSolve
    ? _labelArbiter.liveIdentities(
        { includeFading: false, now },
        _selectedIdentities,
      )
    : null;

  _paintFrameStamp++;
  const occluder = frame.occluder;
  const camPos = frame.cameraPosition;
  const cameraHeadingRad = Number.isFinite(frame.cameraHeading)
    ? frame.cameraHeading
    : 0;
  _surfaceOcclusion.beginFrame(now);
  _occlusionProbe.beginFrame(_surfaceOcclusion.now);
  const keyhole = frame.keyhole;
  const keyholeOutsideOpacity = getKeyholeFadeTuning().outsideOpacity;
  const keyholeRadiusSq = keyhole.radius * keyhole.radius;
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
  const tiers = _theme.tiers || null;
  const colorFor = (key) => (tiers && tiers[key]) || _theme.line;
  const ambientPaths = _ambientBracketPaths;
  const ambientOrbitalPaths = _ambientOrbitalPaths;
  const protectedPaths = _protectedBracketPaths;
  const echoField = awarenessEchoActive(now) ? getAwarenessEchoField() : null;
  const echoPaths = echoField ? new Array(ECHO_ALPHA_STEPS + 1) : null;

  const appendBandedBracket = (
    map,
    color,
    alpha,
    sx,
    sy,
    halfW,
    halfH,
    bracketShape,
    steps = AMBIENT_BRACKET_ALPHA_STEPS,
  ) => {
    const band = bracketAlphaBand(alpha, steps);
    if (band === 0) return false;
    let bands = map.get(color);
    if (!bands) {
      bands = _bandArrayPool.pop() || new Array(BRACKET_ALPHA_STEPS + 1);
      map.set(color, bands);
    }
    let entry = bands[band];
    if (!entry) {
      entry = { color, alpha: band / steps, path: new Path2D() };
      bands[band] = entry;
    }
    if (bracketShape === BRACKET_SHAPE_HALF) {
      appendSnappedHalfBracket(entry.path, sx, sy, halfW, halfH);
    } else {
      appendTransitBracket(entry.path, sx, sy, halfW, halfH);
    }
    return true;
  };

  let visibleCount = 0;
  let boxCount = 0;
  const bracketOpacityCounts = _bracketOpacityCounts;
  bracketOpacityCounts.full = 0;
  bracketOpacityCounts.partial = 0;
  bracketOpacityCounts.hidden = 0;
  const aircraftBracketSectors = _aircraftBracketSectors;
  aircraftBracketSectors.left = 0;
  aircraftBracketSectors.front = 0;
  aircraftBracketSectors.right = 0;
  let protectedVisibleCount = 0;
  let placementBuildCount = 0;
  let contactCount = _lastDiagnostics?.contactCount ?? 0;
  const candidateMap = _candidateMap;
  candidateMap.clear();
  _boxesByLayerCounts.clear();

  let didSolve = false;
  let solveMs = 0;
  let settleRampPending = false;
  let ambientLabelBudget = collectiveLabelBudget;
  let effectiveBoxBudget = collectiveBoxBudget;
  let effectiveLabelBudget = collectiveLabelBudget;
  let totalLabelEligibleDemand = 0;

  if (shouldSolve) {
    // Motion shrink clamp (<= 12% per solve while MOVING); REST applies target in full.
    if (_motionState === 'MOVING' && _effectiveBoxBudget > 0) {
      effectiveBoxBudget =
        collectiveBoxBudget < _effectiveBoxBudget
          ? Math.max(
              collectiveBoxBudget,
              Math.floor(_effectiveBoxBudget * MOTION_SHRINK_FACTOR),
            )
          : collectiveBoxBudget;
    } else {
      effectiveBoxBudget = collectiveBoxBudget;
    }
    _effectiveBoxBudget = effectiveBoxBudget;

    const aEff =
      keyholeOutsideOpacity < 1 / (2 * BRACKET_ALPHA_STEPS)
        ? _clippedDiscArea(width, height, keyhole.radius)
        : width * height;
    const boxCellSize = _clamp(
      Math.sqrt(aEff / Math.max(1, effectiveBoxBudget)),
      28,
      220,
    );
    _worldBoxLevel = worldLevelForResolution(
      metersPerPx,
      boxCellSize,
      _worldBoxLevel,
    );

    _demandByLayer.clear();
    _layerWeightsMap.clear();
    _boxLayerIds.length = 0;
    _boxLayerIdxById.clear();
    _ensureSweepCapacity(objects.length);

    let sweepCount = 0;
    let incumbentCount = 0;
    _protectedIconCount = 0;
    let earliestInsideCooldown = Number.POSITIVE_INFINITY;
    let earliestOutsideCooldown = Number.POSITIVE_INFINITY;
    let prevSweepLayerId = '';
    let prevSweepLayerIdx = -1;
    let prevSweepLayerWeight = 1;
    let prevSweepHasSpot = false;
    let prevSweepWorldTable = null;

    // 1. O(N) sweep: project, filter, paint protected contacts, populate per-layer cell winners.
    for (let i = 0; i < objects.length; i++) {
      const obj = objects[i];
      if (!obj.position) continue;
      if (!occluder.isPointVisible(obj.position)) continue;

      const px = obj.position.x;
      const py = obj.position.y;
      const pz = obj.position.z;
      const clipW = vp3 * px + vp7 * py + vp11 * pz + vp15;
      if (clipW <= 0) continue;
      const invW = 1 / clipW;
      const sx =
        ((vp0 * px + vp4 * py + vp8 * pz + vp12) * invW * 0.5 + 0.5) * width;
      const sy =
        (0.5 - (vp1 * px + vp5 * py + vp9 * pz + vp13) * invW * 0.5) * height;

      const isTracked = obj.skipLabel === true;
      if (obj.pipLod === true && !isTracked) continue;
      _baseHalfExtents(obj, camPos, isTracked, _extentScratch);
      const halfW = _extentScratch.halfW;
      const halfH = _extentScratch.halfH;
      if (
        sx < -halfW ||
        sx > width + halfW ||
        sy < -halfH ||
        sy > height + halfH
      ) {
        continue;
      }

      const layerId = obj._layerId || 'unknown';
      const sourceId = obj.sourceId ?? obj.id ?? i;
      if (obj.depthTested === true) {
        const hidden = _surfaceOcclusion.isHidden(
          layerId,
          sourceId,
          obj.position,
        );
        if (
          (hidden || _surfaceSuppressedKeys.size > 0) &&
          renderIdentities.get(layerId)?.has(sourceId)
        ) {
          const key = _detectionKey(layerId, sourceId);
          if (hidden) _surfaceSuppressedKeys.add(key);
          else _surfaceSuppressedKeys.delete(key);
        }
        if (hidden) {
          // Depth-occluded contacts must not leave a lost-contact ghost bracket
          // fading on top of the occluding building/terrain.
          const occState = _lookupBoxState(obj, layerId, sourceId);
          if (occState) {
            occState.seenStamp = _paintFrameStamp;
            occState.selected = false;
            occState.exitStartedAt = Number.NEGATIVE_INFINITY;
            occState.lostAt = Number.NEGATIVE_INFINITY;
            occState.cooldownUntil = 0;
          }
          continue;
        }
      }

      const color = colorFor(resolveTier(obj));
      const keyholeAlpha = keyholeLabelAlphaFromGeometry(sx, sy, keyhole);
      const sonarFactor =
        sonarActive && !isTracked ? sonarSampler.at(sx, sy) : 1;
      const sonarLabelFactor = sonarSampler.label(sonarFactor);
      const admissionAlpha = detectionBracketAlpha(
        obj.type,
        keyholeAlpha,
        keyholeOutsideOpacity,
        cyberMapActive,
      );
      const bracketAlpha = admissionAlpha * sonarFactor;
      const admissionBand = bracketAlphaBand(
        admissionAlpha,
        BRACKET_ALPHA_STEPS,
      );
      const bracketShape = _bracketShapeFor(obj);
      const isOrbitalSat = obj.type === 'SAT';
      if (isOrbitalSat) {
        _recordOrbitalScreen(
          sx,
          sy,
          Math.max(5.5, Math.min(halfW, halfH) * 0.65),
        );
      }

      if (isTracked) {
        // Retire any ambient box/callout owned by this contact before it became
        // protected so selecting a moving contact never leaves a duplicate fade.
        const prevAmbient = _lookupBoxState(obj, layerId, sourceId);
        if (prevAmbient) {
          prevAmbient.seenStamp = _paintFrameStamp;
          prevAmbient.selected = false;
          prevAmbient.exitStartedAt = Number.NEGATIVE_INFINITY;
          prevAmbient.lostAt = Number.NEGATIVE_INFINITY;
          prevAmbient.cooldownUntil = 0;
          prevAmbient.paintedStamp = 0;
        }
        _labelArbiter.remove(_detectionKeyForObj(obj, layerId, sourceId));
        const paintBand = bracketAlphaBand(bracketAlpha, BRACKET_ALPHA_STEPS);
        if (paintBand > 0) {
          appendBandedBracket(
            protectedPaths,
            color,
            bracketAlpha,
            sx,
            sy,
            halfW,
            halfH,
            bracketShape,
            BRACKET_ALPHA_STEPS,
          );
          _recordProtectedIcon(sx, sy, halfW, halfH, layerId, sourceId);
          // Export protected bracket extents so Native Selected Cards snap
          // their 10 px cardinal tick directly to the bracket perimeter.
          const pKey = _detectionKey(
            obj.cardSourceId || layerId,
            obj.cardEntryId || sourceId,
          );
          const brRecord = { sx, sy, halfW, halfH, layerId, sourceId };
          _protectedBracketByEntity.set(pKey, brRecord);
          _activeTrackedBracket = brRecord;
          if (obj.cardSourceId && obj.cardEntryId) {
            _protectedBracketByEntity.set(
              _detectionKey(layerId, sourceId),
              brRecord,
            );
          }
          visibleCount++;
          protectedVisibleCount++;
          if (echoPaths) {
            const echo = awarenessEchoBracket(
              layerId,
              obj.position,
              now,
              bracketAlpha,
              ECHO_ALPHA_STEPS,
            );
            if (echo)
              appendCornerBracket(
                (echoPaths[echo.band] ??= new Path2D()),
                sx,
                sy,
                halfW + echo.spreadPx,
                halfH + echo.spreadPx,
              );
          }
          if (obj.type === 'AIR')
            aircraftBracketSectors[detectionHorizontalSector(sx, width)]++;
          if (bracketAlpha >= 1) bracketOpacityCounts.full++;
          else bracketOpacityCounts.partial++;
        } else {
          bracketOpacityCounts.hidden++;
        }
        continue;
      }

      // Demand and cohort admission depend only on admissionAlpha (never sonarFactor),
      // counting contacts with paintable alpha >= 1/32.
      if (admissionBand === 0) {
        bracketOpacityCounts.hidden++;
        continue;
      }
      // Never admit ambient contacts whose anchor sits behind solid UI chrome
      // (e.g. an open Visual/Data Layers drawer), so no tether peeks out from
      // behind a panel to a hidden target.
      if (calloutOcclusionRects.length > 0) {
        let behindUi = false;
        for (let u = 0; u < calloutOcclusionRects.length; u++) {
          const r = calloutOcclusionRects[u];
          if (sx >= r.x && sx <= r.x + r.w && sy >= r.y && sy <= r.y + r.h) {
            behindUi = true;
            break;
          }
        }
        if (behindUi) continue;
      }
      // At Stop 0 (callouts only), unlabelable contacts (empty id & metric)
      // cannot produce a callout and must not consume B = L slots.
      if (calloutsOnly && !obj.id && !obj.metric) {
        continue;
      }
      obj._cohortBand =
        admissionAlpha >= 0.999 ? 8 : Math.floor(admissionAlpha * 8);

      let layerIdx;
      let layerWeight;
      let layerHasSpot;
      let worldTable;
      if (layerId === prevSweepLayerId && prevSweepLayerIdx >= 0) {
        layerIdx = prevSweepLayerIdx;
        layerWeight = prevSweepLayerWeight;
        layerHasSpot = prevSweepHasSpot;
        worldTable = prevSweepWorldTable;
      } else {
        layerIdx = _boxLayerIdxById.get(layerId);
        if (layerIdx === undefined) {
          layerIdx = _boxLayerIds.length;
          _ensureBoxLayerBuffers(layerIdx + 1);
          _boxLayerIds[layerIdx] = layerId;
          _boxLayerIdxById.set(layerId, layerIdx);
          layerWeight = layerWeightFor(layerId, altitude);
          _layerWeightsMap.set(layerId, layerWeight);
          worldTable = _getOrCreateLayerWorldTable(layerIdx);
          _getOrCreateLayerRankList(layerIdx);
          _boxLayerHead[layerIdx] = -1;
          _boxLayerDemand[layerIdx] = 0;
        } else {
          layerWeight = _layerWeightsMap.get(layerId);
          worldTable = _boxLayerWorldTables[layerIdx];
        }
        layerHasSpot = spotlightActive && hasLayerSpotlight(layerId);
        prevSweepLayerId = layerId;
        prevSweepLayerIdx = layerIdx;
        prevSweepLayerWeight = layerWeight;
        prevSweepHasSpot = layerHasSpot;
        prevSweepWorldTable = worldTable;
      }
      _boxLayerDemand[layerIdx]++;

      const state = _lookupBoxState(obj, layerId, sourceId);
      if (state) {
        state.seenStamp = _paintFrameStamp;
        state.lastX = px;
        state.lastY = py;
        state.lastZ = pz;
        state.lastBaseHalfW = halfW;
        state.lastBaseHalfH = halfH;
        state.lastColor = color;
        state.lastType = obj.type || '';
        state.lastBracketShape = bracketShape;
        state.lastAdmissionAlpha = admissionAlpha;
        state.lastSonarFactor = sonarFactor;
      }

      _stampCohortHash(obj, layerId, sourceId);
      const isSpotMatch =
        layerHasSpot && isSpotlightMatch(layerId, sourceId, obj);
      const priority = _semanticPriority(obj, layerWeight, isSpotMatch);
      const wCellKey = worldCellKey(px, py, pz, _worldBoxLevel);
      const dxK = sx - keyhole.centerX;
      const dyK = sy - keyhole.centerY;
      const isOutside =
        keyholeOutsideOpacity < 0.99 && dxK * dxK + dyK * dyK > keyholeRadiusSq
          ? 1
          : 0;

      const idx = sweepCount++;
      _sweepObj[idx] = obj;
      _sweepX[idx] = sx;
      _sweepY[idx] = sy;
      _sweepBaseHalfW[idx] = halfW;
      _sweepBaseHalfH[idx] = halfH;
      _sweepKeyholeAlpha[idx] = keyholeAlpha;
      _sweepAdmissionAlpha[idx] = admissionAlpha;
      _sweepSonarFactor[idx] = sonarFactor;
      _sweepSonarLabelFactor[idx] = sonarLabelFactor;
      _sweepBand[idx] = admissionBand;
      _sweepOutside[idx] = isOutside;
      _sweepBracketShape[idx] = bracketShape;
      _sweepSpotlight[idx] = isSpotMatch ? 1 : 0;
      _sweepStratum[idx] = _stratumFor(
        obj.type,
        false,
        obj.tier === 'emergency' || isSpotMatch,
      );
      _sweepPriority[idx] = priority;
      _sweepHash[idx] = obj._cohortHash;
      _sweepLayerIdx[idx] = layerIdx;
      _sweepCellId[idx] = 0;
      _sweepNextInLayer[idx] = _boxLayerHead[layerIdx];
      _boxLayerHead[layerIdx] = idx;
      _sweepColor[idx] = color;
      _sweepSourceId[idx] = sourceId;
      _sweepBoxState[idx] = state;

      if (state && state.selected) {
        _boxIncumbents = _ensureInt32(_boxIncumbents, incumbentCount + 1);
        _boxIncumbents[incumbentCount++] = idx;
      } else if (!state || state.cooldownUntil <= now) {
        worldTable.offer(wCellKey, idx, _compareSweepChallengers);
      } else {
        // Visible eligible contact temporarily held in box cooldown.
        if (isOutside === 0) {
          if (state.cooldownUntil < earliestInsideCooldown) {
            earliestInsideCooldown = state.cooldownUntil;
          }
        } else if (state.cooldownUntil < earliestOutsideCooldown) {
          earliestOutsideCooldown = state.cooldownUntil;
        }
      }
    }
    _occlusionProbe.endFrame();
    _surfaceOcclusion.prune();
    if (_occlusionProbe.mode === 'sync' && !_surfaceDepthFallbackReported) {
      _surfaceDepthFallbackReported = true;
      console.info(
        '[detection] No occlusion queries here (WebGL 1); street-vehicle label occlusion reads the frame depth back synchronously, about 8 times a second.',
      );
    }

    contactCount = sweepCount;
    ambientLabelBudget = Math.max(
      0,
      collectiveLabelBudget -
        Math.min(collectiveLabelBudget, protectedVisibleCount),
    );
    if (_motionState === 'MOVING' && _effectiveLabelBudget > 0) {
      effectiveLabelBudget =
        ambientLabelBudget < _effectiveLabelBudget
          ? Math.max(
              ambientLabelBudget,
              Math.floor(_effectiveLabelBudget * MOTION_SHRINK_FACTOR),
            )
          : ambientLabelBudget;
    } else {
      effectiveLabelBudget = ambientLabelBudget;
    }
    _effectiveLabelBudget = effectiveLabelBudget;

    const solveStarted = performance.now();

    // 2. World-space hierarchical selection + physical bracket-rect clearance
    // (zero screen-grid seams on pan/twirl, monotonic zoom reveal, quota dead-band).
    const activeLayerCount = _boxLayerIds.length;
    _ensureBoxLayerBuffers(activeLayerCount);
    for (let l = 0; l < activeLayerCount; l++) {
      _demandByLayer.set(_boxLayerIds[l], _boxLayerDemand[l]);
    }
    const boxCapacity = Math.min(effectiveBoxBudget, sweepCount);
    allocateLayerQuotasInto(
      _demandByLayer,
      boxCapacity,
      _allocationStrategy,
      _layerWeightsMap,
      _boxLayerIds,
      activeLayerCount,
      _boxQuotas,
      _boxQuotaWeighted,
      _boxQuotaPriority,
      _boxQuotaRemainders,
    );
    const rStamp = ++_rankListStamp;
    for (let l = 0; l < activeLayerCount; l++) {
      const layerId = _boxLayerIds[l];
      const rawQuota = _boxQuotas.get(layerId) || 0;
      const prevQuota = _prevBoxQuotas.get(layerId);
      // Quota dead band: small fluctuations (<= max(2, 12%)) never churn settled boxes.
      const deadBand =
        prevQuota !== undefined ? Math.max(2, Math.round(prevQuota * 0.12)) : 0;
      const retainedTarget =
        prevQuota !== undefined &&
        rawQuota < prevQuota &&
        prevQuota - rawQuota <= deadBand
          ? prevQuota
          : rawQuota;
      _boxLayerTargets[l] = rawQuota;
      _boxLayerAccepted[l] = 0;
      _boxLayerCursors[l] = 0;
      _boxLayerWeights[l] = _layerWeightsMap.get(layerId) || 1;
      if (
        prevQuota === undefined ||
        Math.abs(rawQuota - prevQuota) > deadBand ||
        _motionState === 'REST'
      ) {
        _prevBoxQuotas.set(layerId, retainedTarget);
      }
      const table = _boxLayerWorldTables[l];
      const list = _boxLayerRankOrder[l];
      list.count = 0;
      const usedSlots = table.usedSlots;
      for (let u = 0; u < table.usedCount; u++) {
        const slot = usedSlots[u];
        const b = table.bestAt(slot);
        if (_sweepRankStamp[b] !== rStamp) {
          _sweepRankStamp[b] = rStamp;
          if (list.count >= list.indices.length) {
            list.indices = _ensureInt32(list.indices, list.count + 1);
          }
          list.indices[list.count++] = b;
        }
        const sec = table.secondAt(slot);
        if (sec >= 0 && _sweepRankStamp[sec] !== rStamp) {
          _sweepRankStamp[sec] = rStamp;
          if (list.count >= list.indices.length) {
            list.indices = _ensureInt32(list.indices, list.count + 1);
          }
          list.indices[list.count++] = sec;
        }
      }
      // Sub-cell cluster fallback via O(layerCount) per-layer linked list (never O(L * N)):
      // if many contacts collapse into <= 4 world cells (tight airport or synthetic
      // test patch), expose bounded overflow challengers so physical clearance decides.
      const wantMore = Math.min(Math.max(rawQuota * 2, 32), _boxLayerDemand[l]);
      if (list.count < wantMore && table.usedCount <= 4) {
        const limit = wantMore * 2;
        for (let s = _boxLayerHead[l]; s >= 0; s = _sweepNextInLayer[s]) {
          if (_sweepRankStamp[s] === rStamp) continue;
          const st = _sweepBoxState[s];
          if ((st && st.selected) || (st && st.cooldownUntil > now)) continue;
          _sweepRankStamp[s] = rStamp;
          if (list.count >= list.indices.length) {
            list.indices = _ensureInt32(list.indices, list.count + 1);
          }
          list.indices[list.count++] = s;
          if (list.count >= limit) break;
        }
      }
      if (list.count > 1) _sortInt32BySweepRank(list.indices, list.count);
      _boxLayerExhausted[l] = list.count > 0 ? 0 : 1;
    }

    const outsideBoxCap =
      keyholeOutsideOpacity < 0.99
        ? Math.ceil(0.15 * effectiveBoxBudget)
        : Number.POSITIVE_INFINITY;
    // Physical bracket clearance with enter/exit hysteresis (no screen-grid seams!).
    const enterPad = _clamp(boxCellSize * 0.22, 3, 18);
    const exitPad = 0;
    _resetBoxClearanceGrid(width, height);
    const stopMult = STOP_ADMISSION_MULT[_densityPct] ?? 1;
    const solveDtSec =
      _lastLabelSolveAt > 0
        ? _clamp((now - _lastLabelSolveAt) / 1000, 0.05, 1)
        : 0.25;
    // Calm motion & zoom admission policy:
    //  - Brackets stay live at every pan/zoom speed (zero VIS:0 blackouts).
    //  - Pure fast lateral whip-pans / globe twirls freeze new text callouts so
    //    incumbents never fight.
    //  - During continuous zooming, incumbents rapidly exit the viewport edges;
    //    allow calm open-space deficit refill whenever surviving incumbents drop
    //    below 65% of label budget so telescopic zoom never starves to 1 label.
    //  - Gentle slow drags (<180 px/s) allow calm open-space reveals without
    //    ever evicting incumbents.
    let survivingLabeledCount = 0;
    if (_motionState !== 'REST' && selectedIdentities && incumbentCount > 0) {
      for (let k = 0; k < incumbentCount; k++) {
        const idx = _boxIncumbents[k];
        if (
          selectedIdentities
            .get(_boxLayerIds[_sweepLayerIdx[idx]])
            ?.has(_sweepSourceId[idx])
        ) {
          survivingLabeledCount++;
        }
      }
    }
    const maxNewBoxes = Number.POSITIVE_INFINITY;
    const zoomDeficitFloor = Math.ceil(effectiveLabelBudget * 0.65);
    const zoomRefill =
      _isZooming && survivingLabeledCount < zoomDeficitFloor
        ? Math.max(
            2,
            Math.min(
              5,
              Math.ceil(
                (effectiveLabelBudget * 0.72 - survivingLabeledCount) * 0.45,
              ),
            ),
          )
        : 0;
    // Never-empty-sky guard for long continent-spanning fast twirls: stay
    // strictly frozen (`0`) while incumbents remain on screen; only trickle in
    // calm anchor labels if a rapid sweep carries almost all incumbents off-edge.
    const emptySkyFloor = Math.min(4, Math.floor(effectiveLabelBudget * 0.25));
    const fastTwirlRefill =
      !_isZooming &&
      survivingLabeledCount < emptySkyFloor &&
      effectiveLabelBudget >= 8
        ? Math.min(3, emptySkyFloor + 2 - survivingLabeledCount)
        : 0;
    const maxNewLabels = _isZooming
      ? zoomRefill
      : _motionState === 'FAST'
        ? fastTwirlRefill
        : _motionState === 'MOVING'
          ? _flowEma >= MOTION_TWIRL_FREEZE_PX_S
            ? fastTwirlRefill
            : Math.max(1, Math.round(6 * stopMult * solveDtSec))
          : inSettleRamp
            ? Math.max(4, Math.round(24 * stopMult * solveDtSec))
            : Number.POSITIVE_INFINITY;

    let selectedBoxCount = 0;
    let acceptedOutsideBoxes = 0;
    let newBoxesAdmitted = 0;
    let overQuotaCount = 0;

    const boxRectClear = _boxClrIsClear;

    const ALERT_BOX_PRIORITY = 125;

    const pickNextBoxLayer = (spillover, alertsOnly) => {
      let bestL = -1;
      let bestAlertPrio = -1;
      let bestFrac = Number.NEGATIVE_INFINITY;
      let bestWeight = Number.NEGATIVE_INFINITY;
      for (let l = 0; l < activeLayerCount; l++) {
        if (_boxLayerExhausted[l]) continue;
        const list = _boxLayerRankOrder[l];
        const cursor = _boxLayerCursors[l];
        if (cursor >= list.count) {
          _boxLayerExhausted[l] = 1;
          continue;
        }
        const headPrio = _sweepPriority[list.indices[cursor]];
        if (alertsOnly && headPrio < ALERT_BOX_PRIORITY) continue;
        const target = _boxLayerTargets[l];
        const accepted = _boxLayerAccepted[l];
        if (!spillover) {
          if (alertsOnly) {
            if (target > 0 ? accepted >= target : accepted >= 1) continue;
          } else if (target <= 0 || accepted >= target) {
            continue;
          }
        }
        const frac = (target - accepted) / (target > 0 ? target : 1);
        const weight = _boxLayerWeights[l];
        if (alertsOnly) {
          if (
            bestL < 0 ||
            headPrio > bestAlertPrio ||
            (headPrio === bestAlertPrio &&
              (frac > bestFrac ||
                (frac === bestFrac &&
                  (weight > bestWeight ||
                    (weight === bestWeight &&
                      _boxLayerIds[l] < _boxLayerIds[bestL])))))
          ) {
            bestL = l;
            bestAlertPrio = headPrio;
            bestFrac = frac;
            bestWeight = weight;
          }
        } else if (
          bestL < 0 ||
          frac > bestFrac ||
          (frac === bestFrac &&
            (weight > bestWeight ||
              (weight === bestWeight && _boxLayerIds[l] < _boxLayerIds[bestL])))
        ) {
          bestL = l;
          bestFrac = frac;
          bestWeight = weight;
        }
      }
      return bestL;
    };

    const acceptBoxIdx = (idx, isNew) => {
      _boxClrAdd(idx);
      _boxSelectedIndices = _ensureInt32(
        _boxSelectedIndices,
        selectedBoxCount + 1,
      );
      _boxSelectedIndices[selectedBoxCount++] = idx;
      _boxLayerAccepted[_sweepLayerIdx[idx]]++;
      if (_sweepOutside[idx] === 1) acceptedOutsideBoxes++;
      if (isNew) newBoxesAdmitted++;
    };

    if (incumbentCount > 1) {
      _sortBoxIncumbents(_boxIncumbents, incumbentCount, now, renderIdentities);
    }
    // Never evict incumbents mid-pan/zoom/tilt; converging brackets resolve
    // cleanly at REST using actual bracket overlap (0 px exit pad, never grid seams).
    const checkIncumbentSpacing = _motionState === 'REST';

    const canAdmitNew =
      boxCapacity > 0 && newBoxesAdmitted < maxNewBoxes && activeLayerCount > 0;

    const runNewBoxPhase = (spillover, alertsOnly = false) => {
      if (!canAdmitNew) return;
      while (selectedBoxCount < boxCapacity && newBoxesAdmitted < maxNewBoxes) {
        const l = pickNextBoxLayer(spillover, alertsOnly);
        if (l < 0) break;
        const list = _boxLayerRankOrder[l];
        let placed = false;
        while (_boxLayerCursors[l] < list.count) {
          const idx = list.indices[_boxLayerCursors[l]];
          if (alertsOnly && _sweepPriority[idx] < ALERT_BOX_PRIORITY) break;
          _boxLayerCursors[l]++;
          const outside = _sweepOutside[idx] === 1;
          if (outside && acceptedOutsideBoxes >= outsideBoxCap) continue;
          if (!boxRectClear(idx, enterPad)) continue;
          acceptBoxIdx(idx, true);
          placed = true;
          break;
        }
        if (!placed && _boxLayerCursors[l] >= list.count) {
          _boxLayerExhausted[l] = 1;
        }
      }
    };

    // Box Pass 0A: retain alert/emergency incumbents (>= 130) FIRST.
    for (let k = 0; k < incumbentCount; k++) {
      const idx = _boxIncumbents[k];
      if (_sweepPriority[idx] < ALERT_BOX_PRIORITY) continue;
      const l = _sweepLayerIdx[idx];
      const outside = _sweepOutside[idx] === 1;
      if (outside && acceptedOutsideBoxes >= outsideBoxCap) continue;
      if (_motionState === 'REST') {
        if (selectedBoxCount >= boxCapacity) continue;
        const alertFloor = _boxLayerTargets[l] > 0 ? _boxLayerTargets[l] : 1;
        if (_boxLayerAccepted[l] >= alertFloor) {
          _boxOverQuotaIncumbents = _ensureInt32(
            _boxOverQuotaIncumbents,
            overQuotaCount + 1,
          );
          _boxOverQuotaIncumbents[overQuotaCount++] = idx;
          continue;
        }
      }
      if (checkIncumbentSpacing && !boxRectClear(idx, exitPad)) {
        continue;
      }
      acceptBoxIdx(idx, false);
    }

    // Box Pass 0B: admit newly arrived emergencies/alerts (>= 130).
    runNewBoxPhase(false, true);

    // Box Pass 1A: retain within-quota ordinary incumbents (respecting real
    // minimum-lifetime hold & quota dead-band!).
    for (let k = 0; k < incumbentCount; k++) {
      const idx = _boxIncumbents[k];
      if (_sweepPriority[idx] >= ALERT_BOX_PRIORITY) continue;
      const l = _sweepLayerIdx[idx];
      const outside = _sweepOutside[idx] === 1;
      if (outside && acceptedOutsideBoxes >= outsideBoxCap) continue;
      const st = _sweepBoxState[idx];
      const pinned = st && now - st.selectedAt < BOX_MIN_LIFETIME_MS;
      const layerRetentionCap =
        _prevBoxQuotas.get(_boxLayerIds[l]) ?? _boxLayerTargets[l];
      if (_motionState === 'REST') {
        if (selectedBoxCount >= boxCapacity && !pinned) continue;
        if (_boxLayerAccepted[l] >= layerRetentionCap && !pinned) {
          _boxOverQuotaIncumbents = _ensureInt32(
            _boxOverQuotaIncumbents,
            overQuotaCount + 1,
          );
          _boxOverQuotaIncumbents[overQuotaCount++] = idx;
          continue;
        }
      }
      if (checkIncumbentSpacing && !boxRectClear(idx, exitPad)) {
        continue;
      }
      acceptBoxIdx(idx, false);
    }

    // Box Pass 2A: fill under-quota layers up to their entitlement first.
    runNewBoxPhase(false, false);

    // Box Pass 1B: retain over-quota incumbents using leftover capacity before
    // spillover admits replacements.
    if (overQuotaCount > 0 && selectedBoxCount < boxCapacity) {
      for (
        let k = 0;
        k < overQuotaCount && selectedBoxCount < boxCapacity;
        k++
      ) {
        const idx = _boxOverQuotaIncumbents[k];
        const outside = _sweepOutside[idx] === 1;
        if (outside && acceptedOutsideBoxes >= outsideBoxCap) continue;
        if (checkIncumbentSpacing && !boxRectClear(idx, exitPad)) {
          continue;
        }
        acceptBoxIdx(idx, false);
      }
    }

    // Box Pass 2B: spillover remaining capacity across non-exhausted layers.
    runNewBoxPhase(true, true);
    runNewBoxPhase(true, false);

    // Only schedule a cooldown retry when box fill is meaningfully below
    // capacity (< 90%), preventing endless post-stop timer storms.
    if (selectedBoxCount < Math.floor(effectiveBoxBudget * 0.9)) {
      if (Number.isFinite(earliestInsideCooldown)) {
        nextCooldownRetryAt = earliestInsideCooldown;
      }
      if (
        acceptedOutsideBoxes < outsideBoxCap &&
        Number.isFinite(earliestOutsideCooldown) &&
        earliestOutsideCooldown < nextCooldownRetryAt
      ) {
        nextCooldownRetryAt = earliestOutsideCooldown;
      }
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
        const curA = _boxTemporalAlpha(state, now);
        state.fadeStartAlpha = curA > 0.25 ? curA : 0.25;
        state.selected = true;
        state.selectedAt = now;
        state.enterStartedAt = now;
        state.exitStartedAt = Number.NEGATIVE_INFINITY;
        state.lostAt = Number.NEGATIVE_INFINITY;
        state.cooldownUntil = 0;
      }
      state.seenStamp = _paintFrameStamp;
      state.selectedStamp = solveStamp;
      state.lastX = obj.position.x;
      state.lastY = obj.position.y;
      state.lastZ = obj.position.z;
      state.lastBaseHalfW = _sweepBaseHalfW[idx];
      state.lastBaseHalfH = _sweepBaseHalfH[idx];
      state.lastColor = _sweepColor[idx];
      state.lastType = obj.type || '';
      state.lastBracketShape = _sweepBracketShape[idx];
      state.lastAdmissionAlpha = _sweepAdmissionAlpha[idx];
      state.lastSonarFactor = _sweepSonarFactor[idx];
    }

    // 4. Populate visible entity-icon obstacles for 4-corner fanning and build
    // the label cohort strictly from selected box members (T1 ⊂ box set).
    _iconObstacleHash.reset();
    _iconRectCount = 0;
    for (let p = 0; p < _protectedIconCount; p++) {
      _addIconObstacle(
        _protectedIconXs[p],
        _protectedIconYs[p],
        _protectedIconHalfWs[p],
        _protectedIconHalfHs[p],
        _protectedIconLayerIds[p],
        _protectedIconSourceIds[p],
      );
    }
    for (let k = 0; k < selectedBoxCount; k++) {
      const idx = _boxSelectedIndices[k];
      _addIconObstacle(
        _sweepX[idx],
        _sweepY[idx],
        _sweepBaseHalfW[idx],
        _sweepBaseHalfH[idx],
        _boxLayerIds[_sweepLayerIdx[idx]],
        _sweepSourceId[idx],
      );
    }
    // Register every visible orbital satellite as an icon obstacle so newly
    // solved lower-altitude aircraft callouts actively fan away from passing
    // satellites in the first place.
    for (let s = 0; s < _orbitalScreenCount; s++) {
      const r = _orbitalScreenR[s] + 4;
      _addIconObstacle(
        _orbitalScreenX[s],
        _orbitalScreenY[s],
        r,
        r,
        'satellites',
        -1 - s,
      );
    }
    const useRadialSpread =
      cameraTeleported || _labelArbiter.selectedKeys.size === 0;

    const labelCellSize = Math.max(
      24,
      0.8 * Math.sqrt(aEff / Math.max(1, effectiveLabelBudget)),
    );
    const invLabelCell = 1 / labelCellSize;
    const lblCols = Math.max(1, Math.ceil(width * invLabelCell));
    const lblRows = Math.max(1, Math.ceil(height * invLabelCell));
    _ensureLabelCellCapacity(lblCols * lblRows);
    const lblStamp = ++_labelCellStamp;
    let lblUsedCount = 0;

    _solveCandidates.length = 0;
    _cohortByLayerCounts.clear();
    let solveCandCount = 0;

    for (let k = 0; k < selectedBoxCount; k++) {
      const idx = _boxSelectedIndices[k];
      const obj = _sweepObj[idx];
      if (!obj.id && !obj.metric) continue;
      const layerId = _boxLayerIds[_sweepLayerIdx[idx]];
      const srcId = _sweepSourceId[idx];
      const isLabelIncumbent =
        selectedIdentities?.get(layerId)?.has(srcId) || false;
      // Label eligibility (>= 0.2 enter, >= 0.1 hold) is enforced at the
      // callout placement center inside `_buildLabelPlacements`; skip early
      // only if far beyond even an inward-reaching callout.
      const khAlpha = _sweepKeyholeAlpha[idx];
      if (khAlpha <= 0 && !isLabelIncumbent) continue;
      totalLabelEligibleDemand++;

      if (isLabelIncumbent) {
        placementBuildCount++;
        const cand = _materializeCandidate(
          obj,
          _sweepX[idx],
          _sweepY[idx],
          _sweepBaseHalfW[idx],
          _sweepBaseHalfH[idx],
          _sweepColor[idx],
          _sweepSonarLabelFactor[idx],
          _sweepPriority[idx],
          layerId,
          srcId,
          width,
          height,
          keyhole,
          calloutOcclusionRects,
          occupied,
          camPos,
          useRadialSpread
            ? _computeSpreadRank(
                _sweepX[idx],
                _sweepY[idx],
                keyhole,
                labelCellSize,
              )
            : _sweepHash[idx] >>> 8,
          true,
          cameraHeadingRad,
          _iconObstacleHash,
          now,
        );
        if (cand && !candidateMap.has(cand.key)) {
          candidateMap.set(cand.key, cand);
          _solveCandidates[solveCandCount++] = cand;
          _cohortByLayerCounts.set(
            layerId,
            (_cohortByLayerCounts.get(layerId) || 0) + 1,
          );
        }
        continue;
      }

      const lcx = _clamp(
        Math.floor(_sweepX[idx] * invLabelCell),
        0,
        lblCols - 1,
      );
      const lcy = _clamp(
        Math.floor(_sweepY[idx] * invLabelCell),
        0,
        lblRows - 1,
      );
      const lCellId = lcy * lblCols + lcx;
      if (_labelCellGen[lCellId] !== lblStamp) {
        _labelCellGen[lCellId] = lblStamp;
        _labelCellWinner[lCellId] = idx;
        _labelCellUsed[lblUsedCount++] = lCellId;
      } else if (_compareSweepChallengers(idx, _labelCellWinner[lCellId]) < 0) {
        _labelCellWinner[lCellId] = idx;
      }
    }

    for (let u = 0; u < lblUsedCount; u++) {
      const idx = _labelCellWinner[_labelCellUsed[u]];
      const obj = _sweepObj[idx];
      const layerId = _boxLayerIds[_sweepLayerIdx[idx]];
      const srcId = _sweepSourceId[idx];
      placementBuildCount++;
      const cand = _materializeCandidate(
        obj,
        _sweepX[idx],
        _sweepY[idx],
        _sweepBaseHalfW[idx],
        _sweepBaseHalfH[idx],
        _sweepColor[idx],
        _sweepSonarLabelFactor[idx],
        _sweepPriority[idx],
        layerId,
        srcId,
        width,
        height,
        keyhole,
        calloutOcclusionRects,
        occupied,
        camPos,
        useRadialSpread
          ? _computeSpreadRank(
              _sweepX[idx],
              _sweepY[idx],
              keyhole,
              labelCellSize,
            )
          : _sweepHash[idx] >>> 8,
        false,
        cameraHeadingRad,
        _iconObstacleHash,
        now,
      );
      if (cand && !candidateMap.has(cand.key)) {
        candidateMap.set(cand.key, cand);
        _solveCandidates[solveCandCount++] = cand;
        _cohortByLayerCounts.set(
          layerId,
          (_cohortByLayerCounts.get(layerId) || 0) + 1,
        );
      }
    }
    _solveCandidates.length = solveCandCount;

    // Also refresh candidateMap for any fading-out labels still present in the sweep.
    if (_labelArbiter.states.size > _labelArbiter.selectedKeys.size) {
      let fPrevL = -1;
      let fPrevLayerId = '';
      let fPrevRenderSet = null;
      for (let i = 0; i < sweepCount; i++) {
        const l = _sweepLayerIdx[i];
        if (l !== fPrevL) {
          fPrevL = l;
          fPrevLayerId = _boxLayerIds[l];
          fPrevRenderSet = renderIdentities.get(fPrevLayerId) || null;
        }
        if (fPrevRenderSet === null) continue;
        const srcId = _sweepSourceId[i];
        if (!fPrevRenderSet.has(srcId)) continue;
        const obj = _sweepObj[i];
        const key = _detectionKeyForObj(obj, fPrevLayerId, srcId);
        if (candidateMap.has(key)) continue;
        placementBuildCount++;
        const cand = _materializeCandidate(
          obj,
          _sweepX[i],
          _sweepY[i],
          _sweepBaseHalfW[i],
          _sweepBaseHalfH[i],
          _sweepColor[i],
          _sweepSonarLabelFactor[i],
          _sweepPriority[i],
          fPrevLayerId,
          srcId,
          width,
          height,
          keyhole,
          calloutOcclusionRects,
          occupied,
          camPos,
          0,
          true,
          cameraHeadingRad,
          null,
          now,
        );
        if (cand) candidateMap.set(cand.key, cand);
      }
    }

    // 5. Solve labels with radial/world-stable spread, yield-on-overlap,
    // leader non-crossing, and motion soft-conflict hold (no 1.5s evictions).
    const spotlightChangedNow = _spotlightChanged;
    _spotlightChanged = false;
    _labelArbiter.solve(_solveCandidates, {
      capacity: effectiveLabelBudget,
      strategy: _allocationStrategy,
      layerWeights: _layerWeightsMap,
      demandByLayer: _demandByLayer,
      now,
      preserveIncumbents: !cameraTeleported && !spotlightChangedNow,
      spread: 'radial',
      incumbentOverlap: 'yield',
      checkLeaders: true,
      freezeCorners: !cameraTeleported && _motionState !== 'REST',
      holdAllIncumbents: !cameraTeleported && _motionState !== 'REST',
      holdOnMotionConflict: !cameraTeleported && _motionState !== 'REST',
      maxNewAdmissions: maxNewLabels,
      staggerStepMs: isSettle ? MOTION_SETTLE_STAGGER_STEP_MS : 0,
      staggerCapMs: isSettle ? MOTION_SETTLE_STAGGER_CAP_MS : 0,
    });
    if (
      inSettleRamp &&
      (newBoxesAdmitted >= maxNewBoxes ||
        (_labelArbiter.selectedKeys.size < effectiveLabelBudget &&
          solveCandCount > _labelArbiter.selectedKeys.size))
    ) {
      settleRampPending = true;
    }
    if (cameraTeleported) {
      for (const [key, state] of _labelArbiter.states) {
        if (!state.selected) {
          _labelArbiter.states.delete(key);
          _labelArbiter._stateListDirty = true;
        }
      }
    }
    if (
      _labelArbiter.selectedKeys.size <
        Math.floor(effectiveLabelBudget * 0.9) &&
      Number.isFinite(_labelArbiter.nextCooldownRetryAt) &&
      _labelArbiter.nextCooldownRetryAt < nextCooldownRetryAt
    ) {
      nextCooldownRetryAt = _labelArbiter.nextCooldownRetryAt;
    }
    solveMs = performance.now() - solveStarted;
    _lastLabelSolveAt = now;
    _labelSolveDirty = false;
    _lastSolveSnapshot = {
      demandByLayer: Object.fromEntries(_demandByLayer),
      cohortByLayer: Object.fromEntries(_cohortByLayerCounts),
      cohortCount: solveCandCount,
    };
    didSolve = true;

    // Refresh live render identities right after solve so T1 vs T2 brackets match.
    _labelArbiter.liveIdentities(
      { includeFading: true, now },
      _renderIdentities,
    );
    _pruneCandidateCache();

    // 3b. Commit exited/lost BoxStates with interruptible fade-out alpha.
    const activeBoxes = _refreshBoxActiveList();
    for (let i = 0; i < activeBoxes.length; i++) {
      const state = activeBoxes[i];
      if (!state.selected || state.selectedStamp === solveStamp) continue;
      state.fadeStartAlpha = _boxTemporalAlpha(state, now);
      state.selected = false;
      if (state.seenStamp !== _paintFrameStamp) {
        state.lostAt = now;
        state.exitStartedAt = now;
        state.cooldownUntil = 0;
      } else {
        state.lostAt = Number.NEGATIVE_INFINITY;
        state.exitStartedAt = now;
        state.cooldownUntil = now + BOX_FADE_OUT_MS + BOX_COOLDOWN_MS;
      }
    }
    _recycleExpiredBoxStates(now);

    // 6. Paint ambient brackets split cleanly into Sub-Orbital vs Orbital strata.
    for (let k = 0; k < selectedBoxCount; k++) {
      const idx = _boxSelectedIndices[k];
      const state = _sweepBoxState[idx];
      const tempAlpha = state ? _boxTemporalAlpha(state, now) : 1;
      if (tempAlpha <= 0) continue;
      const obj = _sweepObj[idx];
      const layerId = _boxLayerIds[_sweepLayerIdx[idx]];
      const srcId = _sweepSourceId[idx];
      const isT1 = _renderIdentities.get(layerId)?.has(srcId) || false;
      if (calloutsOnly && !isT1) continue;
      const bracketShape = _sweepBracketShape[idx];
      let drawW = _sweepBaseHalfW[idx];
      let drawH = _sweepBaseHalfH[idx];
      let rungAlpha = 1;
      if (!isT1) {
        rungAlpha = 0.6;
        drawW = _t2HalfW(obj.type, drawW, bracketShape);
        drawH = _t2HalfH(obj.type, drawH, bracketShape);
      }
      const spotDim =
        spotlightActive &&
        hasLayerSpotlight(layerId) &&
        _sweepSpotlight[idx] === 0
          ? 0.35
          : 1;
      const rawAlpha =
        _sweepAdmissionAlpha[idx] *
        _sweepSonarFactor[idx] *
        rungAlpha *
        tempAlpha *
        spotDim;
      const alpha = isT1
        ? Math.max(
            rawAlpha,
            Math.min(0.55, _sweepKeyholeAlpha[idx] * 0.9) *
              _sweepSonarFactor[idx] *
              tempAlpha *
              spotDim,
          )
        : rawAlpha;
      const targetBracketMap =
        _sweepStratum[idx] >= STRATUM_ORBITAL
          ? ambientOrbitalPaths
          : ambientPaths;
      if (
        appendBandedBracket(
          targetBracketMap,
          _sweepColor[idx],
          alpha,
          _sweepX[idx],
          _sweepY[idx],
          drawW,
          drawH,
          bracketShape,
        )
      ) {
        if (state) state.paintedStamp = _paintFrameStamp;
        visibleCount++;
        boxCount++;
        _boxesByLayerCounts.set(
          layerId,
          (_boxesByLayerCounts.get(layerId) || 0) + 1,
        );
        if (echoPaths) {
          const echo = awarenessEchoBracket(
            layerId,
            obj.position,
            now,
            alpha,
            ECHO_ALPHA_STEPS,
          );
          if (echo)
            appendCornerBracket(
              (echoPaths[echo.band] ??= new Path2D()),
              _sweepX[idx],
              _sweepY[idx],
              drawW + echo.spreadPx,
              drawH + echo.spreadPx,
            );
        }
        if (obj.type === 'AIR')
          aircraftBracketSectors[
            detectionHorizontalSector(_sweepX[idx], width)
          ]++;
        if (alpha >= 1) bracketOpacityCounts.full++;
        else bracketOpacityCounts.partial++;
      }
    }

    // Also paint fading-out boxes that are still present in the sweep.
    for (let i = 0; i < sweepCount; i++) {
      const state = _sweepBoxState[i];
      if (!state || state.selected) continue;
      const tempAlpha = _boxTemporalAlpha(state, now);
      if (tempAlpha <= 0) continue;
      const obj = _sweepObj[i];
      const layerId = _boxLayerIds[_sweepLayerIdx[i]];
      const srcId = _sweepSourceId[i];
      const hasFadingLabel =
        _renderIdentities.get(layerId)?.has(srcId) || false;
      if (calloutsOnly && !hasFadingLabel) continue;
      const bracketShape = _sweepBracketShape[i];
      const drawW = _t2HalfW(obj.type, _sweepBaseHalfW[i], bracketShape);
      const drawH = _t2HalfH(obj.type, _sweepBaseHalfH[i], bracketShape);
      const alpha =
        _sweepAdmissionAlpha[i] * _sweepSonarFactor[i] * 0.6 * tempAlpha;
      const fadeBracketMap =
        _sweepStratum[i] >= STRATUM_ORBITAL
          ? ambientOrbitalPaths
          : ambientPaths;
      if (
        appendBandedBracket(
          fadeBracketMap,
          _sweepColor[i],
          alpha,
          _sweepX[i],
          _sweepY[i],
          drawW,
          drawH,
          bracketShape,
        )
      ) {
        state.paintedStamp = _paintFrameStamp;
        visibleCount++;
        boxCount++;
        _boxesByLayerCounts.set(
          layerId,
          (_boxesByLayerCounts.get(layerId) || 0) + 1,
        );
      }
    }
  } else {
    // NON-SOLVE FRAME: short-circuit before projection for quiet (T3) contacts,
    // projecting O(B + L) instead of O(N).
    let cachedLayerId = '';
    let cachedBoxMap = null;
    let cachedRenderSet = null;
    for (let i = 0; i < objects.length; i++) {
      const obj = objects[i];
      if (!obj.position) continue;
      const isTracked = obj.skipLabel === true;
      if (obj.pipLod === true && !isTracked) continue;
      const layerId = obj._layerId || 'unknown';
      const sourceId = obj.sourceId ?? obj.id ?? i;
      let state = null;
      let liveForRender = false;
      if (!isTracked) {
        if (layerId !== cachedLayerId) {
          cachedLayerId = layerId;
          cachedBoxMap = _boxStatesByLayer.get(layerId) || null;
          cachedRenderSet = renderIdentities.get(layerId) || null;
        }
        const cached = obj._boxState;
        if (
          cached &&
          cached.active &&
          cached.gen === _boxStateGeneration &&
          cached.layerId === layerId &&
          cached.sourceId === sourceId
        ) {
          state = cached;
        } else {
          if (cached) obj._boxState = null;
          if (cachedBoxMap) {
            state = cachedBoxMap.get(sourceId) || null;
            if (state) obj._boxState = state;
          }
        }
        liveForRender =
          cachedRenderSet !== null && cachedRenderSet.has(sourceId);
        // Satellites still project on non-solve frames so passing orbital icons
        // update the 3D fly-over aperture smoothly at 60 fps.
        if (!state && !liveForRender && obj.type !== 'SAT') continue;
      }

      if (!occluder.isPointVisible(obj.position)) continue;
      const px = obj.position.x;
      const py = obj.position.y;
      const pz = obj.position.z;
      const clipW = vp3 * px + vp7 * py + vp11 * pz + vp15;
      if (clipW <= 0) continue;
      const invW = 1 / clipW;
      const sx =
        ((vp0 * px + vp4 * py + vp8 * pz + vp12) * invW * 0.5 + 0.5) * width;
      const sy =
        (0.5 - (vp1 * px + vp5 * py + vp9 * pz + vp13) * invW * 0.5) * height;

      _baseHalfExtents(obj, camPos, isTracked, _extentScratch);
      const halfW = _extentScratch.halfW;
      const halfH = _extentScratch.halfH;
      if (
        sx < -halfW ||
        sx > width + halfW ||
        sy < -halfH ||
        sy > height + halfH
      ) {
        continue;
      }
      if (obj.type === 'SAT') {
        _recordOrbitalScreen(
          sx,
          sy,
          Math.max(5.5, Math.min(halfW, halfH) * 0.65),
        );
        if (!isTracked && !state && !liveForRender) continue;
      }

      if (obj.depthTested === true) {
        const hidden = _surfaceOcclusion.isHidden(
          layerId,
          sourceId,
          obj.position,
        );
        if ((hidden || _surfaceSuppressedKeys.size > 0) && liveForRender) {
          const key = _detectionKey(layerId, sourceId);
          if (hidden) _surfaceSuppressedKeys.add(key);
          else _surfaceSuppressedKeys.delete(key);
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

      const color = colorFor(resolveTier(obj));
      const keyholeAlpha = keyholeLabelAlphaFromGeometry(sx, sy, keyhole);
      const sonarFactor =
        sonarActive && !isTracked ? sonarSampler.at(sx, sy) : 1;
      const sonarLabelFactor = sonarSampler.label(sonarFactor);
      const admissionAlpha = detectionBracketAlpha(
        obj.type,
        keyholeAlpha,
        keyholeOutsideOpacity,
        cyberMapActive,
      );
      const bracketShape = _bracketShapeFor(obj);

      if (isTracked) {
        const prevAmbient = _lookupBoxState(obj, layerId, sourceId);
        if (prevAmbient) {
          prevAmbient.seenStamp = _paintFrameStamp;
          prevAmbient.selected = false;
          prevAmbient.exitStartedAt = Number.NEGATIVE_INFINITY;
          prevAmbient.lostAt = Number.NEGATIVE_INFINITY;
          prevAmbient.cooldownUntil = 0;
          prevAmbient.paintedStamp = 0;
        }
        _labelArbiter.remove(_detectionKeyForObj(obj, layerId, sourceId));
        const alpha = admissionAlpha * sonarFactor;
        if (
          appendBandedBracket(
            protectedPaths,
            color,
            alpha,
            sx,
            sy,
            halfW,
            halfH,
            bracketShape,
            BRACKET_ALPHA_STEPS,
          )
        ) {
          const pKey = _detectionKey(
            obj.cardSourceId || layerId,
            obj.cardEntryId || sourceId,
          );
          const brRecord = { sx, sy, halfW, halfH, layerId, sourceId };
          _protectedBracketByEntity.set(pKey, brRecord);
          _activeTrackedBracket = brRecord;
          if (obj.cardSourceId && obj.cardEntryId) {
            _protectedBracketByEntity.set(
              _detectionKey(layerId, sourceId),
              brRecord,
            );
          }
          visibleCount++;
          protectedVisibleCount++;
          if (echoPaths) {
            const echo = awarenessEchoBracket(
              layerId,
              obj.position,
              now,
              alpha,
              ECHO_ALPHA_STEPS,
            );
            if (echo)
              appendCornerBracket(
                (echoPaths[echo.band] ??= new Path2D()),
                sx,
                sy,
                halfW + echo.spreadPx,
                halfH + echo.spreadPx,
              );
          }
          if (obj.type === 'AIR')
            aircraftBracketSectors[detectionHorizontalSector(sx, width)]++;
          if (alpha >= 1) bracketOpacityCounts.full++;
          else bracketOpacityCounts.partial++;
        } else {
          bracketOpacityCounts.hidden++;
        }
        continue;
      }

      if (state) {
        state.seenStamp = _paintFrameStamp;
        state.lastX = px;
        state.lastY = py;
        state.lastZ = pz;
        state.lastBaseHalfW = halfW;
        state.lastBaseHalfH = halfH;
        state.lastColor = color;
        state.lastType = obj.type || '';
        state.lastBracketShape = bracketShape;
        state.lastAdmissionAlpha = admissionAlpha;
        state.lastSonarFactor = sonarFactor;
      }

      const tempAlpha = state ? _boxTemporalAlpha(state, now) : 1;
      const isSpotMatchNonSolve =
        spotlightActive &&
        hasLayerSpotlight(layerId) &&
        isSpotlightMatch(layerId, sourceId, obj);
      const spotDimNonSolve =
        spotlightActive && hasLayerSpotlight(layerId) && !isSpotMatchNonSolve
          ? 0.35
          : 1;
      if (tempAlpha > 0 && (!calloutsOnly || liveForRender)) {
        let drawW = halfW;
        let drawH = halfH;
        let rungAlpha = 1;
        if (!liveForRender) {
          rungAlpha = 0.6;
          drawW = _t2HalfW(obj.type, drawW, bracketShape);
          drawH = _t2HalfH(obj.type, drawH, bracketShape);
        }
        const rawAlpha =
          admissionAlpha *
          sonarFactor *
          rungAlpha *
          tempAlpha *
          spotDimNonSolve;
        const alpha = liveForRender
          ? Math.max(
              rawAlpha,
              Math.min(0.55, keyholeAlpha * 0.9) *
                sonarFactor *
                tempAlpha *
                spotDimNonSolve,
            )
          : rawAlpha;
        const nonSolveBracketMap =
          obj.type === 'SAT' || isSpotMatchNonSolve
            ? ambientOrbitalPaths
            : ambientPaths;
        if (
          appendBandedBracket(
            nonSolveBracketMap,
            color,
            alpha,
            sx,
            sy,
            drawW,
            drawH,
            bracketShape,
          )
        ) {
          if (state) state.paintedStamp = _paintFrameStamp;
          visibleCount++;
          boxCount++;
          _boxesByLayerCounts.set(
            layerId,
            (_boxesByLayerCounts.get(layerId) || 0) + 1,
          );
          if (echoPaths) {
            const echo = awarenessEchoBracket(
              layerId,
              obj.position,
              now,
              alpha,
              ECHO_ALPHA_STEPS,
            );
            if (echo)
              appendCornerBracket(
                (echoPaths[echo.band] ??= new Path2D()),
                sx,
                sy,
                drawW + echo.spreadPx,
                drawH + echo.spreadPx,
              );
          }
          if (obj.type === 'AIR')
            aircraftBracketSectors[detectionHorizontalSector(sx, width)]++;
          if (alpha >= 1) bracketOpacityCounts.full++;
          else bracketOpacityCounts.partial++;
        }
      }

      if (liveForRender) {
        const layerWeight = layerWeightFor(layerId, altitude);
        const priority = _semanticPriority(
          obj,
          layerWeight,
          isSpotMatchNonSolve,
        );
        placementBuildCount++;
        const cand = _materializeCandidate(
          obj,
          sx,
          sy,
          halfW,
          halfH,
          color,
          sonarLabelFactor,
          priority,
          layerId,
          sourceId,
          width,
          height,
          keyhole,
          calloutOcclusionRects,
          occupied,
          camPos,
          0,
          true,
          cameraHeadingRad,
          null,
          now,
        );
        if (cand && !candidateMap.has(cand.key)) {
          candidateMap.set(cand.key, cand);
        }
      }
    }
    _occlusionProbe.endFrame();
  }

  // Reproject lost/exiting BoxStates whose contacts disappeared from the viewport/limb.
  const activeBoxesNow = _refreshBoxActiveList();
  for (let i = 0; i < activeBoxesNow.length; i++) {
    const state = activeBoxesNow[i];
    if (state.seenStamp === _paintFrameStamp) continue;
    if (state.selected && !Number.isFinite(state.lostAt)) {
      state.fadeStartAlpha = _boxTemporalAlpha(state, now);
      state.selected = false;
      state.lostAt = now;
      state.exitStartedAt = now;
      state.cooldownUntil = 0;
    }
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
    const clipW = vp3 * px + vp7 * py + vp11 * pz + vp15;
    if (clipW <= 0) continue;
    const invW = 1 / clipW;
    const sx =
      ((vp0 * px + vp4 * py + vp8 * pz + vp12) * invW * 0.5 + 0.5) * width;
    const sy =
      (0.5 - (vp1 * px + vp5 * py + vp9 * pz + vp13) * invW * 0.5) * height;
    const drawW = _t2HalfW(
      state.lastType,
      state.lastBaseHalfW,
      state.lastBracketShape,
    );
    const drawH = _t2HalfH(
      state.lastType,
      state.lastBaseHalfH,
      state.lastBracketShape,
    );
    if (
      sx < -drawW ||
      sx > width + drawW ||
      sy < -drawH ||
      sy > height + drawH
    ) {
      continue;
    }
    const alpha =
      state.lastAdmissionAlpha * state.lastSonarFactor * 0.6 * tempAlpha;
    const lostBracketMap =
      state.lastType === 'SAT' ? ambientOrbitalPaths : ambientPaths;
    if (
      appendBandedBracket(
        lostBracketMap,
        state.lastColor || _theme.line,
        alpha,
        sx,
        sy,
        drawW,
        drawH,
        state.lastBracketShape,
      )
    ) {
      state.paintedStamp = _paintFrameStamp;
      visibleCount++;
      boxCount++;
      _boxesByLayerCounts.set(
        state.layerId,
        (_boxesByLayerCounts.get(state.layerId) || 0) + 1,
      );
    }
  }

  const fade = acquireAlpha(_enableTime, now, FADE_MS);
  _bracketPresentationAlpha = fade * bracketPresentationOpacity;
  for (let i = 0; i < 16; i++) _lastPaintedVP[i] = viewProjection[i];
  _hasLastPaintedVP = true;

  // Brackets now paint on the shared normal-blend lane via `_paintCalloutLane`
  // using the unified Light-Casing stroke, so the screen-blended sensor surface
  // carries only scanlines, echoes, and the optional debug banner.
  if (echoPaths) {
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
  }
  _ctx.lineWidth = 1;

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
        if (!held.has(key)) _surfaceSuppressedKeys.delete(key);
    }
  }

  // Per-frame cross-tier + HUD chrome check: never paint a detection callout
  // over visible worldOverlay cards (`frame.occupied`) or HUD chrome
  // (`calloutOcclusionRects`). If the active corner collides, dodge to a clear
  // alternate placement immediately; if every corner is blocked, suppress
  // immediately instead of overlapping the card or chrome.
  let blockedAnimatingCount = 0;
  _calloutCount = 0;
  const checkRect = _paintCheckRect;
  const rectHardBlocked = (rect, cand) => {
    if (
      calloutOcclusionRects.length > 0 &&
      rectIntersectsAny(rect, calloutOcclusionRects)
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
    return false;
  };
  const siblingOverlapInset = _motionState !== 'REST' ? 2 : 0;
  const rectOverlapsSibling = (rect) => {
    for (let j = 0; j < _calloutCount; j++) {
      const other = _calloutPool[j];
      if (
        rect.x + siblingOverlapInset < other.x + other.w &&
        rect.x + rect.w - siblingOverlapInset > other.x &&
        rect.y + siblingOverlapInset < other.y + other.h &&
        rect.y + rect.h - siblingOverlapInset > other.y
      ) {
        return true;
      }
    }
    return false;
  };
  const rectBlocked = (rect, cand) =>
    rectHardBlocked(rect, cand) || rectOverlapsSibling(rect);
  // Drop the callout replay buffer immediately when the detectable field is
  // empty (even while the last disappearing bracket completes its 120 ms lost
  // fade), so no callsign ever paints after the last data layer goes empty.
  if (objects.length > 0) {
    for (let i = 0; i < renderEntries.length; i++) {
      const entry = renderEntries[i];
      const cand = entry.candidate;
      // Strict coherence invariant (`paintedCallouts ⊆ paintedBrackets`): never
      // emit a callout on a frame where its contact's bracket was not painted
      // (e.g. lost contact finished its 120 ms fade, stagger delay, or band 0).
      const boxState =
        _boxStatesByLayer.get(cand.layerId)?.get(cand.sourceId) || null;
      if (!boxState || boxState.paintedStamp !== _paintFrameStamp) continue;
      // While the camera is moving, never replay a fading callout's stale
      // screen-space `lastPlacement` once its candidate dropped out of view or
      // slid behind UI chrome (prevents detached callouts over empty ocean).
      if (
        !entry.selected &&
        _motionState !== 'REST' &&
        !candidateMap.has(cand.key)
      ) {
        continue;
      }
      // Check actual painted rect (including any active corner-slide shift).
      let placement = entry.placement;
      checkRect.x = placement.rect.x;
      checkRect.y = placement.rect.y;
      checkRect.w = placement.rect.w;
      checkRect.h = placement.rect.h;
      if (Number.isFinite(entry.slideT) && entry.slideT < 1) {
        const inv = 1 - entry.slideT;
        const ease = 1 - inv * inv * inv;
        const toDx = placement.cardX - cand.screenX;
        const toDy = placement.cardY - cand.screenY;
        const curDx = entry.slideFromDx + (toDx - entry.slideFromDx) * ease;
        const curDy = entry.slideFromDy + (toDy - entry.slideFromDy) * ease;
        checkRect.x = cand.screenX + curDx;
        checkRect.y = cand.screenY + curDy;
      }
      const hardBlocked = rectHardBlocked(checkRect, cand);
      const siblingBlocked = !hardBlocked && rectOverlapsSibling(checkRect);
      let softYieldAlpha = 1;
      if (hardBlocked) {
        // First see if snapping out of an in-flight slide clears the blocker.
        if (
          Number.isFinite(entry.slideT) &&
          entry.slideT < 1 &&
          !rectBlocked(placement.rect, cand)
        ) {
          entry.slideT = 1;
        } else {
          // Try an alternate clear side for hard chrome / higher-lane card blockers.
          let dodged = null;
          const alts = cand.placements;
          if (Array.isArray(alts)) {
            for (let p = 0; p < alts.length; p++) {
              const alt = alts[p];
              if (alt === placement || !alt?.rect) continue;
              if (!rectBlocked(alt.rect, cand)) {
                dodged = alt;
                break;
              }
            }
          }
          if (dodged) {
            entry.placement = dodged;
            entry.slideT = 1;
          } else {
            // Hard UI/card block suppresses immediately without triggering a
            // self-perpetuating 30 Hz solve storm on parked frames.
            continue;
          }
        }
      } else if (siblingBlocked || entry.motionYield === true) {
        // Single visibility authority: never trigger `_labelSolveDirty = true`
        // from paint frames (eliminates the 30 Hz parked-camera solve storm!).
        // Smoothly dip transient overlaps during motion over 140 ms instead of
        // abrupt 1-frame blinking.
        if (_motionState !== 'REST') {
          softYieldAlpha = _advanceSoftYieldAlpha(cand.key, 0, now);
          if (softYieldAlpha > 0.001) blockedAnimatingCount++;
          else continue;
        } else {
          continue;
        }
      } else {
        softYieldAlpha = _advanceSoftYieldAlpha(cand.key, 1, now);
        if (softYieldAlpha < 0.999) blockedAnimatingCount++;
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
        if (duplicateNearby) continue;
      }
      _stashCallout(entry, fade, keyhole, softYieldAlpha);
    }
  }
  if (_blockedCalloutSince.size > 0) {
    for (const key of _blockedCalloutSince.keys()) {
      if (!_labelArbiter.states.has(key)) _blockedCalloutSince.delete(key);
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
    ambientLabelBudget > 0 ? selectedCount / ambientLabelBudget : 0;
  const labelLimit =
    ambientLabelBudget > 0 && selectedCount >= ambientLabelBudget
      ? 'budget'
      : didSolve &&
          totalLabelEligibleDemand <= ambientLabelBudget &&
          selectedCount >= totalLabelEligibleDemand
        ? 'demand'
        : !didSolve && _lastDiagnostics?.labelLimit
          ? _lastDiagnostics.labelLimit
          : 'collision';

  if (didSolve || !_lastDiagnostics) {
    const arbiterDiagnostics = _labelArbiter.diagnostics() || {};
    _lastDiagnostics = {
      profile: MODE_LABELS[_mode],
      densityPct: _densityPct,
      allocationStrategy: _allocationStrategy,
      viewScale: viewScaleForAltitude(altitude),
      viewRegime,
      boxBudget: collectiveBoxBudget,
      boxCount,
      boxesByLayer: Object.fromEntries(_boxesByLayerCounts),
      contactCount,
      motionState: _motionState,
      labelFill,
      labelLimit,
      candidateCount: _lastSolveSnapshot.cohortCount,
      observationCount: sampledCount,
      candidatesByLayer: _lastSolveSnapshot.cohortByLayer,
      demandByLayer: _lastSolveSnapshot.demandByLayer,
      cohortByLayer: _lastSolveSnapshot.cohortByLayer,
      cohortCount: _lastSolveSnapshot.cohortCount,
      placementBuildCount,
      selectedCount,
      fadingCount,
      didSolve,
      visibleCount,
      bracketOpacityCounts,
      aircraftBracketSectors,
      bracketPresentationOpacity,
      protectedVisibleCount,
      collectiveLabelBudget,
      ambientLabelBudget,
      labelsByLayer: arbiterDiagnostics.labelsByLayer || {},
      entitlementByLayer: arbiterDiagnostics.quotas || {},
      labeledKeys: Array.from(_labelArbiter.selectedKeys),
      labelAlphaByKey: Object.fromEntries(
        renderEntries.map((entry) => [
          entry.candidate.key,
          entry.temporalAlpha *
            keyholeLabelAlphaFromGeometry(
              entry.placement.centerX,
              entry.placement.centerY,
              keyhole,
            ),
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
    _lastDiagnostics.boxCount = boxCount;
    const diagBoxes = _lastDiagnostics.boxesByLayer;
    for (const key in diagBoxes) diagBoxes[key] = 0;
    _boxesByLayerCounts.forEach((count, layerId) => {
      diagBoxes[layerId] = count;
    });
    _lastDiagnostics.contactCount = contactCount;
    _lastDiagnostics.motionState = _motionState;
    _lastDiagnostics.labelFill = labelFill;
    _lastDiagnostics.labelLimit = labelLimit;
    _lastDiagnostics.placementBuildCount = placementBuildCount;
    _lastDiagnostics.observationCount = sampledCount;
    _lastDiagnostics.selectedCount = selectedCount;
    _lastDiagnostics.fadingCount = fadingCount;
    _lastDiagnostics.didSolve = false;
    _lastDiagnostics.visibleCount = visibleCount;
    _lastDiagnostics.bracketOpacityCounts = bracketOpacityCounts;
    _lastDiagnostics.aircraftBracketSectors = aircraftBracketSectors;
    _lastDiagnostics.bracketPresentationOpacity = bracketPresentationOpacity;
    _lastDiagnostics.protectedVisibleCount = protectedVisibleCount;
  }

  _drawScanlines(width, height, now);
  _drawModeBanner(visibleCount, sampledCount);
  _releaseSweepRefs();
  return {
    didSolve,
    solveMs,
    fadingCount,
    animatingCount: totalAnimatingLabels,
    animatingBoxCount,
    solvePending: _labelSolveDirty || settleRampPending,
    nextCooldownRetryAt,
  };
}
