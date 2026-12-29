/**
 * @file Where the ridden satellite's sensor images on the ground, for the
 * Cockpit's orbital view: its Swath (what it sees in its standard mode) and
 * its Reach (where it can point), as bands across its ground track, then as
 * edge lines and fill quads along the track.
 *
 * Pure: no renderer, no DOM. On a sphere of ORBITAL_EARTH_RADIUS_M. A band
 * is a signed cross-track distance, positive to the right of the direction
 * of flight; a point is `{latitude, longitude}` in degrees.
 *
 * @module cockpitSwath
 */
import {
  ORBITAL_EARTH_RADIUS_M,
  orbitalDestination,
} from './cockpitOrbital.js';
import { standardSwathKm } from './layers/satellites/sensors.js';
import { hypot2 } from './geo/vector.js';

const R = ORBITAL_EARTH_RADIUS_M;
const toRadians = (deg) => (deg * Math.PI) / 180;
const toDegrees = (rad) => (rad * 180) / Math.PI;

/**
 * @typedef {{fromKm: number, toKm: number}} Band Signed cross-track
 *   distances from the ground track, km, `fromKm` < `toKm`; positive is
 *   right of the direction of flight.
 * @typedef {{latitude: number, longitude: number}} LatLon Degrees.
 */

/**
 * How far from the ground track a line of sight `offNadirDeg` from straight
 * down meets the ground, km: R·λ, with the Earth-centre angle
 * λ = asin(((R + h) / R) · sin η) − η.
 * @param {number} altitudeM Height above the sphere, metres.
 * @param {number} offNadirDeg η; a negative angle gives a negative range.
 * @returns {number|null} Null without both, or past the limb (no ground).
 */
export function groundRangeKm(altitudeM, offNadirDeg) {
  if (!Number.isFinite(altitudeM) || altitudeM <= 0) return null;
  if (!Number.isFinite(offNadirDeg)) return null;
  const eta = toRadians(offNadirDeg);
  const sine = ((R + altitudeM) / R) * Math.sin(eta);
  if (Math.abs(sine) > 1) return null;
  return (R * (Math.asin(sine) - eta)) / 1000;
}

/**
 * The off-nadir angle that meets the ground at an incidence angle:
 * sin η = (R / (R + h)) · sin θ.
 * @param {number} altitudeM
 * @param {number} incidenceDeg θ, from the local vertical at the ground.
 * @returns {number|null} Degrees; null without both.
 */
export function offNadirForIncidenceDeg(altitudeM, incidenceDeg) {
  if (!Number.isFinite(altitudeM) || altitudeM <= 0) return null;
  if (!Number.isFinite(incidenceDeg)) return null;
  return toDegrees(
    Math.asin((R / (R + altitudeM)) * Math.sin(toRadians(incidenceDeg))),
  );
}

/** The ground range of an incidence angle, km, or null. */
function incidenceRangeKm(altitudeM, incidenceDeg) {
  const eta = offNadirForIncidenceDeg(altitudeM, incidenceDeg);
  return eta === null ? null : groundRangeKm(altitudeM, eta);
}

/** A band from `nearKm` to `farKm` out on one side of the track. */
function sideBand(side, nearKm, farKm) {
  return side === 'left'
    ? { fromKm: -farKm, toKm: -nearKm }
    : { fromKm: nearKm, toKm: farKm };
}

/** A radar's band between two incidence angles on one side, or null. */
function radarBand(side, altitudeM, [near, far]) {
  const nearKm = incidenceRangeKm(altitudeM, near);
  const farKm = incidenceRangeKm(altitudeM, far);
  if (nearKm === null || farKm === null || farKm <= nearKm) return null;
  return sideBand(side, nearKm, farKm);
}

const NO_BANDS = Object.freeze({
  swath: Object.freeze([]),
  reach: Object.freeze([]),
});

/**
 * A radar's Swath is drawn only when the ground between its standard mode's
 * near and far incidence is at most this many times the mode's published
 * width: a wider span is where the mode can be placed, not one swath.
 */
export const RADAR_SWATH_SPREAD = 1.5;

