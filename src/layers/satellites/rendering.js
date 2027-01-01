import { drawOf, findCamera, findQuery } from '../../render/rendererOf.js';
import { LonLat, toLonLatH, toLonLatInto } from '../../geo/ellipsoid.js';
import { distance } from '../../geo/vector.js';
import { TRAIL_DRAW_ORDER } from '../../data/spriteOrder.js';
import { worldClock } from '../../time/worldClock.js';
import { gstime } from 'satellite.js';
import { reckonEarthFixed, sampleOrbit } from './motion.js';
import { chevronNear } from './orbitChevrons.js';
import {
  createRenderPace,
  createScreenSpeed,
  paceHzForSpeed,
} from '../../renderPace.js';
import {
  CORE_REFRESH_FRAMES,
  CORE_ROUND_ROBIN_THRESHOLD,
  CORE_SAMPLES_PER_FRAME_MAX,
  ISS_NORAD,
  ORBIT_CLOSE_ALPHA_FLOOR,
  ORBIT_REBAKE_MS,
  ORBIT_RECKON_LIMIT_MS,
  ORBIT_SAMPLE_HORIZON_MS,
  POSITION_UPDATE_MS,
  RING_ROTATION_MS,
} from './policy.js';
import { isGnssConstellation } from '../../data/satelliteClass.js';
import {
  SPOTLIGHT_MATCH_RGBA,
  SPOTLIGHT_MATCH_SCALE_FACTOR,
  beginSpotlightReconcile,
  clearSpotlightLayerCount,
  endSpotlightReconcile,
  getSpotlightState,
  isSpotlightHidden,
  isSpotlightHighlighted,
  layerMatchesSpotlightTarget,
  spotlightVisit,
} from '../../data/spotlight.js';

/**
 * The satellites layer's drawing, through the renderer contract's draw port:
 * a points set of the satellite dots, a points set of the tracked
 * satellite's dot, and a lines set of the orbit rings, with the per-frame
 * tick that moves them. The other parts hand it render-contract values
 * (ECEF `{x, y, z}`, colours as `[r, g, b, a]`).
 *
 * `layerState._points` keeps each satellite's dot as the point item it is
 * drawn from (NORAD id → item): its `pos` is moved in place, so a reader
 * holding it sees where the dot is now, as one holding a point primitive's
 * position did. Writes are kept and sent to the set once per frame, at the
 * end of the tick, so a catalog of thousands moves in one upsert.
 */

/** Points shrink with distance as they always have. */
const POINT_SCALE_BY_DISTANCE = Object.freeze({
  near: 1e6,
  nearValue: 1.5,
  far: 2e7,
  farValue: 0.6,
});

/**
 * Ambient satellite dots dissolve out smoothly across 1,600 km → 800 km as the
 * camera descends into G3 Regional so they never snap off on retirement.
 */
const POINT_FADE_BY_DISTANCE = Object.freeze({
  near: 800_000,
  nearValue: 0.0,
  far: 1_600_000,
  farValue: 1.0,
});

/**
 * The tracked satellite's dot: 14 px in the satellite's own colour with a
 * white outline, drawn over everything. Tracking never recolours it.
 */
const TRACKED_DOT = Object.freeze({
  pixelSize: 14,
  outlineColor: Object.freeze([1, 1, 1, 1]),
  outlineWidth: 2,
  disableDepthTest: Number.POSITIVE_INFINITY,
});

/** Selection-triggered GNSS sibling highlight (GPS / Galileo / GLONASS / BeiDou). */
const GNSS_SIBLING_SCALE_FACTOR = 1.85;
const GNSS_SIBLING_COLOR_RGBA = Object.freeze([0.24, 0.96, 0.8, 1]);
const GNSS_SIBLING_OUTLINE_RGBA = Object.freeze([0.85, 1, 0.96, 0.98]);
const GNSS_SIBLING_OUTLINE_WIDTH = 2.5;
const GNSS_SIBLING_FOCUS_FLOOR = 1;
const GNSS_NON_SIBLING_DIM_ALPHA = 0.28;

/** An orbit ring's colour when none is given (cyan). */
const DEFAULT_RING_COLOR = Object.freeze([0, 1, 1, 1]);

/**
 * Rings draw at this alpha where they are in sight; the Earth hides the
 * part behind it (no `depthFail` style).
 */
const RING_ALPHA = 0.6;

/** Distance (m) within which the tracked satellite's orbit ring rotates every frame. */
const TRACKED_ORBIT_SMOOTH_M = 2_000_000;
/** Close-up dim band (m) for non-station tracked orbit rings down to `ORBIT_CLOSE_ALPHA_FLOOR`. */
const TRACKED_ORBIT_FADE_FAR_M = 35_000;
const TRACKED_ORBIT_FADE_NEAR_M = 10_000;

/** An RGBA colour with another alpha. */
const withAlpha = (color, alpha) => [color[0], color[1], color[2], alpha];

/** Whether two display ranges are the same: both none, or the same bounds. */
const sameRange = (a, b) =>
  a && b ? a[0] === b[0] && a[1] === b[1] : !a && !b;

/** A display range as the item's own copy, or undefined for none. */
const rangeOf = (range) => (range ? [range[0], range[1]] : undefined);

/** Layer instances so far: set ids unique to each. */
let instances = 0;

/**
 * Where a dot was at the last pace reading, kept on its satellite. Its own
 * shape: an `{x, y, z}` literal shares one with every other in the page, and
 * once any of them holds a non-number each number written to one is
 * allocated. Not read yet: `atMs` is NaN, equal to no reading's time.
 */
class PaceMark {
  constructor() {
    this.x = Number.NaN;
    this.y = Number.NaN;
    this.z = Number.NaN;
    this.atMs = Number.NaN;
  }
}

/**
 * Ids marked since the last flush, in the order last marked, each once, as a
 * `Set` keeps them. A `Set` emptied every frame gives up its table and grows
 * one again; this keeps its list and, per id, the slot it was last marked in
 * (a number written over in place), so marking and flushing a frame's dots
 * allocates nothing. An id unmarked and marked again moves to the end.
 */
class MarkedIds {
  constructor() {
    this.ids = [];
    this.count = 0;
    this.slots = new Map();
  }

  /** Mark `id`, once until the next flush. */
  add(id) {
    const slot = this.slots.get(id);
    if (slot !== undefined && slot < this.count && this.ids[slot] === id)
      return;
    this.slots.set(id, this.count);
    this.ids[this.count++] = id;
  }

  /** Unmark `id`: it is not flushed. */
  delete(id) {
    this.slots.delete(id);
  }

  /** Whether `id` is marked in `slot`, unmarking it: each is taken once. */
  take(id, slot) {
    if (this.slots.get(id) !== slot) return false;
    this.slots.set(id, -1);
    return true;
  }

  /** Whether anything was marked since the last flush (some may be unmarked since). */
  get size() {
    return this.count;
  }

  /** Nothing marked. */
  clear() {
    this.count = 0;
  }

  /** Nothing marked, and no id remembered: for a set or catalog let go. */
  forget() {
    this.count = 0;
    this.ids.length = 0;
    this.slots.clear();
  }
}

