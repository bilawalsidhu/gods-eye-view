import { t } from '../../i18n/index.js';
import {
  NON_VESSEL_STYLES,
  vesselTypeCss,
  vesselOverlayCohortLimit,
  VESSEL_OVERLAY_SOURCE_ID,
  applyVesselOverlayPolicy,
  VESSEL_CARD_FADE_DISTANCE_M,
} from '../../data/vesselLabels.js';
import { fromDegrees, fromDegreesInto } from '../../geo/ellipsoid.js';
import { headingFrame } from '../../data/modelRecord.js';
import {
  horizonFrom,
  liftedForHorizon,
  liftedForHorizonInto,
} from '../../geo/horizon.js';
import {
  copyInto,
  distance,
  distanceSquared,
  toRadians,
  vec,
} from '../../geo/vector.js';
import {
  canvasOf,
  drawOf,
  findCamera,
  findFrame,
  findQuery,
  rendererOf,
} from '../../render/rendererOf.js';
import { poseSignature } from '../../render/camera/poseSignature.js';
import { floorNearEye } from '../flights/recordPolicy.js';
import { createIconBook } from '../../render/motion/iconBook.js';
import { hasRealName, vesselIdFromEntry } from './cards.js';
import {
  VESSEL_LIFT_M,
  STATION_FLOOR_MAX_REFUSALS,
  DEFAULT_AIS_RUNTIME,
  DEFAULT_RENDER_ROWS,
  DEFAULT_ACTIVE_LABELS,
  VISIBILITY_UPDATE_MS,
  FOCUS_UPDATE_MS,
  LABEL_GRID_PX,
  CARD_MIN_SEP_PX,
  followsClock,
} from './policy.js';
import {
  fixesMove,
  greatCircleAt,
  vesselPositionAt,
  vesselSpanAt,
} from './motion.js';
import { TIMELINE_UNSEEN_MS } from '../../time/timelineFixes.js';
import {
  fleetModelDiameterM,
  fleetModelSet,
  loadFleetModelSet,
  vesselModelSpec,
} from '../../data/fleetModels.js';
import { createFleetModelLayer } from '../../data/fleetModelInstances.js';
import { vesselPartState } from '../../data/modelPartDrivers.js';
import {
  nonVesselKind,
  vesselCategory,
  vesselKind,
  vesselShape,
} from '../../data/vesselTypes.js';
import {
  nonVesselSprite,
  VESSEL_SPRITE_HULL_FILL,
  vesselSprite,
} from '../../data/vesselSprites.js';
import {
  registerVesselViews,
  vesselViewQuadDiameterM,
  vesselViewRef,
} from '../../data/vesselViews.js';
import {
  cssMetersPerPixel,
  iconDrawnPx,
  iconNearFarScale,
  sizeOrientedBracket,
  MODEL_HANDOFF_MIN_PREWARM_PX,
  modelHandoffRangeM,
} from '../../data/iconTrueSize.js';
import { cssColor } from '../../render/color.js';

import { KNOT_MPS } from '../../data/units.js';
import {
  PACE_MAX_HZ,
  PACE_MIN_HZ,
  PACE_STEP_PX,
  coalescedIdleDelayMs,
  scheduleCoalescedIdle,
} from '../../renderPace.js';
import {
  computeVesselThinningRank,
  contactThinningHash,
} from '../../data/contactThinning.js';
import {
  SPOTLIGHT_MATCH_RGBA,
  SPOTLIGHT_MATCH_SCALE_FACTOR,
  beginSpotlightReconcile,
  clearSpotlightLayerCount,
  endSpotlightReconcile,
  getSpotlightState,
  hasLayerSpotlight,
  isSpotlightHidden,
  isSpotlightHighlighted,
  isSpotlightMatch,
  layerMatchesSpotlightTarget,
  spotlightVisit,
} from '../../data/spotlight.js';

function haversineKm(aLat, aLon, bLat, bLon) {
  const rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad;
  const dLon = (bLon - aLon) * rad;
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h =
    sinLat * sinLat +
    Math.cos(aLat * rad) * Math.cos(bLat * rad) * sinLon * sinLon;
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function spotlightRegionBbox(region) {
  const polys = [];
  if (region?.geometry?.type === 'Polygon') {
    polys.push(region.geometry.coordinates);
  } else if (region?.geometry?.type === 'MultiPolygon') {
    polys.push(...region.geometry.coordinates);
  } else if (Array.isArray(region?.polygons)) {
    polys.push(...region.polygons);
  }
  if (polys.length > 0) {
    const wrapLon = (x) => ((((x + 180) % 360) + 360) % 360) - 180;
    let west = Infinity;
    let south = Infinity;
    let east = -Infinity;
    let north = -Infinity;
    let prevLon = null;
    for (const poly of polys) {
      const outer = Array.isArray(poly?.[0]) ? poly[0] : [];
      for (const pt of outer) {
        if (!Array.isArray(pt) || pt.length < 2) continue;
        let lon = Number(pt[0]);
        const lat = Number(pt[1]);
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
        if (prevLon !== null) {
          while (lon - prevLon > 180) lon -= 360;
          while (lon - prevLon < -180) lon += 360;
        }
        prevLon = lon;
        if (lon < west) west = lon;
        if (lon > east) east = lon;
        if (lat < south) south = lat;
        if (lat > north) north = lat;
      }
    }
    if ([west, south, east, north].every(Number.isFinite)) {
      if (east - west >= 360) return [-180, south, 180, north];
      return [wrapLon(west), south, wrapLon(east), north];
    }
  }
  if (
    Array.isArray(region?.bbox) &&
    region.bbox.length === 4 &&
    region.bbox.every((n) => Number.isFinite(Number(n)))
  ) {
    return region.bbox.map(Number);
  }
  return null;
}

/**
 * Whether the applied AIS viewport snapshot covers the active Spotlight's
 * spatial region (preventing an undersized or stale prior-viewport snapshot
 * from committing a premature reconciled 0 count to the pill).
 */
function feedCoversActiveSpotlight(feed) {
  const region = getSpotlightState()?.spec?.region;
  if (!region || typeof region !== 'object') return true;
  if (!feed) return false;
  const area = feed.appliedArea;
  // Explicit null means a global AIS snapshot covering every vessel.
  if (area === null) return true;
  if (!area || typeof area !== 'object') return false;
  const regionBbox = spotlightRegionBbox(region);
  const center =
    region.center &&
    Number.isFinite(Number(region.center.lat)) &&
    Number.isFinite(Number(region.center.lon))
      ? { lat: Number(region.center.lat), lon: Number(region.center.lon) }
      : regionBbox
        ? {
            lat: (regionBbox[1] + regionBbox[3]) / 2,
            lon:
              regionBbox[0] <= regionBbox[2]
                ? (regionBbox[0] + regionBbox[2]) / 2
                : (((((regionBbox[0] + regionBbox[2] + 360) / 2 + 180) % 360) +
                    360) %
                    360) -
                  180,
          }
        : null;
  if (!center) return true;
  const needRadiusKm = Number.isFinite(Number(region.radiusKm))
    ? Number(region.radiusKm)
    : Number.isFinite(Number(region.radiusM))
      ? Number(region.radiusM) / 1000
      : 0;
  const useCircle = Boolean(region.center) && needRadiusKm > 0;
  const aLat = Number(area.lat);
  const aLon = Number(area.lon);
  const aRad = Number(area.radiusKm);
  if (
    area.lat !== undefined &&
    area.lon !== undefined &&
    area.radiusKm !== undefined &&
    Number.isFinite(aLat) &&
    Number.isFinite(aLon) &&
    Number.isFinite(aRad) &&
    aRad > 0
  ) {
    if (!useCircle && regionBbox) {
      const [w, s, e, n] = regionBbox;
      return [
        center,
        { lat: s, lon: w },
        { lat: s, lon: e },
        { lat: n, lon: w },
        { lat: n, lon: e },
      ].every((pt) => haversineKm(aLat, aLon, pt.lat, pt.lon) <= aRad);
    }
    return (
      haversineKm(aLat, aLon, center.lat, center.lon) + needRadiusKm <= aRad
    );
  }
  const west = Number(area.west);
  const south = Number(area.south);
  const east = Number(area.east);
  const north = Number(area.north);
  if (
    area.west !== undefined &&
    area.south !== undefined &&
    area.east !== undefined &&
    area.north !== undefined &&
    [west, south, east, north].every(Number.isFinite)
  ) {
    const span = west > east ? 360 - west + east : east - west;
    const wrapLon = (x) => ((((x + 180) % 360) + 360) % 360) - 180;
    const inLon = (x) =>
      west > east ? x >= west || x <= east : x >= west && x <= east;
    if (!useCircle && regionBbox) {
      const [tw, ts, te, tn] = regionBbox;
      if (ts < south || tn > north) return false;
      const tSpan = tw > te ? 360 - tw + te : te - tw;
      if (span < tSpan) return false;
      return (
        inLon(wrapLon(center.lon)) && inLon(wrapLon(tw)) && inLon(wrapLon(te))
      );
    }
    const padLat = needRadiusKm > 0 ? needRadiusKm / 111.32 : 0;
    const padLon =
      needRadiusKm > 0
        ? needRadiusKm /
          (111.32 * Math.max(0.1, Math.cos((center.lat * Math.PI) / 180)))
        : 0;
    if (center.lat - padLat < south || center.lat + padLat > north)
      return false;
    if (span < 2 * padLon) return false;
    return (
      inLon(wrapLon(center.lon)) &&
      inLon(wrapLon(center.lon - padLon)) &&
      inLon(wrapLon(center.lon + padLon))
    );
  }
  return false;
}

/** Reusable solve summary for zero-alloc screen-space vessel thinning. */
const _vesselThinOut = { kept: 0, thinned: 0 };
/** Below this camera height (m), draw every vessel unthinned. */
const VESSEL_THIN_ALL_BELOW_M = 10_000;
/** Minimum centre gap as a share of mean drawn icon size (matches Flights). */
const VESSEL_THIN_OVERLAP = 0.8;
/** Above this height (m), small/harbor/moored vessels yield while primary shipping is shown. */
const VESSEL_SMALL_TYPES_FROM_M = 1_200_000;
/** Hysteresis return height (m) for restoring small/harbor/moored vessels. */
const VESSEL_SMALL_TYPES_BACK_M = 1_000_000;
/** Gentle GPU icon height shrink above 1,000 km so orbital views stay crisp. */
const VESSEL_THIN_SHRINK_FROM_M = 1_000_000;
const VESSEL_THIN_SHRINK_POWER = 0.35;
const VESSEL_THIN_SHRINK_FLOOR = 0.75;
const VESSEL_RECEDE = Object.freeze({
  shrinkFromM: VESSEL_THIN_SHRINK_FROM_M,
  shrinkPower: VESSEL_THIN_SHRINK_POWER,
  shrinkFloor: VESSEL_THIN_SHRINK_FLOOR,
});

function vesselHeightShrink(heightM) {
  if (!(heightM > VESSEL_THIN_SHRINK_FROM_M)) return 1;
  return Math.max(
    VESSEL_THIN_SHRINK_FLOOR,
    (VESSEL_THIN_SHRINK_FROM_M / heightM) ** VESSEL_THIN_SHRINK_POWER,
  );
}

/** A moving vessel's next frame is asked for once it would move this far on
 * screen (pixels), so it glides when it moves visibly and the scene idles
 * when it does not. */
const VESSEL_STEP_PX = PACE_STEP_PX;
/** A frame is asked for at least this often while any drawn vessel moves:
 * the floor every moving layer keeps (renderPace.js). */
const PLACEMENT_FRAME_MS = 1000 / PACE_MIN_HZ;
/** And at most this often: the most a moving layer draws (renderPace.js). */
const PLACEMENT_MIN_WAIT_MS = 1000 / PACE_MAX_HZ;
/** While vessels' emphasis changes for a focus, they are drawn this often. */
const VESSEL_FOCUS_FPS = 20;
/** How often each vessel not drawn moves on as the world clock plays (wall
 * ms), so one that comes into view is judged where it is. */
const HIDDEN_FOLLOW_MS = 250;

/** A vessel or aid sprite's drawn size before its class scale (CSS px). */
const SHIP_ICON_PX = 20;
/** A vessel icon's size, one frozen value every item shares. */
const SHIP_ICON_SIZE = Object.freeze([SHIP_ICON_PX, SHIP_ICON_PX]);
/**
 * Distance-based scale curve for vessels: crisp 5 px pips at global/continental
 * altitudes (smaller than 10 px airliners), smoothly growing to 12–20 px hulls
 * in regional and harbor views before handing off to true-size 3D hulls.
 */
const VESSEL_SCALE_BY_DISTANCE = Object.freeze({
  near: 1_000,
  nearValue: 1.0,
  far: 3_000_000,
  farValue: 0.25,
});
/** Hide static navigation aids/buoys above City altitude (G5, 45 km) unless selected. */
const AID_MAX_ALTITUDE_M = 45_000;
/** Class-proportional scale multipliers (replaces speed scaling so large moored ships stay larger than tugs/yachts). */
const VESSEL_KIND_SCALE = Object.freeze({
  cargo: 1.0,
  tanker: 1.0,
  passenger: 0.85,
  military: 0.85,
  highspeed: 0.8,
  fishing: 0.72,
  tug: 0.7,
  pleasure: 0.62,
  sailing: 0.62,
  other: 0.65,
});
const AID_SCALE = 0.5;
const VESSEL_PICK_PROXY_DESKTOP = Object.freeze({
  size: Object.freeze([24, 24]),
});
const VESSEL_PICK_PROXY_TOUCH = Object.freeze({
  size: Object.freeze([44, 44]),
});
/** The page's `(pointer: coarse)` query, asked once per window: its `matches`
 *  follows a change of pointer, and a seek re-places every vessel, so asking
 *  again for each one cost thousands of queries in that frame. */
let coarsePointer = null;
function vesselPickProxy() {
  const win = globalThis.window;
  if (coarsePointer === null || coarsePointer.win !== win)
    coarsePointer = {
      win,
      query: win?.matchMedia?.('(pointer: coarse)') ?? null,
    };
  return coarsePointer.query?.matches
    ? VESSEL_PICK_PROXY_TOUCH
    : VESSEL_PICK_PROXY_DESKTOP;
}

let instances = 0;

/** Tint by CSS colour: a handful of type colours. */
const tints = new Map();

/** How often the vessels near enough for a model are gathered again (wall ms). */
const MODEL_CANDIDATES_MS = 500;

/** How far the camera may move or change height, as a share of its height,
 * before vessels following the world clock move again however little they
 * moved. */
const CAMERA_STEP = 0.1;
/** The least height that share is taken of (metres), so a camera just above
 * the sea, or below the ellipsoid, still lets vessels rest between steps. */
const CAMERA_STEP_FLOOR_M = 100;

/** Scratch for where a moved vessel was drawn. */
const _movedFrom = vec();

/** The longest piece (metres) of the track between two fixes an icon is
 * drawn along as one straight line on the renderer's clock: at 10 km the
 * line runs under 2 m inside the great circle the layer reads it on. */
const SEGMENT_PIECE_M = 10000;

/** What is not a vessel and is drawn standing still and upright. */
const FIXED_MARKS = new Set(['aid', 'station', 'platform', 'beacon']);

/** Each record's kind and category, with the fields they were read from. */
const recordClasses = new WeakMap();

/**
 * What a record is (`nonVesselKind`), its category (`vesselCategory`),
 * whether it is a fixed mark and its ship kind (`vesselKind`), worked out
 * again only when a field they read changes: the layer asks several times
 * per record on every poll and visibility pass.
 * @param {Object} record - Vessel record.
 * @returns {{kind: ?string, category: string, fixed: boolean, shipKind: string}}
 */
function recordClass(record) {
  let entry = recordClasses.get(record);
  if (
    !entry ||
    entry.type !== record.type ||
    entry.typeBroad !== record.typeBroad ||
    entry.mmsi !== record.mmsi ||
    entry.destination !== record.destination ||
    entry.virtual !== record.virtual ||
    entry.sarAircraft !== record.sarAircraft ||
    entry.altitudeM !== record.altitudeM
  ) {
    entry = {
      type: record.type,
      typeBroad: record.typeBroad,
      mmsi: record.mmsi,
      destination: record.destination,
      virtual: record.virtual,
      sarAircraft: record.sarAircraft,
      altitudeM: record.altitudeM,
      kind: nonVesselKind(record),
      category: vesselCategory(record),
      fixed: false,
      shipKind: vesselKind(record.type),
    };
    entry.fixed = FIXED_MARKS.has(entry.kind);
    recordClasses.set(record, entry);
  }
  return entry;
}

/**
 * Whether a record is drawn as a mark that stands still and upright: an
 * aid to navigation, a station, a platform or a distress beacon. A
 * search-and-rescue aircraft turns with its course, as a vessel does.
 * @param {Object} record - Vessel record.
 * @returns {boolean}
 */
export function isFixedMark(record) {
  return recordClass(record).fixed;
}

/** Whether two values are identical, treating NaN as equal to NaN. */
const sameNumber = (a, b) => a === b || (Number.isNaN(a) && Number.isNaN(b));

/** Whether two points (x, y, z) hold the same numbers. */
const samePoint = (a, b) =>
  sameNumber(a.x, b.x) && sameNumber(a.y, b.y) && sameNumber(a.z, b.z);

/** Scratch for where a vessel a poll repeated would be drawn. */
const _syncPosition = vec();
const _syncWaterline = vec();

/**
 * Whether two icon items draw the same: equal members, plain objects and
 * arrays member by member (an item's `motion` is made anew each time), any
 * other object only as itself.
 */
function sameDrawn(a, b) {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return sameNumber(a, b);
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const plain = (value) => {
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === Array.prototype;
  };
  if (!plain(a) || !plain(b)) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    if (!Object.hasOwn(b, key) || !sameDrawn(a[key], b[key])) return false;
  }
  return true;
}

