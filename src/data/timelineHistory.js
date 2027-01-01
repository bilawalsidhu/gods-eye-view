import {
  fromDegrees,
  fromRadians,
  toCartographicRadians,
  toLonLatH,
} from '../geo/ellipsoid.js';
import {
  julianFromEpochMs,
  julianLessThan,
  secondsDifference,
} from '../geo/julian.js';
import { clone, copyInto } from '../geo/vector.js';
import {
  groundTrailPosition,
  noHeightRunsAlone,
  TRAIL_RUN_JOIN_MAX_MS,
} from './trailFloor.js';
import { greatCircleMeters, initialBearingDeg } from '../geoDistance.js';
import {
  AIRCRAFT_FIX_SPACING_MS,
  AIRCRAFT_FIXES_LIMIT,
  mergeTimelineRuns,
  readTimelineFixes,
  TIMELINE_UNSEEN_MS,
} from '../time/timelineFixes.js';

/** Fixes nearer than this are too close to read a course between. */
const COURSE_MIN_M = 5;

/** The initial great-circle course from one fix to another (degrees from
 * north), or null when they are too close to tell. */
function courseBetween(from, to) {
  if (greatCircleMeters(from, to) < COURSE_MIN_M) return null;
  return initialBearingDeg(from.lat, from.lon, to.lat, to.lon);
}

/**
 * Where in `fixes` (in time order) the fixes to make begin: the last at or
 * before the newest a contact holds, so the held run goes on into the new
 * one and its seam is made again from the new run (its course heads where
 * the new run goes, at the new record's height), and those after it. 0
 * unless `history` is its own fixes around a time (`timeline` entries) and
 * `fixes` starts at or before the newest of them and reaches it.
 * @param {object[]|undefined} history
 * @param {Array<{atMs: number}>} fixes
 * @returns {number}
 */
function heldThrough(history, fixes) {
  const newest = history?.[history.length - 1];
  if (!newest || history[0].timeline !== true || newest.timeline !== true)
    return 0;
  const heldMs = newest.epochMs;
  if (!(fixes[0].atMs <= heldMs && fixes[fixes.length - 1].atMs >= heldMs))
    return 0;
  let index = 0;
  while (index < fixes.length && fixes[index].atMs <= heldMs) index++;
  return index - 1;
}

/**
 * The height a timeline fix is drawn at, and whether it is invented (a trail
 * keeps no position for it). A fix on the ground has none of its own to
 * invent: the trail stands it on the floor. In the air:
 *  - while the record is in the air, at the record's render height moved by
 *    the fix's own barometric change from the record's and, with the geoid,
 *    by the geoid's change from the record's place to the fix's: a fast
 *    contact's fixes span places whose sea level stands apart, and its trail
 *    stands each of them at its own;
 *  - while the record is on the ground its render height is the ground's, so
 *    a fix that says it was in the air stands at its own barometric altitude
 *    plus the geoid, as an airborne record's report does; a fix that does
 *    not say, or has no altitude, is invented.
 * @param {{lat: number, lon: number, onGround?: boolean, altitudeM: number|null}} fix
 * @param {number|null} baroM The record's barometric altitude.
 * @param {{renderAltitudeM: number, renderAltitudeInvented?: boolean, onGround?: boolean}} meta
 * @param {((lat: number, lon: number) => number)|null} geoidHeight
 * @param {number} [recordGeoidM] The geoid at the record's place
 *   (`meta.rawLat`, `meta.rawLon`), when known with `geoidHeight`.
 * @returns {{heightM: number, invented: boolean, ownHeight?: boolean}}
 *   `ownHeight`: the height is the fix's own, not derived from the record's.
 */
function timelineFixHeight(fix, baroM, meta, geoidHeight, recordGeoidM) {
  if (meta.onGround === true) {
    if (fix.onGround === true)
      return { heightM: meta.renderAltitudeM, invented: false };
    if (fix.onGround === false && fix.altitudeM !== null && geoidHeight)
      return {
        heightM: fix.altitudeM + geoidHeight(fix.lat, fix.lon),
        invented: false,
        ownHeight: true,
      };
    return { heightM: meta.renderAltitudeM, invented: true };
  }
  const geoidStepM =
    geoidHeight && Number.isFinite(recordGeoidM)
      ? geoidHeight(fix.lat, fix.lon) - recordGeoidM
      : 0;
  return {
    heightM:
      baroM !== null && fix.altitudeM !== null
        ? meta.renderAltitudeM + (fix.altitudeM - baroM) + geoidStepM
        : meta.renderAltitudeM,
    invented: fix.onGround !== true && meta.renderAltitudeInvented === true,
  };
}

