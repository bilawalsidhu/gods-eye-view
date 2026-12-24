/**
 * Every pass of a satellite over a place in a time window, past and future,
 * with its ground track. A pass is the stretch when the satellite stands at
 * least `minElevDeg` above the place's horizon.
 *
 * The search cannot step over a pass: between samples it moves on only as far
 * as the satellite's ground point could travel before it comes within the
 * ground distance where it would rise, so far from the place it takes long
 * steps and close to it short ones. Rise and set are bisected to a second,
 * the closest approach to a tenth.
 *
 * What a pass can do for a place follows from the satellite's sensor (the
 * imaging-sensor pack, src/layers/satellites/sensors.js): the place in its
 * swath (a radar on a standing plan: its standard ring on the side it looks
 * to), in reach of where it can point or of a radar's ring on the side it
 * looks to, the same in the dark for a sensor that needs daylight, or, with
 * no sensor known, only overhead. A place is judged by the ground it covers
 * across the pass's track: its outline's points when it has them.
 * Pure: SGP4 from satellite.js, no page state.
 * @module data/satellitePasses
 */
import {
  propagate,
  gstime,
  eciToEcf,
  eciToGeodetic,
  ecfToLookAngles,
} from 'satellite.js';
import { standardSwathKm } from '../layers/satellites/sensors.js';
import { initialBearingDeg } from '../geoDistance.js';

const R2D = 180 / Math.PI;
const D2R = Math.PI / 180;
const EARTH_RADIUS_KM = 6371.0088;
/** Faster than any satellite's ground point moves (km/s); LEO is about 7.8. */
const GROUND_SPEED_KMS = 8.2;
// Down to a second, so a narrow field (a 290 km swath) is not stepped over.
const MIN_STEP_S = 1;
const MAX_STEP_S = 1800;
/** Steps while a satellite is still up after a pass (a high orbit). */
const UP_STEP_S = 10;
const MU_KM3_S2 = 398600.4418;
/** An optical sensor needs the sun at least this high at the place. */
export const DAYLIGHT_SUN_DEG = 5;
/** Samples within a pass, for its peak and its closest point. */
const PASS_STEP_S = 5;
/** A track runs this long before rise and after set. */
const TRACK_MARGIN_S = 120;
const TRACK_STEP_S = 20;

const COMPASS = [
  'N',
  'NNE',
  'NE',
  'ENE',
  'E',
  'ESE',
  'SE',
  'SSE',
  'S',
  'SSW',
  'SW',
  'WSW',
  'W',
  'WNW',
  'NW',
  'NNW',
];
/** A bearing in degrees as a 16-point compass code. */
export const compassOf = (deg) =>
  COMPASS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];

function groundKm(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * D2R;
  const dLon = (lon2 - lon1) * D2R;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * D2R) * Math.cos(lat2 * D2R) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Where the satellite is at `ms` as seen from the place: elevation and
 * azimuth, its ground point and height, and the ground distance to it. Null
 * when SGP4 cannot place it (a decayed or bad element set).
 */
export function satelliteStateAt(satrec, ms, lat, lon) {
  const date = new Date(ms);
  let pv;
  try {
    pv = propagate(satrec, date);
  } catch {
    return null;
  }
  const pos = pv?.position;
  if (
    !pos ||
    typeof pos === 'boolean' ||
    ![pos.x, pos.y, pos.z].every(Number.isFinite)
  )
    return null;
  const gmst = gstime(date);
  const look = ecfToLookAngles(
    { latitude: lat * D2R, longitude: lon * D2R, height: 0 },
    eciToEcf(pos, gmst),
  );
  const geo = eciToGeodetic(pos, gmst);
  const subLat = geo.latitude * R2D;
  const subLon = ((((geo.longitude * R2D + 180) % 360) + 360) % 360) - 180;
  return {
    elevDeg: look.elevation * R2D,
    azDeg: (((look.azimuth * R2D) % 360) + 360) % 360,
    lat: subLat,
    lon: subLon,
    altKm: geo.height,
    groundKm: groundKm(lat, lon, subLat, subLon),
  };
}