/**
 * The bands a sensor's marks cover at an altitude (the pack's README has
 * the rules). A pushbroom or agile sensor: the Swath centred under the
 * track at its standard width, the Reach as far either side as it points.
 * A radar: the Swath between its standard mode's near and far ground range
 * on the side it looks to, or usually looks to when it can look both ways,
 * drawn only when that mode has its own incidence range and the ground it
 * spans is within RADAR_SWATH_SPREAD of the mode's width; the Reach over its
 * whole incidence range on every side it can look to. A geostationary
 * sensor, or a radar without its mode, sides or incidence, draws nothing; a
 * sensor with no mode that is not a radar is drawn as a pushbroom.
 * @param {import('./layers/satellites/sensors.js').ImagingSensor|null} sensor
 * @param {number} altitudeM The satellite's height now, metres.
 * @returns {{swath: Band[], reach: Band[], tasked: boolean,
 *   needsDaylight: boolean}}
 */
export function swathBands(sensor, altitudeM) {
  const flags = {
    tasked: sensor?.tasked === true,
    needsDaylight: sensor?.needsDaylight === true,
  };
  const mode =
    sensor?.imagingMode ??
    (sensor && sensor.type !== 'SAR' ? 'continuous_pushbroom' : null);
  if (mode === 'continuous_pushbroom' || mode === 'tasked_agile') {
    const widthKm = standardSwathKm(sensor);
    const reachKm = groundRangeKm(altitudeM, sensor.maxOffNadirDeg);
    return {
      swath:
        widthKm === null ? [] : [{ fromKm: -widthKm / 2, toKm: widthKm / 2 }],
      reach: reachKm > 0 ? [{ fromKm: -reachKm, toKm: reachKm }] : [],
      ...flags,
    };
  }
  if (mode !== 'side_looking_sar') return { ...NO_BANDS, ...flags };
  const { lookSide, incidenceDeg } = sensor;
  if (!lookSide || !Array.isArray(incidenceDeg))
    return { ...NO_BANDS, ...flags };
  const sides = lookSide === 'both' ? ['right', 'left'] : [lookSide];
  const swathSide =
    lookSide === 'both' ? (sensor.usualLookSide ?? null) : lookSide;
  const standard = Number.isInteger(sensor.standardMode)
    ? sensor.modes?.[sensor.standardMode]?.incidenceDeg
    : null;
  const band =
    swathSide === null || !Array.isArray(standard)
      ? null
      : radarBand(swathSide, altitudeM, standard);
  const widthKm = standardSwathKm(sensor);
  const swath =
    band &&
    widthKm !== null &&
    band.toKm - band.fromKm <= RADAR_SWATH_SPREAD * widthKm
      ? band
      : null;
  return {
    swath: swath ? [swath] : [],
    reach: sides
      .map((side) => radarBand(side, altitudeM, incidenceDeg))
      .filter(Boolean),
    ...flags,
  };
}

/**
 * The initial great-circle bearing from one point toward another, degrees
 * clockwise from north.
 * @param {LatLon} from
 * @param {LatLon} to
 * @returns {number} 0..360.
 */
export function initialBearingDeg(from, to) {
  const lat1 = toRadians(from.latitude);
  const lat2 = toRadians(to.latitude);
  const dLon = toRadians(to.longitude - from.longitude);
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (toDegrees(Math.atan2(y, x)) + 360) % 360;
}

/**
 * Where the track has gaps: the index of each point that starts a new run,
 * the step before it longer than 1.5 × `stepMs` (times SGP4 could not
 * propagate were left out).
 * @param {Array<{atMs: number}>} track
 * @param {number} stepMs The step the track was sampled at.
 * @returns {number[]} Strictly increasing, each 0 < i < track.length.
 */
export function trackBreaks(track, stepMs) {
  const breaks = [];
  if (!Array.isArray(track) || !(stepMs > 0)) return breaks;
  for (let i = 1; i < track.length; i += 1)
    if (!(track[i].atMs - track[i - 1].atMs <= 1.5 * stepMs)) breaks.push(i);
  return breaks;
}

/** The point `km` to the right of `point` heading `bearingDeg` (left if negative). */
function offset(point, bearingDeg, km) {
  if (km === 0) return { latitude: point.latitude, longitude: point.longitude };
  const moved = orbitalDestination(
    point.latitude,
    point.longitude,
    bearingDeg + (km > 0 ? 90 : -90),
    Math.abs(km) * 1000,
  );
  return { latitude: moved.lat, longitude: moved.lon };
}

