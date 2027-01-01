/**
 * @module trailFloor
 * @description Where a tracked aircraft's trail meets the ground: its history
 * floored on the ground under it, the floor work each poll asks for the
 * history, and live reports on the ground placed on the floor.
 *
 * A history point on the ground stands on its own cell's floor, the floor the
 * live aircraft stand on (the rendered mesh where it has been sampled, else
 * the bare-earth DEM). While that floor is unknown the point is left out and
 * the line breaks there; it is never drawn at sea level, at 0 m, at its
 * barometric height or on another cell's floor. A run of points in the air
 * with no altitude rests on the floor too, but only the part of it within
 * TRAIL_RUN_JOIN_MAX_MS and TRAIL_RUN_JOIN_MAX_KM of a ground point (or one
 * low over a known floor) next to it joins the line; the rest is a dropout
 * and stands alone. The mesh is read only under points the feed marks as on
 * the ground, never in a cell a contact of the same poll is in, and a cell
 * whose probes the mesh gate keeps refusing is given up after
 * TRAIL_FLOOR_MAX_REFUSALS. When the floor under the history moves, the
 * history is built again ahead of the live reports.
 *
 * Only a point near the camera has its floor asked for (`nearCamera`): from a
 * whole-globe view none is, so following from there downloads no ground. Of
 * those, the history asks under the points that stand on the floor (on the
 * ground, or with no altitude) and those low enough to be joined to them or
 * held above it (under GROUND_FLOOR_WARM_MAX_ALT_M), as live contacts do; a
 * point at cruise stands at its altitude. The history is read again each
 * refresh, so points the camera has come near since are asked for then.
 *
 * Civil and military flight tracking share these rules.
 */
import { fromDegrees, toLonLatH } from '../geo/ellipsoid.js';
import { approxDistanceKm } from './approxDistance.js';
import {
  GROUND_FLOOR_CLAMP_RADIUS_KM,
  GROUND_FLOOR_WARM_MAX_ALT_M,
  floorNearEye,
} from '../layers/flights/recordPolicy.js';
import { STALE_HOLD_MAX_HEIGHT_M } from './motionModel.js';
import {
  insertTrailFix,
  joinTrailBackfill,
  trailBackfillFixes,
  trailFixBreaks,
} from './trailContinuity.js';
import {
  TRAIL_FLOOR_MAX_CELLS,
  TRAIL_FLOOR_PROBE_SHARE,
  TRAIL_FLOOR_RETRY_POLLS,
  TRAIL_FLOOR_MAX_REFUSALS,
} from './trailFloorPolicy.js';

export {
  TRAIL_FLOOR_MAX_CELLS,
  TRAIL_FLOOR_PROBE_SHARE,
  TRAIL_FLOOR_RETRY_POLLS,
  TRAIL_FLOOR_MAX_REFUSALS,
};

/** @constant {number} A point with no altitude joins a ground point next to
 *  its run only this close in time (ms). */
export const TRAIL_RUN_JOIN_MAX_MS = 120_000;

/** @constant {number} ...and this close in distance (km). */
export const TRAIL_RUN_JOIN_MAX_KM = 3;

/**
 * Which points of `points` stand alone: those of a run in the air with no
 * altitude (`heightM` null, not `onGround`) that do not join the line. A run
 * joins the line where it is next to a ground point, or one low over a known
 * floor (within STALE_HOLD_MAX_HEIGHT_M, the height a contact counts as
 * landing or taking off at): a take-off roll, the end of an approach. Only
 * the part of the run within TRAIL_RUN_JOIN_MAX_MS and TRAIL_RUN_JOIN_MAX_KM
 * of that point joins it, resting on the floor; the rest of the run is a
 * dropout and stands alone, so a long gap is never drawn along the ground.
 * Every other point is not alone.
 * @param {Array<{lat: number, lon: number, timeMs: number, onGround?: boolean,
 *   heightM: number|null}>} points - In time order; heights over the
 *   ellipsoid.
 * @param {Array<number|null>} floors - Each point's floor height, null where
 *   unknown.
 * @returns {boolean[]}
 */
