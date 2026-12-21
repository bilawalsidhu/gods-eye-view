import { alignOverlayAnchor } from './pixelSnap.js';
import {
  HOST_OCCLUDER_SELECTOR,
  HUD_TEXT_SELECTOR,
  WORLD_OVERLAY_OCCLUDER_SELECTORS,
} from './worldOverlayChrome.js';
import { setClickCardHitTest } from '../data/pickRegistry.js';
export { WORLD_OVERLAY_OCCLUDER_SELECTORS } from './worldOverlayChrome.js';
import {
  createCyberSonarSampler,
  isCyberContactSonarActive as isCyberSonarActive,
  CYBER_SONAR_RENDER_INTERVAL_MS,
} from '../cyberSonar.js';
import { getKeyholeFadeTuning, getKeyholeGeometry } from '../celestialRing.js';
import { styleStagesOf } from '../styles/styleStages.js';
import {
  TUBE_ANCHOR_CULL_RADIUS,
  TUBE_OVERLAY_CLIP_RADIUS,
  apertureCircle,
  createSensorOptics,
  insideAperture,
  readSensorOptics,
  warpScenePixel,
} from '../styles/sensorWarp.js';
import { BoundedCohort, stableIdentityHash } from '../data/detectionCohort.js';
import {
  LabelArbiter,
  LABEL_ARBITER_TIMING,
  SpatialHash,
} from '../data/labelArbiter.js';
import {
  altitudeFade,
  createOverlayLayout,
  createOverlayPlacement,
  destroyWorldOverlayDraw,
  distanceFade,
  distanceScale,
  getWorldOverlayDrawTheme,
  measureOverlayEntry,
  paintOverlayEntry,
  placementVariants,
  setWorldOverlayDrawTheme,
  setWorldOverlayGlassWeight,
  truncateOverlayTitle,
} from './worldOverlayDraw.js';
import { overlayGlassWeight } from '../data/spatialHierarchy.js';
import {
  MAX_SOURCE_COHORT_LIMIT,
  NATIVE_CARD_STYLE,
  WORLD_OVERLAY_STYLE,
} from './worldOverlayTokens.js';
import { overlayPixelRatio, watchTouchOnly } from './canvasPixelRatio.js';
import { t } from '../i18n/index.js';
import {
  canvasOf,
  findCamera,
  findFrame,
  findQuery,
} from '../render/rendererOf.js';
import { hypot3 } from '../geo/vector.js';

/**
 * @module worldOverlay
 * @description Shared screen-space renderer/scheduler for world-anchored
 * labels and cards. Sources own data, business rules, and bounded candidate
 * generation; this host owns projection, final placement, paint, and hits.
 */

const ROOT_ID = 'world-overlay-root';
const CANVAS_ID = 'world-overlay-canvas';
const DETECTION_SURFACE_ID = 'world-overlay-detection-surface';
const SURFACE_CANVAS_ID = 'world-overlay-surface-canvas';
const PAINT_TARGET_SHARED = 'shared';
const PAINT_TARGET_DETECTION = 'detection';
const PAINT_TARGET_SURFACE = 'surface';
const OCCLUDER_PADDING_PX = 6;
const OCCLUDER_REFRESH_MS = 100;
const DEFAULT_COHORT_LIMIT = 256;
const DEFAULT_COLLISION_CAPACITY = 96;
// Phase 4 adds CCTV's shipped 40-card ambient tier to Phase 3's two 96-card
// infrastructure budgets, FIRMS' 18, and the vessel selector's configured
// 900-row absolute ceiling. Runtime vessel demand is the much smaller 118px
// viewport grid (112 at 1600x900, 170 at full HD). This aggregate
// work-conserving ceiling preserves every source's shipped cap; pinned and
// active/protected entries bypass it.
export const AMBIENT_CARD_COLLISION_CAPACITY = 1150;
const DEFAULT_MOVING_SOLVE_MS = 125;
const VALID_VARIANTS = new Set([
  'label',
  'track',
  'card',
  'thumbnail',
  'selected',
  'tracked',
]);

/** Stable logical bottom-to-top paint order across the host-owned surfaces. */
export const WORLD_OVERLAY_PAINT_LANES = Object.freeze([
  'surface-marker',
  'detection',
  'ambient-label',
  'ambient-track',
  'ambient-card',
  'thumbnail',
  'selected',
  'tracked',
]);

const PAINT_LANE_INDEX = new Map(
  WORLD_OVERLAY_PAINT_LANES.map((lane, index) => [lane, index]),
);
const SURFACE_MARKER_LANE = PAINT_LANE_INDEX.get('surface-marker');
const DETECTION_LANE = PAINT_LANE_INDEX.get('detection');

/**
 * Whether a `surface-marker` entry paints on the lazy z4 surface canvas
 * (strictly below z5 detection). Ambient CCTV thumbnails stay logically in the
 * `surface-marker` lane so they preserve 0.35x live-contact dimming and never
 * occupy callout collision rects, while `paintFrame` paints them on the z6
 * shared canvas strictly after `detection` custom lanes (including street-
 * traffic `detection-surface-brackets`) and strictly before `ambient-label`
 * custom lanes (`detection-callouts` for live Flights/Vessels/Satellites).
 */
function usesSurfaceMarkerCanvas(entry, lane) {
  return lane === SURFACE_MARKER_LANE && entry?.variant !== 'thumbnail';
}

/** @typedef {{x:number,y:number,w:number,h:number}} OverlayRect */
/**
 * @typedef {object} WorldOverlayEntry
 * @property {string} id Stable identity within the source.
 * @property {string} source Owning source id.
 * @property {{x: number, y: number, z: number}|function():{x: number, y: number, z: number}} position
 *   ECEF metres.
 * @property {'label'|'track'|'card'|'thumbnail'|'selected'|'tracked'} variant
 * @property {string} [accessibilityLabel] Accessible name for an actionable card.
 * @property {string} [activationStatus] What its activation announces, where
 *   "Focusing {accessibilityLabel}" would not read right.
 * @property {function():*} [activate] Keyboard/assistive activation callback.
 */
/**
 * @typedef {object} WorldOverlaySourceOptions
 * @property {boolean} [visible=true]
 * @property {boolean} [hideInCockpit=false]
 * @property {number} [alpha=1]
 * @property {number} [cohortLimit=256] Ambient surplus retained per domain.
 * @property {number} [collisionCapacity=96] Shared domain paint budget.
 * @property {number} [maxVisible=Infinity] Source ceiling within a shared domain.
 * @property {boolean} [moving=false] Enables bounded interval re-solves.
 * @property {number} [solveIntervalMs=125]
 * @property {function(Set<string>):void} [onVisibilityChange] Painted entry ids,
 *   reported only on membership changes. The borrowed Set is read-only.
 */

/**
 * The scene object the host was given (a viewer): its `container` and
 * `canvas` place and size the overlay, and the renderer's ports drawing it
 * project, cull and drive the frames.
 * @type {object|null}
 */
let _viewer = null;
/** @type {import('../render/contract/camera').CameraPort|null} */
let _camera = null;
/** @type {import('../render/contract/frame').FramePort|null} */
let _frame = null;
/** @type {import('../render/contract/query').QueryPort|null} */
let _query = null;
/** The eye this frame, ECEF metres, and its height above the ellipsoid. */
const _eye = { x: 0, y: 0, z: 0 };
let _eyeHeight = Number.NaN;
/** @type {HTMLElement|null} */
let _root = null;
/** @type {HTMLCanvasElement|null} */
let _canvas = null;
/** @type {CanvasRenderingContext2D|null} */
let _ctx = null;
/**
 * The focusable mirror of painted actionable cards, as its view renders it:
 * `{owner, items, status, announced}`, or null without a host. `announced`
 * counts accepted focuses, so a repeated announcement is spoken again. Subscribers (the
 * application shell, which publishes it to a store) receive every change;
 * the module itself needs no Vue, for the portable transit entry.
 * @type {?{owner: object, items: object[], status: string, announced: number}}
 */
let _actions = null;
const _actionsListeners = new Set();
let _accessibilitySignature = '';
const _accessibleActivatorByKey = new Map();
/** @type {HTMLCanvasElement|null} Host-owned surface-marker canvas (z4, below detection z5 & shared z6). */
let _surfaceCanvas = null;
/** @type {CanvasRenderingContext2D|null} */
let _surfaceCtx = null;
/** @type {HTMLCanvasElement|null} Host-owned detection blend-isolation surface. */
let _detectionSurface = null;
/** @type {CanvasRenderingContext2D|null} */
let _detectionCtx = null;
/** @type {Function|null} */
let _removePostRender = null;
/** @type {Function|null} */
let _removeMoveEnd = null;
let _resizeObserver = null;
let _mutationObserver = null;
let _observedOccluderElements = new WeakSet();
let _occluderRefreshTimer = null;
let _sonarRenderTimer = null;
let _cockpitModeHandler = null;
let _styleChangeHandler = null;
let _visionChangeHandler = null;
let _cockpitVisionActive = false;
let _windowResizeHandler = null;
/** Stops watching for a fine pointer attached or taken away (`watchTouchOnly`). */
let _stopTouchOnlyWatch = null;
let _cockpitActive = false;
/**
 * Set by `destroyWorldOverlay` when it actually tore a host down, and cleared
 * by `initWorldOverlay`. A torn-down host must not be resurrected by a late
 * source callback, so every mutating export short-circuits while this is true.
 * Destroying before the first init leaves it false, so pre-init buffering
 * keeps working.
 */
let _destroyed = false;
let _resizeDirty = true;
let _occludersDirty = true;
let _solveDirty = true;
let _canvasNeedsClear = true;
let _detectionSurfaceNeedsClear = true;
let _surfaceCanvasNeedsClear = true;
/**
 * Whether the shared canvas and the detection surface are displayed. Each is
 * `display: none` while it holds no ink: an empty canvas is transparent, so
 * hiding it changes nothing on screen, and a hidden one costs the compositor
 * no full-screen layer. Each is shown in the same task as, and before, the
 * draw that puts ink on it. The style is written only on a change.
 */
let _canvasShown = false;
let _detectionSurfaceShown = false;
/**
 * Whether the detection surface's backing store holds pixels a painter put
 * there: set when a detection painter runs, cleared only when the surface is
 * really cleared, resized or given back. Held frames show it by this, not by
 * the needs-clear flag.
 */
let _detectionSurfaceInk = false;
/** Whether this frame's paint has put anything on the shared canvas yet. */
let _sharedInk = false;
let _occludersUpdatedAt = Number.NEGATIVE_INFINITY;
let _canvasWidth = 0;
let _canvasHeight = 0;
let _canvasDpr = 1;
/** Non-painting observers notified whenever annotation callout bounds publish. */
const _annotationCalloutRectListeners = new Set();
/**
 * Monotonic per-frame identity. Pooled candidate/rectangle records carry the
 * stamp of the frame that last published them, which replaces the per-frame
 * `Map.clear()` + refill cycle that reallocated a hash table every frame.
 */
let _frameStamp = 0;

/** @type {Map<string, object>} */
const _sources = new Map();
/** @type {Array<object>} Append-only iteration order for `_sources`. */
const _sourceList = [];
/** @type {Map<string, object>} Source-owned painters hosted in fixed lanes. */
const _customPaintLanes = new Map();
/** @type {Array<object>} Stable registration order for custom painters. */
const _customPaintLaneList = [];
/** @type {Map<string, object>} */
const _domains = new Map();
/** @type {Array<object>} Append-only iteration order for `_domains`. */
const _domainList = [];
/** @type {Map<string, object>} */
const _records = new Map();
/**
 * A record's ECEF position. A class, not a literal: its fields take doubles
 * from the first write in place, which keeps the projection pass from
 * allocating per candidate.
 */
class Position {
  constructor() {
    this.x = 0.5;
    this.y = 0.5;
    this.z = 0.5;
    this.x = 0;
    this.y = 0;
    this.z = 0;
  }
}

class ScreenPoint {
  constructor() {
    this.x = 0.5;
    this.y = 0.5;
    this.x = 0;
    this.y = 0;
  }
}

class PlacementInput {
  constructor() {
    this.anchorX = 0.5;
    this.anchorY = 0.5;
    this.width = 0.5;
    this.height = 0.5;
    this.viewportWidth = 0;
    this.viewportHeight = 0;
    this.gap = 12.5;
    this.gapX = 12.5;
    this.gapY = 12.5;
    this.preferred = 'auto';
    this.leaderOffset = 0.5;
    this.leaderOffsetX = 0.5;
    this.leaderOffsetY = 0.5;
    this.verticalOnly = false;
    this.viewportMargin = 4;
    this.anchorX = 0;
    this.anchorY = 0;
    this.width = 0;
    this.height = 0;
    this.gap = 12;
    this.gapX = 12;
    this.gapY = 12;
    this.leaderOffset = 0;
    this.leaderOffsetX = 0;
    this.leaderOffsetY = 0;
  }
}

class PaintRect {
  constructor() {
    this.anchorX = 0.5;
    this.anchorY = 0.5;
    this.x = 0.5;
    this.y = 0.5;
    this.w = 0.5;
    this.h = 0.5;
    this.anchorX = 0;
    this.anchorY = 0;
    this.x = 0;
    this.y = 0;
    this.w = 0;
    this.h = 0;
    this.sourceId = '';
    this.entryId = '';
    this.entry = null;
    this.key = '';
    this.stamp = 0;
  }
}

class PaintItem {
  constructor() {
    this.record = null;
    this.placement = null;
    this.temporalAlpha = 1.0;
    this.selected = false;
    this.lane = 0;
    this.zIndex = 0;
    this.key = '';
    this.collisionHidden = false;
    this.yieldAlpha = 1.0;
    this.stamp = 0;
  }
}

class DistanceOptions {
  constructor() {
    this.minDistance = 0.0;
    this.maxDistance = Number.POSITIVE_INFINITY;
    this.fadeStartRatio = 0.7;
  }
}

class AltitudeOptions {
  constructor() {
    this.minAltitude = Number.NEGATIVE_INFINITY;
    this.fadeStart = Number.POSITIVE_INFINITY;
    this.fadeEnd = Number.POSITIVE_INFINITY;
  }
}

/** Portable detection-bracket hook: `fn(sourceId, entryId, out)` fills `{ halfW, halfH, side, rect }`. */
let _protectedBracketLookup = null;
/** Portable live air/maritime/orbital contact overlap hook: `fn(rect) => boolean`. */
let _liveContactLookup = null;
let _surfaceBracketMaskSourceId = null;
const _surfaceBracketMaskQuad = {
  tl: { x: 0, y: 0, z: 0 },
  tr: { x: 0, y: 0, z: 0 },
  br: { x: 0, y: 0, z: 0 },
  bl: { x: 0, y: 0, z: 0 },
};
const _bracketProbeRect = { x: 0.0, y: 0.0, w: 0.0, h: 0.0 };
const _bracketProbe = {
  halfW: 0.0,
  halfH: 0.0,
  side: '',
  rect: _bracketProbeRect,
};
const _morphPaintPlacement = createOverlayPlacement();
const _solveOptions = {
  capacity: 0,
  demandByLayer: null,
  limitsByLayer: null,
  obstacles: null,
  obstacleCount: 0,
  incumbentOverlap: 'yield',
  now: 0,
  collectDiagnostics: false,
};
let _activeMorphCount = 0;
/** Column-major projection × view, this frame. */
const _scratchViewProjection = new Float64Array(16);
const _viewProjectionScalars = {};
const _viewport = { width: 0, height: 0 };
/**
 * The horizon test handed to custom paint lanes and used by the projection
 * pass: the renderer's own (`query.isOccluded`), from this frame's eye.
 */
const _horizon = Object.freeze({
  isPointVisible: (position) => !_query?.isOccluded(position),
  /**
   * `isPointVisible` of the point in `xyz[0..2]`, read once by its caller:
   * the renderer's numeric test where it has one, else its own, through a
   * kept point.
   */
  isPointVisibleAt: (xyz) => {
    if (!_query) return true;
    if (typeof _query.isOccludedAt === 'function')
      return !_query.isOccludedAt(xyz);
    _horizonPoint.x = xyz[0];
    _horizonPoint.y = xyz[1];
    _horizonPoint.z = xyz[2];
    return !_query.isOccluded(_horizonPoint);
  },
  /**
   * The renderer's numbers for its numeric test (`horizonInto`) into
   * `out[0..6]`, for a caller testing many points for this eye; false where
   * the renderer has none.
   */
  horizonInto: (out) =>
    typeof _query?.horizonInto === 'function' && _query.horizonInto(out),
});
/** `_horizon.isPointVisibleAt`'s point for a renderer without `isOccludedAt`. */
const _horizonPoint = { x: 0, y: 0, z: 0 };
let _occluder = null;
/** Cached keyhole geometry, versioned by both its box and shared tuning. */
let _keyhole = null;
let _keyholeWidth = -1;
let _keyholeHeight = -1;
let _keyholeFadeRatio = Number.NaN;
let _keyholeOutsideOpacity = Number.NaN;
let _layoutRevision = 0;

const _uiOcclusionRects = [];
const _calloutUiRects = [];
const _emptyAnnotationRects = Object.freeze([]);
const _annotationCalloutRects = { rects: _emptyAnnotationRects, count: 0 };
const _uiOcclusionRectPool = [];
const AMBIENT_LABEL_LANE = PAINT_LANE_INDEX.get('ambient-label');
const AMBIENT_TRACK_LANE = PAINT_LANE_INDEX.get('ambient-track');
const AMBIENT_CARD_LANE = PAINT_LANE_INDEX.get('ambient-card');
const OBSTACLE_INFLATE_PX = 6;
const OBSTACLE_ALPHA_MIN = 0.35;
// Drawn marker discs are obstacles to surface-marker labels only: just over
// that lane, under every other.
const MARKER_OBSTACLE_LANE = SURFACE_MARKER_LANE + 0.5;
/** A marker moves this far on screen (CSS px) before labels are solved again. */
const MARKER_OBSTACLE_MOVE_PX = 0.5;
/** Drawn marker discs by source: `{xy, count, halfExtent}`. */
const _markerObstacles = new Map();
let _markerObstacleRevision = 0;
const YIELD_FADE_MS = 150;
const _domainSolveOrder = [];
const _domainObstacles = [];
const _domainObstaclePool = [];
const _cardYieldSpatial = new SpatialHash(48);
const _groupYieldSpatial = new SpatialHash(48);
const _acceptedDeclutterSpatial = new SpatialHash(48);
const _occupiedSpatial = new SpatialHash(48);
let _activeYieldFadeCount = 0;
let _anyRecordYielded = false;
let _pendingCameraMoveEnd = false;
let _prevCamX = 0;
let _prevCamY = 0;
let _prevCamZ = 0;
let _hasPrevCam = false;
let _cameraTeleported = false;
const CAMERA_TELEPORT_MIN_M = 250_000;
const CAMERA_TELEPORT_ALT_RATIO = 0.35;
let _overlayCooldownTimer = null;
let _overlayCooldownAt = Number.POSITIVE_INFINITY;
let _nextDomainCooldownAt = Number.POSITIVE_INFINITY;
let _nextRecordUid = 1;

/**
 * The optics the picture is drawn through this frame (`styles/sensorWarp.js`):
 * a sensor style's barrel lens, which every projected anchor follows, and the
 * NVG / FLIR tube, outside which nothing is placed, painted or hit.
 */
const _sensor = createSensorOptics();

/** Shared, allocation-free frame contract passed to custom paint lanes. */
const _customPaintFrame = {
  canvas: null,
  surface: null,
  ctx: null,
  width: 0,
  height: 0,
  dpr: 1,
  timestamp: 0,
  viewProjectionMatrix: _scratchViewProjection,
  viewProjection: _viewProjectionScalars,
  cameraPosition: null,
  /** The eye's height above the ellipsoid (m), from the camera port's pose. */
  cameraHeight: Number.NaN,
  /** Camera heading in radians clockwise from north (0 when north-up). */
  cameraHeading: 0,
  cameraMoveEnd: false,
  cameraTeleported: false,
  occluder: null,
  keyhole: null,
  // The sensor optics: lanes that project their own anchors warp them with
  // its lens and keep them inside its tube.
  sensor: _sensor,
  // Anchored custom glyphs yield to the same below-host chrome as entries.
  overlapsHardUi: (rect) =>
    overlayRectIntersectsAnyHard(rect, _uiOcclusionRects),
  // Static surface-marker lanes yield to live moving air/maritime/orbital contacts.
  overlapsLiveContact: (rect) => Boolean(_liveContactLookup?.(rect)),
  uiRects: _uiOcclusionRects,
  calloutUiRects: _calloutUiRects,
  annotationCalloutRects: _annotationCalloutRects,
  uiRectCount: 0,
  occupied: _occupiedSpatial,
  layoutRevision: 0,
};
const _paintQueue = [];
const _paintItemPool = [];
const _paintRectPool = [];
const _paintRectByKey = new Map();
/** @type {Map<string, Map<string, object>>} This frame's paint items by source and entry id. */
const _queuedItemBySource = new Map();
/** Index rows that stop painting are dropped this many frames apart. */
const QUEUED_ITEM_PRUNE_FRAMES = 600;
const _hitRects = [];
const _paintedBySource = Object.create(null);
const _paintedSourceKeys = [];
// Live lengths of the pooled frame buffers. Pool arrays are never truncated
// per frame, so their backing stores survive instead of being re-grown.
let _paintCount = 0;
const _deferredSurfaceThumbnails = [];
let _paintRectCount = 0;
let _hitRectCount = 0;

const _diagnostics = {
  sourceCount: 0,
  entryCount: 0,
  candidateCount: 0,
  projectedCount: 0,
  selectedCount: 0,
  fadingCount: 0,
  paintedCount: 0,
  hitRectCount: 0,
  projectionMs: 0,
  solveMs: 0,
  paintMs: 0,
  solveRevision: 0,
  paintItemPoolSize: 0,
  paintRectPoolSize: 0,
  candidateIndexSize: 0,
  entriesBySource: {},
  paintedBySource: _paintedBySource,
};

function nowMs() {
  return globalThis.performance?.now?.() ?? Date.now();
}

function clamp01(value, fallback = 1) {
  return Number.isFinite(Number(value))
    ? Math.max(0, Math.min(1, Number(value)))
    : fallback;
}

function assertSourceId(sourceId) {
  if (typeof sourceId !== 'string' || !sourceId.trim()) {
    throw new TypeError('WorldOverlay sourceId must be a non-empty string');
  }
  return sourceId.trim();
}

function entryKey(sourceId, entryId) {
  return `${sourceId}\u0000${entryId}`;
}