/**
 * The ground distance from a place within which a satellite at `altKm` stands
 * at least `elevDeg` above the place's horizon.
 */
export function riseRadiusKm(altKm, elevDeg) {
  const e = elevDeg * D2R;
  const ratio =
    (EARTH_RADIUS_KM * Math.cos(e)) / (EARTH_RADIUS_KM + Math.max(0, altKm));
  return EARTH_RADIUS_KM * (Math.acos(Math.min(1, ratio)) - e);
}

/** The time in [lowMs, highMs] where `up(ms)` turns, to a second. */
function bisect(lowMs, highMs, up, upAtLow) {
  let lo = lowMs;
  let hi = highMs;
  while (hi - lo > 1000) {
    const mid = (lo + hi) / 2;
    if (up(mid) === upAtLow) lo = mid;
    else hi = mid;
  }
  return Math.round((lo + hi) / 2);
}

/** Longitudes made continuous, so a track across ±180° draws the short way. */
function unwrapped(points) {
  let shift = 0;
  return points.map((point, index) => {
    if (index > 0) {
      const step = point.lon + shift - points[index - 1].lon;
      if (step > 180) shift -= 360;
      else if (step < -180) shift += 360;
    }
    const next = { lat: point.lat, lon: point.lon + shift, ms: point.ms };
    points[index] = next;
    return next;
  });
}

/**
 * Every pass of `satrec` over (lat, lon) that is up at some time in
 * [fromMs, toMs]: rise, peak and set (ms), the peak's elevation, the
 * directions it rises and sets in, how close its ground point comes, and its
 * ground track from two minutes before rise to two after set. A pass already
 * up at `fromMs` or still up at `toMs` is followed to its own rise and set.
 * Without `withTrack` a pass has no track (passTrack draws one later).
 * @param {{satrec: object, lat: number, lon: number, fromMs: number, toMs: number, minElevDeg?: number, maxPasses?: number, withTrack?: boolean}} options
 * @returns {Array<{riseMs: number, peakMs: number, setMs: number, maxElevDeg: number, riseAzDeg: number, setAzDeg: number, closestKm: number, altKm: number, track: Array<{lat: number, lon: number}>}>}
 */
export function findPasses({
  satrec,
  lat,
  lon,
  fromMs,
  toMs,
  minElevDeg = 10,
  maxPasses = 60,
  withTrack = true,
}) {
  const passes = [];
  const at = (ms) => satelliteStateAt(satrec, ms, lat, lon);
  const up = (ms) => (at(ms)?.elevDeg ?? -90) >= minElevDeg;
  let t = fromMs;
  let state = at(t);
  if (!state) return passes;
  // Already up: go back to where this pass rose.
  if (state.elevDeg >= minElevDeg) {
    let back = t;
    while (up(back - 60_000) && t - back < 3 * 3_600_000) back -= 60_000;
    t = back - 60_000;
    state = at(t);
    if (!state) return passes;
  }
  while (t <= toMs && passes.length < maxPasses) {
    if (state.elevDeg < minElevDeg) {
      // As far as the ground point could go before it might rise, then look.
      const gapKm =
        state.groundKm - riseRadiusKm(state.altKm, minElevDeg) * 1.05;
      const stepS = Math.min(
        MAX_STEP_S,
        Math.max(MIN_STEP_S, gapKm / GROUND_SPEED_KMS),
      );
      const next = t + stepS * 1000;
      const nextState = at(next);
      if (!nextState) return passes;
      if (nextState.elevDeg >= minElevDeg) {
        const riseMs = bisect(t, next, up, false);
        const pass = followPass(at, riseMs, minElevDeg, withTrack, {
          lat,
          lon,
        });
        if (!pass) return passes;
        if (pass.setMs >= fromMs && pass.riseMs <= toMs) passes.push(pass);
        t = pass.setMs + 30_000;
        state = at(t);
        if (!state) return passes;
        continue;
      }
      t = next;
      state = nextState;
    } else {
      t += UP_STEP_S * 1000;
      state = at(t);
      if (!state) return passes;
    }
  }
  return passes;
}

/**
 * A pass followed from its rise: peak, closest approach (refined to a tenth
 * of a second, with the side of the track the place is on), set and track.
 */
