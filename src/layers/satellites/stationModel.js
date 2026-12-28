import { eciToGeodetic, gstime, propagate } from 'satellite.js';
import { fromRadiansInto } from '../../geo/ellipsoid.js';
import { eastNorthUpInto } from '../../geo/frames.js';
import { orbitShellKm } from './orbitShell.js';
import {
  copyInto,
  distance,
  hypot3,
  smoothstep,
  vec,
} from '../../geo/vector.js';
import {
  canvasOf,
  drawOf,
  findCamera,
  rendererOf,
} from '../../render/rendererOf.js';
import {
  ORBIT_CLOSE_ALPHA_FLOOR,
  stationTrackedOn,
  UNDOCK_RADIUS_FACTOR,
} from './policy.js';
import { pointInto } from './pointInto.js';

/**
 * A space station as a 3D model when the camera is close, driven by a
 * description of the station (`StationModelSpec`): the ISS (issModel.js) and
 * Tiangong (tiangongModel.js) are two instances of this one factory. Far out
 * the dot stays: the model and the dot (ambient and tracked) split the
 * distance range, so exactly one of them draws (the model by the display
 * range on its draw item, the dots by the display range the rendering part
 * puts on theirs). The model is one item of a `models` set on the
 * renderer's draw port, asked for on first need and only if the station is
 * shown, and posed every frame from its own SGP4 sample (the dot moves once
 * a second, which at model range would show as a jump).
 *
 * The moving parts (the joint driver, `createArticulation`) write node
 * matrices into this part's node poses, as they would into a model's nodes;
 * those poses are the draw item's `nodes`, which the renderer applies to the
 * model's named glTF nodes.
 *
 * @typedef {object} StationModelSpec
 * @property {string} key Short id ('iss', 'tiangong'): the STATION
 *   description's key and the LIVE section's `station:<key>` subject key.
 * @property {string} label The station's name, for log lines.
 * @property {number} norad The catalog entry the model stands at.
 * @property {string} modelUrl Asset path, resolved with `resolveAsset`.
 * @property {string} [farModelUrl] The same model with small textures, drawn
 *   while the station is not tracked and `STATION_FULL_MODEL_M` or more away,
 *   and always on a phone.
 * @property {number} scale The file's units to meters.
 * @property {number} minPx The model is never drawn smaller than this.
 * @property {number} maxDistanceM Within this camera distance the model
 *   replaces the dot.
 * @property {number} orbitHideM Reference distance for dimming the station's
 *   orbit ring up close down to `ORBIT_CLOSE_ALPHA_FLOOR`.
 * @property {number} cardClearM How many meters of the station the tracked
 *   card keeps clear of.
 * @property {number} companionRadiusM Objects within this of the station,
 *   orbit against orbit, are docked to it.
 * @property {number} companionCoarseM Only dots within this are checked.
 * @property {number} [companionShellMarginKm] How far apart, beyond the
 *   docked radius, two orbits' shells must be for an object to be passed
 *   over by the scan. Default `COMPANION_SHELL_MARGIN_KM`; Infinity passes
 *   nothing over.
 * @property {number} companionScanMs How often the docked set is rescanned.
 * @property {readonly string[]} localAxes Which flight axis each of the
 *   model's local axes points along (see ISS_MODEL_LOCAL_AXES).
 * @property {(noradId: number, entry: object|undefined) => boolean} isModule
 *   Whether a catalog entry at the station is one of its own modules (the
 *   ISS's Nauka, Tiangong's labs) rather than a visiting vehicle.
 * @property {() => object} createArticulation The joint driver
 *   (`update(nodes, date, position, axes)`, `reset()`, and what the STATION
 *   section calls). `nodes` has a model's `ready` and `getNode(name)`, each
 *   node taking a `matrix`.
 * @property {(() => {pose: () => object|null, touch: () => void,
 *   status: () => object, destroy: () => void})|null} createTelemetry A
 *   telemetry feed for the joints, or null for computed angles only.
 * @property {((input: {key: string|null, centre: {x: number, y: number, z: number},
 *   axes: {x: number[], y: number[], z: number[]},
 *   name: (noradId: number|null) => string|null,
 *   entry: (noradId: number|null) => number|null,
 *   dockedVehicle: number|null}) => object|null)|null} cockpitMount The
 *   Cockpit camera's views on the model, or null when the station has none.
 * @property {(() => void)|null} syncOrbit Puts the station's ring back to
 *   its own rules on leaving the close-up; null for the layer's orbit toggle
 *   (a ring that exists only while the station is tracked).
 * @property {number} [unloadAfterMs] How long the model may go undrawn (out
 *   of range, or hidden) before its draw set is released and its GPU memory
 *   with it; asked for again on the next approach. Default one minute.
 * @property {number} [retryAfterMs] How long after a failed load the model
 *   is released and asked for again. Default 30 s.
 */

/**
 * Within this camera distance (or tracked) a station draws its full model,
 * where it has a far one: far outside what makes the station larger than its
 * least size on screen, so the full textures are in before they can be seen.
 */
export const STATION_FULL_MODEL_M = 50_000;
/** The full model is kept until this far, so a camera at the edge swaps once. */
const STATION_FULL_MODEL_KEEP_M = 75_000;

/** Whether this is a phone or another touch-only screen. */
function onPhone() {
  return Boolean(
    globalThis.document?.body?.classList?.contains('mobile-shell') ||
    globalThis.matchMedia?.('(pointer: coarse) and (hover: none)')?.matches,
  );
}

/** Default `unloadAfterMs`: a minute undrawn releases the model. */
const STATION_MODEL_UNLOAD_AFTER_MS = 60_000;
/**
 * A model that failed to load is released after this and asked for again
 * on the next frame in range (the renderer retries a load only on an
 * update, and a model that is not ready is not sent).
 */
const STATION_MODEL_RETRY_AFTER_MS = 30_000;

/**
 * Margin of the docked scan's shell test (`_buildShellSkips`): an object is
 * passed over only when its orbit's shell and the station's are more than
 * the docking radius and this apart. The shells (orbitShell.js) bound the
 * mean-element radii, SGP4's drag, its J3 term and, for deep-space orbits,
 * the lunar and solar terms; what is left is the short-period J2 terms, the
 * gap between Kozai and Brouwer mean motion and the resonance terms of 12
 * and 24 hour orbits over the elements' age (at most seven days). Measured
 * over ±7 days, those take a near-Earth object at most about 10 km outside
 * its shell (an equatorial orbit sits under its mean radius) and leave
 * deep-space orbits inside theirs, so at most about 20 km for a pair; 100 km
 * covers that five times. With no margin at all, orbits just beyond the
 * radius are missed (companionShell.test.mjs).
 */
export const COMPANION_SHELL_MARGIN_KM = 100;
/**
 * A shell list holds while the scanned time stays within this of the time
 * it was built at, and is built again beyond it (the shells widen with the
 * time from the elements' epoch).
 */
const COMPANION_SHELL_HORIZON_MS = 6 * 3_600_000;