/**
 * A band's two edges along a ground track: every point moved square to the
 * track there (its bearing toward the next point; the last point of a run
 * keeps the bearing it arrived on), `band.fromKm` and `band.toKm` across.
 * With `splitKmAt`, also a line between them: at each point the distance it
 * gives, held within the band (null gives `fromKm`).
 * @param {Array<LatLon & {atMs?: number}>} track Sub-satellite points in time order.
 * @param {Band} band
 * @param {{breaks?: number[],
 *   splitKmAt?: (i: number, point: LatLon, bearingDeg: number) => number|null}}
 *   [options] Where the track's runs start (`trackBreaks`): a point before
 *   a gap is not turned toward the next run.
 * @returns {{from: LatLon[], to: LatLon[], split?: LatLon[],
 *   splitKm?: number[]}|null} Null without two points or a band.
 */
export function bandEdges(track, band, { breaks = [], splitKmAt } = {}) {
  if (!Array.isArray(track) || track.length < 2) return null;
  if (!Number.isFinite(band?.fromKm) || !Number.isFinite(band?.toKm))
    return null;
  const runEnds = new Set(breaks.map((i) => i - 1));
  const last = track.length - 1;
  const from = [];
  const to = [];
  const split = splitKmAt ? [] : null;
  const splitKm = splitKmAt ? [] : null;
  for (let i = 0; i <= last; i += 1) {
    const point = track[i];
    const ahead = i < last && !runEnds.has(i);
    // A run of one point has no bearing of its own: it keeps its neighbour's.
    const bearing = ahead
      ? initialBearingDeg(point, track[i + 1])
      : i > 0 && !runEnds.has(i - 1)
        ? (initialBearingDeg(point, track[i - 1]) + 180) % 360
        : initialBearingDeg(point, track[Math.min(i + 1, last)]);
    from.push(offset(point, bearing, band.fromKm));
    to.push(offset(point, bearing, band.toKm));
    if (split) {
      const km = splitKmAt(i, point, bearing);
      const held = Number.isFinite(km)
        ? Math.min(band.toKm, Math.max(band.fromKm, km))
        : band.fromKm;
      splitKm.push(held);
      split.push(
        held === band.fromKm
          ? from[i]
          : held === band.toKm
            ? to[i]
            : offset(point, bearing, held),
      );
    }
  }
  return split ? { from, to, split, splitKm } : { from, to };
}

/**
 * Where the line square to the track at `point` (heading `bearingDeg`)
 * crosses the day/night line, as a signed distance from the track, km
 * (positive to the right): the nearer of the two places the Sun is on the
 * horizon along that great circle (`sunAboveHorizon`'s test). Past it, day
 * turns to night or night to day.
 * @param {LatLon} point
 * @param {number} bearingDeg
 * @param {{x: number, y: number, z: number}} sunEcef Earth-fixed metres.
 * @returns {number|null} Null where the Sun is never on the horizon along it.
 */
export function terminatorOffsetKm(point, bearingDeg, sunEcef) {
  const phi = toRadians(point.latitude);
  const lambda = toRadians(point.longitude);
  const across = toRadians(bearingDeg + 90);
  const p = unitVector(point);
  // The unit direction across the track, from local north and east.
  const north = [
    -Math.sin(phi) * Math.cos(lambda),
    -Math.sin(phi) * Math.sin(lambda),
    Math.cos(phi),
  ];
  const east = [-Math.sin(lambda), Math.cos(lambda), 0];
  const d = north.map(
    (n, k) => n * Math.cos(across) + east[k] * Math.sin(across),
  );
  // Along it u(θ) = p·cos θ + d·sin θ, and the Sun is on the horizon where
  // u·S = R: a·cos θ + b·sin θ = R.
  const a = p[0] * sunEcef.x + p[1] * sunEcef.y + p[2] * sunEcef.z;
  const b = d[0] * sunEcef.x + d[1] * sunEcef.y + d[2] * sunEcef.z;
  const rho = hypot2(a, b);
  if (!(rho > R)) return null;
  const phase = Math.atan2(b, a);
  const spread = Math.acos(R / rho);
  const wrap = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));
  const one = wrap(phase + spread);
  const other = wrap(phase - spread);
  const theta = Math.abs(one) <= Math.abs(other) ? one : other;
  return (theta * R) / 1000;
}

