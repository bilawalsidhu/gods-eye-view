/**
 * @module positionPlausibility
 * @description Whether an aircraft's reported position can be believed.
 *
 * An ADS-B surface position message fixes longitude only within a 90° window.
 * A receiver that resolves the wrong window puts the aircraft 90°, 180° or 270°
 * of longitude from where it is, at the same latitude: often in mid-ocean, still
 * on the ground. Two checks catch it.
 *
 * - `judgeFix`: a fix more than 25 km from the last accepted one, at more than
 *   POSITION_JUMP_MAX_SPEED_KT (the interval floored at 5 s), is held back as
 *   a candidate and the aircraft stays where it was. A newer fix decides: one
 *   that follows on from the old position drops the candidate, one that
 *   follows on from the candidate confirms it. The candidate re-sent with the
 *   same fix time is no new fix and confirms nothing, until it has been held
 *   POSITION_HOLD_MAX_MS: a feed that keeps re-sending a real relocation (a
 *   parked aircraft's frozen fix) is believed then.
 *   After a long gap (oceanic re-acquisition) the implied speed is low, so the
 *   new position passes at once.
 *   A feed that judges positions itself by this rule may say so per fix
 *   (`feedJudgement`): a fix it holds back (the record stands at its accepted
 *   position and names the held one) or a jump it confirmed. Its word is
 *   taken and the fix is not judged again.
 * - `quadrantSuspects`: once per snapshot, a low contact with at most two other
 *   low contacts within 8 km is in doubt when at least three, and more than
 *   are here, lie within 8 km of the same latitude 90° or 180° of longitude
 *   away. This catches a bad first fix (also two aircraft misdecoded to the
 *   same place), and a bad fix the feed keeps re-sending.
 *
 * A simulated contact is the exception: its fixes are generated, not
 * received, and it may fly far faster than any aircraft, so the flights
 * layer takes each of them as reported, never holding one back as a jump
 * nor putting it in quadrant doubt.
 */
import { approxDistanceKm } from './approxDistance.js';
import { greatCircleKm } from '../geoDistance.js';

/**
 * A jump faster than this (kt) is held: the speed past which a tracked trail
 * lifts the pen (TRAIL_CONTINUITY_MAX_SPEED_KT in data/trailContinuity).
 */
export const POSITION_JUMP_MAX_SPEED_KT = 1_500;
/** A fix this close to the last accepted one is never held, however fast. */
export const POSITION_JUMP_MIN_KM = 25;
/** The interval a jump's speed is judged over is never shorter than this. */
export const POSITION_JUMP_MIN_INTERVAL_MS = 5_000;
/**
 * A candidate re-sent with the same fix time is confirmed once it has been
 * held this long (ms): no newer fix may ever come for a parked aircraft.
 */
export const POSITION_HOLD_MAX_MS = 120_000;
/** Fix times closer than this (ms) are the same fix re-sent (feed jitter). */
const SAME_FIX_MS = 1_000;
/** A contact below this barometric altitude (m) and speed (m/s) is low. */
export const QUADRANT_LOW_MAX_BARO_M = 1_500;
export const QUADRANT_LOW_MAX_SPEED_MPS = 110;
/** How near (km) contacts count as at the same place. */
export const QUADRANT_RADIUS_KM = 8;
/** How many low contacts a quadrant away put a contact in doubt, at least. */
export const QUADRANT_MIN_COUNTERPARTS = 3;
/** A contact with more low neighbours than this is never in doubt. */
export const QUADRANT_MAX_NEIGHBOURS = 2;

/** The longitude shifts a wrongly resolved surface window gives. */
const QUADRANT_SHIFTS_DEG = [90, -90, 180];
/** Grid cell (degrees) for the neighbour search. */
const CELL_DEG = 0.1;
const LON_CELLS = Math.round(360 / CELL_DEG);
const KM_PER_DEG_LAT = 111.32;
const KM_PER_NM = 1.852;
const EMPTY = new Set();

/**
 * Whether going from one fix to another is farther and faster than an
 * aircraft flies.
 * @param {{lat: number, lon: number, ms: number}} from
 * @param {{lat: number, lon: number, ms: number}} to
 * @returns {boolean}
 */
export function fixJumped(from, to) {
  const km = greatCircleKm(from, to);
  // An invalid point (Infinity) is not judged.
  if (!(km > POSITION_JUMP_MIN_KM) || km === Infinity) return false;
  const intervalMs = Math.max(
    Math.abs(to.ms - from.ms),
    POSITION_JUMP_MIN_INTERVAL_MS,
  );
  return km / KM_PER_NM / (intervalMs / 3_600_000) > POSITION_JUMP_MAX_SPEED_KT;
}