export function noHeightRunsAlone(points, floors) {
  const count = points.length;
  const noHeight = (i) => !points[i].onGround && points[i].heightM == null;
  const nearTo = (k, anchor) => {
    const a = points[k];
    const b = points[anchor];
    return (
      Math.abs(a.timeMs - b.timeMs) <= TRAIL_RUN_JOIN_MAX_MS &&
      approxDistanceKm(a.lat, a.lon, b.lat, b.lon) <= TRAIL_RUN_JOIN_MAX_KM
    );
  };
  const lowOrGround = (i) => {
    const { onGround, heightM } = points[i];
    return (
      onGround === true ||
      (heightM != null &&
        floors[i] != null &&
        heightM - floors[i] < STALE_HOLD_MAX_HEIGHT_M)
    );
  };
  const alone = new Array(count).fill(false);
  for (let start = 0; start < count;) {
    if (!noHeight(start)) {
      start += 1;
      continue;
    }
    let end = start;
    while (end < count && noHeight(end)) end += 1;
    // The part that joins point `start - 1` (from its start) and point `end`
    // (back from its end); `[from, to)` stays alone.
    let from = start;
    let to = end;
    if (start > 0 && lowOrGround(start - 1))
      while (from < end && nearTo(from, start - 1)) from += 1;
    if (end < count && lowOrGround(end))
      while (to > from && nearTo(to - 1, end)) to -= 1;
    alone.fill(true, from, to);
    start = end;
  }
  return alone;
}

/** A height that moves less than this keeps its vertex: a re-read floor
 *  jitters by centimetres, and an unchanged vertex is not drawn again. */
const SAME_HEIGHT_M = 0.25;
const sameHeight = (a, b) =>
  a == null ? b == null : b != null && Math.abs(a - b) <= SAME_HEIGHT_M;

/**
 * Whether the floor at `lat`, `lon` is near enough the camera to be seen, its
 * height counted (`floorNearEye`), and so worth asking for. With no camera to
 * ask (null), every floor is.
 * @param {{lat: number, lon: number, heightKm: number}|null} eye - The point
 *   under the camera and the camera's height.
 * @param {number} lat @param {number} lon
 * @returns {boolean}
 */
export function nearCamera(eye, lat, lon) {
  return !eye || floorNearEye(eye.lat, eye.lon, eye.heightKm, lat, lon);
}

/** The floor service's members, with defaults for those an application's
 *  floor service may predate: the floor work then reads the DEM cell grid
 *  and no mesh. */
function floorMembers(groundFloor) {
  const {
    resolveGroundFloorCellsBounded,
    floorAltitudeM,
    cachedGroundFloor,
    coarseFloorCoord = (lat, lon) => ({
      lat: Number(lat.toFixed(3)),
      lon: Number(lon.toFixed(3)),
    }),
    cachedMeshFloor = () => null,
    meshFloorPreferred = () => true,
  } = groundFloor;
  return {
    resolveGroundFloorCellsBounded,
    floorAltitudeM,
    cachedGroundFloor,
    coarseFloorCoord,
    cachedMeshFloor,
    meshFloorPreferred,
  };
}

/**
 * Floor a tracked aircraft's history on the ground and put it ahead of its
 * live reports. Waits at most the floor service's bounded lookup before the
 * first paint; a lookup that outlives it re-floors the history once it lands.
 * `publish` is handed the history's floor (`{current, refloor, floorCells}`)
 * once it is painted: the poll asks it for its cells (`trailFloorBatch`) and
 * floors the history again on what they found (`refloor`).
 * @param {object} options
 * @param {Array<{lat: number, lon: number, timeMs: number, onGround: boolean,
 *   heightM: number|null, simulated?: boolean}>} options.points - The history,
 *   oldest first; `heightM` is the point's own ellipsoidal height, or null
 *   when it has none; `simulated` marks a simulated contact's point, whose
 *   fix never breaks from another such for speed (`trailFixBreaks`).
 *   Only the newest `maxPoints` are looked up and kept (mutated).
 * @param {object} options.groundFloor - The floor service.
 * @param {number} options.meshReachKm - How far from the camera the mesh
 *   sampler reads.
 * @param {number} options.maxPoints - The trail's point limit.
 * @param {() => boolean} options.current - Whether the trail is still the one
 *   this history is for.
 * @param {() => object[]} options.fixes - The trail's fixes now.
 * @param {(fixes: object[]) => void} options.show - Keep and draw these fixes.
 * @param {() => {onGroundNow?: boolean, nowMs: number}} options.groundNow -
 *   The aircraft's ground state now, for the join.
 * @param {(floor: object) => void} options.publish - Keep the history's floor.
 * @param {() => ({lat: number, lon: number, heightKm: number}|null)} [options.eye] -
 *   Where the camera is now (`nearCamera`); only floors near it are asked for.
 * @returns {Promise<void>}
 */
