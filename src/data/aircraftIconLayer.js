import {
  COAST_FLOOR_CEILING_M,
  COAST_FLOOR_LIFT_M,
  COURSE_HOLD_SPEED_MPS,
  courseSlewCapDps,
  RECOVER_MIN_M,
  RECOVER_SNAP_M,
  recoveryMs,
} from './motionModel.js';
import { straightSegment } from './fixCurve.js';
import { isStationClass } from './aircraftClass.js';
import {
  norm180,
  distance,
  distanceSquared,
  clone,
  copyInto,
  toDegrees,
  vec,
  Vec3,
} from '../geo/vector.js';
import { fromRadians, toCartographicRadians } from '../geo/ellipsoid.js';
import { horizonFrom, liftedForHorizonInto } from '../geo/horizon.js';
import { setDrawnPoint } from '../geo/viewFrame.js';
import { createIconBook } from '../render/motion/iconBook.js';
import {
  MotionClock,
  motionCourse,
  motionPosition,
} from '../render/motion/iconMotion.js';
import {
  drawOf,
  findCamera,
  findQuery,
  rendererOf,
} from '../render/rendererOf.js';
import { nearImageSwitchPx } from './iconAtlas.js';
import {
  aircraftIcon,
  FLEET_ICON_PX,
  TRACKED_ICON_PX,
} from './aircraftIcons.js';
import { cockpitContactDotImage } from './cockpitContactDot.js';
import { spriteFrame, spriteFrameCount } from './spriteFrames.js';
import { enginesTurn } from './modelPartDrivers.js';
import {
  aircraftViewQuadDiameterM,
  aircraftViewRef,
  HELICOPTER_VIEW,
  registerAircraftViews,
} from './aircraftViews.js';
import {
  cssMetersPerPixel,
  iconDrawnPx,
  VIEW_GLYPH_FADE_MIN_PX,
} from './iconTrueSize.js';
import { aircraftRecedeSpec } from './aircraftRecession.js';
import { recedeFactors, recedeFrame } from '../render/recession.js';
import { TIMELINE_UNSEEN_MS } from '../time/timelineFixes.js';
import { fleetColor } from './fleetModelDraw.js';
import * as ownPlaced from '../layers/flights/placed.js';
import { fnv1a } from './fnv1a.js';
import { isEmergency } from './aircraftEmergency.js';
import {
  SPOTLIGHT_MATCH_RGBA,
  SPOTLIGHT_MATCH_SCALE_FACTOR,
  beginSpotlightReconcile,
  endSpotlightReconcile,
  getSpotlightRevision,
  isSpotlightHidden,
  isSpotlightHighlighted,
  layerMatchesSpotlightTarget,
  spotlightVisit,
} from './spotlight.js';

/** Raster size of the cockpit contact pip (cockpitContactDot.js draws 16 px). */
const COCKPIT_DOT_PX = 16;
/** The lifted point a horizon test judges, rewritten per contact per frame. */
const _horizonScratch = new Vec3();
/** A contact icon's size before its scale, CSS px. */
const FLEET_ICON_SIZE_PX = 20;
/**
 * A contact icon's size, and the pick proxy of one drawn from views: frozen
 * values every item shares, so a row's look is seen as written at a glance.
 */
const FLEET_ICON_SIZE = Object.freeze([FLEET_ICON_SIZE_PX, FLEET_ICON_SIZE_PX]);
const FLEET_PICK_PROXY = Object.freeze({ size: FLEET_ICON_SIZE });
/** Fleet glyphs' scale by camera distance: 3× close in, 0.5× at globe range. */
const NORMAL_SCALE_BY_DISTANCE = Object.freeze({
  near: 1000,
  nearValue: 3.0,
  far: 8000000,
  farValue: 0.5,
});
/**
 * Class-proportional symbolic distance curves used when the renderer supports
 * `iconTrueSize`. Larger airframes read bigger than small aircraft and airport
 * service vehicles, while staying small enough that perspective true
 * size overtakes cleanly before the 3D handoff.
 */
const classScaleCurve = (nearValue) =>
  Object.freeze({ near: 1000, nearValue, far: 8000000, farValue: 0.5 });
const CLASS_SCALE_BY_DISTANCE = Object.freeze({
  quadjet: classScaleCurve(2.0),
  widebody: classScaleCurve(1.95),
  airliner: classScaleCurve(1.7),
  turboprop: classScaleCurve(1.55),
  bizjet: classScaleCurve(1.4),
  uav: classScaleCurve(1.4),
  fastjet: classScaleCurve(1.4),
  glider: classScaleCurve(1.35),
  helicopter: classScaleCurve(1.35),
  light: classScaleCurve(1.25),
  vehicle: classScaleCurve(0.9),
  station: classScaleCurve(1.05),
});
/** The fleet's scale at globe range unless a layer gives its own. */
const DEFAULT_FAR_SCALE = 0.5;

/**
 * The fleet's distance curves with their far end at `farScale`.
 * @param {number} farScale
 */
function fleetScaleCurves(farScale) {
  const withFar = (curve) => Object.freeze({ ...curve, farValue: farScale });
  return {
    normal: withFar(NORMAL_SCALE_BY_DISTANCE),
    byClass: Object.freeze(
      Object.fromEntries(
        Object.entries(CLASS_SCALE_BY_DISTANCE).map(([kind, curve]) => [
          kind,
          withFar(curve),
        ]),
      ),
    ),
  };
}

const COCKPIT_SCALE_BY_DISTANCE = Object.freeze({
  near: 1000,
  nearValue: 1.15,
  far: 8000000,
  farValue: 0.65,
});

/** Whether an RGBA tuple is effectively pure white (matching untinted PBR models). */
function isWhiteRgb(color) {
  return (
    Array.isArray(color) &&
    color[0] > 0.95 &&
    color[1] > 0.95 &&
    color[2] > 0.95
  );
}

let cockpitDot = null;
/**
 * The cockpit pip as an SVG of its own 16 px size around its PNG, so the
 * draw port rasterises it at 16 px (as the icon set did) rather than at its
 * few-pixel drawn size.
 */
