import {
  fromDegreesInto,
  toCartographicRadians,
  toLonLatH,
} from '../../geo/ellipsoid.js';
import {
  COAST_FLOOR_LIFT_M,
  COURSE_HOLD_SPEED_MPS,
} from '../../data/motionModel.js';
import { approxDistanceKm } from '../../data/approxDistance.js';
import { followsClock } from './policy.js';
import { GROUND_FLOOR_WARM_MAX_ALT_M, floorNearEye } from './recordPolicy.js';

/** How far from where it was read (km), and how long after (ms), the ground
 *  last known under an aircraft still keeps it up: the cells it crosses in
 *  the time a read takes, not ground from another place or time. */
const LAST_GROUND_MAX_KM = 2;
const LAST_GROUND_MAX_MS = 60_000;

/** The ground last known under each aircraft a placement drew, by the
 *  placement and the aircraft's id: what keeps it up while the cells under
 *  it now are not read yet. Let go with the aircraft (`forgetPlacedAircraft`).
 *  @type {WeakMap<object, Map<string, {groundM: number, lat: number,
 *    lon: number, wallMs: number}>>} */
const lastGround = new WeakMap();

/** Note the ground just read under the aircraft `placement` draws. */
function noteLastGround(placement, icao24, groundM, placed, wallMs) {
  let known = lastGround.get(placement);
  if (!known) lastGround.set(placement, (known = new Map()));
  let at = known.get(icao24);
  if (!at) known.set(icao24, (at = { groundM, lat: 0, lon: 0, wallMs }));
  at.groundM = groundM;
  at.lat = placed.lat;
  at.lon = placed.lon;
  at.wallMs = wallMs;
}

/** The ground last read under that aircraft, where it is still near and
 *  recent enough to stand for the ground under it now; else undefined. */
function lastGroundNear(placement, icao24, placed, wallMs) {
  const at = lastGround.get(placement)?.get(icao24);
  if (!at) return undefined;
  if (!(Math.abs(wallMs - at.wallMs) <= LAST_GROUND_MAX_MS)) return undefined;
  return approxDistanceKm(at.lat, at.lon, placed.lat, placed.lon) <=
    LAST_GROUND_MAX_KM
    ? at.groundM
    : undefined;
}

/**
 * Where the host-supplied placement (`services.placement`,
 * ../../data/placementProvider.js) draws an aircraft at `wallMs`, written
 * into `out`, with the course and speed it is drawn with; null when it has
 * no answer for this aircraft. A placement without a height keeps the
 * aircraft's newest drawn height, and one without a course or speed the
 * record's own. An aircraft is never drawn under the ground: where the
 * ground under the placed point, or failing that under its own report, is
 * known (`cachedGroundFloor`), or failing that where it was last known under
 * this aircraft nearby and moments ago, a lower height is raised to COAST_FLOOR_LIFT_M over it, as the layer's
 * own coast is (`floorCoastedPosition`). A placement's heights come from
 * reported altitudes, and a barometric one near a runway can read tens of
 * metres under the field.
 * @param {object} placement
 * @param {string} icao24
 * @param {number} wallMs
 * @param {object|undefined} info The aircraft's record.
 * @param {{position: {x: number, y: number, z: number}}[]} history Its fixes, newest last.
 * @param {{x: number, y: number, z: number}} out
 * @param {(latDeg: number, lonDeg: number) => number|null} [cachedGroundFloor]
 *   The known ground under a point, ellipsoidal metres, or null.
 * @returns {{courseDeg: number, speedMps: number, extrapolating: boolean}|null}
 */
export function placeAircraftAt(
  placement,
  icao24,
  wallMs,
  info,
  history,
  out,
  cachedGroundFloor,
) {
  const placed = placement.place(icao24, wallMs);
  if (!placed) return null;
  let heightM = placed.altitudeM;
  if (!Number.isFinite(heightM)) heightM = info?.renderAltitudeM;
  if (!Number.isFinite(heightM))
    heightM =
      toCartographicRadians(history[history.length - 1].position)?.height ?? 0;
  // The ground under the placed point, else under the aircraft's own report,
  // whose cell the layer warms. An aircraft on the ground is raised too: a
  // layer that stands it on its surface does so from here.
  if (cachedGroundFloor && heightM < GROUND_FLOOR_WARM_MAX_ALT_M) {
    // Failing both, the ground last known under this aircraft: it crosses
    // into a cell not yet read every second or two, and a new report's cell
    // is read only after it comes in.
    let groundM =
      cachedGroundFloor(placed.lat, placed.lon) ??
      cachedGroundFloor(info?.rawLat, info?.rawLon);
    if (Number.isFinite(groundM))
      noteLastGround(placement, icao24, groundM, placed, wallMs);
    else groundM = lastGroundNear(placement, icao24, placed, wallMs);
    if (Number.isFinite(groundM) && heightM < groundM + COAST_FLOOR_LIFT_M)
      heightM = groundM + COAST_FLOOR_LIFT_M;
  }
  const speedMps = Number.isFinite(placed.speedMps)
    ? placed.speedMps
    : // Civil records carry velocity and true_track, military speedMps and track.
      Number.isFinite(info?.velocity)
      ? info.velocity
      : info?.speedMps || 0;
  const courseDeg = Number.isFinite(placed.courseDeg)
    ? placed.courseDeg
    : Number.isFinite(info?.true_track)
      ? info.true_track
      : info?.track || 0;
  fromDegreesInto(placed.lon, placed.lat, heightM, out);
  return { courseDeg, speedMps, extrapolating: placed.extrapolating };
}