export function createRendering({
  state: layerState,
  services,
  parts,
  source,
}) {
  const {
    focusNowMs,
    getFocusTarget,
    focusPassIsNeeded,
    nearFarScalarValueAtDistance,
    advanceSpriteFocus,
    focusAlphaNeedsWrite,
    publishFocusTargetAt,
  } = services.focus;

  // The tracked satellite's per-frame ECEF sample (WS-D2), shared with the
  // tracked dot, the follow camera and the tracked card. Tracking writes its
  // x/y/z in place.
  layerState._trackedFrameCartesian = { x: 0, y: 0, z: 0 };

  /** The draw sets, while attached: `{points, tracked, rings}`. */
  let sets = null;
  /** Dots changed since the last write to the set, by NORAD id. */
  const dirty = new MarkedIds();
  /** The dots each flush sends, kept and refilled: no renderer keeps the list. */
  const flushItems = [];
  /** Dots removed since the last write to the set, by NORAD id. */
  const gone = new Set();
  /** Whether every dot was removed since the last write. */
  let cleared = false;
  /** Whether the satellite dots are shown. */
  let pointsShown = true;
  /**
   * The tracked dot: its item and how its position is read (the tracker's
   * callback, read as the follow camera reads it).
   */
  let trackedDot = null;
  let trackedDrawnThisTick = false;
  /** The frame the tick last ran in: the tracked sample's cache key. */
  let renderedFrame = -1;
  /**
   * Frame key last written by `_tickAfterFrame`'s own trailing refresh (not by
   * a camera consumer). Used so consecutive non-followed free-look ticks do not
   * mistake the trailing cache fill for a follow-camera read.
   */
  let selfSampledFrame = -1;

  // The pace: how often the dots are drawn while nothing else draws. A dot
  // in low orbit crosses under half a pixel a second on the whole globe and
  // hundreds of pixels a second from close by, so the rate follows the
  // fastest dot in view (renderPace.js) instead of holding the loop at the
  // display's rate.
  const pace = createRenderPace({
    owner: 'satellites',
    render: services.render,
  });
  const screenSpeed = createScreenSpeed();
  /** While dots fade for a focus change, they are drawn this often. */
  const PACE_FADE_HZ = 20;
  /** The least time a reading spans: shorter, and the clock's jitter shows. */
  const PACE_READ_MS = 100;
  /** Wall time of the last reading of the dots' speed, and its result. */
  let paceWallMs = 0;
  let pacePxPerSec = 0;
  /** Where the eye was at the last reading: a dot's move is taken from it. */
  const paceEye = { x: 0, y: 0, z: 0 };
  const paceEyeMove = { x: 0, y: 0, z: 0 };
  let paceFading = false;
  /** Remaining core satellites to sample after a seek/reveal under round-robin. */
  let coreSeekRemaining = 0;
  /** Last observed worldClock jump counter, so seeks/scrubs reckon immediately. */
  let lastClockJumps = -1;
  /** Whether the layer is on and paced: its dots' speed is read. */
  let pacing = false;

  /** Set the rate from the fastest dot seen; called once a drawn frame. */
  function _applyPace() {
    let hz = paceHzForSpeed(pacePxPerSec);
    if ((paceFading || coreSeekRemaining > 0) && hz < PACE_FADE_HZ)
      hz = PACE_FADE_HZ;
    pace.set(hz);
  }

  function _startPace() {
    pacing = true;
    paceWallMs = 0;
    pacePxPerSec = 0;
    pace.start();
  }

  function _stopPace() {
    pacing = false;
    pace.stop();
  }

  /**
   * Build the rigid ECEF transform that keeps an orbit path baked at one GMST
   * aligned with live SGP4 positions propagated at another epoch: a column-
   * major 4×4 rotation about Z.
   * @param {number} gmstAtBake GMST used when the path positions were baked.
   * @param {Date} nowDate Epoch whose rotating-Earth frame should be displayed.
   * @param {ArrayLike<number>} [result] A 16-element matrix to update in place.
   * @returns {ArrayLike<number>} Z-rotation from bake-time ECEF to current ECEF.
   */

  function orbitFrameModelMatrix(gmstAtBake, nowDate, result = new Array(16)) {
    const angle = -(gstime(nowDate) - gmstAtBake);
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    result[0] = c;
    result[1] = s;
    result[2] = 0;
    result[3] = 0;
    result[4] = -s;
    result[5] = c;
    result[6] = 0;
    result[7] = 0;
    result[8] = 0;
    result[9] = 0;
    result[10] = 1;
    result[11] = 0;
    result[12] = 0;
    result[13] = 0;
    result[14] = 0;
    result[15] = 1;
    return result;
  }

  /** ECEF `{x, y, z}` positions as the renderer's own: plain copies. */
  function _rendererPositions(positions) {
    return positions.map((p) => ({ x: p.x, y: p.y, z: p.z }));
  }

  /** The frame the tick last ran in, the tracked sample's cache key. */
  function _drawnFrameNumber() {
    return renderedFrame;
  }

  /** Base solid colour of the tracked dot (restored when hollow sprite ring ends). */
  let trackedSolidColor = null;
  /** Whether the tracked dot is currently drawn as a hollow/faded ring around a sprite. */
  let trackedRingActive = false;

  /** Make the sets the dots, the tracked dot and the rings draw in. */
  function _attach(viewer) {
    _attachTo(drawOf(viewer));
    parts.viewSprites?._attach?.(viewer);
    listenToClock();
  }

  /** Make the layer's sets on `draw`, a draw port. */
  function _attachTo(draw) {
    if (sets) _detach();
    const prefix = `satellites:${++instances}`;
    pointsShown = true;
    sets = {
      points: draw.points({
        id: `${prefix}:points`,
        show: pointsShown,
        earthShadow: true,
      }),
      tracked: draw.points({ id: `${prefix}:tracked` }),
      // Ring clicks fall through to the satellites and the deselect.
      rings: draw.lines({
        id: `${prefix}:rings`,
        pickable: false,
        drawOrder: TRAIL_DRAW_ORDER,
      }),
    };
    layerState._sets = sets;
    dirty.clear();
    gone.clear();
    cleared = false;
    // Dots kept while detached draw once attached.
    for (const noradId of layerState._points.keys()) dirty.add(noradId);
  }

  /** Dispose of the sets; the dots and rings go with them. */
  function _detach(viewer) {
    stopListeningToClock();
    parts.viewSprites?._detach?.();
    coreSeekRemaining = 0;
    trackedSolidColor = null;
    trackedRingActive = false;
    if (!sets) return;
    sets.points.dispose();
    sets.tracked.dispose();
    sets.rings.dispose();
    sets = null;
    layerState._sets = null;
    trackedDot = null;
    dirty.forget();
    flushItems.length = 0;
    gone.clear();
    cleared = false;
  }

  /** Whether there is a set to draw satellites in. */
  function _hasPointCollection() {
    return Boolean(sets);
  }

  /** Whether the satellite dots are shown. */
  function _pointsShown() {
    return Boolean(sets) && pointsShown;
  }

  function _setPointsShown(show) {
    if (!sets) return;
    pointsShown = show;
    sets.points.show = show;
    parts.viewSprites?._setShown?.(show);
  }

  /** Show or hide every ring. */
  function _setOrbitPathsShown(show) {
    const changed = [];
    for (const path of layerState._orbitPaths.values()) {
      path.item.show = show;
      changed.push(path.item, ..._chevronLooks(path));
    }
    if (sets && changed.length) sets.rings.upsert(changed);
  }

  function _setOrbitPathShown(noradId, show) {
    const path = layerState._orbitPaths.get(noradId);
    if (!path || path.item.show === show) return;
    path.item.show = show;
    sets?.rings.upsert([path.item, ..._chevronLooks(path)]);
  }

  /**
   * Draw a ring at `factor` times the alpha it was built with for `source`
   * (`'cockpit'` dim or `'station'` close-up fade); both channels compose
   * multiplicatively so neither overwrites the other.
   * @returns {boolean} True when the ring now carries `factor`.
   */
  function _setOrbitPathAlpha(noradId, factor, source = 'cockpit') {
    const path = layerState._orbitPaths.get(noradId);
    if (!path) return false;
    const clamped = Math.max(0, Math.min(1, factor));
    const key = source === 'station' ? 'stationAlpha' : 'cockpitAlpha';
    if (path[key] === clamped) return true;
    path[key] = clamped;
    const effective = (path.cockpitAlpha ?? 1) * (path.stationAlpha ?? 1);
    if (path.alphaFactor === effective) return true;
    path.alphaFactor = effective;
    path.item.style = {
      kind: 'solid',
      color: withAlpha(path.color, RING_ALPHA * effective),
    };
    sets?.rings.upsert([path.item, ..._chevronLooks(path)]);
    return true;
  }

  /** Show or hide one satellite's dot, keeping its style. */
  function _setPointShown(noradId, show) {
    const point = layerState._points.get(noradId);
    if (!point || point.show === show) return;
    point.show = show;
    _markDirty(noradId);
  }

  /** Whether `noradId` should carry GNSS sibling emphasis for the current selection. */
  function _isConstellationSibling(noradId) {
    const active = layerState._constellationHighlight;
    if (!active || noradId === layerState._trackedNorad) return false;
    const entry = layerState._catalog?.get(noradId);
    return (
      entry?.satelliteClass !== 'debris' && entry?.constellation === active
    );
  }

  /**
   * Compose a dot's style colour, outline, and size with spotlight highlight,
   * GNSS sibling emphasis (and gentle non-constellation dimming while active),
   * focus, station, and sprite-fade factors.
   */
  function _applyPointAlpha(noradId, point) {
    const activeGnss = layerState._constellationHighlight ?? null;
    const highlighted = Boolean(point._spotlightHighlighted);
    const sibling = !highlighted && Boolean(point._constellationHighlighted);
    const gnssDimmed =
      activeGnss !== null &&
      !highlighted &&
      !sibling &&
      noradId !== layerState._trackedNorad;
    const base = highlighted
      ? SPOTLIGHT_MATCH_RGBA
      : sibling
        ? GNSS_SIBLING_COLOR_RGBA
        : (point._baseColor ?? point.color);
    const baseOutline = point._baseOutline ?? point.outlineColor;
    const baseOutlineWidth = point._baseOutlineWidth ?? point.outlineWidth ?? 0;
    const basePx = point._basePixelSize ?? point.pixelSize;
    if (basePx > 0) {
      point.pixelSize = highlighted
        ? basePx * SPOTLIGHT_MATCH_SCALE_FACTOR
        : sibling
          ? basePx * GNSS_SIBLING_SCALE_FACTOR
          : basePx;
    }
    const focusFactor = point._focusAlpha ?? 1;
    const effectiveFocus = sibling
      ? Math.max(focusFactor, GNSS_SIBLING_FOCUS_FLOOR)
      : gnssDimmed
        ? Math.min(focusFactor, GNSS_NON_SIBLING_DIM_ALPHA)
        : focusFactor;
    const stationFactor = point._stationAlphaFactor ?? 1;
    const spriteFactor = point._spriteAlphaFactor ?? 1;
    const fadeFactor = stationFactor * spriteFactor;
    const fillFactor = effectiveFocus * fadeFactor;
    if (base)
      point.color =
        fillFactor === 1 ? base : withAlpha(base, (base[3] ?? 1) * fillFactor);
    const outlineBase = sibling ? GNSS_SIBLING_OUTLINE_RGBA : baseOutline;
    const outlineFade = gnssDimmed
      ? fadeFactor * GNSS_NON_SIBLING_DIM_ALPHA
      : fadeFactor;
    point.outlineWidth = sibling
      ? Math.max(baseOutlineWidth, GNSS_SIBLING_OUTLINE_WIDTH)
      : baseOutlineWidth;
    if (outlineBase)
      point.outlineColor =
        outlineFade === 1
          ? outlineBase
          : withAlpha(outlineBase, (outlineBase[3] ?? 1) * outlineFade);
    _markDirty(noradId);
  }

  /**
   * Highlight visible same-constellation GNSS siblings (and gently dim
   * non-constellation dots so the constellation pops cleanly) when a GPS,
   * Galileo, GLONASS, or BeiDou satellite is selected; pass `null` (or
   * non-GNSS) to restore every satellite cleanly.
   * @param {string|null|undefined} constellation
   */
  function _setConstellationHighlight(constellation) {
    const next = isGnssConstellation(constellation) ? constellation : null;
    const prev = layerState._constellationHighlight ?? null;
    layerState._constellationHighlight = next;
    const modeChanged = prev !== next;
    let changed = false;
    for (const noradId of layerState._points.keys()) {
      const point = layerState._points.get(noradId);
      const entry = layerState._catalog?.get(noradId);
      const sibling =
        next !== null &&
        noradId !== layerState._trackedNorad &&
        entry?.satelliteClass !== 'debris' &&
        entry?.constellation === next;
      const siblingChanged =
        Boolean(point._constellationHighlighted) !== sibling;
      if (!siblingChanged && !modeChanged) continue;
      point._constellationHighlighted = sibling;
      _applyPointAlpha(noradId, point);
      changed = true;
    }
    if (changed || modeChanged) {
      _flushPoints();
      services.render?.governorRequestRender?.('satellites-constellation');
    }
  }

  /**
   * Modulate one satellite dot's alpha factor during a view-sheet sprite
   * crossfade (`1` restores its normal style/focus alpha).
   */
  function _setPointAlpha(noradId, factor) {
    const point = layerState._points.get(noradId);
    if (!point) return;
    const clamped = factor <= 0 ? 0 : factor >= 1 ? 1 : factor;
    const prev = point._spriteAlphaFactor ?? 1;
    if (
      Math.abs(prev - clamped) < 0.005 &&
      (clamped === 0 || clamped === 1 ? prev === clamped : true)
    )
      return;
    point._spriteAlphaFactor = clamped;
    _applyPointAlpha(noradId, point);
  }

  /** Current view-sheet sprite alpha factor on one dot (`1` when unmodulated). */
  function _pointSpriteAlpha(noradId) {
    return layerState._points.get(noradId)?._spriteAlphaFactor ?? 1;
  }

  /** Current focus-deemphasis factor on one dot (`1` when not dimmed). */
  function _pointFocusAlpha(noradId) {
    return layerState._points.get(noradId)?._focusAlpha ?? 1;
  }

  /** Compose tracked dot fill, outline, and size from independent ring and station-fade factors. */
  function _applyTrackedDotStyle() {
    if (!trackedDot) return;
    const stationAlpha = trackedDot.alphaFactor ?? 1;
    const ring = trackedDot.ring;
    const ringFill = ring ? ring.fillAlpha : 1;
    const ringOutline = ring ? ring.outlineAlpha : 1;
    const fillFactor = ringFill * stationAlpha;
    const outlineFactor = ringOutline * stationAlpha;
    const nextPx = ring ? ring.pixelSize : TRACKED_DOT.pixelSize;
    const base =
      trackedDot.baseColor ?? trackedSolidColor ?? trackedDot.item.color;
    const baseOutline = trackedDot.baseOutline ?? TRACKED_DOT.outlineColor;
    const nextColorAlpha = (base?.[3] ?? 1) * fillFactor;
    const nextOutlineAlpha = (baseOutline?.[3] ?? 1) * outlineFactor;
    if (
      trackedDot.item.pixelSize === nextPx &&
      Math.abs((trackedDot.item.color?.[3] ?? 1) - nextColorAlpha) < 0.005 &&
      Math.abs((trackedDot.item.outlineColor?.[3] ?? 1) - nextOutlineAlpha) <
        0.005
    ) {
      return;
    }
    trackedDot.item.pixelSize = nextPx;
    trackedDot.item.color = base
      ? fillFactor >= 0.995
        ? base
        : withAlpha(base, nextColorAlpha)
      : [1, 1, 1, fillFactor];
    trackedDot.item.outlineColor = baseOutline
      ? outlineFactor >= 0.995
        ? baseOutline
        : withAlpha(baseOutline, nextOutlineAlpha)
      : TRACKED_DOT.outlineColor;
    trackedDot.item.outlineWidth = TRACKED_DOT.outlineWidth;
    if (trackedDot.drawn) sets?.tracked.upsert([trackedDot.item]);
  }

  /**
   * Crossfade the tracked satellite's dot between a hollow white ring around
   * its view sprite (`{pixelSize, fillAlpha, outlineAlpha}`) and its normal solid dot (`null`).
   */
  function _setTrackedDotRing(ring) {
    if (!trackedDot) {
      trackedRingActive = false;
      return;
    }
    if (ring) {
      const fillAlpha =
        ring.fillAlpha <= 0
          ? 0
          : ring.fillAlpha >= 1
            ? 1
            : (ring.fillAlpha ?? 0);
      const outlineAlpha =
        ring.outlineAlpha === undefined
          ? 1
          : ring.outlineAlpha <= 0
            ? 0
            : ring.outlineAlpha >= 1
              ? 1
              : ring.outlineAlpha;
      trackedDot.ring = { pixelSize: ring.pixelSize, fillAlpha, outlineAlpha };
      trackedRingActive = true;
    } else {
      if (!trackedRingActive && !trackedDot.ring) return;
      trackedRingActive = false;
      trackedDot.ring = null;
    }
    _applyTrackedDotStyle();
  }

  /** Position and epoch of the tracked dot as drawn this frame, or null. */
  function _trackedDotState() {
    if (!trackedDot?.drawn) return null;
    return { pos: trackedDot.item.pos, atMs: trackedDot.atMs };
  }

  /** Show or hide the tracked satellite's dot (the Cockpit rides it). */
  function _setTrackedDotShown(show) {
    if (!trackedDot || trackedDot.item.show === show) return;
    trackedDot.item.show = show;
    if (trackedDot.drawn) sets?.tracked.upsert([trackedDot.item]);
  }

  /**
   * Draw one satellite's dot only at eye distances in `range` (`[near, far)`,
   * metres), or at every distance for null, apart from whether it is shown:
   * a station's model stands in for its dot, and for the dots of the objects
   * docked to it, within the model's range (stationModel.js). A dot added
   * again (a catalog rebuild) arrives with no range.
   * @param {number} noradId
   * @param {readonly [number, number]|null} range
   * @returns {boolean} Whether the satellite has a dot.
   */
  function _setPointDisplayRange(noradId, range) {
    const point = layerState._points.get(noradId);
    if (!point) return false;
    if (sameRange(point.displayRange, range)) return true;
    point.displayRange = rangeOf(range);
    _markDirty(noradId);
    return true;
  }

  /** The eye distances a dot is drawn at, or null for every distance. */
  function _pointDisplayRange(noradId) {
    return layerState._points.get(noradId)?.displayRange ?? null;
  }

  /**
   * The tracked satellite's dot likewise; a dot drawn is redrawn at once. A
   * new tracked dot (tracking another satellite) arrives with no range.
   * @param {readonly [number, number]|null} range
   */
  function _setTrackedDotDisplayRange(range) {
    if (!trackedDot || sameRange(trackedDot.item.displayRange, range)) return;
    trackedDot.item.displayRange = rangeOf(range);
    if (trackedDot.drawn) sets?.tracked.upsert([trackedDot.item]);
  }

  /** The eye distances the tracked dot is drawn at, or null for every distance. */
  function _trackedDotDisplayRange() {
    return trackedDot?.item.displayRange ?? null;
  }

  /**
   * Scale a satellite dot's opacity by `factor` in `[0, 1]` relative to its
   * base style colour (for smooth dot↔3D station cross-fades); 1 restores it.
   */
  function _setPointAlphaFactor(noradId, factor) {
    const point = layerState._points.get(noradId);
    if (!point) return false;
    const clamped = Math.max(0, Math.min(1, factor));
    const current = point._stationAlphaFactor ?? 1;
    if (
      Math.abs(current - clamped) < 1e-3 &&
      (clamped === 0 || clamped === 1 ? current === clamped : true)
    )
      return true;
    point._stationAlphaFactor = clamped;
    _applyPointAlpha(noradId, point);
    return true;
  }

  /** Scale the tracked satellite dot's opacity by `factor` in `[0, 1]`. */
  function _setTrackedDotAlphaFactor(factor) {
    if (!trackedDot) return;
    const clamped = Math.max(0, Math.min(1, factor));
    const current = trackedDot.alphaFactor ?? 1;
    if (
      Math.abs(current - clamped) < 1e-3 &&
      (clamped === 0 || clamped === 1 ? current === clamped : true)
    )
      return;
    trackedDot.alphaFactor = clamped;
    _applyTrackedDotStyle();
  }

  /** Drawn ECEF position of the tracked dot this frame, or null before first draw. */
  function _trackedDrawnPosition(ground) {
    if (!trackedDot?.drawn) return null;
    if (ground) {
      const fix = trackedDot.fix;
      if (!fix) return null;
      ground.lat = fix.latitude;
      ground.lon = fix.longitude;
      ground.altitudeM = fix.altitude;
      ground.headingDeg = fix.groundTrackDeg;
    }
    return trackedDot.item.pos;
  }

  /** Remove every orbit ring. */
  function _clearOrbitPaths() {
    const ids = [...layerState._orbitPaths.values()].flatMap((path) => [
      path.item.id,
      ..._chevronIds(path),
    ]);
    layerState._orbitPaths.clear();
    if (sets && ids.length) sets.rings.remove(ids);
  }

  /** Note a dot's change, sent at the end of the frame's tick. */
  function _markDirty(noradId) {
    gone.delete(noradId);
    dirty.add(noradId);
  }

  /** Send the dots changed since the last frame to the points set. */
  function _flushPoints() {
    if (!sets) return;
    if (cleared) {
      cleared = false;
      gone.clear();
      dirty.clear();
      sets.points.set([...layerState._points.values()]);
      return;
    }
    if (gone.size) {
      sets.points.remove([...gone].map(String));
      gone.clear();
    }
    if (dirty.size) {
      let count = 0;
      for (let i = 0; i < dirty.count; i++) {
        const noradId = dirty.ids[i];
        if (!dirty.take(noradId, i)) continue;
        const item = layerState._points.get(noradId);
        if (item) flushItems[count++] = item;
      }
      dirty.clear();
      flushItems.length = count;
      if (count) sets.points.upsert(flushItems);
    }
  }

  const _spotlightGeo = new LonLat();
  let spotlightPositionsDirty = false;
  function _spotlightRecord(noradId, pos = null) {
    if (typeof parts.controls?._spotlightRecord === 'function')
      return parts.controls._spotlightRecord(noradId, pos);
    const sat = layerState._catalog?.get(noradId) ?? null;
    const region = getSpotlightState()?.spec?.region;
    if (!sat || !pos || !region) return sat;
    _spotlightGeo.x = pos.x;
    _spotlightGeo.y = pos.y;
    _spotlightGeo.z = pos.z;
    toLonLatInto(_spotlightGeo, _spotlightGeo);
    return Number.isFinite(_spotlightGeo.lat) &&
      Number.isFinite(_spotlightGeo.lon)
      ? {
          ...sat,
          lat: _spotlightGeo.lat,
          lon: _spotlightGeo.lon,
          latitude: _spotlightGeo.lat,
          longitude: _spotlightGeo.lon,
          ...(region.frame ? { altitudeM: toLonLatH(pos)?.height } : {}),
        }
      : sat;
  }

  /**
   * Draw one satellite's dot.
   * @param {number} noradId
   * @param {{x: number, y: number, z: number}} position ECEF metres.
   * @param {object} style A `POINT_STYLES` entry.
   */
  function _addPoint(noradId, position, style, show = true) {
    const satRecord = _spotlightRecord(noradId, position);
    const isTracked = noradId === layerState._trackedNorad;
    const hidden =
      !isTracked && isSpotlightHidden('satellites', noradId, satRecord);
    const highlighted =
      !hidden &&
      !isTracked &&
      isSpotlightHighlighted('satellites', noradId, satRecord);
    const sibling = !hidden && !highlighted && _isConstellationSibling(noradId);
    const baseOutlineWidth = style.outlineWidth ?? 0;
    const point = {
      id: String(noradId),
      pos: { x: position.x, y: position.y, z: position.z },
      pixelSize: style.pixelSize,
      color: style.color,
      outlineColor: style.outlineColor,
      outlineWidth: baseOutlineWidth,
      _baseColor: style.color,
      _baseOutline: style.outlineColor,
      _baseOutlineWidth: baseOutlineWidth,
      _basePixelSize: style.pixelSize,
      _spotlightHighlighted: highlighted,
      _constellationHighlighted: sibling,
      _focusAlpha: 1,
      _reckonedAtMs: Number.NaN,
      _stationAlphaFactor: 1,
      _spriteAlphaFactor: 1,
      scaleByDistance: POINT_SCALE_BY_DISTANCE,
      fadeByDistance: POINT_FADE_BY_DISTANCE,
      disableDepthTest: 0,
      show: show && !hidden,
      meta: { noradId },
    };
    layerState._points.set(noradId, point);
    _applyPointAlpha(noradId, point);
  }

  /** Move a drawn dot to ECEF `position`; false when it has none. */
  function _movePoint(noradId, position) {
    const point = layerState._points.get(noradId);
    if (!point) return false;
    point.pos.x = position.x;
    point.pos.y = position.y;
    point.pos.z = position.z;
    spotlightPositionsDirty = true;
    _markDirty(noradId);
    return true;
  }

  function _removePoint(noradId) {
    if (!layerState._points.delete(noradId)) return;
    dirty.delete(noradId);
    if (!cleared) gone.add(noradId);
  }

  /** Remove every dot. */
  function _clearPoints() {
    layerState._points.clear();
    dirty.forget();
    flushItems.length = 0;
    gone.clear();
    coreSeekRemaining = 0;
    cleared = true;
  }

  /** Where a dot is drawn (ECEF), or null. */
  function _pointPosition(noradId) {
    return layerState._points.get(noradId)?.pos || null;
  }

  /**
   * Where a dot is drawn (ECEF), copied into the caller's `out` (x, y, z, in
   * that order): true, or false with `out` untouched when it has none (where
   * `_pointPosition` answers null). The form a rendering that keeps no object per
   * dot implements: what a caller keeps is its own. Such a rendering may answer
   * `_pointPosition` with one view it re-aims on every call, so code
   * that keeps a position past another read reads it here (`pointInto`).
   * @param {number} noradId
   * @param {{x: number, y: number, z: number}} out
   * @returns {boolean}
   */
  function _pointPositionInto(noradId, out) {
    const pos = layerState._points.get(noradId)?.pos;
    if (!pos) return false;
    out.x = pos.x;
    out.y = pos.y;
    out.z = pos.z;
    return true;
  }

  /**
   * The apparent outer pixel diameter of a satellite's ambient dot at
   * `distanceM` (`(pixelSize + 2 * outlineWidth) * scale`, matching Cesium's
   * `PointPrimitiveCollectionVS`), or null when the satellite has no dot.
   * @param {number} noradId
   * @param {number} distanceM
   * @returns {number|null}
   */
  function _pointDrawnSizeAt(noradId, distanceM) {
    const point = layerState._points.get(noradId);
    if (!point || !(point.pixelSize > 0)) return null;
    const outerPx = point.pixelSize + 2 * (point.outlineWidth ?? 0);
    if (typeof nearFarScalarValueAtDistance !== 'function') return outerPx;
    const scale = nearFarScalarValueAtDistance(
      point.scaleByDistance ?? POINT_SCALE_BY_DISTANCE,
      distanceM,
    );
    return outerPx * scale;
  }

  /** Hide a dot while the tracked dot draws it. */
  function _hidePoint(noradId) {
    const point = layerState._points.get(noradId);
    if (!point) return;
    point.show = false;
    _markDirty(noradId);
  }

  /** Draw a dot in `style` (a `POINT_STYLES` entry), keeping whether it shows. */
  function _setPointStyle(noradId, style) {
    const point = layerState._points.get(noradId);
    if (!point) return;
    point._basePixelSize = style.pixelSize;
    point.pixelSize = style.pixelSize;
    point._baseColor = style.color;
    point._baseOutline = style.outlineColor;
    point._baseOutlineWidth = style.outlineWidth ?? 0;
    point.outlineWidth = style.outlineWidth;
    _applyPointAlpha(noradId, point);
  }

  /** Show a dot again in its group's style (WS-D3), or keep it hidden. */
  function _restorePoint(noradId, style, show = true) {
    const point = layerState._points.get(noradId);
    if (!point) return;
    const satRecord = _spotlightRecord(noradId, point.pos);
    const hidden = isSpotlightHidden('satellites', noradId, satRecord);
    point.show = show && !hidden;
    point._basePixelSize = style.pixelSize;
    point.pixelSize = style.pixelSize;
    point._baseColor = style.color;
    point._baseOutline = style.outlineColor;
    point._baseOutlineWidth = style.outlineWidth ?? 0;
    point._spotlightHighlighted =
      noradId !== layerState._trackedNorad &&
      isSpotlightHighlighted('satellites', noradId, satRecord);
    point._constellationHighlighted =
      !hidden &&
      !point._spotlightHighlighted &&
      _isConstellationSibling(noradId);
    point._spriteAlphaFactor = 1;
    point.outlineWidth = style.outlineWidth;
    point.disableDepthTest = 0;
    _applyPointAlpha(noradId, point);
  }

  /**
   * Draw the tracked satellite's dot and make the carrier the follow target
   * and the tracked card read (its entity record holds the card).
   * @param {{position: () => object, color: number[], viewFrom: {x: number,
   *   y: number, z: number}}} options `position` is read as the follow
   *   camera reads it, once each frame before the tick moves the sample on;
   *   `color` is the satellite's own dot colour.
   * @returns {object} The carrier.
   */
  function _addTrackedEntity({ position, color }) {
    const noradId = layerState._trackedNorad;
    const carrier = { noradId };
    trackedSolidColor = color;
    trackedRingActive = false;
    trackedDot = {
      position,
      baseColor: color,
      baseOutline: TRACKED_DOT.outlineColor,
      alphaFactor: 1,
      atMs: layerState.now(),
      item: {
        id: String(noradId),
        pos: { x: 0, y: 0, z: 0 },
        ...TRACKED_DOT,
        color,
        meta: { noradId },
      },
      drawn: false,
    };
    // Drawn from the next frame's tick on, as the camera first frames it.
    return carrier;
  }

  function _removeTrackedEntity() {
    if (trackedDot?.drawn) sets?.tracked.clear();
    trackedDot = null;
    trackedSolidColor = null;
    trackedRingActive = false;
  }

  /** Put the tracked dot where the tracker says it is now. */
  function _drawTrackedDot() {
    if (!trackedDot || !sets) return;
    const at = trackedDot.position();
    if (!at) return;
    const pos = trackedDot.item.pos;
    pos.x = at.x;
    pos.y = at.y;
    pos.z = at.z;
    trackedDot.fix = layerState._trackedFrameGeo;
    trackedDot.atMs = trackedDot.fix?.atMs ?? layerState.now();
    sets.tracked.upsert([trackedDot.item]);
    trackedDot.drawn = true;
  }

  /** Whether a click's draw hit is the tracked satellite's dot. */
  function _hitIsTracked(hit) {
    return Boolean(sets) && hit?.set === sets.tracked.id;
  }

  /** The NORAD id of the satellite dot a click's draw hit is on, or null. */
  function _hitPointId(hit) {
    if (!sets || hit?.set !== sets.points.id) return null;
    const noradId = Number(hit.id);
    return Number.isFinite(noradId) ? noradId : null;
  }

  /** Publish the tracked satellite's focus rectangle from its cached position. */
  function _publishTrackedFocus(target) {
    publishFocusTargetAt({ ...target, viewer: layerState._viewer });
  }

  /** Baked ECEF points turned about the pole by `angle`, packed into `out`. */
  function _turned(base, angle, out = new Float64Array(base.length * 3)) {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    for (let i = 0; i < base.length; i++) {
      const p = base[i];
      out[i * 3] = c * p.x - s * p.y;
      out[i * 3 + 1] = s * p.x + c * p.y;
      out[i * 3 + 2] = p.z;
    }
    return out;
  }

  /** A ring's positions rotated from its bake-time frame to `gmst`'s. */
  function _ringPositions(path, gmst) {
    if (
      !path.ringBuffers ||
      path.ringBuffers[0].length !== path.base.length * 3
    ) {
      const n = path.base.length * 3;
      path.ringBuffers = [new Float64Array(n), new Float64Array(n)];
      path.ringBufIdx = 0;
    }
    path.ringBufIdx ^= 1;
    return _turned(
      path.base,
      -(gmst - path.gmstAtBake),
      path.ringBuffers[path.ringBufIdx],
    );
  }

  /**
   * The ring's direction chevrons (orbitChevrons.js), baked with it in its
   * frame: one 3D line item each, `${ring id}:chevron:${k}`, in the ring's
   * colour and width. None where the orbits part cannot make them.
   */
  function _bakeChevrons(path, sat, bakeDate) {
    const chevrons =
      parts.orbits.computeOrbitChevrons?.(sat.satrec, bakeDate) ?? [];
    const meanMotion = Number(sat.satrec?.no); // radians per minute
    path.periodSec = meanMotion > 0 ? (2 * Math.PI * 60) / meanMotion : null;
    path.chevrons = chevrons.map((chevron, k) => {
      const n = chevron.points.length * 3;
      return {
        atMs: chevron.atMs,
        base: chevron.points,
        buffers: [new Float64Array(n), new Float64Array(n)],
        bufIdx: 0,
        item: {
          id: `${path.item.id}:chevron:${k}`,
          positions: null,
          widthPx: path.item.widthPx,
          mode: '3d',
          style: path.item.style,
          show: path.item.show,
        },
      };
    });
    path.chevronItems = path.chevrons.map((chevron) => chevron.item);
  }

  /**
   * Turn the chevrons to `gmst`, in the ring's style, each hidden while the
   * satellite is beside it at `nowMs` or the ring is hidden.
   * @returns {object[]} Their items, to upsert with the ring's.
   */
  function _chevronItems(path, gmst, nowMs) {
    const chevrons = path.chevrons;
    if (!chevrons?.length) return [];
    const angle = -(gmst - path.gmstAtBake);
    for (let i = 0; i < chevrons.length; i++) {
      const chevron = chevrons[i];
      chevron.bufIdx ^= 1;
      chevron.item.positions = _turned(
        chevron.base,
        angle,
        chevron.buffers[chevron.bufIdx],
      );
      chevron.item.style = path.item.style;
      chevron.item.show =
        path.item.show !== false &&
        !(
          Number.isFinite(nowMs) &&
          path.periodSec > 0 &&
          chevronNear(chevron.atMs, nowMs, path.periodSec)
        );
    }
    return path.chevronItems;
  }

  /** The chevrons' items as they are, restyled and reshown from the ring. */
  function _chevronLooks(path) {
    if (!path.chevrons?.length) return [];
    return path.chevrons.map((chevron) => {
      chevron.item.style = path.item.style;
      if (path.item.show === false) chevron.item.show = false;
      else
        chevron.item.show = !(
          path.periodSec > 0 &&
          chevronNear(chevron.atMs, layerState.now(), path.periodSec)
        );
      return chevron.item;
    });
  }

  /** The ids of a ring's chevrons. */
  const _chevronIds = (path) =>
    (path.chevrons ?? []).map((chevron) => chevron.item.id);

  /**
   * Show orbital path for a satellite: the ring over one orbit, baked once
   * in ECEF at the current GMST, drawn where it is in front of the globe and
   * hidden by the Earth behind it, and turned with the Earth each
   * `RING_ROTATION_MS` (`_updateOrbitPathRotations`). Direction chevrons
   * ride it at uniform steps of orbital time (`_bakeChevrons`), turned,
   * dimmed, hidden and rebaked with it; the one beside the satellite hides.
   */

  function _showOrbitPath(noradId, color) {
    if (layerState._orbitPaths.has(noradId)) return; // already showing

    const sat = layerState._catalog.get(noradId);
    if (!sat || !layerState._viewer) return;

    const bakeDate = new Date(layerState.now());
    const base = parts.orbits.computeOrbitPath(sat.satrec, bakeDate, {
      centered: true,
    });
    if (base.length < 2) return;

    const pathColor = color || DEFAULT_RING_COLOR;
    const path = {
      color: pathColor,
      bakeMs: bakeDate.getTime(),
      base,
      // Same Date object as computeOrbitPath's internal fixedGmst → identical
      // GMST value (gstime is pure), so the ring starts unturned.
      gmstAtBake: gstime(bakeDate),
      item: null,
      // Independent alpha channels for Cockpit orbit dim and station close-up
      // fade so neither overwrites the other; `alphaFactor` holds their product.
      cockpitAlpha: 1,
      stationAlpha: 1,
      alphaFactor: 1,
    };
    path.item = {
      id: String(noradId),
      positions: _ringPositions(path, path.gmstAtBake),
      widthPx: 2.0,
      // Along the ellipsoid between samples, as the ring always ran.
      mode: 'geodesic',
      style: { kind: 'solid', color: withAlpha(pathColor, RING_ALPHA) },
      // No `depthFail` style: the part behind the Earth is hidden by it.
      show: true,
    };
    _bakeChevrons(path, sat, bakeDate);
    layerState._orbitPaths.set(noradId, path);
    sets?.rings.upsert([
      path.item,
      ..._chevronItems(path, path.gmstAtBake, path.bakeMs),
    ]);
  }

  /**
   * Turn every baked orbit ring from its bake-time ECEF snapshot to current
   * GMST (WS-D1). The baked ring is an inertial-frame snapshot frozen at
   * gmstAtBake; the live dot lives in true rotating-frame ECEF, so without this
   * the dot slides west off the ring at Earth-rotation rate (~0.25°/min).
   *
   * Sign derivation: a point fixed in inertial space keeps its right ascension
   * α, so its ECEF longitude λ = α − gmst DECREASES by ΔGMST as time advances
   * (it drifts WEST). A rotation about Z by θ INCREASES longitude by θ — so
   * the baked points are rotated by −ΔGMST. Mental check: ISS baked over
   * Austin at t0; 10 min later Austin has rotated east under the (inertial)
   * ring, so the ring must sit further WEST in ECEF.
   *
   * Wraparound: gstime returns radians in [0, 2π), so the raw difference can be
   * off from the continuous ΔGMST — but only by exact multiples of 2π, which a
   * rotation cannot distinguish. Tiny negative deltas right after bake are
   * likewise harmless. No unwrapping needed.
   *
   * No SGP4 here: WGS84 is rotationally symmetric about Z, so rotating the
   * baked curve rigidly equals rebaking from rotated points. A ring's
   * positions are written in place where it now runs, so it never blinks.
   * @param {Date} nowDate Epoch used for current GMST.
   */

  /** Rebake cadence (ms) for station/tracked rings at far range (±220 s fine window). */
  const ORBIT_LOCAL_REBAKE_MS = 170_000;
  /** Rebake cadence (ms) when rotating per frame up close (±20 s ultra-fine 0.25 s window). */
  const ORBIT_CLOSE_REBAKE_MS = 10_000;

  function _updateOrbitPathRotations(nowDate, onlyNorads = null) {
    if (layerState._orbitPaths.size === 0) return;
    const gmst = gstime(nowDate);
    const nowMs = nowDate.getTime();
    const changed = [];
    // Chevrons a rebake no longer makes.
    const gone = [];
    for (const [noradId, path] of layerState._orbitPaths) {
      if (onlyNorads && !onlyNorads.has(noradId)) continue;
      if (onlyNorads && path.item.show === false) continue;
      const isStationOrTracked =
        noradId === layerState._trackedNorad ||
        Boolean(parts.stationModels?.some((m) => m.norad === noradId));
      const limitMs = onlyNorads
        ? ORBIT_CLOSE_REBAKE_MS
        : isStationOrTracked
          ? ORBIT_LOCAL_REBAKE_MS
          : ORBIT_REBAKE_MS;
      // Rebake in place so visibility, cockpit dim and station fade survive.
      if (Math.abs(nowMs - path.bakeMs) > limitMs) {
        const sat = layerState._catalog.get(noradId);
        if (sat?.satrec) {
          const fresh = parts.orbits.computeOrbitPath(sat.satrec, nowDate, {
            centered: true,
          });
          if (fresh.length >= 2) {
            const was = _chevronIds(path);
            path.base = fresh;
            path.bakeMs = nowMs;
            path.gmstAtBake = gmst;
            path.lastRotatedMs = nowMs;
            path.item.positions = _ringPositions(path, gmst);
            _bakeChevrons(path, sat, nowDate);
            const kept = new Set(_chevronIds(path));
            gone.push(...was.filter((id) => !kept.has(id)));
            changed.push(path.item, ..._chevronItems(path, gmst, nowMs));
            continue;
          }
        }
      }
      if (path.lastRotatedMs === nowMs) continue;
      path.lastRotatedMs = nowMs;
      path.item.positions = _ringPositions(path, gmst);
      changed.push(path.item, ..._chevronItems(path, gmst, nowMs));
    }
    if (gone.length) sets?.rings.remove(gone);
    if (changed.length) sets?.rings.upsert(changed);
  }

  /**
   * Remove orbital path for a satellite.
   */

  function _hideOrbitPath(noradId) {
    const path = layerState._orbitPaths.get(noradId);
    if (!path) return;
    layerState._orbitPaths.delete(noradId);
    sets?.rings.remove([path.item.id, ..._chevronIds(path)]);
  }

  /**
   * Take a fresh SGP4 sample of every CORE satellite (motion.js); the points
   * move from these each frame in _reckonPoints. (About 1,300 core
   * satellites: ~840 measured at ≈ 1.6 ms/pass, so ≈ 2.5 ms, fine at the
   * 1s/200ms cadence.) Dense extras are excluded: they are sampled on the
   * round-robin budget in _propagateDenseChunk.
   * @returns {number} How many satellites were sampled.
   */

  function _propagateAll() {
    const nowMs = layerState.now();
    let updated = 0;

    for (const sat of layerState._catalog.values()) {
      if (sat.group === 'dense') continue;
      if (_sample(sat, nowMs)) updated++;
    }

    return updated;
  }

  /**
   * Sample a per-frame slice of an expanded non-dense catalog (round-robin),
   * mirroring `_propagateDenseChunk` so multi-constellation catalogs (3,000+
   * satellites) stay smooth with no 200 ms synchronous SGP4 hitch. When the
   * world clock is paused (`worldStepMs === 0`), no work is done.
   * @param {number} worldStepMs Elapsed world time since the previous paced tick.
   * @returns {number} Number of satellites sampled this tick.
   */
  function _propagateCoreChunk(worldStepMs) {
    const ids = layerState._coreIds;
    const count = ids?.length ?? 0;
    if (count === 0) {
      coreSeekRemaining = 0;
      return 0;
    }
    const isSeek =
      !Number.isFinite(worldStepMs) ||
      Math.abs(worldStepMs) > ORBIT_SAMPLE_HORIZON_MS;
    if (isSeek) coreSeekRemaining = count;
    if (worldStepMs === 0 && coreSeekRemaining <= 0) return 0;
    const perFrame =
      worldStepMs === 0
        ? Math.min(count, CORE_SAMPLES_PER_FRAME_MAX, coreSeekRemaining)
        : Math.min(
            count,
            CORE_SAMPLES_PER_FRAME_MAX,
            Math.max(
              1,
              Math.ceil(
                count *
                  Math.max(
                    1 / CORE_REFRESH_FRAMES,
                    Number.isFinite(worldStepMs)
                      ? Math.abs(worldStepMs) / ORBIT_SAMPLE_HORIZON_MS
                      : 1,
                  ),
              ),
            ),
          );
    const nowMs = layerState.now();
    let updated = 0;
    for (let i = 0; i < perFrame; i++) {
      if (layerState._coreCursor >= count) layerState._coreCursor = 0;
      const noradId = ids[layerState._coreCursor++];
      if (noradId === layerState._trackedNorad) continue;
      const sat = layerState._catalog.get(noradId);
      if (!sat || sat.group === 'dense') continue;
      if (_sample(sat, nowMs)) {
        const point = layerState._points.get(noradId);
        if (point) point._reckonedAtMs = Number.NaN;
        updated++;
      }
    }
    if (coreSeekRemaining > 0) {
      coreSeekRemaining = Math.max(0, coreSeekRemaining - perFrame);
    }
    return updated;
  }

  /**
   * Sample one satellite's orbit at `atMs` into its reused sample.
   * @returns {boolean} Whether SGP4 had a state for that time.
   */

  function _sample(sat, atMs) {
    const sample = sampleOrbit(sat.satrec, atMs, sat.orbitSample);
    if (!sample) return false;
    sat.orbitSample = sample;
    return true;
  }

  /**
   * Move every shown dot to where its satellite is at the world time,
   * reckoned from its last sample, so dots glide every frame between
   * samples instead of stepping once a second; the moved dots go to the
   * points set with the frame's other dot changes. A core sample more than
   * ORBIT_SAMPLE_HORIZON_MS from the world time (time playing fast, or a
   * seek) is taken again first; dense extras are resampled by their own
   * round-robin. A hidden dot is moved when it is shown again, and the
   * tracked satellite is placed by its per-frame path.
   * @param {number} nowMs World time, epoch ms.
   */

  let lastRegionalSpotlightMs = Number.NEGATIVE_INFINITY;
  const REGIONAL_SPOTLIGHT_RECONCILE_MS = 500;

  function _reckonPoints(nowMs, { roundRobinCore = false } = {}) {
    const gmst = gstime(new Date(nowMs));
    // The pace's reading, at most every PACE_READ_MS: how far the fastest
    // dot in view moved on screen since the last one.
    const wallMs = performance.now();
    const sinceS = (wallMs - paceWallMs) / 1000;
    const reading = pacing && wallMs - paceWallMs >= PACE_READ_MS;
    const camera = reading ? findCamera(layerState._viewer) : null;
    const view = camera?.pose?.() ?? null;
    const eye = view?.position;
    // The eye's own move since the last reading: a camera riding one
    // satellite sees its neighbours nearly still.
    if (eye) {
      paceEyeMove.x = eye.x - paceEye.x;
      paceEyeMove.y = eye.y - paceEye.y;
      paceEyeMove.z = eye.z - paceEye.z;
    }
    const measure =
      reading &&
      sinceS < 5 &&
      screenSpeed.begin(view, camera?.viewport?.().height, paceEyeMove);
    const lastWallMs = paceWallMs;
    const hasRegionalSpotlight = Boolean(
      layerMatchesSpotlightTarget('satellites') &&
      getSpotlightState()?.spec?.region,
    );
    const checkClassVisible =
      typeof parts.controls?._classVisible === 'function'
        ? parts.controls._classVisible
        : null;
    let needsCoreCatchup = false;
    // forEach, not for...of: in the browser the keys iterator's results are
    // garbage, one a satellite a frame.
    layerState._points.forEach((point, noradId) => {
      if (noradId === layerState._trackedNorad) return;
      if (!point.show) {
        if (!hasRegionalSpotlight) return;
        if (checkClassVisible && !checkClassVisible(noradId)) return;
      }
      const sat = layerState._catalog.get(noradId);
      // The time it was last reckoned for is kept on the point, its own shape:
      // on the catalog entry each write of it was allocated.
      if (!sat || point._reckonedAtMs === nowMs) return;
      let sample = sat.orbitSample;
      if (
        sat.group !== 'dense' &&
        (!sample || Math.abs(nowMs - sample[0]) > ORBIT_SAMPLE_HORIZON_MS)
      ) {
        if (roundRobinCore) {
          needsCoreCatchup = true;
        } else {
          sample = _sample(sat, nowMs) ? sat.orbitSample : null;
        }
      }
      if (!sample || Math.abs(nowMs - sample[0]) > ORBIT_RECKON_LIMIT_MS)
        return;
      reckonEarthFixed(sample, nowMs, gmst, point.pos);
      if (point.show) _markDirty(noradId);
      point._reckonedAtMs = nowMs;
      if (!reading || !point.show) return;
      // Where the dot was at the last reading, kept on its satellite. One
      // not read then (hidden, or just loaded) is not measured: it jumps.
      const from = (sat.paceFrom ??= new PaceMark());
      if (measure && from.atMs === lastWallMs) {
        // Read from the speed's kept move (`ScreenMove`), one shape.
        const move = screenSpeed.move;
        move.fromX = from.x;
        move.fromY = from.y;
        move.fromZ = from.z;
        move.toX = point.pos.x;
        move.toY = point.pos.y;
        move.toZ = point.pos.z;
        screenSpeed.addMove();
      }
      from.x = point.pos.x;
      from.y = point.pos.y;
      from.z = point.pos.z;
      from.atMs = wallMs;
    });
    if (needsCoreCatchup && coreSeekRemaining === 0) {
      coreSeekRemaining = layerState._coreIds?.length ?? 0;
    }
    if (
      hasRegionalSpotlight &&
      Math.abs(nowMs - lastRegionalSpotlightMs) >=
        REGIONAL_SPOTLIGHT_RECONCILE_MS
    ) {
      lastRegionalSpotlightMs = nowMs;
      _syncSpotlight();
    }
    if (!reading) return;
    if (eye) {
      paceEye.x = eye.x;
      paceEye.y = eye.y;
      paceEye.z = eye.z;
    }
    if (measure) pacePxPerSec = screenSpeed.pxPerSec(sinceS);
    paceWallMs = wallMs;
  }

  /**
   * Shared preRender tick (single definition for init + enable):
   * - the tracked dot where the follow camera put it this frame,
   * - core fleet SGP4 samples at 200ms-tracked / 1s-idle cadence,
   * - dense extras sampled on a per-frame round-robin budget,
   * - every dot reckoned from its sample each frame (motion.js),
   * - tracked satellite's dot sample per frame (WS-D2),
   * - orbit ring GMST re-alignment every ~1s (WS-D1),
   * - the frame's dot changes sent to the points set.
   * @param {{frame: number}} [t] The frame port's tick.
   */

  /**
   * Whether the world time was moved by hand since the satellites last
   * updated: a clock jump, or any change while the clock is paused (a seek).
   * Heard from the world clock as it changes, so the frames between update
   * frames read one flag and allocate nothing.
   */
  let handMoved = false;
  let seenJumps = -1;
  let offClock = null;
  const onClock = (state) => {
    if (state.jumps !== seenJumps) {
      seenJumps = state.jumps;
      handMoved = true;
    } else if (!state.live && !state.playing) handMoved = true;
  };
  function listenToClock() {
    if (offClock) return;
    seenJumps = worldClock.getState().jumps;
    offClock = worldClock.subscribe(onClock);
  }
  function stopListeningToClock() {
    offClock?.();
    offClock = null;
  }
  const timeMovedByHand = () => handMoved;

  function _preRenderTick(t) {
    // The map draws every frame; the satellites update on their update
    // frames only (renderGovernor.js isUpdateFrame), as their pace holds
    // them, and at once when the time is moved by hand.
    if (
      services.render?.isUpdateFrame?.('satellites') === false &&
      !timeMovedByHand()
    )
      return;
    handMoved = false;
    if (layerState._enabled) _tick();
    // The frame's sample is taken from here on (the tracked dot above was
    // drawn from the last one, as the camera framed it).
    renderedFrame = Number.isFinite(t?.frame) ? t.frame : renderedFrame + 1;
    if (layerState._enabled) _tickAfterFrame();
    _flushPoints();
    _applyPace();
  }

  /** The tick's part read before the frame's own sample is taken. */
  function _tick() {
    // The tracked dot draws at the sample the follow/Cockpit camera framed this
    // frame. With no camera reading it this frame (free-look or camera flight),
    // it is drawn after the frame's own sample instead so consecutive free-look
    // frames never fall a frame behind.
    trackedDrawnThisTick = false;
    const framedByCamera =
      layerState._trackedCameraReadFrame === renderedFrame ||
      selfSampledFrame !== renderedFrame;
    if (
      layerState._trackedNorad !== null &&
      layerState._trackedFrameGeo !== null &&
      layerState._trackedFrameNumber === renderedFrame &&
      framedByCamera
    ) {
      _drawTrackedDot();
      trackedDrawnThisTick = true;
    }
  }

  /** The tick's part that takes the frame's own sample. */
  function _tickAfterFrame() {
    const now = focusNowMs(Date.now());

    // When the follow camera did not already sample this frame (e.g. during a
    // camera flight or free-look while selected), refresh the tracked sample
    // before posing station models so the 3D station, tracked dot and card all
    // share the same frame instead of lagging by one orbital frame (~130 m).
    if (layerState._trackedNorad !== null && !trackedDrawnThisTick) {
      parts.tracking._getTrackedFramePosition();
    }

    // The stations as 3D models up close. Placed from the current frame's
    // tracked sample (either taken by the follow camera above, or refreshed
    // here) so the model, tracked dot and card share one orbital instant.
    for (const model of parts.stationModels ?? []) model._updateStationModel();

    const interval = layerState._trackedNorad ? 200 : POSITION_UPDATE_MS;
    const useCoreRoundRobin =
      (layerState._coreIds?.length ?? 0) > CORE_ROUND_ROBIN_THRESHOLD;
    // Space Missions keeps this layer enabled for TLE lookup while deliberately
    // hiding its standalone fleet. Do not rebuild hidden point buffers on the
    // one-second propagation cadence: that GPU upload presented as a periodic
    // whole-globe pulse even though the camera remained stationary.
    if (
      !useCoreRoundRobin &&
      layerState._params.showPoints &&
      now - layerState._lastPropagation >= interval
    ) {
      _propagateAll();
      layerState._lastPropagation = now;
    }

    if (layerState._params.showPoints) {
      const worldMs = layerState.now();
      const clockState = worldClock.getState();
      const clockJumped =
        lastClockJumps >= 0 && clockState.jumps !== lastClockJumps;
      const pausedSeek =
        !clockState.live &&
        !clockState.playing &&
        worldMs !== layerState._lastReckonMs;
      // The dots move at the pace, not on every drawn frame: moving them
      // asks for the next frame, so a frame drawn for any reason would keep
      // the loop drawing; and a drag over the whole globe need not send
      // every dot to the GPU sixty times a second to move it a hair.
      // Timeline seeks or scrubbing while paused bypass the idle timer wait
      // so both dots and view sprites update on the very next frame.
      if (pace.take() || clockJumped || pausedSeek) {
        lastClockJumps = clockState.jumps;
        const worldStepMs = worldMs - layerState._lastReckonMs;
        if (useCoreRoundRobin) _propagateCoreChunk(worldStepMs);
        parts.catalog._propagateDenseChunk(worldStepMs);
        layerState._lastReckonMs = worldMs;
        _reckonPoints(worldMs, { roundRobinCore: useCoreRoundRobin });
      }
    } else {
      pacePxPerSec = 0;
    }

    // Keep the tracked satellite's (hidden) dot and focus target welded to the
    // exact drawn epoch shared with the follow camera and tracked dot — prepare
    // next frame's SGP4 cache first, draw in free-look if not already drawn,
    // then sync the hidden dot + focus rectangle to `drawnPos` so detection
    // brackets and cards never pull 1 frame ahead in Follow mode.
    if (layerState._trackedNorad !== null) {
      const pos = parts.tracking._getTrackedFramePosition();
      if (layerState._trackedFrameNumber === renderedFrame)
        selfSampledFrame = renderedFrame;
      if (!trackedDrawnThisTick) _drawTrackedDot();
      const drawnPos = trackedDot?.drawn
        ? trackedDot.item.pos
        : layerState._trackedFrameCartesian;
      if (pos && layerState._points.has(layerState._trackedNorad))
        _movePoint(layerState._trackedNorad, drawnPos);
      parts.tracking._publishTrackedFocusAt?.(drawnPos);
    }

    // While the Cockpit rides the tracked satellite, keep its marks hidden.
    if (layerState._cockpitSubjectNorad !== null)
      parts.cockpit._syncCockpitSubjectVisuals();

    // NASA's live video beside the card while the ISS is selected.
    parts.stationPanel._syncStationPanel();

    _updatePointFocus(now);

    // Shaded multi-angle view-sheet sprites for tracked, station and nearby
    // satellites (WebGL 2 `viewSheets` capability; dots stay default elsewhere).
    // Runs after `_updatePointFocus` so sprites read this frame's focus factor.
    parts.viewSprites?._updateViewSprites?.(now);

    // Hidden standalone orbit rings do not need turning while Space Missions
    // draws the selected mission orbit itself.
    if (layerState._params.showOrbits) {
      if (now - layerState._lastRingRotation >= RING_ROTATION_MS) {
        _updateOrbitPathRotations(new Date(layerState.now()));
        layerState._lastRingRotation = now;
      }
      // Close to a station or any tracked satellite, 1 Hz Earth-rotation steps
      // (~494 m/s) jump sideways across close views: rotate those single rings
      // every frame at the exact drawn epoch (also overriding the 1 Hz pass so
      // even on 1 Hz ticks the ring stays welded to the drawn instant).
      let smoothRings = null;
      for (const model of parts.stationModels ?? []) {
        const ids = model._smoothOrbitNorads?.();
        if (!ids?.length) continue;
        smoothRings ??= new Set();
        for (const id of ids) smoothRings.add(id);
      }
      const trackedNorad = layerState._trackedNorad;
      const trackedManagedByStation =
        trackedNorad !== null &&
        Boolean(
          parts.stationModels?.some(
            (m) => m.norad === trackedNorad || m._trackedOnStation?.(),
          ),
        );
      if (
        trackedNorad !== null &&
        layerState._orbitPaths.has(trackedNorad) &&
        !trackedManagedByStation
      ) {
        const eye = findCamera(layerState._viewer)?.pose()?.position ?? null;
        const drawnPos = trackedDot?.drawn
          ? trackedDot.item.pos
          : _pointPosition(trackedNorad);
        const distM = eye && drawnPos ? distance(eye, drawnPos) : Infinity;
        if (distM <= TRACKED_ORBIT_SMOOTH_M) {
          smoothRings ??= new Set();
          smoothRings.add(trackedNorad);
        }
        const t =
          distM <= TRACKED_ORBIT_FADE_NEAR_M
            ? 0
            : distM >= TRACKED_ORBIT_FADE_FAR_M
              ? 1
              : (distM - TRACKED_ORBIT_FADE_NEAR_M) /
                (TRACKED_ORBIT_FADE_FAR_M - TRACKED_ORBIT_FADE_NEAR_M);
        const eased = t * t * (3 - 2 * t);
        const closeAlpha =
          ORBIT_CLOSE_ALPHA_FLOOR + (1 - ORBIT_CLOSE_ALPHA_FLOOR) * eased;
        _setOrbitPathAlpha(trackedNorad, closeAlpha, 'station');
      }
      if (smoothRings) {
        const ringDate = new Date(
          trackedDot?.drawn && Number.isFinite(trackedDot.atMs)
            ? trackedDot.atMs
            : layerState.now(),
        );
        _updateOrbitPathRotations(ringDate, smoothRings);
      }
    }
  }

  /** Focus alpha for satellite points, inside the existing shared preRender tick. */

  // The focus pass projects every dot in one call, into buffers kept between
  // passes, so a pass over thousands of dots allocates nothing per dot.
  let focusSource = new Float64Array(0);
  let focusScreen = new Float32Array(0);
  const focusOrder = [];
  const focusScreenXY = { x: 0, y: 0 };
  function _syncSpotlight() {
    if (layerState._enabled === false) {
      clearSpotlightLayerCount('satellites');
      return;
    }
    const targeted = layerMatchesSpotlightTarget('satellites');
    if (targeted) beginSpotlightReconcile('satellites');
    const trackedId = layerState._trackedNorad;
    const checkClassVisible =
      typeof parts.controls?._classVisible === 'function'
        ? parts.controls._classVisible
        : null;
    for (const noradId of layerState._points.keys()) {
      const point = layerState._points.get(noradId);
      const isTracked = noradId === trackedId;
      const cockpitHidden = Boolean(
        layerState._cockpitHiddenPoints?.has(noradId),
      );
      const classVisible =
        isTracked || !checkClassVisible || checkClassVisible(noradId);
      if (!classVisible) {
        if (point._spotlightHighlighted) {
          point._spotlightHighlighted = false;
          _applyPointAlpha(noradId, point);
        }
        if (!cockpitHidden) _setPointShown(noradId, false);
        continue;
      }
      const satRecord = _spotlightRecord(noradId, point.pos);
      if (targeted) spotlightVisit('satellites', noradId, satRecord);
      const hidden =
        !isTracked && isSpotlightHidden('satellites', noradId, satRecord);
      if (!isTracked && !cockpitHidden) _setPointShown(noradId, !hidden);
      const highlighted =
        !hidden &&
        !isTracked &&
        isSpotlightHighlighted('satellites', noradId, satRecord);
      const sibling =
        !hidden && !highlighted && _isConstellationSibling(noradId);
      if (
        Boolean(point._spotlightHighlighted) !== highlighted ||
        Boolean(point._constellationHighlighted) !== sibling
      ) {
        point._spotlightHighlighted = highlighted;
        point._constellationHighlighted = sibling;
        _applyPointAlpha(noradId, point);
      }
    }
    if (targeted) endSpotlightReconcile('satellites');
    else clearSpotlightLayerCount('satellites');
    spotlightPositionsDirty = false;
    parts.labels?._syncIssOverlay?.();
    _flushPoints();
  }

  /**
   * Whether a dot is spotlight-highlighted. Asked only when no focus pass is
   * needed otherwise; forEach, not for...of, whose iterator results are
   * garbage a frame.
   */
  function _anyPointHighlighted() {
    let any = false;
    layerState._points.forEach((point) => {
      if (point?._spotlightHighlighted) any = true;
    });
    return any;
  }

  function _updatePointFocus(nowMs) {
    if (spotlightPositionsDirty && layerMatchesSpotlightTarget('satellites')) {
      _syncSpotlight();
    }
    const target = getFocusTarget();
    if (
      !layerState._params.showPoints ||
      (!focusPassIsNeeded(target, layerState._activeFocusCount, 'satellites') &&
        !_anyPointHighlighted())
    ) {
      paceFading = false;
      return;
    }
    if (nowMs - layerState._lastFocusUpdate < 80) return;
    layerState._lastFocusUpdate = nowMs;
    const query = findQuery(layerState._viewer);
    const eye = findCamera(layerState._viewer)?.pose()?.position;
    if (!query || !eye) return;
    const count = layerState._points.size;
    if (focusSource.length < count * 3) {
      focusSource = new Float64Array(count * 3);
      focusScreen = new Float32Array(count * 2);
    }
    focusOrder.length = 0;
    layerState._points.forEach((point) => {
      const pos = point?.pos;
      const i = focusOrder.length * 3;
      focusSource[i] = pos ? pos.x : NaN;
      focusSource[i + 1] = pos ? pos.y : NaN;
      focusSource[i + 2] = pos ? pos.z : NaN;
      focusOrder.push(pos);
    });
    query.projectMany(
      focusSource.subarray(0, focusOrder.length * 3),
      focusScreen,
    );
    // The pass asks in the points' own order, skipping some: a cursor finds
    // each asked position in one sweep.
    let cursor = 0;
    const result = applySatellitePointFocusDeemphasis({
      points: layerState._points,
      trackedId: layerState._trackedNorad,
      target,
      previousActiveCount: layerState._activeFocusCount,
      nowMs,
      screenPositionFor: (position) => {
        while (cursor < focusOrder.length && focusOrder[cursor] !== position)
          cursor++;
        if (cursor >= focusOrder.length) {
          cursor = 0;
          return query.project(position);
        }
        const x = focusScreen[cursor * 2];
        const y = focusScreen[cursor * 2 + 1];
        if (Number.isNaN(x) || Number.isNaN(y)) return null;
        focusScreenXY.x = x;
        focusScreenXY.y = y;
        return focusScreenXY;
      },
      cameraDistanceFor: (position) => distance(eye, position),
      baseColorFor: (noradId) =>
        parts.controls._pointStyleFor(
          noradId,
          layerState._catalog.get(noradId)?.group,
        ).color,
    });
    layerState._activeFocusCount = result.activeCount;
    paceFading = Boolean(result.transitioning);
  }

  /**
   * Apply the gated satellite-point focus pass through the production color path.
   * @param {object} input
   * @param {Map<number, object>} input.points Point items by NORAD id; a
   *   written colour is sent to the set with the frame's other changes.
   * @returns {{writes:number,transitioning:boolean,activeCount:number,ran:boolean}}
   */

  function applySatellitePointFocusDeemphasis({
    points,
    trackedId,
    target,
    previousActiveCount = 0,
    nowMs,
    screenPositionFor,
    cameraDistanceFor,
    baseColorFor,
    params,
  }) {
    let anyPreviouslyHighlighted = false;
    for (const point of points?.values?.() || []) {
      if (point?._spotlightHighlighted) {
        anyPreviouslyHighlighted = true;
        break;
      }
    }
    if (
      !focusPassIsNeeded(target, previousActiveCount, 'satellites') &&
      !anyPreviouslyHighlighted
    ) {
      return { writes: 0, transitioning: false, activeCount: 0, ran: false };
    }
    let writes = 0;
    let transitioning = false;
    let activeCount = 0;
    for (const [noradId, point] of points || []) {
      if (noradId === trackedId || !point?.pos) continue;
      // Its colour first: the catalog read behind it would end the record.
      const base = baseColorFor(noradId);
      const satRecord = _spotlightRecord(noradId, point.pos);
      const cameraDistance = cameraDistanceFor(point.pos);
      const distanceScale = nearFarScalarValueAtDistance(
        point.scaleByDistance,
        cameraDistance,
      );
      const basePx = point._basePixelSize ?? point.pixelSize ?? 5;
      const halfExtentPx = basePx * distanceScale * 0.5;
      const focus = advanceSpriteFocus(point, {
        // Hidden points still release toward identity, preventing stale dim
        // alpha if a catalog/presentation toggle later makes them visible.
        screenPosition:
          point.show === false ? null : screenPositionFor(point.pos),
        cameraDistance,
        nowMs,
        target,
        params,
        spriteHalfWidthPx: halfExtentPx,
        spriteHalfHeightPx: halfExtentPx,
        layerId: 'satellites',
        entityId: String(noradId),
        record: satRecord,
      });
      transitioning ||= focus.transitioning;
      if (focus.active) activeCount += 1;
      point._baseColor = base;
      point._basePixelSize = basePx;
      point._focusAlpha = focus.factor;
      const activeGnss = layerState._constellationHighlight ?? null;
      const highlighted = isSpotlightHighlighted(
        'satellites',
        noradId,
        satRecord,
      );
      const sibling = !highlighted && Boolean(point._constellationHighlighted);
      const gnssDimmed =
        activeGnss !== null &&
        !highlighted &&
        !sibling &&
        noradId !== trackedId;
      const highlightFlipped =
        Boolean(point._spotlightHighlighted) !== highlighted;
      point._spotlightHighlighted = highlighted;
      const effectiveBase = highlighted
        ? SPOTLIGHT_MATCH_RGBA
        : sibling
          ? GNSS_SIBLING_COLOR_RGBA
          : base;
      const nextPx = highlighted
        ? basePx * SPOTLIGHT_MATCH_SCALE_FACTOR
        : sibling
          ? basePx * GNSS_SIBLING_SCALE_FACTOR
          : basePx;
      const effectiveFocus = sibling
        ? Math.max(focus.factor, GNSS_SIBLING_FOCUS_FLOOR)
        : gnssDimmed
          ? Math.min(focus.factor, GNSS_NON_SIBLING_DIM_ALPHA)
          : focus.factor;
      const alpha =
        effectiveBase[3] *
        effectiveFocus *
        (point._stationAlphaFactor ?? 1) *
        (point._spriteAlphaFactor ?? 1);
      const baseOutline = point._baseOutline ?? point.outlineColor;
      const baseOutlineWidth =
        point._baseOutlineWidth ?? point.outlineWidth ?? 0;
      const nextOutlineWidth = sibling
        ? Math.max(baseOutlineWidth, GNSS_SIBLING_OUTLINE_WIDTH)
        : baseOutlineWidth;
      if (
        highlightFlipped ||
        point.pixelSize !== nextPx ||
        point.outlineWidth !== nextOutlineWidth ||
        focusAlphaNeedsWrite(point.color?.[3], alpha, params)
      ) {
        // Point stays continuously present at the non-zero emphasis floor; its
        // own alpha yields around the tracked target, independent of draw order.
        point.pixelSize = nextPx;
        point.color = withAlpha(effectiveBase, alpha);
        point.outlineWidth = nextOutlineWidth;
        const fadeFactor =
          (point._stationAlphaFactor ?? 1) * (point._spriteAlphaFactor ?? 1);
        const outlineFade = gnssDimmed
          ? fadeFactor * GNSS_NON_SIBLING_DIM_ALPHA
          : fadeFactor;
        const outlineBase = sibling ? GNSS_SIBLING_OUTLINE_RGBA : baseOutline;
        if (outlineBase) {
          point.outlineColor =
            outlineFade === 1
              ? outlineBase
              : withAlpha(outlineBase, (outlineBase[3] ?? 1) * outlineFade);
        }
        if (points === layerState._points) _markDirty(noradId);
        writes += 1;
      }
    }
    return { writes, transitioning, activeCount, ran: true };
  }
  function _isPointSpotlightHighlighted(noradId) {
    return Boolean(layerState._points.get(noradId)?._spotlightHighlighted);
  }

  return {
    orbitFrameModelMatrix,
    _rendererPositions,
    _drawnFrameNumber,
    _attach,
    _attachTo,
    _detach,
    _hasPointCollection,
    _pointsShown,
    _isPointSpotlightHighlighted,
    _setPointsShown,
    _setOrbitPathsShown,
    _setOrbitPathShown,
    _setOrbitPathAlpha,
    _setPointShown,
    _setPointAlpha,
    _pointSpriteAlpha,
    _pointFocusAlpha,
    _setPointStyle,
    _setConstellationHighlight,
    _propagateCoreChunk,
    _setTrackedDotShown,
    _trackedDrawnPosition,
    _setTrackedDotRing,
    _trackedDotState,
    _setPointDisplayRange,
    _pointDisplayRange,
    _setTrackedDotDisplayRange,
    _trackedDotDisplayRange,
    _setPointAlphaFactor,
    _setTrackedDotAlphaFactor,
    _clearOrbitPaths,
    _addPoint,
    _movePoint,
    _removePoint,
    _clearPoints,
    _pointPosition,
    _pointPositionInto,
    _pointDrawnSizeAt,
    _hidePoint,
    _restorePoint,
    _addTrackedEntity,
    _removeTrackedEntity,
    _publishTrackedFocus,
    _hitIsTracked,
    _hitPointId,
    _showOrbitPath,
    _updateOrbitPathRotations,
    _hideOrbitPath,
    _reckonPoints,
    _preRenderTick,
    _startPace,
    _stopPace,
    _updatePointFocus,
    _syncSpotlight,
    applySatellitePointFocusDeemphasis,
    _flushPoints,
  };
}