/**
 * Where a contact is, given its last accepted fix, any fix held back from it
 * and a new fix. With a candidate, a newer fix in a newer snapshot decides:
 * on from the accepted fix drops the candidate, on from the candidate
 * confirms it. The candidate re-sent with the same fix time (within a second)
 * is no newer fix: it keeps the hold until the candidate has been held
 * POSITION_HOLD_MAX_MS, then confirms it, since a feed re-sending a parked
 * aircraft's real new position would otherwise be held for ever.
 * @param {{lat: number, lon: number, ms: number}|null} accepted
 * @param {{lat: number, lon: number, ms: number, heldSinceMs?: number}|null} candidate
 * @param {{lat: number, lon: number, ms: number}} fix
 * @param {{acceptedInDoubt?: boolean, sameSnapshot?: boolean, nowMs?: number}} [options]
 *   `acceptedInDoubt`: the accepted fix is itself in doubt, so a fix moving
 *   away from it is taken at once; `sameSnapshot`: the snapshot that gave the
 *   candidate is being read again, which decides nothing; `nowMs`: the
 *   snapshot's time, which a new candidate is held from (with none, a re-sent
 *   candidate is confirmed at once).
 * @returns {{accepted: {lat: number, lon: number, ms: number}, candidate: {lat: number, lon: number, ms: number, heldSinceMs: number}|null, jumped: boolean}}
 *   The position to keep, the fix held back (null when none is) with the time
 *   it has been held since, and whether a held jump was just confirmed (a
 *   trail lifts the pen there).
 */
export function judgeFix(
  accepted,
  candidate,
  fix,
  { acceptedInDoubt = false, sameSnapshot = false, nowMs = NaN } = {},
) {
  if (!accepted || acceptedInDoubt)
    return { accepted: fix, candidate: null, jumped: false };
  const hold = (held) => ({ accepted, candidate: held, jumped: false });
  const newCandidate = () => hold({ ...fix, heldSinceMs: nowMs });
  if (candidate) {
    if (sameSnapshot) return hold(candidate);
    if (!fixJumped(accepted, fix))
      return { accepted: fix, candidate: null, jumped: false };
    if (!fixJumped(candidate, fix)) {
      const resent = Math.abs(fix.ms - candidate.ms) < SAME_FIX_MS;
      // Unknown times (NaN) never hold: the re-send confirms.
      if (resent && nowMs - candidate.heldSinceMs < POSITION_HOLD_MAX_MS)
        return hold(candidate);
      return { accepted: fix, candidate: null, jumped: true };
    }
    return newCandidate();
  }
  return fixJumped(accepted, fix)
    ? newCandidate()
    : { accepted: fix, candidate: null, jumped: false };
}

/**
 * What a feed that judges positions itself says of a fix, as `judgeFix`
 * answers with `feed: true`, or null when it says nothing (the fix is judged
 * as any other). `held`: the feed holds back a fix `{lat, lon, atMs,
 * sinceMs}` (reported at `atMs`, held since `sinceMs`, neither after `nowMs`)
 * and `fix` is its accepted position; `jumped`: `fix` is a jump the feed
 * confirmed, which breaks the trail only where it is new (not `previous`, the
 * fix last accepted: the feed says so of every snapshot of that fix).
 * @param {{lat: number, lon: number, ms: number}} fix
 * @param {{held?: {lat: number, lon: number, atMs: number, sinceMs?: number}|null, jumped?: boolean, previous?: {lat: number, lon: number, ms: number}|null, nowMs?: number}} [said]
 * @returns {{accepted: {lat: number, lon: number, ms: number}, candidate: {lat: number, lon: number, ms: number, heldSinceMs: number}|null, jumped: boolean, feed: true}|null}
 */
export function feedJudgement(
  fix,
  { held = null, jumped = false, previous = null, nowMs = Infinity } = {},
) {
  if (
    held &&
    Number.isFinite(held.lat) &&
    Number.isFinite(held.lon) &&
    Math.abs(held.lat) <= 90 &&
    Math.abs(held.lon) <= 180 &&
    Number.isFinite(held.atMs) &&
    held.atMs <= nowMs &&
    !(held.sinceMs > nowMs)
  )
    return {
      accepted: fix,
      candidate: {
        lat: held.lat,
        lon: held.lon,
        ms: held.atMs,
        heldSinceMs: Number.isFinite(held.sinceMs) ? held.sinceMs : NaN,
      },
      jumped: false,
      feed: true,
    };
  if (jumped === true) {
    const known =
      previous != null &&
      // The same fix as the layer counts one (FlightRecords._noteFix): a
      // re-send whose derived time jitters under a second.
      Math.abs(fix.ms - previous.ms) < SAME_FIX_MS &&
      previous.lat === fix.lat &&
      previous.lon === fix.lon;
    return { accepted: fix, candidate: null, jumped: !known, feed: true };
  }
  return null;
}

