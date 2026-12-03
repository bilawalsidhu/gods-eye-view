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
import { toCartographicRadians } from '../geo/ellipsoid.js';
import { isStationClass } from './aircraftClass.js';

/** How often every contact is brought to the time shown, ms; the selected
 *  one and those drawn as models are on every fleet pass. */
export const RECORDS_PASS_MS = 1_000;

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
 * @param {(id: string, onGround: boolean) => void} [options.noteGrounded]
 *   The layer's own keeping of which contacts are on the ground.
 * @returns {{pass: (nowMs: number) => void}}
 */
export function createTimelineRecords({
  state,
  parts,
  followsClock,
  write,
  noteGrounded = () => {},
}) {
  let passedAtMs = -Infinity;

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
    /** Each fleet pass, before anything is drawn from a record. */
    pass(nowMs) {
      if (!followsClock()) return;
      const tracked = state._trackedIcao;
      if (Math.abs(nowMs - passedAtMs) >= RECORDS_PASS_MS) {
        passedAtMs = nowMs;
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