function compareStableKeys(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareProtectedEntries(a, b) {
  return (
    b.priority - a.priority || compareStableKeys(a._overlayKey, b._overlayKey)
  );
}

function compareProtectedCandidates(a, b) {
  return b.priority - a.priority || compareStableKeys(a.key, b.key);
}

function comparePaintItems(a, b) {
  return (
    a.lane - b.lane || a.zIndex - b.zIndex || compareStableKeys(a.key, b.key)
  );
}

/**
 * Stable in-place insertion sort over the live prefix of a pooled array.
 * `Array#sort` allocates a work buffer per call; the frame path only ever
 * orders a short, nearly sorted prefix.
 */
function sortPooledRange(items, count, compare) {
  for (let i = 1; i < count; i++) {
    const item = items[i];
    let j = i - 1;
    while (j >= 0 && compare(items[j], item) > 0) {
      items[j + 1] = items[j];
      j--;
    }
    items[j + 1] = item;
  }
}

/** Map#forEach callback that zeroes a demand tally without clearing the map. */
function zeroDemandEntry(value, key, map) {
  map.set(key, 0);
}

/**
 * Amortized prune for a keyed index that is rebuilt every frame but only
 * grows when a source publishes new identities. Clearing unconditionally
 * reallocates the backing hash table per domain per frame, so the index is
 * dropped only once it dwarfs the live cohort — the same policy the arbiter
 * applies to its per-solve key stamps.
 * @param {Map<string, object>} index
 * @param {number} liveCount
 */
function pruneKeyedIndex(index, liveCount) {
  if (index.size > liveCount * 4 + 64) index.clear();
}

function defaultCollisionGroup(variant) {
  if (variant === 'label') return 'ambient-label';
  if (variant === 'track' || variant === 'tracked') return 'ambient-track';
  return 'ambient-card';
}

/** Resolve an entry to one of the seven binding paint lanes. */
export function paintLaneForOverlayEntry(entry = {}) {
  if (PAINT_LANE_INDEX.has(entry.paintLane))
    return PAINT_LANE_INDEX.get(entry.paintLane);
  if (entry.tracked || entry.variant === 'tracked')
    return PAINT_LANE_INDEX.get('tracked');
  if (entry.selected || entry.variant === 'selected')
    return PAINT_LANE_INDEX.get('selected');
  if (entry.variant === 'thumbnail') return PAINT_LANE_INDEX.get('thumbnail');
  if (entry.variant === 'card') return PAINT_LANE_INDEX.get('ambient-card');
  if (entry.variant === 'track') return PAINT_LANE_INDEX.get('ambient-track');
  return PAINT_LANE_INDEX.get('ambient-label');
}

/**
 * Validate and copy a source entry into the shared presentation contract.
 * Source-specific objects remain opaque in `metadata`; they are never read by
 * the renderer.
 * @param {string} sourceId
 * @param {object} entry
 * @returns {WorldOverlayEntry}
 */
/**
 * Snapshot an entry's optional occlusion-test anchor into a host-owned
 * Cartesian3, mirroring the flights layer's `info.cullPosition || bb.position`
 * idiom: a source whose render anchor can land at or below the ellipsoid
 * (ground floor + lift in a negative-geoid region) supplies a LIFTED point
 * here so the horizon test judges the real surface instead of false-hiding it
 * near the limb. The render position stays datum-correct and untouched.
 *
 * Resolved exactly ONCE per setEntries and never re-read on the paint path:
 * - the property is read a single time, so an accessor-backed field is
 *   invoked once rather than once per validated component;
 * - a throwing accessor is contained here — it degrades that one entry to
 *   "no cull anchor" instead of aborting normalization for the whole source;
 * - the components are copied into a fresh vector, so a caller mutating
 *   or recycling its own vector after publishing cannot feed NaN (or a moved
 *   point) to the per-frame occluder.
 *
 * @param {object} entry - Raw source entry.
 * @returns {?{x: number, y: number, z: number}} Host-owned lifted anchor, or null.
 */
function snapshotCullPosition(entry) {
  let candidate;
  try {
    candidate = entry.cullPosition;
  } catch {
    return null; // a hostile/throwing accessor must not break the source
  }
  if (!candidate || typeof candidate !== 'object') return null;
  const { x, y, z } = candidate;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z))
    return null;
  return { x, y, z };
}

export function normalizeOverlayEntry(sourceId, entry) {
  const source = assertSourceId(sourceId);
  if (!entry || typeof entry !== 'object')
    throw new TypeError('WorldOverlay entry must be an object');
  const id = typeof entry.id === 'string' ? entry.id.trim() : '';
  if (!id)
    throw new TypeError('WorldOverlay entry.id must be a non-empty string');
  const validPosition =
    typeof entry.position === 'function' ||
    (entry.position &&
      Number.isFinite(entry.position.x) &&
      Number.isFinite(entry.position.y) &&
      Number.isFinite(entry.position.z));
  if (!validPosition) {
    throw new TypeError(
      `WorldOverlay entry ${source}:${id} requires a Cartesian position or getter`,
    );
  }
  const variant = String(entry.variant || 'label');
  if (!VALID_VARIANTS.has(variant)) {
    throw new TypeError(`Unsupported WorldOverlay variant: ${variant}`);
  }
  const normalized = {
    id,
    source,
    position: entry.position,
    cullPosition: snapshotCullPosition(entry),
    variant,
    title: String(entry.title ?? ''),
    micro: entry.micro != null ? String(entry.micro) : '',
    meta: entry.meta != null ? String(entry.meta) : '',
    status: entry.status != null ? String(entry.status) : '',
    statusSizer: entry.statusSizer != null ? String(entry.statusSizer) : '',
    emphasis:
      entry.emphasis === true
        ? true
        : typeof entry.emphasis === 'string'
          ? entry.emphasis
          : false,
    details: Array.isArray(entry.details)
      ? entry.details.map((line) => String(line))
      : [],
    accent: entry.accent || WORLD_OVERLAY_STYLE.accent,
    paintLane: entry.paintLane,
    priority: Number.isFinite(Number(entry.priority))
      ? Number(entry.priority)
      : 0,
    selected: entry.selected === true,
    pinned: entry.pinned === true,
    protected: entry.protected === true,
    tracked: entry.tracked === true || variant === 'tracked',
    active: entry.active === true,
    collisionGroup: String(
      entry.collisionGroup || defaultCollisionGroup(variant),
    ),
    // Optional lower-priority content must fit around the actual painted
    // members of another domain, including its sticky positions and exit fades.
    yieldToCollisionGroup: entry.yieldToCollisionGroup
      ? String(entry.yieldToCollisionGroup)
      : null,
    // Labels and tracks yield to cards (lanes >= ambient-card) by default;
    // pass `yieldToCards: false` to opt out.
    yieldToCards: entry.yieldToCards !== false,
    // Explicit field pick rather than `{ ...entry, variant }`: the lane
    // resolver reads only these four, and a full spread re-invokes every
    // accessor the source put on its entry (a throwing one would abort
    // normalization for the whole batch).
    zIndex: Number.isFinite(Number(entry.zIndex))
      ? Number(entry.zIndex)
      : paintLaneForOverlayEntry({
          paintLane: entry.paintLane,
          tracked: entry.tracked,
          selected: entry.selected,
          variant,
        }) * 10,
    interactive: entry.interactive === true,
    accessibilityLabel: String(entry.accessibilityLabel || '').trim(),
    activationStatus: String(entry.activationStatus || '').trim(),
    activate: typeof entry.activate === 'function' ? entry.activate : null,
    minDistance: Number.isFinite(Number(entry.minDistance))
      ? Math.max(0, Number(entry.minDistance))
      : 0,
    maxDistance: Number.isFinite(Number(entry.maxDistance))
      ? Math.max(0, Number(entry.maxDistance))
      : Number.POSITIVE_INFINITY,
    distanceFadeStartRatio: Number.isFinite(
      Number(entry.distanceFadeStartRatio),
    )
      ? Math.max(0, Math.min(1, Number(entry.distanceFadeStartRatio)))
      : 0.7,
    distanceScale: normalizeDistanceScale(entry.distanceScale),
    altitudeScale: normalizeAltitudeScale(entry.altitudeScale),
    minAltitude: Number.isFinite(Number(entry.minAltitude))
      ? Number(entry.minAltitude)
      : Number.NEGATIVE_INFINITY,
    altitudeFadeStart: Number.isFinite(Number(entry.altitudeFadeStart))
      ? Number(entry.altitudeFadeStart)
      : Number.POSITIVE_INFINITY,
    altitudeFadeEnd: Number.isFinite(Number(entry.altitudeFadeEnd))
      ? Number(entry.altitudeFadeEnd)
      : Number.POSITIVE_INFINITY,
    edgeFade:
      entry.edgeFade === false || entry.edgeFade === 'none'
        ? 'none'
        : 'keyhole',
    horizonCull: entry.horizonCull !== false,
    terrainOcclusion: entry.terrainOcclusion === true,
    sourceAlpha:
      typeof (entry.sourceAlpha ?? entry.alpha) === 'function'
        ? (entry.sourceAlpha ?? entry.alpha)
        : clamp01(entry.sourceAlpha ?? entry.alpha, 1),
    presentationScale:
      typeof entry.presentationScale === 'function'
        ? entry.presentationScale
        : Math.max(0, Number(entry.presentationScale) || 1),
    leaderProgress:
      typeof entry.leaderProgress === 'function'
        ? entry.leaderProgress
        : clamp01(entry.leaderProgress, 1),
    contentAlpha:
      typeof entry.contentAlpha === 'function'
        ? entry.contentAlpha
        : clamp01(entry.contentAlpha, 1),
    anchorDot: entry.anchorDot === true,
    temporalAlpha: clamp01(entry.temporalAlpha, 1),
    gapPx: Number.isFinite(Number(entry.gapPx))
      ? Math.max(0, Number(entry.gapPx))
      : 12,
    leaderOffsetPx: Number.isFinite(Number(entry.leaderOffsetPx))
      ? Math.max(0, Number(entry.leaderOffsetPx))
      : 0,
    leaderStyle: entry.leaderStyle === 'elbow' ? 'elbow' : 'straight',
    leaderAnimationMs: Number.isFinite(Number(entry.leaderAnimationMs))
      ? Math.max(0, Number(entry.leaderAnimationMs))
      : 0,
    leaderAnimationStartedAt: Number.isFinite(
      Number(entry.leaderAnimationStartedAt),
    )
      ? Number(entry.leaderAnimationStartedAt)
      : 0,
    leaderDrawRatio: Number.isFinite(Number(entry.leaderDrawRatio))
      ? Math.max(0.1, Math.min(0.9, Number(entry.leaderDrawRatio)))
      : 0.68,
    anchorRadiusPx: Number.isFinite(Number(entry.anchorRadiusPx))
      ? Math.max(0, Number(entry.anchorRadiusPx))
      : 0,
    anchorRadiusScale: normalizeDistanceScale(entry.anchorRadiusScale),
    minAnchorGapPx: Number.isFinite(Number(entry.minAnchorGapPx))
      ? Math.max(0, Number(entry.minAnchorGapPx))
      : 0,
    anchorGapPaddingPx: Number.isFinite(Number(entry.anchorGapPaddingPx))
      ? Math.max(0, Number(entry.anchorGapPaddingPx))
      : 0,
    verticalOnly: entry.verticalOnly === true,
    // Opt out of the arbiter's statefulness (min-lifetime pinning, re-entry
    // cooldown, enter/exit fades, sticky corner). Sources whose shipped
    // behaviour was a stateless per-frame rebuild set this to keep that feel.
    stateless: entry.stateless === true,
    // Opt-in ANCHOR separation, in CSS px at scale 1, scaled by paintScale at
    // projection. Rectangle overlap alone lets cards stack far denser than a
    // shipped anchor-separation pass did, because the leader gap does not shrink
    // with the card. 0 disables.
    minAnchorSeparationPx: Number.isFinite(Number(entry.minAnchorSeparationPx))
      ? Math.max(0, Number(entry.minAnchorSeparationPx))
      : 0,
    viewportMargin: Number.isFinite(Number(entry.viewportMargin))
      ? Math.max(0, Number(entry.viewportMargin))
      : 4,
    viewportPadding: Number.isFinite(Number(entry.viewportPadding))
      ? Math.max(0, Number(entry.viewportPadding))
      : 64,
    requireImage: entry.requireImage === true,
    safeTopRatio: Number.isFinite(Number(entry.safeTopRatio))
      ? Math.max(0, Number(entry.safeTopRatio))
      : 0,
    safeTopMaxPx: Number.isFinite(Number(entry.safeTopMaxPx))
      ? Math.max(0, Number(entry.safeTopMaxPx))
      : Number.POSITIVE_INFINITY,
    pinnedBypassesSafeTop: entry.pinnedBypassesSafeTop === true,
    placement: String(entry.placement || 'auto'),
    cardStyle: entry.cardStyle,
    image: entry.image ?? null,
    metadata: entry.metadata ?? null,
    thumbnailWidth: entry.thumbnailWidth,
    thumbnailHeight: entry.thumbnailHeight,
    thumbnailFit: entry.thumbnailFit === 'contain' ? 'contain' : null,
    thumbnailFixedWidth: entry.thumbnailFixedWidth === true,
    thumbnailPadX: entry.thumbnailPadX,
    thumbnailPadTop: entry.thumbnailPadTop,
    thumbnailPadBottom: entry.thumbnailPadBottom,
    thumbnailTitleGap: entry.thumbnailTitleGap,
    thumbnailTitleHeight: entry.thumbnailTitleHeight,
    thumbnailTitleChars: entry.thumbnailTitleChars,
    thumbnailTitleWordBoundary: entry.thumbnailTitleWordBoundary === true,
    thumbnailBackground: entry.thumbnailBackground,
    thumbnailTitleColor: entry.thumbnailTitleColor,
    thumbnailTitleFont: entry.thumbnailTitleFont,
    thumbnailLeaderColor: entry.thumbnailLeaderColor,
    thumbnailRuleColor: entry.thumbnailRuleColor,
    thumbnailRuleHeight: entry.thumbnailRuleHeight,
    thumbnailRadius: entry.thumbnailRadius,
    _overlayTacticalAccentColors: null,
    _overlayNativeCache: null,
    _overlayGlassAccentKey: null,
    _overlayGlassSolidAccent: '',
    _overlayGlassTitleAccent: null,
    _overlayGlassTitleColor: '',
    _overlayMorphFromRect: false,
    _overlayTrackDisplayTitle: null,
    _overlayTrackDisplayDetail: null,
    _overlayTrackDisplayText: '',
    _overlayThumbnailTitle:
      variant === 'thumbnail'
        ? entry.thumbnailTitleWordBoundary === true
          ? truncateOverlayTitle(
              String(entry.title ?? '').toUpperCase(),
              Math.max(0, Math.floor(Number(entry.thumbnailTitleChars) || 0)) ||
                Infinity,
            )
          : String(entry.title ?? '')
              .toUpperCase()
              .slice(
                0,
                Math.max(
                  0,
                  Math.floor(Number(entry.thumbnailTitleChars) || 0),
                ) || undefined,
              )
        : '',
  };
  normalized._overlayKey = entryKey(source, id);
  normalized._cohortPriority = normalized.priority;
  normalized._cohortBand = 0;
  normalized._cohortHash = stableIdentityHash(source, id);
  normalized._cohortSourceId = id;
  normalized._overlayImageSlot =
    normalized.requireImage &&
    normalized.image &&
    Object.prototype.hasOwnProperty.call(normalized.image, 'frame')
      ? normalized.image
      : null;
  normalized._overlayLayout = createOverlayLayout();
  return normalized;
}

function normalizeDistanceScale(curve) {
  if (!curve || typeof curve !== 'object') return null;
  const values = [curve.near, curve.nearValue, curve.far, curve.farValue].map(
    Number,
  );
  if (!values.every(Number.isFinite)) return null;
  const near = Math.max(0, values[0]);
  const nearValue = Math.max(0, values[1]);
  const far = Math.max(near, values[2]);
  const farValue = Math.max(0, values[3]);
  return { near, nearValue, far, farValue };
}

function normalizeAltitudeScale(curve) {
  if (!curve || typeof curve !== 'object') return null;
  const values = [
    curve.fullEnd,
    curve.midEnd,
    curve.end,
    curve.midValue,
    curve.endValue,
  ].map(Number);
  if (!values.every(Number.isFinite)) return null;
  const fullEnd = Math.max(0, values[0]);
  const midEnd = Math.max(fullEnd, values[1]);
  const end = Math.max(midEnd, values[2]);
  return {
    fullEnd,
    midEnd,
    end,
    midValue: Math.max(0, values[3]),
    endValue: Math.max(0, values[4]),
    smoothToMid: curve.smoothToMid === true,
  };
}

function normalizeSourceOptions(options = {}, previous = {}) {
  const requestedCapacity = Number(
    options.collisionCapacity ?? previous.collisionCapacity,
  );
  return {
    visible:
      options.visible !== undefined
        ? options.visible !== false
        : previous.visible !== false,
    hideInCockpit:
      options.hideInCockpit !== undefined
        ? options.hideInCockpit === true
        : previous.hideInCockpit === true,
    alpha: clamp01(options.alpha, previous.alpha ?? 1),
    cohortLimit: Math.max(
      1,
      Math.min(
        MAX_SOURCE_COHORT_LIMIT,
        Math.floor(
          Number(options.cohortLimit ?? previous.cohortLimit) ||
            DEFAULT_COHORT_LIMIT,
        ),
      ),
    ),
    collisionCapacity: Number.isFinite(requestedCapacity)
      ? Math.max(0, Math.floor(requestedCapacity))
      : DEFAULT_COLLISION_CAPACITY,
    maxVisible: Math.max(
      0,
      options.maxVisible ?? previous.maxVisible ?? Infinity,
    ),
    moving:
      options.moving !== undefined
        ? options.moving === true
        : previous.moving === true,
    solveIntervalMs: Math.max(
      0,
      Number(
        options.solveIntervalMs ??
          previous.solveIntervalMs ??
          DEFAULT_MOVING_SOLVE_MS,
      ) || 0,
    ),
    onVisibilityChange:
      options.onVisibilityChange === undefined
        ? previous.onVisibilityChange || null
        : typeof options.onVisibilityChange === 'function'
          ? options.onVisibilityChange
          : null,
  };
}

function isProtected(entry) {
  return (
    entry.selected ||
    entry.pinned ||
    entry.protected ||
    entry.tracked ||
    paintLaneForOverlayEntry(entry) >= PAINT_LANE_INDEX.get('selected')
  );
}

/**
 * Bound one source/domain's ambient surplus without evicting protected items.
 * `LabelArbiter` performs the later cross-source, screen-space selection.
 * @param {Array<WorldOverlayEntry>} entries
 * @param {number} limit
 * @param {Set<string>} [incumbentKeys]
 * @returns {Array<WorldOverlayEntry>}
 */
export function selectBoundedOverlayCohort(
  entries,
  limit = DEFAULT_COHORT_LIMIT,
  incumbentKeys = new Set(),
) {
  const cap = Math.max(
    1,
    Math.min(
      MAX_SOURCE_COHORT_LIMIT,
      Math.floor(Number(limit) || DEFAULT_COHORT_LIMIT),
    ),
  );
  const protectedEntries = [];
  const bounded = new BoundedCohort(cap, MAX_SOURCE_COHORT_LIMIT);
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry) continue;
    if (isProtected(entry)) {
      protectedEntries.push(entry);
      continue;
    }
    bounded.consider(
      entry,
      incumbentKeys.has(entry._overlayKey) || incumbentKeys.has(entry.id),
    );
  }
  protectedEntries.sort(compareProtectedEntries);
  return protectedEntries.concat(bounded.values(cap));
}

function sourceActive(source) {
  return (
    source.options.visible && !(_cockpitActive && source.options.hideInCockpit)
  );
}

function getOrCreateDomain(domainId) {
  let domain = _domains.get(domainId);
  if (!domain) {
    domain = {
      id: domainId,
      arbiter: new LabelArbiter(),
      candidates: [],
      candidateCount: 0,
      candidateMap: new Map(),
      protectedCandidates: [],
      protectedCount: 0,
      protectedRects: [],
      protectedRectCount: 0,
      // Pooled accepted-anchor ring for opt-in anchor separation. Parallel
      // arrays instead of objects so the pass allocates nothing per frame.
      sepX: [],
      sepY: [],
      sepR: [],
      sepSource: [],
      sepCount: 0,
      renderEntries: [],
      demandBySource: new Map(),
      limitsBySource: new Map(),
      capacity: DEFAULT_COLLISION_CAPACITY,
      lastSolveAt: Number.NEGATIVE_INFINITY,
      moving: false,
      solveIntervalMs: DEFAULT_MOVING_SOLVE_MS,
      topLane: -1,
      minLane: Number.POSITIVE_INFINITY,
      lastObstacleCount: 0,
      lastObstacleHash: 0,
      nextCooldownRetryAt: Number.POSITIVE_INFINITY,
    };
    _domains.set(domainId, domain);
    _domainList.push(domain);
  }
  return domain;
}

function rebuildSourceCohorts(source) {
  const groups = new Map();
  source.demandByDomain.clear();
  let surfaceMarkerCount = 0;
  let surfaceCanvasCount = 0;
  for (const entry of source.entries.values()) {
    const lane = paintLaneForOverlayEntry(entry);
    if (lane === SURFACE_MARKER_LANE) {
      surfaceMarkerCount++;
      if (usesSurfaceMarkerCanvas(entry, lane)) surfaceCanvasCount++;
    }
    if (!groups.has(entry.collisionGroup)) groups.set(entry.collisionGroup, []);
    groups.get(entry.collisionGroup).push(entry);
    if (!isProtected(entry)) {
      source.demandByDomain.set(
        entry.collisionGroup,
        (source.demandByDomain.get(entry.collisionGroup) || 0) + 1,
      );
    }
  }
  source.surfaceMarkerCount = surfaceMarkerCount;
  source.surfaceCanvasCount = surfaceCanvasCount;
  let index = 0;
  for (const [domainId, entries] of groups) {
    const incumbentKeys = getOrCreateDomain(domainId).arbiter.selectedKeys;
    source.cohortDomainIds[index] = domainId;
    source.cohortLists[index] = selectBoundedOverlayCohort(
      entries,
      source.options.cohortLimit,
      incumbentKeys,
    );
    index++;
  }
  source.cohortCount = index;
  source.cohortDomainIds.length = index;
  source.cohortLists.length = index;
}

function getOrCreateSource(sourceId, options = {}) {
  const id = assertSourceId(sourceId);
  let source = _sources.get(id);
  if (!source) {
    source = {
      id,
      entries: new Map(),
      cohortDomainIds: [],
      cohortLists: [],
      cohortCount: 0,
      surfaceMarkerCount: 0,
      surfaceCanvasCount: 0,
      demandByDomain: new Map(),
      visibleIds: new Set(),
      options: normalizeSourceOptions(options),
    };
    _sources.set(id, source);
    _sourceList.push(source);
  } else if (options && Object.keys(options).length > 0) {
    source.options = normalizeSourceOptions(options, source.options);
  }
  return source;
}