/**
 * The geoid an aircraft layer's records place a barometric report with: the
 * geoid height once it has loaded, 0 until then (as a record's own airborne
 * height is), or null when the records hold no geoid.
 * @param {{geoidReady?: boolean, services?: {geoidHeight?: Function}}|undefined} records
 * @returns {((lat: number, lon: number) => number)|null}
 */
export function recordsGeoid(records) {
  const geoidHeight = records?.services?.geoidHeight;
  if (typeof geoidHeight !== 'function') return null;
  return (lat, lon) => (records.geoidReady ? geoidHeight(lat, lon) : 0);
}

/**
 * An aircraft's motion history with the fixes its record carries at a time
 * (`observation.fixes`, see src/time/timelineFixes.js) merged in, so the
 * layer places it on its own track at any time they span; null when the
 * record carries none. Each fix is drawn at the record's render height,
 * moved by the fix's own barometric change from the record's (and the
 * geoid's change between their places), and heads
 * along its reported track (`courseDeg`), or without one where its track goes
 * next (the last, where it came from). Entries are
 * marked `timeline`.
 * @param {object[]|undefined} history The contact's history entries.
 * @param {object} observation The record, with `fixes` and `baroAltitudeM`.
 * @param {{renderAltitudeM: number, renderAltitudeInvented?: boolean,
 *   onGround?: boolean, rawLat?: number, rawLon?: number}} meta `rawLat` and
 *   `rawLon` are the record's place, where the geoid is read for it.
 * @param {number|null} velocity The record's ground speed (m/s).
 * @param {number} centreMs The snapshot's time: the fixes kept are nearest it.
 * @param {{geoidHeight?: (lat: number, lon: number) => number}} [options] -
 *   The geoid, for a fix in the air while the record is on the ground (with
 *   none, such a fix is invented), and for the geoid's change from the
 *   record's place to each fix while it is in the air (with none, no change).
 * @returns {object[]|null}
 */
export function mergeAircraftTimelineFixes(
  history,
  observation,
  meta,
  velocity,
  centreMs,
  { geoidHeight = null } = {},
) {
  const fixes = readTimelineFixes(observation?.fixes);
  if (!fixes) return null;
  const baroM = Number.isFinite(observation.baroAltitudeM)
    ? observation.baroAltitudeM
    : null;
  // Playing on, the next snapshot's fixes mostly repeat those held: when its
  // run reaches back into the held fixes, those stay as they are and only
  // the seam and the fixes past it are made and added.
  const from = heldThrough(history, fixes);
  const recordGeoidM =
    geoidHeight && Number.isFinite(meta.rawLat) && Number.isFinite(meta.rawLon)
      ? geoidHeight(meta.rawLat, meta.rawLon)
      : undefined;
  const entries = fixes.slice(from).map((fix, offset) => {
    const index = from + offset;
    const course =
      index + 1 < fixes.length
        ? courseBetween(fix, fixes[index + 1])
        : courseBetween(fixes[index - 1], fix);
    const { heightM, invented, ownHeight } = timelineFixHeight(
      fix,
      baroM,
      meta,
      geoidHeight,
      recordGeoidM,
    );
    const entry = {
      time: julianFromEpochMs(fix.atMs),
      epochMs: fix.atMs,
      position: fromDegrees(fix.lon, fix.lat, heightM),
      velocity: fix.speedMps ?? velocity,
      // Its reported track, which the curve between two fixes leaves and
      // reaches them on; without one, the course is read from the fixes.
      track: fix.courseDeg ?? course ?? undefined,
      inventedHeight: invented,
      // Its own barometric altitude: its record's at the time (timelineRecord.js).
      baroM: fix.altitudeM,
      timeline: true,
    };
    // The fix's own ground state, where it says: a trail stands a fix on the
    // ground on the floor, whatever the record is doing now.
    if (typeof fix.onGround === 'boolean') entry.onGround = fix.onGround;
    // Where the ground under it is read, and its height in the air, null on
    // the ground (timelineRecord.js): it is drawn on or above the ground.
    if (fix.onGround === true || !invented) {
      entry.lat = fix.lat;
      entry.lon = fix.lon;
      entry.heightM = fix.onGround === true ? null : heightM;
    }
    // Placed at its own height, not from the record's: a lift of the
    // record onto the floor leaves it where it is.
    if (ownHeight) entry.ownHeight = true;
    return entry;
  });
  return mergeTimelineRuns(
    history ?? [],
    entries,
    (entry) => entry.epochMs,
    centreMs,
    AIRCRAFT_FIXES_LIMIT,
    AIRCRAFT_FIX_SPACING_MS,
  );
}