export function createRendering({
  vesselState,
  services,
  parts: components,
  options,
}) {
  const { state } = vesselState;
  let visualRecords = new WeakMap();

  // The fallback preserves helper calls with externally supplied render records.
  function getVisual(record) {
    return visualRecords.get(record) || record;
  }

  /** Where a record's icon is drawn: its row holds at the visual position
   * (brought up to the time drawn while the renderer moves the icons); null
   * for a station whose ground is not known, which is not drawn. */
  function iconPosition(record) {
    readVesselNow(record);
    const visual = getVisual(record);
    return visual.groundUnknown === true ? null : visual.position;
  }

  /**
   * Where a record's icon is drawn now, for a reader of many vessels at
   * once: while the renderer moves the icons, its segment at the world time
   * (a new position each call); else the visual position, as iconPosition.
   */
  function drawnPositionNow(record) {
    const visual = getVisual(record);
    if (visual.groundUnknown === true) return null;
    if (!segmentsOn() || !visual.position) return visual.position;
    return (
      state.icons?.position(visual.iconId, vesselState.worldNow()) ??
      visual.position
    );
  }

  function prepareRecordVisual(record) {
    let visual = visualRecords.get(record);
    if (!visual) {
      // Unkeyed records (no id) are rebuilt every poll, so their rows take
      // a fresh id that no vessel id can collide with.
      visual = {
        iconId:
          record.id || `ais-unkeyed:${++vesselState._unkeyedIconSequence}`,
        visible: false,
      };
      visualRecords.set(record, visual);
    }
    const { lat, lon } = drawnAt(record);
    visual.position = anchorAt(lat, lon, VESSEL_LIFT_M, record);
    // A ship model's origin is its waterline: the water surface, unlifted.
    visual.waterline = anchorAt(lat, lon, 0, record);
    noteGround(record, visual, lat, lon);
    visual.drawnLat = lat;
    visual.drawnLon = lon;
    // The world time it is drawn at, while it follows the clock.
    visual.drawnAtMs = followsClock(vesselState)
      ? vesselState.worldNow()
      : Number.NaN;
    return visual;
  }

  /**
   * Where a record is drawn now: following the world clock, where it was at
   * the time; live, where a host-supplied placement draws it, if one does.
   * @param {Object} record - Vessel record with a finite lat/lon.
   * @returns {{lat: number, lon: number}} A fresh pair (the placement's
   *   answer is reused by its next call).
   */
  function drawnAt(record) {
    const { lat, lon } = followsClock(vesselState)
      ? vesselPositionAt(record, vesselState.worldNow())
      : (services.placement?.place(record.id, vesselState._aisRuntime.now()) ??
        record);
    return { lat, lon };
  }

  /** The drawn ground under the layer (`groundFloor`), or null without it. */
  const groundFloor = services.groundFloor ?? null;

  /**
   * Whether a record is drawn over the ground rather than on the sea: a
   * coast or base station stands on the land it is built on, and a
   * search-and-rescue aircraft flies over it.
   */
  function overGround(record) {
    const { kind } = recordClass(record);
    return kind === 'station' || kind === 'aircraft';
  }

  /** Whether a record is a coast or base station, which stands on the ground. */
  function onGround(record) {
    return recordClass(record).kind === 'station';
  }

  /**
   * Note the ground a record was placed on (`groundM`, the drawn ground's
   * height then, or null) when it is drawn over the ground: the visibility
   * pass places it again when that changes (its cell arrives, or a reading
   * of the drawn 3D tiles replaces the bare-earth one). A station whose
   * ground is not known yet (`groundUnknown`) is not drawn at all.
   */
  function noteGround(record, visual, lat, lon) {
    visual.groundWatched = Boolean(groundFloor) && overGround(record);
    visual.groundM = visual.groundWatched
      ? groundFloor.cachedGroundFloor(lat, lon)
      : null;
    visual.groundUnknown =
      visual.groundWatched &&
      onGround(record) &&
      !Number.isFinite(visual.groundM);
  }

  /**
   * The ellipsoidal height an icon at `lat`/`lon` is drawn at: `liftM`
   * above the water surface (a lake's or river's own level where the terrain
   * shows one, else the sea: the geoid, once its grid has loaded). A station
   * stands `liftM` above the drawn ground (`groundFloor`), below the sea
   * surface too where the ground is; while that is not known its cell is
   * asked for and the station is not drawn (`noteGround`). A
   * search-and-rescue aircraft that reports its altitude is drawn at that
   * altitude above the sea surface, never under the drawn ground.
   * @param {number} lat
   * @param {number} lon
   * @param {number} liftM
   * @param {Object|null} record
   * @param {boolean} [remember] For a vessel, keep the water level read as
   *   its stand-in (false for a reader that is not drawing it, the bridge).
   * @returns {number}
   */
  function anchorHeightM(lat, lon, liftM, record, remember = true) {
    const kind = record ? recordClass(record).kind : null;
    if (kind !== 'station' && kind !== 'aircraft')
      return components.queries.vesselDatumHeightM(
        components.tracking.currentWaterSurfaceM(lat, lon, record, remember),
        liftM,
      );
    const geoidN = components.tracking.currentGeoidN(lat, lon);
    const seaM = components.queries.vesselDatumHeightM(geoidN, liftM);
    const aircraft = kind === 'aircraft';
    const airM =
      aircraft && Number.isFinite(record.altitudeM)
        ? components.queries.vesselDatumHeightM(
            geoidN,
            Math.max(record.altitudeM, liftM),
          )
        : seaM;
    if (!groundFloor) return airM;
    const groundM = groundFloor.cachedGroundFloor(lat, lon);
    if (!Number.isFinite(groundM)) {
      // A station hidden at this camera height (`isAidCulled`) is not asked
      // for: from a whole-globe view none is drawn, so no terrain is fetched
      // for one. Coming down asks for them (`updateVisibility`).
      if (kind === 'station') {
        if (!stationGroundHeld(record)) askGround(lat, lon);
      } else if (aircraftGroundWanted(record, lat, lon)) {
        askGround(lat, lon);
      }
      return airM;
    }
    return aircraft
      ? groundFloor.floorAltitudeM(airM, groundM, liftM)
      : groundM + liftM;
  }

  /**
   * Where a trail vertex of `record` at its own fix stands, `liftM` above
   * what it is drawn over (`anchorHeightM`); null for a vertex whose height
   * is not known: a station whose ground has not arrived, or a
   * search-and-rescue aircraft that reports no altitude, which is never
   * drawn as a path along the sea.
   * @param {Object} record
   * @param {number} liftM
   * @returns {{x: number, y: number, z: number}|null}
   */
  function trailVertexAt(record, liftM) {
    if (!Number.isFinite(record?.lat) || !Number.isFinite(record?.lon))
      return null;
    const { kind } = recordClass(record);
    if (kind === 'aircraft' && !Number.isFinite(record.altitudeM)) return null;
    if (
      kind === 'station' &&
      groundFloor &&
      !Number.isFinite(groundFloor.cachedGroundFloor(record.lat, record.lon))
    )
      return null;
    return anchorAt(record.lat, record.lon, liftM, record);
  }

  /** @type {Map<string, number>} Station cell → probes the mesh gate refused. */
  const stationFloorRefusals = new Map();
  /** Bumped when the layer is disabled or destroyed: a refusal the sampler
   *  reports frames after a call made before then is not counted. */
  let stationGroundGeneration = 0;
  const stationCellKey = (lat, lon) => `${lat.toFixed(3)},${lon.toFixed(3)}`;
  /**
   * A ground cell's key, as the ground service keys its cells (its
   * `coarseFloorCoord` as numbers): -0.0001 and 0.0001 are one cell, "0",
   * where their 3-decimal strings ("-0.000", "0.000") are two.
   */
  const groundCellKey = (lat, lon) =>
    `${Number(lat.toFixed(3))},${Number(lon.toFixed(3))}`;
  /** @type {Set<string>} Cells asked for since the last poll began, by
   *  anyone in the layer (`askGround`). */
  const groundAskedThisPoll = new Set();
  /** The one point an ask hands the ground service, written in place. */
  const groundAskPoint = { lat: 0, lon: 0 };
  const groundAskPoints = [groundAskPoint];

  /**
   * Every ask for the ground under a station or a search-and-rescue
   * aircraft. The rule: each ground cell is asked for at most once per poll
   * by the whole layer, and a new poll (`newGroundPoll`) may ask it again,
   * so a lookup that found nothing or failed is tried at the next poll. A
   * cell whose ground is known is not asked for. With `points`, the ask is
   * added there for one batch instead.
   * @param {number} lat
   * @param {number} lon
   * @param {Array<{lat: number, lon: number}>} [points]
   */
  function askGround(lat, lon, points = null) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    if (Number.isFinite(groundFloor.cachedGroundFloor(lat, lon))) return;
    const cell = groundCellKey(lat, lon);
    if (groundAskedThisPoll.has(cell)) return;
    groundAskedThisPoll.add(cell);
    if (points) {
      points.push({ lat, lon });
      return;
    }
    groundAskPoint.lat = lat;
    groundAskPoint.lon = lon;
    groundFloor.warmGroundFloor(groundAskPoints);
  }

  /** A poll began: every ground cell may be asked for once more. */
  function newGroundPoll() {
    groundAskedThisPoll.clear();
  }

  /**
   * Offer the drawn 3D tiles' sampler (`meshFloor`) the cells of the stations
   * that have no reading of them yet, once a poll, so a station stands on the
   * tiles rather than on the bare earth under them. Its own icons are seen
   * through. A cell whose reading the gate has refused
   * STATION_FLOOR_MAX_REFUSALS times is not offered again: its stations
   * keep the bare earth. The sampler reports a refusal as its probe is
   * taken, which can be frames after this call.
   */
  function sampleStationGround() {
    const sample = services.meshFloor?.sampleMeshFloorCells;
    if (!sample || !groundFloor?.meshFloorPreferred?.() || !state.viewer)
      return;
    const points = [];
    for (const record of state.records.all) {
      if (!onGround(record) || !categoryShown(record)) continue;
      const visual = getVisual(record);
      // A row moved with no poll behind it has no drawn place (NaN).
      const drawn =
        Number.isFinite(visual.drawnLat) && Number.isFinite(visual.drawnLon);
      const lat = drawn ? visual.drawnLat : record.lat;
      const lon = drawn ? visual.drawnLon : record.lon;
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      if (groundFloor.cachedMeshFloor(lat, lon) != null) continue;
      if (
        (stationFloorRefusals.get(stationCellKey(lat, lon)) ?? 0) >=
        STATION_FLOOR_MAX_REFUSALS
      )
        continue;
      points.push({ lat, lon });
    }
    if (!points.length) return;
    let pose = null;
    try {
      pose = findCamera(state.viewer)?.pose?.() ?? null;
    } catch {
      return;
    }
    const generation = stationGroundGeneration;
    sample(state.viewer, points, {
      sets: [iconSet?.id].filter(Boolean),
      viewerLat: pose?.lat,
      viewerLon: pose?.lon,
      onRefused: ({ lat, lon }) => {
        if (generation !== stationGroundGeneration) return;
        const key = stationCellKey(lat, lon);
        stationFloorRefusals.set(key, (stationFloorRefusals.get(key) ?? 0) + 1);
      },
    });
  }

  /** Forget the station cells' refusals (the layer is disabled or
   *  destroyed); a refusal reported after this for an earlier call is not
   *  counted. */
  function forgetStationGround() {
    stationGroundGeneration += 1;
    stationFloorRefusals.clear();
  }

  /**
   * Where an icon at `lat`/`lon` is anchored: VESSEL_LIFT_M above the water
   * surface (a lake's or river's own level where the terrain shows one, else
   * the sea: the geoid, once its grid has loaded), or for `record` above
   * what it stands or flies over (`anchorHeightM`).
   * @param {number} lat
   * @param {number} lon
   * @param {number} [liftM] Height above the water surface (the icon's lift
   *   by default; 0 for a ship model's waterline).
   * @param {Object|null} [record] The record drawn there: for a vessel where
   *   the terrain is not fetched yet, its last known water level stands in.
   * @returns {{x: number, y: number, z: number}} ECEF metres: icon items,
   *   focus and the layer's queries take it as it is.
   */
  function anchorAt(lat, lon, liftM = VESSEL_LIFT_M, record = null) {
    return fromDegrees(lon, lat, anchorHeightM(lat, lon, liftM, record));
  }

  /**
   * Where a record's icon is anchored (see drawnAt and anchorAt).
   * @param {Object} record - Vessel record with a finite lat/lon.
   * @param {number} [liftM] Height above the water surface.
   * @returns {{x: number, y: number, z: number}} ECEF metres.
   */
  function anchorPosition(record, liftM = VESSEL_LIFT_M) {
    const { lat, lon } = drawnAt(record);
    return anchorAt(lat, lon, liftM, record);
  }

  /**
   * Move a prepared vessel visual to `lat`/`lon` (a host-supplied placement
   * moved it), writing into its own positions rather than allocating new
   * ones: the placement pass runs for every drawn vessel several times a
   * second. Its icon is drawn there again.
   */
  function moveRecordVisual(record, visual, lat, lon) {
    const heightM = anchorHeightM(lat, lon, VESSEL_LIFT_M, record);
    fromDegreesInto(lon, lat, heightM, visual.position);
    // A ship's waterline is its icon's lift below it; what is drawn over the
    // ground has no ship model to stand there.
    fromDegreesInto(lon, lat, heightM - VESSEL_LIFT_M, visual.waterline);
    noteGround(record, visual, lat, lon);
    visual.drawnLat = lat;
    visual.drawnLon = lon;
    // Moving on the renderer's clock, its icon is where it is already.
    if (segmentsOn()) visual.cullPosition = liftedForHorizon(visual.position);
    else syncRecordIcon(record);
  }

  // Reused projection buffers for the card pass, grown to the candidates.
  let worldXyz = new Float64Array(0);
  let screenXy = new Float32Array(0);
  // Reused scratch vectors & flat typed buffers for zero-alloc vessel thinning.
  const _vesselThinPos = vec();
  const _vesselThinCull = vec();
  let thinSlots = new Int32Array(0);
  let thinWorldXyz = new Float64Array(0);
  let thinScreenXy = new Float32Array(0);
  let thinDistM = new Float64Array(0);
  let thinMovedMask = new Uint8Array(0);
  let thinMovedLat = new Float64Array(0);
  let thinMovedLon = new Float64Array(0);

  function ensureThinBuffers(needed) {
    if (needed <= thinSlots.length) return;
    let next = thinSlots.length > 0 ? thinSlots.length : 256;
    while (next < needed) next <<= 1;
    thinSlots = new Int32Array(next);
    thinWorldXyz = new Float64Array(next * 3);
    thinScreenXy = new Float32Array(next * 2);
    thinDistM = new Float64Array(next);
    thinMovedMask = new Uint8Array(next);
    thinMovedLat = new Float64Array(next);
    thinMovedLon = new Float64Array(next);
  }

  function resetRecordVisuals() {
    visualRecords = new WeakMap();
    worldXyz = new Float64Array(0);
    screenXy = new Float32Array(0);
    thinSlots = new Int32Array(0);
    thinWorldXyz = new Float64Array(0);
    thinScreenXy = new Float32Array(0);
    thinDistM = new Float64Array(0);
    thinMovedMask = new Uint8Array(0);
    thinMovedLat = new Float64Array(0);
    thinMovedLon = new Float64Array(0);
  }

  const { spriteDrawOrder } = services.sprites;
  const {
    forgetSpriteFocus,
    focusNowMs,
    getFocusTarget,
    focusPassIsNeeded,
    advanceSpriteFocus,
    focusAlphaNeedsWrite,
    spriteFocusAtRest,
    nearFarScalarValueAtDistance,
  } = services.focus;
  const {
    holdContinuousRender,
    releaseContinuousRender,
    governorRequestRender,
  } = services.render;

  function renderRowLimit() {
    const configured = Number(options.maxRows);
    if (Number.isFinite(configured) && configured > 0) {
      return Math.max(500, Math.min(50000, Math.round(configured)));
    }
    return DEFAULT_RENDER_ROWS;
  }

  function labelRowLimit() {
    const configured = Number(options.maxLabels);
    if (Number.isFinite(configured) && configured >= 0) {
      return Math.max(0, Math.min(renderRowLimit(), Math.round(configured)));
    }
    return Math.min(DEFAULT_ACTIVE_LABELS, renderRowLimit());
  }

  /**
   * The layer's icon draw set. Vessels hold still between polls, so each
   * item's motion is a hold at its anchor, turned along its course on screen.
   * The set draws over depth and culls the far side of the horizon, judged a
   * little above sea level (locked height-datum principle #2: contacts are
   * ALWAYS visible; the tile sea mesh ≠ the geoid, so a depth-tested chevron
   * at the geoid would clip behind local tide/mesh noise).
   */
  function ensureCollections(viewer) {
    ensureModels(viewer);
    if (!viewer || state.icons) return;
    const capabilities = rendererOf(viewer)?.capabilities ?? null;
    iconMotion = capabilities?.has('motionSegments') === true;
    iconTrueSize = capabilities?.has('iconTrueSize') === true;
    segmentsWere = segmentsOn();
    // On a renderer that draws view sheets a vessel is the view of its
    // hull from where the eye is, not the flat hull.
    iconViews = registerVesselViews(
      drawOf(viewer),
      capabilities,
      services.fleet?.resolveAsset,
    );
    const set = drawOf(viewer).icons({
      id: `ais-vessels:${++instances}`,
      // Translucent, as its billboards were: overlapping chevrons keep
      // their outlines rather than the first one's fill.
      blend: 'translucent',
      horizonCull: true,
      // Toward the horizon a vessel shrinks and fades, as an aircraft does,
      // with gentle GPU height shrink above 1,000 km matching the overlap pass.
      recede: VESSEL_RECEDE,
      drawOrder: spriteDrawOrder?.('ais') ?? 0,
      ...(iconMotion ? { motionClock: motionClock(segmentsWere) } : null),
    });
    // Columns of no rows put the set's host in the scene now, rather than
    // with its first vessel.
    set.setColumns?.({ ids: [] });
    iconSet = set;
    state.icons = createIconBook(set, { capabilities });
    state.icons.show = state.feed.enabled;
  }

  // The icon draw set, and whether its renderer moves icons along motion
  // segments on its own clock or supports GPU smooth-max true-size handoffs.
  let iconSet = null;
  let iconMotion = false;
  // Whether a vessel's icon is drawn from the vessel view sheet.
  let iconViews = false;
  let iconTrueSize = false;
  // Whether the icons last moved on the renderer's clock.
  let segmentsWere = false;
  // The record drawn under each icon id, for replanning an id.
  const iconRecords = new Map();
  // From when (world ms) each planned icon's motion holds: one planned
  // after the time drawn is planned again when the time moves back.
  const planFrom = new Map();
  // The world time the icons were last checked against.
  let replannedAtMs = -Infinity;

  /**
   * Whether vessel icons move on the renderer's clock: following the world
   * clock, each is drawn along its track between two fixes as a segment the
   * renderer moves every frame on the scene's time, and the layer writes an
   * icon only when its segment runs out, rather than moving every drawn
   * icon each frame. Live, a host placement moves them as before.
   */
  function segmentsOn() {
    return iconMotion && followsClock(vesselState);
  }

  /** The set's motion clock: the scene's time while following the clock. */
  const motionClock = (scene) =>
    scene ? { kind: 'scene' } : { kind: 'live', delayMs: 0 };

  /**
   * The segment a vessel's icon moves along at world time `atMs`: the piece
   * of its track between two fixes the time is in (at most SEGMENT_PIECE_M
   * long), or where it holds; with when it runs out and from when it holds.
   * Null for a vessel the clock does not move: it holds where it is drawn.
   */
  function planMotion(record, atMs) {
    if (!record.motion && !fixesMove(record.fixes)) return null;
    const span = vesselSpanAt(record, atMs);
    if (!span) return null;
    if (span.kind === 'hold') {
      // Before its first fix it is drawn from TIMELINE_UNSEEN_MS ahead of
      // it (seenYet): drawn again when the time crosses that.
      let { fromMs, untilMs } = span;
      const shownFromMs = record.fixes?.[0]?.atMs - TIMELINE_UNSEEN_MS;
      if (fromMs === -Infinity && shownFromMs < untilMs) {
        if (atMs < shownFromMs) untilMs = shownFromMs;
        else fromMs = shownFromMs;
      }
      return {
        motion: null,
        pos: anchorAt(span.lat, span.lon, VESSEL_LIFT_M, record),
        expiresAt: untilMs,
        validFrom: fromMs,
      };
    }
    const n = Math.max(1, Math.ceil(span.metres / SEGMENT_PIECE_M));
    const spanMs = span.t1 - span.t0;
    const pieceEnd = (i) => (i === n ? span.t1 : span.t0 + (spanMs * i) / n);
    let k = Math.min(
      n - 1,
      Math.max(0, Math.floor(((atMs - span.t0) / spanMs) * n)),
    );
    // A time on a piece's end belongs to the next piece, whatever rounding
    // says, so a segment is never drawn already run out.
    while (k < n - 1 && pieceEnd(k + 1) <= atMs) k += 1;
    while (k > 0 && pieceEnd(k) > atMs) k -= 1;
    const t0 = pieceEnd(k);
    const t1 = pieceEnd(k + 1);
    const at = (i) =>
      i === 0
        ? { lat: span.lat0, lon: span.lon0 }
        : i === n
          ? { lat: span.lat1, lon: span.lon1 }
          : greatCircleAt(span.lat0, span.lon0, span.lat1, span.lon1, i / n);
    const a = at(k);
    const b = at(k + 1);
    const to = anchorAt(b.lat, b.lon, VESSEL_LIFT_M, record);
    const courseDeg = vesselCourseDeg(record);
    return {
      motion: {
        kind: 'lerp',
        from: anchorAt(a.lat, a.lon, VESSEL_LIFT_M, record),
        to,
        t0,
        t1,
        course0Deg: courseDeg,
        courseSlopeDeg: 0,
      },
      pos: to,
      expiresAt: t1,
      validFrom: t0,
    };
  }

  /** Let the icon draw set go (the layer is destroyed). */
  function disposeCollections() {
    state.icons?.dispose();
    state.icons = null;
    iconSet = null;
    iconViews = false;
    iconMotion = false;
    iconTrueSize = false;
    iconRecords.clear();
    planFrom.clear();
    replannedAtMs = -Infinity;
  }

  /** Whether the Cockpit's bridge camera rides this record's ship. */
  function isCockpitSubject(record) {
    return (
      Boolean(state.cockpitSubjectId) && record.id === state.cockpitSubjectId
    );
  }

  /**
   * Redraw the icons of the ship the bridge camera rode and the one it now
   * rides: the camera sits on the ridden ship's icon, which would fill the
   * view, so it is hidden while held.
   */
  function syncCockpitSubjectIcon() {
    const held = state.cockpitSubjectId || null;
    if (vesselState._iconHiddenId === held) return;
    const before = vesselState._iconHiddenId;
    vesselState._iconHiddenId = held;
    for (const id of [before, held]) {
      const record = id ? state.records.byId.get(id) : null;
      if (record) syncRecordIcon(record);
    }
  }

  /**
   * Whether a record is shown by the row's toggles (`vesselState.categories`):
   * its category is shown, or it is the selected (and so the followed)
   * vessel or the one the bridge camera rides, which stay drawn and selected
   * when their category is hidden. A station whose ground is not known yet
   * is not shown either (`noteGround`). A hidden one draws no icon, model or
   * card and is not picked.
   */
  function categoryShown(
    record,
    visual = getVisual(record),
    cls = recordClass(record),
  ) {
    // A station whose ground is not known yet is drawn nowhere.
    if (visual.groundUnknown === true) return false;
    if (vesselState.categories[cls.category] !== false) return true;
    const id = record?.id;
    return (
      Boolean(id) &&
      (id === state.selectedRecord?.id || id === state.cockpitSubjectId)
    );
  }

  /** A record's category (`vesselCategory`), as the row's toggles read it. */
  function categoryOf(record) {
    return recordClass(record).category;
  }

  /**
   * Take the category tally of a visibility pass; the row is painted again
   * when it changed.
   * @param {Map<string, number>} counts
   */
  function setCategoryCounts(counts) {
    const previous = vesselState.categoryCounts;
    vesselState.categoryCounts = counts;
    if (
      previous.size !== counts.size ||
      [...counts].some(([category, count]) => previous.get(category) !== count)
    )
      vesselState._panel?.invalidate();
  }

  /** Draw every record again after the category toggles changed. */
  function applyCategoryVisibility() {
    if (state.icons)
      for (const record of state.records.all) syncRecordIcon(record);
    // Models are gathered again at once, without the hidden ones.
    modelCandidatesAtMs = -Infinity;
    updateVisibility(true);
  }

  /** A fixed mark's model across (m), as drawn: its bounding diameter, for a
   *  buoy taller than it is wide; 0 where icons do not take a true size. */
  function fixedMarkSizeM(spec) {
    return iconTrueSize ? fleetModelDiameterM(spec) : 0;
  }

  /** World quad diameter (m) matching a vessel hull sprite 1:1 to its 3D length
   *  (the view sheet's subject when it draws a view, else the flat hull),
   *  3D models on or off, as an aircraft's. A non-vessel (aid, station,
   *  platform, aircraft, beacon) has no hull and keeps its symbol. */
  function vesselTrueSizeM(record, spec = null) {
    if (
      !iconTrueSize ||
      recordClass(record).kind !== null ||
      record.virtual === true
    )
      return 0;
    const visual = getVisual(record);
    let resolved = spec ?? modelItems.get(record.id)?.spec ?? null;
    if (!resolved) {
      if (
        visual.cachedSpec !== undefined &&
        visual.cachedType === record.type &&
        visual.cachedMmsi === record.mmsi &&
        visual.cachedLength === record.length &&
        visual.cachedBeam === record.beam &&
        visual.cachedName === record.name
      ) {
        resolved = visual.cachedSpec;
      } else {
        const set = fleetModelSet();
        resolved = set ? vesselModelSpec(set, record) : null;
        if (set) {
          visual.cachedType = record.type;
          visual.cachedMmsi = record.mmsi;
          visual.cachedLength = record.length;
          visual.cachedBeam = record.beam;
          visual.cachedName = record.name;
          visual.cachedSpec = resolved;
        }
      }
    }
    const lengthM =
      resolved?.length > 0
        ? resolved.length
        : Number(record.length) > 0
          ? Number(record.length)
          : 0;
    if (!(lengthM > 0)) return 0;
    if (iconViews) {
      const viewM = vesselViewQuadDiameterM(
        vesselShape(record.type),
        vesselKind(record.type),
        lengthM,
      );
      if (viewM > 0) return viewM;
    }
    return lengthM / VESSEL_SPRITE_HULL_FILL;
  }

  /** Whether navigation aids/buoys are hidden at the current camera height. */
  function areAidsHidden(pose = null) {
    const p =
      pose ?? (state.viewer ? findCamera(state.viewer)?.pose?.() : null);
    return Number.isFinite(p?.height) && p.height > AID_MAX_ALTITUDE_M;
  }

  let lastAidsHidden = false;

  /** The camera as `stationGroundHeld` and `aircraftGroundWanted` last read
   *  it (at most every 50 ms): the point under it, its height, and whether
   *  aids and stations are hidden there. */
  const groundEye = {
    readAtMs: Number.NEGATIVE_INFINITY,
    lat: null,
    lon: null,
    heightKm: 0,
    aidsHidden: false,
  };

  /** Read the camera into `groundEye` when the last reading is over 50 ms old:
   *  the visibility pass's can be from before a climb. */
  function readGroundEye() {
    const nowMs = performance.now();
    if (nowMs - groundEye.readAtMs <= 50) return groundEye;
    let pose = null;
    try {
      pose = state.viewer ? findCamera(state.viewer)?.pose?.() : null;
    } catch {
      pose = null;
    }
    return noteGroundEye(pose, nowMs);
  }

  /** Note the camera at `pose` (read at `nowMs`) into `groundEye`. */
  function noteGroundEye(pose, nowMs = performance.now()) {
    groundEye.readAtMs = nowMs;
    groundEye.lat = Number.isFinite(pose?.lat) ? pose.lat : null;
    groundEye.lon = Number.isFinite(pose?.lon) ? pose.lon : null;
    groundEye.heightKm = Number.isFinite(pose?.height) ? pose.height / 1000 : 0;
    groundEye.aidsHidden = pose ? areAidsHidden(pose) : lastAidsHidden;
    return groundEye;
  }

  /**
   * Whether a station placed now is hidden at the camera's height (as
   * `isAidCulled`), so it does not ask for its ground: from a whole-globe
   * view none is drawn. Coming down asks for them (`updateVisibility`).
   */
  function stationGroundHeld(record) {
    if (record === state.selectedRecord) return false;
    return readGroundEye().aidsHidden;
  }

  /**
   * Whether a search-and-rescue aircraft at `lat`/`lon` asks for the ground
   * under it, as Flights asks for its aircraft's (`floorNearEye`): selected,
   * or within 150 km of the camera, its height counted for one reporting its
   * altitude and along the ground for one that does not. From a whole-globe
   * view, where a few tens of metres cannot be seen, none far off does; the
   * visibility pass asks once the camera comes near.
   */
  function aircraftGroundWanted(record, lat, lon) {
    if (record === state.selectedRecord) return true;
    const eye = readGroundEye();
    const heightKm = Number.isFinite(record?.altitudeM) ? eye.heightKm : 0;
    return floorNearEye(eye.lat, eye.lon, heightKm, lat, lon);
  }

  /**
   * Ask for the ground under stations not known yet (`noteGround`): on
   * coming down to where they are drawn, the ones the layer holds; for a
   * share link's restore, its own station. Their cells arriving draws them
   * (the visibility pass places them again).
   * @param {Iterable<object>} records
   */
  function warmStationGround(records) {
    if (!groundFloor) return;
    const points = [];
    for (const record of records) {
      if (!onGround(record)) continue;
      const visual = visualRecords.get(record);
      if (visual?.groundUnknown !== true) continue;
      // A row moved with no poll behind it has no drawn place (NaN).
      const drawn =
        Number.isFinite(visual.drawnLat) && Number.isFinite(visual.drawnLon);
      askGround(
        drawn ? visual.drawnLat : record.lat,
        drawn ? visual.drawnLon : record.lon,
        points,
      );
    }
    if (points.length) groundFloor.warmGroundFloor(points);
  }

  /** Whether `record` is hidden as a wide-altitude unselected aid/buoy. */
  function isAidCulled(record, aidsHidden = lastAidsHidden, cls = null) {
    return (
      aidsHidden &&
      (cls ?? recordClass(record)).fixed &&
      record !== state.selectedRecord
    );
  }

  /** The icon item a record draws, as it now is. */
  function iconItem(record, visual) {
    const fixed = isFixedMark(record);
    const courseDeg = vesselCourseDeg(record);
    // Following the clock, not there yet at the time drawn.
    visual.seen = seenYet(record);
    visual.aidHidden = isAidCulled(record);
    const plan = segmentsOn()
      ? planMotion(record, vesselState.worldNow())
      : null;
    visual.plan = plan;
    const trueSizeM = vesselTrueSizeM(record);
    const dissolve = visual.dissolve;
    const spotlightHighlighted = vesselSpotlightHighlighted(record);
    visual.spotlightHighlighted = spotlightHighlighted;
    return {
      id: visual.iconId,
      // Hidden while the bridge camera rides it, its model owns the visual
      // (past any active 180 ms dissolve), it is a wide-view buoy, altitude
      // thinning hid it, spotlight isolate/exclude hid it, it is not there
      // yet, or its category is hidden.
      show:
        !isCockpitSubject(record) &&
        (!visual.modelOwnsVisual || Boolean(dissolve)) &&
        !visual.aidHidden &&
        !visual.thinned &&
        !visual.spotlightHidden &&
        visual.seen &&
        categoryShown(record),
      pos: plan?.pos ?? visual.position,
      image: shipIcon(record),
      size: SHIP_ICON_SIZE,
      // A vessel (a view lying flat on the water, or a flat hull) is picked
      // by an upright square a little larger than its icon, larger on touch;
      // a fixed mark stands upright and is picked as drawn.
      ...(fixed ? {} : { pickProxy: vesselPickProxy() }),
      // Tinted by type, or electric-mint when spotlight-highlighted in
      // `spotlight` mode; selection always restores native tint & scale.
      color: spotlightHighlighted ? SPOTLIGHT_MATCH_RGBA : shipTint(record),
      scale:
        shipScale(record) *
        (spotlightHighlighted ? SPOTLIGHT_MATCH_SCALE_FACTOR : 1),
      scaleByDistance: VESSEL_SCALE_BY_DISTANCE,
      // A fixed mark stands upright on screen; a vessel turns with course.
      rotationMode: fixed ? 'screen' : 'course',
      rotation: 0,
      // Held on course, or along its track on the renderer's clock;
      // `course` for renderers without motion segments.
      course: courseDeg,
      motion: plan?.motion ?? { kind: 'hold', courseDeg },
      ...(trueSizeM > 0 ? { trueSizeM, alignGroundPlane: true } : {}),
      ...(dissolve ? { dissolve } : {}),
      focus: state.icons?.focus(visual.iconId) ?? 1,
      disableDepthTest: Infinity,
      meta: visual.meta,
    };
  }

  /**
   * Add a freshly added vessel record's icon row. Map labels are canvas cards
   * (vesselLabels.js) rebuilt by the declutter pass — no per-record label
   * primitive exists anymore.
   * @param {Object} record - Normalized vessel record.
   * @param {{isPointVisible: Function}|null} occluder - Horizon test for initial visibility.
   */

  function addRecordPrimitives(record, occluder) {
    const visual = getVisual(record);
    // The pick meta, and the key of the vessel's focus emphasis.
    visual.meta = { layer: 'ais-live-vessels', id: visual.iconId };
    visual.spotlightHidden = vesselSpotlightHidden(record);
    iconRecords.set(visual.iconId, record);
    putIcon(visual, { ...iconItem(record, visual), focus: 1 });
    if (visual.position)
      visual.cullPosition = liftedForHorizon(visual.position);
    visual.visible =
      !visual.spotlightHidden &&
      isVisible(visual.cullPosition, occluder, record);
  }

  /**
   * Draw a record's icon from its visual position, course, tint and
   * selection, and keep the point the renderer judges the horizon at
   * (`cullPosition`: lifted to a little above sea level, as a horizon-culled
   * GPU icon is) so the CPU card/focus pass draws the same boundary.
   * @param {Object} record - Vessel record with a prepared visual.
   */

  function syncRecordIcon(record) {
    const visual = getVisual(record);
    if (!state.icons?.has(visual.iconId) || !visual.position) return;
    putIcon(visual, iconItem(record, visual));
    visual.cullPosition = liftedForHorizon(visual.position);
  }

  /**
   * A live poll repeated a vessel's row (`visualChanged` false): do what
   * prepareRecordVisual and syncRecordIcon do for it, but write its icon
   * only when the item drawn would change. Where it is drawn and how high are
   * worked out as they would be (with their asks for the ground, once a
   * poll), so a moved placement, ground or water level that arrived, or any
   * other change to the item is drawn as before.
   * @param {Object} record - Vessel record whose row the poll repeated.
   */
  function syncLiveRecordIfChanged(record) {
    const visual = visualRecords.get(record);
    const drawnItem = visual?.position
      ? state.icons?.item(visual.iconId)
      : null;
    if (
      !drawnItem ||
      !visual.waterline ||
      followsClock(vesselState) ||
      state.icons.expiresAt(visual.iconId) !== undefined ||
      planFrom.has(visual.iconId)
    ) {
      prepareRecordVisual(record);
      syncRecordIcon(record);
      return;
    }
    const { lat, lon } = drawnAt(record);
    fromDegreesInto(
      lon,
      lat,
      anchorHeightM(lat, lon, VESSEL_LIFT_M, record),
      _syncPosition,
    );
    fromDegreesInto(
      lon,
      lat,
      anchorHeightM(lat, lon, 0, record),
      _syncWaterline,
    );
    if (
      !samePoint(_syncPosition, visual.position) ||
      !samePoint(_syncWaterline, visual.waterline)
    ) {
      prepareRecordVisual(record);
      syncRecordIcon(record);
      return;
    }
    noteGround(record, visual, lat, lon);
    visual.drawnLat = lat;
    visual.drawnLon = lon;
    visual.drawnAtMs = Number.NaN;
    const item = iconItem(record, visual);
    if (!sameDrawn(item, drawnItem)) putIcon(visual, item);
    visual.cullPosition = liftedForHorizon(visual.position);
  }

  /** Draw a vessel's icon item, with when its segment runs out while the
   * icons move on the renderer's clock. */
  function putIcon(visual, item) {
    if (!segmentsOn()) {
      planFrom.delete(item.id);
      // In a placement pass, written with the pass's others at its end:
      // one write to the set, not one a vessel.
      if (placedIcons && state.icons.expiresAt(item.id) === undefined) {
        placedIcons.push(item);
        return;
      }
      state.icons.put(item, { expiresAt: null });
      return;
    }
    const plan = visual.plan;
    planFrom.set(item.id, plan?.validFrom ?? -Infinity);
    state.icons.put(item, { expiresAt: plan?.expiresAt ?? Infinity });
  }

  /**
   * Remove a record's icon row.
   * @param {Object} record - Vessel record to tear down.
   */

  function removeRecordPrimitives(record) {
    if (!record) return;
    const icons = state.icons;
    const visual = getVisual(record);
    if (!icons?.has(visual.iconId)) return;
    forgetSpriteFocus(icons.item(visual.iconId).meta);
    icons.remove(visual.iconId);
    iconRecords.delete(visual.iconId);
    planFrom.delete(visual.iconId);
    vesselState._thinningHashes.delete(record.id || visual.iconId);
  }

  function shipScale(record) {
    const { fixed, shipKind } = recordClass(record);
    if (fixed) return AID_SCALE;
    return VESSEL_KIND_SCALE[shipKind] ?? VESSEL_KIND_SCALE.other;
  }

  const bracketFrame = new Float64Array(16);
  /**
   * Fit the drawn symbol or hull at its depth, including the smooth size
   * handoff, through the pass's sizer (`IconSizer`, its camera set): no
   * number is passed to or returned from a call per vessel for its range,
   * scale or size (each would be boxed).
   */
  function sizeDetectionBracket(out, record, position, pose, sizer) {
    sizer.posX = position.x;
    sizer.posY = position.y;
    sizer.posZ = position.z;
    sizer.measure(VESSEL_SCALE_BY_DISTANCE);
    const symbolPx = SHIP_ICON_PX * shipScale(record) * sizer.nearFarScale;
    const mpp = sizer.metersPerPixel;
    const trueSizeM = mpp > 0 ? vesselTrueSizeM(record) : 0;
    sizer.symPx = symbolPx;
    sizer.trueSizeM = trueSizeM;
    sizer.drawn();
    const drawnPx = sizer.drawnPx;
    const half = Math.ceil((drawnPx * VESSEL_SPRITE_HULL_FILL) / 2) + 2;
    out.bracketHalfWidth = out.bracketHalfHeight = half;
    if (!pose?.right || !pose.up || !(mpp > 0)) return;
    const visual = getVisual(record);
    if (!visual.modelOwnsVisual && !(trueSizeM > 0)) return;
    const spec = modelItems.get(record.id)?.spec ?? visual.cachedSpec;
    const length = spec?.length || record.length;
    const beam = spec?.beam || record.beam;
    if (!(length > 0 && beam > 0)) return;
    // At small sizes the glyph stays upright and symbolic. A true-size hull
    // (or its model) lies in the vessel's frame, with its own beam and height.
    if (!visual.modelOwnsVisual && trueSizeM / mpp < symbolPx) return;
    const drawnMpp = visual.modelOwnsVisual ? mpp : trueSizeM / drawnPx;
    headingFrame(position, toRadians(vesselCourseDeg(record)), bracketFrame);
    const height = spec?.verticalHalfExtentM ?? 0;
    sizeOrientedBracket(
      out,
      pose,
      bracketFrame,
      beam,
      length,
      height,
      drawnMpp,
    );
  }

  /**
   * Best available real-world direction of travel for a vessel, degrees
   * clockwise from north (true heading preferred, course-over-ground fallback).
   * The renderer turns this into its screen rotation each frame. A fixed
   * mark (`isFixedMark`) has none.
   * @param {Object} record - Vessel record.
   * @returns {number} Course in degrees (0 when unknown).
   */

  function vesselCourseDeg(record) {
    if (isFixedMark(record)) return 0;
    const direction = record.heading ?? record.course;
    return Number.isFinite(direction) ? direction : 0;
  }

  /**
   * The sprite a vessel is drawn as: on a renderer that draws view sheets,
   * the view of its kind's hull (`vesselKind`) from where the eye is
   * (`vesselViews.js`), with the flat hull to fall back on; else the flat
   * white hull, bow up so the row's course turns it to its heading. A record
   * that is not a vessel draws its own mark (`nonVesselSprite`) either way.
   * The layer tints it (`shipTint`).
   * @param {Object} record - Vessel record.
   * @returns {string|{views: string, first: number, fallback: string}} SVG
   *   data URL, or a view of the vessel sheet.
   */

  function shipIcon(record) {
    const mark = recordClass(record).kind;
    if (mark) return nonVesselSprite(mark, record);
    const kind = vesselKind(record.type);
    return iconViews
      ? vesselViewRef(vesselShape(record.type), kind)
      : vesselSprite(kind);
  }

  /**
   * A vessel's tint, `[r, g, b, a]`: its type's colour (vesselLabels.js,
   * shared with its card), or the colour of what it is when it is not a
   * vessel (`NON_VESSEL_STYLES`).
   * @param {Object} record - Vessel record.
   */

  function shipTint(record) {
    const mark = recordClass(record).kind;
    const css = mark ? NON_VESSEL_STYLES[mark].css : vesselTypeCss(record.type);
    let tint = tints.get(css);
    if (!tint) tints.set(css, (tint = Object.freeze(cssColor(css))));
    return tint;
  }

  // Under the DISPLAY rail's 3D toggle, vessels near the camera are drawn as
  // the project's procedural fleet models at their reported length and beam,
  // on the aircraft layers' icon-to-model rules (services.fleet). The fleet
  // set loads once, up front, when the layer starts.
  let fleetModels = null;
  /** Items drawn last frame, and the map the next frame's are gathered into. */
  let modelItems = new Map();
  let spareItems = new Map();
  let modelCandidatesAtMs = -Infinity;

  /**
   * Once the fleet set has loaded, draw each vessel's icon again: one with no
   * reported length takes its true size from its model's typical length,
   * which it lacked until then (3D models on or off). One pass.
   */
  function resizeForFleet() {
    if (!iconTrueSize || !state.icons) return;
    for (const record of state.records.all) syncRecordIcon(record);
    governorRequestRender('ais-vessels-fleet');
  }

  function ensureModels(viewer) {
    const fleet = services.fleet;
    if (!viewer || fleetModels || !fleet?.policy) return;
    loadFleetModelSet({ resolveAsset: fleet.resolveAsset }).then(
      resizeForFleet,
      () => {
        /* models stay off; vessels keep their icons */
      },
    );
    fleetModels = createFleetModelLayer({
      viewer,
      display: fleet.display,
      policy: fleet.policy,
      resolveAsset: fleet.resolveAsset,
      // A hull below the waterline would show through a plain globe.
      waterline: true,
      // The models float on a moving sea surface when one is drawn.
      seaSurface: fleet.seaSurface ?? null,
      // Its radar sweeps while it is under way (speed in knots).
      partState: (item, table) =>
        vesselPartState(table, {
          speedMps: Number.isFinite(item.record?.speed)
            ? item.record.speed * KNOT_MPS
            : null,
        }),
    });
  }

  function vesselSpotlightHidden(record) {
    if (!record) return false;
    if (
      record === state.selectedRecord ||
      record.id === state.cockpitSubjectId
    ) {
      return false;
    }
    return (
      isSpotlightHidden('ais-live-vessels', record.id, record) ||
      (record.mmsi != null &&
        isSpotlightHidden('ais-live-vessels', record.mmsi, record))
    );
  }

  function vesselSpotlightHighlighted(record) {
    if (!record) return false;
    if (
      record === state.selectedRecord ||
      record.id === state.cockpitSubjectId
    ) {
      return false;
    }
    return (
      isSpotlightHighlighted('ais-live-vessels', record.id, record) ||
      (record.mmsi != null &&
        isSpotlightHighlighted('ais-live-vessels', record.mmsi, record))
    );
  }

  /**
   * The model item for `record`, its spec rebuilt only when its type or size
   * changes. Null for a virtual aid to navigation, which keeps its disc: no
   * buoy stands there; for a station or aircraft, which keeps its mark: no
   * ship model is one (vesselModelSpec); and for a hidden category.
   */
  function modelItem(record, set) {
    if (
      record.virtual === true ||
      !categoryShown(record) ||
      vesselSpotlightHidden(record)
    )
      return null;
    const mark = recordClass(record).kind;
    if (mark === 'station' || mark === 'aircraft') return null;
    let item = modelItems.get(record.id);
    if (!item || item.record !== record)
      item = {
        record,
        pickId: getVisual(record).meta,
        tint: null,
        modelOwnsVisual: false,
      };
    const specKey = `${record.type}|${record.typeBroad}|${record.mmsi}|${record.destination}|${record.length}|${record.beam}|${record.name}`;
    if (item.specKey !== specKey) {
      item.specKey = specKey;
      item.spec = vesselModelSpec(set, record);
    }
    item.position = getVisual(record).waterline;
    // A fixed mark (an aid, platform or beacon) does not turn to a heading.
    item.headingDeg = item.spec?.fixed ? 0 : vesselCourseDeg(record);
    // A fixed mark's icon keeps its symbol's size, but its model still hands
    // over by its drawn size, as every other vehicle's does: a buoy's own few
    // metres, not the fixed range, which drew it a pixel or two wide.
    item.trueSizeM = item.spec?.fixed
      ? fixedMarkSizeM(item.spec)
      : vesselTrueSizeM(record, item.spec);
    item.symPx = SHIP_ICON_PX * shipScale(record);
    item.symScaleCurve = VESSEL_SCALE_BY_DISTANCE;
    item.show = record.id !== state.cockpitSubjectId && seenYet(record);
    return item;
  }

  /** Gather the vessels within the models' keep radius (or angular range for
   *  large ships when `iconTrueSize` is enabled) of the camera into `into`. */
  function gatherModelItems(set, into) {
    const pose = state.viewer ? findCamera(state.viewer)?.pose?.() : null;
    const eye = pose?.position;
    if (!eye) return;
    const keepM = services.fleet.policy.keepM;
    const viewportHeight =
      iconTrueSize && state.viewer
        ? Number(canvasOf(state.viewer)?.clientHeight) || 0
        : 0;
    // Cover the largest ships (~450 m hull / 0.875 fill ≈ 520 m quad) down to
    // prewarmPx across any viewport/FOV while still culling >99% of global AIS.
    const angularGatherM = iconTrueSize
      ? modelHandoffRangeM(
          520,
          MODEL_HANDOFF_MIN_PREWARM_PX,
          pose,
          viewportHeight,
        )
      : 0;
    const gatherM = iconTrueSize
      ? Math.max(keepM * 1.2, angularGatherM * 1.25, 22_000)
      : keepM * 1.2;
    const limitSq = gatherM * gatherM;
    for (const record of state.records.all) {
      const visual = getVisual(record);
      const waterline = visual.waterline;
      if (!waterline) continue;
      if (!visual.modelOwnsVisual && distanceSquared(eye, waterline) > limitSq)
        continue;
      const item = modelItem(record, set);
      if (item) into.set(record.id, item);
    }
  }

  /** Give a vessel's chevron back when its model no longer draws it. */
  function handBackVisual(record) {
    const visual = getVisual(record);
    if (!visual.modelOwnsVisual && !visual.dissolve) return;
    visual.modelOwnsVisual = false;
    visual.dissolve = undefined;
    syncRecordIcon(record);
  }

  function updateModels() {
    if (!fleetModels) return;
    const active = fleetModels.active();
    if (!active) {
      if (modelItems.size) {
        modelItems.clear();
        fleetModels.frame(modelItems, performance.now());
        for (const record of state.records.all) handBackVisual(record);
      }
      return;
    }
    const set = fleetModelSet();
    const now = performance.now();
    const next = spareItems;
    next.clear();
    if (now - modelCandidatesAtMs >= MODEL_CANDIDATES_MS) {
      modelCandidatesAtMs = now;
      gatherModelItems(set, next);
    } else {
      for (const [id, item] of modelItems)
        if (state.records.byId.get(id) === item.record) {
          const kept = modelItem(item.record, set);
          if (kept) next.set(id, kept);
        }
    }
    for (const [id, item] of modelItems)
      if (next.get(id) !== item) handBackVisual(item.record);
    spareItems = modelItems;
    modelItems = next;
    fleetModels.frame(modelItems, now);
    for (const item of modelItems.values()) {
      const visual = getVisual(item.record);
      const nextOwns = Boolean(item.modelOwnsVisual);
      const nextDissolve = item.iconDissolve;
      if (nextOwns) {
        if (
          visual.modelOwnsVisual !== true ||
          visual.dissolve !== nextDissolve
        ) {
          visual.modelOwnsVisual = true;
          visual.dissolve = nextDissolve;
          syncRecordIcon(item.record);
        }
      } else handBackVisual(item.record);
    }
    if (fleetModels.settling) governorRequestRender('ais-vessels-models');
  }

  function destroyModels() {
    fleetModels?.destroy();
    fleetModels = null;
    modelItems = new Map();
    spareItems = new Map();
    modelCandidatesAtMs = -Infinity;
  }

  // The layer does not hold the continuous render loop. Its passes run in
  // preRender, which idle mode fires only for rendered frames: moving vessels
  // ask for the frame that next moves them visibly (askMotionFrame; while the
  // world clock plays, the scene draws every frame anyway), a forced pass
  // (new data, selection) requests its frame, a frame that moved the camera
  // but fell inside the 800 ms cadence leaves a trailing frame so the view
  // the camera stopped on is always evaluated, and the continuous hold is
  // kept only while focus emphasis is animating. The trailing frame is keyed
  // to camera motion alone: the pass's own label publication requests a
  // frame, and scheduling on that would loop.
  function installRuntime(viewer) {
    if (state.preRenderRemover || !viewer) return;
    state.preRenderRemover =
      findFrame(viewer)?.on('preRender', () => {
        if (state.feed.enabled) {
          syncSegments();
          if (followsClock(vesselState)) followClock();
          else if (services.placement) followPlacements();
        }
        updateVisibility();
        if (state.feed.enabled) updateModels();
      }) ?? null;
  }

  // As the world clock plays, vessels between two fixes move on along them.
  // Drawn ones move each world time once the fastest would have moved
  // VESSEL_STEP_PX on screen, at least once a second, and at once when the
  // camera moves or zooms (underClockStep). Hidden ones (which may come into
  // view) move a share of them each pass, so each moves at least every
  // HIDDEN_FOLLOW_MS without one frame moving them all. The scene renders as
  // fast as the display while the clock plays, and moving thousands of
  // vessels a fraction of a pixel each frame would take most of every frame.
  let hiddenFollowedAtWallMs = null;
  let hiddenCursor = 0;

  /**
   * Move vessels round-robin: a share of the list in proportion to the wall
   * time since the last pass, so each one moves at least once per
   * HIDDEN_FOLLOW_MS.
   */
  function followHiddenShare(atMs, wallMs, visit) {
    const all = state.records.all;
    const sinceMs =
      hiddenFollowedAtWallMs === null
        ? HIDDEN_FOLLOW_MS
        : wallMs - hiddenFollowedAtWallMs;
    const share = Math.min(
      all.length,
      Math.ceil((all.length * Math.max(0, sinceMs)) / HIDDEN_FOLLOW_MS),
    );
    if (share > 0) hiddenFollowedAtWallMs = wallMs;
    for (let k = 0; k < share; k += 1) {
      if (hiddenCursor >= all.length) hiddenCursor = 0;
      visit(all[hiddenCursor], atMs);
      hiddenCursor += 1;
    }
  }

  function followHidden(record, atMs) {
    followRecord(record, atMs, false, motionPass);
  }

  function catchUpHidden(record, atMs) {
    if (visualRecords.get(record)?.position) catchUpVisual(record, atMs);
    else followHidden(record, atMs);
  }
  let clockPassAtMs = null;
  // Whether the last pass left drawn vessels short of its world time.
  let drawnBehind = false;
  /** One world-clock pass: icons on the renderer's clock when it moves
   * them, else moved by the layer. */
  function followClock() {
    syncSegments();
    if (segmentsOn()) followClockSegments();
    else followClockPositions();
  }

  /**
   * Once a frame: when the icons start or stop moving on the renderer's
   * clock (the layer starts or stops following the world clock), put the
   * set on that clock and draw every icon again, along its segment or held.
   */
  function syncSegments() {
    const on = segmentsOn();
    if (on === segmentsWere) return;
    segmentsWere = on;
    iconSet?.setOptions?.({ motionClock: motionClock(on) });
    // Leaving the clock, each icon holds where its segment last drew it;
    // one a live update has drawn since (no world time drawn) stays there.
    const lastAtMs = on ? -Infinity : replannedAtMs;
    replannedAtMs = -Infinity;
    const redraw = () => {
      for (const record of state.records.all) {
        const drawnAtMs = visualRecords.get(record)?.drawnAtMs;
        if (
          lastAtMs > -Infinity &&
          Number.isFinite(drawnAtMs) &&
          catchUpVisual(record, lastAtMs)
        )
          continue;
        syncRecordIcon(record);
      }
    };
    if (state.icons) state.icons.batch(redraw);
    else redraw();
  }

  // The vessels drawn with a card (and the selected one): their cards are
  // anchored at where the layer reads them, so it reads them every frame.
  const carded = new Set();

  /**
   * As the world clock plays with the icons on the renderer's clock: the
   * renderer moves each icon along its segment, and the layer draws again
   * only those whose segment ran out (or, the time moved back, started after
   * it). Where the layer reads a vessel (its cards, picks, the horizon, its
   * model) moves on by itself: every frame for the vessels drawn with a
   * card or a model and the one the bridge camera rides, and for the rest a
   * share of them each pass, so each moves at least every HIDDEN_FOLLOW_MS.
   */
  function followClockSegments() {
    const atMs = vesselState.worldNow();
    // The icons replanned go to the renderer in one write: a seek back
    // replans nearly every vessel.
    if (state.icons) state.icons.batch(replanTo, atMs);
    else replanTo(atMs);
    for (const record of carded) catchUpVisual(record, atMs);
    for (const item of modelItems.values()) catchUpVisual(item.record, atMs);
    const ridden = state.cockpitSubjectId
      ? state.records.byId.get(state.cockpitSubjectId)
      : null;
    if (ridden) catchUpVisual(ridden, atMs);
    followHiddenShare(atMs, performance.now(), catchUpHidden);
  }

  /**
   * Bring where the layer reads a vessel up to the world time, for a reader
   * that needs it where it is drawn now (the detection overlay): while the
   * icons move on the renderer's clock, only some are read every frame.
   */
  function readVesselNow(record) {
    if (segmentsOn()) catchUpVisual(record, vesselState.worldNow());
  }

  /** Draw again the icons the clock moved past `atMs` left wrong: planned
   *  after it (the time moved back) or run out by it. */
  function replanTo(atMs) {
    if (atMs < replannedAtMs)
      for (const [id, from] of planFrom) if (from > atMs) replanIcon(id, atMs);
    replannedAtMs = atMs;
    for (const id of state.icons?.due(atMs) ?? []) replanIcon(id, atMs);
  }

  /** Draw an icon's vessel again where it is at `atMs`. */
  function replanIcon(id, atMs) {
    const record = iconRecords.get(id);
    if (!record) return;
    catchUpVisual(record, atMs);
    syncRecordIcon(record);
  }

  function followClockPositions() {
    const atMs = vesselState.worldNow();
    const wallMs = performance.now();
    const all = state.records.all;
    // Each vessel moves once per world time; drawn ones a pass left short
    // move to it on the next, so a paused clock shows them where they are.
    const sameTime = atMs === clockPassAtMs;
    const moveDrawn = sameTime ? drawnBehind : !underClockStep(atMs, wallMs);
    clockPassAtMs = atMs;
    if (moveDrawn) drawnBehind = false;
    else if (!sameTime) {
      drawnBehind = true;
      askFrameIn(PLACEMENT_FRAME_MS);
    }
    const motion = moveDrawn ? startMotionPass() : null;
    if (moveDrawn)
      for (const record of all) followRecord(record, atMs, true, motion);
    // As much of the list as the wall time since the last pass is of
    // HIDDEN_FOLLOW_MS, going round it.
    followHiddenShare(atMs, wallMs, followHidden);
    if (!moveDrawn) return;
    askMotionFrame(motion);
    noteClockStep(atMs, motion);
  }

  /**
   * Draw a vessel where it is at world time `atMs` if the clock passes have
   * not yet; true when it moved.
   */
  function catchUpVisual(record, atMs) {
    const visual = visualRecords.get(record);
    if (!visual?.position || visual.followedAtMs === atMs) return false;
    if (!record.motion && !fixesMove(record.fixes)) return false;
    visual.followedAtMs = atMs;
    visual.drawnAtMs = atMs;
    const { lat, lon } = vesselPositionAt(record, atMs);
    if (lat === visual.drawnLat && lon === visual.drawnLon) return false;
    moveRecordVisual(record, visual, lat, lon);
    return true;
  }

  /**
   * Move a vessel to where it is at world time `atMs`, if it is drawn
   * (`drawn`) or hidden (not `drawn`) as asked; one with no visual yet is
   * prepared either way. A hidden vessel's move notes nothing in `motion`.
   */
  function followRecord(record, atMs, drawn, motion) {
    if (!record.motion && !fixesMove(record.fixes)) return;
    let visual = visualRecords.get(record);
    if (!visual?.position) {
      visual = prepareRecordVisual(record);
      visual.followedAtMs = atMs;
      syncRecordIcon(record);
      return;
    }
    if (drawnNow(record, visual) !== drawn || visual.followedAtMs === atMs)
      return;
    visual.followedAtMs = atMs;
    const { lat, lon } = vesselPositionAt(record, atMs);
    const elapsedMs = Math.abs(atMs - visual.drawnAtMs);
    visual.drawnAtMs = atMs;
    // At either end of its fixes a vessel holds still.
    if (lat === visual.drawnLat && lon === visual.drawnLon) return;
    moveDrawnVisual(record, visual, lat, lon, motion, elapsedMs);
  }

  // The clock pass that last moved drawn vessels: its world time and wall
  // time, how fast the fastest drawn vessel moved on screen (pixels per world
  // ms), and the camera then: where it was, its height and its view's size.
  const clockStep = {
    atMs: null,
    wallMs: 0,
    pxPerMs: Infinity,
    heightM: 0,
    eye: vec(),
    fovy: Number.NaN,
    width: Number.NaN,
  };

  /** Measure, after a pass that moved drawn vessels, how fast the fastest
   * moved on screen: each over the world time since it was last drawn. */
  function noteClockStep(atMs, motion) {
    const pose = motion.pose;
    if (!motion.moving || motion.unmeasured || !pose?.position) {
      clockStep.atMs = null;
      return;
    }
    const pxPerMs = movedPixels({
      pose,
      angle: motion.angleRate,
      metres: motion.metresRate,
    });
    clockStep.pxPerMs = pxPerMs > 0 ? pxPerMs : Infinity;
    clockStep.atMs = atMs;
    clockStep.wallMs = motion.wallMs;
    clockStep.heightM = poseHeightM(pose);
    copyInto(pose.position, clockStep.eye);
    clockStep.fovy = pose.fovy;
    clockStep.width = viewWidth(pose);
  }

  /** Forget how fast vessels moved, so the next clock pass moves the drawn
   * ones however little they moved (they were drawn somewhere else). */
  function forgetClockStep() {
    clockStep.atMs = null;
    clockPassAtMs = null;
  }

  /** The width of the view (metres) of a camera with no field of view (an
   * orthographic one, `2 / m00`), NaN for one that has a field of view. */
  function viewWidth(pose) {
    if (pose.fovy > 0) return Number.NaN;
    try {
      return 2 / findCamera(state.viewer).matrices().projection[0];
    } catch {
      return Number.NaN;
    }
  }

  /** The camera's height above the ellipsoid (metres), NaN without one. */
  const poseHeightM = (pose) =>
    Number.isFinite(pose?.height) ? pose.height : Number.NaN;

  /**
   * Whether the fastest drawn vessel would have moved less than
   * VESSEL_STEP_PX on screen since the clock pass that last moved them, at
   * the speed it moved then: drawn vessels are left where they are. They
   * move anyway once PLACEMENT_FRAME_MS has gone by, or once the camera has
   * moved or changed height by more than CAMERA_STEP of its height, or its
   * view has changed size (a pixel then covers another distance).
   */
  function underClockStep(atMs, wallMs) {
    if (placementFrameDue) return false;
    if (clockStep.atMs === null || !(clockStep.pxPerMs < Infinity))
      return false;
    if (wallMs - clockStep.wallMs >= PLACEMENT_FRAME_MS) return false;
    const pose = state.viewer ? findCamera(state.viewer)?.pose() : null;
    if (!pose?.position) return false;
    const limitM =
      CAMERA_STEP * Math.max(clockStep.heightM, CAMERA_STEP_FLOOR_M);
    if (!(Math.abs(poseHeightM(pose) - clockStep.heightM) <= limitM))
      return false;
    if (!(distance(pose.position, clockStep.eye) <= limitM)) return false;
    if (
      !sameNumber(pose.fovy, clockStep.fovy) ||
      !sameNumber(viewWidth(pose), clockStep.width)
    )
      return false;
    return Math.abs(atMs - clockStep.atMs) * clockStep.pxPerMs < VESSEL_STEP_PX;
  }

  // Live with a host-supplied placement, vessels move on between refreshes.
  // Drawn ones move once the fastest would have moved VESSEL_STEP_PX on
  // screen since the pass that last moved them, at least three times a second
  // and at most thirty (renderPace.js), and
  // at once when the camera moves or zooms, new rows come or a vessel comes
  // into view (underClockStep, on wall time). Moving an icon asks for a
  // frame, so moving them on every frame would draw every frame: the frames
  // between are left alone, and the next one is asked for when it is due.
  let placementDue = true;
  /** The icons a placement pass moved, while it runs (`putIcon`). */
  let placedIcons = null;
  /** Wall ms of the last pass that moved live-placed vessels. */
  let placedWallMs = -Infinity;
  function followPlacements() {
    const nowMs = vesselState._aisRuntime.now();
    const wallMs = performance.now();
    // Never more often than a moving layer draws: a pass moving icons asks
    // for a frame of its own, so without this a vessel close by moving
    // over half a pixel a frame would draw every frame.
    const sinceMs = wallMs - placedWallMs;
    if (!placementDue && sinceMs < PLACEMENT_MIN_WAIT_MS) {
      // Intervening frames from other layers must not replace a longer pending
      // coalesced timer; only rearm if our own timer fired slightly early.
      if (placementFrameDue && placementFrameTimer === null) {
        placementFrameDue = false;
        askFrameIn(PLACEMENT_MIN_WAIT_MS - sinceMs);
      }
      return;
    }
    if (!placementDue && underClockStep(nowMs, wallMs)) {
      placementFrameDue = false;
      if (placementFrameTimer === null) {
        askFrameIn(
          Math.max(
            0,
            Math.min(
              PLACEMENT_FRAME_MS - (wallMs - clockStep.wallMs),
              VESSEL_STEP_PX / clockStep.pxPerMs - (nowMs - clockStep.atMs),
            ),
          ),
        );
      }
      return;
    }
    placementDue = false;
    placementFrameDue = false;
    placedWallMs = wallMs;
    const motion = startMotionPass();
    // Whether the placement placed a drawn vessel: one it holds still now
    // may move on later with no new row (placementsStill).
    let placedAny = false;
    placedIcons = [];
    try {
      // Drawn vessels only, as a sprite or a model: a hidden one is placed
      // again when it is drawn.
      for (const record of state.records.all) {
        const visual = visualRecords.get(record);
        if (!visual?.position) continue;
        if (!drawnNow(record, visual)) continue;
        const placed = services.placement.place(record.id, nowMs);
        if (placed) placedAny = true;
        const { lat, lon } = placed ?? record;
        // How fast it moves is measured over the time since it was last
        // placed.
        const elapsedMs =
          placed && visual.placedAtMs > 0
            ? nowMs - visual.placedAtMs
            : undefined;
        visual.placedAtMs = placed ? nowMs : undefined;
        if (lat === visual.drawnLat && lon === visual.drawnLon) continue;
        moveDrawnVisual(
          record,
          visual,
          lat,
          lon,
          motion,
          elapsedMs > 0 ? elapsedMs : undefined,
        );
      }
    } finally {
      const moved = placedIcons;
      placedIcons = null;
      // Placement runs inside `preRender` for a frame already being drawn;
      // suppress the draw set's own render request to avoid drawing twice.
      state.icons?.putMany(moved, { requestRender: false });
    }
    // Placed vessels that all held still: their placement is looked at again
    // when the next frame would have been, and that frame is drawn only if
    // one of them moves (placementsStill).
    if (!motion.moving && placedAny) askFrameIn(PLACEMENT_FRAME_MS, true);
    else askMotionFrame(motion);
    noteClockStep(nowMs, motion);
  }

  // Reused by placementsStill: the drawn vessels it looked at, and which of
  // them the placement placed.
  const stillVisuals = [];
  const stillPlaced = [];

  /**
   * At the time a frame for placed vessels that held still is due: whether
   * every drawn vessel is still where it is drawn. If so, nothing a placement
   * pass would move is drawn, so no frame is asked for: what that pass notes
   * (when each was placed, the pass's wall time) is noted here instead, and
   * the placement is looked at again a frame's wait later. If not, the frame
   * is asked for, and its pass moves them as it would have.
   * @returns {boolean} Whether they all held still.
   */
  function placementsStill() {
    // A pass already due (new rows, a vessel in view) has its frame.
    if (
      !services.placement ||
      !state.feed.enabled ||
      placementDue ||
      followsClock(vesselState)
    )
      return false;
    const nowMs = vesselState._aisRuntime.now();
    let still = true;
    stillVisuals.length = 0;
    stillPlaced.length = 0;
    for (const record of state.records.all) {
      const visual = visualRecords.get(record);
      if (!visual?.position) continue;
      if (!drawnNow(record, visual)) continue;
      const placed = services.placement.place(record.id, nowMs);
      const { lat, lon } = placed ?? record;
      if (lat !== visual.drawnLat || lon !== visual.drawnLon) {
        still = false;
        break;
      }
      stillVisuals.push(visual);
      stillPlaced.push(Boolean(placed));
    }
    if (still) {
      placementFrameDue = false;
      placedWallMs = performance.now();
      startMotionPass();
      for (let i = 0; i < stillVisuals.length; i += 1)
        stillVisuals[i].placedAtMs = stillPlaced[i] ? nowMs : undefined;
      clockStep.atMs = null;
    }
    stillVisuals.length = 0;
    stillPlaced.length = 0;
    return still;
  }

  /** Move live-placed vessels on the next frame however little they moved,
   * and ask for that frame: new rows came, or a vessel came into view. */
  function placeNow() {
    if (!services.placement || followsClock(vesselState)) return;
    placementDue = true;
    if (state.feed.enabled) governorRequestRender('ais-vessels-placement');
  }

  // One pass of moving vessels: whether any drawn vessel is moving, how far
  // the fastest moved (as an angle seen from the camera, radians, and in
  // metres), the pass's wall time and the wall time since the pass before.
  let motionPassWallMs = null;
  const motionPass = {
    pose: undefined,
    wallMs: 0,
    sinceMs: 0,
    moving: false,
    angle: 0,
    metres: 0,
    angleRate: 0,
    metresRate: 0,
    unmeasured: false,
  };
  function startMotionPass() {
    const wallMs = performance.now();
    // Read once, when a drawn vessel first moves in the pass.
    motionPass.pose = undefined;
    motionPass.wallMs = wallMs;
    motionPass.sinceMs =
      motionPassWallMs === null ? 0 : wallMs - motionPassWallMs;
    motionPass.moving = false;
    motionPass.angle = 0;
    motionPass.metres = 0;
    motionPass.angleRate = 0;
    motionPass.metresRate = 0;
    motionPass.unmeasured = false;
    motionPassWallMs = wallMs;
    return motionPass;
  }

  /** The camera's pose for a motion pass, read once in it (null without one). */
  function motionPose(motion) {
    if (motion.pose === undefined)
      motion.pose = state.viewer
        ? (findCamera(state.viewer)?.pose() ?? null)
        : null;
    return motion.pose;
  }

  /** Whether a vessel is drawn now: its icon on the camera's side of the
   * horizon and not the bridge camera's own vessel, or its model. */
  function drawnNow(record, visual) {
    return (
      (visual.visible && !isCockpitSubject(record)) ||
      Boolean(visual.modelOwnsVisual)
    );
  }

  /** Move a drawn visual, noting how far it moved as seen from the camera,
   * and, given the world time since it was last drawn (`elapsedMs`), how
   * fast. */
  function moveDrawnVisual(record, visual, lat, lon, motion, elapsedMs) {
    const from = copyInto(visual.position, _movedFrom);
    moveRecordVisual(record, visual, lat, lon);
    if (!drawnNow(record, visual)) return;
    motion.moving = true;
    const metres = distance(from, visual.position);
    motion.metres = Math.max(motion.metres, metres);
    const timed = elapsedMs > 0;
    if (elapsedMs !== undefined && !timed) motion.unmeasured = true;
    if (timed)
      motion.metresRate = Math.max(motion.metresRate, metres / elapsedMs);
    const eye = motionPose(motion)?.position;
    if (!eye) return;
    const range = distance(eye, from);
    if (!(range > 0)) return;
    motion.angle = Math.max(motion.angle, metres / range);
    if (timed)
      motion.angleRate = Math.max(motion.angleRate, metres / range / elapsedMs);
  }

  /** How far the fastest drawn vessel moved on screen in a pass (pixels):
   * through the perspective view's angle, or across the 2D view's width
   * (an orthographic projection's, `2 / m00` metres). */
  function movedPixels(motion) {
    const canvas = state.viewer ? canvasOf(state.viewer) : null;
    const pose = motion.pose;
    if (!canvas || !pose) return 0;
    if (pose.fovy > 0 && canvas.clientHeight > 0)
      return (
        (motion.angle * canvas.clientHeight) / (2 * Math.tan(pose.fovy / 2))
      );
    if (pose.fovy > 0 || !(canvas.clientWidth > 0)) return 0;
    const width = viewWidth(pose);
    return width > 0 ? (motion.metres * canvas.clientWidth) / width : 0;
  }

  // The timer for the next vessel frame while one is asked for, and when it
  // is due (the AIS runtime's clock).
  let placementFrameTimer = null;
  let placementFrameDueMs = 0;
  let placementFrameDue = false;
  /** Whether the frame asked for is only for placed vessels that held
   * still (`askFrameIn`'s `stillCheck`). */
  let placementFrameStillCheck = false;
  /**
   * While a drawn vessel moves, ask for the next frame when the fastest one
   * will have moved VESSEL_STEP_PX on screen at the speed this pass saw, and
   * at most PLACEMENT_FRAME_MS away.
   */
  function askMotionFrame(motion) {
    if (!motion.moving) return;
    let waitMs = PLACEMENT_FRAME_MS;
    const movedPx = movedPixels(motion);
    if (movedPx > 0 && motion.sinceMs > 0)
      waitMs = Math.min(waitMs, (VESSEL_STEP_PX * motion.sinceMs) / movedPx);
    askFrameIn(waitMs);
  }

  /** Ask for a vessel frame `waitMs` from now; one already asked for no
   * later stands. Low-rate waits coalesce onto the shared idle pace grid.
   * `stillCheck`: the frame is for placed vessels that held still, and is
   * asked for only if one has moved by then (placementsStill); any other ask
   * makes the frame due as it is. */
  function askFrameIn(waitMs, stillCheck = false) {
    // A frame sooner than the next pass may come would move nothing, then
    // ask again: two frames a move.
    waitMs = Math.max(
      waitMs,
      PLACEMENT_MIN_WAIT_MS - (performance.now() - placedWallMs),
    );
    const runtime = vesselState._aisRuntime;
    const isDefaultRuntime = runtime === DEFAULT_AIS_RUNTIME;
    const clockNow = isDefaultRuntime
      ? (globalThis.performance?.now() ?? Date.now())
      : runtime.now();
    const alignedWaitMs = coalescedIdleDelayMs(waitMs, clockNow);
    const dueMs = clockNow + alignedWaitMs;
    if (placementFrameTimer !== null) {
      if (placementFrameDueMs <= dueMs) {
        if (!stillCheck) placementFrameStillCheck = false;
        return;
      }
      placementFrameTimer();
      placementFrameTimer = null;
    }
    placementFrameDueMs = dueMs;
    placementFrameStillCheck = stillCheck;
    placementFrameTimer = scheduleCoalescedIdle(
      () => {
        placementFrameTimer = null;
        if (placementFrameStillCheck && placementsStill()) {
          askFrameIn(PLACEMENT_FRAME_MS, true);
          return;
        }
        placementFrameStillCheck = false;
        placementFrameDue = true;
        if (state.feed.enabled) governorRequestRender('ais-vessels-placement');
      },
      waitMs,
      isDefaultRuntime
        ? { shared: true }
        : {
            setTimeout: runtime.setTimeout,
            clearTimeout: runtime.clearTimeout,
            now: runtime.now,
            shared: false,
          },
    );
  }

  /** Stop asking for placement frames (the layer turned off or went away). */
  function cancelPlacementFrame() {
    motionPassWallMs = null;
    forgetClockStep();
    placementDue = true;
    placementFrameDue = false;
    placementFrameStillCheck = false;
    drawnBehind = false;
    hiddenFollowedAtWallMs = null;
    if (placementFrameTimer === null) return;
    placementFrameTimer();
    placementFrameTimer = null;
  }

  function scheduleTrailingVisibilityPass(now) {
    if (state.trailingVisibilityTimer) return;
    const waitMs = Math.max(
      0,
      VISIBILITY_UPDATE_MS - (now - state.lastVisibilityUpdate),
    );
    state.trailingVisibilityTimer = vesselState._aisRuntime.setTimeout(() => {
      state.trailingVisibilityTimer = null;
      if (state.feed.enabled) governorRequestRender('ais-vessels-visibility');
    }, waitMs);
  }

  function cancelTrailingVisibilityPass() {
    if (!state.trailingVisibilityTimer) return;
    vesselState._aisRuntime.clearTimeout(state.trailingVisibilityTimer);
    state.trailingVisibilityTimer = null;
  }

  function updateVisibility(force = false) {
    if (!state.feed.enabled) return;
    if (force) governorRequestRender('ais-vessels-update');
    // New rows are drawn where they were reported: placed before they show.
    if (force) placementDue = true;
    const now = focusNowMs(performance.now());
    const focusTarget = getFocusTarget();
    const regularPass =
      force || now - state.lastVisibilityUpdate >= VISIBILITY_UPDATE_MS;
    const focusNeeded =
      state.focusTransitioning ||
      focusPassIsNeeded(
        focusTarget,
        state.activeFocusCount,
        'ais-live-vessels',
      );
    const focusPass =
      focusNeeded && (force || now - state.lastFocusUpdate >= FOCUS_UPDATE_MS);
    // The pose is read only when a pass runs or a moved camera could still
    // need its trailing pass: most frames fall inside the cadence with one
    // already waiting.
    const pose =
      state.viewer &&
      (regularPass || focusPass || !state.trailingVisibilityTimer)
        ? findCamera(state.viewer)?.pose()
        : null;
    // Following the clock, the time drawn decides which vessels are there
    // yet: a time that moved since the last pass (a seek while paused) gets
    // its pass too.
    const worldMs = followsClock(vesselState) ? vesselState.worldNow() : null;
    if (
      !regularPass &&
      ((pose && poseSignature(pose) !== vesselState._lastCamPoseSig) ||
        worldMs !== state.visibilityWorldMs)
    )
      scheduleTrailingVisibilityPass(now);
    if (!regularPass && !focusPass) return;
    if (regularPass) {
      state.lastVisibilityUpdate = now;
      state.visibilityWorldMs = worldMs;
    }
    if (focusPass) state.lastFocusUpdate = now;
    if (!state.records.all.length) {
      // No records — flush any lingering card entries (vanished-feed case).
      // Still record the pose this pass evaluated, or every later frame that
      // falls inside the cadence would schedule another trailing frame.
      if (regularPass) {
        if (pose) vesselState._lastCamPoseSig = poseSignature(pose);
        updateClusteredLabels([]);
        setCategoryCounts(new Map());
        if (
          layerMatchesSpotlightTarget('ais-live-vessels') &&
          !state.feed?.loading
        ) {
          if (
            (state.feed?.appliedGeneration || 0) > 0 &&
            feedCoversActiveSpotlight(state.feed)
          ) {
            beginSpotlightReconcile('ais-live-vessels');
            endSpotlightReconcile('ais-live-vessels');
          } else {
            clearSpotlightLayerCount('ais-live-vessels');
          }
        }
      }
      if (focusPass) {
        state.activeFocusCount = 0;
        state.focusTransitioning = false;
        releaseContinuousRender('ais-vessels');
      }
      return;
    }

    const query = state.viewer ? findQuery(state.viewer) : null;
    syncCockpitSubjectIcon();
    if (regularPass) {
      // Candidate construction stays on the original 800 ms selector cadence.
      // The 80 ms focus-only pass below never allocates label candidates.
      // Icons cull and rotate on the GPU; this pass only picks the cards and
      // remembers which vessels the horizon leaves in view for focus.
      if (pose) vesselState._lastCamPoseSig = poseSignature(pose);
      const aidsWereHidden = lastAidsHidden;
      lastAidsHidden = areAidsHidden(pose);
      // The pass's own camera reading, for what asks for its ground below.
      if (pose) noteGroundEye(pose);
      // Down to where stations are drawn: their ground is asked for now.
      if (aidsWereHidden && !lastAidsHidden)
        warmStationGround(state.records.all);
      const occluder = makeOccluder(pose);
      const labelCandidates = [];
      // The time the clock pass drew (a playing clock's time moves on within
      // the frame), so only vessels it did not reach are moved.
      const catchUpAtMs = worldMs === null ? null : (clockPassAtMs ?? worldMs);
      let cameIntoView = false;
      // The chips' counts, taken in the pass that visits every record.
      const categoryCounts = new Map();
      const all = state.records.all;
      const total = all.length;

      // Smooth screen-space overlap thinning (HAL-1237): only hides a vessel
      // icon when its screen position actually overlaps a higher-priority
      // vessel, eliminating the old 140 km cube-sphere cliff while keeping
      // dense ports and straits crisp at orbital height.
      const heightM = pose?.height ?? NaN;
      if (Number.isFinite(heightM)) {
        vesselState._thinHigh = vesselState._thinHigh
          ? heightM > VESSEL_SMALL_TYPES_BACK_M
          : heightM >= VESSEL_SMALL_TYPES_FROM_M;
      }
      const canvas = state.viewer ? canvasOf(state.viewer) : null;
      const viewW = Number(canvas?.clientWidth) || 0;
      const viewH = Number(canvas?.clientHeight) || 0;
      const thinner = vesselState._thinner;
      const thinActive =
        heightM >= VESSEL_THIN_ALL_BELOW_M &&
        Boolean(query && pose?.position && viewW > 0 && viewH > 0);
      if (thinActive) {
        thinner.begin(total);
        thinner.keepMask.fill(1, 0, total);
        ensureThinBuffers(total);
        thinMovedMask.fill(0, 0, total);
        const cats = vesselState.categories;
        // Only lift high-altitude small-craft/moored suppression when the
        // operator narrowed out all primary shipping categories.
        const primaryCategoriesShown =
          !cats ||
          cats.tankers !== false ||
          cats.cargo !== false ||
          cats.passenger !== false;
        const suppressSmallTypes =
          vesselState._thinHigh && primaryCategoriesShown;
        const spotlightOn =
          hasLayerSpotlight('ais-live-vessels') || hasLayerSpotlight('vessels');
        const focusVesselId =
          focusTarget?.ownerLayer === 'ais-live-vessels' ||
          focusTarget?.ownerLayer === 'vessels'
            ? focusTarget.id
            : null;
        const hashCache = vesselState._thinningHashes;
        const shrink = vesselHeightShrink(heightM);
        const placementNowMs = services.placement
          ? vesselState._aisRuntime.now()
          : 0;
        let projCount = 0;

        for (let i = 0; i < total; i += 1) {
          const record = all[i];
          const visual = getVisual(record);
          const cls = recordClass(record);
          if (
            !categoryShown(record, visual, cls) ||
            !seenYet(record) ||
            isAidCulled(record, lastAidsHidden, cls) ||
            vesselSpotlightHidden(record)
          ) {
            continue;
          }
          let pos = visual.position;
          let cullPos = visual.cullPosition;
          // Hidden/thinned vessels are skipped by placement & clock passes:
          // sample their current live placement into scratch buffers without
          // GPU writes so departing vessels reappear cleanly once clear.
          if (visual.thinned || !visual.visible) {
            const placed =
              worldMs !== null
                ? vesselPositionAt(record, worldMs)
                : services.placement
                  ? (services.placement.place(record.id, placementNowMs) ??
                    record)
                  : record;
            const liveLat = placed?.lat ?? record.latitude;
            const liveLon = placed?.lon ?? record.longitude;
            if (
              Number.isFinite(liveLat) &&
              Number.isFinite(liveLon) &&
              (liveLat !== visual.drawnLat || liveLon !== visual.drawnLon)
            ) {
              const liveH = anchorHeightM(
                liveLat,
                liveLon,
                VESSEL_LIFT_M,
                record,
              );
              fromDegreesInto(liveLon, liveLat, liveH, _vesselThinPos);
              liftedForHorizonInto(_vesselThinPos, _vesselThinCull);
              pos = _vesselThinPos;
              cullPos = _vesselThinCull;
              thinMovedMask[i] = 1;
              thinMovedLat[i] = liveLat;
              thinMovedLon[i] = liveLon;
            }
          }
          // Shown and seen were checked above: only the horizon is left.
          if (!pos || !isVisible(cullPos, occluder)) {
            continue;
          }
          const p3 = projCount * 3;
          thinSlots[projCount] = i;
          thinWorldXyz[p3] = pos.x;
          thinWorldXyz[p3 + 1] = pos.y;
          thinWorldXyz[p3 + 2] = pos.z;
          thinDistM[projCount] = distance(pose.position, pos);
          projCount += 1;
        }

        if (projCount > 0) {
          if (typeof query.projectMany === 'function') {
            query.projectMany(
              thinWorldXyz.subarray(0, projCount * 3),
              thinScreenXy,
            );
          } else {
            for (let k = 0; k < projCount; k += 1) {
              const p3 = k * 3;
              _vesselThinPos.x = thinWorldXyz[p3];
              _vesselThinPos.y = thinWorldXyz[p3 + 1];
              _vesselThinPos.z = thinWorldXyz[p3 + 2];
              const s = query.project(_vesselThinPos);
              thinScreenXy[k * 2] = s ? s.x : Number.NaN;
              thinScreenXy[k * 2 + 1] = s ? s.y : Number.NaN;
            }
          }
        }

        for (let k = 0; k < projCount; k += 1) {
          const sx = thinScreenXy[k * 2];
          const sy = thinScreenXy[k * 2 + 1];
          if (!(sx >= 0 && sx <= viewW && sy >= 0 && sy <= viewH)) continue;

          const slot = thinSlots[k];
          const record = all[slot];
          const visual = getVisual(record);
          const pinned =
            record === state.selectedRecord ||
            record.id === state.cockpitSubjectId ||
            Boolean(visual.modelOwnsVisual) ||
            (focusVesselId != null &&
              (record.id === focusVesselId || record.mmsi === focusVesselId)) ||
            (spotlightOn &&
              (isSpotlightMatch('ais-live-vessels', record.id, record) ||
                (record.mmsi &&
                  isSpotlightMatch('ais-live-vessels', record.mmsi, record)) ||
                isSpotlightMatch('vessels', record.id, record) ||
                (record.mmsi &&
                  isSpotlightMatch('vessels', record.mmsi, record))));
          const { fixed, shipKind } = recordClass(record);
          const kind = fixed ? 'other' : shipKind;
          // Exempt naval/military vessels, primary shipping classes, and large
          // hulls (>= 100 m) from moored small-craft hiding at orbital height.
          const isLargeOrPrimary =
            kind === 'military' ||
            kind === 'tanker' ||
            kind === 'cargo' ||
            kind === 'passenger' ||
            (Number.isFinite(record.length) && record.length >= 100);
          const isMooredSmall =
            !isLargeOrPrimary && record.speed !== null && record.speed <= 0.5;
          const smallType =
            suppressSmallTypes &&
            (fixed ||
              kind === 'pleasure' ||
              kind === 'sailing' ||
              kind === 'fishing' ||
              kind === 'tug' ||
              isMooredSmall);
          const idKey = record.id || visual.iconId;
          let hash = hashCache.get(idKey);
          if (hash === undefined) {
            hash = contactThinningHash(idKey);
            hashCache.set(idKey, hash);
          }
          const rank = computeVesselThinningRank(record, kind, fixed);
          const sizePx =
            SHIP_ICON_PX *
            shipScale(record) *
            shrink *
            iconNearFarScale(VESSEL_SCALE_BY_DISTANCE, thinDistM[k]);
          thinner.add(
            slot,
            idKey,
            sx,
            sy,
            sizePx,
            rank,
            hash,
            pinned,
            smallType,
          );
        }
        thinner.solve(VESSEL_THIN_OVERLAP, _vesselThinOut);
      }
      const keepMask = thinner.keepMask;

      const spotlightTargeted = layerMatchesSpotlightTarget('ais-live-vessels');
      const canReconcileSpotlight = spotlightTargeted && !state.feed?.loading;
      let spotlightMatchedCount = 0;
      if (canReconcileSpotlight) beginSpotlightReconcile('ais-live-vessels');
      let anySpotlightVisibilityFlip = false;

      for (let i = 0; i < total; i += 1) {
        const record = all[i];
        const cls = recordClass(record);
        const { category } = cls;
        categoryCounts.set(category, (categoryCounts.get(category) || 0) + 1);
        const visual = getVisual(record);
        if (canReconcileSpotlight) {
          const primaryId = record.id ?? record.mmsi;
          const aliasId =
            record.mmsi != null && record.mmsi !== primaryId
              ? record.mmsi
              : null;
          if (spotlightVisit('ais-live-vessels', primaryId, record, aliasId)) {
            spotlightMatchedCount += 1;
          }
        }
        if (visual.groundWatched) {
          // Its ground is asked for and read where it is drawn; one moved
          // with no poll behind it has no drawn place (NaN): at its report's.
          const drawn =
            Number.isFinite(visual.drawnLat) &&
            Number.isFinite(visual.drawnLon);
          const groundLat = drawn ? visual.drawnLat : record.lat;
          const groundLon = drawn ? visual.drawnLon : record.lon;
          // Its ground not known yet is asked for (`askGround`: once a poll a
          // cell), also for a row a partial poll kept without placing it
          // again: a search-and-rescue aircraft the camera came near
          // (aircraftGroundWanted), a station not hidden at this camera
          // height (stationGroundHeld). Its cell arriving places it below.
          if (
            !Number.isFinite(visual.groundM) &&
            (cls.kind === 'aircraft'
              ? aircraftGroundWanted(record, groundLat, groundLon)
              : !stationGroundHeld(record))
          )
            askGround(groundLat, groundLon);
          // The ground under it changed since it was placed (its cell
          // arrived, or a reading of the drawn tiles replaced the bare
          // earth), or it has no drawn place: it is placed again now, not at
          // the next poll.
          if (
            (!drawn &&
              Number.isFinite(groundLat) &&
              Number.isFinite(groundLon)) ||
            groundFloor.cachedGroundFloor(groundLat, groundLon) !==
              visual.groundM
          ) {
            prepareRecordVisual(record);
            syncRecordIcon(record);
          }
        }
        const wasVisible = visual.visible;
        const aidHidden = isAidCulled(record, lastAidsHidden, cls);
        const spotlightHidden = vesselSpotlightHidden(record);
        const spotlightHiddenFlipped =
          Boolean(visual.spotlightHidden) !== spotlightHidden;
        visual.spotlightHidden = spotlightHidden;
        if (spotlightHiddenFlipped) anySpotlightVisibilityFlip = true;
        const spotlightHighlighted = vesselSpotlightHighlighted(record);
        const spotlightHighlightedFlipped =
          Boolean(visual.spotlightHighlighted) !== spotlightHighlighted;
        visual.spotlightHighlighted = spotlightHighlighted;
        const thinned = thinActive && keepMask[i] === 0;
        const thinFlipped = Boolean(visual.thinned) !== thinned;
        visual.thinned = thinned;
        let movedOnReveal = false;
        if (
          !thinned &&
          !spotlightHidden &&
          thinActive &&
          thinMovedMask[i] === 1
        ) {
          moveRecordVisual(record, visual, thinMovedLat[i], thinMovedLon[i]);
          movedOnReveal = !segmentsOn();
        }
        visual.visible =
          !aidHidden &&
          !thinned &&
          !spotlightHidden &&
          isVisible(visual.cullPosition, occluder, record, visual, cls);
        // One that comes into view was not placed while hidden.
        if (visual.visible && wasVisible === false) cameIntoView = true;
        // One in view that the clock passes have not moved to the time yet
        // (a seek while paused shows it before its turn) is moved there and
        // judged again: no later pass would move it while the clock rests.
        if (
          visual.visible &&
          catchUpAtMs !== null &&
          catchUpVisual(record, catchUpAtMs)
        )
          visual.visible =
            !aidHidden &&
            !thinned &&
            !spotlightHidden &&
            isVisible(visual.cullPosition, occluder, record);
        // A vessel the time drawn reaches (or leaves), a buoy crossing the
        // 45 km altitude ceiling, a contact crossing an altitude-thinning
        // tier, or a spotlight isolate/exclude flip shows (or hides) its icon.
        if (
          !movedOnReveal &&
          (visual.seen !== seenYet(record) ||
            visual.aidHidden !== aidHidden ||
            thinFlipped ||
            spotlightHiddenFlipped ||
            spotlightHighlightedFlipped)
        )
          syncRecordIcon(record);
        if (visual.visible) labelCandidates.push(record);
      }
      if (canReconcileSpotlight) {
        if (
          spotlightMatchedCount > 0 ||
          feedCoversActiveSpotlight(state.feed)
        ) {
          endSpotlightReconcile('ais-live-vessels');
        } else {
          clearSpotlightLayerCount('ais-live-vessels');
        }
      }
      if (anySpotlightVisibilityFlip) modelCandidatesAtMs = -Infinity;
      if (cameIntoView) placeNow();
      setCategoryCounts(categoryCounts);
      updateClusteredLabels(labelCandidates);
    }
    if (focusPass && query && pose) {
      const result = applyVesselFocusDeemphasis({
        records: state.records.all,
        target: focusTarget,
        previousActiveCount:
          state.activeFocusCount || (state.focusTransitioning ? 1 : 0),
        nowMs: now,
        screenPositionFor: (position) => query.project(position),
        cameraDistanceFor: (position) => distance(pose.position, position),
      });
      state.activeFocusCount = result.activeCount;
      state.focusTransitioning = result.transitioning;
      // Drawn while emphasis changes, at the rate fades draw elsewhere;
      // settled dimmed sprites release the hold until focus changes again.
      if (result.transitioning)
        holdContinuousRender('ais-vessels', { maxFps: VESSEL_FOCUS_FPS });
      else releaseContinuousRender('ais-vessels');
    }
  }

  /**
   * The shared focus target appeared, changed or cleared: a layer whose
   * emphasis had settled (and let go of its hold) gets the focus pass it
   * would have had at its own cadence. Due now, one frame is asked for;
   * not yet, the hold it had while emphasis could change is taken until the
   * pass runs, which lets go again once nothing changes.
   */
  function wakeFocusPass() {
    if (!state.feed.enabled) return;
    if (
      !state.focusTransitioning &&
      !focusPassIsNeeded(
        getFocusTarget(),
        state.activeFocusCount,
        'ais-live-vessels',
      )
    )
      return;
    const now = focusNowMs(performance.now());
    if (now - state.lastFocusUpdate >= FOCUS_UPDATE_MS)
      governorRequestRender('ais-vessels-focus');
    else holdContinuousRender('ais-vessels', { maxFps: VESSEL_FOCUS_FPS });
  }

  /**
   * Apply focus emphasis to vessel icons through their items' `focus`
   * (narrow always-visible amendment: the ship chevron remains present at the
   * non-zero floor while it competes with the tracked target). Kept as a
   * production wire seam so the animation/deadband contract can be tested
   * without a renderer.
   * @param {object} input
   * @param {object} [input.icons] The icon book (defaults to the layer's).
   * @returns {{writes:number,transitioning:boolean,activeCount:number,ran:boolean}}
   */

  function applyVesselFocusDeemphasis({
    records,
    icons = state.icons,
    target,
    previousActiveCount = 0,
    nowMs,
    screenPositionFor,
    cameraDistanceFor,
    params,
  }) {
    if (!focusPassIsNeeded(target, previousActiveCount, 'ais-live-vessels')) {
      return { writes: 0, transitioning: false, activeCount: 0, ran: false };
    }
    let writes = 0;
    let transitioning = false;
    let activeCount = 0;
    // The eye and the canvas are the same for every vessel in the pass: read
    // once, not per vessel (the height read can force a layout).
    const pose = state.viewer ? findCamera(state.viewer)?.pose() : null;
    const viewportHeight = Number(canvasOf(state.viewer)?.clientHeight) || 0;
    for (const record of records || []) {
      const visual = getVisual(record);
      const id = visual?.iconId;
      const item = icons?.item(id);
      const position = item ? drawnPositionNow(record) : visual?.position;
      if (!item || !position) continue;
      const sprite = item.meta;
      // Most of a worldwide feed sits behind the horizon. A hidden icon with
      // no pending focus state at full emphasis would advance to exactly what
      // it already is, so skip it instead of paying its distance and state
      // work every 80 ms while anything is tracked.
      if (
        !visual.visible &&
        spriteFocusAtRest(sprite) &&
        !focusAlphaNeedsWrite(icons.focus(id), 1, params)
      )
        continue;
      // The sprite's size as drawn at its range from the eye: its scale by
      // distance, then grown to the hull's true size when that is larger.
      const cameraDistance = cameraDistanceFor(position);
      const rangeScale =
        nearFarScalarValueAtDistance?.(item.scaleByDistance, cameraDistance) ??
        1;
      let widthPx = item.size[0] * (item.scale ?? 1) * rangeScale;
      let heightPx = item.size[1] * (item.scale ?? 1) * rangeScale;
      if (item.trueSizeM > 0 && pose && viewportHeight > 0) {
        const mpp = cssMetersPerPixel(pose, position, viewportHeight);
        if (mpp > 0) {
          widthPx = iconDrawnPx(widthPx, item.trueSizeM, mpp);
          heightPx = iconDrawnPx(heightPx, item.trueSizeM, mpp);
        }
      }
      const focus = advanceSpriteFocus(sprite, {
        // Hidden/far-side icons still finish any pending release so the active
        // count remains truthful and they cannot reappear with stale dim alpha.
        screenPosition: visual.visible ? screenPositionFor(position) : null,
        cameraDistance,
        nowMs,
        target,
        params,
        // Vessel artwork is scaled by class & distance (or true-size hull when zoomed in).
        // Including the rendered extent prevents edge-overlap misses.
        spriteHalfWidthPx: widthPx * 0.5,
        spriteHalfHeightPx: heightPx * 0.5,
        layerId: 'ais-live-vessels',
        entityId: record.id ?? id,
        record,
      });
      transitioning ||= focus.transitioning;
      if (focus.active) activeCount += 1;
      // Settled, it is drawn at exactly where it settled (`desired`): the
      // pass that settles it may be the last until focus changes again, so
      // no difference inside the write deadband is left on screen.
      const factor = focus.transitioning ? focus.factor : focus.desired;
      const currentFocus = icons.focus(id);
      if (
        focusAlphaNeedsWrite(currentFocus, factor, params) ||
        (!focus.transitioning && currentFocus !== factor)
      ) {
        icons.setFocus(id, factor);
        writes += 1;
      }
    }
    return { writes, transitioning, activeCount, ran: true };
  }

  /** The ellipsoid's horizon from the eye, or null with no camera. */
  function makeOccluder(
    pose = state.viewer ? findCamera(state.viewer)?.pose() : null,
  ) {
    return pose?.position ? horizonFrom(pose.position) : null;
  }

  function isVisible(cullPosition, occluder, record, visual, cls) {
    if (record && (!seenYet(record) || !categoryShown(record, visual, cls)))
      return false;
    if (!cullPosition || !occluder) return true;
    return occluder.isPointVisible(cullPosition);
  }

  /** Whether a vessel is there at the time drawn: following the clock, not
   * more than TIMELINE_UNSEEN_MS before its first fix, where the snapshots
   * loaded tell (`knowsAt`); past them it is held at its first fix until
   * the snapshot for the time lands. */
  function seenYet(record) {
    const first = record.fixes?.[0];
    if (!first || !followsClock(vesselState)) return true;
    const nowMs = vesselState.worldNow();
    return (
      nowMs >= first.atMs - TIMELINE_UNSEEN_MS ||
      vesselState.timeline?.knowsAt?.(nowMs) === false
    );
  }

  /**
   * Source selector for the shared world-overlay pipeline: the
   * grid declutter picks which vessels get cards — one winner per screen-space
   * grid cell, priority-ranked, capped — and publishes presentation entries to
   * the host, which owns projection, final placement, fade and paint. Runs on the
   * throttled visibility pass and forced refreshes, never per frame. The
   * selected vessel always gets its full-detail card, even when horizon-culled
   * from the ambient candidates; its protected entry bypasses ambient quotas.
   * @param {Array<Object>} records - Horizon-visible vessel records.
   */

  /**
   * Publish the click-selected vessel's full-detail card to the shared
   * world-overlay host. Ambient vessels no longer emit legacy dark 2-line
   * cards — they speak the unified Glass Shelf / Cockpit Glass language via
   * Detection (same as Flights and Transit).
   * @param {Array<Object>} _records - Unused ambient candidates (retained in signature for callers/tests).
   */

  function updateClusteredLabels(_records) {
    const selected = state.selectedRecord;
    // From the bridge, the selected vessel is the viewer; its card would be
    // pinned to the camera position. A selected station whose ground is not
    // known is not drawn, so it has no card until its ground lands.
    const selectedCarded =
      selected &&
      selected.id !== state.cockpitSubjectId &&
      getVisual(selected).groundUnknown !== true;
    const entries = selectedCarded
      ? [components.cards.buildSelectedVesselCard(selected)]
      : [];
    carded.clear();
    if (selectedCarded) carded.add(selected);
    state.activeLabelCount = entries.length;
    publishVesselOverlayEntries(entries);
  }

  /**
   * Publish a complete, bounded source snapshot to the shared host. The source
   * selector remains authoritative for the 118 px grid and 150 px separation;
   * the host then composes this demand with sibling ambient-card sources.
   * @param {Object[]} entries Formatted vessel card entries.
   */

  function publishVesselOverlayEntries(entries) {
    const canvas = canvasOf(state.viewer);
    const width = Number(canvas?.clientWidth) || 0;
    const height = Number(canvas?.clientHeight) || 0;
    const ambientLimit = vesselOverlayCohortLimit(
      width,
      height,
      labelRowLimit(),
    );
    vesselState._vesselOverlayHost.setEntries(
      VESSEL_OVERLAY_SOURCE_ID,
      entries.map((entry) => {
        const card = applyVesselOverlayPolicy(
          entry,
          VESSEL_CARD_FADE_DISTANCE_M,
        );
        if (!card.interactive) return card;
        const id = vesselIdFromEntry(card.id);
        const mmsi = state.records.byId.get(id)?.mmsi || '';
        return {
          ...card,
          accessibilityLabel: mmsi
            ? t('Focus vessel {name}, MMSI {mmsi}', { name: card.title, mmsi })
            : t('Focus {label}', { label: card.title }),
          activate: () => {
            const record = state.records.byId.get(id);
            if (!record || !categoryShown(record)) return false;
            return components.selection.selectAndFocusVessel(record);
          },
        };
      }),
      {
        cohortLimit: Math.max(1, ambientLimit),
        collisionCapacity: ambientLimit,
        moving: false,
      },
    );
  }

  function labelPriority(record, selected) {
    if (record === selected) return 100000;
    let score = 0;
    if (
      hasRealName(record) &&
      !/^MMSI\s*\d+$/i.test(String(record.name).trim())
    )
      score += 1000;
    if (record.speed !== null)
      score += Math.min(400, Math.max(0, record.speed) * 20);
    if (record.heading !== null || record.course !== null) score += 80;
    if (record.type) score += 40;
    return score;
  }

  function setVisible(show) {
    if (state.icons) state.icons.show = show;
    fleetModels?.setVisible(show);
    if (!show && fleetModels) {
      fleetModels.clear();
      for (const item of modelItems.values()) {
        const visual = getVisual(item.record);
        visual.modelOwnsVisual = false;
        visual.dissolve = undefined;
        syncRecordIcon(item.record);
      }
      modelItems.clear();
    }
    vesselState._vesselOverlayHost.setVisible(VESSEL_OVERLAY_SOURCE_ID, show);
  }
  return {
    getVisual,
    warmStationGround,
    iconPosition,
    drawnPositionNow,
    forgetClockStep,
    prepareRecordVisual,
    anchorPosition,
    resetRecordVisuals,
    renderRowLimit,
    ensureCollections,
    disposeCollections,
    addRecordPrimitives,
    syncRecordIcon,
    syncLiveRecordIfChanged,
    removeRecordPrimitives,
    categoryShown,
    categoryOf,
    anchorHeightM,
    overGround,
    trailVertexAt,
    sampleStationGround,
    newGroundPoll,
    forgetStationGround,
    isAirborneMark: (record) => recordClass(record).kind === 'aircraft',
    isGroundStation: onGround,
    applyCategoryVisibility,
    sizeDetectionBracket,
    installRuntime,
    updateVisibility,
    wakeFocusPass,
    cancelTrailingVisibilityPass,
    cancelPlacementFrame,
    followPlacements,
    followClock,
    readVesselNow,
    syncSegments,
    applyVesselFocusDeemphasis,
    makeOccluder,
    updateClusteredLabels,
    labelPriority,
    setVisible,
    destroyModels,
  };
}