export async function floorTrailHistory({
  points: parsed,
  groundFloor,
  meshReachKm,
  maxPoints,
  current,
  fixes,
  show,
  groundNow,
  publish,
  eye = () => null,
}) {
  const {
    resolveGroundFloorCellsBounded,
    floorAltitudeM,
    cachedGroundFloor,
    coarseFloorCoord,
    cachedMeshFloor,
    meshFloorPreferred,
  } = floorMembers(groundFloor);
  if (!parsed.length) return;
  // Only the newest maxPoints are ever drawn: the rest is neither looked up
  // nor kept.
  if (parsed.length > maxPoints) parsed.splice(0, parsed.length - maxPoints);

  // The lookup is BOUNDED, not a blocking await: a cold lookup across a long
  // path could stall the paint for seconds. Paint with whatever cells are
  // warm; the lookup keeps filling the cache in the background, and the
  // history is floored again once it lands.
  // Only points near the camera ask, and of those the ones on the floor or
  // low over it; the rest are asked for once the camera comes near them.
  const lookupEye = eye();
  const floorLookup = await resolveGroundFloorCellsBounded(
    parsed.filter(
      ({ lat, lon, onGround, heightM }) =>
        (onGround ||
          heightM == null ||
          heightM < GROUND_FLOOR_WARM_MAX_ALT_M) &&
        nearCamera(lookupEye, lat, lon),
    ),
  );
  // Tracking may have moved on while the lookup was in flight.
  if (!current()) return;

  // Every point is kept, each leg its own segment. A ground point stands on
  // the floor, and is left out (the line breaks there) until the floor under
  // it is known, never drawn at its own height. A point in the air with no
  // altitude rests on the floor too (see `layout`).
  const waypoints = parsed.map(
    ({ lat, lon, heightM, onGround, timeMs, track, simulated }) => ({
      lat,
      lon,
      track,
      simulated: simulated === true,
      cell: null,
      key: null,
      timeMs,
      onGround,
      heightM,
      noHeight: !onGround && heightM == null,
      // Its floor is asked for near the camera, and it is cold until known:
      // one it stands on (on the ground, or with no altitude), or one it is
      // low enough over to be joined to it or held above it.
      wantsFloor:
        onGround || heightM == null || heightM < GROUND_FLOOR_WARM_MAX_ALT_M,
    }),
  );
  const count = waypoints.length;
  // Heights on the floor as it reads now: the rendered mesh where a poll has
  // sampled it, else the bare-earth DEM (`cachedGroundFloor`).
  const layout = () => {
    const floors = waypoints.map(({ lat, lon }) => cachedGroundFloor(lat, lon));
    // A point that stands on the floor stands on its own cell's floor only,
    // and is left out until that is known: a floor from another cell, even a
    // nearby one, can be at another height.
    const heights = waypoints.map(({ onGround, heightM }, i) =>
      floorAltitudeM(onGround ? null : heightM, floors[i]),
    );
    const alone = noHeightRunsAlone(waypoints, floors);
    let cold = 0;
    for (let i = 0; i < count; i++)
      if (floors[i] == null && waypoints[i].wantsFloor) cold += 1;
    return { heights, alone, cold };
  };
  const backfillFixes = ({ alone }, positions) =>
    trailBackfillFixes(
      waypoints.map(({ timeMs, onGround, track, simulated }, i) => ({
        position: positions[i],
        timeMs,
        nullAltitude: alone[i],
        onGround,
        track,
        simulated,
      })),
    );
  // A history that ends in the air does not join an aircraft now on the
  // ground (or the reverse) across a landing or take-off nobody saw.
  const join = (backfill, live) => {
    const { onGroundNow, nowMs } = groundNow();
    return joinTrailBackfill(backfill, live, maxPoints, {
      backfillEndsOnGround: parsed[parsed.length - 1].onGround,
      onGroundNow,
      nowMs,
    });
  };
  let shown = layout();
  let onMesh = meshFloorPreferred();
  let positions = shown.heights.map((height, i) =>
    height == null
      ? null
      : fromDegrees(waypoints[i].lon, waypoints[i].lat, height),
  );
  let backfill = backfillFixes(shown, positions);
  // The history's own fixes, taken before the join: with no live fix the
  // joined trail is the history's array, and live reports appended to it
  // later are not history.
  let shownFixes = new Set(backfill.fixes);
  show(join(backfill, fixes()));

  // Floored again when the floor under the history changes (a DEM lookup
  // that outlived the deadline, a cold cell a poll asked for again, or mesh
  // readings a poll took): the history is rebuilt ahead of the live fixes
  // and drawn once, only when a vertex moves or a run joins or breaks, and
  // never once tracking has moved on. A vertex that did not move keeps its
  // position, so its stretch of line is not drawn again.
  let pollCount = 0;
  /** Whether the camera is higher than any floor's reach (floorNearEye). */
  const eyeTooHigh = (at = eye()) =>
    at != null && at.heightKm > GROUND_FLOOR_CLAMP_RADIUS_KM;
  /** @type {Map<string, number>} Cell → poll its probe kept no reading. */
  const missedAt = new Map();
  /** @type {Map<string, number>} Cell → probes the mesh gate refused. */
  const refusals = new Map();
  const cellKey = (lat, lon) => {
    const cell = coarseFloorCoord(lat, lon);
    return `${cell.lat},${cell.lon}`;
  };
  /** A point with its floor cell and the cell's key, worked out once. */
  const withCell = (waypoint) => {
    if (!waypoint.cell) {
      waypoint.cell = coarseFloorCoord(waypoint.lat, waypoint.lon);
      waypoint.key = `${waypoint.cell.lat},${waypoint.cell.lon}`;
    }
    return waypoint;
  };
  // The sampler's reports for one poll's batch, which can come frames after
  // the poll (its probes are spread over frames): bound to that poll's
  // offered cells and count, so a late report lands in its own cell, and
  // dropped once tracking has moved on or the layer stopped. A point in a
  // cell this poll did not offer (a contact's) is not the history's.
  const reportsFor = (offered, poll) => ({
    onMissed: ({ lat, lon }) => {
      const key = cellKey(lat, lon);
      if (current() && offered.has(key))
        missedAt.set(key, Math.max(missedAt.get(key) ?? -Infinity, poll));
    },
    onRefused: ({ lat, lon }) => {
      const key = cellKey(lat, lon);
      if (current() && offered.has(key))
        refusals.set(key, (refusals.get(key) ?? 0) + 1);
    },
  });
  /**
   * Floor the history again on the floor as it reads now.
   * @param {{force?: boolean, rejoin?: boolean}} [options] - `force`: even
   *   on a globe stack with every floor known; `rejoin`: judge the join to
   *   the live reports again even when no vertex moved (a live report was
   *   placed on the floor).
   * @returns {boolean} Whether the trail was drawn again.
   */
  const refloor = ({ force = false, rejoin = false } = {}) => {
    if (!current()) return false;
    // On a globe stack with every floor known nothing can move it, nor
    // with the camera higher than any floor's reach: from there none is
    // asked for, and one that comes in is laid out once it comes down.
    if (
      !force &&
      !rejoin &&
      !onMesh &&
      !meshFloorPreferred() &&
      (shown.cold === 0 || eyeTooHigh())
    )
      return false;
    onMesh = meshFloorPreferred();
    const next = layout();
    const moved = next.heights.some(
      (height, i) =>
        !sameHeight(height, shown.heights[i]) ||
        next.alone[i] !== shown.alone[i],
    );
    if (!moved) {
      shown = { ...shown, cold: next.cold };
      if (!rejoin) return false;
      show(
        join(
          backfill,
          fixes().filter((fix) => !shownFixes.has(fix)),
        ),
      );
      return true;
    }
    const kept = next.heights.map((height, i) =>
      sameHeight(height, shown.heights[i]) ? shown.heights[i] : height,
    );
    positions = kept.map((height, i) =>
      height == null
        ? null
        : height === shown.heights[i] && positions[i]
          ? positions[i]
          : fromDegrees(waypoints[i].lon, waypoints[i].lat, height),
    );
    shown = { ...next, heights: kept };
    const previous = shownFixes;
    backfill = backfillFixes(shown, positions);
    shownFixes = new Set(backfill.fixes);
    show(
      join(
        backfill,
        fixes().filter((fix) => !previous.has(fix)),
      ),
    );
    return true;
  };
  // This poll's share of the floor work, newest first, one point per floor
  // cell and at most TRAIL_FLOOR_MAX_CELLS of each kind:
  //  - `cold`: cells near the camera (`nearCamera`) with no floor under a
  //    point that wants one (on it, or low over it), asked of the DEM again
  //    so a failed lookup recovers, and so a point left out from afar is
  //    floored once the camera comes near it;
  //  - `mesh`: warm cells under a ground report (`onGround`). Never under a
  //    report in the air, with an altitude or without one (a take-off roll is
  //    drawn on the runway, but nothing says it was over it): its probe could
  //    land on a roof or a bridge the cell's grounded aircraft would then
  //    stand on. Left out once read, while a contact of this poll is in the
  //    cell (its own probe reads the cell where it is), with their centre
  //    beyond the sampler's reach from the camera, while a probe that kept
  //    nothing waits TRAIL_FLOOR_RETRY_POLLS, and for good once the mesh gate
  //    has refused TRAIL_FLOOR_MAX_REFUSALS probes there.
  // A cell counts for a list once a point in it is taken or the cell is
  // settled for that list, not when a point that does not need it (a later
  // pass high over the field) comes first.
  const floorCells = (viewerLat, viewerLon, points = []) => {
    pollCount += 1;
    const offered = new Set();
    const mesh = [];
    const cold = [];
    const reports = reportsFor(offered, pollCount);
    const preferred = meshFloorPreferred();
    // A camera higher than any floor's reach (floorNearEye) asks for none,
    // and the history is not walked for them.
    const pollEye = eye();
    const wantCold = shown.cold > 0 && !eyeTooHigh(pollEye);
    if (!preferred && !wantCold) return { mesh, cold, ...reports };
    const reach = Number.isFinite(viewerLat) && Number.isFinite(viewerLon);
    // Cells settled for the mesh list, starting with the ones the contacts of
    // this poll are in: those are theirs to probe.
    const meshSeen = new Set();
    if (preferred)
      for (const point of points)
        if (Number.isFinite(point?.lat) && Number.isFinite(point?.lon))
          meshSeen.add(cellKey(point.lat, point.lon));
    const coldSeen = new Set();
    for (
      let i = count - 1;
      i >= 0 &&
      ((preferred && mesh.length < TRAIL_FLOOR_MAX_CELLS) ||
        (wantCold && cold.length < TRAIL_FLOOR_MAX_CELLS));
      i -= 1
    ) {
      const { lat, lon, onGround, wantsFloor, cell, key } = withCell(
        waypoints[i],
      );
      const floorM = cachedGroundFloor(lat, lon);
      if (floorM == null) {
        if (
          wantsFloor &&
          cold.length < TRAIL_FLOOR_MAX_CELLS &&
          !coldSeen.has(key) &&
          nearCamera(pollEye, lat, lon)
        ) {
          coldSeen.add(key);
          cold.push({ lat, lon });
        }
        continue;
      }
      if (!preferred || mesh.length >= TRAIL_FLOOR_MAX_CELLS) continue;
      if (meshSeen.has(key)) continue;
      if (
        cachedMeshFloor(lat, lon) != null ||
        (refusals.get(key) ?? 0) >= TRAIL_FLOOR_MAX_REFUSALS ||
        pollCount - (missedAt.get(key) ?? -Infinity) <
          TRAIL_FLOOR_RETRY_POLLS ||
        (reach &&
          approxDistanceKm(viewerLat, viewerLon, cell.lat, cell.lon) >
            meshReachKm)
      ) {
        meshSeen.add(key);
        continue;
      }
      if (!onGround) continue;
      meshSeen.add(key);
      mesh.push({ lat, lon });
      offered.add(key);
    }
    return { mesh, cold, ...reports };
  };
  publish({ current, refloor, floorCells });
  if (floorLookup?.late) {
    await floorLookup.late;
    refloor({ force: true });
  }
}