/** Default apparent pixel size matching the ISS hero dot at `maxDistanceM`. */
export const STATION_DOT_MATCH_PX = 18;
/** Tracked satellite dot outer diameter (14 px fill + 2×2 px outline). */
const TRACKED_DOT_MATCH_PX = 18;
/** Fraction of `maxDistanceM` where the station dot finishes fading out over the model. */
export const STATION_DOT_FADE_NEAR_RATIO = 0.78;
/** Fraction of `maxDistanceM` where the station model reaches full `spec.minPx`. */
export const STATION_MIN_PX_FULL_RATIO = 0.5;
/** Orbit ring close-up fade band relative to `spec.orbitHideM`. */
const ORBIT_FADE_FAR_RATIO = 1.4;
const ORBIT_FADE_NEAR_RATIO = 0.45;
/** Within this multiple of `spec.orbitHideM`, turn the station's ring every frame. */
const ORBIT_SMOOTH_ROTATE_RATIO = 2.0;

/**
 * Continuous logarithmic `minPixelSize` for a space station model: starts at
 * `dotMatchPx` (matching the station's own on-screen dot size at `maxDistanceM`)
 * and ramps smoothly to `maxMinPx` (e.g. 72 px) by `maxDistanceM * 0.5`
 * (covering the ~726 km tracked view), eliminating the abrupt pop at `maxDistanceM`.
 * @param {number} distanceM Camera-to-station distance, metres.
 * @param {number} maxMinPx Full hero `minPixelSize` (`spec.minPx`).
 * @param {number} maxDistanceM Outer model display distance (`spec.maxDistanceM`).
 * @param {number} [dotMatchPx] Apparent pixel diameter of the dot at `maxDistanceM`.
 * @returns {number}
 */
export function stationMinPixelSize(
  distanceM,
  maxMinPx,
  maxDistanceM,
  dotMatchPx = STATION_DOT_MATCH_PX,
) {
  const startPx =
    Number.isFinite(dotMatchPx) && dotMatchPx > 0
      ? dotMatchPx
      : STATION_DOT_MATCH_PX;
  const dotPx = Math.min(maxMinPx, startPx);
  const nearM = maxDistanceM * STATION_MIN_PX_FULL_RATIO;
  if (!(distanceM > nearM) || !(maxDistanceM > nearM) || !(dotPx > 0))
    return maxMinPx;
  if (distanceM >= maxDistanceM) return dotPx;
  const t = smoothstep(
    Math.log(nearM),
    Math.log(maxDistanceM),
    Math.log(distanceM),
  );
  if (t <= 0) return maxMinPx;
  if (t >= 1) return dotPx;
  return Math.exp(
    Math.log(maxMinPx) + (Math.log(dotPx) - Math.log(maxMinPx)) * t,
  );
}

/**
 * Smooth dot opacity factor in `[0, 1]` over the station's overlap band
 * `[maxDistanceM * STATION_DOT_FADE_NEAR_RATIO, maxDistanceM]`.
 * @param {number} distanceM
 * @param {number} maxDistanceM
 * @returns {number}
 */
export function stationDotFadeAlpha(distanceM, maxDistanceM) {
  const nearM = maxDistanceM * STATION_DOT_FADE_NEAR_RATIO;
  if (!(distanceM > nearM)) return 0;
  if (distanceM >= maxDistanceM) return 1;
  return smoothstep(
    Math.log(nearM),
    Math.log(maxDistanceM),
    Math.log(distanceM),
  );
}

/**
 * Whether a station model may be drawn: the dot's own rules (layer on, points
 * on, the station loaded and its class shown or the station tracked). The
 * Cockpit rides a station from views on its model, so the model stays
 * drawn then.
 * @param {{enabled: boolean, showPoints: boolean, hasStation: boolean,
 *   classVisible: boolean, tracked: boolean}} input
 * @returns {boolean}
 */
export function stationModelShouldShow({
  enabled,
  showPoints,
  hasStation,
  classVisible,
  tracked,
}) {
  return (
    Boolean(enabled) &&
    Boolean(showPoints) &&
    Boolean(hasStation) &&
    (Boolean(classVisible) || Boolean(tracked))
  );
}

/**
 * A station's three flight axes, each a unit vector as `[x, y, z]`. A class,
 * not an object literal: a literal `{x, y, z}` would share the hidden class
 * of every `{x, y, z}` vector (`vec()`), and holding arrays in it would turn
 * their number fields into boxed ones, so that every vector write anywhere
 * allocated.
 */
class FlightAxes {
  constructor() {
    this.x = [0, 0, 0];
    this.y = [0, 0, 0];
    this.z = [0, 0, 0];
  }
}

/**
 * A station's flight axes in the Earth-fixed frame, from one SGP4 state: a
 * station normally flies "+XVV", its modules along the velocity, the truss or
 * labs across the orbit plane, the same side always to the Earth. Returned
 * as the model's local axes: x along-track, y the orbit normal, z zenith
 * (away from the Earth's centre).
 * @param {{x:number,y:number,z:number}} positionEcef Earth-fixed position.
 * @param {{x:number,y:number,z:number}} velocityEcefAxes Inertial velocity,
 *   turned onto the Earth-fixed axes (direction only matters).
 * @returns {{x:number[], y:number[], z:number[]}|null} Unit vectors, or null
 *   for a degenerate state (zero position or velocity along it).
 */
export function stationFlightAxes(positionEcef, velocityEcefAxes) {
  const axes = new FlightAxes();
  return flightAxesInto(
    positionEcef.x,
    positionEcef.y,
    positionEcef.z,
    velocityEcefAxes.x,
    velocityEcefAxes.y,
    velocityEcefAxes.z,
    axes,
  )
    ? axes
    : null;
}

/**
 * `stationFlightAxes` into `out`'s arrays, from the position and velocity as
 * numbers: the same steps in the same order (the zenith as the position's
 * unit, the orbit normal as the unit of position × velocity, along-track as
 * normal × zenith), so the same numbers.
 * @param {{x:number[], y:number[], z:number[]}} out
 * @returns {boolean} False for a degenerate state, `out` then left part
 *   written.
 */
function flightAxesInto(px, py, pz, vx, vy, vz, out) {
  const { x, y, z } = out;
  const rn = hypot3(px, py, pz);
  if (!(rn > 0)) return false;
  z[0] = px / rn;
  z[1] = py / rn;
  z[2] = pz / rn;
  const nx = py * vz - pz * vy;
  const ny = pz * vx - px * vz;
  const nz = px * vy - py * vx;
  const nn = hypot3(nx, ny, nz);
  if (!(nn > 0)) return false;
  y[0] = nx / nn;
  y[1] = ny / nn;
  y[2] = nz / nn;
  x[0] = y[1] * z[2] - y[2] * z[1];
  x[1] = y[2] * z[0] - y[0] * z[2];
  x[2] = y[0] * z[1] - y[1] * z[0];
  return true;
}