/**
 * The index of the first history entry at or after `renderTime` (the last
 * entry when none is), by halving: a contact following the clock keeps up to
 * AIRCRAFT_FIXES_LIMIT entries, and it is placed on every fleet tick. The
 * bracketing pair is the entry before it and it.
 * @param {Array<{time: {dayNumber: number, secondsOfDay: number}}>} history
 *   In time order (Julian dates, geo/julian).
 * @param {{dayNumber: number, secondsOfDay: number}} renderTime
 * @returns {number}
 */
export function historyBracketIndex(history, renderTime) {
  let low = 0;
  let high = history.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (julianLessThan(history[mid].time, renderTime)) low = mid + 1;
    else high = mid;
  }
  return low;
}

/**
 * Whether a contact following the clock is not to be drawn at `renderTime`:
 * its history is its own fixes around the time (`timeline` entries), and the
 * time is more than TIMELINE_UNSEEN_MS before the first, when it was not
 * there yet.
 * @param {Array<{time: {dayNumber: number, secondsOfDay: number},
 *   timeline?: boolean}>|undefined} history
 * @param {{dayNumber: number, secondsOfDay: number}} renderTime
 * @returns {boolean}
 */
export function historyUnseenAt(history, renderTime) {
  const first = history?.[0];
  return (
    first?.timeline === true &&
    secondsDifference(first.time, renderTime) > TIMELINE_UNSEEN_MS / 1000
  );
}

/**
 * Lift a grounded contact's history onto the floor: its newest fix to
 * `position`, or, when the history is its own fixes around the time
 * (`timeline` entries, the newest of them later than the time drawn), every
 * fix by the lift from `fromM` to `toM`, so it is not drawn rising to it;
 * a fix in the air placed at its own height (`ownHeight`) stays where it is,
 * and so does one its own ground has placed (`flooredM`, timelineRecord.js).
 * @param {object[]|undefined} history
 * @param {{x: number, y: number, z: number}} position The newest fix lifted (ECEF).
 * @param {number|null} fromM The height it was drawn at.
 * @param {number} toM The height it is lifted to.
 */
export function liftGroundedHistory(history, position, fromM, toM) {
  const newest = history?.[history.length - 1];
  if (!newest) return;
  if (history[0].timeline !== true || !Number.isFinite(fromM)) {
    newest.position = newest.position
      ? copyInto(position, newest.position)
      : clone(position);
    return;
  }
  for (const entry of history) {
    // A fix in the air placed at its own height is not the record's to lift.
    if (entry.ownHeight === true || entry.flooredM !== undefined) continue;
    const carto = toCartographicRadians(entry.position);
    if (!carto) continue;
    copyInto(
      fromRadians(carto.lon, carto.lat, carto.height + (toM - fromM)),
      entry.position,
    );
  }
}

/**
 * Stand every fix of a contact's history at one height (a ground station's
 * floor): each keeps its longitude and latitude, and its position is
 * rewritten in place.
 * @param {object[]|undefined} history
 * @param {number} heightM The height every fix stands at.
 */
export function standHistoryAt(history, heightM) {
  if (!history) return;
  for (const entry of history) {
    const carto = entry?.position && toCartographicRadians(entry.position);
    if (!carto) continue;
    copyInto(fromRadians(carto.lon, carto.lat, heightM), entry.position);
  }
}

/**
 * The history entries a tracked contact's trail has yet to take: those after
 * its newest point (`trail` entries have `timeMs`) up to `untilMs`, the
 * snapshot's time, so the trail grows as the snapshots bring fixes.
 * @param {Array<{epochMs: number}>} history
 * @param {Array<{timeMs: number}>} trail
 * @param {number} untilMs
 * @returns {object[]}
 */
export function historyAfterTrail(history, trail, untilMs) {
  const lastMs = trail.length ? trail[trail.length - 1].timeMs : -Infinity;
  return history.filter(
    (entry) => entry.epochMs > lastMs && entry.epochMs <= untilMs,
  );
}