/** The unit vector toward a point on the sphere, Earth-centred. */
function unitVector({ latitude, longitude }) {
  const phi = toRadians(latitude);
  const lambda = toRadians(longitude);
  return [
    Math.cos(phi) * Math.cos(lambda),
    Math.cos(phi) * Math.sin(lambda),
    Math.sin(phi),
  ];
}

/**
 * Whether a pole lies inside a small convex polygon on the sphere: on the
 * same side of every edge's great circle. Edges along a meridian do not
 * decide.
 * @param {LatLon[]} points Corners in order.
 * @returns {boolean}
 */
export function polygonHoldsPole(points) {
  const vectors = points.map(unitVector);
  // The pole's side of edge a→b is the sign of the z part of a × b.
  const sides = vectors
    .map((a, i) => {
      const b = vectors[(i + 1) % vectors.length];
      return Math.sign(a[0] * b[1] - a[1] * b[0]);
    })
    .filter((side) => side !== 0);
  return sides.length >= 3 && sides.every((side) => side === sides[0]);
}

/** The points with each longitude within 180° of the one before it. */
function unwrapped(points) {
  let previous = points[0].longitude;
  return points.map((point, i) => {
    if (i === 0) return point;
    let longitude = point.longitude;
    while (longitude - previous > 180) longitude -= 360;
    while (longitude - previous < -180) longitude += 360;
    previous = longitude;
    return longitude === point.longitude
      ? point
      : { latitude: point.latitude, longitude };
  });
}

/**
 * @typedef {{ring: LatLon[], start: number, end: number, key: unknown}}
 *   BandPolygon The band from track point `start` to `end`: `from[start..end]`
 *   then `to[end..start]`, every step in it with the same `key`.
 */

/**
 * A band as few polygons: one per run of track steps with the same
 * `keyOf` (a step `i` is its quad `from[i]`, `from[i + 1]`, `to[i + 1]`,
 * `to[i]`). A step across a gap (`breaks`) ends a run, and so does a step
 * whose quad holds a pole, which is left out: no renderer triangulates a
 * polygon around a pole, and only a band wider than the distance from its
 * orbit's highest point to the pole has one. Longitudes are unwrapped along
 * each ring, so none spans the globe across the antimeridian.
 * @param {{from: LatLon[], to: LatLon[]}} edges From `bandEdges`.
 * @param {{breaks?: number[], keyOf?: (i: number, quad: LatLon[]) => unknown}}
 *   [options] The track's runs (`trackBreaks`); `keyOf` a step's state
 *   (whether it is lit), the same for every step by default.
 * @returns {BandPolygon[]} In track order.
 */
export function bandPolygons({ from, to }, { breaks = [], keyOf } = {}) {
  const starts = new Set(breaks);
  const polygons = [];
  let run = null;
  const close = () => {
    if (run === null) return;
    const { start, end } = run;
    const ring = [
      ...from.slice(start, end + 1),
      ...to.slice(start, end + 1).reverse(),
    ];
    polygons.push({ ...run, ring: unwrapped(ring) });
    run = null;
  };
  for (let i = 0; i < from.length - 1; i += 1) {
    const quad = [from[i], from[i + 1], to[i + 1], to[i]];
    if (starts.has(i + 1) || polygonHoldsPole(quad)) {
      close();
      continue;
    }
    const key = keyOf ? keyOf(i, quad) : null;
    if (run !== null && Object.is(run.key, key)) run.end = i + 1;
    else {
      close();
      run = { start: i, end: i + 1, key };
    }
  }
  close();
  return polygons;
}

/**
 * Whether the Sun is above the horizon at a point on the ground.
 * @param {LatLon} point
 * @param {{x: number, y: number, z: number}} sunEcef The Sun, Earth-fixed
 *   metres (`sunPositionFixed`).
 * @returns {boolean}
 */
export function sunAboveHorizon(point, sunEcef) {
  const [ux, uy, uz] = unitVector(point);
  return (
    ux * (sunEcef.x - R * ux) +
      uy * (sunEcef.y - R * uy) +
      uz * (sunEcef.z - R * uz) >
    0
  );
}