/**
 * Turn an inertial (TEME) vector onto the Earth-fixed axes at `gmst`: the same
 * rotation `eciToGeodetic` applies to the position.
 * @param {{x:number,y:number,z:number}} v
 * @param {number} gmst Radians.
 * @returns {{x:number,y:number,z:number}}
 */
export function temeToEcefAxes(v, gmst) {
  const c = Math.cos(gmst);
  const s = Math.sin(gmst);
  return { x: c * v.x + s * v.y, y: -s * v.x + c * v.y, z: v.z };
}

/**
 * The model's orientation for the renderer, `{heading, pitch, roll}` at
 * `position`, from the station's flight axes and which of them each model
 * axis points along (`localAxes`), written into `out`.
 * @param {{x:number,y:number,z:number}} position Earth-fixed.
 * @param {{x:number[], y:number[], z:number[]}} axes Flight axes.
 * @param {readonly string[]} localAxes
 * @param {object} enu Receives the local frame at `position`
 *   (`eastNorthUpInto`).
 * @param {{heading: number, pitch: number, roll: number}} out
 * @returns {{heading: number, pitch: number, roll: number}} `out`.
 */
function stationModelOrientationInto(position, axes, localAxes, enu, out) {
  // `headingPitchRollOfAxes`' steps, the body's axes read from the arrays:
  // M = ENUᵀ · [x y z], then M = Rz(-heading) · Ry(-pitch) · Rx(roll).
  const { x: east, y: north, z: up } = eastNorthUpInto(position, enu);
  const bx = axes[localAxes[0]];
  const by = axes[localAxes[1]];
  const bz = axes[localAxes[2]];
  const m00 = east.x * bx[0] + east.y * bx[1] + east.z * bx[2];
  const m10 = north.x * bx[0] + north.y * bx[1] + north.z * bx[2];
  const m20 = up.x * bx[0] + up.y * bx[1] + up.z * bx[2];
  const m21 = up.x * by[0] + up.y * by[1] + up.z * by[2];
  const m22 = up.x * bz[0] + up.y * bz[1] + up.z * bz[2];
  out.heading = -Math.atan2(m10, m00);
  out.pitch = Math.asin(Math.max(-1, Math.min(1, m20)));
  out.roll = Math.atan2(m21, m22);
  return out;
}

/**
 * Node poses as a joint driver writes them: `getNode(name)` hands a node
 * whose `matrix` it sets (a column-major 4×4, copied on write, as a model's
 * node copies), and `poses` keeps every matrix written, by node name: the
 * draw item's `nodes` (`ModelItem.nodes`), one object for the item's life.
 * @returns {{ready: boolean, getNode: (name: string) => {matrix: Float64Array},
 *   poses: Record<string, Float64Array>, clear: () => void}}
 */
export function createNodePoses() {
  /** @type {Record<string, Float64Array>} */
  const poses = {};
  const nodes = new Map();
  return {
    ready: true,
    poses,
    getNode(name) {
      let node = nodes.get(name);
      if (!node) {
        node = {
          get matrix() {
            return poses[name];
          },
          set matrix(value) {
            // None: the node goes back to its authored pose (its name leaves
            // the map), as a model's node does.
            if (value === undefined || value === null) {
              delete poses[name];
              return;
            }
            const kept = (poses[name] ??= new Float64Array(16));
            for (let i = 0; i < 16; i++) kept[i] = value[i];
          },
        };
        nodes.set(name, node);
      }
      return node;
    },
    /** Every node back to its authored pose (its name leaves the map). */
    clear() {
      for (const name of Object.keys(poses)) delete poses[name];
    },
  };
}

/**
 * One station's model part.
 * @param {StationModelSpec} spec
 * @param {{state: object, parts: object, resolveAsset?: (url: string) => string,
 *   isPhone?: () => boolean}} context
 */