/** Ask the renderer for a frame, for the overlay to paint again. */
function requestOverlayRender() {
  _frame?.requestRender('world-overlay');
}

function invalidateHost({ solve = true, layout = false } = {}) {
  if (solve) _solveDirty = true;
  if (layout) _occludersDirty = true;
  _canvasNeedsClear = true;
  _paintRectCount = 0;
  // Hit rectangles stay what is painted on screen until the next paint
  // rebuilds them: every click subscriber reads the same overlay, even after
  // an earlier one republishes entries in that click (a selection card).
  _paintRectByKey.clear();
  requestOverlayRender();
}

/**
 * The last detection lane switched off hides its surface at once, as its
 * owner's own hide used to: the pixels it keeps until the next frame clears
 * them are never shown.
 */
function hideIdleDetectionSurface(record) {
  if (record.target !== PAINT_TARGET_DETECTION) return;
  if (activeCustomPaintLaneCount(PAINT_TARGET_DETECTION) > 0) return;
  showDetectionSurface(false);
}

function inertPaintLaneHandle() {
  return { surface: null, setActive() {}, requestPaint() {}, unregister() {} };
}

/**
 * Register a source-owned painter behind one deterministic host lane. The
 * callback receives the host's already-sized/clipped Canvas2D target plus the
 * frame's shared matrix, keyhole, occluder, and UI rectangles. It must not
 * clear or resize the target. The detection target is a host-owned sibling
 * surface used only to preserve element-level scene blending.
 * @param {string} laneId One of `WORLD_OVERLAY_PAINT_LANES`.
 * @param {function(object):void} painter Source-owned paint callback.
 * @param {{id?:string,active?:boolean,target?:'shared'|'detection',shouldPaint?:function(object):boolean}} [options]
 * @returns {{surface:HTMLCanvasElement|null,setActive:function(boolean):void,requestPaint:function():void,unregister:function():void}}
 */
export function registerWorldOverlayPaintLane(laneId, painter, options = {}) {
  if (_destroyed) return inertPaintLaneHandle();
  if (!PAINT_LANE_INDEX.has(laneId)) {
    throw new TypeError(`Unsupported WorldOverlay paint lane: ${laneId}`);
  }
  if (typeof painter !== 'function') {
    throw new TypeError(
      'WorldOverlay custom paint lane requires a painter callback',
    );
  }
  const id = assertSourceId(options.id || laneId);
  const previous = _customPaintLanes.get(id);
  if (previous) {
    const index = _customPaintLaneList.indexOf(previous);
    if (index >= 0) _customPaintLaneList.splice(index, 1);
  }
  const record = {
    id,
    lane: PAINT_LANE_INDEX.get(laneId),
    painter,
    active: options.active === true,
    target:
      options.target === PAINT_TARGET_DETECTION
        ? PAINT_TARGET_DETECTION
        : options.target === PAINT_TARGET_SURFACE
          ? PAINT_TARGET_SURFACE
          : PAINT_TARGET_SHARED,
    shouldPaint:
      typeof options.shouldPaint === 'function' ? options.shouldPaint : null,
  };
  _customPaintLanes.set(id, record);
  _customPaintLaneList.push(record);
  invalidateHost({ solve: false });

  const unregister = () => {
    if (_customPaintLanes.get(id) !== record) return;
    _customPaintLanes.delete(id);
    const index = _customPaintLaneList.indexOf(record);
    if (index >= 0) _customPaintLaneList.splice(index, 1);
    record.active = false;
    hideIdleDetectionSurface(record);
    invalidateHost({ solve: false });
  };
  return {
    get surface() {
      return record.target === PAINT_TARGET_DETECTION
        ? _detectionSurface
        : record.target === PAINT_TARGET_SURFACE
          ? _surfaceCanvas
          : _canvas;
    },
    setActive(active) {
      if (_destroyed || _customPaintLanes.get(id) !== record) return;
      const next = active === true;
      if (record.active === next) return;
      record.active = next;
      if (!next) hideIdleDetectionSurface(record);
      invalidateHost({ solve: false });
    },
    requestPaint() {
      if (_destroyed || _customPaintLanes.get(id) !== record) return;
      invalidateHost({ solve: false });
    },
    unregister,
  };
}

/**
 * Replace all entries owned by a source atomically.
 * @param {string} sourceId
 * @param {object[]} entries
 * @param {WorldOverlaySourceOptions} [options]
 */
export function setOverlayEntries(sourceId, entries, options = {}) {
  if (_destroyed) return;
  if (!Array.isArray(entries))
    throw new TypeError('WorldOverlay entries must be an array');
  const source = getOrCreateSource(sourceId, options);
  const normalized = entries.map((entry) =>
    normalizeOverlayEntry(source.id, entry),
  );
  const next = new Map();
  for (const entry of normalized) next.set(entry.id, entry);
  for (const entry of source.entries.values()) {
    if (!next.has(entry.id)) _records.delete(entry._overlayKey);
    const replacement = next.get(entry.id);
    if (replacement && isProtected(entry) !== isProtected(replacement))
      getOrCreateDomain(entry.collisionGroup).arbiter.remove(entry._overlayKey);
  }
  source.entries = next;
  rebuildSourceCohorts(source);
  updateEntryDiagnostics();
  invalidateHost();
}

/**
 * Remove all entries while retaining the source's registration/options.
 * @param {string} sourceId
 * @returns {boolean}
 */
export function clearOverlaySource(sourceId) {
  if (_destroyed) return false;
  const id = assertSourceId(sourceId);
  const hadMask = _surfaceBracketMaskSourceId === id;
  if (hadMask) {
    _surfaceBracketMaskSourceId = null;
    _layoutRevision++;
  }
  const source = _sources.get(id);
  if (!source) {
    if (hadMask) invalidateHost({ solve: false });
    return hadMask;
  }
  for (const entry of source.entries.values())
    _records.delete(entry._overlayKey);
  source.entries.clear();
  source.cohortDomainIds.length = 0;
  source.cohortLists.length = 0;
  source.cohortCount = 0;
  source.surfaceMarkerCount = 0;
  source.surfaceCanvasCount = 0;
  source.demandByDomain.clear();
  if (_markerObstacles.delete(source.id)) _markerObstacleRevision++;
  updateEntryDiagnostics();
  invalidateHost();
  return true;
}

/**
 * The markers a source draws this frame, as screen discs no surface-marker
 * label of any source may be placed over: a label tries its other sides
 * (above, below, left, right) and is not shown when every side crosses one.
 * A label's own marker lies inside its `anchorRadiusPx` clearance, so it never
 * blocks its own label. Selected and tracked cards are placed regardless.
 *
 * The centres are copied, so the caller may reuse its buffer; a call whose
 * discs are where they were solves and paints nothing again.
 * @param {string} sourceId
 * @param {ArrayLike<number>} xy Centres as x, y pairs, canvas CSS px. A
 *   non-finite pair (behind the eye) is skipped.
 * @param {number} count How many pairs of `xy` to read.
 * @param {number} halfExtentPx Drawn radius plus clear padding, CSS px.
 */
export function setOverlayMarkerObstacles(sourceId, xy, count, halfExtentPx) {
  if (_destroyed) return;
  const id = assertSourceId(sourceId);
  const n = Math.max(0, Math.min(Number(count) | 0, (xy?.length ?? 0) >> 1));
  const half = Number.isFinite(halfExtentPx) ? Math.max(0, halfExtentPx) : 0;
  let held = _markerObstacles.get(id);
  if (!held) {
    if (n === 0) return;
    held = { xy: new Float32Array(0), count: 0, halfExtent: 0 };
    _markerObstacles.set(id, held);
  }
  let changed = held.count !== n || held.halfExtent !== half;
  if (held.xy.length < n * 2) {
    held.xy = new Float32Array(Math.max(n * 2, held.xy.length * 2));
    changed = true;
  }
  const own = held.xy;
  for (let i = 0; i < n * 2; i++) {
    const value = xy[i];
    // NaN differs from everything, itself included: compare as "both absent".
    if (
      !changed &&
      !(Math.abs(own[i] - value) <= MARKER_OBSTACLE_MOVE_PX) &&
      !(Number.isNaN(own[i]) && Number.isNaN(value))
    )
      changed = true;
    if (changed) own[i] = value;
  }
  held.count = n;
  held.halfExtent = half;
  if (!changed) return;
  _markerObstacleRevision++;
  _solveDirty = true;
  requestOverlayRender();
}

/**
 * Enable/disable one registered source.
 * @param {string} sourceId
 * @param {boolean} visible
 */
export function setOverlaySourceVisible(sourceId, visible) {
  if (_destroyed) return;
  const source = getOrCreateSource(sourceId);
  const next = visible !== false;
  if (source.options.visible === next) return;
  source.options.visible = next;
  if (!next && _surfaceBracketMaskSourceId === source.id) {
    _surfaceBracketMaskSourceId = null;
    _layoutRevision++;
  }
  invalidateHost();
}

/**
 * Register or clear a world-space 3D quad (`{ tl, tr, br, bl }` in ECEF) that
 * masks unselected street-traffic/surface detection brackets across an active
 * 3D monitor plane (matching WebGL compositing where the translucent monitor
 * quad draws over `traffic:gpu:dots`) without affecting aircraft, vessels,
 * satellites, or selected/tracked overlays.
 * @param {string} sourceId
 * @param {{tl:{x:number,y:number,z:number},tr:{x:number,y:number,z:number},br:{x:number,y:number,z:number},bl:{x:number,y:number,z:number}}|null} corners
 */
export function setSurfaceBracketMaskQuad(sourceId, corners) {
  if (_destroyed) return;
  const id = assertSourceId(sourceId);
  if (!corners || !corners.tl || !corners.tr || !corners.br || !corners.bl) {
    if (_surfaceBracketMaskSourceId === id) {
      _surfaceBracketMaskSourceId = null;
      _layoutRevision++;
      invalidateHost({ solve: false });
    }
    return;
  }
  const { tl, tr, br, bl } = corners;
  if (
    !Number.isFinite(tl.x) ||
    !Number.isFinite(tl.y) ||
    !Number.isFinite(tl.z) ||
    !Number.isFinite(tr.x) ||
    !Number.isFinite(tr.y) ||
    !Number.isFinite(tr.z) ||
    !Number.isFinite(br.x) ||
    !Number.isFinite(br.y) ||
    !Number.isFinite(br.z) ||
    !Number.isFinite(bl.x) ||
    !Number.isFinite(bl.y) ||
    !Number.isFinite(bl.z)
  ) {
    if (_surfaceBracketMaskSourceId === id) {
      _surfaceBracketMaskSourceId = null;
      _layoutRevision++;
      invalidateHost({ solve: false });
    }
    return;
  }
  const q = _surfaceBracketMaskQuad;
  if (
    _surfaceBracketMaskSourceId === id &&
    q.tl.x === tl.x &&
    q.tl.y === tl.y &&
    q.tl.z === tl.z &&
    q.tr.x === tr.x &&
    q.tr.y === tr.y &&
    q.tr.z === tr.z &&
    q.br.x === br.x &&
    q.br.y === br.y &&
    q.br.z === br.z &&
    q.bl.x === bl.x &&
    q.bl.y === bl.y &&
    q.bl.z === bl.z
  ) {
    return;
  }
  const ux = tr.x - tl.x;
  const uy = tr.y - tl.y;
  const uz = tr.z - tl.z;
  const vx = bl.x - tl.x;
  const vy = bl.y - tl.y;
  const vz = bl.z - tl.z;
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const nLen = hypot3(nx, ny, nz);
  if (!(nLen > 1e-6)) {
    if (_surfaceBracketMaskSourceId === id) {
      _surfaceBracketMaskSourceId = null;
      _layoutRevision++;
      invalidateHost({ solve: false });
    }
    return;
  }
  q.tl.x = tl.x;
  q.tl.y = tl.y;
  q.tl.z = tl.z;
  q.tr.x = tr.x;
  q.tr.y = tr.y;
  q.tr.z = tr.z;
  q.br.x = br.x;
  q.br.y = br.y;
  q.br.z = br.z;
  q.bl.x = bl.x;
  q.bl.y = bl.y;
  q.bl.z = bl.z;
  _surfaceBracketMaskSourceId = id;
  _layoutRevision++;
  invalidateHost({ solve: false });
}

/**
 * Update one registered source's opacity multiplier in O(1) and trigger a
 * repaint without re-submitting entries (used by Smart Layers smooth fades).
 * Only re-solves domains when crossing the zero-opacity visibility boundary.
 * @param {string} sourceId
 * @param {number} alpha Clamped to [0, 1].
 */
export function setOverlaySourceAlpha(sourceId, alpha) {
  if (_destroyed) return;
  const source = getOrCreateSource(sourceId);
  const next = clamp01(alpha, 1);
  const prev = source.options.alpha;
  if (prev === next) return;
  source.options.alpha = next;
  const crossedZero = prev <= 0 !== next <= 0;
  if (crossedZero && _surfaceBracketMaskSourceId === source.id) {
    _layoutRevision++;
  }
  invalidateHost({ solve: crossedZero });
}

/**
 * Register a portable lookup hook that supplies the active detection bracket
 * half-extents and optional last ambient callout rect for a protected entity:
 * `fn(sourceId, entryId, out)` populates `{ halfW, halfH, side, rect }` (or
 * returns such an object / truthy) so `worldOverlay` never imports `detection.js`.
 * @param {((sourceId: string, entryId: string, out: object) => any)|null} fn
 */
export function setProtectedBracketLookup(fn) {
  _protectedBracketLookup = typeof fn === 'function' ? fn : null;
}

/**
 * Register a portable overlap check against live air, maritime, and orbital
 * contacts (`fn(rect) => boolean`) so static surface-marker overlays (CCTV
 * count pills, ambient infrastructure labels) yield cleanly instead of covering
 * live moving aircraft icons or targeting reticles.
 * @param {((rect: OverlayRect) => boolean)|null} fn
 */
export function setLiveContactLookup(fn) {
  _liveContactLookup = typeof fn === 'function' ? fn : null;
  if (_viewer && overlayHasPaintWork()) invalidateHost({ solve: false });
}

/**
 * Set the active visual theme palette used by `paintNativeCard` so selected
 * and tracked cards match `paintDetectionCallout` across all presets.
 * @param {string|null|undefined} themeName
 */
export function setOverlayTheme(themeName) {
  if (_destroyed) return;
  const next = String(themeName || 'normal').trim() || 'normal';
  if (next === getWorldOverlayDrawTheme()) return;
  setWorldOverlayDrawTheme(next);
  if (_viewer && overlayHasPaintWork()) invalidateHost({ solve: false });
}

function updateEntryDiagnostics() {
  const entriesBySource = {};
  let entryCount = 0;
  for (const [sourceId, source] of _sources) {
    entriesBySource[sourceId] = source.entries.size;
    entryCount += source.entries.size;
  }
  _diagnostics.sourceCount = _sources.size;
  _diagnostics.entryCount = entryCount;
  _diagnostics.entriesBySource = entriesBySource;
}

/**
 * Return the most recently published painted box (valid until next frame).
 * @param {string} sourceId
 * @param {string} entryId
 * @returns {(OverlayRect & {sourceId:string,entryId:string})|null}
 */
export function getOverlayPaintRect(sourceId, entryId) {
  if (_destroyed) return null;
  const key = entryKey(String(sourceId), String(entryId));
  const rect = _paintRectByKey.get(key);
  // Pooled rectangles outlive their key, so identity and the publishing frame
  // are both re-checked instead of clearing the index every frame.
  return rect && rect.key === key && rect.stamp === _frameStamp ? rect : null;
}

/** Borrow a card's CSS anchor only when the host projected this same world position this frame. */
export function getOverlayProjectedAnchor(sourceId, entryId, position) {
  if (_destroyed) return null;
  const entry = _sources.get(sourceId)?.entries.get(entryId);
  const record = entry && _records.get(entry._overlayKey);
  if (!record || record.projectionStamp !== _frameStamp) return null;
  const at = record.position;
  return at.x === position.x && at.y === position.y && at.z === position.z
    ? record.screen
    : null;
}

/**
 * Opacity an entry paints with this frame, or 0 when it is not queued or the
 * yield-collision pass hid it. Custom lanes may call it before later lanes
 * publish paint rects. Leaves out the sonar fade.
 * @param {string} sourceId
 * @param {string} entryId
 * @returns {number}
 */
export function getQueuedOverlayEntryAlpha(sourceId, entryId) {
  if (_destroyed) return 0;
  const item = _queuedItemBySource.get(sourceId)?.get(entryId);
  // Pooled items are reassigned every frame: check the frame and the entry.
  if (!item || item.stamp !== _frameStamp) return 0;
  // Declutter has already run when custom lanes call this.
  if (item.collisionHidden || item.yieldAlpha <= 0.001) return 0;
  const record = item.record;
  if (record.entry.id !== entryId || record.entry.source !== sourceId) return 0;
  return (
    record.sourceAlpha *
    item.temporalAlpha *
    item.yieldAlpha *
    record.distanceAlpha *
    record.altitudeAlpha *
    (_keyhole ? entryKeyholeAlpha(record.entry, item.placement, _keyhole) : 1)
  );
}

/**
 * Resolve the topmost interactive world-overlay entry at CSS-pixel coords.
 * @param {number} x
 * @param {number} y
 * @param {{sourceId?:string,collisionGroup?:string,filter?:Function}} [options]
 * @returns {{sourceId:string,entryId:string,entry:WorldOverlayEntry,rect:OverlayRect}|null}
 */