/**
 * This poll's floor batch with the tracked history in it: `warm` for the
 * DEM warm (the contacts' points, then the history's cold cells), `mesh` for
 * the mesh sampler (the history's first TRAIL_FLOOR_PROBE_SHARE cells ahead
 * of the contacts' points, so a busy airport cannot starve it, and the rest
 * of its cells after them; never a cell a contact is in), and, with the
 * history in it, the sampler's `onMissed` / `onRefused` reports for this
 * poll's cells.
 * @param {{current: () => boolean, floorCells: Function}|null} floor - The
 *   history's floor, from `floorTrailHistory`.
 * @param {Array<{lat: number, lon: number}>} points - The contacts' cells.
 * @param {number|null} viewerLat @param {number|null} viewerLon - Viewer subpoint.
 * @returns {{warm: Array<{lat: number, lon: number}>, mesh: Array<{lat: number, lon: number}>,
 *   onMissed?: (point: {lat: number, lon: number}) => void,
 *   onRefused?: (point: {lat: number, lon: number}) => void}}
 */
export function trailFloorBatch(floor, points, viewerLat, viewerLon) {
  const trail = floor?.current()
    ? floor.floorCells(viewerLat, viewerLon, points)
    : null;
  if (!trail?.mesh.length && !trail?.cold.length)
    return { warm: points, mesh: points };
  return {
    onMissed: trail.onMissed,
    onRefused: trail.onRefused,
    warm: trail.cold.length ? points.concat(trail.cold) : points,
    mesh: trail.mesh.length
      ? trail.mesh
          .slice(0, TRAIL_FLOOR_PROBE_SHARE)
          .concat(points, trail.mesh.slice(TRAIL_FLOOR_PROBE_SHARE))
      : points,
  };
}

