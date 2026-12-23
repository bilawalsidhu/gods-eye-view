/**
 * @module starship/sim
 * @description The Starship layer's flight model, pure math in the
 * Earth-fixed frame (metres, `{x, y, z}`): the planned event timeline, the
 * Flight 16 simulation used when the position feed has no fix, the booster's
 * estimated return, how the ship is held in each phase, and the model's
 * on-screen size. Nothing here touches the renderer.
 */
import { msg } from '../i18n/index.js';
import { fromDegrees, geodeticSurfaceNormal } from '../geo/ellipsoid.js';
import {
  add,
  cross,
  dot,
  magnitude,
  negate,
  normalize,
  scale,
  smoothstep,
  sub,
  vec,
} from '../geo/vector.js';

/** Starbase Pad 2, where a flight starts and the ship and booster return. */
export const PAD = Object.freeze({ lat: 25.9963, lon: -97.1539 });

/**
 * Planned ascent events, seconds after liftoff (the Flight 16 plan as SpaceX
 * published it; later flights may shift them). `key` matches the real
 * events the server reads off the webcast's engine log, so a planned one is
 * dropped once its real one is in.
 */
export const PLANNED_EVENTS = Object.freeze([
  { t: 62, key: 'maxq', label: msg('Max Q') },
  { t: 138, key: 'meco', label: msg('Booster engine cutoff (MECO)') },
  { t: 140, key: 'staging', label: msg('Hot staging') },
  { t: 145, key: 'boostback', label: msg('Boostback burn') },
  { t: 182, key: 'boostbackEnd', label: msg('Boostback burn ends') },
  { t: 364, key: 'landing', label: msg('Booster landing burn') },
  { t: 389, key: 'landingEnd', label: msg('Booster catch at the tower') },
  { t: 488, key: 'seco', label: msg('Ship engine cutoff (SECO)') },
]);

/** The real events' labels, by the keys the server sends. */
export const REAL_EVENT_LABELS = Object.freeze({
  liftoff: msg('Liftoff'),
  meco: msg('Booster engine cutoff (MECO)'),
  staging: msg('Hot staging'),
  boostback: msg('Boostback burn'),
  boostbackEnd: msg('Boostback burn ends'),
  landing: msg('Booster landing burn'),
  landingEnd: msg('Booster landing burn ends'),
  seco: msg('Ship engine cutoff (SECO)'),
  relight: msg('Ship engine relight'),
  relightEnd: msg('Ship relight ends'),
});

/** Flight 16's T-0 (2026-12-21 21:13:56 UTC). */
export const FLIGHT16_T0 = 1797887636;

/** Flight 16's later published sequence, seconds after liftoff. */
export const FLIGHT16_EVENTS = Object.freeze([
  { t: 1556, key: 'insertion', label: msg('Orbital insertion') },
  { t: 2087, key: 'deploy', label: msg('Starlink deploy starts') },
  { t: 4510, key: 'deployEnd', label: msg('Starlink deploy complete') },
  { t: 77727, key: 'deorbit', label: msg('Deorbit burn') },
  { t: 79801, key: 'entry', label: msg('Ship entry') },
  { t: 80947, key: 'transonic', label: msg('Ship transonic') },
  { t: 81112, key: 'flip', label: msg('Landing flip') },
  { t: 81129, key: 'shipLanding', label: msg('Ship landing at Starbase') },
]);

/**
 * Flight 16, simulated where the position feed had no fix: a circular,
 * J2-precessing orbit with the published elements (semi-major axis
 * 6,651.7 km, 30.481°), its ground track leaving Starbase at T-0. `shiftS`
 * places the ship along it: fitted to stardash.live's own Flight 16
 * simulation, which it matches to 0.02° at T+4:26:07. Ascent blends from the
 * pad to engine cutoff; entry follows the track down to Starbase at the
 * planned landing time.
 */
export const FLIGHT16_SIM = Object.freeze({
  t0: FLIGHT16_T0,
  aKm: 6651.7,
  incDeg: 30.481,
  shiftS: 297,
  secoS: 488,
  deorbitS: 77727,
  entryS: 79801,
  landS: 81129,
});

const GM_KM3_S2 = 398600.4418;
const RE_KM = 6378.137;
const J2 = 1.08263e-3;
/** The Earth's rotation, radians a second. */
export const EARTH_RATE = 7.2921159e-5;
const FLATTENING = 1 / 298.257223563;
const D2R = Math.PI / 180;