/**
 * Where the host-supplied placement draws a live aircraft now, written into
 * `out` with the course scratches `_deadReckon` sets on `flightState`; false
 * when there is no placement, the layer follows the world clock, or it has
 * no answer for this aircraft, and the layer's own motion places it.
 * @param {object} flightState The civil or military flight state.
 * @param {object|null|undefined} placement
 * @param {string} icao24
 * @param {object|undefined} info The aircraft's record.
 * @param {{position: {x: number, y: number, z: number}}[]} history Its fixes, newest last.
 * @param {{x: number, y: number, z: number}} out
 * @param {(latDeg: number, lonDeg: number) => number|null} [cachedGroundFloor]
 *   The known ground under a point (`placeAircraftAt`).
 * @returns {boolean}
 */
export function placeLiveAircraft(
  flightState,
  placement,
  icao24,
  info,
  history,
  out,
  cachedGroundFloor,
) {
  flightState._drSpeedPlaced = false;
  if (!placement || followsClock(flightState)) return false;
  const placed = placeAircraftAt(
    placement,
    icao24,
    flightState.now(),
    info,
    history,
    out,
    cachedGroundFloor,
  );
  if (!placed) return false;
  flightState._drCourseDeg = placed.courseDeg;
  flightState._drSpeedMps = placed.speedMps;
  flightState._drSpeedPlaced = true;
  flightState._drCourseHold = placed.speedMps < COURSE_HOLD_SPEED_MPS;
  flightState._drExtrapolating = placed.extrapolating;
  return true;
}

/**
 * Tell the host-supplied placement, if any, that the aircraft `ids` left the
 * layer (removed, the layer off, or the world clock moved it to another time).
 * @param {object|null|undefined} placement
 * @param {Iterable<string>} ids
 */
export function forgetPlacedAircraft(placement, ids) {
  if (!placement) return;
  const known = lastGround.get(placement);
  for (const id of ids) {
    placement.forget(id);
    known?.delete(id);
  }
}

/**
 * Tell the host-supplied placement an aircraft's fix as the layer took it
 * (nothing while the layer follows the world clock): its own time, its
 * position, the height the layer draws it at (NaN when that height is
 * invented), the ground under it in that height's reference (NaN where the
 * layer does not know it), and its reported speed, course and ground state.
 * @param {object} flightState
 * @param {object|null|undefined} placement
 * @param {string} icao24
 * @param {number} fixEpochMs
 * @param {{rawLat: number, rawLon: number, renderAltitudeM: number,
 *   renderAltitudeInvented?: boolean, groundM?: number|null,
 *   onGround?: boolean}} meta
 * @param {number|null|undefined} speedMps
 * @param {number|null|undefined} courseDeg
 */
export function observeLiveAircraft(
  flightState,
  placement,
  icao24,
  fixEpochMs,
  meta,
  speedMps,
  courseDeg,
) {
  if (!placement || followsClock(flightState)) return;
  placement.observe(icao24, {
    timeMs: fixEpochMs,
    lat: meta.rawLat,
    lon: meta.rawLon,
    altitudeM:
      meta.renderAltitudeInvented === true ? NaN : meta.renderAltitudeM,
    groundM: Number.isFinite(meta.groundM) ? meta.groundM : NaN,
    speedMps: Number.isFinite(speedMps) ? speedMps : NaN,
    courseDeg: Number.isFinite(courseDeg) ? courseDeg : NaN,
    headingDeg: NaN,
    onGround: meta.onGround === true,
  });
}

/**
 * The points whose ground a contact needs known at the moment it is selected:
 * under its newest report and under where it is drawn. A poll asks for a
 * selected contact's ground only when the next one comes in, and for other
 * contacts only near the view, so one selected from far away would be drawn
 * at its reported height, which near a runway can be under the field, until
 * then. None for a contact in the air above GROUND_FLOOR_WARM_MAX_ALT_M.
 * @param {{rawLat?: number, rawLon?: number, renderAltitudeM?: number,
 *   onGround?: boolean}|null|undefined} info The contact's record.
 * @param {{x: number, y: number, z: number}|null|undefined} drawn Where it is drawn.
 * @returns {Array<{lat: number, lon: number}>}
 */
export function selectedGroundPoints(info, drawn) {
  if (!info) return [];
  if (
    info.onGround !== true &&
    !(info.renderAltitudeM < GROUND_FLOOR_WARM_MAX_ALT_M)
  )
    return [];
  const points = [];
  if (Number.isFinite(info.rawLat) && Number.isFinite(info.rawLon))
    points.push({ lat: info.rawLat, lon: info.rawLon });
  const at = drawn ? toLonLatH(drawn) : null;
  if (at && Number.isFinite(at.lat) && Number.isFinite(at.lon))
    points.push({ lat: at.lat, lon: at.lon });
  return points;
}

/**
 * Ask for the ground under the tracked aircraft's new report on its own, one
 * request at a time: a poll that comes in while the last one is still out
 * asks nothing (its cell is in the poll's own batch as well). Only ground
 * near the camera, its height counted, is asked for (`floorNearEye`): from a
 * whole-globe view none is.
 * @param {object} flightState The civil or military flight state.
 * @param {object} groundFloor The floor service.
 * @param {object|undefined} info The tracked aircraft's record.
 * @param {{lat: number|null, lon: number|null, heightKm: number}} eye The
 *   point under the camera and the camera's height.
 */
export function askTrackedGround(flightState, groundFloor, info, eye) {
  if (flightState._trackedGroundAsking) return;
  const points = selectedGroundPoints(info, null).filter(({ lat, lon }) =>
    floorNearEye(eye?.lat, eye?.lon, eye?.heightKm, lat, lon),
  );
  const asking = points.length
    ? groundFloor.resolveGroundFloorCells?.(points)
    : null;
  if (!asking) return;
  flightState._trackedGroundAsking = true;
  asking.finally(() => {
    flightState._trackedGroundAsking = false;
  });
}