/**
 * Where a live report on the ground stands: on its own cell's floor, or
 * nowhere (null) while that is unknown. Never at the height the report was
 * drawn at, sea level or 0 m.
 * @param {object} groundFloor - The floor service.
 * @param {number} lat @param {number} lon - The report's position.
 * @returns {{position: {x: number, y: number, z: number}, heightM: number}|null}
 */
export function groundTrailPosition(groundFloor, lat, lon) {
  const { floorAltitudeM, cachedGroundFloor } = floorMembers(groundFloor);
  const heightM = floorAltitudeM(null, cachedGroundFloor(lat, lon));
  return heightM == null
    ? null
    : { position: fromDegrees(lon, lat, heightM), heightM };
}

/**
 * Place the trail's live reports on the ground (those with `ground`, see
 * `insertTrailFix`) on the floor as it reads now: one left out while its
 * floor was unknown appears, and one whose floor moved by more than
 * SAME_HEIGHT_M moves with it. The breaks on both sides of each are judged
 * again. A report whose floor is unknown stays as it is.
 * @param {object[]} fixes - The trail, mutated.
 * @param {object} groundFloor - The floor service.
 * @returns {boolean} Whether any report moved or appeared.
 */
export function floorGroundTrailFixes(fixes, groundFloor) {
  let changed = false;
  for (let i = 0; i < fixes.length; i++) {
    const fix = fixes[i];
    if (!fix.ground) continue;
    const placed = groundTrailPosition(
      groundFloor,
      fix.ground.lat,
      fix.ground.lon,
    );
    if (!placed) continue;
    if (fix.position && sameHeight(fix.ground.heightM, placed.heightM))
      continue;
    fix.position = placed.position;
    fix.ground.heightM = placed.heightM;
    fix.nullAltitude = false;
    fix.breakBefore = trailFixBreaks(fixes[i - 1], fix);
    const after = fixes[i + 1];
    if (after) after.breakBefore = trailFixBreaks(fix, after);
    changed = true;
  }
  return changed;
}