function followPass(at, riseMs, minElevDeg, withTrack, place) {
  const rise = at(riseMs);
  if (!rise) return null;
  let peak = rise;
  let peakMs = riseMs;
  let closest = rise.groundKm;
  let closestMs = riseMs;
  let t = riseMs;
  let last = rise;
  // A pass lasts minutes; a stuck one (a high orbit) is cut at three hours.
  while (t - riseMs < 3 * 3_600_000) {
    const next = at(t + PASS_STEP_S * 1000);
    if (!next) return null;
    t += PASS_STEP_S * 1000;
    if (next.elevDeg > peak.elevDeg) {
      peak = next;
      peakMs = t;
    }
    if (next.groundKm < closest) {
      closest = next.groundKm;
      closestMs = t;
    }
    if (next.elevDeg < minElevDeg) break;
    last = next;
  }
  // The nearest sample is within a step of the closest approach.
  const refined = goldenMin(
    (ms) => at(ms)?.groundKm ?? Infinity,
    closestMs - PASS_STEP_S * 1000,
    closestMs + PASS_STEP_S * 1000,
  );
  if (refined.value < closest) {
    closest = refined.value;
    closestMs = refined.ms;
  }
  const here = at(closestMs);
  const ahead = at(closestMs + 1000);
  const setMs = bisect(
    t - PASS_STEP_S * 1000,
    t,
    (ms) => (at(ms)?.elevDeg ?? -90) >= minElevDeg,
    true,
  );
  return {
    riseMs,
    peakMs,
    setMs,
    maxElevDeg: peak.elevDeg,
    riseAzDeg: rise.azDeg,
    setAzDeg: last.azDeg,
    closestKm: closest,
    closestMs,
    side: here && ahead ? sideOfTrack(here, ahead, place) : null,
    // The ground point then and the way it moves, for distances across the
    // track (crossTrackKm).
    ground:
      here && ahead
        ? {
            lat: here.lat,
            lon: here.lon,
            headingDeg: initialBearingDeg(
              here.lat,
              here.lon,
              ahead.lat,
              ahead.lon,
            ),
          }
        : null,
    altKm: peak.altKm,
    ...(withTrack ? { track: trackOf(at, riseMs, setMs) } : {}),
  };
}

/** The minimum of `f` on [lo, hi] (ms), to `tolMs`: golden-section search. */
function goldenMin(f, lo, hi, tolMs = 100) {
  const g = (Math.sqrt(5) - 1) / 2;
  let a = lo;
  let b = hi;
  let c = b - g * (b - a);
  let d = a + g * (b - a);
  let fc = f(c);
  let fd = f(d);
  while (b - a > tolMs) {
    if (fc < fd) {
      b = d;
      d = c;
      fd = fc;
      c = b - g * (b - a);
      fc = f(c);
    } else {
      a = c;
      c = d;
      fc = fd;
      d = a + g * (b - a);
      fd = f(d);
    }
  }
  const ms = Math.round((a + b) / 2);
  return { ms, value: f(ms) };
}

function trackOf(at, riseMs, setMs, stepS = TRACK_STEP_S) {
  // The rise and the set each have their own point, so the stretch in view
  // ends where the pass does; a step's point right beside one gives way to it.
  const times = [riseMs, setMs];
  for (
    let ms = riseMs - TRACK_MARGIN_S * 1000;
    ms <= setMs + TRACK_MARGIN_S * 1000;
    ms += stepS * 1000
  )
    if (
      Math.abs(ms - riseMs) >= stepS * 250 &&
      Math.abs(ms - setMs) >= stepS * 250
    )
      times.push(ms);
  const track = [];
  for (const ms of [...new Set(times)].sort((a, b) => a - b)) {
    const point = at(ms);
    if (point) track.push({ lat: point.lat, lon: point.lon, ms });
  }
  return unwrapped(track);
}

/**
 * A pass's ground track: the satellite's ground point every `stepS`
 * seconds (20 unless a long pass asks for fewer points) from two minutes
 * before its rise to two after its set, and at the rise and the set,
 * longitudes continuous, each point with its time (`ms`).
 */