export function hitTestWorldOverlay(x, y, options = {}) {
  if (_destroyed || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  // The part of a card clipped by an NVG / FLIR tube's rim is not there.
  if (
    _sensor.tube &&
    !insideAperture(x, y, _canvasWidth, _canvasHeight, TUBE_OVERLAY_CLIP_RADIUS)
  )
    return null;
  for (let i = _hitRectCount - 1; i >= 0; i--) {
    const hit = _hitRects[i];
    if (options.sourceId && hit.sourceId !== options.sourceId) continue;
    if (
      options.collisionGroup &&
      hit.entry.collisionGroup !== options.collisionGroup
    )
      continue;
    if (typeof options.filter === 'function' && !options.filter(hit.entry))
      continue;
    if (x < hit.x || x > hit.x + hit.w || y < hit.y || y > hit.y + hit.h)
      continue;
    return {
      sourceId: hit.sourceId,
      entryId: hit.entryId,
      entry: hit.entry,
      rect: hit,
    };
  }
  return null;
}

/** @returns {object} Copy of the stable diagnostic facade shape. */
export function getWorldOverlayDiagnostics() {
  const paintedBySource = {};
  for (let i = 0; i < _paintedSourceKeys.length; i++) {
    const sourceId = _paintedSourceKeys[i];
    const count = _paintedBySource[sourceId];
    if (count > 0) paintedBySource[sourceId] = count;
  }
  return {
    ..._diagnostics,
    entriesBySource: { ..._diagnostics.entriesBySource },
    paintedBySource,
  };
}

/**
 * True when a candidate survives the explicit horizon/viewport policies.
 * The horizon test prefers `entry.cullPosition` when the source supplied one
 * (see normalizeOverlayEntry) so a sub-ellipsoid render anchor is not
 * false-hidden near the limb; everything else still uses the render position.
 */
export function isOverlayPointVisible(
  entry,
  position,
  screen,
  viewport,
  occluder,
) {
  if (
    !position ||
    !Number.isFinite(position.x) ||
    !Number.isFinite(position.y) ||
    !Number.isFinite(position.z)
  ) {
    return false;
  }
  if (
    entry?.horizonCull !== false &&
    occluder?.isPointVisible &&
    !occluder.isPointVisible(entry?.cullPosition || position)
  ) {
    return false;
  }
  const x = screen?.x;
  const y = screen?.y;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  const padding = Math.max(0, Number(entry?.viewportPadding) || 0);
  return (
    x >= -padding &&
    x <= viewport.width + padding &&
    y >= -padding &&
    y <= viewport.height + padding
  );
}

/**
 * Return true when a rectangle intersects any cached UI exclusion box.
 * `count` lets pooled buffers expose a live prefix without truncating.
 */
function overlayRectIntersectsAny(rect, exclusions, count = exclusions.length) {
  for (let i = 0; i < count; i++) {
    if (overlayRectsOverlap(rect, exclusions[i])) return true;
  }
  return false;
}

function overlayRectsOverlap(a, b) {
  return (
    a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
  );
}

/**
 * Like `overlayRectIntersectsAny`, but only against exclusions that composite
 * BELOW the host — the ones a placement may never overlap at any cost.
 */
function overlayRectIntersectsAnyHard(
  rect,
  exclusions,
  count = exclusions.length,
) {
  for (let i = 0; i < count; i++) {
    const other = exclusions[i];
    if (other.hard && overlayRectsOverlap(rect, other)) return true;
  }
  return false;
}

function leastOverlappingPlacement(placements, exclusions, count) {
  let best = null;
  let bestArea = Number.POSITIVE_INFINITY;
  for (let i = 0; i < placements.length; i++) {
    const placement = placements[i];
    const rect = placement?.rect;
    if (!rect) continue;
    let overlapArea = 0;
    for (let j = 0; j < count; j++) {
      const other = exclusions[j];
      const overlapW =
        Math.min(rect.x + rect.w, other.x + other.w) -
        Math.max(rect.x, other.x);
      const overlapH =
        Math.min(rect.y + rect.h, other.y + other.h) -
        Math.max(rect.y, other.y);
      if (overlapW > 0 && overlapH > 0) overlapArea += overlapW * overlapH;
    }
    if (overlapArea < bestArea) {
      best = placement;
      bestArea = overlapArea;
    }
  }
  return best;
}

function ensureOverlayDom() {
  _root = document.getElementById(ROOT_ID);
  if (!_root) {
    _root = document.createElement('div');
    _root.id = ROOT_ID;
    _root.setAttribute('aria-hidden', 'true');
    const parent = _viewer.container?.parentElement || document.body;
    if (_viewer.container?.nextSibling)
      parent.insertBefore(_root, _viewer.container.nextSibling);
    else parent.appendChild(_root);
  }
  _canvas =
    _root.querySelector?.(`#${CANVAS_ID}`) ||
    document.getElementById(CANVAS_ID);
  if (!_canvas) {
    _canvas = document.createElement('canvas');
    _canvas.id = CANVAS_ID;
    _root.appendChild(_canvas);
  }
  // The detection surface is parented to the Cesium container, NOT to
  // `#world-overlay-root`. Detection paints with `mix-blend-mode: screen`,
  // which only reaches the WebGL scene while no ancestor between the surface
  // and the Cesium canvas forms a stacking context (an isolated blending
  // group). `#cesiumContainer` is `position:absolute; z-index:auto` and does
  // not; `#world-overlay-root` is `z-index:6` and does — parenting here made
  // the browser silently discard the blend while the CSS string stayed
  // `'screen'`. Paint order is expressed purely by z-index: this surface is
  // z5, the shared card canvas inside the root is z6.
  const detectionParent = _viewer?.container || document.body;
  _surfaceCanvas =
    detectionParent.querySelector?.(`#${SURFACE_CANVAS_ID}`) ||
    document.getElementById(SURFACE_CANVAS_ID);
  if (!_surfaceCanvas) {
    _surfaceCanvas = document.createElement('canvas');
    _surfaceCanvas.id = SURFACE_CANVAS_ID;
  }
  if (_surfaceCanvas.parentElement !== detectionParent) {
    detectionParent.appendChild(_surfaceCanvas);
  }
  _detectionSurface =
    detectionParent.querySelector?.(`#${DETECTION_SURFACE_ID}`) ||
    document.getElementById(DETECTION_SURFACE_ID);
  if (!_detectionSurface) {
    _detectionSurface = document.createElement('canvas');
    _detectionSurface.id = DETECTION_SURFACE_ID;
  }
  if (_detectionSurface.parentElement !== detectionParent) {
    detectionParent.appendChild(_detectionSurface);
  }
  _root.setAttribute('aria-hidden', 'true');
  _canvas.setAttribute('aria-hidden', 'true');
  _surfaceCanvas.setAttribute('aria-hidden', 'true');
  _detectionSurface.setAttribute('aria-hidden', 'true');
  // Each host owns its action list; a click from an earlier host's list is
  // ignored.
  if (!_actions)
    presentActions({ owner: {}, items: [], status: '', announced: 0 });
  // Synchronized contexts: on a desynchronized one Chrome can present an
  // earlier buffer after a frame that only clears, so cards that left stay
  // on screen until something paints over them.
  _ctx = _canvas.getContext('2d', { alpha: true });
  _surfaceCtx = _surfaceCanvas.getContext('2d', { alpha: true });
  _detectionCtx = _detectionSurface.getContext('2d', { alpha: true });
  // A browser's canvas is 300x150 until sized, the page's or a new one: a new
  // host holds no pixels until its first paint sizes them.
  for (const surface of [_canvas, _surfaceCanvas, _detectionSurface]) {
    if (surface.width !== 0) surface.width = 0;
    if (surface.height !== 0) surface.height = 0;
  }
  // Nor is anything drawn: both stay hidden until their first ink.
  _canvas.style.display = 'none';
  _detectionSurface.style.display = 'none';
  _canvasShown = false;
  _detectionSurfaceShown = false;
  _detectionSurfaceInk = false;
}

function sizeCanvasSurface(canvas, ctx, width, height, dpr) {
  if (!canvas) return false;
  const backingWidth = Math.round(width * dpr);
  const backingHeight = Math.round(height * dpr);
  const changed =
    canvas.width !== backingWidth || canvas.height !== backingHeight;
  if (changed) {
    canvas.width = backingWidth;
    canvas.height = backingHeight;
  }
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  ctx?.setTransform?.(dpr, 0, 0, dpr, 0, 0);
  return changed;
}

function hasActiveSurfaceMarkerEntries() {
  for (let i = 0; i < _sourceList.length; i++) {
    const source = _sourceList[i];
    if (source.surfaceMarkerCount > 0 && sourceActive(source)) return true;
  }
  return false;
}

function hasActiveSurfaceCanvasEntries() {
  for (let i = 0; i < _sourceList.length; i++) {
    const source = _sourceList[i];
    if (source.surfaceCanvasCount > 0 && sourceActive(source)) return true;
  }
  return false;
}

function surfaceCanvasNeeded() {
  return (
    activeCustomPaintLaneCount(PAINT_TARGET_SURFACE) > 0 ||
    hasActiveSurfaceCanvasEntries()
  );
}

function surfaceCanvasSize(width, height) {
  return surfaceCanvasNeeded() ? { width, height } : { width: 0, height: 0 };
}

function surfaceCanvasStale() {
  if (!_surfaceCanvas) return false;
  const sized = _surfaceCanvas.width > 0 && _surfaceCanvas.height > 0;
  const wanted = surfaceCanvasNeeded() && _canvasWidth > 0 && _canvasHeight > 0;
  return sized !== wanted;
}

function releaseSurfaceCanvas() {
  if (!_surfaceCanvas) return;
  if (surfaceCanvasNeeded()) return;
  if (_surfaceCanvas.width === 0 && _surfaceCanvas.height === 0) return;
  _surfaceCanvas.width = 0;
  _surfaceCanvas.height = 0;
  _surfaceCanvasNeedsClear = false;
}

/**
 * The detection surface's CSS size: the scene's while a detection lane is
 * active, else 0x0. Only detection paints on it, so with none active it holds
 * no backing store rather than a hidden full-screen one.
 */
function detectionSurfaceSize(width, height) {
  return activeCustomPaintLaneCount(PAINT_TARGET_DETECTION) > 0
    ? { width, height }
    : { width: 0, height: 0 };
}

/** Whether the detection surface's backing store no longer fits the lanes. */
function detectionSurfaceStale() {
  if (!_detectionSurface) return false;
  const sized = _detectionSurface.width > 0 && _detectionSurface.height > 0;
  const wanted =
    activeCustomPaintLaneCount(PAINT_TARGET_DETECTION) > 0 &&
    _canvasWidth > 0 &&
    _canvasHeight > 0;
  return sized !== wanted;
}

/**
 * With no detection lane active, a detection surface holding pixels drops
 * them (0x0); nothing else is sized. A browser canvas starts 300x150, so this
 * also empties a surface that has never been sized.
 */
function releaseDetectionSurface() {
  if (!_detectionSurface) return;
  if (activeCustomPaintLaneCount(PAINT_TARGET_DETECTION) > 0) return;
  if (_detectionSurface.width === 0 && _detectionSurface.height === 0) return;
  _detectionSurface.width = 0;
  _detectionSurface.height = 0;
  _detectionSurfaceNeedsClear = false;
  _detectionSurfaceInk = false;
  showDetectionSurface(false);
}

/**
 * Size the backing store to the live CSS box and DPR. A dormant host never
 * calls this, so a zero-source overlay keeps a 0x0 canvas instead of a
 * full-viewport buffer; `drawWorldOverlay` sizes lazily on the first frame
 * that actually has paint work.
 */
function ensureCanvasSize() {
  // The renderer's canvas; a viewer with no renderer bound, its own.
  const sceneCanvas = canvasOf(_viewer);
  if (!_canvas || !sceneCanvas) return false;
  const width = Math.max(0, Math.round(Number(sceneCanvas.clientWidth) || 0));
  const height = Math.max(0, Math.round(Number(sceneCanvas.clientHeight) || 0));
  // CSS pixels on a touch-only device, as the globe is drawn; else the display's.
  const dpr = overlayPixelRatio(globalThis.window);
  const detection = detectionSurfaceSize(width, height);
  const surface = surfaceCanvasSize(width, height);
  const changed =
    _canvas.width !== Math.round(width * dpr) ||
    _canvas.height !== Math.round(height * dpr) ||
    (_surfaceCanvas &&
      (_surfaceCanvas.width !== Math.round(surface.width * dpr) ||
        _surfaceCanvas.height !== Math.round(surface.height * dpr))) ||
    (_detectionSurface &&
      (_detectionSurface.width !== Math.round(detection.width * dpr) ||
        _detectionSurface.height !== Math.round(detection.height * dpr))) ||
    _canvasWidth !== width ||
    _canvasHeight !== height ||
    _canvasDpr !== dpr;
  _resizeDirty = false;
  if (!changed) return false;
  sizeCanvasSurface(
    _surfaceCanvas,
    _surfaceCtx,
    surface.width,
    surface.height,
    dpr,
  );
  // Only a resize clears the detection surface: when only another surface
  // changed size, the pixels it holds are still there.
  if (
    sizeCanvasSurface(
      _detectionSurface,
      _detectionCtx,
      detection.width,
      detection.height,
      dpr,
    )
  ) {
    _detectionSurfaceNeedsClear = false;
    _detectionSurfaceInk = false;
  }
  sizeCanvasSurface(_canvas, _ctx, width, height, dpr);
  _canvasWidth = width;
  _canvasHeight = height;
  _viewport.width = width;
  _viewport.height = height;
  _canvasDpr = dpr;
  _occludersDirty = true;
  _solveDirty = true;
  _canvasNeedsClear = true;
  // Resizing a canvas clears its backing store by definition.
  _surfaceCanvasNeedsClear = false;
  _layoutRevision++;
  return true;
}

/**
 * Only chrome the user can actually see may exclude anything. A collapsed or
 * hidden panel must contribute nothing, including when the reason it is
 * invisible lives on an ANCESTOR — a child of a `display:none` container keeps
 * its own computed `display`, so the local style test alone cannot see it.
 * `checkVisibility` resolves the whole chain; the local test is the fallback.
 */
function elementIsVisible(element) {
  if (!element || element.hidden) return false;
  if (typeof element.checkVisibility === 'function') {
    return (
      element.checkVisibility({
        contentVisibilityAuto: true,
        // The spec renamed these; pass both spellings so the check keeps its
        // opacity/visibility coverage on either engine vintage. Unknown keys are
        // ignored, and every option defaults to false, so a missing alias would
        // silently weaken the test rather than throw.
        opacityProperty: true,
        visibilityProperty: true,
        checkOpacity: true,
        checkVisibilityCSS: true,
      }) !== false
    );
  }
  const style = globalThis.window?.getComputedStyle?.(element);
  if (!style) return true;
  return (
    style.display !== 'none' &&
    style.visibility !== 'hidden' &&
    Number(style.opacity) !== 0
  );
}

/**
 * Highest z-index the host paints at: the card canvas sits in `#world-overlay-root`
 * (z6) and the detection surface at z5. Chrome ABOVE this composites over host
 * paint; chrome at or below it is painted OVER by the host.
 */
const HOST_TOP_Z_INDEX = 6;

/**
 * Effective stacking level of an element relative to the page root.
 *
 * Paint order against the host is decided by the OUTERMOST positioned ancestor
 * carrying a z-index — that is the stacking context which actually competes with
 * `#world-overlay-root` — so the walk keeps overwriting as it climbs and returns
 * the last one found. An element with no positioned z-indexed ancestor stacks at
 * the root's own level, which is below the host.
 */
function elementStackLevel(element) {
  let level = 0;
  let node = element;
  while (node && node !== document.body) {
    const style = globalThis.window?.getComputedStyle?.(node);
    if (style && style.position !== 'static' && style.zIndex !== 'auto') {
      const numeric = Number(style.zIndex);
      if (Number.isFinite(numeric)) level = numeric;
    }
    node = node.parentElement;
  }
  return level;
}

/**
 * Does this chrome composite ABOVE the host?
 *
 * This is the justification for treating exclusion as a soft preference: chrome
 * that paints over the host hides an unplaceable card harmlessly. Chrome that
 * paints UNDER the host does not — a card kept there renders ON TOP of it, which
 * violates the absolute rule that labels never cover the UI. `#intel-hud` is z2,
 * i.e. below both host surfaces, so its corners and bars need a HARD veto.
 */
function occluderStacksAboveHost(element) {
  return elementStackLevel(element) > HOST_TOP_Z_INDEX;
}

/** Append one inflated, canvas-relative exclusion rectangle from the pool. */
function pushUiOcclusionRect(rect, canvasRect, hard = false, hudText = false) {
  const index = _uiOcclusionRects.length;
  const out = _uiOcclusionRectPool[index] || (_uiOcclusionRectPool[index] = {});
  // `hard` rects veto a placement outright; soft rects are only preferred against.
  out.hard = hard;
  out.hudText = hudText;
  out.x = rect.left - canvasRect.left - OCCLUDER_PADDING_PX;
  out.y = rect.top - canvasRect.top - OCCLUDER_PADDING_PX;
  out.w = rect.width + OCCLUDER_PADDING_PX * 2;
  out.h = rect.height + OCCLUDER_PADDING_PX * 2;
  _uiOcclusionRects.push(out);
}

const _expandedOccluderRect = { left: 0, top: 0, width: 0, height: 0 };
const RAIL_SPLIT_LABEL_EXTENSION_PX = 178;

function refreshUiOccluders(timestamp, force = false) {
  if (!_canvas || !_occludersDirty) return false;
  const elapsed = timestamp - _occludersUpdatedAt;
  if (!force && elapsed < OCCLUDER_REFRESH_MS) {
    if (_occluderRefreshTimer == null && typeof setTimeout === 'function') {
      _occluderRefreshTimer = setTimeout(
        () => {
          _occluderRefreshTimer = null;
          requestOverlayRender();
        },
        Math.max(0, OCCLUDER_REFRESH_MS - elapsed),
      );
    }
    return false;
  }
  _occludersUpdatedAt = timestamp;
  _occludersDirty = false;
  _uiOcclusionRects.length = 0;
  _calloutUiRects.length = 0;
  // The root's box, which the canvas fills: a hidden (empty) canvas has none.
  const canvasRect = (_root || _canvas).getBoundingClientRect?.() || {
    left: 0,
    top: 0,
  };
  const seen = new Set();
  for (const selector of WORLD_OVERLAY_OCCLUDER_SELECTORS) {
    const matches =
      document.querySelectorAll?.(selector) ||
      [document.querySelector?.(selector)].filter(Boolean);
    for (const element of matches) {
      if (seen.has(element) || !elementIsVisible(element)) continue;
      seen.add(element);
      if (_resizeObserver && !_observedOccluderElements.has(element)) {
        _resizeObserver.observe(element);
        _mutationObserver?.observe?.(element, OCCLUDER_ATTRIBUTE_OBSERVATION);
        _observedOccluderElements.add(element);
      }
      // Desktop stacks reserve space for wider drawers. Only their children
      // paint there. Mobile sheets give the stack itself a solid background.
      if (
        (element.id === 'left-panel-stack' ||
          element.id === 'right-context-rail') &&
        globalThis.window?.getComputedStyle?.(element)?.pointerEvents === 'none'
      )
        continue;
      const rect = element.getBoundingClientRect?.();
      if (!rect || rect.width <= 0 || rect.height <= 0) continue;
      let targetRect = rect;
      let surfaceRect = rect;
      if (element.matches?.('.ui-rail--expanded')) {
        // Split icon/name rails render their 170px frosted name card via ::after
        // outside the 32–42px icon rail box; include it so labels never sit behind it.
        const isRightRail = !!element.closest?.('.gev-panel-rail--right');
        const isLeftRail = !!element.closest?.('.gev-panel-rail--left');
        if (isRightRail || isLeftRail) {
          _expandedOccluderRect.left = isRightRail
            ? rect.left - RAIL_SPLIT_LABEL_EXTENSION_PX
            : rect.left;
          _expandedOccluderRect.top = rect.top;
          _expandedOccluderRect.width =
            rect.width + RAIL_SPLIT_LABEL_EXTENSION_PX;
          _expandedOccluderRect.height = rect.height;
          surfaceRect = targetRect = _expandedOccluderRect;
        }
      } else if (
        element.matches?.(
          '#top-center-actions, #title-bar, #hStories, #account-control, #style-indicator, .hud-top-left, .hud-top-right',
        ) &&
        _canvasHeight > 0
      ) {
        // Extend top-band chrome exclusions up to the top viewport edge with
        // comfortable horizontal/bottom clearance so flight, transit, and
        // satellite callouts never slip into the ~16 px strip above top chrome
        // or between STORIES and ACTIVE STYLE.
        const pad = 10;
        const topEdge = Math.min(rect.top, canvasRect.top);
        _expandedOccluderRect.left = rect.left - pad;
        _expandedOccluderRect.top = topEdge;
        _expandedOccluderRect.width = rect.width + pad * 2;
        _expandedOccluderRect.height = rect.bottom - topEdge + pad;
        surfaceRect = targetRect = _expandedOccluderRect;
      } else if (element.matches?.('#world-timeline') && _canvasHeight > 0) {
        // Extend the timeline bar exclusion to the viewport bottom so labels
        // never get trapped or clipped in the dead strip beneath the timeline.
        const toBottom = canvasRect.top + _canvasHeight - rect.top;
        if (toBottom > rect.height) {
          _expandedOccluderRect.left = rect.left;
          _expandedOccluderRect.top = rect.top;
          _expandedOccluderRect.width = rect.width;
          _expandedOccluderRect.height = toBottom;
          surfaceRect = targetRect = _expandedOccluderRect;
        }
      }
      const isHudTextOrCorner =
        selector === HUD_TEXT_SELECTOR ||
        selector === '#style-indicator' ||
        selector === '#hStories' ||
        selector === '#account-control' ||
        selector === HOST_OCCLUDER_SELECTOR;
      pushUiOcclusionRect(
        targetRect,
        canvasRect,
        !occluderStacksAboveHost(element),
        isHudTextOrCorner,
      );
      // Placement preferences include breathing room around chrome. Detection
      // releases a plate against the exact clip surface so callouts never
      // enter `clipHudText`'s padded HUD-text exclusion box and slice glyphs.
      if (isHudTextOrCorner) {
        _calloutUiRects.push({
          x: targetRect.left - canvasRect.left - OCCLUDER_PADDING_PX,
          y: targetRect.top - canvasRect.top - OCCLUDER_PADDING_PX,
          w: targetRect.width + OCCLUDER_PADDING_PX * 2,
          h: targetRect.height + OCCLUDER_PADDING_PX * 2,
        });
      } else {
        _calloutUiRects.push({
          x: surfaceRect.left - canvasRect.left,
          y: surfaceRect.top - canvasRect.top,
          w: surfaceRect.width,
          h: surfaceRect.height,
        });
      }
    }
  }
  // Each element keeps its OWN rectangle. The inventory used to be reduced to
  // transitive bounding UNIONS of overlapping rects, which is only a
  // requirement for even-odd canvas holes (overlapping holes toggle pixels back
  // on) — and the host no longer punches holes in anything. As placement
  // geometry the unions were actively wrong: a chain of pairwise-overlapping
  // panels collapsed into one enormous rectangle that swept unrelated world
  // space, jumped in size whenever a panel expanded, and in cockpit coalesced
  // to 94-98 % of the viewport. Per-rect exclusions hug the real chrome.
  _solveDirty = true;
  _layoutRevision++;
  return true;
}

function markLayoutDirty() {
  _resizeDirty = true;
  _occludersDirty = true;
  if (!overlayHasPaintWork()) return;
  invalidateHost({ solve: true, layout: true });
}

function markOccludersDirty() {
  _occludersDirty = true;
  if (!overlayHasPaintWork()) return;
  invalidateHost({ solve: true });
}

/**
 * Occluder-element attribute observation is deliberately NOT `subtree`: the
 * inventory only reads each occluder's own border box and visibility, and a
 * descendant cannot change either without the element's ResizeObserver seeing
 * it. Subtree scope added nothing — but it delivered every ticking descendant
 * (the REC-dot blink, chip internals) as an invalidation, which held a parked
 * camera at ~12 requestRender/s for every live overlay source.
 */
const OCCLUDER_ATTRIBUTE_OBSERVATION = Object.freeze({
  attributes: true,
  attributeFilter: Object.freeze(['class', 'style', 'hidden']),
});

/**
 * True when a node either IS inventory chrome or CONTAINS some. Judged against
 * live nodes at record-delivery time, so "append, then set id" within one task
 * is still seen; removals judge the detached subtree, which selector APIs
 * still traverse.
 */
function nodeIsOrContainsOccluderChrome(node) {
  if (!node || typeof node.matches !== 'function') return false; // text/comment nodes
  for (const selector of WORLD_OVERLAY_OCCLUDER_SELECTORS) {
    if (node.matches(selector)) return true;
    if (
      typeof node.querySelector === 'function' &&
      node.querySelector(selector)
    )
      return true;
  }
  return false;
}

function childListTouchesChrome(nodes) {
  if (!nodes) return false;
  for (let i = 0; i < nodes.length; i++) {
    if (nodeIsOrContainsOccluderChrome(nodes[i])) return true;
  }
  return false;
}

/**
 * Shared MutationObserver callback for both observation scopes. Body-level
 * childList records are DISCOVERY only — they matter solely when the churn
 * adds or removes inventory chrome, so a ticking clock's text swaps and other
 * non-chrome element churn are dropped here. Attribute records can only
 * originate from an occluder element itself (element-scoped observation), so
 * they always invalidate. A batch the runtime failed to deliver falls back to
 * the conservative pre-filter behavior.
 */
function handleChromeMutations(records) {
  if (!overlayHasPaintWork()) {
    // Dormant host: keep the pre-filter flag semantics without paying selector
    // checks — the first frame with real paint work force-refreshes anyway.
    _occludersDirty = true;
    return;
  }
  if (!records || typeof records.length !== 'number') {
    markOccludersDirty();
    return;
  }
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record) continue;
    if (
      record.type !== 'childList' ||
      childListTouchesChrome(record.addedNodes) ||
      childListTouchesChrome(record.removedNodes)
    ) {
      markOccludersDirty();
      return;
    }
  }
}

function installUiOccluderObservers() {
  _windowResizeHandler = markLayoutDirty;
  globalThis.window?.addEventListener?.('resize', _windowResizeHandler);
  // A trackpad attached to a tablet changes the backing ratio, not the size.
  _stopTouchOnlyWatch?.();
  _stopTouchOnlyWatch = watchTouchOnly(markLayoutDirty, globalThis.window);
  if (typeof MutationObserver === 'function' && document.body) {
    _mutationObserver = new MutationObserver(handleChromeMutations);
    // Body observation is childList discovery only, filtered in the callback;
    // attribute churn is observed per occluder element, without subtree.
    _mutationObserver.observe(document.body, {
      subtree: true,
      childList: true,
    });
  }
  if (typeof ResizeObserver === 'function') {
    _resizeObserver = new ResizeObserver(markLayoutDirty);
    if (_root) {
      _resizeObserver.observe(_root);
      _observedOccluderElements.add(_root);
    }
    for (const selector of WORLD_OVERLAY_OCCLUDER_SELECTORS) {
      const matches = document.querySelectorAll?.(selector) || [];
      for (const element of matches) {
        if (_observedOccluderElements.has(element)) continue;
        _resizeObserver.observe(element);
        _mutationObserver?.observe?.(element, OCCLUDER_ATTRIBUTE_OBSERVATION);
        _observedOccluderElements.add(element);
      }
    }
  }
}