export function createStationModel(
  spec,
  { state: layerState, parts, resolveAsset, isPhone = onPhone },
) {
  const { norad } = spec;
  /** The `models` draw set the station is an item of, once asked for. */
  let set = null;
  let offReady = null;
  let offFailed = null;
  /** The station's draw item, sent again each frame it is posed. */
  const itemId = `station:${spec.key}`;
  let item = null;
  /** The item as the one-item list `upsert` is given, made once. */
  const itemList = [null];
  /** Whether the renderer has the model loaded and posed. */
  let ready = false;
  let loading = false;
  let failed = false;
  /** When the renderer said the load failed (wall-clock ms), or null. */
  let failedAt = null;
  /** Turns the moving parts by where the Sun (and the relays) are. */
  const articulation = spec.createArticulation();
  /** Where the joint driver writes; kept for a renderer that poses nodes. */
  const nodePoses = createNodePoses();
  /**
   * Telemetry for the same joints, where the station has any: asked for only
   * while the model is drawn, and used in place of the computed angles
   * whenever it has a pose.
   */
  const telemetry = spec.createTelemetry?.() ?? null;
  if (telemetry) articulation.setTelemetry?.(() => telemetry.pose());
  /** The eye distances the model draws at. */
  const nearRange = Object.freeze([0, spec.maxDistanceM]);
  /**
   * The eye distances the station's own dot draws at once the model is ready:
   * kept down to `STATION_DOT_FADE_NEAR_RATIO * maxDistanceM` so the dot
   * cross-fades cleanly over the already-visible opaque model instead of cutting.
   */
  const dotFadeNearM = spec.maxDistanceM * STATION_DOT_FADE_NEAR_RATIO;
  const farRange = Object.freeze([dotFadeNearM, Number.MAX_VALUE]);
  const exactFarRange = Object.freeze([spec.maxDistanceM, Number.MAX_VALUE]);
  /** Empty `[near, far)` range: hides docked companion dots at every altitude. */
  const suppressedRange = Object.freeze([0, 0]);
  /** Current ramped `minPixelSize` sent to the model item (for `_cardClearPx`). */
  let currentMinPx = spec.minPx;
  /** Whether the station's own dot is left to the model within its range. */
  let dotHanded = false;
  /** Whether the tracked dot is, the tracked satellite being the station. */
  let trackedDotHanded = false;
  /** Whether the orbit ring's alpha was dimmed for a close-up approach. */
  let orbitFaded = false;
  /** Station/companion NORAD ids whose close orbit ring rotates every frame. */
  let smoothOrbitNorads = null;
  /**
   * The lists `smoothOrbitNorads` takes, made once (the station alone) or
   * when the tracked companion changes: its reader only reads them.
   */
  const smoothStationOnly = Object.freeze([norad]);
  let smoothWithCompanion = null;
  /**
   * @type {Set<number>} Objects docked to the station, orbit against orbit,
   * at the last scan: the same body as the model whether or not it draws.
   */
  const dockedByOrbit = new Set();
  /** @type {Set<number>} Docked objects whose ambient dots are suppressed. */
  const handedCompanions = new Set();
  // Bumped whenever a companion is handed to the model or given back
  // (`_companionRevision`), so a reader can tell the set changed.
  let companionRevision = 0;
  /** Whether the station was showing on the previous tick (for transition rescans). */
  let wasShowing = false;
  /** Last catalog revision reconciled for docked companions. */
  let lastScanRevision = -1;
  /** Whether the model draws and its own dot is handed over. */
  let handingOver = false;
  /** Wall-clock ms since when the model has not been drawn, or null. */
  let undrawnSince = null;
  let lastCompanionScanMs = Number.NEGATIVE_INFINITY;
  /**
   * Per core id, by index in `_coreIds`: 1 when its orbit can never come
   * within the docking radius of the station's (`_buildShellSkips`). Built
   * once a catalog revision (and on the station's elements changing, or the
   * scanned time leaving `COMPANION_SHELL_HORIZON_MS`); grown, never shrunk.
   */
  let shellSkips = new Uint8Array(0);
  /** What the shell list was built for: the id array, its length, the catalog revision, the station's elements. */
  let shellIds = null;
  let shellLength = -1;
  let shellRevision = Number.NaN;
  let shellStation = null;
  /** The scanned times the shell list holds for, ms. */
  let shellFromMs = 0;
  let shellToMs = -1;
  /** How many core ids the shell list passes over. */
  let shellSkipped = 0;
  const shellMarginKm =
    spec.companionShellMarginKm ?? COMPANION_SHELL_MARGIN_KM;
  const stationShell = new Float64Array(2);
  const objectShell = new Float64Array(2);
  /** The tracked docked object whose ring alpha was dimmed for close-up, or null. */
  let companionRingFaded = null;
  const scratchPosition = vec();
  const scratchMountCentre = vec();
  const scratchCompanion = vec();
  /**
   * The station's dot, read into copies of the model's own (`pointInto`):
   * for the frame's update, and for the companion scan it runs, which reads
   * every other dot while it keeps the station's.
   */
  const stationDotAt = vec();
  const companionStationAt = vec();
  // What one frame is worked out in, made once (`_updateStationModel` runs
  // every frame): the instant, the flight axes, the local frame at the
  // station, and the item's orientation, two in turn so the one sent last
  // frame is never changed under a renderer that kept it.
  const frameDate = new Date(0);
  const frameAxes = new FlightAxes();
  const mountAxes = new FlightAxes();
  const frameEnu = { x: vec(), y: vec(), z: vec(), origin: vec() };
  const orientations = [
    { heading: 0, pitch: 0, roll: 0 },
    { heading: 0, pitch: 0, roll: 0 },
  ];
  let orientationTurn = 0;
  /** `stationModelShouldShow`'s input, filled each time it is asked. */
  const shouldShowInput = {
    enabled: false,
    showPoints: false,
    hasStation: false,
    classVisible: false,
    tracked: false,
  };
  /** The station centre the model last rendered at (for the tracked card). */
  const visualPosition = vec();
  let visualValid = false;

  function _shouldShow() {
    const input = shouldShowInput;
    input.enabled = layerState._enabled;
    input.showPoints = layerState._params.showPoints;
    input.hasStation = layerState._catalog.has(norad);
    input.classVisible =
      typeof parts.controls._pointVisible === 'function'
        ? parts.controls._pointVisible(norad)
        : parts.controls._classVisible(norad);
    input.tracked = layerState._trackedNorad === norad;
    return stationModelShouldShow(input);
  }

  /** The eye, from the camera port, or null without one. */
  function _eye() {
    return findCamera(layerState._viewer)?.pose?.()?.position ?? null;
  }

  /**
   * Ask the renderer for the model: a `models` set of its own with the
   * station as its one item, hidden until posed. On a renderer that draws
   * no models the dot keeps drawing at every distance.
   * @param {{x:number,y:number,z:number}} at Where the station is now.
   * @param {number} cameraDistance
   */
  function _load(at, cameraDistance) {
    const draw = drawOf(layerState._viewer);
    if (typeof draw?.models !== 'function') {
      failed = true;
      return;
    }
    loading = true;
    fullUrl ??= resolveAsset(spec.modelUrl);
    phone = isPhone();
    farUrl ??= spec.farModelUrl ? resolveAsset(spec.farModelUrl) : fullUrl;
    set = draw.models({ id: `satellites:${itemId}`, show: true });
    offReady = set.on('ready', (id) => {
      if (id !== itemId) return;
      ready = true;
      drawnUrl = item.url;
      loading = false;
      failed = false;
      failedAt = null;
    });
    offFailed = set.on('loadFailed', (id, message) => {
      if (id !== itemId) return;
      // The dots keep drawing at every distance (the model is never ready);
      // after `retryAfterMs` the model is released and asked for again.
      // A swap that failed leaves the model it was to replace drawn: that one
      // is kept, and the renderer tries the swap again itself.
      if (!ready) {
        failed = true;
        failedAt = Date.now();
        loading = false;
      }
      console.warn(
        `[Data:Satellites] ${spec.label} model failed to load:`,
        message,
      );
    });
    item = {
      id: itemId,
      pos: { x: at.x, y: at.y, z: at.z },
      url: _modelUrl(cameraDistance),
      orientation: { heading: 0, pitch: 0, roll: 0 },
      scale: spec.scale,
      minPixelSize: spec.minPx,
      displayRange: nearRange,
      // So a click on the model tracks the station, as a click on its dot does.
      meta: { norad },
      // The joint driver's poses, applied to the model's named nodes.
      nodes: nodePoses.poses,
      show: false,
    };
    itemList[0] = item;
    set.upsert(itemList);
  }

  /** Whether the full model is the one asked for. */
  let full = false;
  /** The URL of the model the renderer has, once it has one. */
  let drawnUrl = null;
  /** The two models' resolved URLs, worked out with the first load. */
  let fullUrl = null;
  let farUrl = null;
  /** Whether this is a phone, as of the last load: it draws the far model only. */
  let phone = false;

  /**
   * The model to draw from `cameraDistance`. The renderer keeps the one it
   * has until the other is loaded.
   */
  function _modelUrl(cameraDistance) {
    full =
      !phone &&
      (_trackedOnStation() ||
        cameraDistance <
          (full ? STATION_FULL_MODEL_KEEP_M : STATION_FULL_MODEL_M));
    return full ? fullUrl : farUrl;
  }

  /**
   * Ask for `url` in place of the model asked for now. A load of the other
   * that failed counts no more.
   */
  function _ask(url) {
    if (item.url === url) return;
    item.url = url;
    full = url === fullUrl;
    failed = false;
    failedAt = null;
    _send();
  }

  /** Send the item as it stands. */
  function _send() {
    if (set && item) set.upsert(itemList);
  }

  /** Hide the model (nothing sent when it is hidden already). */
  function _hide() {
    if (item && item.show) {
      item.show = false;
      _send();
    }
  }

  /** An object's inertial position at `date`, km, or null. */
  function _temeKm(satrec, date) {
    if (!satrec) return null;
    try {
      const position = propagate(satrec, date)?.position;
      return position && typeof position !== 'boolean' ? position : null;
    } catch {
      return null;
    }
  }

  /**
   * Whether the tracked satellite is the station itself: its own entry, or
   * an object docked to it (a module, a cargo ship…), which has a catalog
   * entry and a dot of its own but is the same body as the model. Read from
   * the layer's docked set (dots sharing a position) and from this part's
   * own scan (orbit against orbit), which stands whether or not the model
   * draws: the answer must not depend on what it decides.
   */
  function _trackedOnStation() {
    const tracked = layerState._trackedNorad;
    return (
      stationTrackedOn(norad, tracked, layerState._dockedCompanions) ||
      (tracked !== null && dockedByOrbit.has(tracked))
    );
  }

  /** Drawing-buffer pixels per CSS pixel for matching `minimumPixelSize` on high-DPI displays. */
  function _drawingPixelRatio() {
    const renderer = rendererOf(layerState._viewer);
    const qualityRatio = renderer?.quality?.get?.()?.pixelRatio;
    if (Number.isFinite(qualityRatio) && qualityRatio > 0) return qualityRatio;
    const canvas = canvasOf(layerState._viewer);
    if (canvas?.height > 0 && canvas?.clientHeight > 0) {
      return canvas.height / canvas.clientHeight;
    }
    return 1;
  }

  /**
   * Leave the near range to the model: the station's dot, and the tracked
   * dot while the tracked satellite is the station, draw only beyond it.
   * Asked every frame (the calls cost nothing when nothing changes): a
   * catalog rebuild or a change of tracked satellite brings new dots that
   * arrive with no range, and a tracked satellite that leaves the station
   * (a vehicle undocking) gets its tracked dot back.
   */
  function _handOverDots(cameraDistance = Number.POSITIVE_INFINITY) {
    const handoff = parts.stationHandoff?.(norad) ?? null;
    const ownsDots = Boolean(handoff?.ownsDots);
    const activeFarRange = ownsDots ? exactFarRange : farRange;
    dotHanded = parts.rendering._setPointDisplayRange(norad, activeFarRange);
    const dotAlpha = ownsDots
      ? cameraDistance <= spec.maxDistanceM
        ? 0
        : 1
      : stationDotFadeAlpha(cameraDistance, spec.maxDistanceM);
    parts.rendering._setPointAlphaFactor?.(norad, dotAlpha);
    const trackedHere = _trackedOnStation();
    if (trackedHere) {
      parts.rendering._setTrackedDotDisplayRange(activeFarRange);
      parts.rendering._setTrackedDotAlphaFactor?.(dotAlpha);
    } else if (trackedDotHanded) {
      parts.rendering._setTrackedDotDisplayRange(null);
      parts.rendering._setTrackedDotAlphaFactor?.(1);
    }
    trackedDotHanded = trackedHere;
  }

  /** Give the station's dot and the tracked dot back at every distance. */
  function _releaseDots() {
    if (dotHanded) {
      parts.rendering._setPointDisplayRange(norad, null);
      parts.rendering._setPointAlphaFactor?.(norad, 1);
    }
    dotHanded = false;
    if (trackedDotHanded) {
      parts.rendering._setTrackedDotDisplayRange(null);
      parts.rendering._setTrackedDotAlphaFactor?.(1);
    }
    trackedDotHanded = false;
  }

  /**
   * Objects docked to the station (a module, a crew or cargo ship) have dots
   * of their own at the station's position. While the station is visible, their
   * ambient dots are suppressed at ALL altitudes (empty `suppressedRange`) so
   * they never Z-fight with the station dot at globe scale (17.5–25 Mm+) or
   * jump across the 3D model up close. Rescanned once a second (and immediately
   * on catalog rebuilds and visibility transitions): a vehicle that undocks
   * gets its dot back.
   * @param {number} nowMs
   * @param {boolean} suppress Whether docked companion dots should be suppressed.
   * @param {boolean} [force=false] Bypass the scan interval throttle.
   */
  function _scanCompanions(nowMs, suppress, force = false) {
    if (!force && nowMs - lastCompanionScanMs < spec.companionScanMs) return;
    lastCompanionScanMs = nowMs;
    const stationPosition = pointInto(
      parts.rendering,
      norad,
      companionStationAt,
    )
      ? companionStationAt
      : null;
    // The dots are placed at different moments (far apart with the clock sped
    // up), so their spacing only rules out what is nowhere near. Whether an
    // object is docked is read from both orbits at one instant.
    const date = new Date(layerState.now());
    const stationSatrec = layerState._catalog.get(norad)?.satrec;
    const stationTeme = _temeKm(stationSatrec, date);
    if (!stationPosition || !stationTeme) {
      if (handedCompanions.size) _releaseCompanions();
      return;
    }
    // The core ids by index: an iterator would make a result for each id
    // while the scan runs unoptimized (the first scans of a page).
    const coreIds = layerState._coreIds;
    if (coreIds?.length > 0) {
      const atMs = date.getTime();
      if (
        coreIds !== shellIds ||
        coreIds.length !== shellLength ||
        (layerState._catalogRevision ?? -1) !== shellRevision ||
        stationSatrec !== shellStation ||
        !(atMs >= shellFromMs && atMs <= shellToMs)
      )
        _buildShellSkips(coreIds, stationSatrec, atMs);
      for (let i = 0; i < coreIds.length; i++) {
        const noradId = coreIds[i];
        // Passed over, it would be found not docked: so it is when it was
        // not before, and nothing changes.
        if (
          shellSkips[i] === 1 &&
          !dockedByOrbit.has(noradId) &&
          !handedCompanions.has(noradId)
        )
          continue;
        _scanCompanion(noradId, stationPosition, stationTeme, date, suppress);
      }
    } else
      for (const noradId of layerState._points.keys())
        _scanCompanion(noradId, stationPosition, stationTeme, date, suppress);
    // Through `forEach` and functions made once, as the ids above: an
    // iterator would make a result for each.
    dockedByOrbit.forEach(_forgetGoneDocked);
    handedCompanions.forEach(_forgetGoneHanded);
  }

  /**
   * Mark the core ids whose orbit can never come within the docked radius
   * of the station's (`shellSkips`): their shells (orbitShell.js) are more
   * than `companionRadiusM` and `COMPANION_SHELL_MARGIN_KM` apart while the
   * scanned time is within `COMPANION_SHELL_HORIZON_MS` of `atMs`. Docking
   * needs the orbits within that radius whatever the dots show, so such an
   * object never docks; one docked already (held to the wider undocking
   * radius) is scanned in full whatever its mark. An object without a shell
   * (elements missing, odd or old) is never passed over, nor is any when the
   * station has none.
   *
   * A catalog entry may give its own shell: `entry.orbitShellKm(atMs,
   * horizonMs, out)`, answering as `orbitShellKm` does for its elements
   * (true with `out` = [inner, outer] km, or false for no shell). The entry's
   * `satrec` is then never read, so a catalog that makes one only when asked
   * is not made to make them all.
   * @param {number[]} coreIds
   * @param {object|undefined} stationSatrec
   * @param {number} atMs The scanned time, ms.
   */
  function _buildShellSkips(coreIds, stationSatrec, atMs) {
    shellIds = coreIds;
    shellLength = coreIds.length;
    shellRevision = layerState._catalogRevision ?? -1;
    shellStation = stationSatrec;
    shellFromMs = atMs - COMPANION_SHELL_HORIZON_MS;
    shellToMs = atMs + COMPANION_SHELL_HORIZON_MS;
    if (shellSkips.length < coreIds.length)
      shellSkips = new Uint8Array(coreIds.length);
    else shellSkips.fill(0);
    shellSkipped = 0;
    if (
      !orbitShellKm(
        stationSatrec,
        atMs,
        COMPANION_SHELL_HORIZON_MS,
        stationShell,
      )
    )
      return;
    const apartKm = spec.companionRadiusM / 1000 + shellMarginKm;
    for (let i = 0; i < coreIds.length; i++) {
      const noradId = coreIds[i];
      if (noradId === norad) continue;
      const entry = layerState._catalog.get(noradId);
      if (
        (typeof entry?.orbitShellKm === 'function'
          ? entry.orbitShellKm(atMs, COMPANION_SHELL_HORIZON_MS, objectShell)
          : orbitShellKm(
              entry?.satrec,
              atMs,
              COMPANION_SHELL_HORIZON_MS,
              objectShell,
            )) &&
        (objectShell[0] - stationShell[1] > apartKm ||
          stationShell[0] - objectShell[1] > apartKm)
      ) {
        shellSkips[i] = 1;
        shellSkipped++;
      }
    }
  }

  /** Whether the last shell list passes over `noradId` (tests). */
  function _companionShellSkipped(noradId) {
    if (!shellIds) return false;
    for (let i = 0; i < shellLength; i++)
      if (shellIds[i] === noradId) return shellSkips[i] === 1;
    return false;
  }

  /** Forget a docked object whose dot is gone. */
  function _forgetGoneDocked(noradId) {
    if (!layerState._points.has(noradId)) dockedByOrbit.delete(noradId);
  }

  /** Forget a handed-over object whose dot is gone. */
  function _forgetGoneHanded(noradId) {
    if (!layerState._points.has(noradId)) {
      handedCompanions.delete(noradId);
      companionRevision++;
    }
  }

  /** `_scanCompanions` for one object (`noradId`). */
  function _scanCompanion(
    noradId,
    stationPosition,
    stationTeme,
    date,
    suppress,
  ) {
    if (noradId === norad) return;
    // The dot read into the scan's own vector, never the rendering's object.
    if (!pointInto(parts.rendering, noradId, scratchCompanion)) return;
    const entry = layerState._catalog.get(noradId);
    if (entry?.group === 'dense') return;
    let docked = false;
    if (distance(scratchCompanion, stationPosition) <= spec.companionCoarseM) {
      const teme = _temeKm(entry?.satrec, date);
      docked =
        Boolean(teme) &&
        hypot3(
          teme.x - stationTeme.x,
          teme.y - stationTeme.y,
          teme.z - stationTeme.z,
        ) *
          1000 <=
          // Docked, it stays so until well clear (UNDOCK_RADIUS_FACTOR).
          spec.companionRadiusM *
            (dockedByOrbit.has(noradId) ? UNDOCK_RADIUS_FACTOR : 1);
    }
    if (docked) dockedByOrbit.add(noradId);
    else dockedByOrbit.delete(noradId);
    if (docked && suppress) {
      parts.rendering._setPointDisplayRange(noradId, suppressedRange); // no-op when equal
      if (!handedCompanions.has(noradId)) {
        handedCompanions.add(noradId);
        companionRevision++;
      }
    } else if (handedCompanions.has(noradId)) {
      parts.rendering._setPointDisplayRange(noradId, null);
      parts.rendering._setPointAlphaFactor?.(noradId, 1);
      handedCompanions.delete(noradId);
      companionRevision++;
    }
  }

  /**
   * Immediately reconcile docked-companion suppression against the current
   * catalog (called by ingestion right before newly rebuilt points flush so
   * docked companion dots never flash for even one frame).
   */
  function _reconcileCompanions() {
    const dotPosition = parts.rendering._pointPosition(norad);
    const show = _shouldShow() && Boolean(dotPosition);
    lastScanRevision = layerState._catalogRevision ?? -1;
    if (!show) {
      wasShowing = false;
      if (handedCompanions.size) _releaseCompanions();
      for (const noradId of dockedByOrbit)
        if (!layerState._points.has(noradId)) dockedByOrbit.delete(noradId);
      return;
    }
    wasShowing = true;
    _scanCompanions(Date.now(), true, true);
  }

  /** Give docked objects their dots back at every distance. */
  function _releaseCompanions() {
    for (const noradId of handedCompanions) {
      parts.rendering._setPointDisplayRange(noradId, null);
      parts.rendering._setPointAlphaFactor?.(noradId, 1);
    }
    if (handedCompanions.size > 0) companionRevision++;
    handedCompanions.clear();
  }

  /**
   * Up close the orbit ring dims smoothly over `[1.4 * orbitHideM ->
   * 0.45 * orbitHideM]` down to `ORBIT_CLOSE_ALPHA_FLOOR` instead of hiding,
   * keeping a subtle spatial tether around the station while per-frame GMST
   * rotation and ultra-fine chords keep it aligned through the hull.
   * @param {number} cameraDistance Distance from eye to station, metres (Infinity to restore).
   */
  function _syncOrbitCloseUp(cameraDistance) {
    const fadeFarM = spec.orbitHideM * ORBIT_FADE_FAR_RATIO;
    const fadeNearM = spec.orbitHideM * ORBIT_FADE_NEAR_RATIO;
    const smoothFarM = Math.max(
      spec.orbitHideM * ORBIT_SMOOTH_ROTATE_RATIO,
      spec.maxDistanceM,
    );
    const inFade = cameraDistance < fadeFarM;
    const alpha = inFade
      ? ORBIT_CLOSE_ALPHA_FLOOR +
        (1 - ORBIT_CLOSE_ALPHA_FLOOR) *
          smoothstep(fadeNearM, fadeFarM, cameraDistance)
      : 1;
    if (inFade) {
      parts.rendering._setOrbitPathAlpha?.(norad, alpha, 'station');
      orbitFaded = true;
    } else if (orbitFaded) {
      orbitFaded = false;
      // Reset the station alpha channel unconditionally so a Cockpit release
      // outside the fade band never inherits stale close-up dimming.
      parts.rendering._setOrbitPathAlpha?.(norad, 1, 'station');
    }
    // A tracked docked object draws a ring of its own through the model.
    const tracked = layerState._trackedNorad;
    const trackedCompanion =
      tracked !== norad && _trackedOnStation() ? tracked : null;
    const fadedCompanion = inFade ? trackedCompanion : null;
    if (companionRingFaded !== null && companionRingFaded !== fadedCompanion) {
      if (tracked === companionRingFaded)
        parts.rendering._setOrbitPathAlpha?.(companionRingFaded, 1, 'station');
      companionRingFaded = null;
    }
    if (fadedCompanion !== null) {
      parts.rendering._setOrbitPathAlpha?.(fadedCompanion, alpha, 'station');
      companionRingFaded = fadedCompanion;
    }
    if (
      trackedCompanion !== null &&
      (smoothWithCompanion === null ||
        smoothWithCompanion[1] !== trackedCompanion)
    )
      smoothWithCompanion = Object.freeze([norad, trackedCompanion]);
    smoothOrbitNorads =
      cameraDistance < smoothFarM
        ? trackedCompanion !== null
          ? smoothWithCompanion
          : smoothStationOnly
        : null;
  }

  /**
   * Where the station is this frame, and how it is turned: its centre and
   * its flight axes.
   *
   * The follow camera and the Cockpit camera sit on the tracked satellite's
   * per-frame sample. While the tracked satellite is the station (its own
   * entry, or an object docked to it, which has a sample of its own) the
   * model sits on that same sample, or it would be drawn a frame of orbital
   * motion (over 100 m) away from where the camera looks. Otherwise it is
   * placed from the station's own orbit now.
   * @param {{x:number,y:number,z:number}} result Receives the centre.
   * @param {{x:number[], y:number[], z:number[]}} axes Receives the flight
   *   axes.
   * @returns {Date|null} The instant (`frameDate`, written again on the next
   *   call), or null when the orbit cannot be propagated.
   */
  function _stationFrame(result, axes) {
    const sat = layerState._catalog.get(norad);
    if (!sat) return null;
    const trackedSample =
      _trackedOnStation() && Number.isFinite(layerState._trackedFrameGeo?.atMs)
        ? layerState._trackedFrameGeo
        : null;
    // satellite.js reads the instant and keeps no hold of it.
    const date = frameDate;
    date.setTime(trackedSample ? trackedSample.atMs : layerState.now());
    let posVel;
    try {
      posVel = propagate(sat.satrec, date);
    } catch {
      posVel = null;
    }
    if (
      !posVel?.position ||
      typeof posVel.position === 'boolean' ||
      !posVel.velocity ||
      typeof posVel.velocity === 'boolean'
    )
      return null;
    const gmst = gstime(date);
    if (trackedSample) {
      // The sample the camera and the tracked dot were placed from.
      copyInto(layerState._trackedFrameCartesian, result);
    } else {
      const geo = eciToGeodetic(posVel.position, gmst);
      fromRadiansInto(geo.longitude, geo.latitude, geo.height * 1000, result);
    }
    // `temeToEcefAxes` and `stationFlightAxes`, as numbers into `axes`.
    const velocity = posVel.velocity;
    const c = Math.cos(gmst);
    const s = Math.sin(gmst);
    return flightAxesInto(
      result.x,
      result.y,
      result.z,
      c * velocity.x + s * velocity.y,
      -s * velocity.x + c * velocity.y,
      velocity.z,
      axes,
    )
      ? date
      : null;
  }

  /**
   * The Cockpit camera's place on the station: one of the views on the
   * model, in the world, worked out from the same sample the model is about
   * to be placed on, so the camera stays on the model however fast the orbit
   * moves it. The spec's `cockpitMount` chooses the view; null for a station
   * without views.
   * @param {string|null} [key] The view asked for; the first on offer when
   *   it is not given or not on offer.
   * @returns {object|null} Null unless the tracked satellite is the station
   *   and the model is loaded and may show.
   */
  function _cockpitMount(key = null) {
    if (!spec.cockpitMount) return null;
    if (!ready || !_trackedOnStation() || !_shouldShow()) return null;
    if (!_stationFrame(scratchMountCentre, mountAxes)) return null;
    layerState._trackedCameraReadFrame = parts.rendering._drawnFrameNumber();
    return spec.cockpitMount({
      key,
      centre: scratchMountCentre,
      axes: mountAxes,
      name: (noradId) => layerState._catalog.get(noradId)?.name ?? null,
      // An entry is offered to ride only when it has a dot to track.
      entry: (noradId) =>
        noradId !== null && layerState._points.has(noradId) ? noradId : null,
      dockedVehicle: _dockedVehicle(),
    });
  }

  /**
   * A vehicle docked to the station (a Progress, a Shenzhou, a Dragon): the
   * tracked one when that is what is tracked, else the lowest catalog number
   * among those docked. The station's own modules have entries too (Zarya,
   * Nauka; Tianhe, Wentian): they are the station, not a vehicle. Null when
   * no vehicle is docked.
   * @returns {number|null}
   */
  function _dockedVehicle() {
    const vehicle = (noradId) =>
      noradId !== norad &&
      !spec.isModule(noradId, layerState._catalog.get(noradId));
    const tracked = layerState._trackedNorad;
    if (tracked !== null && vehicle(tracked)) return tracked;
    let lowest = null;
    for (const group of [dockedByOrbit, layerState._dockedCompanions ?? []])
      for (const noradId of group)
        if (vehicle(noradId) && (lowest === null || noradId < lowest))
          lowest = noradId;
    return lowest;
  }

  /**
   * Per-frame update from the layer's preRender tick.
   * @returns {void}
   */
  function _updateStationModel() {
    visualValid = false;
    // Kept past the companion scan, which reads every other dot.
    const dotPosition = pointInto(parts.rendering, norad, stationDotAt)
      ? stationDotAt
      : null;
    const show = _shouldShow() && Boolean(dotPosition);
    if (!show) {
      _hide();
      // The dots draw at every distance while the station may not show.
      _releaseDots();
      if (handedCompanions.size) _releaseCompanions();
      handingOver = false;
      wasShowing = false;
      _syncOrbitCloseUp(Number.POSITIVE_INFINITY);
      // Off, the layer gives the model's memory back at once; hidden, after
      // a while.
      if (!layerState._enabled) _unload();
      else _undrawn();
      return;
    }
    // Suppress docked companion dots at ALL altitudes (near and far, before
    // the 3D GLB is even loaded) so they never Z-fight with the station dot.
    const revision = layerState._catalogRevision ?? -1;
    const forceScan = !wasShowing || revision !== lastScanRevision;
    wasShowing = true;
    lastScanRevision = revision;
    _scanCompanions(Date.now(), true, forceScan);
    const eye = _eye();
    const cameraDistance =
      dotPosition && eye
        ? distance(eye, dotPosition)
        : Number.POSITIVE_INFINITY;
    if (!item) {
      // The file is fetched only once the camera nears the model's range, so
      // a globe-wide view of the layer never downloads it.
      if (
        !loading &&
        !failed &&
        dotPosition &&
        cameraDistance <= spec.maxDistanceM * 1.5
      )
        _load(dotPosition, cameraDistance);
      return;
    }
    // Out of range the model would not draw anyway: no SGP4 sample is taken.
    const inRange = cameraDistance <= spec.maxDistanceM * 1.5;
    const date =
      ready && inRange ? _stationFrame(scratchPosition, frameAxes) : null;
    // Until the renderer has the model loaded and posed, the station's own dot
    // stands at every distance: the station never goes dark while the file
    // loads, nor for good when it fails to. Docked companions stay suppressed
    // under the station dot unless the station's own orbit cannot propagate.
    if (!ready || (inRange && !date)) {
      _hide();
      if (!ready && inRange) _ask(_modelUrl(cameraDistance));
      _releaseDots();
      if (ready && inRange && !date && handedCompanions.size)
        _releaseCompanions();
      handingOver = false;
      _syncOrbitCloseUp(Number.POSITIVE_INFINITY);
      if (
        failedAt !== null &&
        Date.now() - failedAt >=
          (spec.retryAfterMs ?? STATION_MODEL_RETRY_AFTER_MS)
      )
        _unload(); // asked for again on the next frame in range
      // In range, a model still loading, or one with no orbit to draw it on,
      // is waited for: released, it would be asked for again on the next
      // frame. One not drawn otherwise is released after a while.
      else if (inRange) undrawnSince = null;
      else _undrawn();
      return;
    }
    if (!handingOver) {
      handingOver = true;
      _scanCompanions(Date.now(), true, true);
    }
    _handOverDots(cameraDistance);
    _syncOrbitCloseUp(cameraDistance);
    if (!date) {
      // Out of range: not drawn, and beyond its range the dots draw. A swap
      // under way is given up for the model the renderer has.
      _hide();
      _ask(drawnUrl);
      _undrawn();
      return;
    }
    undrawnSince = null;
    const axes = frameAxes;
    item.url = _modelUrl(cameraDistance);
    copyInto(scratchPosition, visualPosition);
    copyInto(scratchPosition, item.pos);
    const handoff = parts.stationHandoff?.(norad) ?? null;
    const dotMatchPx =
      handoff?.px > 0
        ? handoff.px
        : _trackedOnStation()
          ? TRACKED_DOT_MATCH_PX
          : (parts.rendering._pointDrawnSizeAt?.(norad, spec.maxDistanceM) ??
            STATION_DOT_MATCH_PX);
    currentMinPx = stationMinPixelSize(
      cameraDistance,
      spec.minPx,
      spec.maxDistanceM,
      dotMatchPx,
    );
    item.minPixelSize = currentMinPx * _drawingPixelRatio();
    orientationTurn ^= 1;
    item.orientation = stationModelOrientationInto(
      scratchPosition,
      axes,
      spec.localAxes,
      frameEnu,
      orientations[orientationTurn],
    );
    telemetry?.touch();
    articulation.update(nodePoses, date, scratchPosition, axes);
    item.show = true;
    _send();
    visualValid = ready;
  }

  /**
   * Where the tracked card should anchor: the station centre the model is
   * rendering at this frame, or null while the model is not drawn (the card
   * then keeps the dot's position). Up close the dot's cache can be a frame
   * ahead of the rendered model, ~130 m of orbit, which shook the card.
   * @returns {{x:number,y:number,z:number}|null}
   */
  function _visualPosition() {
    if (!visualValid || !item?.show) return null;
    const eye = _eye();
    if (eye && distance(eye, visualPosition) > spec.maxDistanceM) return null;
    return visualPosition;
  }

  /**
   * How far the tracked card must stay from its anchor to clear the model, in
   * pixels, or null while the dot shows.
   */
  function _cardClearPx() {
    const position = _visualPosition();
    const pose = findCamera(layerState._viewer)?.pose?.() ?? null;
    const height = canvasOf(layerState._viewer)?.clientHeight;
    const fovy = pose?.fovy;
    if (!position || !height || !fovy) return null;
    const cameraDistance = distance(pose.position, position);
    if (!(cameraDistance > 0)) return null;
    const pixelsPerMeter = height / (2 * Math.tan(fovy / 2)) / cameraDistance;
    return Math.min(
      height * 0.22,
      160,
      Math.max(currentMinPx, spec.cardClearM * pixelsPerMeter),
    );
  }

  /**
   * The model has not been drawn this frame: once that has lasted
   * `unloadAfterMs`, release it.
   */
  function _undrawn() {
    if (!item) return;
    const nowMs = Date.now();
    undrawnSince ??= nowMs;
    if (
      nowMs - undrawnSince >=
      (spec.unloadAfterMs ?? STATION_MODEL_UNLOAD_AFTER_MS)
    )
      _unload();
  }

  /**
   * Release the model's draw set, and the renderer's model and GPU memory
   * with it; the dots stand at every distance. The next approach loads it
   * again (a failed load is tried again then too).
   */
  function _unload() {
    _releaseDots();
    handingOver = false;
    loading = false;
    failed = false;
    failedAt = null;
    ready = false;
    visualValid = false;
    undrawnSince = null;
    offReady?.();
    offFailed?.();
    offReady = null;
    offFailed = null;
    set?.dispose();
    set = null;
    item = null;
    full = false;
    drawnUrl = null;
    itemList[0] = null;
  }

  function _destroyStationModel() {
    _unload();
    _releaseCompanions();
    wasShowing = false;
    lastScanRevision = -1;
    articulation.reset();
    nodePoses.clear();
    telemetry?.destroy();
    dockedByOrbit.clear();
    shellIds = null;
    lastCompanionScanMs = Number.NEGATIVE_INFINITY;
    _syncOrbitCloseUp(Number.POSITIVE_INFINITY);
  }

  /** Whether the model is standing in for this docked object's dot. */
  function _standsInFor(noradId) {
    return handedCompanions.has(noradId) && _visualPosition() !== null;
  }

  /** Whether this station currently suppresses this docked companion's ambient dot. */
  function _suppressesCompanion(noradId) {
    return handedCompanions.has(noradId);
  }

  /**
   * The station's NORAD number when a draw hit landed on its model, so a
   * click on the model tracks the station as a click on its dot does; null
   * for any other hit.
   * @param {{set?: string, id?: string}|null|undefined} hit The click's
   *   `drawHit`.
   * @returns {number|null}
   */
  function _hitNorad(hit) {
    return set && hit?.set === set.id && hit.id === itemId ? norad : null;
  }

  return {
    key: spec.key,
    norad,
    spec,
    _updateStationModel,
    _destroyStationModel,
    _visualPosition,
    _cardClearPx,
    _standsInFor,
    _suppressesCompanion,
    /** Bumped whenever the companions it suppresses change. */
    _companionRevision: () => companionRevision,
    _reconcileCompanions,
    _companionShellSkipped,
    /** How many core ids the last shell list passes over. */
    _companionShellSkips: () => shellSkipped,
    _hitNorad,
    _cockpitMount,
    _trackedOnStation,
    _smoothOrbitNorads: () => smoothOrbitNorads,
    /** Where the joints' angles come from, or null for a station without telemetry. */
    _telemetryStatus: () => telemetry?.status() ?? null,
    /** The joint driver, for the STATION section. */
    _articulation: articulation,
    /** The node matrices the joint driver last wrote, by node name (the item's `nodes`). */
    _nodePoses: nodePoses.poses,
  };
}