export function passTrack(satrec, lat, lon, pass, stepS = TRACK_STEP_S) {
  return trackOf(
    (ms) => satelliteStateAt(satrec, ms, lat, lon),
    pass.riseMs,
    pass.setMs,
    stepS,
  );
}

const wrap180 = (deg) => ((((deg + 180) % 360) + 360) % 360) - 180;

/**
 * Which side of its ground track a place is on, looking the way the
 * satellite moves from ground point `at` to `next`: 'left' or 'right'.
 */
export function sideOfTrack(at, next, place) {
  const cosLat = Math.cos(at.lat * D2R);
  const dx = wrap180(next.lon - at.lon) * cosLat;
  const dy = next.lat - at.lat;
  const px = wrap180(place.lon - at.lon) * cosLat;
  const py = place.lat - at.lat;
  return dx * py - dy * px > 0 ? 'left' : 'right';
}

/** A satellite's mean height (km) from its mean motion, or null. */
export function meanAltitudeKm(satrec) {
  const radPerS = (satrec?.no ?? 0) / 60;
  if (!(radPerS > 0)) return null;
  return Math.cbrt(MU_KM3_S2 / (radPerS * radPerS)) - EARTH_RADIUS_KM;
}

/**
 * The ground distance from a satellite's ground point to where it looks
 * `offNadirDeg` from straight down, from `altKm`; null past the horizon.
 */
export function groundRangeAtOffNadirKm(altKm, offNadirDeg) {
  const eta = offNadirDeg * D2R;
  const cosElev = Math.sin(eta) / (EARTH_RADIUS_KM / (EARTH_RADIUS_KM + altKm));
  if (cosElev > 1) return null;
  return EARTH_RADIUS_KM * (Math.PI / 2 - eta - Math.acos(cosElev));
}

/** The ground distance at which a radar's beam meets the ground at `incidenceDeg`. */
export function groundRangeAtIncidenceKm(altKm, incidenceDeg) {
  const theta = incidenceDeg * D2R;
  const eta = Math.asin(
    (EARTH_RADIUS_KM / (EARTH_RADIUS_KM + altKm)) * Math.sin(theta),
  );
  return EARTH_RADIUS_KM * (theta - eta);
}

/** How far from straight down (degrees) a satellite at `altKm` looks to see `groundKm` away. */
export function offNadirAtGroundKm(altKm, groundKm) {
  const lambda = groundKm / EARTH_RADIUS_KM;
  return (
    Math.atan2(
      EARTH_RADIUS_KM * Math.sin(lambda),
      EARTH_RADIUS_KM + altKm - EARTH_RADIUS_KM * Math.cos(lambda),
    ) * R2D
  );
}

/** The incidence (degrees) at which a radar at `altKm` meets the ground `groundKm` from its ground point. */
export function incidenceAtGroundKm(altKm, groundKm) {
  return (
    offNadirAtGroundKm(altKm, groundKm) + (groundKm / EARTH_RADIUS_KM) * R2D
  );
}

/** The elevation (degrees) of a satellite at `altKm` whose ground point is `groundKm` away. */
export function elevationAtGroundKm(altKm, groundKm) {
  const lambda = groundKm / EARTH_RADIUS_KM;
  return (
    Math.atan2(
      Math.cos(lambda) - EARTH_RADIUS_KM / (EARTH_RADIUS_KM + altKm),
      Math.sin(lambda),
    ) * R2D
  );
}

/**
 * Where a sensor can image from its ground track, at `altKm`: `swath` (half
 * its standard swath either side), or `reach` (as far as a tasked sensor can
 * point, or a radar's ring from its near to its far incidence, on `side` when
 * it looks only one way). A reach the operators usually keep inside of has
 * that narrower ring as `usual`: the pack's usual limits, or a radar's
 * standard mode when the pack gives no usual range. Null for a geostationary
 * sensor or one whose pack entry gives no width.
 * @returns {?{kind: 'swath'|'reach', innerKm: number, outerKm: number,
 *   side: ?('left'|'right'), usual?: {innerKm: number, outerKm: number}}}
 */