/**
 * The cells under the trail's live reports on the ground whose floor is
 * still unknown and near the camera (`nearCamera`), newest first, one per
 * cell and at most TRAIL_FLOOR_MAX_CELLS: asked of the DEM again so a failed
 * lookup recovers.
 * @param {object[]} fixes - The trail.
 * @param {object} groundFloor - The floor service.
 * @param {{lat: number, lon: number, heightKm: number}|null} [eye] - Where
 *   the camera is; null asks for every cell.
 * @returns {Array<{lat: number, lon: number}>}
 */
export function coldGroundTrailCells(fixes, groundFloor, eye = null) {
  const { cachedGroundFloor, coarseFloorCoord } = floorMembers(groundFloor);
  const cells = [];
  const seen = new Set();
  for (
    let i = fixes.length - 1;
    i >= 0 && cells.length < TRAIL_FLOOR_MAX_CELLS;
    i -= 1
  ) {
    const ground = fixes[i].ground;
    if (!ground || fixes[i].position) continue;
    if (cachedGroundFloor(ground.lat, ground.lon) != null) continue;
    if (!nearCamera(eye, ground.lat, ground.lon)) continue;
    const cell = coarseFloorCoord(ground.lat, ground.lon);
    const key = `${cell.lat},${cell.lon}`;
    if (seen.has(key)) continue;
    seen.add(key);
    cells.push({ lat: ground.lat, lon: ground.lon });
  }
  return cells;
}

