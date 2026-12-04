/**
 * @module data/timelineRecord
 * @description An aircraft's record at the time shown, while its layer
 * follows the world clock.
 *
 * Its position comes from its own fixes around the time (`timeline` history,
 * see timelineHistory.js). A snapshot's record is for the snapshot's moment,
 * which playing on is ahead of the time shown: its altitude, speed and ground
 * state are read from the same fixes here, so an aircraft is on the ground,
 * gear, icon, label and model, when its position is.
 */
import { fromDegrees, toCartographicRadians } from '../geo/ellipsoid.js';
import { clone } from '../geo/vector.js';
import { isStationClass } from './aircraftClass.js';

/** How often every contact is brought to the time shown, ms; the selected
 *  one and those drawn as models are on every fleet pass. */
export const RECORDS_PASS_MS = 1_000;

/** How far past the time shown a contact's fixes are raised onto the ground. */
export const FLOOR_AHEAD_MS = 60_000;
/** Above this (ellipsoidal metres) a fix's ground is not read. */
const FLOOR_MAX_ALT_M = 4_500;
/** A new reading of the ground moves a fix only by more than this. */
const FLOOR_MOVES_M = 0.5;

const lerp = (a, b, t) => a + (b - a) * t;
const known = (value) => typeof value === 'number' && Number.isFinite(value);

/** What a record's snapshot said, for the fields written over since. */
const reported = new WeakMap();
const WRITTEN = [
  'onGround',
  'renderAltitudeM',
  'altitude',
  'altitudeFt',
  'velocity',
  'speedMps',
];

/**
 * Put back what a contact's snapshot said, before the next is read over it:
 * what that one leaves out is held from the last snapshot, not from the time
 * shown.
 * @param {object} state The layer's state.
 * @param {string} id
 * @returns {boolean|null} Whether it was shown on the ground; null for a
 *   contact not held.
 */
export function unsettleTimelineRecord(state, id) {
  const record = state.records.data?.get(id);
  if (!record) return null;
  const shown = record.onGround === true;
  const said = reported.get(record);
  if (said) {
    Object.assign(record, said);
    reported.delete(record);
  }
  return shown;
}

/** The index of the last entry at or before `atMs` (0 when none is). */
function entryBefore(history, atMs) {
  let low = 0;
  let high = history.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (history[mid].epochMs <= atMs) low = mid;
    else high = mid - 1;
  }
  return low;
}

/**
 * What a contact's own fixes say of it at `atMs`, between the two either side
 * (the first or last fix outside them): on the ground only between two fixes
 * on the ground, since it is drawn in the air on the way to or from one that
 * is not. Null for a history that is not its own fixes around the time; a
 * field the fixes do not say is undefined.
 * @param {object[]|undefined} history
 * @param {number} atMs
 * @returns {{onGround?: boolean, baroM?: number, speedMps?: number,
 *   renderAltitudeM?: number}|null}
 */
export function timelineStateAt(history, atMs) {
  if (!history?.length || history[0].timeline !== true) return null;
  const i = entryBefore(history, atMs);
  const a = history[i];
  const b = atMs > a.epochMs ? (history[i + 1] ?? a) : a;
  const t = b === a ? 0 : (atMs - a.epochMs) / (b.epochMs - a.epochMs);
  const between = (from, to) =>
    known(from) && known(to) ? lerp(from, to, t) : undefined;
  return {
    onGround:
      typeof a.onGround === 'boolean' && typeof b.onGround === 'boolean'
        ? a.onGround && b.onGround
        : undefined,
    baroM: between(a.baroM, b.baroM),
    speedMps: between(a.velocity, b.velocity),
    renderAltitudeM: between(
      toCartographicRadians(a.position)?.height,
      toCartographicRadians(b.position)?.height,
    ),
  };
}

/**
 * Whether a history entry's ground is read: its own fix, low enough (a fix on
 * the ground has a null height, which is).
 * @param {{heightM?: number|null}} entry
 */
const nearGround = (entry) =>
  entry.heightM !== undefined && entry.heightM < FLOOR_MAX_ALT_M;

/**
 * The fixes whose ground a contact drawn close needs read next.
 * @param {object[]} history
 * @param {number} atMs
 * @returns {Array<{lat: number, lon: number}>}
 */
export function fixesToFloor(history, atMs) {
  const from = entryBefore(history, atMs);
  return history
    .slice(from)
    .filter(
      (entry, i) =>
        (i <= 1 || entry.epochMs <= atMs + FLOOR_AHEAD_MS) && nearGround(entry),
    );
}

/**
 * Stand a contact's fixes on the ground around `atMs` on it, and raise those
 * in the air that are below it onto it: a barometric altitude reads the day's
 * pressure too, tens of metres low on some, and an aircraft rolling out still
 * reports itself in the air. The two it is drawn between now are always
 * among them, however far apart. Ground read later, or better, moves them
 * then; those two only up, out of the ground, except that a fix on the ground
 * is put on it when it is first read.
 * @param {object[]|undefined} history
 * @param {number} atMs
 * @param {{cachedGroundFloor: (lat: number, lon: number) => number|null,
 *   floorAltitudeM: Function, warmGroundFloor: Function}} ground
 * @param {number} [liftM] How far over the ground it stands.
 * @returns {boolean} Whether any moved.
 */