export function sensorField(sensor, altKm) {
  if (!sensor || !(altKm > 0) || sensor.imagingMode === 'geostationary')
    return null;
  const swathKm = standardSwathKm(sensor);
  // A usual ring that is narrower than the whole field, or none.
  const withUsual = (field, usual) =>
    usual &&
    (usual.innerKm > field.innerKm + 0.5 || usual.outerKm < field.outerKm - 0.5)
      ? {
          ...field,
          usual: {
            innerKm: Math.max(field.innerKm, usual.innerKm),
            outerKm: Math.min(field.outerKm, usual.outerKm),
          },
        }
      : field;
  const ring = (incidence) =>
    incidence
      ? {
          innerKm: groundRangeAtIncidenceKm(altKm, incidence[0]),
          outerKm: groundRangeAtIncidenceKm(altKm, incidence[1]),
        }
      : null;
  if (sensor.imagingMode === 'side_looking_sar') {
    const mode = Number.isInteger(sensor.standardMode)
      ? sensor.modes?.[sensor.standardMode]
      : null;
    const side =
      sensor.lookSide === 'left' || sensor.lookSide === 'right'
        ? sensor.lookSide
        : null;
    // A radar on a standing plan (Sentinel-1) is not pointed: it images its
    // standard mode's ring on the side it usually looks to, its swath.
    if (sensor.tasked === false) {
      const swath = ring(
        mode?.incidenceDeg ?? sensor.usualIncidenceDeg ?? sensor.incidenceDeg,
      );
      const usualSide =
        sensor.usualLookSide === 'left' || sensor.usualLookSide === 'right'
          ? sensor.usualLookSide
          : null;
      if (swath) return { kind: 'swath', ...swath, side: side ?? usualSide };
    }
    const whole = ring(sensor.incidenceDeg ?? mode?.incidenceDeg);
    if (whole)
      return withUsual(
        { kind: 'reach', ...whole, side },
        ring(sensor.usualIncidenceDeg ?? mode?.incidenceDeg),
      );
    const outerKm = Number.isFinite(sensor.maxOffNadirDeg)
      ? groundRangeAtOffNadirKm(altKm, sensor.maxOffNadirDeg)
      : null;
    return outerKm ? { kind: 'reach', innerKm: 0, outerKm, side } : null;
  }
  if (sensor.imagingMode === 'tasked_agile') {
    const halfSwathKm = swathKm ? swathKm / 2 : 0;
    const pointKm = Number.isFinite(sensor.maxOffNadirDeg)
      ? (groundRangeAtOffNadirKm(altKm, sensor.maxOffNadirDeg) ?? 0)
      : 0;
    const outerKm = Math.max(pointKm, halfSwathKm);
    if (!(outerKm > 0)) return null;
    const usualKm = Number.isFinite(sensor.usualOffNadirDeg)
      ? groundRangeAtOffNadirKm(altKm, sensor.usualOffNadirDeg)
      : null;
    return withUsual(
      { kind: 'reach', innerKm: 0, outerKm, side: null },
      usualKm === null
        ? null
        : { innerKm: 0, outerKm: Math.max(usualKm, halfSwathKm) },
    );
  }
  return swathKm
    ? { kind: 'swath', innerKm: 0, outerKm: swathKm / 2, side: null }
    : null;
}

/**
 * How far `point` lies from a pass's ground track, in km across it: from the
 * great circle through the ground point `ground` heading `headingDeg`;
 * positive to the right of the way the satellite moves, negative to its left.
 */
export function crossTrackKm(ground, point) {
  const delta =
    groundKm(ground.lat, ground.lon, point.lat, point.lon) / EARTH_RADIUS_KM;
  const bearing = initialBearingDeg(
    ground.lat,
    ground.lon,
    point.lat,
    point.lon,
  );
  return (
    Math.asin(Math.sin(delta) * Math.sin((bearing - ground.headingDeg) * D2R)) *
    EARTH_RADIUS_KM
  );
}

/**
 * The ground a place covers across a pass's track, `[low, high]` in km from
 * the track (negative to its left): its `points` (an outline's, `{lat, lon}`)
 * measured from the pass's `ground`, or without them its centre `closestKm`
 * away on `side`, `radiusKm` either way.
 */