/** Where a position stands as lat/lon, or null when it has none. */
function lonLatOf(position) {
  const carto = toLonLatH(position);
  return carto ? { lat: carto.lat, lon: carto.lon } : null;
}

/**
 * Put a live report into the trail, in time order (`insertTrailFix`). One in
 * the air goes in at `air(position)`. One on the ground stands on its own
 * cell's floor, never at the height the contact is drawn at (a geoid or 0 m
 * stand-in, a barometric height, a neighbouring cell's floor): while that
 * floor is unknown the report is left out and the line breaks there, and
 * `refloorLiveTrail` places it once the floor lands.
 * @param {object[]} fixes - The trail, mutated.
 * @param {{x: number, y: number, z: number}} position - Owned position.
 * @param {number} timeMs - The report's epoch ms.
 * @param {number} maxPoints - Point limit across all segments.
 * @param {object} groundFloor - The floor service.
 * @param {{nullAltitude?: boolean, onGround?: boolean, track?: number,
 *   estimated?: boolean, breakBefore?: boolean, simulated?: boolean}} [options] - As
 *   `insertTrailFix`; `onGround` places the report on the floor.
 * @param {(position: object) => object} [air] - Where a report in the air
 *   goes; as reported by default.
 * @returns {object[]} `fixes`.
 */
export function insertTrailReport(
  fixes,
  position,
  timeMs,
  maxPoints,
  groundFloor,
  options = {},
  air = (p) => p,
) {
  let placed = position;
  let ground;
  if (options.nullAltitude) placed = position;
  else if (options.onGround === true) {
    const at = lonLatOf(position);
    const onFloor = at && groundTrailPosition(groundFloor, at.lat, at.lon);
    placed = onFloor?.position ?? null;
    if (at) ground = { ...at, heightM: onFloor?.heightM ?? null };
  } else placed = air(position);
  return insertTrailFix(fixes, placed, timeMs, maxPoints, {
    ...options,
    nullAltitude: options.nullAltitude === true || !placed,
    ground,
  });
}