/** A position on the orbit, `met` seconds after liftoff: degrees, metres. */
function makeOrbit(spec) {
  const a = spec.aKm;
  const inc = spec.incDeg * D2R;
  const n = Math.sqrt(GM_KM3_S2 / a ** 3);
  const k = 1.5 * J2 * (RE_KM / a) ** 2;
  const nodeRate = -k * n * Math.cos(inc);
  const uRate = n * (1 + k * (1 - 1.5 * Math.sin(inc) ** 2));
  const phi = Math.atan((1 - FLATTENING) ** 2 * Math.tan(PAD.lat * D2R));
  // Southeast out of Starbase: the descending side of the orbit.
  const u0 = Math.PI - Math.asin(Math.sin(phi) / Math.sin(inc));
  const node0 =
    PAD.lon * D2R +
    EARTH_RATE * spec.shiftS -
    Math.atan2(Math.cos(inc) * Math.sin(u0), Math.cos(u0));
  return (met) => {
    const u = u0 + uRate * (met - spec.shiftS);
    const node = node0 + nodeRate * (met - spec.shiftS);
    const x =
      Math.cos(node) * Math.cos(u) -
      Math.sin(node) * Math.sin(u) * Math.cos(inc);
    const y =
      Math.sin(node) * Math.cos(u) +
      Math.cos(node) * Math.sin(u) * Math.cos(inc);
    const z = Math.sin(u) * Math.sin(inc);
    let lon = Math.atan2(y, x) - EARTH_RATE * met;
    lon =
      ((((lon + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) -
      Math.PI;
    const lat = Math.atan(Math.tan(Math.asin(z)) / (1 - FLATTENING) ** 2);
    return { lat: lat / D2R, lon: lon / D2R, alt: (a - RE_KM) * 1000 };
  };
}

/** The point a fraction `f` along the great circle from `p` to `q`. */
export function blend(p, q, f) {
  const unit = (o) =>
    vec(
      Math.cos(o.lat * D2R) * Math.cos(o.lon * D2R),
      Math.cos(o.lat * D2R) * Math.sin(o.lon * D2R),
      Math.sin(o.lat * D2R),
    );
  const v = add(scale(unit(p), 1 - f), scale(unit(q), f));
  const r = magnitude(v) || 1;
  return { lat: Math.asin(v.z / r) / D2R, lon: Math.atan2(v.y, v.x) / D2R };
}

/**
 * The simulated ship `met` seconds after liftoff: `{lat, lon, alt, phase}`
 * (`ascent`, `orbit`, `deorbit`, `entry`, `landed`), or null outside the
 * flight (before liftoff, or half an hour after landing).
 * @param {typeof FLIGHT16_SIM} spec
 * @returns {(met: number) => ({lat: number, lon: number, alt: number, phase: string}|null)}
 */
export function makeSimulation(spec) {
  const orbitAt = makeOrbit(spec);
  const seco = orbitAt(spec.secoS);
  // Where the entry pass comes closest to Starbase: the track is followed to
  // there, then bends onto the pad.
  let closest = spec.landS;
  let best = Infinity;
  for (let t = spec.entryS; t <= spec.landS + 600; t += 5) {
    const p = orbitAt(t);
    const d = Math.hypot(
      p.lat - PAD.lat,
      (p.lon - PAD.lon) * Math.cos(PAD.lat * D2R),
    );
    if (d < best) {
      best = d;
      closest = t;
    }
  }
  return (met) => {
    if (!(met >= 0) || met > spec.landS + 1800) return null;
    if (met < spec.secoS) {
      const f = met / spec.secoS;
      return {
        ...blend(PAD, seco, f * f),
        alt: 160_000 * Math.sin((f * Math.PI) / 2) ** 0.7,
        phase: 'ascent',
      };
    }
    if (met < spec.entryS)
      return {
        ...orbitAt(met),
        phase: met < spec.deorbitS ? 'orbit' : 'deorbit',
      };
    if (met < spec.landS) {
      const f = (met - spec.entryS) / (spec.landS - spec.entryS);
      const on = orbitAt(spec.entryS + f * (closest - spec.entryS));
      const g = smoothstep(0, 1, (f - 0.6) / 0.4);
      return {
        ...blend(on, PAD, g),
        alt: 120_000 * (1 - f) ** 1.6,
        phase: 'entry',
      };
    }
    return { ...PAD, alt: 150, phase: 'landed' };
  };
}

const SIMULATIONS = new Map([[FLIGHT16_SIM.t0, FLIGHT16_SIM]]);
const built = new Map();

/** The simulation for a flight by its T-0, or null for a flight without one. */
export function simulationFor(t0) {
  if (!Number.isFinite(t0)) return null;
  const key = Math.round(t0);
  if (!built.has(key))
    built.set(
      key,
      SIMULATIONS.has(key) ? makeSimulation(SIMULATIONS.get(key)) : null,
    );
  return built.get(key);
}

/** Earth-fixed metres for degrees and a height. */
export const ecef = (lat, lon, alt) => fromDegrees(lon, lat, alt || 0);

/**
 * The booster's timeline in seconds after liftoff: the webcast's real events
 * where they happened, the plan for the rest.
 * @param {{events?: Array<{key: string, met: number}>}|null} webcast
 */
export function boosterTimeline(webcast) {
  const at = (key) => webcast?.events?.find((e) => e.key === key)?.met ?? null;
  const staging = at('staging') ?? 140;
  const catchAt = at('landingEnd') ?? Math.max(389, staging + 200);
  const bbEnd = at('boostbackEnd');
  const landing = at('landing');
  const apogee =
    bbEnd !== null && landing !== null ? (bbEnd + landing) / 2 : staging + 100;
  return { staging, apogee, catchAt, real: at('staging') !== null };
}

/**
 * Super Heavy's estimated position at `met`: from `stage` (`{lat, lon, alt}`
 * where staging happened) up to an apogee a third above it while boostback
 * turns it round, then straight back to the tower by the catch.
 * `realAltM`, the broadcast's booster altitude, replaces the estimate's.
 */
export function boosterEstimate(stage, site, met, tl, realAltM = null) {
  const h1 = stage.alt * 1.35;
  let alt;
  if (met <= tl.apogee) {
    const f = Math.max(0, (met - tl.staging) / (tl.apogee - tl.staging));
    alt = stage.alt + (h1 - stage.alt) * Math.sin((f * Math.PI) / 2);
  } else {
    const f = Math.min(1, (met - tl.apogee) / (tl.catchAt - tl.apogee));
    alt = h1 * (1 - f * f) + 150 * f * f;
  }
  if (Number.isFinite(realAltM) && met < tl.catchAt) alt = realAltM;
  const g = smoothstep(
    0,
    1,
    (met - tl.staging - 20) / (tl.catchAt - tl.staging - 20),
  );
  return {
    lat: stage.lat + (site.lat - stage.lat) * g,
    lon: stage.lon + (site.lon - stage.lon) * g,
    alt: met >= tl.catchAt ? 150 : alt,
  };
}

/** `a` turned toward `b` by `f` (0..1), renormalised. */
function lerpDir(a, b, f) {
  const k = Math.min(1, Math.max(0, f));
  const v = add(scale(a, 1 - k), scale(b, k));
  return magnitude(v) < 1e-9 ? b : normalize(v);
}

/** `v` with its part along unit `axis` removed. */
const across = (v, axis) => sub(v, scale(axis, dot(v, axis)));

/** About 65° to the airflow, belly first (published: 60 to 70°). */
const ENTRY_ANGLE = (65 * Math.PI) / 180;

/**
 * How the ship is held at `met`, as `{nose, belly}` unit directions, given
 * its unit velocity `v` and local `up`:
 * - ascent: nose along the velocity, heat shield to the Earth;
 * - coast, engine cutoff to deorbit: `held` (the cutoff attitude kept fixed
 *   in space; no coast attitude is published, and an inertial hold is what
 *   a coasting vehicle does when nothing is commanded);
 * - deorbit burn: tail first;
 * - entry: belly first at about 65° to the airflow;
 * - subsonic: the belly flop, level, heat shield down;
 * - landing: flipped upright over 5 s.
 * Phase changes turn over 20 s. Times are Flight 16's.
 */
export function shipAttitude(met, v, up, held = null) {
  const T = FLIGHT16_SIM;
  const down = negate(up);
  const flat = across(v, up);
  const horiz = magnitude(flat) > 1e-9 ? normalize(flat) : flat;
  const prograde = { nose: v, belly: down };
  const coast = held ?? prograde;
  if (met < T.secoS) return prograde;
  if (met < T.deorbitS - 20) return coast;
  const vUpRaw = across(up, v);
  const vUp = magnitude(vUpRaw) > 1e-9 ? normalize(vUpRaw) : vUpRaw;
  const entry = {
    nose: add(
      scale(v, Math.cos(ENTRY_ANGLE)),
      scale(vUp, Math.sin(ENTRY_ANGLE)),
    ),
    belly: sub(
      scale(v, Math.sin(ENTRY_ANGLE)),
      scale(vUp, Math.cos(ENTRY_ANGLE)),
    ),
  };
  const phases = [
    [T.deorbitS - 20, 20, { nose: negate(v), belly: down }],
    [T.entryS - 60, 20, entry],
    [81_000, 20, { nose: horiz, belly: down }],
    [T.landS - 17, 5, { nose: up, belly: negate(horiz) }],
  ];
  let cur = coast;
  for (const [start, turn, att] of phases) {
    if (met >= start + turn) cur = att;
    else if (met >= start)
      return {
        nose: lerpDir(cur.nose, att.nose, (met - start) / turn),
        belly: lerpDir(cur.belly, att.belly, (met - start) / turn),
      };
  }
  return cur;
}

/** A direction fixed in space, `seconds` later, in the Earth-fixed frame. */
export function inertialTurn(v, seconds) {
  const a = -EARTH_RATE * seconds;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return vec(c * v.x - s * v.y, s * v.x + c * v.y, v.z);
}

/**
 * The model's own axes in the Earth-fixed frame for a nose and heat-shield
 * direction. The model files are built nose toward glTF -X and heat shield
 * toward glTF -Y (scripts/build-starship-models.py; the Block 3 files the
 * same); turned Z-up by the renderer that is model -Y and -Z. `belly` need
 * not be square to `nose`; along it, local north stands in.
 * @returns {{x: object, y: object, z: object}} For `headingPitchRollOfAxes`.
 */
export function modelAxes(position, nose, belly) {
  const n = normalize(nose);
  let b = across(belly ?? negate(geodeticSurfaceNormal(position)), n);
  if (magnitude(b) < 1e-6) {
    const up = geodeticSurfaceNormal(position);
    const north = across(vec(0, 0, 1), up);
    b = across(magnitude(north) > 1e-6 ? north : vec(1, 0, 0), n);
  }
  b = normalize(b);
  const y = negate(n);
  const z = negate(b);
  return { x: cross(y, z), y, z };
}

/** The model's largest on-screen floor (the ISS's), CSS px. */
export const MODEL_MIN_PX = 72;
/** Within this camera distance the model replaces the dot (as the ISS's). */
export const MODEL_MAX_DISTANCE_M = 1_500_000;
const DOT_MATCH_PX = 18;
const LOW_MIN_PX = 20;

/**
 * The model's smallest on-screen size, CSS px: the dot's size at 1,500 km,
 * growing on a log scale to 72 px by 750 km (the ISS's curve), and near the
 * ground no bigger than an aircraft icon (20 px below 5 km, 72 px from
 * 100 km up), so a landed ship is not drawn kilometres tall.
 */
export function modelMinPixelSize(distanceM, heightM) {
  const nearM = MODEL_MAX_DISTANCE_M * 0.5;
  let px = MODEL_MIN_PX;
  if (distanceM >= MODEL_MAX_DISTANCE_M) px = DOT_MATCH_PX;
  else if (distanceM > nearM) {
    const t = smoothstep(
      Math.log(nearM),
      Math.log(MODEL_MAX_DISTANCE_M),
      Math.log(distanceM),
    );
    px = Math.exp(
      Math.log(MODEL_MIN_PX) +
        (Math.log(DOT_MATCH_PX) - Math.log(MODEL_MIN_PX)) * t,
    );
  }
  const low = smoothstep(
    Math.log(5_000),
    Math.log(100_000),
    Math.log(Math.max(1, heightM)),
  );
  return Math.min(px, LOW_MIN_PX + (MODEL_MIN_PX - LOW_MIN_PX) * low);
}

/**
 * The flight's phase at `met`: a message key for the card. Real webcast
 * events decide it where known, the plan where not.
 */
export function phaseOf(met, webcast) {
  if (!Number.isFinite(met)) return null;
  if (met < 0) return msg('Before launch');
  const events = webcast?.events ?? [];
  if (events.length) {
    const done = (key) => events.some((e) => e.key === key && e.met <= met);
    const last = [...events].reverse().find((e) => e.met <= met);
    if (!last || last.key === 'liftoff') return msg('Ascent, full stack');
    if (last.key === 'meco') return msg('Booster cutoff, staging');
    if (last.key === 'relight') return msg('Ship engine relight');
    if (done('seco')) return msg('Ship coasting');
    if (done('landingEnd')) return msg('Ship ascent; booster landed');
    if (done('landing')) return msg('Ship ascent; booster landing burn');
    if (done('boostback') && !done('boostbackEnd'))
      return msg('Ship ascent; booster boostback');
    return msg('Ship ascent; booster returning');
  }
  if (met < 140) return msg('Ascent, full stack');
  if (met < 389) return msg('Ship ascent; booster returning');
  return msg('Ship in flight');
}

/** The simulated ship's phase, as a message key. */
export const SIM_PHASES = Object.freeze({
  ascent: msg('Ascent'),
  orbit: msg('Ship coasting'),
  deorbit: msg('Deorbit burn'),
  entry: msg('Entry and landing'),
  landed: msg('Landed at Starbase'),
});

/**
 * The next planned event after `met` that the webcast has not already
 * reported, or null.
 */
export function nextEvent(met, webcast, t0) {
  const seen = new Set((webcast?.events ?? []).map((e) => e.key));
  const list =
    Math.round(t0) === FLIGHT16_T0
      ? [...PLANNED_EVENTS, ...FLIGHT16_EVENTS]
      : PLANNED_EVENTS;
  return list.find((e) => e.t > met && !seen.has(e.key)) ?? null;
}