/**
 * The fixes a tracked aircraft's live record carries (`observation.fixes`,
 * the shape a record at a time carries them in) that its trail has yet to
 * take: those after the trail's newest point, as trail entries made as
 * `mergeAircraftTimelineFixes` makes them (`entries`), and the newest fix the
 * record carries (`throughMs`; -Infinity for none), held or not. A live feed
 * may send a record with its recent fixes; the trail then runs through each
 * of them, the newest included, rather than only through one report a
 * snapshot, and a report no newer than `throughMs` stays off the trail.
 *
 * A fix not on the ground is drawn as a track read for the trail draws its
 * points: with an altitude the layer's track keeps (`hasAltitude`; above
 * zero unless given), at that barometric altitude over the geoid; without
 * one, by the track's floor rule (trailFloor.js `noHeightRunsAlone`, on
 * `groundFloor`): on the floor when part of a short run next to the ground,
 * else as no position, the line breaking there. So the trail has no step
 * where the two meet and stays put when the track is read again over them.
 * A fix on the ground stands on the floor, as at a time.
 * @param {Array<{timeMs: number}>} trail The tracked trail's fixes, in time order.
 * @param {object} observation The record, with `fixes` and `baroAltitudeM`.
 * @param {{renderAltitudeM: number, renderAltitudeInvented?: boolean,
 *   onGround?: boolean}} meta
 * @param {number|null} velocity The record's ground speed (m/s).
 * @param {{geoidHeight?: ((lat: number, lon: number) => number)|null,
 *   hasAltitude?: (altitudeM: number) => boolean, groundFloor?: object}} [options]
 * @returns {{entries: object[], throughMs: number}}
 */
export function liveFixesAfterTrail(
  trail,
  observation,
  meta,
  velocity,
  options = {},
) {
  const fixes = readTimelineFixes(observation?.fixes);
  if (!fixes) return { entries: [], throughMs: -Infinity };
  let throughMs = -Infinity;
  const byTime = new Map();
  for (const fix of fixes) {
    throughMs = Math.max(throughMs, fix.atMs);
    byTime.set(fix.atMs, fix);
  }
  const merged = mergeAircraftTimelineFixes(
    [],
    observation,
    meta,
    velocity,
    // The newest are kept: the trail grows at its end.
    Number.MAX_SAFE_INTEGER,
    options,
  );
  const entries = merged ? historyAfterTrail(merged, trail, Infinity) : [];
  const geoidHeight = options?.geoidHeight ?? null;
  const hasAltitude = options?.hasAltitude ?? ((altitudeM) => altitudeM > 0);
  const groundFloor = options?.groundFloor ?? null;
  // Each carried fix and the trail's own points just before them, as the
  // track's points are floored (trailFloor.js): where it is, whether on the
  // ground, its height over the ellipsoid (null for none).
  const points = [];
  const firstMs = entries.length ? entries[0].epochMs : Infinity;
  for (const fix of trail ?? []) {
    if (!fix?.position || !(fix.timeMs >= firstMs - TRAIL_RUN_JOIN_MAX_MS))
      continue;
    const at = toLonLatH(fix.position);
    if (!at) continue;
    points.push({
      lat: at.lat,
      lon: at.lon,
      timeMs: fix.timeMs,
      onGround: fix.onGround === true,
      heightM: at.height,
    });
  }
  const context = points.length;
  for (const entry of entries) {
    const fix = byTime.get(entry.epochMs);
    const point = {
      lat: fix?.lat ?? 0,
      lon: fix?.lon ?? 0,
      timeMs: entry.epochMs,
      onGround: fix?.onGround === true,
      heightM: null,
    };
    points.push(point);
    if (!fix || fix.onGround === true) {
      point.onGround = true;
      continue;
    }
    if (!(fix.altitudeM !== null && hasAltitude(fix.altitudeM))) continue;
    const heightM =
      fix.altitudeM + (geoidHeight ? geoidHeight(fix.lat, fix.lon) : 0);
    point.heightM = heightM;
    entry.position = fromDegrees(fix.lon, fix.lat, heightM);
    entry.lat = fix.lat;
    entry.lon = fix.lon;
    entry.heightM = heightM;
    entry.inventedHeight = false;
    entry.ownHeight = true;
  }
  // A fix with no altitude the track keeps is floored as the track's point
  // would be: by the track's own rule, part of a short run next to the
  // ground (a take-off roll) rests on the floor there; any other, or one
  // whose floor is not known yet, breaks the line.
  const floorOf = (lat, lon) =>
    groundFloor ? groundTrailPosition(groundFloor, lat, lon) : null;
  const alone = noHeightRunsAlone(
    points,
    points.map(({ lat, lon }) => floorOf(lat, lon)?.heightM ?? null),
  );
  entries.forEach((entry, index) => {
    const point = points[context + index];
    if (point.onGround || point.heightM !== null) return;
    const placed = alone[context + index]
      ? null
      : floorOf(point.lat, point.lon);
    if (!placed) {
      entry.inventedHeight = true;
      return;
    }
    entry.position = placed.position;
    entry.lat = point.lat;
    entry.lon = point.lon;
    entry.heightM = placed.heightM;
    entry.inventedHeight = false;
  });
  return { entries, throughMs };
}