/**
 * Where the trail's head ends at the aircraft: in the air at `air(head)`; on
 * the ground on the floor under it, or nowhere (no head is drawn) while that
 * floor is unknown.
 * @param {object} groundFloor - The floor service.
 * @param {{x: number, y: number, z: number}} head - Where the aircraft is drawn (owned).
 * @param {boolean} onGround - Whether the aircraft is on the ground.
 * @param {(position: object) => object} [air] - Where it ends in the air.
 * @returns {{x: number, y: number, z: number}|null}
 */
export function trailHeadEnd(groundFloor, head, onGround, air = (p) => p) {
  if (!onGround) return air(head);
  const at = lonLatOf(head);
  return (
    (at && groundTrailPosition(groundFloor, at.lat, at.lon)?.position) ?? null
  );
}

/**
 * This poll's floor batch for a tracked trail: the history's
 * (`trailFloorBatch`), plus the cells under the live reports on the ground
 * whose floor is still unknown, asked of the DEM again.
 * @param {object|null} floor - The history's floor, from `floorTrailHistory`.
 * @param {object[]} fixes - The trail.
 * @param {object} groundFloor - The floor service.
 * @param {Array<{lat: number, lon: number}>} points - The contacts' cells.
 * @param {number|null} viewerLat @param {number|null} viewerLon - Viewer subpoint.
 * @param {{lat: number, lon: number, heightKm: number}|null} [eye] - Where
 *   the camera is, for the live reports' cells (`coldGroundTrailCells`).
 * @returns {ReturnType<typeof trailFloorBatch>}
 */
export function liveTrailFloorBatch(
  floor,
  fixes,
  groundFloor,
  points,
  viewerLat,
  viewerLon,
  eye = null,
) {
  const batch = trailFloorBatch(floor, points, viewerLat, viewerLon);
  const cold = coldGroundTrailCells(fixes, groundFloor, eye);
  return cold.length ? { ...batch, warm: batch.warm.concat(cold) } : batch;
}

/**
 * After a poll has asked for the floor: place the live reports on the ground
 * on the floor as it reads now (`floorGroundTrailFixes`), and floor the
 * history again if the floor under it changed, judging its join to the live
 * reports again when one was placed.
 * @param {object|null} floor - The history's floor, from `floorTrailHistory`.
 * @param {object[]} fixes - The trail, mutated.
 * @param {object} groundFloor - The floor service.
 * @param {() => void} redraw - Draw the trail again.
 * @returns {boolean} Whether the trail was drawn again.
 */
export function refloorLiveTrail(floor, fixes, groundFloor, redraw) {
  const placed = floorGroundTrailFixes(fixes, groundFloor);
  const redrawn = floor?.refloor({ rejoin: placed }) ?? false;
  if (placed && !redrawn) redraw();
  return placed || redrawn;
}

/** A trail fix's ground state: true, false, or undefined when it does not say. */
function fixOnGround(fix) {
  if (!fix) return undefined;
  if (fix.ground) return true;
  return typeof fix.onGround === 'boolean' ? fix.onGround : undefined;
}

/**
 * Whether the aircraft is on the ground at the time it is drawn, read off
 * the trail's reports around that time rather than its newest report: with a
 * display delay, or a clock in the past, it can still be drawn on the
 * approach after a report on the ground has come in. On the ground when the
 * last report at or before that time was, unless the next one is in the air
 * (it is taking off between them); when the reports do not say, as `now`.
 * @param {object[]} fixes - The trail.
 * @param {number} count - Its reports at or before the time drawn (`trailBodyCount`).
 * @param {boolean} now - Whether the aircraft's newest report is on the ground.
 * @returns {boolean}
 */
export function trailOnGroundAt(fixes, count, now) {
  const last = fixOnGround(fixes[count - 1]);
  if (last === undefined) return now;
  return last && fixOnGround(fixes[count]) !== false;
}
