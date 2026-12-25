/**
 * The area an aircraft can reach in a given time: a circle on the globe whose
 * radius is a cruising speed times the time. An estimate by design: no wind,
 * climb, fuel or closed airspace.
 *
 * A reach is `{ place, lat, lon, minutes, by, roundTrip, assumed }`. `by` says
 * how it is travelled; only aircraft are answered here, since on the ground an
 * area follows the streets. `assumed`: nobody named the aircraft.
 *
 * Pure: no Cesium, DOM or network.
 * @module data/reachArea
 */

import { destinationPoint, greatCircleKm } from '../geoDistance.js';

/** Cruising speeds in km/h. */
export const REACH_SPEEDS_KMH = Object.freeze({
  jetliner: 850,
  helicopter: 240,
  light_aircraft: 220,
});
/** The aircraft assumed when none is named or selected. */
export const REACH_DEFAULT = 'jetliner';
/**
 * The farthest reach drawn: short of a quarter of the way round the globe,
 * past which a circle closes in on the far side.
 */
export const REACH_MAX_KM = 9000;

const BY_CLASS = Object.freeze({
  airliner: 'jetliner',
  widebody: 'jetliner',
  quadjet: 'jetliner',
  regionaljet: 'jetliner',
  bizjet: 'jetliner',
  helicopter: 'helicopter',
  light: 'light_aircraft',
});

/**
 * Which of the three an aircraft class (aircraftClass.js) flies like, or null
 * for one none of them fits (a turboprop, a fast jet, a glider).
 * @param {string|null|undefined} klass
 * @returns {string|null}
 */
export const reachAircraftOf = (klass) =>
  Object.hasOwn(BY_CLASS, klass) ? BY_CLASS[klass] : null;

/** How far a reach goes, in km; there and back is half the way. */
export function reachRadiusKm({ by, minutes, roundTrip = false }) {
  const km = (REACH_SPEEDS_KMH[by] * minutes) / 60;
  return roundTrip ? km / 2 : km;
}

/** A reach with only its own fields, or null when it cannot be drawn. */
export function cleanReach(value) {
  if (!value || !Object.hasOwn(REACH_SPEEDS_KMH, value.by)) return null;
  const { lat, lon, minutes, by } = value;
  if (![lat, lon, minutes].every(Number.isFinite)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || minutes <= 0) return null;
  const reach = {
    place: String(value.place ?? '').slice(0, 120),
    lat,
    lon,
    minutes,
    by,
    roundTrip: value.roundTrip === true,
    assumed: value.assumed === true,
  };
  return reachRadiusKm(reach) <= REACH_MAX_KM ? Object.freeze(reach) : null;
}

/** Whether two reaches are the same circle. */
export const sameReach = (a, b) =>
  Boolean(a && b) &&
  ['lat', 'lon', 'minutes', 'by', 'roundTrip'].every(
    (key) => a[key] === b[key],
  );

const STEPS = 180;
const wrap = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;

/**
 * The circle itself, closed, as [lon, lat] in ±180: what is drawn. Over a pole
 * or the date line its longitudes jump, which a globe does not mind.
 */
export function reachRing(reach) {
  const metres = reachRadiusKm(reach) * 1000;
  const ring = [];
  for (let i = 0; i < STEPS; i += 1) {
    const p = destinationPoint(reach.lat, reach.lon, (i * 360) / STEPS, metres);
    ring.push([wrap(p.lon), p.lat]);
  }
  ring.push([...ring[0]]);
  return ring;
}

/** The part of a closed ring on one side of a meridian (`side` 1: west of it). */
function clipAt(ring, meridian, side) {
  const inside = ([lon]) => (meridian - lon) * side >= 0;
  const out = [];
  for (let i = 1; i < ring.length; i += 1) {
    const [a, b] = [ring[i - 1], ring[i]];
    if (inside(a)) out.push(a);
    if (inside(a) !== inside(b)) {
      const t = (meridian - a[0]) / (b[0] - a[0]);
      out.push([meridian, a[1] + t * (b[1] - a[1])]);
    }
  }
  out.push([...out[0]]);
  return out;
}

/**
 * The reach as MultiPolygon coordinates for counting and for GeoJSON: flat
 * longitude and latitude, cut at ±180°, with a circle over a pole closed along
 * it.
 */
export function reachPolygons(reach) {
  const ring = reachRing(reach);
  const pole = reach.lat >= 0 ? 90 : -90;
  const toPole = greatCircleKm(reach, { lat: pole, lon: reach.lon });
  if (toPole < reachRadiusKm(reach)) {
    // Each longitude meets the circle once: a coast from -180 to 180.
    const coast = ring.slice(0, -1).sort((a, b) => a[0] - b[0]);
    const [first, last] = [coast[0], coast.at(-1)];
    const gap = first[0] + 360 - last[0];
    const edge = last[1] + ((180 - last[0]) / gap) * (first[1] - last[1]);
    return [
      [
        [
          [-180, edge],
          ...coast,
          [180, edge],
          ...[180, 90, 0, -90, -180].map((lon) => [lon, pole]),
          [-180, edge],
        ],
      ],
    ];
  }
  // Longitudes made continuous around the centre, then cut where they pass 180.
  const flat = ring.map(([lon, lat]) => [
    reach.lon + wrap(lon - reach.lon),
    lat,
  ]);
  const past = [180, -180].find((edge) =>
    flat.some(([lon]) => Math.sign(edge) * lon > 180),
  );
  if (!past) return [[flat]];
  const side = Math.sign(past);
  const beyond = clipAt(flat, past, -side);
  return [
    [clipAt(flat, past, side)],
    [beyond.map(([lon, lat]) => [lon - 2 * past, lat])],
  ];
}