function clearCanvasSurface(canvas, ctx) {
  if (!ctx || !canvas || !(canvas.width > 0) || !(canvas.height > 0)) return;
  ctx.setTransform?.(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform?.(_canvasDpr, 0, 0, _canvasDpr, 0, 0);
}

/** Clear host-owned surfaces through the single frame path. */
function clearCanvas(
  clearMain = true,
  clearDetection = true,
  clearSurface = true,
) {
  if (clearMain) {
    clearCanvasSurface(_canvas, _ctx);
    _canvasNeedsClear = false;
  }
  if (clearDetection) {
    clearCanvasSurface(_detectionSurface, _detectionCtx);
    _detectionSurfaceNeedsClear = false;
    _detectionSurfaceInk = false;
  }
  if (clearSurface) {
    clearCanvasSurface(_surfaceCanvas, _surfaceCtx);
    _surfaceCanvasNeedsClear = false;
  }
}

function activeEntryCount() {
  let count = 0;
  for (let i = 0; i < _sourceList.length; i++) {
    const source = _sourceList[i];
    if (sourceActive(source)) count += source.entries.size;
  }
  return count;
}

/** Show or hide the shared canvas, writing its style only on a change. */
function showSharedCanvas(shown) {
  if (_canvasShown === shown || !_canvas) return;
  _canvasShown = shown;
  _canvas.style.display = shown ? 'block' : 'none';
}

/** Show or hide the detection surface, writing its style only on a change. */
function showDetectionSurface(shown) {
  if (_detectionSurfaceShown === shown || !_detectionSurface) return;
  _detectionSurfaceShown = shown;
  _detectionSurface.style.display = shown ? 'block' : 'none';
}

/** The first ink of a frame on the shared canvas shows it, before it draws. */
function markSharedInk() {
  _sharedInk = true;
  showSharedCanvas(true);
}

function activeCustomPaintLaneCount(target = null) {
  let count = 0;
  for (let i = 0; i < _customPaintLaneList.length; i++) {
    const record = _customPaintLaneList[i];
    if (record.active && (target === null || record.target === target)) count++;
  }
  return count;
}

function activeFadeCount(timestamp) {
  let count = _activeYieldFadeCount;
  for (let d = 0; d < _domainList.length; d++) {
    const arbiter = _domainList[d].arbiter;
    const stateCount = arbiter.activeStateCount();
    for (let i = 0; i < stateCount; i++) {
      const state = arbiter.activeStateAt(i);
      if (state.selected) {
        if (timestamp - state.enterStartedAt < LABEL_ARBITER_TIMING.fadeInMs)
          count++;
      } else if (
        timestamp - state.exitStartedAt <
        LABEL_ARBITER_TIMING.fadeOutMs
      ) {
        count++;
      }
    }
  }
  return count;
}

function activeLeaderAnimationCount(timestamp) {
  let count = 0;
  for (let i = 0; i < _sourceList.length; i++) {
    const source = _sourceList[i];
    if (!sourceActive(source)) continue;
    for (const entry of source.entries.values()) {
      if (
        entry.leaderAnimationMs > 0 &&
        timestamp - entry.leaderAnimationStartedAt < entry.leaderAnimationMs
      )
        count++;
    }
  }
  return count;
}

function overlayHasPaintWork(timestamp = nowMs()) {
  if (activeCustomPaintLaneCount() > 0) return true;
  if (activeEntryCount() > 0) return true;
  if (!_solveDirty) return activeFadeCount(timestamp) > 0;
  for (let d = 0; d < _domainList.length; d++) {
    if (_domainList[d].arbiter.states.size > 0) return true;
  }
  return false;
}

/** `out = a × b`, 4 × 4 column-major. */
function multiplyMatrices(a, b, out) {
  for (let column = 0; column < 4; column++) {
    const b0 = b[column * 4];
    const b1 = b[column * 4 + 1];
    const b2 = b[column * 4 + 2];
    const b3 = b[column * 4 + 3];
    for (let row = 0; row < 4; row++)
      out[column * 4 + row] =
        a[row] * b0 + a[4 + row] * b1 + a[8 + row] * b2 + a[12 + row] * b3;
  }
  return out;
}

function prepareProjectionMatrix() {
  const { view, projection } = _camera.matrices();
  const matrix = multiplyMatrices(projection, view, _scratchViewProjection);
  _viewProjectionScalars.m0 = matrix[0];
  _viewProjectionScalars.m1 = matrix[1];
  _viewProjectionScalars.m3 = matrix[3];
  _viewProjectionScalars.m4 = matrix[4];
  _viewProjectionScalars.m5 = matrix[5];
  _viewProjectionScalars.m7 = matrix[7];
  _viewProjectionScalars.m8 = matrix[8];
  _viewProjectionScalars.m9 = matrix[9];
  _viewProjectionScalars.m11 = matrix[11];
  _viewProjectionScalars.m12 = matrix[12];
  _viewProjectionScalars.m13 = matrix[13];
  _viewProjectionScalars.m15 = matrix[15];
  return _viewProjectionScalars;
}

function prepareCustomPaintFrame(timestamp, keyhole) {
  const viewProjection = prepareProjectionMatrix();
  const pose = _camera.pose();
  _eye.x = pose.position.x;
  _eye.y = pose.position.y;
  _eye.z = pose.position.z;
  _eyeHeight = pose.height;
  if (_hasPrevCam) {
    const dx = _eye.x - _prevCamX;
    const dy = _eye.y - _prevCamY;
    const dz = _eye.z - _prevCamZ;
    const jumpDistSq = dx * dx + dy * dy + dz * dz;
    const threshold = Math.max(
      CAMERA_TELEPORT_MIN_M,
      Number.isFinite(_eyeHeight)
        ? _eyeHeight * CAMERA_TELEPORT_ALT_RATIO
        : CAMERA_TELEPORT_MIN_M,
    );
    _cameraTeleported = jumpDistSq > threshold * threshold;
  } else {
    _cameraTeleported = false;
    _hasPrevCam = true;
  }
  _prevCamX = _eye.x;
  _prevCamY = _eye.y;
  _prevCamZ = _eye.z;
  if (_cameraTeleported) {
    _solveDirty = true;
  }
  _customPaintFrame.canvas = _canvas;
  _customPaintFrame.surface = _canvas;
  _customPaintFrame.ctx = _ctx;
  _customPaintFrame.width = _canvasWidth;
  _customPaintFrame.height = _canvasHeight;
  _customPaintFrame.dpr = _canvasDpr;
  _customPaintFrame.timestamp = timestamp;
  _customPaintFrame.cameraPosition = _eye;
  _customPaintFrame.cameraHeight = _eyeHeight;
  _customPaintFrame.cameraHeading = Number.isFinite(pose.heading)
    ? pose.heading
    : 0;
  _customPaintFrame.cameraMoveEnd = _pendingCameraMoveEnd;
  _customPaintFrame.cameraTeleported = _cameraTeleported;
  _customPaintFrame.occluder = _occluder;
  _customPaintFrame.keyhole = keyhole;
  _customPaintFrame.uiRectCount = _uiOcclusionRects.length;
  _customPaintFrame.layoutRevision = _layoutRevision;
  _customPaintFrame.hasSurfaceMarkers =
    surfaceCanvasNeeded() || hasActiveSurfaceMarkerEntries();
  const maskSource = _surfaceBracketMaskSourceId
    ? _sources.get(_surfaceBracketMaskSourceId)
    : null;
  _customPaintFrame.surfaceBracketMaskQuad =
    _surfaceBracketMaskSourceId &&
    (!maskSource || (sourceActive(maskSource) && maskSource.options.alpha > 0))
      ? _surfaceBracketMaskQuad
      : null;
  return viewProjection;
}

function isNativeCardEntry(entry) {
  return (
    entry.variant === 'tracked' ||
    ((entry.selected || entry.variant === 'selected') &&
      entry.variant !== 'thumbnail')
  );
}

function bracketSideToCorner(side) {
  if (side === 'TOP' || side === 'above') return 'above';
  if (side === 'BOTTOM' || side === 'below') return 'below';
  if (side === 'RIGHT' || side === 'right') return 'right';
  if (side === 'LEFT' || side === 'left') return 'left';
  return '';
}

function probeProtectedBracket(sourceId, entryId) {
  if (!_protectedBracketLookup) return null;
  _bracketProbe.halfW = 0.0;
  _bracketProbe.halfH = 0.0;
  _bracketProbe.side = '';
  _bracketProbe.rect = _bracketProbeRect;
  _bracketProbeRect.x = 0.0;
  _bracketProbeRect.y = 0.0;
  _bracketProbeRect.w = 0.0;
  _bracketProbeRect.h = 0.0;
  let result;
  try {
    result = _protectedBracketLookup(sourceId, entryId, _bracketProbe);
  } catch {
    return null;
  }
  if (!result) return null;
  const info = typeof result === 'object' ? result : _bracketProbe;
  if (!(info.halfW > 0) && !(info.halfH > 0)) return null;
  return info;
}

function getProjectionRecord(entry) {
  let record = _records.get(entry._overlayKey);
  if (!record) {
    record = {
      uid: _nextRecordUid++,
      key: entry._overlayKey,
      entry,
      position: new Position(),
      screen: new ScreenPoint(),
      projectionStamp: -1,
      layout: entry._overlayLayout,
      placements: [],
      candidate: null,
      distanceAlpha: 1.0,
      paintScale: 1.0,
      leaderProgress: 1.0,
      contentAlpha: 1.0,
      altitudeAlpha: 1.0,
      sourceAlpha: 1.0,
      yieldAlpha: 1.0,
      yieldTarget: 1.0,
      yieldStartAlpha: 1.0,
      yieldChangedAt: Number.NEGATIVE_INFINITY,
      yieldInitialized: false,
      paintedVisible: false,
      morphStartedAt: Number.NaN,
      morphHasFromRect: false,
      morphFromX: 0.0,
      morphFromY: 0.0,
      morphFromW: 0.0,
      morphFromH: 0.0,
      protectedPlacement: null,
      distanceOptions: new DistanceOptions(),
      altitudeOptions: new AltitudeOptions(),
      placementInput: new PlacementInput(),
      scaledPaintPlacement: createOverlayPlacement(),
    };
    record.candidate = {
      key: record.key,
      layerId: entry.source,
      sourceId: entry.id,
      priority: entry.priority,
      centerDistance: 0.5,
      keyholeAlpha: 1.5,
      placements: record.placements,
      screenX: 0.5,
      screenY: 0.5,
      frameStamp: 0,
      paintLane: -1,
      ignoreObstacles: entry.yieldToCards === false,
      minAnchorSeparationPx: 0.5,
      stateless: entry.stateless === true,
      // Declared up front so the arbiter's per-solve scalar caches land in
      // stable double fields instead of transitioning the shape every frame.
      _anchorX: 0.5,
      _anchorY: 0.5,
      _record: record,
    };
    record.candidate.centerDistance = 0;
    record.candidate.keyholeAlpha = 1;
    record.candidate.screenX = 0;
    record.candidate.screenY = 0;
    record.candidate.minAnchorSeparationPx = 0;
    record.candidate._anchorX = 0;
    record.candidate._anchorY = 0;
    _records.set(record.key, record);
  }
  record.entry = entry;
  record.layout = entry._overlayLayout;
  record.candidate.layerId = entry.source;
  record.candidate.sourceId = entry.id;
  record.candidate.priority = entry.priority;
  record.candidate.stateless = entry.stateless;
  record.distanceOptions.minDistance = entry.minDistance;
  record.distanceOptions.maxDistance = entry.maxDistance;
  record.distanceOptions.fadeStartRatio = entry.distanceFadeStartRatio;
  record.altitudeOptions.minAltitude = entry.minAltitude;
  record.altitudeOptions.fadeStart = entry.altitudeFadeStart;
  record.altitudeOptions.fadeEnd = entry.altitudeFadeEnd;
  return record;
}

function resetFrameDomains() {
  for (let d = 0; d < _domainList.length; d++) {
    const domain = _domainList[d];
    // `candidateMap` keeps its table across frames; membership is expressed by
    // `candidate.frameStamp`, and demand tallies are zeroed rather than cleared
    // because `Map#clear` reallocates the backing hash table every call. Stale
    // keys still have to go somewhere, so the index is pruned here — before the
    // frame republishes it — against the previous frame's live cohort.
    pruneKeyedIndex(domain.candidateMap, domain.candidateCount);
    domain.candidateCount = 0;
    domain.protectedCount = 0;
    domain.protectedRectCount = 0;
    domain.sepCount = 0;
    domain.demandBySource.forEach(zeroDemandEntry);
    domain.capacity = 0;
    domain.moving = false;
    domain.solveIntervalMs = Number.POSITIVE_INFINITY;
    domain.topLane = -1;
    domain.minLane = Number.POSITIVE_INFINITY;
  }
}

// Evaluate optional scene presentation outside the shared projection hot path.
// Passing records (rather than intermediate doubles) also avoids boxing the
// ordinary moving-source workload at a non-inlined call boundary.
function applyPresentation(entry, source, record) {
  try {
    const scale = Number(
      typeof entry.presentationScale === 'function'
        ? entry.presentationScale()
        : entry.presentationScale,
    );
    record.paintScale *= Number.isFinite(scale) ? Math.max(0, scale) : 1;
    const alpha = Number(
      typeof entry.sourceAlpha === 'function'
        ? entry.sourceAlpha()
        : entry.sourceAlpha,
    );
    record.sourceAlpha =
      source.options.alpha *
      (Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1);
    const leader = Number(
      typeof entry.leaderProgress === 'function'
        ? entry.leaderProgress()
        : entry.leaderProgress,
    );
    record.leaderProgress = Number.isFinite(leader)
      ? Math.max(0, Math.min(1, leader))
      : 1;
    const content = Number(
      typeof entry.contentAlpha === 'function'
        ? entry.contentAlpha()
        : entry.contentAlpha,
    );
    record.contentAlpha = Number.isFinite(content)
      ? Math.max(0, Math.min(1, content))
      : 1;
    return true;
  } catch {
    return false;
  }
}

function snapshotAndProject(entry, source, viewProjection, keyhole) {
  const record = getProjectionRecord(entry);
  let position;
  try {
    position =
      typeof entry.position === 'function' ? entry.position() : entry.position;
  } catch {
    return null;
  }
  if (
    !position ||
    !Number.isFinite(position.x) ||
    !Number.isFinite(position.y) ||
    !Number.isFinite(position.z)
  ) {
    return null;
  }
  record.position.x = position.x;
  record.position.y = position.y;
  record.position.z = position.z;

  const { x: px, y: py, z: pz } = record.position;
  const clipW =
    viewProjection.m3 * px +
    viewProjection.m7 * py +
    viewProjection.m11 * pz +
    viewProjection.m15;
  if (!(clipW > 0)) return null;
  const invW = 1 / clipW;
  record.screen.x =
    ((viewProjection.m0 * px +
      viewProjection.m4 * py +
      viewProjection.m8 * pz +
      viewProjection.m12) *
      invW *
      0.5 +
      0.5) *
    _canvasWidth;
  record.screen.y =
    (0.5 -
      (viewProjection.m1 * px +
        viewProjection.m5 * py +
        viewProjection.m9 * pz +
        viewProjection.m13) *
        invW *
        0.5) *
    _canvasHeight;
  // Under a sensor lens the scene point shows where the lens draws it; points
  // outside the source texture are black in the shader, and under a tube
  // nothing outside the aperture is drawn at all.
  if (_sensor.warp) {
    if (
      record.screen.x < 0 ||
      record.screen.x > _canvasWidth ||
      record.screen.y < 0 ||
      record.screen.y > _canvasHeight
    )
      return null;
    warpScenePixel(
      record.screen,
      _canvasWidth,
      _canvasHeight,
      _sensor.k1,
      _sensor.k2,
    );
  }
  if (
    _sensor.tube &&
    !insideAperture(
      record.screen.x,
      record.screen.y,
      _canvasWidth,
      _canvasHeight,
      TUBE_ANCHOR_CULL_RADIUS,
    )
  )
    return null;
  const nativeCard = isProtected(entry) && isNativeCardEntry(entry);
  if (nativeCard)
    alignOverlayAnchor(
      record.screen,
      record,
      _canvasDpr,
      _customPaintFrame.timestamp,
    );
  record.projectionStamp = _frameStamp;
  if (
    entry.safeTopRatio > 0 &&
    !(entry.pinned && entry.pinnedBypassesSafeTop)
  ) {
    const safeTop = Math.min(
      entry.safeTopMaxPx,
      _canvasHeight * entry.safeTopRatio,
    );
    if (record.screen.y < safeTop) return null;
  }
  if (
    !isOverlayPointVisible(
      entry,
      record.position,
      record.screen,
      _viewport,
      _occluder,
    )
  )
    return null;

  // Doubles crossing a non-inlined call boundary are boxed, so the two hot
  // scalar steps stay local: the range is computed inline, and the common
  // "no far limit" fade policy resolves without calling out at all. Both are
  // exact restatements of `Cartesian3.distance` / `distanceFade`.
  const cameraPosition = _eye;
  const rangeX = cameraPosition.x - record.position.x;
  const rangeY = cameraPosition.y - record.position.y;
  const rangeZ = cameraPosition.z - record.position.z;
  const distance = Math.sqrt(
    rangeX * rangeX + rangeY * rangeY + rangeZ * rangeZ,
  );
  record.distanceAlpha =
    entry.maxDistance === Number.POSITIVE_INFINITY
      ? distance >= entry.minDistance
        ? 1
        : 0
      : distanceFade(distance, record.distanceOptions);
  const cameraAltitude = _eyeHeight;
  // The distance curve is local for the same reason as the altitude curve
  // below: through a helper the engine may not inline, its result is boxed.
  // `entry.distanceScale` was normalized when the entry was registered.
  const scaleCurve = entry.distanceScale;
  if (!scaleCurve || !Number.isFinite(distance)) {
    record.paintScale = 1;
  } else if (
    distance <= scaleCurve.near ||
    scaleCurve.far === scaleCurve.near
  ) {
    record.paintScale = scaleCurve.nearValue;
  } else if (distance >= scaleCurve.far) {
    record.paintScale = scaleCurve.farValue;
  } else {
    record.paintScale =
      scaleCurve.nearValue +
      (scaleCurve.farValue - scaleCurve.nearValue) *
        ((distance - scaleCurve.near) / (scaleCurve.far - scaleCurve.near));
  }
  // Keep the source-configurable piecewise curve local to the projection hot
  // path. Passing its five doubles through a non-inlined helper boxed them for
  // every thumbnail candidate.
  const altitudeCurve = entry.altitudeScale;
  if (altitudeCurve && Number.isFinite(cameraAltitude)) {
    let altitudeFactor = 1;
    if (cameraAltitude > altitudeCurve.fullEnd) {
      if (cameraAltitude <= altitudeCurve.midEnd) {
        const span = Math.max(1, altitudeCurve.midEnd - altitudeCurve.fullEnd);
        let progress = Math.max(
          0,
          Math.min(1, (cameraAltitude - altitudeCurve.fullEnd) / span),
        );
        if (altitudeCurve.smoothToMid)
          progress = progress * progress * (3 - 2 * progress);
        altitudeFactor = 1 + (altitudeCurve.midValue - 1) * progress;
      } else if (cameraAltitude >= altitudeCurve.end) {
        altitudeFactor = altitudeCurve.endValue;
      } else {
        const progress =
          (cameraAltitude - altitudeCurve.midEnd) /
          Math.max(1, altitudeCurve.end - altitudeCurve.midEnd);
        altitudeFactor =
          altitudeCurve.midValue +
          (altitudeCurve.endValue - altitudeCurve.midValue) * progress;
      }
    }
    record.paintScale *= altitudeFactor;
  }
  record.altitudeAlpha =
    entry.altitudeFadeEnd === Number.POSITIVE_INFINITY
      ? Number.isFinite(cameraAltitude) && cameraAltitude < entry.minAltitude
        ? 0
        : 1
      : altitudeFade(cameraAltitude, record.altitudeOptions);
  record.leaderProgress = 1;
  record.contentAlpha = 1;
  if (
    entry.presentationScale !== 1 ||
    entry.leaderProgress !== 1 ||
    entry.contentAlpha !== 1 ||
    typeof entry.sourceAlpha === 'function'
  ) {
    if (!applyPresentation(entry, source, record)) return null;
  } else {
    record.sourceAlpha = source.options.alpha * entry.sourceAlpha;
  }
  if (
    record.distanceAlpha <= 0 ||
    record.paintScale <= 0 ||
    record.altitudeAlpha <= 0 ||
    record.sourceAlpha <= 0
  )
    return null;

  measureOverlayEntry(_ctx, entry, record.layout);
  const input = record.placementInput;
  input.anchorX = record.screen.x;
  input.anchorY = record.screen.y;
  input.width = record.layout.w * record.paintScale;
  input.height = record.layout.h * record.paintScale;
  input.viewportWidth = _canvasWidth;
  input.viewportHeight = _canvasHeight;
  let preferred = entry.placement;
  if (!nativeCard && !Number.isNaN(record.morphStartedAt)) {
    record.morphStartedAt = Number.NaN;
    record.morphHasFromRect = false;
  }
  const bracket = nativeCard
    ? probeProtectedBracket(entry.source, entry.id)
    : null;
  if (bracket) {
    const halfW = bracket.halfW > 0 ? bracket.halfW : bracket.halfH;
    const halfH = bracket.halfH > 0 ? bracket.halfH : bracket.halfW;
    const tick = NATIVE_CARD_STYLE.tickGapPx;
    input.gap = halfH + tick;
    input.gapY = halfH + tick;
    input.gapX = halfW + tick;
    input.leaderOffset = halfH;
    input.leaderOffsetY = halfH;
    input.leaderOffsetX = halfW;
    if (preferred === 'auto' && bracket.side) {
      const sideCorner = bracketSideToCorner(bracket.side);
      if (
        sideCorner &&
        (!entry.verticalOnly ||
          sideCorner === 'above' ||
          sideCorner === 'below')
      ) {
        preferred = sideCorner;
      }
    }
    if (
      Number.isNaN(record.morphStartedAt) &&
      bracket.rect &&
      bracket.rect.w > 0 &&
      bracket.rect.h > 0 &&
      Number.isFinite(bracket.rect.x) &&
      Number.isFinite(bracket.rect.y)
    ) {
      record.morphHasFromRect = true;
      record.morphFromX = bracket.rect.x;
      record.morphFromY = bracket.rect.y;
      record.morphFromW = bracket.rect.w;
      record.morphFromH = bracket.rect.h;
    }
  } else if (entry.anchorRadiusPx > 0) {
    const anchorScale = entry.anchorRadiusScale
      ? distanceScale(distance, entry.anchorRadiusScale)
      : 1;
    const anchorRadius = entry.anchorRadiusPx * anchorScale;
    const clearance = nativeCard
      ? Math.max(
          entry.minAnchorGapPx,
          entry.anchorGapPaddingPx > 0
            ? entry.anchorGapPaddingPx
            : NATIVE_CARD_STYLE.tickGapPx,
        )
      : Math.max(entry.minAnchorGapPx, anchorRadius + entry.anchorGapPaddingPx);
    const gap = anchorRadius + clearance;
    input.gap = gap;
    input.gapX = gap;
    input.gapY = gap;
    input.leaderOffset = anchorRadius;
    input.leaderOffsetX = anchorRadius;
    input.leaderOffsetY = anchorRadius;
  } else {
    input.gap = entry.gapPx;
    input.gapX = entry.gapPx;
    input.gapY = entry.gapPx;
    input.leaderOffset = entry.leaderOffsetPx;
    input.leaderOffsetX = entry.leaderOffsetPx;
    input.leaderOffsetY = entry.leaderOffsetPx;
  }
  input.preferred = preferred;
  input.verticalOnly = entry.verticalOnly;
  input.viewportMargin = entry.viewportMargin;
  placementVariants(input, record.placements);
  // UI exclusion is a PREFERENCE for chrome that composites ABOVE the host, and
  // a HARD VETO for chrome that composites below it.
  //
  // The soft half exists because deleting an entry whose every variant collides
  // is what made cards hop between corners and then fade out near a panel, and
  // what left cockpit with nothing. Keeping the placement is safe only when the
  // chrome paints over the card anyway.
  //
  // That justification fails for chrome UNDER the host — `#intel-hud` is z2,
  // below both host surfaces — where a kept placement would render ON TOP of the
  // HUD text. Labels never cover the UI, so those rects keep the absolute veto.
  let softClear = 0;
  for (let i = 0; i < record.placements.length; i++) {
    const placement = record.placements[i];
    if (overlayRectIntersectsAny(placement.rect, _uiOcclusionRects)) continue;
    record.placements[softClear++] = placement;
  }
  if (softClear === 0) {
    if (!isProtected(entry)) {
      // Ambient entries never slice behind HUD chrome (search bar, timeline,
      // open drawers, corner actions, attribution): suppress cleanly when no
      // placement variant clears UI chrome.
      record.placements.length = 0;
    } else {
      // Protected (selected/tracked/pinned) entries fall back to placements
      // that at least clear below-host chrome so viewport-filling chrome never
      // deletes the active subject.
      let hardClear = 0;
      for (let i = 0; i < record.placements.length; i++) {
        const placement = record.placements[i];
        if (overlayRectIntersectsAnyHard(placement.rect, _uiOcclusionRects))
          continue;
        record.placements[hardClear++] = placement;
      }
      record.placements.length = hardClear;
    }
  } else {
    record.placements.length = softClear;
  }
  if (record.placements.length === 0) return null;
  let centerDistance = Number.POSITIVE_INFINITY;
  for (let i = 0; i < record.placements.length; i++) {
    const placement = record.placements[i];
    // `Math.hypot` is variadic and allocates per call; screen-space offsets
    // never approach the overflow range it exists to guard.
    const dx = placement.centerX - keyhole.centerX;
    const dy = placement.centerY - keyhole.centerY;
    const distanceFromCenter = Math.sqrt(dx * dx + dy * dy);
    if (distanceFromCenter < centerDistance) {
      centerDistance = distanceFromCenter;
    }
  }
  // Shared keyhole alpha is radial and monotonic, so the closest surviving
  // placement is exactly the maximum-alpha placement. Evaluate inline without
  // `Math.hypot` or cross-module double boxing, then re-evaluate at paint.
  let keyholeAlpha = 1;
  if (_sensor.tube) {
    // The tube is black past its rim: no outside floor, no feather band.
    keyholeAlpha = centerDistance < keyhole.radius ? 1 : 0;
  } else if (entry.edgeFade === 'keyhole') {
    const radius = keyhole.radius;
    if (!(radius > 0) || !Number.isFinite(centerDistance)) {
      keyholeAlpha = 0;
    } else if (centerDistance > radius) {
      const feather = keyhole.featherPx;
      const outside = Number.isFinite(_keyholeOutsideOpacity)
        ? _keyholeOutsideOpacity
        : 0;
      if (!(feather > 0) || centerDistance >= radius + feather) {
        keyholeAlpha = outside;
      } else {
        const progress = (centerDistance - radius) / feather;
        keyholeAlpha =
          progress <= 0
            ? 1
            : progress >= 1
              ? outside
              : 1 - (1 - outside) * progress;
      }
    }
  }
  record.candidate.keyholeAlpha = keyholeAlpha;
  record.candidate.centerDistance = centerDistance;
  // Anchor separation is authored in unscaled CSS px; the shipped pass scaled it
  // with the card, so a zoomed-out (smaller) card needs proportionally less room.
  record.candidate.minAnchorSeparationPx =
    entry.minAnchorSeparationPx > 0
      ? entry.minAnchorSeparationPx * record.paintScale
      : 0;
  record.candidate.screenX = record.screen.x;
  record.candidate.screenY = record.screen.y;
  record.candidate.ignoreObstacles = entry.yieldToCards === false;
  return record;
}

/**
 * Project every active cohort into the pooled per-domain candidate buffers.
 * Nothing here allocates per painted entry in steady state: records, candidate
 * objects, placement objects, and the domain buffers are all reused, and live
 * membership is carried by `candidate.frameStamp` instead of a rebuilt map.
 */
function collectFrameCandidates(keyhole, viewProjection) {
  resetFrameDomains();
  let candidateCount = 0;
  let projectedCount = 0;
  for (let s = 0; s < _sourceList.length; s++) {
    const source = _sourceList[s];
    if (!sourceActive(source)) continue;
    for (let c = 0; c < source.cohortCount; c++) {
      const domainId = source.cohortDomainIds[c];
      const cohort = source.cohortLists[c];
      const domain = getOrCreateDomain(domainId);
      domain.capacity =
        domainId === 'ambient-card'
          ? Math.min(
              AMBIENT_CARD_COLLISION_CAPACITY,
              domain.capacity + source.options.collisionCapacity,
            )
          : Math.max(domain.capacity, source.options.collisionCapacity);
      domain.moving ||= source.options.moving;
      domain.solveIntervalMs = Math.min(
        domain.solveIntervalMs,
        source.options.solveIntervalMs,
      );
      domain.demandBySource.set(
        source.id,
        source.demandByDomain.get(domainId) || 0,
      );
      domain.limitsBySource.set(source.id, source.options.maxVisible);
      candidateCount += cohort.length;
      for (let i = 0; i < cohort.length; i++) {
        const entry = cohort[i];
        // Source-owned stable slots are dereferenced on every frame, before
        // the numeric projection path. Ambient CCTV has no pre-frame chrome;
        // the shipped pinned-card exception remains immediate feedback.
        if (entry.requireImage && !entry.pinned) {
          const imageSlot = entry._overlayImageSlot;
          if (
            imageSlot
              ? !(imageSlot.stamp > 0) || !imageSlot.frame
              : !entry.image
          )
            continue;
        }
        const record = snapshotAndProject(
          entry,
          source,
          viewProjection,
          keyhole,
        );
        if (!record) continue;
        // Anchor separation runs HERE, not inside the arbiter. The shipped pass
        // filtered the candidate list and then drew it; rejecting inside the
        // arbiter's fill loop instead leaves the source's quota permanently
        // unfillable, so it rebuilds its spatial queue every solve. Filtering
        // first keeps the quota honest.
        // Cohorts arrive in rank order (nearest/highest priority first), which is
        // the order the shipped greedy accept used.
        const separation = record.candidate.minAnchorSeparationPx;
        if (separation > 0 && !isProtected(record.entry)) {
          let clear = true;
          for (let k = 0; k < domain.sepCount; k++) {
            if (domain.sepSource[k] !== source.id) continue;
            const dx = record.candidate.screenX - domain.sepX[k];
            const dy = record.candidate.screenY - domain.sepY[k];
            const required =
              separation > domain.sepR[k] ? separation : domain.sepR[k];
            if (dx * dx + dy * dy < required * required) {
              clear = false;
              break;
            }
          }
          if (!clear) continue;
          const slot = domain.sepCount++;
          domain.sepX[slot] = record.candidate.screenX;
          domain.sepY[slot] = record.candidate.screenY;
          domain.sepR[slot] = separation;
          domain.sepSource[slot] = source.id;
        }
        projectedCount++;
        const entryLane = paintLaneForOverlayEntry(record.entry);
        record.candidate.paintLane = entryLane;
        if (isProtected(record.entry)) {
          domain.protectedCandidates[domain.protectedCount++] =
            record.candidate;
        } else {
          if (entryLane > domain.topLane) domain.topLane = entryLane;
          if (entryLane < domain.minLane) domain.minLane = entryLane;
          record.candidate.frameStamp = _frameStamp;
          domain.candidates[domain.candidateCount++] = record.candidate;
          domain.candidateMap.set(record.key, record.candidate);
        }
      }
    }
  }

  for (let d = 0; d < _domainList.length; d++) {
    const domain = _domainList[d];
    sortPooledRange(
      domain.protectedCandidates,
      domain.protectedCount,
      compareProtectedCandidates,
    );
    for (let p = 0; p < domain.protectedCount; p++) {
      const candidate = domain.protectedCandidates[p];
      let placement = null;
      for (let i = 0; i < candidate.placements.length; i++) {
        const candidatePlacement = candidate.placements[i];
        if (
          overlayRectIntersectsAny(
            candidatePlacement.rect,
            domain.protectedRects,
            domain.protectedRectCount,
          )
        )
          continue;
        placement = candidatePlacement;
        break;
      }
      placement ||= leastOverlappingPlacement(
        candidate.placements,
        domain.protectedRects,
        domain.protectedRectCount,
      );
      candidate._record.protectedPlacement = placement;
      if (placement)
        domain.protectedRects[domain.protectedRectCount++] = placement.rect;
    }
    for (let a = 0; a < domain.candidateCount; a++) {
      const candidate = domain.candidates[a];
      let count = 0;
      for (let i = 0; i < candidate.placements.length; i++) {
        const placement = candidate.placements[i];
        if (
          overlayRectIntersectsAny(
            placement.rect,
            domain.protectedRects,
            domain.protectedRectCount,
          )
        )
          continue;
        candidate.placements[count++] = placement;
      }
      candidate.placements.length = count;
      if (count === 0) candidate.frameStamp = 0;
    }
    let count = 0;
    for (let i = 0; i < domain.candidateCount; i++) {
      if (domain.candidates[i].frameStamp !== _frameStamp) continue;
      domain.candidates[count++] = domain.candidates[i];
    }
    domain.candidateCount = count;
    domain.candidates.length = count;
    domain.protectedCandidates.length = domain.protectedCount;
    domain.protectedRects.length = domain.protectedRectCount;
    if (!Number.isFinite(domain.solveIntervalMs))
      domain.solveIntervalMs = DEFAULT_MOVING_SOLVE_MS;
  }
  let candidateIndexSize = 0;
  for (let d = 0; d < _domainList.length; d++)
    candidateIndexSize += _domainList[d].candidateMap.size;
  _diagnostics.candidateIndexSize = candidateIndexSize;
  _diagnostics.candidateCount = candidateCount;
  _diagnostics.projectedCount = projectedCount;
}

function addPaintItem(record, placement, temporalAlpha, selected) {
  if (!record || !placement) return;
  const item =
    _paintItemPool[_paintCount] ||
    (_paintItemPool[_paintCount] = new PaintItem());
  item.record = record;
  item.placement = placement;
  item.temporalAlpha = temporalAlpha;
  item.selected = selected;
  item.lane = paintLaneForOverlayEntry(record.entry);
  item.zIndex = record.entry.zIndex;
  item.key = record.key;
  item.collisionHidden = false;
  item.yieldAlpha = 1;
  item.stamp = _frameStamp;
  _paintQueue[_paintCount++] = item;
  // Keyed by source and id, not `record.key`, so a lookup builds no string.
  // Also holds cards fading out after they left `_records`.
  let bySource = _queuedItemBySource.get(record.entry.source);
  if (!bySource) {
    bySource = new Map();
    _queuedItemBySource.set(record.entry.source, bySource);
  }
  bySource.set(record.entry.id, item);
}

/** Drop index rows for entries that stopped painting (bounded, not per frame). */
function pruneQueuedItemIndex() {
  for (const [sourceId, bySource] of _queuedItemBySource) {
    for (const [entryId, item] of bySource) {
      // A pooled item that now paints another entry keeps a fresh stamp.
      const entry = item.record.entry;
      if (
        item.stamp !== _frameStamp ||
        entry.id !== entryId ||
        entry.source !== sourceId
      ) {
        bySource.delete(entryId);
      }
    }
    if (bySource.size === 0) _queuedItemBySource.delete(sourceId);
  }
}

function sourceCanPaint(sourceId) {
  const source = _sources.get(sourceId);
  return !!source && sourceActive(source);
}

function compareDomainSolveOrder(a, b) {
  return b.topLane - a.topLane || compareStableKeys(a.id, b.id);
}

function clearOverlayCooldownTimer() {
  if (_overlayCooldownTimer !== null) {
    clearTimeout(_overlayCooldownTimer);
    _overlayCooldownTimer = null;
  }
  _overlayCooldownAt = Number.POSITIVE_INFINITY;
}

function scheduleOverlayCooldownRetry(targetMs, now) {
  if (!Number.isFinite(targetMs)) {
    clearOverlayCooldownTimer();
    return;
  }
  if (_overlayCooldownTimer !== null && _overlayCooldownAt <= targetMs + 1) {
    return;
  }
  clearOverlayCooldownTimer();
  _overlayCooldownAt = targetMs;
  const delay = Math.max(16, Math.ceil(targetMs - now));
  _overlayCooldownTimer = setTimeout(() => {
    _overlayCooldownTimer = null;
    _overlayCooldownAt = Number.POSITIVE_INFINITY;
    if (!_destroyed && _viewer) {
      _solveDirty = true;
      requestOverlayRender();
    }
  }, delay);
  _overlayCooldownTimer?.unref?.();
}

function solveDomains(timestamp, keyhole) {
  _paintCount = 0;
  _deferredSurfaceThumbnails.length = 0;
  _nextDomainCooldownAt = Number.POSITIVE_INFINITY;
  let solveMs = 0;
  let selectedCount = 0;
  let fadingCount = 0;
  let solveRevision = 0;
  const domainCount = _domainList.length;
  for (let d = 0; d < domainCount; d++) _domainSolveOrder[d] = _domainList[d];
  _domainSolveOrder.length = domainCount;
  if (domainCount > 1) {
    sortPooledRange(_domainSolveOrder, domainCount, compareDomainSolveOrder);
  }
  // Emit all protected (selected/tracked/pinned) entries first so every ambient
  // domain sees strictly higher-lane protected cards as obstacles regardless of
  // which domain hosts them.
  for (let d = 0; d < domainCount; d++) {
    const domain = _domainSolveOrder[d];
    for (let p = 0; p < domain.protectedCount; p++) {
      const record = domain.protectedCandidates[p]._record;
      addPaintItem(
        record,
        record.protectedPlacement,
        record.entry.temporalAlpha,
        true,
      );
      selectedCount++;
    }
  }
  for (let d = 0; d < domainCount; d++) {
    const domain = _domainSolveOrder[d];
    const movingSolveDue =
      domain.moving && timestamp - domain.lastSolveAt >= domain.solveIntervalMs;
    const cooldownDue = timestamp >= domain.nextCooldownRetryAt;
    const domainMinLane = domain.minLane;
    let shouldRunSolve = _solveDirty || movingSolveDue || cooldownDue;
    let obsCount = 0;
    let obsSig = 0;
    // Static domains (`!domain.moving`) track which higher-lane entries cross
    // the 0.35 opacity threshold by identity so underlying cards re-solve when
    // a new blocker fades in or clears, without 60 Hz scans for moving domains.
    if (
      !shouldRunSolve &&
      !domain.moving &&
      domain.candidateCount > 0 &&
      _paintCount > 0
    ) {
      for (let q = 0; q < _paintCount; q++) {
        const prev = _paintQueue[q];
        if (prev.lane <= domainMinLane) continue;
        const rec = prev.record;
        let alpha =
          rec.sourceAlpha *
          prev.temporalAlpha *
          rec.distanceAlpha *
          rec.altitudeAlpha;
        if (alpha <= OBSTACLE_ALPHA_MIN) continue;
        if (keyhole && rec.entry.edgeFade === 'keyhole') {
          alpha *= entryKeyholeAlpha(rec.entry, prev.placement, keyhole);
          if (alpha <= OBSTACLE_ALPHA_MIN) continue;
        }
        obsCount++;
        obsSig = (Math.imul(obsSig, 31) + rec.uid) | 0;
      }
      if (
        obsCount !== domain.lastObstacleCount ||
        obsSig !== domain.lastObstacleHash
      ) {
        shouldRunSolve = true;
      }
    }
    if (shouldRunSolve) {
      if (_cameraTeleported) {
        // Drop any already-fading entries before solving so off-continent cards
        // never ghost across an instantaneous camera teleport.
        for (const [key, state] of domain.arbiter.states) {
          if (!state.selected) {
            domain.arbiter.states.delete(key);
            domain.arbiter._stateListDirty = true;
          }
        }
      }
      let boxCount = 0;
      obsCount = 0;
      obsSig = 0;
      if (domain.candidateCount > 0 && _paintCount > 0) {
        for (let q = 0; q < _paintCount; q++) {
          const prev = _paintQueue[q];
          if (prev.lane <= domainMinLane) continue;
          const rec = prev.record;
          let alpha =
            rec.sourceAlpha *
            prev.temporalAlpha *
            rec.distanceAlpha *
            rec.altitudeAlpha;
          if (alpha <= OBSTACLE_ALPHA_MIN) continue;
          if (keyhole && rec.entry.edgeFade === 'keyhole') {
            alpha *= entryKeyholeAlpha(rec.entry, prev.placement, keyhole);
            if (alpha <= OBSTACLE_ALPHA_MIN) continue;
          }
          obsCount++;
          obsSig = (Math.imul(obsSig, 31) + rec.uid) | 0;
          const r = prev.placement.rect;
          let box = _domainObstaclePool[boxCount];
          if (!box) {
            box = { x: 0, y: 0, w: 0, h: 0, lane: 0 };
            _domainObstaclePool[boxCount] = box;
          }
          box.x = r.x - OBSTACLE_INFLATE_PX;
          box.y = r.y - OBSTACLE_INFLATE_PX;
          box.w = r.w + OBSTACLE_INFLATE_PX * 2;
          box.h = r.h + OBSTACLE_INFLATE_PX * 2;
          box.lane = prev.lane;
          _domainObstacles[boxCount++] = box;
        }
      }
      // Drawn marker discs, for a domain that holds surface-marker labels.
      if (
        domain.candidateCount > 0 &&
        domainMinLane < MARKER_OBSTACLE_LANE &&
        _markerObstacles.size > 0
      ) {
        for (const [markerSourceId, held] of _markerObstacles) {
          if (_sources.get(markerSourceId)?.options.visible === false) continue;
          const half = held.halfExtent;
          const xy = held.xy;
          for (let m = 0; m < held.count; m++) {
            const x = xy[m * 2];
            const y = xy[m * 2 + 1];
            // NaN, behind the eye, fails every test.
            if (!(
              x >= -half &&
              y >= -half &&
              x <= _canvasWidth + half &&
              y <= _canvasHeight + half
            ))
              continue;
            let box = _domainObstaclePool[boxCount];
            if (!box) {
              box = { x: 0, y: 0, w: 0, h: 0, lane: 0 };
              _domainObstaclePool[boxCount] = box;
            }
            box.x = x - half;
            box.y = y - half;
            box.w = half * 2;
            box.h = half * 2;
            box.lane = MARKER_OBSTACLE_LANE;
            _domainObstacles[boxCount++] = box;
          }
        }
      }
      const started = nowMs();
      _solveOptions.capacity = Math.min(
        domain.capacity,
        domain.candidates.length,
      );
      _solveOptions.demandByLayer = domain.demandBySource;
      _solveOptions.limitsByLayer = domain.limitsBySource;
      _solveOptions.obstacles = boxCount > 0 ? _domainObstacles : null;
      _solveOptions.obstacleCount = boxCount;
      _solveOptions.incumbentOverlap = 'yield';
      _solveOptions.now = timestamp;
      // The host publishes its own pooled counters below, so duplicating a
      // per-layer diagnostic object in the arbiter adds no observable data.
      _solveOptions.collectDiagnostics = false;
      domain.arbiter.solve(domain.candidates, _solveOptions);
      solveMs += nowMs() - started;
      domain.lastSolveAt = timestamp;
      domain.lastObstacleCount = obsCount;
      domain.lastObstacleHash = obsSig;
      domain.nextCooldownRetryAt = domain.arbiter.nextCooldownRetryAt;
      if (_cameraTeleported) {
        // Immediately flush any entry that just transitioned out of view on a
        // teleport cut (instead of letting it render at full opacity for 1-2
        // ghost frames over the new continent).
        for (const [key, state] of domain.arbiter.states) {
          if (!state.selected) {
            domain.arbiter.states.delete(key);
            domain.arbiter._stateListDirty = true;
          }
        }
      }
    }
    if (
      Number.isFinite(domain.nextCooldownRetryAt) &&
      domain.nextCooldownRetryAt < _nextDomainCooldownAt
    ) {
      _nextDomainCooldownAt = domain.nextCooldownRetryAt;
    }
    const rendered = domain.arbiter.renderEntries(
      domain.candidateMap,
      timestamp,
      domain.renderEntries,
      domain.limitsBySource,
    );
    for (let r = 0; r < rendered.length; r++) {
      const renderedEntry = rendered[r];
      const candidate = renderedEntry.candidate;
      const record = candidate?._record;
      if (!record || !sourceCanPaint(record.entry.source)) continue;
      if (renderedEntry.selected && candidate.frameStamp !== _frameStamp)
        continue;
      // Never replay a fading-out card's stale screen coordinates once its
      // world anchor has rotated behind the horizon or far off-screen (e.g.
      // after jumping across continents or zooming into another region).
      if (!renderedEntry.selected && candidate.frameStamp !== _frameStamp) {
        if (_cameraTeleported) continue;
        const pos = record.entry?.cullPosition || record.position;
        if (pos) {
          if (_occluder?.isPointVisible && !_occluder.isPointVisible(pos)) {
            continue;
          }
          const vp = _scratchViewProjection;
          const cw = vp[3] * pos.x + vp[7] * pos.y + vp[11] * pos.z + vp[15];
          if (!(cw > 0)) continue;
          const invW = 1 / cw;
          const sx =
            ((vp[0] * pos.x + vp[4] * pos.y + vp[8] * pos.z + vp[12]) *
              invW *
              0.5 +
              0.5) *
            _canvasWidth;
          const sy =
            (0.5 -
              (vp[1] * pos.x + vp[5] * pos.y + vp[9] * pos.z + vp[13]) *
                invW *
                0.5) *
            _canvasHeight;
          if (
            sx < -_canvasWidth * 0.25 ||
            sx > _canvasWidth * 1.25 ||
            sy < -_canvasHeight * 0.25 ||
            sy > _canvasHeight * 1.25
          ) {
            continue;
          }
        }
      }
      // Ambient entries never paint underneath HUD chrome (e.g. when a drawer
      // opens or the camera pans a settled ambient card behind a bar).
      if (
        !isProtected(record.entry) &&
        _uiOcclusionRects.length > 0 &&
        overlayRectIntersectsAny(
          renderedEntry.placement.rect,
          _uiOcclusionRects,
        )
      ) {
        continue;
      }
      // No second UI veto here. The placement already went through the
      // exclusion preference at projection; re-testing it meant that a panel
      // expanding over a settled card evicted the card outright — it popped
      // out and then had to fade back in — instead of simply sliding beneath
      // the chrome that composites above this host anyway.
      addPaintItem(
        record,
        renderedEntry.placement,
        renderedEntry.temporalAlpha * record.entry.temporalAlpha,
        renderedEntry.selected,
      );
      if (renderedEntry.selected) selectedCount++;
      else fadingCount++;
    }
    solveRevision += domain.arbiter.solveRevision;
  }
  _paintQueue.length = _paintCount;
  if (_frameStamp % QUEUED_ITEM_PRUNE_FRAMES === 0) pruneQueuedItemIndex();
  _solveDirty = false;
  _diagnostics.solveMs = solveMs;
  _diagnostics.selectedCount = selectedCount;
  _diagnostics.fadingCount = fadingCount;
  _diagnostics.solveRevision = solveRevision;
}

function publishPaintRect(item) {
  const { record, placement } = item;
  const rect =
    _paintRectPool[_paintRectCount] ||
    (_paintRectPool[_paintRectCount] = new PaintRect());
  _paintRectCount++;
  rect.anchorX = placement.anchorX;
  rect.anchorY = placement.anchorY;
  rect.x = placement.rect.x;
  rect.y = placement.rect.y;
  rect.w = placement.rect.w;
  rect.h = placement.rect.h;
  rect.sourceId = record.entry.source;
  rect.entryId = record.entry.id;
  rect.entry = record.entry;
  rect.key = record.key;
  rect.stamp = _frameStamp;
  _paintRectByKey.set(record.key, rect);
  if (
    record.entry.interactive &&
    (!_sensor.tube ||
      insideAperture(
        placement.centerX,
        placement.centerY,
        _canvasWidth,
        _canvasHeight,
        TUBE_OVERLAY_CLIP_RADIUS,
      ))
  )
    _hitRects[_hitRectCount++] = rect;
}

/** Publish the action list to every subscriber. */
function presentActions(next) {
  _actions = next && Object.freeze(next);
  for (const listener of _actionsListeners) listener(_actions);
}

/**
 * Receive the visible map target list now and after every change.
 * @param {(view: ?object) => void} listener
 * @returns {() => void} Unsubscribe.
 */
export function subscribeWorldOverlayActions(listener) {
  _actionsListeners.add(listener);
  listener(_actions);
  return () => _actionsListeners.delete(listener);
}

/**
 * Focus a listed target, as its button does, announcing an accepted focus.
 * @param {object} owner The `owner` of the list the button belongs to.
 * @param {string} key The item's key.
 */
export function activateWorldOverlayAction(owner, key) {
  if (!_actions || owner !== _actions.owner) return;
  const item = _actions.items.find((candidate) => candidate.key === key);
  const activate = _accessibleActivatorByKey.get(key);
  if (!item || !activate) return;
  const accepted = activate();
  if (accepted !== false && _actions?.owner === owner) {
    presentActions({
      ..._actions,
      status: item.status || t('Focusing {label}', { label: item.label }),
      announced: _actions.announced + 1,
    });
  }
}

/** Keep a stable, bounded accessible mirror of currently painted actions. */
function syncAccessibleActions() {
  if (!_actions) return;
  let hasAccessible = false;
  for (let i = _hitRectCount - 1; i >= 0; i--) {
    const entry = _hitRects[i].entry;
    if (entry?.accessibilityLabel && typeof entry.activate === 'function') {
      hasAccessible = true;
      break;
    }
  }
  if (!hasAccessible) {
    if (_accessibleActivatorByKey.size > 0) _accessibleActivatorByKey.clear();
    if (_accessibilitySignature === '') return;
    _accessibilitySignature = '';
    presentActions({ ..._actions, items: [] });
    return;
  }
  _accessibleActivatorByKey.clear();
  const items = [];
  for (let i = _hitRectCount - 1; i >= 0; i--) {
    const rect = _hitRects[i];
    const entry = rect.entry;
    if (!entry?.accessibilityLabel || typeof entry.activate !== 'function')
      continue;
    if (_accessibleActivatorByKey.has(rect.key)) continue;
    _accessibleActivatorByKey.set(rect.key, entry.activate);
    items.push({
      key: rect.key,
      label: entry.accessibilityLabel,
      status: entry.activationStatus,
      selected: entry.selected === true,
    });
  }
  const signature = items
    .map(
      (item) =>
        `${item.key}\u0000${item.label}\u0000${item.selected ? '1' : '0'}`,
    )
    .join('\u0001');
  if (signature === _accessibilitySignature) return;
  _accessibilitySignature = signature;
  presentActions({ ..._actions, items });
}

let _detectionSurfacePrepared = false;
let _surfaceCanvasPrepared = false;

/** Clip a context to the tube's aperture while an NVG / FLIR tube draws. */
function clipToSensorAperture(ctx) {
  if (!_sensor.tube || typeof ctx?.arc !== 'function') return;
  const circle = apertureCircle(
    _canvasWidth,
    _canvasHeight,
    TUBE_OVERLAY_CLIP_RADIUS,
  );
  ctx.beginPath();
  ctx.arc(circle.x, circle.y, circle.r, 0, Math.PI * 2);
  ctx.clip();
}

function paintCustomLane(lane) {
  for (let i = 0; i < _customPaintLaneList.length; i++) {
    const record = _customPaintLaneList[i];
    if (!record.active || record.lane !== lane) continue;
    const detectionTarget = record.target === PAINT_TARGET_DETECTION;
    const surfaceTarget = record.target === PAINT_TARGET_SURFACE;
    const surface = detectionTarget
      ? _detectionSurface
      : surfaceTarget
        ? _surfaceCanvas
        : _canvas;
    const ctx = detectionTarget
      ? _detectionCtx
      : surfaceTarget
        ? _surfaceCtx
        : _ctx;
    if (!surface || !ctx) continue;
    _customPaintFrame.surface = surface;
    _customPaintFrame.ctx = ctx;
    if (record.shouldPaint && record.shouldPaint(_customPaintFrame) === false) {
      // A held frame keeps the pixels it already holds, and shows them.
      if (detectionTarget && _detectionSurfaceInk) showDetectionSurface(true);
      continue;
    }
    // Whether a painter draws is its own business: one that runs counts as ink.
    if (detectionTarget) showDetectionSurface(true);
    else if (!surfaceTarget && !_sharedInk) markSharedInk();
    if (detectionTarget && !_detectionSurfacePrepared) {
      clearCanvas(false, true, false);
      _detectionSurfacePrepared = true;
    }
    if (surfaceTarget && !_surfaceCanvasPrepared) {
      clearCanvas(false, false, true);
      _surfaceCanvasPrepared = true;
    }
    ctx.save();
    clipToSensorAperture(ctx);
    try {
      // Each custom lane applies the exclusions appropriate to its content.
      // Detection clips bracket strokes against HUD text on the shared lane.
      record.painter(_customPaintFrame);
      if (detectionTarget) {
        _detectionSurfaceNeedsClear = true;
        _detectionSurfaceInk = true;
      }
      if (surfaceTarget) _surfaceCanvasNeedsClear = true;
    } finally {
      ctx.restore();
    }
  }
}

/** Keyhole edge fade of one placed entry (1 for entries that do not fade). */
function entryKeyholeAlpha(entry, placement, keyhole) {
  // Under an NVG / FLIR tube every entry, faded or not, shows only inside
  // the aperture: outside it the picture is black.
  if (_sensor.tube)
    return insideAperture(
      placement.centerX,
      placement.centerY,
      _canvasWidth,
      _canvasHeight,
      TUBE_OVERLAY_CLIP_RADIUS,
    )
      ? 1
      : 0;
  if (entry.edgeFade !== 'keyhole') return 1;
  const cx = placement.centerX;
  const cy = placement.centerY;
  const radius = keyhole ? keyhole.radius : 0;
  if (!(radius > 0) || !Number.isFinite(cx) || !Number.isFinite(cy)) return 0;
  const keyholeX = cx - keyhole.centerX;
  const keyholeY = cy - keyhole.centerY;
  const distSq = keyholeX * keyholeX + keyholeY * keyholeY;
  if (distSq <= radius * radius) return 1;
  const outside = Number.isFinite(_keyholeOutsideOpacity)
    ? _keyholeOutsideOpacity
    : 0;
  const feather = keyhole.featherPx;
  if (!(feather > 0)) return outside;
  const dist = Math.sqrt(distSq);
  if (dist >= radius + feather) return outside;
  const progress = (dist - radius) / feather;
  return progress <= 0
    ? 1
    : progress >= 1
      ? outside
      : 1 - (1 - outside) * progress;
}

function paintEntryItem(item, keyhole, sonar, timestamp) {
  if (item.collisionHidden || item.yieldAlpha <= 0.001) return;
  const { record, placement } = item;
  const entry = record.entry;
  const keyholeAlpha = entryKeyholeAlpha(entry, placement, keyhole);
  // All channels are normalized at their source. Keep the multiply on
  // the hot paint path so its intermediate doubles remain unboxed; the pure
  // `combinedOverlayAlpha` export still specifies/tests the same binding.
  const finalAlpha =
    record.sourceAlpha *
    item.temporalAlpha *
    item.yieldAlpha *
    record.distanceAlpha *
    record.altitudeAlpha *
    keyholeAlpha *
    (sonar ? sonar.label(sonar.at(placement.anchorX, placement.anchorY)) : 1);
  if (finalAlpha <= 0.001) return;
  record.paintedVisible = true;
  let morphProgress = 1;
  let detailAlpha = 1;
  let activePlacement = placement;
  let morphFromRectActive = false;
  if (
    isProtected(entry) &&
    isNativeCardEntry(entry) &&
    !(entry.leaderAnimationMs > 0)
  ) {
    if (Number.isNaN(record.morphStartedAt)) {
      record.morphStartedAt = timestamp;
    }
    const elapsed = Math.max(0, timestamp - record.morphStartedAt);
    const morphDuration = NATIVE_CARD_STYLE.morphDurationMs;
    const fadeStart = NATIVE_CARD_STYLE.detailFadeStartMs;
    const fadeEnd = NATIVE_CARD_STYLE.detailFadeEndMs;
    if (elapsed < morphDuration) {
      const linear = elapsed / morphDuration;
      const inv = 1 - linear;
      morphProgress = 1 - inv * inv * inv;
    }
    if (elapsed < fadeEnd) {
      detailAlpha =
        elapsed <= fadeStart
          ? 0
          : (elapsed - fadeStart) / Math.max(1, fadeEnd - fadeStart);
      _activeMorphCount++;
    }
    if (morphProgress < 1 && record.morphHasFromRect) {
      const toRect = placement.rect;
      const rx =
        record.morphFromX + (toRect.x - record.morphFromX) * morphProgress;
      const ry =
        record.morphFromY + (toRect.y - record.morphFromY) * morphProgress;
      const rw =
        record.morphFromW + (toRect.w - record.morphFromW) * morphProgress;
      const rh =
        record.morphFromH + (toRect.h - record.morphFromH) * morphProgress;
      _morphPaintPlacement.corner = placement.corner;
      _morphPaintPlacement.rect.x = rx;
      _morphPaintPlacement.rect.y = ry;
      _morphPaintPlacement.rect.w = rw;
      _morphPaintPlacement.rect.h = rh;
      _morphPaintPlacement.centerX = rx + rw * 0.5;
      _morphPaintPlacement.centerY = ry + rh * 0.5;
      _morphPaintPlacement.anchorX = placement.anchorX;
      _morphPaintPlacement.anchorY = placement.anchorY;
      _morphPaintPlacement.leadFromX = placement.leadFromX;
      _morphPaintPlacement.leadFromY = placement.leadFromY;
      _morphPaintPlacement.leaderOffset = placement.leaderOffset;
      _morphPaintPlacement.paintScale = placement.paintScale;
      if (placement.corner === 'above') {
        _morphPaintPlacement.leadToX = Math.max(
          rx + 6,
          Math.min(rx + rw - 6, placement.anchorX),
        );
        _morphPaintPlacement.leadToY = ry + rh;
      } else if (placement.corner === 'below') {
        _morphPaintPlacement.leadToX = Math.max(
          rx + 6,
          Math.min(rx + rw - 6, placement.anchorX),
        );
        _morphPaintPlacement.leadToY = ry;
      } else if (placement.corner === 'right') {
        _morphPaintPlacement.leadToX = rx;
        _morphPaintPlacement.leadToY = Math.max(
          ry + 6,
          Math.min(ry + rh - 6, placement.anchorY),
        );
      } else {
        _morphPaintPlacement.leadToX = rx + rw;
        _morphPaintPlacement.leadToY = Math.max(
          ry + 6,
          Math.min(ry + rh - 6, placement.anchorY),
        );
      }
      activePlacement = _morphPaintPlacement;
      morphFromRectActive = true;
    }
  }
  const useSurfaceCanvas =
    usesSurfaceMarkerCanvas(entry, item.lane) && Boolean(_surfaceCtx);
  // Dim static ambient z4 infrastructure labels cleanly to 0.35 alpha when
  // overlapping a live moving aircraft contact instead of punching holes or
  // blinking them in and out.
  const paintAlpha =
    item.lane === SURFACE_MARKER_LANE &&
    !entry.selected &&
    !entry.pinned &&
    !entry.active &&
    !entry.tracked &&
    _liveContactLookup?.(activePlacement.rect)
      ? finalAlpha * 0.35
      : finalAlpha;
  const paintCtx = useSurfaceCanvas ? _surfaceCtx : _ctx;
  if (!useSurfaceCanvas && !_sharedInk) markSharedInk();
  if (useSurfaceCanvas && !_surfaceCanvasPrepared) {
    clearCanvas(false, false, true);
    _surfaceCanvasPrepared = true;
  }
  if (useSurfaceCanvas) {
    paintCtx.save();
    clipToSensorAperture(paintCtx);
    _surfaceCanvasNeedsClear = true;
  }
  if (morphFromRectActive) entry._overlayMorphFromRect = true;
  if (record.paintScale === 1) {
    paintOverlayEntry(
      paintCtx,
      entry,
      activePlacement,
      paintAlpha,
      record.leaderProgress,
      record.contentAlpha,
      morphProgress,
      detailAlpha,
    );
  } else {
    const scaled = localizeScaledPlacement(
      activePlacement,
      record.paintScale,
      record.scaledPaintPlacement,
    );
    paintCtx.save();
    paintCtx.translate(activePlacement.rect.x, activePlacement.rect.y);
    paintCtx.scale(record.paintScale, record.paintScale);
    paintOverlayEntry(
      paintCtx,
      entry,
      scaled,
      paintAlpha,
      record.leaderProgress,
      record.contentAlpha,
      morphProgress,
      detailAlpha,
    );
    paintCtx.restore();
  }
  if (useSurfaceCanvas) paintCtx.restore();
  if (morphFromRectActive) entry._overlayMorphFromRect = false;
  publishPaintRect(item);
  if (_paintedBySource[entry.source] === undefined) {
    _paintedBySource[entry.source] = 0;
    _paintedSourceKeys.push(entry.source);
  }
  _paintedBySource[entry.source]++;
}

function itemYields(item) {
  const entry = item.record.entry;
  if (entry.yieldToCollisionGroup) return true;
  if (isProtected(entry)) return false;
  return (
    (item.lane === AMBIENT_LABEL_LANE || item.lane === AMBIENT_TRACK_LANE) &&
    entry.yieldToCards !== false
  );
}

function compareYieldingPaintItems(a, b) {
  const aYields = itemYields(a);
  const bYields = itemYields(b);
  return (
    Number(aYields) - Number(bYields) ||
    b.lane - a.lane ||
    b.record.entry.priority - a.record.entry.priority ||
    compareStableKeys(a.key, b.key)
  );
}

function stepYieldAlpha(record, accepted, timestamp) {
  const target = accepted ? 1 : 0;
  if (!record.yieldInitialized) {
    record.yieldInitialized = true;
    if (!accepted && record.paintedVisible) {
      record.yieldAlpha = 1;
      record.yieldStartAlpha = 1;
      record.yieldTarget = 0;
      record.yieldChangedAt = timestamp;
      _activeYieldFadeCount++;
      return 1;
    }
    record.yieldAlpha = target;
    record.yieldTarget = target;
    record.yieldStartAlpha = target;
    record.yieldChangedAt = timestamp;
    return target;
  }
  if (target !== record.yieldTarget) {
    record.yieldStartAlpha = record.yieldAlpha;
    record.yieldTarget = target;
    record.yieldChangedAt = timestamp;
  }
  if (record.yieldAlpha !== record.yieldTarget) {
    const t = Math.max(
      0,
      Math.min(1, (timestamp - record.yieldChangedAt) / YIELD_FADE_MS),
    );
    const ease = t * t * (3 - 2 * t);
    record.yieldAlpha =
      t >= 1
        ? record.yieldTarget
        : record.yieldStartAlpha +
          (record.yieldTarget - record.yieldStartAlpha) * ease;
    if (record.yieldAlpha !== record.yieldTarget) _activeYieldFadeCount++;
  }
  return record.yieldAlpha;
}

/** Recheck yielding content every painted frame using pooled SpatialHashes,
 * easing blocked labels/tracks over 150 ms, and populate `frame.occupied`
 * with all painted lane >= 1 rectangles for detection's lane 0. */
function declutterYieldingEntries(timestamp, keyhole) {
  _activeYieldFadeCount = 0;
  _occupiedSpatial.reset();
  let hasYielding = false;
  let hasCardBlocker = false;
  let hasGroupYield = false;
  for (let i = 0; i < _paintCount; i++) {
    const item = _paintQueue[i];
    const entry = item.record.entry;
    if (entry.yieldToCollisionGroup) {
      hasYielding = true;
      hasGroupYield = true;
    } else if (
      !isProtected(entry) &&
      (item.lane === AMBIENT_LABEL_LANE || item.lane === AMBIENT_TRACK_LANE) &&
      entry.yieldToCards !== false
    ) {
      hasYielding = true;
    }
    if (item.lane >= AMBIENT_CARD_LANE) hasCardBlocker = true;
  }
  if (hasYielding && (hasCardBlocker || hasGroupYield)) {
    _cardYieldSpatial.reset();
    _acceptedDeclutterSpatial.reset();
    if (hasGroupYield) _groupYieldSpatial.reset();
    sortPooledRange(_paintQueue, _paintCount, compareYieldingPaintItems);
    for (let i = 0; i < _paintCount; i++) {
      const item = _paintQueue[i];
      const entry = item.record.entry;
      const yields = itemYields(item);
      if (!yields) {
        const rec = item.record;
        let itemAlpha =
          rec.sourceAlpha *
          item.temporalAlpha *
          rec.distanceAlpha *
          rec.altitudeAlpha;
        if (itemAlpha > 0.001 && keyhole && entry.edgeFade === 'keyhole') {
          itemAlpha *= entryKeyholeAlpha(entry, item.placement, keyhole);
        }
        if (item.lane >= AMBIENT_CARD_LANE) {
          if (itemAlpha > OBSTACLE_ALPHA_MIN) {
            _cardYieldSpatial.add(item.placement.rect);
          }
        } else if (
          (item.lane === AMBIENT_LABEL_LANE ||
            item.lane === AMBIENT_TRACK_LANE) &&
          itemAlpha > 0.001
        ) {
          _acceptedDeclutterSpatial.add(item.placement.rect);
        }
        if (hasGroupYield && itemAlpha > 0.001) {
          _groupYieldSpatial.addTagged(
            item.placement.rect,
            entry.collisionGroup,
          );
        }
        continue;
      }
      const yieldsToCards =
        (item.lane === AMBIENT_LABEL_LANE ||
          item.lane === AMBIENT_TRACK_LANE) &&
        entry.yieldToCards !== false;
      const yieldGroup = entry.yieldToCollisionGroup;
      const placements = item.record.placements;
      let accepted = null;
      // Try the arbiter's chosen corner first, then its other valid placements.
      for (let p = -1; p < placements.length; p++) {
        const placement = p < 0 ? item.placement : placements[p];
        if (p >= 0 && placement === item.placement) continue;
        let blocked = false;
        if (yieldsToCards && hasCardBlocker) {
          if (_cardYieldSpatial.collides(placement.rect, 0)) blocked = true;
        }
        if (!blocked && yieldGroup) {
          if (
            _groupYieldSpatial.collidesTag(
              placement.rect,
              entry.collisionGroup,
              yieldGroup,
              0,
            )
          ) {
            blocked = true;
          }
        }
        if (!blocked) {
          if (_acceptedDeclutterSpatial.collides(placement.rect, 0))
            blocked = true;
        }
        if (!blocked) {
          accepted = placement;
          break;
        }
      }
      if (yieldGroup) {
        // Explicit `yieldToCollisionGroup` sources (e.g. wildlife labels
        // competing with photo cards) keep an immediate hard yield contract.
        if (accepted) {
          item.placement = accepted;
          item.yieldAlpha = 1;
          item.collisionHidden = false;
          _acceptedDeclutterSpatial.add(accepted.rect);
          if (hasGroupYield) {
            _groupYieldSpatial.addTagged(accepted.rect, entry.collisionGroup);
          }
        } else {
          item.yieldAlpha = 0;
          item.collisionHidden = true;
        }
      } else {
        const alpha = stepYieldAlpha(item.record, !!accepted, timestamp);
        if (alpha < 1 || item.record.yieldAlpha !== item.record.yieldTarget)
          _anyRecordYielded = true;
        if (accepted) {
          item.placement = accepted;
          _acceptedDeclutterSpatial.add(accepted.rect);
          if (hasGroupYield) {
            _groupYieldSpatial.addTagged(accepted.rect, entry.collisionGroup);
          }
        }
        item.yieldAlpha = alpha;
        item.collisionHidden = alpha <= 0.001;
      }
    }
  } else if (hasYielding && _anyRecordYielded) {
    // No blockers present this frame: restore any previously yielded entries.
    let stillYielded = false;
    for (let i = 0; i < _paintCount; i++) {
      const item = _paintQueue[i];
      if (!itemYields(item)) continue;
      const alpha = stepYieldAlpha(item.record, true, timestamp);
      if (alpha < 1) stillYielded = true;
      item.yieldAlpha = alpha;
      item.collisionHidden = alpha <= 0.001;
    }
    _anyRecordYielded = stillYielded;
  }
  if (activeCustomPaintLaneCount(PAINT_TARGET_DETECTION) > 0) {
    for (let i = 0; i < _paintCount; i++) {
      const item = _paintQueue[i];
      if (
        item.lane <= DETECTION_LANE ||
        item.collisionHidden ||
        item.yieldAlpha <= 0.001
      )
        continue;
      const rec = item.record;
      const alpha =
        rec.sourceAlpha *
        item.temporalAlpha *
        item.yieldAlpha *
        rec.distanceAlpha *
        rec.altitudeAlpha *
        (keyhole ? entryKeyholeAlpha(rec.entry, item.placement, keyhole) : 1);
      if (alpha <= 0.001) continue;
      _occupiedSpatial.addTagged(
        item.placement.rect,
        rec.entry.source,
        rec.entry.id,
      );
    }
  }
}

function syncPaintVisibility(painted = true) {
  for (let s = 0; s < _sourceList.length; s++) {
    const source = _sourceList[s];
    const callback = source.options.onVisibilityChange;
    if (!callback) continue;
    const count = painted ? _paintedBySource[source.id] || 0 : 0;
    let changed = count !== source.visibleIds.size;
    if (!changed && painted) {
      for (const id of source.visibleIds) {
        if (
          _paintRectByKey.get(entryKey(source.id, id))?.stamp !== _frameStamp
        ) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) continue;
    source.visibleIds.clear();
    if (painted)
      for (let i = 0; i < _paintRectCount; i++) {
        const rect = _paintRectPool[i];
        if (rect.sourceId === source.id) source.visibleIds.add(rect.entryId);
      }
    callback(source.visibleIds);
  }
}

function paintFrame(keyhole, timestamp) {
  const started = nowMs();
  const sonar = isCyberSonarActive()
    ? createCyberSonarSampler(_canvasWidth, _canvasHeight, started)
    : null;
  setWorldOverlayGlassWeight(overlayGlassWeight(_eyeHeight, _canvasHeight));
  clearCanvas(true, false, false);
  _sharedInk = false;
  _detectionSurfacePrepared = false;
  _surfaceCanvasPrepared = false;
  if (activeCustomPaintLaneCount(PAINT_TARGET_DETECTION) === 0) {
    if (_detectionSurfaceNeedsClear) clearCanvas(false, true, false);
    showDetectionSurface(false);
  }
  if (!surfaceCanvasNeeded() && _surfaceCanvasNeedsClear)
    clearCanvas(false, false, true);
  _paintRectCount = 0;
  _hitRectCount = 0;
  _activeMorphCount = 0;
  declutterYieldingEntries(timestamp, keyhole);
  sortPooledRange(_paintQueue, _paintCount, comparePaintItems);
  // The shared canvas is not clipped either. Cards already avoid solid chrome
  // by placement, and every occluder composites above this host in the DOM, so
  // the clip could only ever carve voids out of legitimate world content.
  _ctx.save();
  // Nothing paints past an NVG / FLIR tube's rim.
  clipToSensorAperture(_ctx);
  _deferredSurfaceThumbnails.length = 0;
  let itemIndex = 0;
  for (let lane = 0; lane < WORLD_OVERLAY_PAINT_LANES.length; lane++) {
    // Source-owned painters run first inside their lane. Detection therefore
    // retains its z5 sensor pass and z6 surface-bracket pass below ambient
    // CCTV thumbnails, while detection-callouts run in ambient-label strictly
    // above ambient CCTV thumbnails and below ambient labels/cards.
    paintCustomLane(lane);
    if (lane === DETECTION_LANE && _deferredSurfaceThumbnails.length > 0) {
      for (let d = 0; d < _deferredSurfaceThumbnails.length; d++) {
        paintEntryItem(
          _deferredSurfaceThumbnails[d],
          keyhole,
          sonar,
          timestamp,
        );
      }
      _deferredSurfaceThumbnails.length = 0;
    }
    while (itemIndex < _paintCount && _paintQueue[itemIndex].lane === lane) {
      const item = _paintQueue[itemIndex];
      if (
        lane === SURFACE_MARKER_LANE &&
        !usesSurfaceMarkerCanvas(item.record.entry, lane)
      ) {
        _deferredSurfaceThumbnails.push(item);
      } else {
        paintEntryItem(item, keyhole, sonar, timestamp);
      }
      itemIndex++;
    }
  }
  _ctx.restore();
  // Clear stale pixels on the z4 surface canvas when it held pixels from a
  // prior frame but every surface entry was culled, alpha=0, or clipped.
  // The detection surface (z5) intentionally preserves pixels across held
  // frames when an active detection lane skips via `shouldPaint`.
  if (_surfaceCanvasNeedsClear && !_surfaceCanvasPrepared) {
    clearCanvas(false, false, true);
  }
  _diagnostics.paintedCount = _paintRectCount;
  _diagnostics.hitRectCount = _hitRectCount;
  _diagnostics.paintItemPoolSize = _paintItemPool.length;
  _diagnostics.paintRectPoolSize = _paintRectPool.length;
  _diagnostics.paintMs = nowMs() - started;
  syncAccessibleActions();
  syncPaintVisibility();
  // A frame that drew nothing on the shared canvas leaves it empty: hidden.
  if (!_sharedInk) showSharedCanvas(false);
  _canvasNeedsClear =
    _paintRectCount > 0 || activeCustomPaintLaneCount(PAINT_TARGET_SHARED) > 0;
}

function localizeScaledPlacement(placement, scale, out) {
  const x = placement.rect.x;
  const y = placement.rect.y;
  out.corner = placement.corner;
  out.rect.x = 0;
  out.rect.y = 0;
  out.rect.w = placement.rect.w / scale;
  out.rect.h = placement.rect.h / scale;
  out.centerX = (placement.centerX - x) / scale;
  out.centerY = (placement.centerY - y) / scale;
  out.anchorX = (placement.anchorX - x) / scale;
  out.anchorY = (placement.anchorY - y) / scale;
  out.leadFromX = (placement.leadFromX - x) / scale;
  out.leadFromY = (placement.leadFromY - y) / scale;
  out.paintScale = scale;
  out.leaderOffset = placement.leaderOffset;
  if (out.leaderOffset !== 0) out.leaderOffset /= scale;
  out.leadToX = (placement.leadToX - x) / scale;
  out.leadToY = (placement.leadToY - y) / scale;
  return out;
}

function resetFrameDiagnostics() {
  _diagnostics.candidateCount = 0;
  _diagnostics.projectedCount = 0;
  _diagnostics.selectedCount = 0;
  _diagnostics.fadingCount = 0;
  _diagnostics.paintedCount = 0;
  _diagnostics.hitRectCount = 0;
  _diagnostics.projectionMs = 0;
  _diagnostics.solveMs = 0;
  _diagnostics.paintMs = 0;
  for (let i = 0; i < _paintedSourceKeys.length; i++) {
    _paintedBySource[_paintedSourceKeys[i]] = 0;
  }
}

function drawWorldOverlay() {
  if (_sonarRenderTimer !== null) {
    clearTimeout(_sonarRenderTimer);
    _sonarRenderTimer = null;
  }
  if (_destroyed || !_viewer || !_canvas || !_ctx) return;
  const timestamp = nowMs();
  if (!overlayHasPaintWork(timestamp)) {
    resetFrameDiagnostics();
    _solveDirty = false;
    _pendingCameraMoveEnd = false;
    clearOverlayCooldownTimer();
    if (
      _canvasNeedsClear ||
      _detectionSurfaceNeedsClear ||
      _surfaceCanvasNeedsClear
    )
      clearCanvas();
    // Inactive secondary surfaces give their backing stores back; the
    // shared canvas is left as it is (a dormant host never sizes it).
    releaseDetectionSurface();
    releaseSurfaceCanvas();
    showSharedCanvas(false);
    showDetectionSurface(false);
    // Nothing is painted now, so nothing can be hit.
    _hitRectCount = 0;
    if (_accessibilitySignature) syncAccessibleActions();
    syncPaintVisibility(false);
    return;
  }
  if (_resizeDirty || detectionSurfaceStale() || surfaceCanvasStale())
    ensureCanvasSize();
  if (_canvasWidth <= 0 || _canvasHeight <= 0) return;
  _frameStamp++;
  refreshUiOccluders(
    timestamp,
    _occludersUpdatedAt === Number.NEGATIVE_INFINITY,
  );
  resetFrameDiagnostics();
  const projectionStarted = nowMs();
  const fadeTuning = getKeyholeFadeTuning();
  if (
    !_keyhole ||
    _keyholeWidth !== _canvasWidth ||
    _keyholeHeight !== _canvasHeight ||
    _keyholeFadeRatio !== fadeTuning.fadeRatio ||
    _keyholeOutsideOpacity !== fadeTuning.outsideOpacity
  ) {
    _keyhole = getKeyholeGeometry(_canvasWidth, _canvasHeight);
    _keyholeWidth = _canvasWidth;
    _keyholeHeight = _canvasHeight;
    _keyholeFadeRatio = fadeTuning.fadeRatio;
    _keyholeOutsideOpacity = fadeTuning.outsideOpacity;
  }
  const keyhole = _keyhole;
  const lensK1 = _sensor.k1;
  const lensK2 = _sensor.k2;
  const tube = _sensor.tube;
  readSensorOptics(_viewer ? styleStagesOf(_viewer) : null, _sensor);
  // A lens or tube that changed moved every anchor: place the cards again.
  if (_sensor.k1 !== lensK1 || _sensor.k2 !== lensK2 || _sensor.tube !== tube)
    _solveDirty = true;
  const viewProjection = prepareCustomPaintFrame(timestamp, keyhole);
  collectFrameCandidates(keyhole, viewProjection);
  _diagnostics.projectionMs = nowMs() - projectionStarted;
  solveDomains(timestamp, keyhole);
  paintFrame(keyhole, timestamp);
  _pendingCameraMoveEnd = false;
  _cameraTeleported = false;
  _customPaintFrame.cameraMoveEnd = false;
  _customPaintFrame.cameraTeleported = false;
  // Labels-only layers need a bounded sweep refresh even with detection off.
  // Empty/hidden hosts and teardown never retain scanner render demand.
  if (_paintRectCount > 0 && isCyberSonarActive()) {
    _sonarRenderTimer = setTimeout(() => {
      _sonarRenderTimer = null;
      if (!_destroyed && isCyberSonarActive()) requestOverlayRender();
    }, CYBER_SONAR_RENDER_INTERVAL_MS);
  }
  const animationsRemaining =
    activeFadeCount(timestamp) +
    activeLeaderAnimationCount(timestamp) +
    _activeMorphCount;
  if (animationsRemaining > 0) requestOverlayRender();
  if (Number.isFinite(_nextDomainCooldownAt)) {
    scheduleOverlayCooldownRetry(_nextDomainCooldownAt, timestamp);
  } else {
    clearOverlayCooldownTimer();
  }
}

function createDevFacade() {
  if (typeof window === 'undefined' || import.meta.env?.DEV !== true) return;
  window.__gevWorldOverlay = { getDiagnostics: getWorldOverlayDiagnostics };
}

/**
 * Initialize the singleton host. Repeated calls for the same viewer are no-op.
 * @param {object} viewer The scene object a renderer draws (its `container`
 *   and `canvas` place the overlay); the renderer's camera, frame and query
 *   ports project, cull and drive it.
 */
export function initWorldOverlay(viewer) {
  const camera = viewer ? findCamera(viewer) : null;
  const frame = viewer ? findFrame(viewer) : null;
  const query = viewer ? findQuery(viewer) : null;
  if (!camera || !frame || !query) {
    throw new TypeError(
      'initWorldOverlay requires a viewer with a renderer (camera, frame and query ports)',
    );
  }
  if (_viewer === viewer && _canvas && _removePostRender) return;
  if (_viewer) destroyWorldOverlay();
  _destroyed = false;
  _viewer = viewer;
  _camera = camera;
  _frame = frame;
  _query = query;
  ensureOverlayDom();
  _occluder = _horizon;
  _cockpitActive = !!document.body?.classList?.contains('cockpit-mode');
  _cockpitModeHandler = (event) => {
    _cockpitActive = event?.detail?.active === true;
    invalidateHost();
  };
  window.addEventListener('gev:cockpit-mode-changed', _cockpitModeHandler);
  const initialStyle = document?.documentElement?.dataset?.gevStyle;
  if (initialStyle) setWorldOverlayDrawTheme(initialStyle);
  _cockpitVisionActive = false;
  _styleChangeHandler = (event) => {
    if (_cockpitVisionActive) return;
    setOverlayTheme(event?.detail?.style || 'normal');
  };
  _visionChangeHandler = (event) => {
    _cockpitVisionActive = event?.detail?.cockpit === true;
    setOverlayTheme(event?.detail?.style || 'normal');
  };
  window.addEventListener('gev:style-change', _styleChangeHandler);
  window.addEventListener('gev:vision-change', _visionChangeHandler);
  _removePostRender = frame.on('postRender', () => drawWorldOverlay());
  // Click handlers read the card painted on top through the pick registry.
  setClickCardHitTest(hitTestWorldOverlay);
  _pendingCameraMoveEnd = false;
  _hasPrevCam = false;
  _cameraTeleported = false;
  _prevCamX = 0;
  _prevCamY = 0;
  _prevCamZ = 0;
  _removeMoveEnd = camera.on('moveEnd', () => {
    _pendingCameraMoveEnd = true;
    invalidateHost();
  });
  installUiOccluderObservers();
  // The backing store and the occluder inventory are both deferred to the
  // first frame with real paint work: a dormant host must not hold a
  // full-viewport canvas (~19 MB at DPR 2) or scan the UI for exclusions.
  _resizeDirty = true;
  _occludersDirty = true;
  _solveDirty = true;
  _canvasNeedsClear = true;
  _detectionSurfaceNeedsClear = true;
  _surfaceCanvasNeedsClear = true;
  updateEntryDiagnostics();
  createDevFacade();
}

/** Remove all listeners, observers, entries, diagnostics, and overlay DOM. */
export function destroyWorldOverlay() {
  if (_sonarRenderTimer !== null) clearTimeout(_sonarRenderTimer);
  _sonarRenderTimer = null;
  clearOverlayCooldownTimer();
  _nextDomainCooldownAt = Number.POSITIVE_INFINITY;
  // Tearing down a host that was never initialized must not arm the
  // post-destroy guard: sources are allowed to publish before the first
  // `initWorldOverlay`, and that buffering has to survive a stray destroy.
  const hadHost = _viewer !== null;
  _removePostRender?.();
  _removePostRender = null;
  _removeMoveEnd?.();
  _removeMoveEnd = null;
  if (_cockpitModeHandler && typeof window !== 'undefined') {
    window.removeEventListener('gev:cockpit-mode-changed', _cockpitModeHandler);
  }
  _cockpitModeHandler = null;
  if (_styleChangeHandler && typeof window !== 'undefined') {
    window.removeEventListener('gev:style-change', _styleChangeHandler);
  }
  _styleChangeHandler = null;
  if (_visionChangeHandler && typeof window !== 'undefined') {
    window.removeEventListener('gev:vision-change', _visionChangeHandler);
  }
  _visionChangeHandler = null;
  _cockpitVisionActive = false;
  _protectedBracketLookup = null;
  _liveContactLookup = null;
  _activeMorphCount = 0;
  _solveOptions.demandByLayer = null;
  _solveOptions.limitsByLayer = null;
  _solveOptions.obstacles = null;
  _solveOptions.obstacleCount = 0;
  setWorldOverlayDrawTheme('normal');
  if (_windowResizeHandler && typeof window !== 'undefined') {
    window.removeEventListener('resize', _windowResizeHandler);
  }
  _windowResizeHandler = null;
  _stopTouchOnlyWatch?.();
  _stopTouchOnlyWatch = null;
  _resizeObserver?.disconnect?.();
  _resizeObserver = null;
  _observedOccluderElements = new WeakSet();
  _mutationObserver?.disconnect?.();
  _mutationObserver = null;
  destroyWorldOverlayDraw();
  if (_occluderRefreshTimer != null) clearTimeout(_occluderRefreshTimer);
  _occluderRefreshTimer = null;
  _root?.remove?.();
  // The secondary surfaces are not children of `_root` (they live in the Cesium
  // container for z4/z5 stacking), so they are torn down explicitly.
  _surfaceCanvas?.remove?.();
  _detectionSurface?.remove?.();
  if (
    typeof window !== 'undefined' &&
    window.__gevWorldOverlay?.getDiagnostics === getWorldOverlayDiagnostics
  ) {
    delete window.__gevWorldOverlay;
  }
  syncPaintVisibility(false);
  _sources.clear();
  _markerObstacles.clear();
  _sourceList.length = 0;
  for (let i = 0; i < _customPaintLaneList.length; i++) {
    _customPaintLaneList[i].active = false;
    _customPaintLaneList[i].painter = null;
    _customPaintLaneList[i].shouldPaint = null;
  }
  _customPaintLanes.clear();
  _customPaintLaneList.length = 0;
  _domains.clear();
  _domainList.length = 0;
  _domainSolveOrder.length = 0;
  _domainObstacles.length = 0;
  _domainObstaclePool.length = 0;
  _cardYieldSpatial.clear();
  _groupYieldSpatial.clear();
  _acceptedDeclutterSpatial.clear();
  _occupiedSpatial.clear();
  _activeYieldFadeCount = 0;
  _anyRecordYielded = false;
  _pendingCameraMoveEnd = false;
  _hasPrevCam = false;
  _cameraTeleported = false;
  _prevCamX = 0;
  _prevCamY = 0;
  _prevCamZ = 0;
  _customPaintFrame.cameraMoveEnd = false;
  _customPaintFrame.cameraTeleported = false;
  _records.clear();
  for (let i = 0; i < _paintItemPool.length; i++) {
    const item = _paintItemPool[i];
    item.record = null;
    item.placement = null;
  }
  for (let i = 0; i < _paintRectPool.length; i++) {
    _paintRectPool[i].entry = null;
  }
  _paintQueue.length = 0;
  _paintItemPool.length = 0;
  _paintRectPool.length = 0;
  _hitRects.length = 0;
  _accessibleActivatorByKey.clear();
  _accessibilitySignature = '';
  _paintRectByKey.clear();
  _queuedItemBySource.clear();
  _paintCount = 0;
  _deferredSurfaceThumbnails.length = 0;
  _paintRectCount = 0;
  _hitRectCount = 0;
  setClickCardHitTest(null);
  _uiOcclusionRects.length = 0;
  _calloutUiRects.length = 0;
  _annotationCalloutRects.rects = _emptyAnnotationRects;
  _annotationCalloutRects.count = 0;
  _uiOcclusionRectPool.length = 0;
  _destroyed = hadHost || _destroyed;
  _viewer = null;
  _root = null;
  _canvas = null;
  _ctx = null;
  if (_actions) presentActions(null);
  _surfaceCanvas = null;
  _surfaceCtx = null;
  _detectionSurface = null;
  _detectionCtx = null;
  _occluder = null;
  _camera = null;
  _frame = null;
  _query = null;
  _eye.x = 0;
  _eye.y = 0;
  _eye.z = 0;
  _eyeHeight = Number.NaN;
  _keyhole = null;
  _keyholeWidth = -1;
  _keyholeHeight = -1;
  _keyholeFadeRatio = Number.NaN;
  _keyholeOutsideOpacity = Number.NaN;
  _cockpitActive = false;
  _resizeDirty = true;
  _occludersDirty = true;
  _solveDirty = true;
  _canvasNeedsClear = true;
  _detectionSurfaceNeedsClear = true;
  _surfaceCanvasNeedsClear = true;
  _detectionSurfacePrepared = false;
  _surfaceCanvasPrepared = false;
  _canvasShown = false;
  _detectionSurfaceShown = false;
  _detectionSurfaceInk = false;
  _sharedInk = false;
  _occludersUpdatedAt = Number.NEGATIVE_INFINITY;
  _canvasWidth = 0;
  _canvasHeight = 0;
  _viewport.width = 0;
  _viewport.height = 0;
  _canvasDpr = 1;
  // Keep callout rect subscribers attached across re-init, but immediately
  // notify them that bounds are cleared.
  if (_annotationCalloutRectListeners.size > 0) {
    for (const listener of _annotationCalloutRectListeners) {
      listener(_annotationCalloutRects);
    }
  }
  _layoutRevision = 0;
  _customPaintFrame.canvas = null;
  _customPaintFrame.surface = null;
  _customPaintFrame.ctx = null;
  _customPaintFrame.width = 0;
  _customPaintFrame.height = 0;
  _customPaintFrame.dpr = 1;
  _customPaintFrame.timestamp = 0;
  _customPaintFrame.cameraPosition = null;
  _customPaintFrame.cameraHeight = Number.NaN;
  _customPaintFrame.occluder = null;
  _customPaintFrame.keyhole = null;
  _customPaintFrame.uiRectCount = 0;
  _customPaintFrame.layoutRevision = 0;
  _customPaintFrame.hasSurfaceMarkers = false;
  _customPaintFrame.surfaceBracketMaskQuad = null;
  _surfaceBracketMaskSourceId = null;
  for (let i = 0; i < _paintedSourceKeys.length; i++) {
    delete _paintedBySource[_paintedSourceKeys[i]];
  }
  _paintedSourceKeys.length = 0;
  Object.assign(_diagnostics, {
    sourceCount: 0,
    entryCount: 0,
    candidateCount: 0,
    projectedCount: 0,
    selectedCount: 0,
    fadingCount: 0,
    paintedCount: 0,
    hitRectCount: 0,
    projectionMs: 0,
    solveMs: 0,
    paintMs: 0,
    solveRevision: 0,
    paintItemPoolSize: 0,
    paintRectPoolSize: 0,
    candidateIndexSize: 0,
    entriesBySource: {},
    paintedBySource: _paintedBySource,
  });
}

/**
 * Observe screen-space annotation callout rectangles without registering an
 * active paint lane (so read-only consumers like geopolitical label clearance
 * never wake the overlay canvas or trigger full-viewport `clearRect` passes).
 * @param {function({rects: Array<{x:number,y:number,w:number,h:number}>, count: number}):void} listener
 * @returns {function():void} Unsubscribe handle.
 */
export function subscribeAnnotationCalloutRects(listener) {
  if (typeof listener !== 'function') return () => {};
  listener(_annotationCalloutRects);
  _annotationCalloutRectListeners.add(listener);
  return () => {
    _annotationCalloutRectListeners.delete(listener);
  };
}

/**
 * Publish this frame's visible screen-space annotation callout rectangles so
 * the detection paint lane and read-only observers can dodge them without
 * per-frame allocations or touching `calloutUiRects` / DOM occluder queries.
 * @param {object|null|undefined} viewer
 * @param {Array<{x:number,y:number,w:number,h:number}>} rects
 * @param {number} count
 */
export function setAnnotationCalloutRects(viewer, rects, count) {
  if (_destroyed || (viewer && _viewer && viewer !== _viewer)) return;
  const list = Array.isArray(rects) ? rects : _emptyAnnotationRects;
  const n = Math.max(0, Math.min(Number(count) | 0, list.length));
  _annotationCalloutRects.rects = list;
  _annotationCalloutRects.count = n;
  if (_annotationCalloutRectListeners.size > 0) {
    for (const listener of _annotationCalloutRectListeners) {
      listener(_annotationCalloutRects);
    }
  }
}