export function placeAcrossKm({
  closestKm,
  side,
  radiusKm = 0,
  ground = null,
  points = null,
}) {
  if (ground && points?.length) {
    let low = Infinity;
    let high = -Infinity;
    for (const point of points) {
      const km = crossTrackKm(ground, point);
      low = Math.min(low, km);
      high = Math.max(high, km);
    }
    return [low, high];
  }
  const centre = side === 'left' ? -closestKm : closestKm;
  return [centre - radiusKm, centre + radiusKm];
}

/** A ring's ground across the track, `[from, to]` km each, on `side` or both. */
function ringAcrossKm({ innerKm, outerKm }, side) {
  if (side === 'right') return [[innerKm, outerKm]];
  if (side === 'left') return [[-outerKm, -innerKm]];
  return innerKm > 0
    ? [
        [-outerKm, -innerKm],
        [innerKm, outerKm],
      ]
    : [[-outerKm, outerKm]];
}

/**
 * What one pass can do for a place lying `acrossKm` from its track
 * (placeAcrossKm), with the sun `sunDeg` above it then: `coverage` is 'swath',
 * 'reach' or 'edge' (in reach only past the angles the operators usually keep
 * to), each with '-dark' for a sensor that needs daylight in the dark, or
 * 'overhead' with no field known. `aimKm` is where it would look: the
 * place's ground nearest the track inside the ring the verdict is about
 * (`ring`, the usual one when the place reaches it), in km across the track.
 * Null when the place is out of the field.
 * @returns {?{coverage: string, aimKm: ?number,
 *   ring: ?{innerKm: number, outerKm: number}}}
 */
export function passCoverage({ field, sensor, acrossKm, sunDeg }) {
  if (!field) return { coverage: 'overhead', aimKm: null, ring: null };
  const [low, high] = acrossKm;
  const aimIn = (ring) => {
    let aim = null;
    for (const [from, to] of ringAcrossKm(ring, field.side)) {
      const near = Math.max(from, low);
      const far = Math.min(to, high);
      if (near > far) continue;
      const km =
        near <= 0 && far >= 0 ? 0 : Math.abs(near) < Math.abs(far) ? near : far;
      if (aim === null || Math.abs(km) < Math.abs(aim)) aim = km;
    }
    return aim;
  };
  const whole = aimIn(field);
  if (whole === null) return null;
  const usual = field.usual ? aimIn(field.usual) : whole;
  const kind = usual === null ? 'edge' : field.kind;
  const dark =
    sensor?.needsDaylight === true &&
    Number.isFinite(sunDeg) &&
    sunDeg < DAYLIGHT_SUN_DEG;
  const ring = usual === null || !field.usual ? field : field.usual;
  return {
    coverage: dark ? `${kind}-dark` : kind,
    aimKm: usual ?? whole,
    ring: { innerKm: ring.innerKm, outerKm: ring.outerKm },
  };
}

/**
 * What one pass can do for a place `radiusKm` across (0 for a point) whose
 * centre the ground track comes within `closestKm` of, on `side`: the
 * coverage passCoverage gives, or null when the place is out of the field.
 */
export function coverageOf({
  field,
  sensor,
  closestKm,
  radiusKm = 0,
  sunDeg,
  side,
}) {
  return (
    passCoverage({
      field,
      sensor,
      sunDeg,
      acrossKm: placeAcrossKm({ closestKm, side, radiusKm }),
    })?.coverage ?? null
  );
}

/**
 * The first and last index of `track`'s points from `riseMs` to `setMs`
 * (the stretch the satellite is in view), or null when none is.
 * @param {Array<{ms?: number}>} track A track from passTrack.
 * @returns {?[number, number]}
 */
export function trackSpan(track, riseMs, setMs) {
  let first = -1;
  let last = -1;
  track.forEach((point, index) => {
    if (!(point.ms >= riseMs && point.ms <= setMs)) return;
    if (first < 0) first = index;
    last = index;
  });
  return first < 0 ? null : [first, last];
}
