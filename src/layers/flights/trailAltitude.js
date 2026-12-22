/**
 * @module layers/flights/trailAltitude
 * @description Tidy the heights of an OpenSky /tracks history before it is
 * drawn as the tracked aircraft's trail.
 *
 * /tracks gives barometric altitude floored to 1000 ft, and an aircraft
 * flying level flips between two neighbouring steps (FL250 reads 25,000 /
 * 24,000 / 25,000 ...), so the trail zigzags 300 m up and down. The aircraft
 * itself is drawn at its geometric (GPS) height, a few hundred metres off
 * the barometric one, so the line also bends to meet it.
 *
 * `steadyTrackAltitudes` drops a one-step change the next waypoint does not
 * confirm; a real climb or descent keeps going the same way and is kept.
 * The newest waypoint is kept unless it turns back on the last kept change.
 * `trackHeightOffsetM` is the live geometric minus geoid-corrected barometric
 * height, added to every history height so the trail ends at the aircraft.
 */

/** @constant {number} One /tracks altitude step (1000 ft) plus slack, metres. */
const ONE_STEP_M = 320;

/** @constant {number} A geo/baro gap larger than this is not trusted, metres. */
const MAX_OFFSET_M = 1500;

/**
 * Barometric altitudes with unconfirmed one-step flips removed. Values that
 * are not a positive height pass through unchanged and are skipped.
 * @param {Array<number|null|undefined>} altitudes - Oldest first.
 * @returns {Array<number|null|undefined>}
 */
export function steadyTrackAltitudes(altitudes) {
  const out = altitudes.slice();
  const valid = [];
  for (let i = 0; i < altitudes.length; i++)
    if (altitudes[i] > 0) valid.push(i);
  let held = null;
  // Which way the last kept change went, for the newest waypoint.
  let trend = 0;
  for (let k = 0; k < valid.length; k++) {
    const value = altitudes[valid[k]];
    if (held === null || Math.abs(value - held) > ONE_STEP_M) {
      if (held !== null) trend = Math.sign(value - held);
      held = value;
      continue;
    }
    if (value === held) continue;
    const next = k + 1 < valid.length ? altitudes[valid[k + 1]] : null;
    const direction = Math.sign(value - held);
    // The newest waypoint has nothing after it to confirm it: it is kept
    // unless it turns back on the last kept change.
    const confirmed =
      next === null
        ? direction !== -trend
        : next !== held && Math.sign(next - held) === direction;
    if (confirmed) {
      trend = direction;
      held = value;
    } else out[valid[k]] = held;
  }
  return out;
}

/**
 * Metres to add to a geoid-corrected barometric height so it matches the
 * aircraft's geometric height now, or 0 when that cannot be told.
 * @param {{geoAltitudeM?: number|null, altitude?: number|null, onGround?: boolean}|undefined} record
 * @param {number} geoidN - Geoid height where the aircraft is.
 * @returns {number}
 */
export function trackHeightOffsetM(record, geoidN) {
  if (!record || record.onGround) return 0;
  const geo = record.geoAltitudeM;
  const baro = record.altitude;
  if (!Number.isFinite(geo) || !(baro > 0)) return 0;
  const offset = geo - (baro + (Number.isFinite(geoidN) ? geoidN : 0));
  return Math.abs(offset) <= MAX_OFFSET_M ? offset : 0;
}