export function floorTimelineFixes(history, atMs, ground, liftM) {
  if (!history?.length || history[0].timeline !== true) return false;
  let moved = false;
  let cold = null;
  const from = entryBefore(history, atMs);
  for (let i = from; i < history.length; i++) {
    const entry = history[i];
    const drawnNow = i <= from + 1;
    if (!drawnNow && entry.epochMs > atMs + FLOOR_AHEAD_MS) break;
    if (!nearGround(entry)) continue;
    const groundM = ground.cachedGroundFloor(entry.lat, entry.lon);
    if (!known(groundM)) {
      // Asked for once; the answer is read on a later pass.
      if (!entry.floorAsked) (cold ??= []).push(entry);
      entry.floorAsked = true;
      continue;
    }
    const heightM = ground.floorAltitudeM(entry.heightM, groundM, liftM);
    const was = entry.flooredM ?? entry.heightM ?? -Infinity;
    entry.flooredM = was;
    if (Math.abs(heightM - was) <= FLOOR_MOVES_M) continue;
    if (drawnNow && heightM < was) continue;
    entry.flooredM = heightM;
    // A new position, not the old one moved: a curve is kept by its ends.
    entry.position = fromDegrees(entry.lon, entry.lat, heightM);
    moved = true;
  }
  if (cold) ground.warmGroundFloor(cold);
  return moved;
}

/**
 * Bring one contact's record to the time shown, from its own fixes; a contact
 * without them keeps its record.
 * @param {object} state The layer's state.
 * @param {string} id
 * @param {(record: object, at: {baroM?: number, speedMps?: number}) => void} write
 *   Writes the altitude and speed, where known, as the layer keeps them.
 */
export function settleTimelineRecord(state, id, write) {
  const record = state.records.data?.get(id);
  // A ground station or an airport vehicle is on the ground whatever it says.
  if (!record || isStationClass(record.klass) || record.klass === 'vehicle')
    return;
  const at = timelineStateAt(state._positionHistory.get(id), state.now());
  if (!at) return;
  if (!reported.has(record)) {
    const said = {};
    for (const field of WRITTEN)
      if (field in record) said[field] = record[field];
    reported.set(record, said);
  }
  const was = record.onGround === true;
  record.onGround = at.onGround ?? was;
  if (!record.onGround) record.wasAirborne = true;
  write(record, at);
  // On the ground its height is the ground's, which the layer looks after.
  if (known(at.renderAltitudeM) && !(was && record.onGround))
    record.renderAltitudeM = at.renderAltitudeM;
}

/**
 * Keep a layer's records at the time shown between snapshots.
 * @param {object} options
 * @param {object} options.state The layer's state.
 * @param {object} options.parts The layer's parts, read as they are used.
 * @param {() => boolean} options.followsClock
 * @param {Function} options.write As `settleTimelineRecord` takes it.
 * @param {object} [options.ground] The ground floor (services/groundFloor.js).
 * @param {(id: string, onGround: boolean) => void} [options.noteGrounded]
 *   The layer's own keeping of which contacts are on the ground.
 * @returns {{pass: (nowMs: number) => void}}
 */
export function createTimelineRecords({
  state,
  parts,
  followsClock,
  write,
  ground = null,
  noteGrounded = () => {},
}) {
  let passedAtMs = -Infinity;

  /** Keep one drawn close, the selected one or a model, off the ground. */
  function floor(id) {
    if (!ground) return;
    if (
      floorTimelineFixes(
        state._positionHistory.get(id),
        state.now(),
        ground,
        parts.rendering._standsAtM(id),
      )
    ) {
      raiseTrail(id);
      parts.icons._planIcon(id);
    }
  }

  /** The selected one's trail goes through the fixes it is drawn on. */
  function raiseTrail(id) {
    if (id !== state._trackedIcao || !state._trailFixes?.length) return;
    const raised = new Map();
    for (const entry of state._positionHistory.get(id))
      if (entry.flooredM !== undefined) raised.set(entry.epochMs, entry);
    let moved = false;
    for (const point of state._trailFixes) {
      const entry = raised.get(point.timeMs);
      // One on the ground stands on the floor already (trailFloor.js).
      if (!entry || point.onGround === true) continue;
      point.position = clone(entry.position);
      moved = true;
    }
    if (moved) parts.tracking._refreshTrailDisplay();
  }

  function advance(id) {
    const record = state.records.data.get(id);
    if (!record) return;
    const was = record.onGround === true;
    settleTimelineRecord(state, id, write);
    if ((record.onGround === true) === was) return;
    // As a snapshot that brings a landing or a take-off does.
    state._groundSnap.forget(id);
    noteGrounded(id, record.onGround);
    parts.icons._applyIconPresentation(id);
    parts.icons._planIcon(id);
    if (id === state._trackedIcao && !record.onGround)
      parts.tracking._startTrail(id);
  }

  return {
    /** Whether a contact is drawn close enough for its own fixes to be stood on
     *  the ground: the selected one and those drawn as models. */
    floors: (id) =>
      Boolean(ground) && (id === state._trackedIcao || state._models.has(id)),
    /** As a snapshot's fixes are merged, before the contact is drawn on them. */
    floor,
    /** Each fleet pass, before anything is drawn from a record. */
    pass(nowMs) {
      if (!followsClock()) return;
      const tracked = state._trackedIcao;
      if (Math.abs(nowMs - passedAtMs) >= RECORDS_PASS_MS) {
        passedAtMs = nowMs;
        if (tracked) floor(tracked);
        for (const id of state._models.keys()) if (id !== tracked) floor(id);
        for (const id of state.records.data.keys()) advance(id);
        if (tracked && state._trackedEntity)
          parts.tracking._updateTrackedLabelModel(tracked);
        return;
      }
      if (tracked) advance(tracked);
      for (const id of state._models.keys()) if (id !== tracked) advance(id);
    },
  };
}