/** Whether an observation is on the ground, or low and slow. */
function lowContact(o) {
  if (!Number.isFinite(o?.latitude) || !Number.isFinite(o?.longitude))
    return false;
  if (o.onGround === true) return true;
  return (
    Number.isFinite(o.baroAltitudeM) &&
    o.baroAltitudeM < QUADRANT_LOW_MAX_BARO_M &&
    !(Number.isFinite(o.speedMps) && o.speedMps >= QUADRANT_LOW_MAX_SPEED_MPS)
  );
}

const latCell = (lat) => Math.floor((lat + 90) / CELL_DEG);
const lonCell = (lon) =>
  ((Math.floor((lon + 180) / CELL_DEG) % LON_CELLS) + LON_CELLS) % LON_CELLS;

/**
 * How many of the gridded contacts other than `self` lie within
 * QUADRANT_RADIUS_KM of a point, counting no further than `limit`.
 */
function countNear(grid, lat, lon, limit, self = null) {
  const dLat = QUADRANT_RADIUS_KM / KM_PER_DEG_LAT;
  const cos = Math.max(Math.cos((lat * Math.PI) / 180), 0.01);
  const dLon = Math.min(dLat / cos, 180);
  const i0 = latCell(Math.max(lat - dLat, -90));
  const i1 = latCell(Math.min(lat + dLat, 90));
  const j0 = Math.floor((lon + 180 - dLon) / CELL_DEG);
  const j1 = Math.floor((lon + 180 + dLon) / CELL_DEG);
  let count = 0;
  for (let i = i0; i <= i1; i++) {
    for (let j = j0; j <= j1; j++) {
      const cell = grid.get(
        i * LON_CELLS + (((j % LON_CELLS) + LON_CELLS) % LON_CELLS),
      );
      if (!cell) continue;
      for (const o of cell) {
        if (o === self) continue;
        if (
          approxDistanceKm(lat, lon, o.latitude, o.longitude) <=
            QUADRANT_RADIUS_KM &&
          ++count >= limit
        )
          return count;
      }
    }
  }
  return count;
}

/**
 * The ids of the low contacts in a snapshot whose position is in doubt: with
 * at most QUADRANT_MAX_NEIGHBOURS other low contacts within
 * QUADRANT_RADIUS_KM, and at least QUADRANT_MIN_COUNTERPARTS low contacts
 * within it at the same latitude 90° or 180° of longitude away, more than
 * here (the contact itself counted). Linear in the snapshot: contacts are
 * bucketed on a 0.1° grid.
 * @param {Iterable<{id: string, latitude: number, longitude: number, onGround?: boolean, baroAltitudeM?: number|null, speedMps?: number|null}>} observations
 * @returns {Set<string>}
 */
export function quadrantSuspects(observations) {
  const grid = new Map();
  const low = [];
  for (const o of observations ?? []) {
    if (!lowContact(o)) continue;
    low.push(o);
    const key = latCell(o.latitude) * LON_CELLS + lonCell(o.longitude);
    const cell = grid.get(key);
    if (cell) cell.push(o);
    else grid.set(key, [o]);
  }
  if (low.length <= QUADRANT_MIN_COUNTERPARTS) return EMPTY;
  let suspects = null;
  for (const o of low) {
    const here =
      1 +
      countNear(grid, o.latitude, o.longitude, QUADRANT_MAX_NEIGHBOURS + 1, o);
    if (here > QUADRANT_MAX_NEIGHBOURS + 1) continue;
    const need = Math.max(QUADRANT_MIN_COUNTERPARTS, here + 1);
    for (const shift of QUADRANT_SHIFTS_DEG) {
      const lon = ((((o.longitude + shift + 180) % 360) + 360) % 360) - 180;
      if (countNear(grid, o.latitude, lon, need) >= need) {
        (suspects ??= new Set()).add(o.id);
        break;
      }
    }
  }
  return suspects ?? EMPTY;
}