function cockpitDotImage() {
  if (cockpitDot) return cockpitDot;
  const png = cockpitContactDotImage();
  const px = COCKPIT_DOT_PX;
  cockpitDot = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${px} ${px}"><image width="${px}" height="${px}" href="${png}"/></svg>`,
  )}`;
  return cockpitDot;
}

/** Whether two plain values are the same, nested ones included. */
function same(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) if (!same(a[key], b[key])) return false;
  return true;
}

/**
 * An aircraft layer's contact icons as it last drew them, over one icon
 * draw set: each contact's icon item by its id, until when its motion holds
 * (`render/motion/iconBook`), read back where it is drawn now. Writes go to
 * the draw set together once the current task ends, so restyling and
 * replanning a contact in one pass writes its item once.
 * @param {import('../render/contract/draw').DrawSet<object>|null} [drawSet]
 *   Where the icons are drawn; none keeps them only here (tests).
 * @param {{capabilities?: ReadonlySet<string>|null}} [options]
 */
export function createContactIcons(drawSet = null, { capabilities } = {}) {
  const book = createIconBook(null, { capabilities });
  const pending = new Map();
  const removed = new Set();
  // Ids not drawn whatever their item says: following the clock, the time
  // drawn is before the contact was there (`setUnseen`), altitude thinning
  // hid it to preserve visual clarity and frame budget (`setThinned`), or an
  // active spotlight in isolate/exclude mode suppressed it (`setSpotlightHidden`).
  const unseen = new Set();
  const thinned = new Set();
  const spotlightHidden = new Set();
  /** The item as the draw set takes it: hidden while unseen, thinned, or spotlight-hidden. */
  const drawnItem = (item) =>
    (unseen.has(item.id) ||
      thinned.has(item.id) ||
      spotlightHidden.has(item.id)) &&
    item.show !== false
      ? { ...item, show: false }
      : item;
  // The ids the draw set holds.
  const sent = new Set();
  let queued = false;
  let disposed = false;
  let shown = true;

  function flush() {
    queued = false;
    if (!drawSet || disposed) return;
    if (pending.size) {
      const items = [...pending.values()];
      pending.clear();
      // A write the set refuses throws here; what it holds stays as it was.
      drawSet.upsert(items);
      for (const item of items) sent.add(item.id);
    }
    if (removed.size) {
      const ids = [...removed];
      removed.clear();
      for (const id of ids) sent.delete(id);
      drawSet.remove(ids);
    }
  }

  function schedule() {
    if (!drawSet || queued || disposed) return;
    queued = true;
    queueMicrotask(flush);
  }

  const icons = {
    /** The draw set's id, or null. */
    setId: drawSet?.id ?? null,
    get count() {
      return book.size;
    },
    get show() {
      return drawSet ? drawSet.show : shown;
    },
    set show(value) {
      if (drawSet) drawSet.show = value;
      else shown = value;
    },
    has: (id) => book.has(id),
    /** The drawn ids, in the order first drawn. */
    ids: () => book.ids(),
    /** The drawn ids as one kept array, for per-frame readers (`iconBook.idList`). */
    idList: () => book.idList(),
    item: (id) => book.item(id),
    /**
     * Until when (epoch ms on the display clock) an id's motion holds:
     * Infinity when planned to hold, -Infinity while never planned.
     */
    expires: (id) => book.expiresAt(id),
    /** The non-thinned ids whose motion ran out by `t`, to plan afresh. */
    due: (t) => book.dueIterable(t, thinned),
    /** Where an id is drawn at `t` (into `result` when given), or null. */
    position: (id, t, result) => book.position(id, t, result),
    /** `position` at a kept clock's time (`iconBook.positionAt`). */
    positionAt: (id, clock, result) => book.positionAt(id, clock, result),
    course: (id, t) => book.course(id, t),
    shown: (id) =>
      book.item(id)?.show !== false &&
      !unseen.has(id) &&
      !thinned.has(id) &&
      !spotlightHidden.has(id),
    focus: (id) => book.focus(id),
    alpha: (id) => book.item(id)?.alpha ?? 1,
    scale: (id) => book.item(id)?.scale ?? 1,
    /** Draw an item as given (see `iconBook.put`). */
    put(item, options) {
      book.put(item, options);
      removed.delete(item.id);
      pending.set(item.id, drawnItem(item));
      schedule();
    },
    /**
     * Change some of an id's item; nothing is written when it already is
     * so (and `expiresAt`, when given, is what it has).
     * @returns {boolean} Whether anything was written.
     */
    update(id, patch, options = {}) {
      const item = book.item(id);
      if (!item) return false;
      let changed =
        options.expiresAt !== undefined &&
        options.expiresAt !== book.expiresAt(id);
      if (!changed)
        for (const key of Object.keys(patch))
          if (!same(item[key], patch[key])) {
            changed = true;
            break;
          }
      if (!changed) return false;
      icons.put({ ...item, ...patch }, options);
      return true;
    },
    setShown: (id, value) => icons.update(id, { show: value !== false }),
    /**
     * Keep an id from being drawn (true) whatever its item's `show` says, or
     * draw it as its item says again (false).
     */
    setUnseen(id, value) {
      const item = book.item(id);
      if (!item || unseen.has(id) === Boolean(value)) return;
      if (value) unseen.add(id);
      else unseen.delete(id);
      pending.set(id, drawnItem(item));
      schedule();
    },
    /** Whether an id is kept from being drawn (`setUnseen`). */
    unseen: (id) => unseen.has(id),
    /**
     * Hide (true) or restore (false) an id under altitude/density thinning
     * without disturbing its `show` (model handoff / tracking) or `unseen`
     * (timeline) flags. Returns true when membership flipped.
     */
    setThinned(id, value) {
      const item = book.item(id);
      const next = Boolean(value);
      if (!item || thinned.has(id) === next) return false;
      if (next) thinned.add(id);
      else thinned.delete(id);
      pending.set(id, drawnItem(item));
      schedule();
      return true;
    },
    /** Whether an id is currently hidden by altitude thinning. */
    thinned: (id) => thinned.has(id),
    /**
     * Hide (true) or restore (false) an id under an active spotlight in
     * `isolate` or `exclude` mode without disturbing `show`, `unseen`, or
     * `thinned`. Returns true when membership flipped.
     */
    setSpotlightHidden(id, value) {
      const item = book.item(id);
      const next = Boolean(value);
      if (!item || spotlightHidden.has(id) === next) return false;
      if (next) spotlightHidden.add(id);
      else spotlightHidden.delete(id);
      pending.set(id, drawnItem(item));
      schedule();
      return true;
    },
    /** Whether an id is currently hidden by an active spotlight (`isolate`/`exclude`). */
    spotlightHidden: (id) => spotlightHidden.has(id),
    /** Whether any id is currently hidden by an active spotlight. */
    hasSpotlightHidden: () => spotlightHidden.size > 0,
    setFocus: (id, factor) => icons.update(id, { focus: factor }),
    remove(id) {
      if (!book.has(id)) return;
      book.remove(id);
      unseen.delete(id);
      thinned.delete(id);
      spotlightHidden.delete(id);
      pending.delete(id);
      if (sent.has(id)) {
        removed.add(id);
        schedule();
      }
    },
    clear() {
      book.dispose();
      unseen.clear();
      thinned.clear();
      spotlightHidden.clear();
      pending.clear();
      removed.clear();
      sent.clear();
      if (drawSet && !disposed) drawSet.clear();
    },
    /** Write what is waiting now. */
    flush,
    dispose() {
      book.dispose();
      unseen.clear();
      thinned.clear();
      spotlightHidden.clear();
      pending.clear();
      removed.clear();
      sent.clear();
      disposed = true;
      drawSet?.dispose();
    },
  };
  return icons;
}

/** How far ahead (ms) a coast's ground is read each time it is planned. */
export const COAST_FLOOR_LOOKAHEAD_MS = 10_000;
/** How far apart (ms) the ground under a coast is read, and how long each
 *  piece of a coast the ground lifts runs. */
export const COAST_FLOOR_STEP_MS = 1_000;

/**
 * How far the ground lifts an icon at `position`: metres to raise it to
 * COAST_FLOOR_LIFT_M over the ground (0 or less: none), or null where the
 * ground is not known.
 */
function floorLift(position, cachedGroundFloor) {
  const carto = toCartographicRadians(position);
  if (!carto) return null;
  const ground = cachedGroundFloor(toDegrees(carto.lat), toDegrees(carto.lon));
  if (!Number.isFinite(ground)) return null;
  return ground + COAST_FLOOR_LIFT_M - carto.height;
}

/** `position` raised by `lift` metres (a copy). */
function raised(position, lift) {
  if (!(lift > 0)) return clone(position);
  const carto = toCartographicRadians(position);
  return fromRadians(carto.lon, carto.lat, carto.height + lift);
}

// Where a coast is read along its arc, then raised into a point of its own
// (`raised`): written in place, never kept.
const coastAt = vec();
const coastNext = vec();

/**
 * A coast arc kept above the ground, as the CPU dead reckoning keeps it
 * (`floorCoastedPosition`): past its fix an icon never draws lower than
 * COAST_FLOOR_LIFT_M over the ground the layer's floor cache knows. The
 * renderer cannot read that ground, so the coast is planned in pieces from
 * the ground read along it:
 * - clear of the ground for the lookahead, the arc as it is, planned again
 *   when the lookahead runs out (or never, with the ground known to the
 *   coast's end);
 * - meeting the ground further on, the arc until a step before it;
 * - where the ground lifts it within a step, a piece of the same arc from
 *   where it is drawn now, lifted, climbing to where the ground puts it a
 *   step on;
 * - with the coast over, held where it stopped, lifted.
 * Before its fix (a warm-up), an arc runs as it is until the fix.
 * @param {object} arc The coast's `arc` motion segment.
 * @param {number} t The display instant, epoch ms on the set's motion clock.
 * @param {(latDeg: number, lonDeg: number) => number|null} cachedGroundFloor
 * @returns {{motion?: object, pos?: object, course?: number, expiresAt: number}|null}
 *   A replacement motion where the ground lifts the icon, and until when the
 *   plan holds; null when the ground never matters to this arc.
 */
export function floorCoastArc(arc, t, cachedGroundFloor) {
  if (!(arc.maxDtS > 0) || typeof cachedGroundFloor !== 'function') return null;
  const fixCarto = toCartographicRadians(arc.fix);
  // A coast from above the ceiling that does not descend never meets the
  // ground: a level coast only rises off the ellipsoid.
  if (
    fixCarto &&
    fixCarto.height > COAST_FLOOR_CEILING_M &&
    !((arc.climbMps ?? 0) < 0)
  )
    return null;
  const end = arc.t0 + arc.maxDtS * 1000;
  if (t >= end) {
    // The coast is over: it holds where it stopped.
    const stopped = motionPosition(arc, null, end, coastAt);
    const lift = floorLift(stopped, cachedGroundFloor);
    if (lift === null) return { expiresAt: t + COAST_FLOOR_LOOKAHEAD_MS };
    if (!(lift > 0)) return { expiresAt: Infinity };
    const courseDeg = motionCourse(arc, undefined, end);
    return {
      motion: { kind: 'hold', courseDeg },
      pos: raised(stopped, lift),
      course: courseDeg,
      expiresAt: Infinity,
    };
  }
  const start = Math.max(t, arc.t0);
  const horizon = Math.min(end, start + COAST_FLOOR_LOOKAHEAD_MS);
  let unknown = false;
  let belowAt = null;
  for (let at = start; ; at = Math.min(at + COAST_FLOOR_STEP_MS, horizon)) {
    const lift = floorLift(
      motionPosition(arc, null, at, coastAt),
      cachedGroundFloor,
    );
    if (lift === null) unknown = true;
    else if (lift > 0) {
      belowAt = at;
      break;
    }
    if (at >= horizon) break;
  }
  if (belowAt === null)
    return {
      expiresAt:
        horizon < end || unknown ? start + COAST_FLOOR_LOOKAHEAD_MS : Infinity,
    };
  // A warm-up runs to its fix as it is; the coast is read again from there.
  if (t < arc.t0)
    return { expiresAt: Math.max(arc.t0, belowAt - COAST_FLOOR_STEP_MS) };
  if (belowAt - COAST_FLOOR_STEP_MS > t)
    return { expiresAt: belowAt - COAST_FLOOR_STEP_MS };
  // The ground lifts it within a step: a piece from here to a step on.
  const next = Math.min(t + COAST_FLOOR_STEP_MS, end);
  const here = motionPosition(arc, null, t, coastAt);
  const there = motionPosition(arc, null, next, coastNext);
  const from = raised(here, floorLift(here, cachedGroundFloor) ?? 0);
  const to = raised(there, floorLift(there, cachedGroundFloor) ?? 0);
  const seconds = (next - t) / 1000;
  const climbMps =
    seconds > 0
      ? (toCartographicRadians(to).height -
          toCartographicRadians(from).height) /
        seconds
      : 0;
  const courseDeg = motionCourse(arc, undefined, t);
  return {
    motion: {
      kind: 'arc',
      fix: from,
      t0: t,
      minDtS: 0,
      // On to the coast's end, should the next piece come late.
      maxDtS: (end - t) / 1000,
      speedMps: arc.speedMps,
      trackDeg: courseDeg,
      turnRateDps: arc.turnRateDps,
      climbMps,
    },
    pos: from,
    course: courseDeg,
    expiresAt: next,
  };
}

let instances = 0;

/** A plan that ran out longer ago than this (ms) is not eased away from. */
const RECOVER_STALE_PLAN_MS = 1_000;

/** How far ahead (ms) a placed contact's segment runs before it is asked
 *  again, in view and near the eye. */
const PLACED_PLAN_MS = 1000;
/** The same out of view, or farther than PLACED_NEAR_M from the eye: off
 *  screen a contact's path is not seen, and that far a straight segment
 *  over this long (half as long again at most, as spread) is well under a
 *  pixel off it. Asking for each contact every second would rewrite the
 *  whole fleet every second. */
const PLACED_FAR_PLAN_MS = 4000;
/** Nearer the eye than this (m), a placed contact in view is planned every
 *  PLACED_PLAN_MS. */
const PLACED_NEAR_M = 300_000;

/**
 * Each contact's plans run between 1/2 and 3/2 of their length, by its id,
 * so the fleet's plans run out spread over the passes, not together in one
 * (contacts first planned in the same pass would otherwise stay in step).
 */
export function placedPlanSpread(id) {
  return 0.5 + (fnv1a(id) % 1024) / 1024;
}

/**
 * An aircraft layer's contacts as one icon draw set: each item's motion
 * segment mirrors the layer's dead reckoning for the delayed display time,
 * so the renderer moves every untracked contact between polls with no
 * per-frame CPU pass. The layer keeps what it drew in `state._icons`
 * (`createContactIcons`) and reads positions, courses, focus and expiry back
 * from there.
 *
 * The layer's state supplies `_icons`, `_iconFocusActive`,
 * `_positionHistory`, `_displayCourse`, `_groundSnap`, `_models`,
 * `_trackedIcao`, `_viewer`, `_cockpitContactMode`, `_cockpitNearContacts`
 * and `records` (`data`, `missingPolls`, `forget`). `parts.motion` supplies
 * `_motionRegime`, `_displayTimeAt` and `_fixEpochMs`; `parts.rendering`
 * the icon kind, scale, colours, and `_releaseModel`.
 *
 * @param {object} options
 * @param {object} options.state The layer's mutable state.
 * @param {object} options.services The layer's services: `focus`, and an
 *   optional `placement` (a host placement read through `placeAircraftAt`).
 * @param {object} options.parts The layer's parts (`motion`, `rendering`).
 * @param {string} options.layerId Pick and focus owner id.
 * @param {{currentMs: number, step: (nowMs: number) => number}} options.displayDelay
 *   How far behind real time contacts draw (`data/displayDelay`), stepped
 *   once a frame; the renderer's motion clock follows it.
 * @param {() => boolean} [options.followsClock] True while the layer follows
 *   the world clock: contacts draw at the world's time (`state.now()`, the
 *   scene's time) with no delay.
 * @param {number} [options.staleAlpha] A contact's alpha after a missed update,
 *   or while its record's `positionUnconfirmed` is set.
 * @param {number} options.courseMaxDps The fleet's course slew cap.
 * @param {number} options.cockpitContactSizePx Cockpit far-contact pip size.
 * @param {(icao24: string) => boolean} [options.holdsPlan] True while something
 *   else writes this row's segment (it is not planned).
 * @param {(icao24: string) => void} [options.beforeSettle] Runs before a row is
 *   planned afresh.
 * @param {(icao24: string) => void} [options.afterSettle] Runs after it.
 * @param {(icao24: string) => void} [options.onForget] Drops the layer's own
 *   per-contact state when a contact goes.
 * @param {(url: string) => string} [options.resolveAsset] The layer's asset
 *   URL resolver, for the aircraft view sheet's image.
 * @param {object} [options.placed] Where the layer's aircraft are placed: the
 *   module whose functions this set calls (layers/flights/placed.js's, by
 *   default), for a caller that keeps its own placement state.
 */
export function createAircraftIcons({
  state,
  services,
  parts,
  layerId,
  displayDelay,
  followsClock = () => false,
  staleAlpha = 0.45,
  courseMaxDps,
  cockpitContactSizePx,
  holdsPlan = () => false,
  beforeSettle = () => {},
  afterSettle = () => {},
  onForget = () => {},
  resolveAsset = (url) => url,
  farScale = DEFAULT_FAR_SCALE,
  heightShrink = null,
  fleetAlpha = null,
  placed = ownPlaced,
}) {
  const { forgetPlacedAircraft, placeAircraftAt } = placed;
  const { focusPassIsNeeded } = services.focus;
  const resolveFarScale = () => {
    const v = typeof farScale === 'function' ? farScale() : farScale;
    return Number.isFinite(v) && v > 0 ? v : DEFAULT_FAR_SCALE;
  };
  const resolveFleetAlpha = () => {
    if (fleetAlpha == null) return 1;
    const v = typeof fleetAlpha === 'function' ? fleetAlpha() : fleetAlpha;
    return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1;
  };
  let activeFarScale = resolveFarScale();
  let activeFleetAlpha = resolveFleetAlpha();
  let scaleCurves = fleetScaleCurves(activeFarScale);
  const placement = services.placement ?? null;
  // A live contact's placed position at a wall time, or null.
  const placeAt = placement
    ? (icao24, wallMs, info, history, out) =>
        placeAircraftAt(
          placement,
          icao24,
          wallMs,
          info,
          history,
          out,
          services.groundFloor?.cachedGroundFloor,
        )
    : null;
  /** The focus pass's scratch position. */
  const focusPosition = { x: 0, y: 0, z: 0 };
  /** Where a row is drawn and where its new motion has it, to tell whether
   *  it eases between them: copied where kept. */
  const drawnScratch = vec();
  const nextScratch = vec();
  const easeScratch = vec();
  // The near-image switch the rows were last written with (CSS px).
  let switchPx = nearImageSwitchPx(1);
  /** Whether the renderer draws icons along their course from the aircraft
   *  view sheet (`aircraftViews.js`), set when the draw set is made. */
  let views = false;
  /** Whether the renderer supports smooth-max true-size handoffs (`iconTrueSize`). */
  let trueSize = false;
  /**
   * Airborne helicopters drawn as their glyph, whose rotor turns, and
   * moving contacts drawn from frames of their own model's views: the
   * subject whose frames they step through, the frame each was last drawn
   * at, and the frame it was last judged at (`_turnRotors`), so one out of
   * view is judged again only once its frame has stepped on.
   * @type {Map<string, {subject: object, drawn: number, checked: number}>}
   */
  const rotors = new Map();
  /** When a rotor in view was last given a new frame (wall ms). */
  let rotorDrawnAtMs = -Infinity;
  /** The fastest frame rate of those given a new frame then. */
  let rotorDrawnFps = 0;

  /** The delayed instant (epoch ms) every untracked contact is drawn at. */
  const _displayMs = (wallMs) =>
    followsClock()
      ? state.now()
      : (wallMs ?? Date.now()) - displayDelay.currentMs;
  const drawnClock = new MotionClock();
  // An icon is drawn behind real time and moves on from its last report.
  setDrawnPoint(layerId, (record, id, out, wallMs) => {
    const icons = state._icons;
    const icao24 = record?.icao24 ?? id;
    // A row not planned yet stands at the origin.
    if (!icons?.has(icao24) || icons.expires(icao24) === -Infinity)
      return false;
    drawnClock.t = _displayMs(wallMs);
    return icons.positionAt(icao24, drawnClock, out) !== null;
  });
  /** The live draw set, whether its motion clock is the scene's, and the
   *  delay its live clock was last given. */
  let liveSet = null;
  let sceneClock = false;
  let sentDelayMs = NaN;
  // The `recede` the set was last sent.
  let sentRecede = null;
  // The tuning `sentRecede` was made from: with a height shrink, the set's
  // recede is the tuning with it added.
  let recedeBase = null;
  let recedeShrink = null;

  /** The aircraft tuning as this set recedes by, its height shrink added. */
  function _recedeSpec() {
    const base = aircraftRecedeSpec();
    const shrink =
      typeof heightShrink === 'function' ? heightShrink() : heightShrink;
    if (!shrink) return base;
    if (base !== recedeBase || shrink !== recedeShrink || !sentRecede) {
      recedeBase = base;
      recedeShrink = shrink;
      return Object.freeze({ ...base, ...shrink });
    }
    return sentRecede;
  }
  /**
   * From when (display ms) each planned row's motion holds: a row whose
   * motion starts after the time drawn is planned again when the time moves
   * back before it (`_replanExpired`).
   */
  const planFrom = new Map();
  /** When each placed contact's running ease ends (epoch ms): a new answer
   *  while it runs eases on from where it is drawn instead of cutting it. */
  const easeEnds = new Map();
  /** The display time the rows were last checked against. */
  let replannedAt = -Infinity;

  /**
   * The time the icons move at, on the live clock: the render governor's
   * last update frame, so they move on those only, as the fleet's own work
   * does, while the map draws every frame.
   */
  const updateFrameTime = services.render?.updateFrameTime
    ? () => services.render.updateFrameTime(layerId)
    : null;
  /** The motion clock for whether the layer follows the world clock. */
  const motionClock = (scene) =>
    scene
      ? { kind: 'scene' }
      : // The layer's pace asks for the frames its moving rows need.
        {
          kind: 'live',
          delayMs: displayDelay.currentMs,
          frames: 'owner',
          ...(updateFrameTime ? { at: updateFrameTime } : {}),
        };

  /**
   * Once a frame: move the display delay on, and put the set's motion on
   * the scene's clock (the world's time) while the layer follows the world
   * clock, on the delayed live clock otherwise, with the delay as it is now.
   */
  function _syncMotionClock() {
    const scene = followsClock();
    if (!scene) displayDelay.step(Date.now());
    if (!liveSet) return;
    if (
      scene === sceneClock &&
      (scene || sentDelayMs === displayDelay.currentMs)
    )
      return;
    sceneClock = scene;
    sentDelayMs = scene ? NaN : displayDelay.currentMs;
    liveSet.setOptions({ motionClock: motionClock(scene) });
  }

  /** The set recedes by the aircraft tuning: sent again when it changes. */
  function _syncRecede() {
    if (!liveSet) return;
    const recede = _recedeSpec();
    if (recede === sentRecede) return;
    sentRecede = recede;
    liveSet.setOptions({ recede });
  }

  /** Whether a contact is exempt from flight subordination alpha dimming. */
  function _isSubordinationExempt(icao24, info) {
    if (
      icao24 === state._trackedIcao ||
      icao24 === state._pendingTrackingRestoreIcao ||
      icao24 === state._cockpitSubjectId ||
      state._models?.has(icao24) ||
      state._focusEvidenceIds?.has(icao24)
    )
      return true;
    const focus = services?.focus?.getFocusTarget?.();
    if (focus?.ownerLayer === layerId && focus.id === icao24) return true;
    if (
      isEmergency(info?.emergency) ||
      info?.squawk === '7500' ||
      info?.squawk === '7600' ||
      info?.squawk === '7700'
    )
      return true;
    if (services?.militaryRegistry?.isMilitaryIcao?.(icao24)) return true;
    if (isSpotlightHighlighted(layerId, icao24, info)) return true;
    return false;
  }

  /** Effective icon alpha for one contact, applying subordination unless exempt. */
  function _iconAlpha(icao24, info) {
    const stale = Boolean(
      state.records.missingPolls.get(icao24) || info?.positionUnconfirmed,
    );
    const sub =
      fleetAlpha == null ||
      state._cockpitContactMode ||
      _isSubordinationExempt(icao24, info)
        ? 1
        : activeFleetAlpha;
    return stale ? Math.max(0.2, staleAlpha * sub) : sub;
  }

  /**
   * Re-apply alpha to all live fleet icons when the quantised subordination
   * factor changes. Single comparison on steady frames.
   */
  function _syncFleetAlpha() {
    const next = resolveFleetAlpha();
    if (next === activeFleetAlpha) return false;
    activeFleetAlpha = next;
    const icons = state._icons;
    if (!icons || state._cockpitContactMode) return true;
    const data = state.records?.data;
    for (const id of icons.idList()) {
      icons.update(id, { alpha: _iconAlpha(id, data?.get(id)) });
    }
    return true;
  }

  /**
   * Re-apply `scaleByDistance` curves to all live fleet icons when a dynamic
   * `farScale` tuning hook changes. Single comparison on steady frames.
   */
  function _syncFarScale() {
    const next = resolveFarScale();
    if (next === activeFarScale) return false;
    activeFarScale = next;
    scaleCurves = fleetScaleCurves(activeFarScale);
    const icons = state._icons;
    if (!icons || state._cockpitContactMode) return true;
    const data = state.records?.data;
    const rendering = parts.rendering;
    for (const id of icons.idList()) {
      const info = data?.get(id);
      const kind = rendering._iconKind(id, info?.klass);
      const curve = trueSize
        ? (scaleCurves.byClass[kind] ?? scaleCurves.normal)
        : scaleCurves.normal;
      icons.update(id, { scaleByDistance: curve });
    }
    return true;
  }

  /**
   * Create the draw set for one layer lifetime, drawn over depth, culled at
   * the horizon and receding toward the limb on the delayed live clock,
   * stacked by the sprite order.
   * @returns {string} The set's id.
   */
  function _createIcons(viewer) {
    recedeBase = null;
    recedeShrink = null;
    sentRecede = null;
    sentRecede = _recedeSpec();
    const set = drawOf(viewer).icons({
      id: `${layerId}-icons:${++instances}`,
      horizonCull: true,
      recede: sentRecede,
      motionClock: motionClock(followsClock()),
      drawOrder: services.sprites?.spriteDrawOrder?.(layerId) ?? 0,
    });
    // Columns of no rows put the set's host in the scene now, rather than
    // with its first contact.
    set.setColumns?.({ ids: [] });
    liveSet = set;
    sceneClock = followsClock();
    sentDelayMs = sceneClock ? NaN : displayDelay.currentMs;
    switchPx = _imageSwitchPx(viewer);
    const capabilities = rendererOf(viewer)?.capabilities ?? null;
    views = registerAircraftViews(drawOf(viewer), capabilities, resolveAsset);
    // The sheets contacts' own models draw from, at the URLs they give.
    if (views)
      for (const { id, sheet } of parts.rendering._ownViewSheets?.() ?? [])
        drawOf(viewer).views(id, sheet);
    trueSize = capabilities?.has?.('iconTrueSize') === true;
    state._icons = createContactIcons(set, { capabilities });
    return set.id;
  }

  /** Drop every contact's icon and what was planned for it; the set stays. */
  function _clearIcons() {
    state._icons?.clear();
    rotors.clear();
    spotlightHighlighted.clear();
    planFrom.clear();
    easeEnds.clear();
    placedPlans.clear();
    replannedAt = -Infinity;
  }

  /** Let the draw set go (the layer is destroyed). */
  function _disposeIcons() {
    state._icons?.dispose();
    state._icons = null;
    liveSet = null;
    views = false;
    trueSize = false;
    _clearIcons();
  }

  /** The near-image switch in CSS px for the scene's pixel ratio. */
  function _imageSwitchPx(viewer = state._viewer) {
    return nearImageSwitchPx(
      rendererOf(viewer)?.quality?.get?.()?.pixelRatio ?? 1,
    );
  }

  /** Rewrite every row's image switch when the scene's pixel ratio moved. */
  function _syncImageSwitch() {
    const next = _imageSwitchPx();
    if (next === switchPx || !state._icons) return;
    switchPx = next;
    for (const id of state._icons.ids()) _applyIconPresentation(id);
  }

  /** Where a contact is drawn right now (into `result`), or null. */
  function _iconPosition(icao24, result) {
    return state._icons?.position(icao24, _displayMs(), result) ?? null;
  }

  /** The nose direction a contact is drawn with right now. */
  function _iconCourse(icao24) {
    return state._icons?.course(icao24, _displayMs()) ?? null;
  }

  /** Whether the layer draws this contact's icon (not tracked, not model-owned). */
  function _iconShown(icao24) {
    const icons = state._icons;
    return Boolean(icons?.has(icao24) && icons.shown(icao24));
  }

  /** Show or hide a contact's icon. */
  function _setIconShown(icao24, shown) {
    state._icons?.setShown(icao24, shown);
  }

  /** The ellipsoid's horizon from the eye, or null with no placed camera. */
  function _occluder() {
    const pose = state._viewer ? findCamera(state._viewer)?.pose() : null;
    return pose?.position ? horizonFrom(pose.position) : null;
  }

  /**
   * Whether an icon drawn at `position` clears the camera's horizon, judged
   * as the draw port's horizon cull judges it (lifted to the cull height
   * when drawn below it). No camera, no horizon.
   */
  function _aboveHorizon(position, occluder) {
    return (
      !occluder ||
      occluder.isPointVisible(liftedForHorizonInto(position, _horizonScratch))
    );
  }

  /**
   * Write the motion the layer's dead reckoning would follow from now on:
   * interpolation between the bracketing fixes, the warm-up arc back from the
   * oldest fix, or the coast arc past the newest. The displayed nose glides
   * from where it is onto the new course at the fleet's slew cap; a hovering
   * contact keeps its nose. The item expires when the regime would change.
   * Following the clock, a contact not there yet at the time drawn
   * (`regime.unseen`) is not drawn until its warm-up begins.
   * @param {string} icao24
   * @param {{fromCourseDeg?: number|null, rewound?: boolean,
   *   handover?: boolean, shownAgain?: boolean}} [options]
   *   `fromCourseDeg`: nose to glide from when the row's own motion is not
   *   what was on screen (tracking handoff). `rewound`: the time drawn moved
   *   back before the row's motion; it is drawn where it was then, with no
   *   easing from where it is drawn now. `handover`: the clock came back to
   *   live and this is the contact's first live fix: it eases from where it
   *   is drawn onto its live path, however its last plan ran out.
   *   `shownAgain`: thinning has just shown the row again, its plan run out
   *   while it was hidden (the layer's own motion takes no notice; a host's
   *   planner may start it where it is now).
   */
  function _planIcon(
    icao24,
    { fromCourseDeg, rewound = false, handover = false } = {},
  ) {
    const icons = state._icons;
    if (!icons?.has(icao24) || holdsPlan(icao24)) return;
    const history = state._positionHistory.get(icao24);
    if (!history?.length) return;
    const info = state.records.data.get(icao24);
    const t = _displayMs();
    const renderTime = parts.motion._displayTimeAt(t);
    const fixMs = parts.motion._fixEpochMs;
    const shownCourse =
      fromCourseDeg ??
      (icons.expires(icao24) === -Infinity ? null : icons.course(icao24, t));

    // A host-supplied placement decides where a live contact is drawn; with
    // none, or no answer for this contact, the layer's own motion below does.
    if (_planPlaced(icao24, info, history, t, handover)) return;

    const regime = parts.motion._motionRegime(history, info, renderTime);
    if (regime.unseen) {
      // Held at its first fix, not drawn, until its warm-up begins.
      const course = regime.heading;
      icons.setUnseen(icao24, true);
      icons.update(
        icao24,
        {
          pos: clone(regime.fix.position),
          course,
          motion: { kind: 'hold', courseDeg: course },
          courseGlide: undefined,
        },
        { expiresAt: fixMs(regime.fix) - TIMELINE_UNSEEN_MS },
      );
      // Planned again at a move back past the snapshots loaded, where it is
      // held, not hidden (`knowsAt`), until the snapshot for it lands.
      planFrom.set(icao24, Infinity);
      return;
    }
    icons.setUnseen(icao24, false);
    let speed;
    let motion;
    let pos;
    let course;
    let expiresAt = Infinity;
    // From when the motion holds: before it, the time drawn has moved back.
    let validFrom = t;
    if (regime.kind === 'between' && regime.piece) {
      // Along the curve between the two reports, a piece at a time.
      const segment = regime.piece.segment;
      speed = segment.speedMps;
      motion = { ...segment, fix: clone(segment.fix) };
      pos = clone(segment.fix);
      course = motionCourse(motion, undefined, t);
      expiresAt = regime.piece.t1;
      validFrom = regime.piece.t0;
    } else if (regime.kind === 'between') {
      const { a, b, span, trackFrom, trackTo, chordCourse } = regime;
      speed = regime.speed;
      const blend = chordCourse == null ? 0 : regime.blend;
      pos = clone(b.position);
      if (span > 0) {
        course = trackFrom + blend * norm180((chordCourse ?? 0) - trackFrom);
        motion = {
          kind: 'lerp',
          from: clone(a.position),
          to: pos,
          t0: fixMs(a),
          t1: fixMs(b),
          course0Deg: course,
          courseSlopeDeg: norm180(trackTo - trackFrom) * (1 - blend),
        };
      } else {
        course = trackTo + blend * norm180((chordCourse ?? 0) - trackTo);
        motion = { kind: 'hold', courseDeg: course };
      }
      expiresAt = fixMs(b);
      validFrom = fixMs(a);
    } else {
      const { fix, heading } = regime;
      speed = regime.speed;
      const t0 = fixMs(fix);
      // A warm-up runs back to its start (a contact following the clock on
      // its own fixes is unseen before that); a coast holds from its fix.
      validFrom =
        regime.maxDt === 0 && t0 > t
          ? history[0].timeline === true
            ? t0 - TIMELINE_UNSEEN_MS
            : -Infinity
          : t0;
      pos = clone(fix.position);
      course = heading;
      motion =
        speed === 0
          ? { kind: 'hold', courseDeg: heading }
          : {
              kind: 'arc',
              fix: pos,
              t0,
              minDtS: regime.minDt,
              maxDtS: regime.maxDt,
              speedMps: speed,
              trackDeg: heading,
              turnRateDps: regime.turnRateDps,
            };
      // A warm-up's arc ends at its fix, still ahead; a coast's runs to its
      // limit, and a report that holds stays put until the next one.
      if (regime.maxDt === 0 && t0 > t) expiresAt = t0;
      // Past its fix a coast never goes below the ground.
      if (motion.kind === 'arc') {
        const floored = floorCoastArc(
          motion,
          t,
          services.groundFloor?.cachedGroundFloor,
        );
        if (floored) {
          if (floored.motion) {
            motion = floored.motion;
            pos = floored.pos;
            course = floored.course;
            validFrom = t;
          }
          expiresAt = Math.min(expiresAt, floored.expiresAt);
        }
      }
    }
    // A new report that puts a moving contact somewhere else than it is
    // drawn now (it was coasting past its newest report): it eases from
    // where it is onto the new path instead of jumping, unless that is
    // farther than a jump would be anyway.
    // Only a row on screen whose plan is still running (a hidden row, or one
    // whose motion ran out long ago, is simply drawn where it is now).
    if (
      fromCourseDeg == null &&
      !rewound &&
      icons.shown(icao24) &&
      (handover || icons.expires(icao24) > t - RECOVER_STALE_PLAN_MS)
    ) {
      const prev = icons.item(icao24);
      const drawn = motionPosition(prev.motion, prev.pos, t, drawnScratch);
      const next = motionPosition(motion, pos, t, nextScratch);
      const errorM = distance(drawn, next);
      if (
        errorM > RECOVER_MIN_M &&
        errorM < RECOVER_SNAP_M &&
        speed >= COURSE_HOLD_SPEED_MPS &&
        !same(prev.motion, motion)
      ) {
        const end = t + recoveryMs(errorM, speed);
        // Where the new path has it by then, past this plan if need be.
        const target = parts.motion._deadReckon(
          icao24,
          vec(),
          parts.motion._displayTimeAt(end),
        );
        motion = straightSegment(clone(drawn), t, end, target ?? clone(next));
        pos = clone(drawn);
        course = motionCourse(motion, undefined, t);
        expiresAt = end;
        validFrom = t;
      }
    }
    // Below hover speed the nose holds what is on screen (or, for a new row,
    // where this motion starts); above it, it glides on at the slew cap.
    const hold = speed < COURSE_HOLD_SPEED_MPS;
    let courseGlide;
    if (hold || shownCourse != null) {
      const rateDps = hold ? 0 : courseSlewCapDps(speed, courseMaxDps);
      const prev = icons.item(icao24);
      // The same motion at the same rate: the glide under way goes on, as
      // one started now from the course on screen would.
      courseGlide =
        fromCourseDeg == null &&
        prev?.courseGlide?.rateDps === rateDps &&
        same(prev.motion, motion)
          ? prev.courseGlide
          : {
              fromCourseDeg: shownCourse ?? motionCourse(motion, course, t),
              t0: t,
              rateDps,
            };
    }
    icons.update(icao24, { pos, course, motion, courseGlide }, { expiresAt });
    planFrom.set(icao24, validFrom);
  }

  /** Each placed contact's last placed plan or ease: when it ends (display
   *  ms), the wall time that stands for, and where it ends. */
  const placedPlans = new Map();

  /** The camera, while the fleet pass re-plans the rows that ran out:
   *  `{eye, inView(position)}` (null: every plan is a near one). */
  let planView = null;

  /** How long a placed contact at `position` is planned for (ms). */
  function _placedPlanMs(icao24, position) {
    const near =
      !planView ||
      (distanceSquared(planView.eye, position) <
        PLACED_NEAR_M * PLACED_NEAR_M &&
        planView.inView(position));
    return (
      (near ? PLACED_PLAN_MS : PLACED_FAR_PLAN_MS) * placedPlanSpread(icao24)
    );
  }

  /**
   * Whether a new report moved where a placed contact's last placed plan
   * ends: the placement asked again for that plan's end (the same wall time)
   * puts it more than a recovery's least from where the plan ends. Only
   * while that plan is still the row's (its end unchanged).
   */
  function _placementMoved(icao24, info, history) {
    const plan = placedPlans.get(icao24);
    if (!plan || state._icons.expires(icao24) !== plan.expiresAt) return false;
    const now = vec();
    if (!placeAt(icao24, plan.wallMs, info, history, now)) return false;
    return distance(now, plan.at) > RECOVER_MIN_M;
  }

  /**
   * Plan a live contact a host-supplied placement places: from where it
   * places it at `t` (display ms, the live clock's delayed time) to where it
   * places it a plan's length on (`_placedPlanMs`), asked again when that
   * runs out. Display time is wall time less the display delay, so the
   * placement is asked at the wall times the segment's ends stand for.
   * @returns {boolean} False when there is no placement, the layer follows
   *   the world clock, or it has no answer for this contact.
   */
  function _planPlaced(icao24, info, history, t, handover = false) {
    if (!placeAt || followsClock()) return false;
    const leadMs = displayDelay.currentMs;
    const from = vec();
    const start = placeAt(icao24, t + leadMs, info, history, from);
    if (!start) return false;
    const { courseDeg: course } = start;
    // Back at live, while an ease runs, or when a new report moved where its
    // last placed plan has it, it eases on from where it is drawn: a
    // correction is never drawn as a jump. Its first placed plan draws it
    // where it is placed.
    const easing = easeEnds.get(icao24) > t;
    const moved =
      !handover && !easing && _placementMoved(icao24, info, history);
    if (
      (handover || easing || moved) &&
      _easePlaced(icao24, info, history, t, from, start)
    )
      return true;
    easeEnds.delete(icao24);
    const t1 = t + _placedPlanMs(icao24, from);
    const to = vec();
    const end = placeAt(icao24, t1 + leadMs, info, history, to);
    // Shown and going on from its last placed plan, nothing moved, it starts
    // where that is drawn: the pass came a little after it ended, or the
    // display delay moved since it was asked, and either is taken up over
    // this plan, never drawn as a step. It still ends where it is placed. (A
    // hidden row, or one with no end to go to, is drawn where it is placed.)
    const last = placedPlans.get(icao24);
    if (
      end &&
      !moved &&
      last &&
      state._icons.expires(icao24) === last.expiresAt &&
      state._icons.shown(icao24)
    ) {
      const prev = state._icons.item(icao24);
      const drawn =
        prev && motionPosition(prev.motion, prev.pos, t, drawnScratch);
      if (drawn && distance(drawn, from) < RECOVER_SNAP_M)
        copyInto(drawn, from);
    }
    const motion = end
      ? {
          kind: 'lerp',
          from,
          to,
          t0: t,
          t1,
          course0Deg: course,
          courseSlopeDeg: norm180(end.courseDeg - course),
        }
      : { kind: 'hold', courseDeg: course };
    state._icons.setUnseen(icao24, false);
    state._icons.update(
      icao24,
      { pos: clone(from), course, motion, courseGlide: undefined },
      { expiresAt: t1 },
    );
    planFrom.set(icao24, t);
    if (end)
      placedPlans.set(icao24, {
        expiresAt: t1,
        wallMs: t1 + leadMs,
        at: clone(to),
      });
    else placedPlans.delete(icao24);
    return true;
  }

  /**
   * Back at live, a placed contact still on screen eases from where it is
   * drawn onto where it is placed, as the layer's own motion recovers (and a
   * new answer while that ease runs eases on from where it is then): along
   * the straight line to where the placement has it when the ease ends, nose
   * along that line, unless it is nearer than a recovery or farther than a
   * jump would be.
   * @returns {boolean} Whether the contact was planned to ease.
   */
  function _easePlaced(icao24, info, history, t, placed, start) {
    const icons = state._icons;
    if (!icons.shown(icao24)) return false;
    const prev = icons.item(icao24);
    const drawn = motionPosition(prev.motion, prev.pos, t, easeScratch);
    const errorM = distance(drawn, placed);
    if (!(errorM > RECOVER_MIN_M && errorM < RECOVER_SNAP_M)) return false;
    const speed = start.speedMps ?? info?.velocity ?? 0;
    const end = t + recoveryMs(errorM, speed);
    const target = vec();
    if (!placeAt(icao24, end + displayDelay.currentMs, info, history, target))
      return false;
    const motion = straightSegment(clone(drawn), t, end, target);
    const course = motionCourse(motion, undefined, t);
    icons.setUnseen(icao24, false);
    icons.update(
      icao24,
      { pos: clone(drawn), course, motion, courseGlide: undefined },
      { expiresAt: end },
    );
    planFrom.set(icao24, t);
    easeEnds.set(icao24, end);
    placedPlans.set(icao24, {
      expiresAt: end,
      wallMs: end + displayDelay.currentMs,
      at: clone(target),
    });
    return true;
  }

  /**
   * Re-plan every row whose regime ended by `t` (epoch ms), and, following
   * the clock, every row whose motion starts after `t` once the time drawn
   * moved back (a seek, or the clock run backward): it is drawn where it was
   * then, as it is when the time moves on.
   */
  function _replanExpired(t, view = null) {
    planView = view;
    try {
      if (followsClock() && t < replannedAt) {
        // An unseen row (planned from Infinity) is planned again only past
        // the snapshots loaded, where it is held instead (`knowsAt`):
        // within them it stays unseen however far back the time moves.
        const unknown = state.timeline?.knowsAt?.(t) === false;
        for (const [icao24, from] of planFrom)
          if (from > t && (unknown || from !== Infinity))
            _planIcon(icao24, { rewound: true });
      }
      replannedAt = t;
      for (const icao24 of state._icons.due(t)) {
        if (state._icons.thinned(icao24)) continue;
        _planIcon(icao24);
      }
    } finally {
      planView = null;
    }
  }

  /**
   * Reconcile spotlight visibility (`isolate` / `exclude`), highlight styling
   * (`spotlight` mode mint tint + subtle scale lift), and live match counts
   * for this aircraft layer. Throttled to 500 ms unless the spotlight revision
   * changed, keeping tracked/cockpit contacts exempt from hiding & tinting.
   */
  let _lastSpotlightRev = -1;
  let _lastSpotlightReconcileMs = -Infinity;
  let _spotlightIconsDirty = false;
  const spotlightHighlighted = new Set();
  function _syncSpotlightHidden(nowMs = Date.now()) {
    const icons = state._icons;
    if (!icons || typeof icons.setSpotlightHidden !== 'function') return;
    const rev = getSpotlightRevision();
    const targeted = layerMatchesSpotlightTarget(layerId);
    if (!targeted) {
      if (icons.hasSpotlightHidden?.()) {
        for (const id of icons.ids()) icons.setSpotlightHidden(id, false);
      }
      if (spotlightHighlighted.size > 0) {
        const toRestore = Array.from(spotlightHighlighted);
        spotlightHighlighted.clear();
        for (let i = 0; i < toRestore.length; i += 1) {
          _applyIconPresentation(toRestore[i]);
        }
      }
      _lastSpotlightRev = rev;
      _lastSpotlightReconcileMs = nowMs;
      _spotlightIconsDirty = false;
      return;
    }
    if (
      !_spotlightIconsDirty &&
      rev === _lastSpotlightRev &&
      nowMs - _lastSpotlightReconcileMs < 500
    ) {
      return;
    }
    _lastSpotlightRev = rev;
    _lastSpotlightReconcileMs = nowMs;
    _spotlightIconsDirty = false;

    const trackedId = state._trackedIcao;
    const pendingId = state._pendingTrackingRestoreIcao;
    const cockpitId = state._cockpitSubjectId;
    const records = state.records?.data;

    beginSpotlightReconcile(layerId);
    for (const id of icons.ids()) {
      const record = records?.get(id) ?? null;
      spotlightVisit(layerId, id, record);
      const exempt = id === trackedId || id === pendingId || id === cockpitId;
      const hidden = !exempt && isSpotlightHidden(layerId, id, record);
      icons.setSpotlightHidden(id, hidden);
      const highlighted =
        !exempt &&
        !isEmergency(record?.emergency) &&
        isSpotlightHighlighted(layerId, id, record);
      if (highlighted !== spotlightHighlighted.has(id)) {
        if (highlighted) spotlightHighlighted.add(id);
        else spotlightHighlighted.delete(id);
        _applyIconPresentation(id);
      }
    }
    endSpotlightReconcile(layerId);
  }

  /**
   * Advance focus de-emphasis for every drawn row (and every row a fleet model
   * draws for, whose alpha reads it), only while a focus target exists or some
   * row is still relaxing back to full emphasis. Each row whose emphasis moved
   * is written as its item. The pass covers the whole fleet, so a row at full
   * emphasis is projected only if it may reach the target on screen.
   */
  function _focusIcons(t, nowMs, target) {
    if (!focusPassIsNeeded(target, state._iconFocusActive, layerId)) return;
    const spotlightOn = focusPassIsNeeded(null, 0, layerId);
    const {
      advanceSpriteFocus,
      forgetSpriteFocus,
      focusAlphaNeedsWrite,
      focusTargetMayReach,
      nearFarScalarValueAtDistance,
      spriteFocusAtRest,
    } = services.focus;
    const icons = state._icons;
    const viewer = state._viewer;
    const query = viewer ? findQuery(viewer) : null;
    const camera = viewer ? findCamera(viewer) : null;
    const pose = camera?.pose() ?? null;
    const eye = pose?.position ?? null;
    const projection = camera?.matrices?.().projection;
    const canvas = rendererOf(viewer)?.canvas;
    const viewportHeight = Number(canvas?.clientHeight) || 0;
    const viewportWidth = Number(canvas?.clientWidth) || 0;
    // Whether a row away from the target can be left out by its place on screen
    // worked out from the pose: not under a spotlight, which dims rows anywhere,
    // nor where the projection is off-centre or orthographic.
    const placeable =
      !spotlightOn &&
      projection?.[8] === 0 &&
      projection[9] === 0 &&
      projection[11] === -1 &&
      eye != null &&
      pose.direction != null &&
      pose.right != null &&
      pose.up != null &&
      pose.fovy > 0 &&
      viewportHeight > 0 &&
      viewportWidth > 0;
    let active = 0;
    let fading = 0;
    for (const id of icons.ids()) {
      if (!icons.shown(id) && !state._models.has(id)) {
        // A thinned icon dimmed, or starting to dim, stays active while a
        // target is selected; once deselected it is back at full emphasis.
        if (
          icons.thinned(id) &&
          !target &&
          !spotlightOn &&
          (icons.focus(id) < 1 || !spriteFocusAtRest(icons.item(id)?.meta))
        ) {
          forgetSpriteFocus?.(icons.item(id)?.meta);
          if (icons.focus(id) < 1) icons.setFocus(id, 1);
        }
        continue;
      }
      const item = icons.item(id);
      const current = item.focus ?? 1;
      const atRest = current === 1 && spriteFocusAtRest(item.meta);
      // Nothing tracked, no spotlight, and nothing pending: stays at full emphasis.
      if (!target && !spotlightOn && atRest) continue;
      const position = icons.position(id, t, focusPosition);
      const mpp = cssMetersPerPixel(pose, position, viewportHeight);
      // Behind the eye it is not on screen, and stays at full emphasis too.
      if (atRest && placeable && !(mpp > 0)) continue;
      const cameraDistance = eye ? distance(eye, position) : Number.NaN;
      const distanceScale = nearFarScalarValueAtDistance(
        item.scaleByDistance,
        cameraDistance,
      );
      const factor = (item.scale ?? 1) * distanceScale;
      let widthPx = item.size[0] * factor;
      let heightPx = item.size[1] * factor;
      if (item.trueSizeM > 0 && mpp > 0) {
        widthPx = iconDrawnPx(widthPx, item.trueSizeM, mpp);
        heightPx = iconDrawnPx(heightPx, item.trueSizeM, mpp);
      }
      if (atRest && placeable) {
        const { right, up } = pose;
        const dx = position.x - eye.x;
        const dy = position.y - eye.y;
        const dz = position.z - eye.z;
        const x =
          viewportWidth / 2 +
          (dx * right.x + dy * right.y + dz * right.z) / mpp;
        const y =
          viewportHeight / 2 - (dx * up.x + dy * up.y + dz * up.z) / mpp;
        if (!focusTargetMayReach(target, x, y, widthPx * 0.5, heightPx * 0.5))
          continue;
      }
      const focus = advanceSpriteFocus(item.meta, {
        screenPosition: query?.project(position) ?? null,
        cameraDistance,
        nowMs,
        target,
        spriteHalfWidthPx: widthPx * 0.5,
        spriteHalfHeightPx: heightPx * 0.5,
        layerId,
        entityId: id,
        record: state.records?.data?.get(id) ?? null,
      });
      if (focus.active || focus.transitioning) active++;
      if (focus.transitioning) fading++;
      // The last step back to full emphasis is written however small: a row
      // left just short of it is never at rest.
      if (
        focusAlphaNeedsWrite(current, focus.factor) ||
        (focus.factor === 1 && current !== 1)
      )
        icons.setFocus(id, focus.factor);
    }
    state._iconFocusActive = active;
    // Rows still fading in or out, for the layer's pace.
    state._iconFocusFading = fading;
  }

  /**
   * How a contact's icon is drawn outside Cockpit: its image (and the sharper
   * one it switches to up close), size, scale and scale by distance. The
   * tracked contact's own icon is drawn with this too, so selecting a contact
   * changes only its alpha. On a renderer with view sheets, a kind with
   * rendered views draws from the aircraft sheet with no near image.
   * Otherwise it draws the flat glyph. A contact with a model of its own
   * that brings views draws them, from its own sheet, where the renderer
   * draws view sheets; else, if it brings an icon (`rendering._ownModelSpec`),
   * that icon, as large as its model is long.
   * @param {string} icao24
   * @param {object} [info] Its record.
   * @param {number} [frame] A helicopter's rotor frame, or the frame of a
   *   contact's own views.
   * @returns {{image: string|{views: string, first: number, fallback: string},
   *   imageLod: {near: string, switchPx: number}|undefined,
   *   size: [number, number], scale: number, scaleByDistance: object}}
   */
  function _fleetLook(
    icao24,
    info = state.records.data.get(icao24),
    frame = _rotorFrameOf(icao24, info, Date.now()),
  ) {
    const rendering = parts.rendering;
    const own = rendering._ownModelSpec?.(info);
    if (views && own?.views) return _ownViewLook(icao24, own, frame);
    if (own?.icon) return _ownLook(icao24, own);
    const kind = rendering._iconKind(icao24, info?.klass);
    const view = views ? aircraftViewRef(kind, frame) : null;
    const trueSizeM = trueSize
      ? aircraftViewQuadDiameterM(kind, rendering._modelSpec?.(info), {
          view: view != null,
        })
      : 0;
    return {
      image: view ?? aircraftIcon(kind, FLEET_ICON_PX, frame),
      imageLod: view
        ? undefined
        : Object.freeze({
            near: aircraftIcon(kind, TRACKED_ICON_PX, frame),
            switchPx,
          }),
      pickProxy: view ? FLEET_PICK_PROXY : undefined,
      size: FLEET_ICON_SIZE,
      scale: rendering._fleetBillboardScale(icao24),
      scaleByDistance: trueSize
        ? (scaleCurves.byClass[kind] ?? scaleCurves.normal)
        : scaleCurves.normal,
      ...(trueSizeM > 0 ? { trueSizeM } : {}),
    };
  }

  /** The look of a contact drawing the icon its own model brings. */
  function _ownLook(icao24, own) {
    return {
      image: own.icon,
      imageLod: undefined,
      pickProxy: undefined,
      size: FLEET_ICON_SIZE,
      scale: parts.rendering._fleetBillboardScale(icao24),
      scaleByDistance: scaleCurves.normal,
      ...(trueSize && own.length > 0 ? { trueSizeM: own.length } : {}),
    };
  }

  /** The look of a contact drawing its own model's views at `frame`. */
  function _ownViewLook(icao24, own, frame) {
    const { refs, still, sizeM } = own.views;
    return {
      image: refs[frame] ?? refs[still],
      imageLod: undefined,
      pickProxy: FLEET_PICK_PROXY,
      size: FLEET_ICON_SIZE,
      scale: parts.rendering._fleetBillboardScale(icao24),
      scaleByDistance: scaleCurves.normal,
      ...(trueSize ? { trueSizeM: sizeM } : {}),
    };
  }

  /**
   * Whether a contact's tinted sprite (e.g. military amber or vehicle orange)
   * should blend smoothly toward white PBR shading as perspective true size
   * takes over before the untinted 3D model appears. Emergency red and IR
   * boost stay untouched because the 3D model wears that tint too.
   */
  function _fleetTintToModel(
    icao24,
    info = state.records.data.get(icao24),
    spriteColor = fleetColor(
      parts.rendering._fleetBillboardColor(icao24, info),
    ),
    trueSizeM = _fleetLook(icao24, info).trueSizeM ?? 0,
  ) {
    if (!trueSize || !(trueSizeM > 0) || state._irBoost) return false;
    if (!Array.isArray(spriteColor) || isWhiteRgb(spriteColor)) return false;
    const modelColor = fleetColor(parts.rendering._modelColor?.(icao24));
    return isWhiteRgb(modelColor);
  }

  /**
   * The subject whose frames a contact steps through (`spriteFrames.js`): a
   * helicopter's rotor, or the views its own model brings where they are
   * drawn; null for every other contact, and one drawing its own icon.
   */
  function _framedSubject(icao24, info) {
    const own = parts.rendering._ownModelSpec?.(info);
    if (own) return views && own.views ? own.views.subject : null;
    return parts.rendering._iconKind(icao24, info?.klass) === 'helicopter'
      ? HELICOPTER_VIEW
      : null;
  }

  /**
   * The frame a contact draws at `nowMs` (`spriteFrames.js`): a helicopter's
   * rotor frame, or the frame of its own model's views, which holds still
   * on the ground unless it taxis; undefined for every other contact.
   */
  function _rotorFrameOf(icao24, info, nowMs) {
    const subject = _framedSubject(icao24, info);
    if (!subject) return undefined;
    return spriteFrame(subject, icao24, nowMs, enginesTurn(_rotorState(info)));
  }

  /** What turns a contact's rotor: whether it is grounded, and its speed (m/s). */
  function _rotorState(info) {
    const speed = info?.velocity ?? info?.speedMps;
    return {
      onGround: info?.onGround === true,
      speedMps: Number.isFinite(speed) ? speed : null,
    };
  }

  /** Scratch state for `_turnRotors` recession sizing (zero per-frame alloc). */
  const _rotorRecedeFrame = { active: false, limbM: 1, strength: 0, shrink: 1 };
  const _rotorRecedeFactors = { scale: 1, alpha: 1, limbRatio: null };

  /**
   * Turn the rotors of the airborne helicopters in view: each one's images
   * are written again only when its rotor frame changed (the helicopter's
   * `frames.fps` in the sheet's manifest, run
   * from the fleet pass). One out of view, below the horizon, or hidden for
   * its 3D model keeps its frame. The tracked one is drawn by the tracked
   * icon, which is given its new images. Standard helicopter icons drawn at
   * or below `VIEW_GLYPH_FADE_MIN_PX` (orbital flat-glyph scale) still step
   * their frames on frames already being drawn, without driving the layer's
   * render pace up to `frames.fps`. With no airborne helicopter drawn this
   * does nothing.
   * @param {number} nowMs Epoch ms the frame is chosen at.
   * @param {number} t The display instant, epoch ms (where icons are drawn).
   * @param {((position: {x: number, y: number, z: number}) => boolean)|null}
   *   [inView] Whether a position is in the camera's view; none: all are.
   */
  function _turnRotors(nowMs, t, inView = null) {
    const icons = state._icons;
    if (!rotors.size || !icons) return;
    let occluder;
    let pose;
    let viewportHeight = 0;
    let recedeSpec;
    let fps = 0;
    const nearFar = services.focus?.nearFarScalarValueAtDistance;
    for (const [id, rotor] of rotors) {
      const frame = spriteFrame(rotor.subject, id, nowMs, true);
      // Drawn at this frame, or already judged at it: nothing to do.
      if (frame === rotor.drawn || frame === rotor.checked) continue;
      rotor.checked = frame;
      const tracked = id === state._trackedIcao;
      if (!icons.has(id) || (!tracked && !icons.shown(id))) continue;
      const position = icons.position(id, t);
      if (!position) continue;
      if (occluder === undefined) occluder = _occluder();
      if (!_aboveHorizon(position, occluder)) continue;
      if (inView && !inView(position)) continue;
      let pacesRotor = tracked || rotor.subject !== HELICOPTER_VIEW;
      if (!pacesRotor) {
        if (pose === undefined) {
          const viewer = state._viewer;
          pose = viewer ? (findCamera(viewer)?.pose() ?? null) : null;
          viewportHeight =
            Number(rendererOf(viewer)?.canvas?.clientHeight) || 0;
          recedeSpec = _recedeSpec();
          if (pose?.position) {
            recedeFrame(pose.height, recedeSpec, _rotorRecedeFrame);
          }
        }
        if (!pose?.position || typeof nearFar !== 'function') {
          pacesRotor = true;
        } else {
          const item = icons.item(id);
          const cameraDistance = distance(pose.position, position);
          const distanceScale = item?.scaleByDistance
            ? nearFar(item.scaleByDistance, cameraDistance)
            : 1;
          const recedeScale =
            item?.recede === false
              ? 1
              : recedeFactors(
                  cameraDistance,
                  _rotorRecedeFrame,
                  recedeSpec,
                  _rotorRecedeFactors,
                ).scale;
          const baseMax = Math.max(
            item?.size?.[0] ?? FLEET_ICON_SIZE_PX,
            item?.size?.[1] ?? FLEET_ICON_SIZE_PX,
          );
          const symPx =
            baseMax * (item?.scale ?? 1) * distanceScale * recedeScale;
          const mpp =
            viewportHeight > 0
              ? cssMetersPerPixel(pose, position, viewportHeight)
              : 0;
          const drawnPx =
            item?.trueSizeM > 0 && mpp > 0
              ? iconDrawnPx(symPx, item.trueSizeM, mpp)
              : symPx;
          pacesRotor = drawnPx > VIEW_GLYPH_FADE_MIN_PX;
        }
      }
      rotor.drawn = frame;
      if (pacesRotor) {
        rotorDrawnAtMs = nowMs;
        fps = Math.max(fps, rotor.subject.frames.fps);
      }
      if (tracked) {
        parts.tracking?._syncTrackedBillboardImage?.();
        continue;
      }
      const { image, imageLod } = _fleetLook(
        id,
        state.records.data.get(id),
        frame,
      );
      icons.update(id, { image, imageLod });
    }
    if (fps > 0) rotorDrawnFps = fps;
  }

  /** Image, size, scale, tint and freshness for one row under the current
   *  normal/cockpit contract. Motion and course stay with `_planIcon`. */
  function _applyIconPresentation(icao24) {
    const icons = state._icons;
    if (!icons?.has(icao24)) return;
    const rendering = parts.rendering;
    const info = state.records.data.get(icao24);
    const tracked = icao24 === state._trackedIcao;
    const exemptFromSpotlight =
      tracked ||
      icao24 === state._pendingTrackingRestoreIcao ||
      icao24 === state._cockpitSubjectId;
    const highlighted =
      !exemptFromSpotlight &&
      !isEmergency(info?.emergency) &&
      isSpotlightHighlighted(layerId, icao24, info);
    if (highlighted) spotlightHighlighted.add(icao24);
    else spotlightHighlighted.delete(icao24);
    // A helicopter's rotor frame, chosen once for its look and its rotor.
    const heliFrame = _rotorFrameOf(icao24, info, Date.now());
    // A ground station's mast stands upright, as does an icon a contact's
    // own model brings (drawn in place of its views, or as their fallback);
    // every other glyph, and every view, turns along its course.
    const own = rendering._ownModelSpec?.(info);
    const upright =
      isStationClass(info?.klass) ||
      Boolean(own?.icon && !(views && own.views));
    const cockpitDot =
      state._cockpitContactMode &&
      !tracked &&
      !state._cockpitNearContacts.has(icao24);
    const look = cockpitDot
      ? {
          image: cockpitDotImage(),
          pickProxy: undefined,
          imageLod: undefined,
          size: [cockpitContactSizePx, cockpitContactSizePx],
          scale: highlighted ? SPOTLIGHT_MATCH_SCALE_FACTOR : 1,
          scaleByDistance: COCKPIT_SCALE_BY_DISTANCE,
          color: highlighted
            ? SPOTLIGHT_MATCH_RGBA
            : fleetColor(rendering._cockpitContactColor(icao24, info)),
          rotationMode: 'screen',
          ...(trueSize ? { trueSizeM: 0, tintToModel: false } : {}),
        }
      : {
          ..._fleetLook(icao24, info, heliFrame),
          color: highlighted
            ? SPOTLIGHT_MATCH_RGBA
            : fleetColor(rendering._fleetBillboardColor(icao24, info)),
          rotationMode: 'course',
        };
    if (!cockpitDot && highlighted) {
      look.scale = (look.scale ?? 1) * SPOTLIGHT_MATCH_SCALE_FACTOR;
    }
    if (!cockpitDot && trueSize) {
      look.trueSizeM = look.trueSizeM ?? 0;
      look.tintToModel = _fleetTintToModel(
        icao24,
        info,
        look.color,
        look.trueSizeM,
      );
    }
    if (!cockpitDot && upright) {
      look.rotationMode = 'screen';
      look.rotation = 0;
    }
    // Faded after a missed update, while position is in doubt, or when
    // subordinated behind static layers (pinned/exempt contacts stay full alpha).
    look.alpha = _iconAlpha(icao24, info);
    icons.update(icao24, look);
    // An airborne helicopter drawn as its glyph turns its rotor, as a
    // moving contact drawn from its own views steps through their frames.
    const frame = cockpitDot ? undefined : heliFrame;
    const subject = frame === undefined ? null : _framedSubject(icao24, info);
    if (spriteFrameCount(subject) < 2 || !enginesTurn(_rotorState(info))) {
      // A tracked helicopter that lands shows the still frame at once.
      if (rotors.delete(icao24) && tracked)
        parts.tracking?._syncTrackedBillboardImage?.();
    } else rotors.set(icao24, { subject, drawn: frame, checked: frame });
  }

  /** Whether any airborne helicopter's rotor turns (`_turnRotors` has work). */
  function _rotorsTurning() {
    return rotors.size > 0;
  }

  /** When a rotor in view was last given a new frame (wall ms), for the pace. */
  function _rotorDrawnAtMs() {
    return rotorDrawnAtMs;
  }

  /** The frames a second of the fastest rotor given a frame then, for the pace. */
  function _rotorDrawnFps() {
    return rotorDrawnFps;
  }

  /** Add a row for a new contact, hidden while it is the tracked one. */
  function _addIcon(icao24) {
    state._icons.put(_baseItem(icao24, icao24 !== state._trackedIcao), {
      expiresAt: -Infinity,
    });
    if (
      layerMatchesSpotlightTarget(layerId) &&
      typeof state._icons.setSpotlightHidden === 'function'
    ) {
      const record = state.records?.data?.get(icao24) ?? null;
      const exempt =
        icao24 === state._trackedIcao ||
        icao24 === state._pendingTrackingRestoreIcao ||
        icao24 === state._cockpitSubjectId;
      if (!exempt && isSpotlightHidden(layerId, icao24, record)) {
        state._icons.setSpotlightHidden(icao24, true);
      }
      _spotlightIconsDirty = true;
    }
    _applyIconPresentation(icao24);
    _settleIcon(icao24);
  }

  /** A new contact's item before it is styled or planned: at the origin. */
  function _baseItem(icao24, show) {
    return baseContactItem(layerId, icao24, show);
  }

  /**
   * Plan a row afresh, with the layer's own settle work on either side, and
   * let a dimmed row relax: one that sat out the focus pass (tracked) may come
   * back dimmed after the pass went idle, so it is counted to run the pass.
   * @param {string} icao24
   * @param {{fromCourseDeg?: number}} [options] The course on screen to glide from.
   */
  function _settleIcon(icao24, options) {
    const icons = state._icons;
    if (!icons?.has(icao24)) return;
    beforeSettle(icao24);
    if (icons.focus(icao24) < 1) state._iconFocusActive += 1;
    _planIcon(icao24, options);
    afterSettle(icao24);
  }

  /** Drop a contact and everything the layer keeps for it. */
  function _forgetContact(icao24) {
    if (state._icons?.has(icao24)) _spotlightIconsDirty = true;
    state._icons?.remove(icao24);
    rotors.delete(icao24);
    spotlightHighlighted.delete(icao24);
    planFrom.delete(icao24);
    easeEnds.delete(icao24);
    placedPlans.delete(icao24);
    parts.rendering._releaseModel(icao24);
    state.records.forget(icao24);
    // The host-supplied placement, if any, forgets it as well.
    forgetPlacedAircraft(services.placement, [icao24]);
    state._positionHistory.delete(icao24);
    state._displayCourse.delete(icao24);
    state._groundSnap.forget(icao24);
    onForget(icao24);
  }

  /** Icon ids, so ray samples never land on an aircraft instead of the ground. */
  function _iconIds() {
    return state._icons?.ids() ?? [];
  }

  return {
    _displayMs,
    _syncMotionClock,
    _syncRecede,
    _createIcons,
    _clearIcons,
    _disposeIcons,
    _syncImageSwitch,
    _iconPosition,
    _iconCourse,
    _iconShown,
    _setIconShown,
    _occluder,
    _aboveHorizon,
    _planIcon,
    _settleIcon,
    _replanExpired,
    _syncSpotlightHidden,
    _focusIcons,
    _applyIconPresentation,
    _fleetLook,
    _fleetTintToModel,
    _turnRotors,
    _rotorsTurning,
    _rotorDrawnAtMs,
    _rotorDrawnFps,
    _addIcon,
    _forgetContact,
    _iconIds,
    _syncFarScale,
    _syncFleetAlpha,
  };
}

/**
 * A contact's icon item before it is styled or planned: held at the origin
 * (as a fresh row of the icon set was), always drawn over depth (receding
 * toward the limb, as its set does), picked as `{layer, id}`. Its image comes with its style
 * (`_applyIconPresentation`), before the item is first written.
 */
function baseContactItem(layerId, icao24, show) {
  return {
    id: icao24,
    pos: { x: 0, y: 0, z: 0 },
    motion: { kind: 'hold', courseDeg: 0 },
    course: 0,
    size: [FLEET_ICON_SIZE_PX, FLEET_ICON_SIZE_PX],
    rotationMode: 'course',
    disableDepthTest: Infinity,
    focus: 1,
    show,
    meta: { layer: layerId, id: icao24 },
  };
}

/**
 * Test seams over an aircraft layer's icon rows, shared by the flights and
 * military `testing` parts.
 * @param {object} state The layer state holding `_icons`.
 * @param {{icons: ReturnType<typeof createAircraftIcons>}} parts Read at call time.
 * @param {string} layerId
 */
export function aircraftIconTestSeams(state, parts, layerId) {
  /** A hold at `position` on course 0, planned to hold. */
  const held = (position) => ({
    pos: clone(position),
    motion: { kind: 'hold', courseDeg: 0 },
    course: 0,
    courseGlide: undefined,
  });

  /** Give a test contact an icon row held at `icon.position`, shown as
   *  `icon.show` says (hidden by default while tracked). */
  function _seedIconForTest(icao24, icon, tracked) {
    state._icons.put(
      {
        ...baseContactItem(layerId, icao24, icon?.show ?? !tracked),
        ...(icon?.position ? held(icon.position) : null),
      },
      { expiresAt: Infinity },
    );
  }

  /** Where a contact's icon is drawn now and whether the layer shows it. */
  function _iconForTest(icao24) {
    const position = parts.icons._iconPosition(icao24);
    return position
      ? {
          position,
          shown: parts.icons._iconShown(icao24),
          course: parts.icons._iconCourse(icao24),
        }
      : null;
  }

  /** Show or hide a contact's icon as a handoff would, or hold it somewhere. */
  function _setIconForTest(icao24, { shown, position } = {}) {
    const icons = state._icons;
    if (!icons?.has(icao24)) return;
    if (shown !== undefined) icons.setShown(icao24, shown);
    if (position) icons.update(icao24, held(position), { expiresAt: Infinity });
  }

  return { _seedIconForTest, _iconForTest, _setIconForTest };
}
