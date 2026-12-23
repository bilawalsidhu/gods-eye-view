import {
  degreesLat,
  degreesLong,
  eciToGeodetic,
  gstime,
  propagate,
} from 'satellite.js';
import { hypot3 } from '../../geo/vector.js';

/**
 * One SGP4 state of a satellite at a time, with its sub-satellite point:
 * the inertial (TEME) position and velocity, the Greenwich sidereal angle,
 * latitude and longitude in degrees, height in metres and inertial speed in
 * m/s (null without a velocity). Null when SGP4 has no position for that
 * time. The layer's `propagatePosition` (orbits.js) and the positions worker
 * (positionsWorker.js) both read their numbers from here, so the two give the
 * same numbers for the same satrec and time.
 * @param {object} satrec
 * @param {Date} date
 * @returns {?{position: {x: number, y: number, z: number},
 *   velocity: ?{x: number, y: number, z: number}, gmst: number,
 *   latitude: number, longitude: number, altitude: number,
 *   speedMps: ?number}}
 */
export function geodeticState(satrec, date) {
  const posVel = propagate(satrec, date);
  if (!posVel.position || typeof posVel.position === 'boolean') return null;

  const gmst = gstime(date);
  const geo = eciToGeodetic(posVel.position, gmst);
  const velocity =
    posVel.velocity && typeof posVel.velocity !== 'boolean'
      ? posVel.velocity
      : null;
  const speedMps = velocity
    ? hypot3(velocity.x, velocity.y, velocity.z) * 1000
    : null;
  return {
    position: posVel.position,
    velocity,
    gmst,
    latitude: degreesLat(geo.latitude),
    longitude: degreesLong(geo.longitude),
    altitude: geo.height * 1000, // km → meters
    speedMps: Number.isFinite(speedMps) ? speedMps : null,
  };
}

/**
 * Satrecs as numbers for a worker: each satrec's number fields in one
 * Float64Array (`keys.length` per satrec), its other fields (the catalog
 * number, method and mode strings) in one array per key, and every field's
 * name in the satrec's own order in `names`. A satrec whose fields differ
 * from the first one's travels whole in `whole`; a missing satrec is a 0 in
 * `present`. Float64 keeps every number exactly.
 * @param {Array<?object>} satrecs
 * @returns {{count: number, names: string[], keys: string[],
 *   numbers: Float64Array, otherKeys: string[], others: Array<Array<*>>,
 *   present: Uint8Array, whole: Array<[number, object]>}}
 */
export function packSatrecs(satrecs) {
  const count = satrecs.length;
  const first = satrecs.find(Boolean) ?? {};
  const names = Object.keys(first);
  const keys = names.filter((key) => typeof first[key] === 'number');
  const otherKeys = names.filter((key) => typeof first[key] !== 'number');
  const width = keys.length;
  const numbers = new Float64Array(count * width);
  const others = otherKeys.map(() => new Array(count));
  const present = new Uint8Array(count);
  const whole = [];
  for (let i = 0; i < count; i++) {
    const satrec = satrecs[i];
    if (!satrec) continue;
    let fits = Object.keys(satrec).length === names.length;
    for (let k = 0; fits && k < width; k++) {
      const value = satrec[keys[k]];
      if (typeof value === 'number') numbers[i * width + k] = value;
      else fits = false;
    }
    for (let k = 0; fits && k < otherKeys.length; k++) {
      if (!(otherKeys[k] in satrec)) fits = false;
      else others[k][i] = satrec[otherKeys[k]];
    }
    if (fits) present[i] = 1;
    else whole.push([i, satrec]);
  }
  return { count, names, keys, numbers, otherKeys, others, present, whole };
}

/**
 * One object with every satrec field, in the satrec's own order, for
 * unpackSatrecs to copy. JSON.parse makes it with a fast shape (named
 * properties), and a spread copy of it keeps that shape: a satrec built from
 * `{}` with ~100 keyed stores falls to dictionary mode instead, some 2.9×
 * the memory. Its number fields start as a double so each satrec's doubles
 * go in without changing the shape.
 * @param {string[]} names
 * @param {Set<string>} numberKeys
 * @returns {object}
 */
function satrecTemplate(names, numberKeys) {
  const fields = names.map(
    (name) =>
      `${JSON.stringify(name)}:${numberKeys.has(name) ? '0.5' : 'null'}`,
  );
  return JSON.parse(`{${fields.join(',')}}`);
}

/**
 * The satrecs packSatrecs packed, null where none was sent. Every unpacked
 * satrec shares one shape, its fields in the original satrec's order.
 * @param {ReturnType<typeof packSatrecs>} packed
 * @returns {Array<?object>}
 */
export function unpackSatrecs({
  count,
  names,
  keys,
  numbers,
  otherKeys,
  others,
  present,
  whole,
}) {
  const satrecs = new Array(count).fill(null);
  const width = keys.length;
  const template = satrecTemplate(names, new Set(keys));
  for (let i = 0; i < count; i++) {
    if (!present[i]) continue;
    const satrec = { ...template };
    for (let k = 0; k < width; k++) satrec[keys[k]] = numbers[i * width + k];
    for (let k = 0; k < otherKeys.length; k++)
      satrec[otherKeys[k]] = others[k][i];
    satrecs[i] = satrec;
  }
  for (const [i, satrec] of whole) satrecs[i] = satrec;
  return satrecs;
}

/** A satellite the request did not ask for. */
export const POSITION_NOT_ASKED = 0;
/** A satellite with a position: its numbers hold it. */
export const POSITION_FOUND = 1;
/** A satellite SGP4 has no position for at that time. */
export const POSITION_NONE = 2;
