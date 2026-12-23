/**
 * A made-up core catalog shaped like CelesTrak's (about 1,300 objects, OMM
 * elements of different ages): the ISS with vehicles docked to it and a
 * free flyer drifting through it, Tiangong with a Shenzhou, Starlink and
 * OneWeb shells, sun-synchronous and scattered LEO objects (some decaying
 * fast), GNSS, GEO, Molniya and GTO orbits. Deterministic for a seed.
 */
import { json2satrec } from 'satellite.js';
import { rng } from './rng.mjs';

/** The time the fixture's elements are read around: 2026-12-15 12:00 UTC. */
export const FIXTURE_AT_MS = Date.UTC(2026, 11, 15, 12);
export const ISS_ID = 25544;
export const TIANGONG_ID = 48274;
/** Docked to the ISS (a few km along its orbit at most). */
export const ISS_DOCKED_IDS = [49044, 57213, 58130, 59001];
/** Drifts along the ISS's orbit and through it within the first day after `FIXTURE_AT_MS`. */
export const ISS_FREE_FLYER_ID = 59500;
export const SHENZHOU_ID = 60010;
/**
 * Eccentric orbits whose perigee reaches down to the ISS's altitude: a
 * cislunar rocket body (perigee 6,920 km, apogee 400,000 km, near-polar), a
 * near-polar HEO (perigee 6,800 km, a 45,000 km) and a near-Earth orbit
 * of e 0.43 (perigee 6,890 km, a 12,000 km). SGP4 takes the first some
 * 300 km under its mean perigee.
 */
export const CISLUNAR_ID = 61001;
export const HEO_ID = 61002;
export const ECCENTRIC_LEO_ID = 61003;

const MS_PER_DAY = 86_400_000;
const GM_KM3_S2 = 398600.8;

/** Mean motion, revolutions a day, of an orbit of semi-major axis `aKm`. */
export function revsPerDay(aKm) {
  return (Math.sqrt(GM_KM3_S2 / aKm ** 3) * 86_400) / (2 * Math.PI);
}

/** Elements with perigee `perigeeKm` and semi-major axis `aKm`. */
function perigeeOrbit(perigeeKm, aKm, rest) {
  return { n: revsPerDay(aKm), e: 1 - perigeeKm / aKm, ...rest };
}

/**
 * An OMM record as CelesTrak serves it.
 * @param {number} id
 * @param {{n: number, e: number, i: number, raan: number, argp: number,
 *   ma: number, bstar?: number, epochMs: number}} elements Mean motion in
 *   revolutions a day, angles in degrees.
 */
export function omm(id, { n, e, i, raan, argp, ma, bstar = 0, epochMs }) {
  return {
    OBJECT_NAME: `OBJECT ${id}`,
    OBJECT_ID: '2026-001A',
    EPOCH: new Date(epochMs).toISOString().slice(0, -1),
    MEAN_MOTION: n,
    ECCENTRICITY: e,
    INCLINATION: i,
    RA_OF_ASC_NODE: ((raan % 360) + 360) % 360,
    ARG_OF_PERICENTER: ((argp % 360) + 360) % 360,
    MEAN_ANOMALY: ((ma % 360) + 360) % 360,
    EPHEMERIS_TYPE: 0,
    CLASSIFICATION_TYPE: 'U',
    NORAD_CAT_ID: id,
    ELEMENT_SET_NO: 999,
    REV_AT_EPOCH: 1,
    BSTAR: bstar,
    MEAN_MOTION_DOT: 0,
    MEAN_MOTION_DDOT: 0,
  };
}

/** A satellite.js record from `omm`'s elements. */
export function satrecOf(id, elements) {
  return json2satrec(omm(id, elements));
}

/** The ISS's elements, read at `epochMs`. */
export function issElements(epochMs = FIXTURE_AT_MS) {
  return {
    n: 15.4995,
    e: 0.0005,
    i: 51.64,
    raan: 120,
    argp: 60,
    ma: 0,
    bstar: 0.00025,
    epochMs,
  };
}

/**
 * The catalog: `[noradId, satrec]` pairs, the ISS first.
 * @param {number} [seed]
 * @returns {Array<[number, object]>}
 */
export function orbitCatalogFixture(seed = 7) {
  const random = rng(seed);
  const between = (lo, hi) => lo + (hi - lo) * random();
  const out = [];
  let nextId = 70_000;
  const add = (id, elements) => out.push([id, satrecOf(id, elements)]);
  // Elements up to two days old, as a catalog holds them.
  const aged = () => FIXTURE_AT_MS - between(0, 2) * MS_PER_DAY;

  const issEpoch = FIXTURE_AT_MS - 0.4 * MS_PER_DAY;
  const iss = issElements(issEpoch);
  add(ISS_ID, iss);
  // Docked: the station's orbit, up to a few km along it.
  const dockedAt = [0.005, -0.01, 0.02, -0.03];
  ISS_DOCKED_IDS.forEach((id, k) =>
    add(id, {
      ...iss,
      ma: dockedAt[k],
      e: iss.e + 0.00001 * k,
      bstar: iss.bstar * (1 + 0.1 * k),
    }),
  );
  // A free flyer behind the station, a little lower and faster: it passes
  // through (docked for a while) and goes on.
  add(ISS_FREE_FLYER_ID, { ...iss, n: 15.502, ma: -0.6 });

  const tiangong = {
    n: 15.6,
    e: 0.0004,
    i: 41.47,
    raan: 30,
    argp: 100,
    ma: 50,
    bstar: 0.0003,
    epochMs: FIXTURE_AT_MS - 0.7 * MS_PER_DAY,
  };
  add(TIANGONG_ID, tiangong);
  add(SHENZHOU_ID, { ...tiangong, ma: tiangong.ma + 0.008 });

  const shell = (count, { n, i, e = 0.0001, spreadN = 0.002, bstar }) => {
    for (let k = 0; k < count; k++)
      add(nextId++, {
        n: n + between(-spreadN, spreadN),
        e: e * between(0.5, 1.5),
        i: i + between(-0.05, 0.05),
        raan: between(0, 360),
        argp: between(0, 360),
        ma: between(0, 360),
        bstar: bstar ?? between(0.00005, 0.0005),
        epochMs: aged(),
      });
  };
  // Starlink shells (550, 530, 570, 560 km) and OneWeb (1,200 km).
  shell(270, { n: 15.06, i: 53.05 });
  shell(150, { n: 15.1, i: 43 });
  shell(100, { n: 14.98, i: 70 });
  shell(100, { n: 15.0, i: 97.6 });
  shell(100, { n: 13.16, i: 87.9, bstar: 0.00002 });
  // Sun-synchronous, 470 to 900 km: some within the margin of the ISS's
  // shell, some just beyond it.
  for (let k = 0; k < 150; k++)
    add(nextId++, {
      n: between(14.0, 15.35),
      e: between(0, 0.003),
      i: between(97, 99),
      raan: between(0, 360),
      argp: between(0, 360),
      ma: between(0, 360),
      bstar: between(0.00001, 0.001),
      epochMs: aged(),
    });
  // Scattered LEO: rocket bodies and debris, some low and decaying fast.
  for (let k = 0; k < 200; k++)
    add(nextId++, {
      n: between(13.8, 16.2),
      e: between(0, 0.03),
      i: between(0, 100),
      raan: between(0, 360),
      argp: between(0, 360),
      ma: between(0, 360),
      bstar: k % 10 === 0 ? between(0.003, 0.02) : between(0.00001, 0.001),
      epochMs: aged(),
    });
  // GPS, GLONASS, Galileo, BeiDou MEO.
  shell(31, { n: 2.0056, i: 55, e: 0.01, spreadN: 0.0002, bstar: 0 });
  shell(24, { n: 2.1316, i: 64.8, e: 0.001, spreadN: 0.0002, bstar: 0 });
  shell(24, { n: 1.7048, i: 56, e: 0.0003, spreadN: 0.0002, bstar: 0 });
  shell(24, { n: 1.8622, i: 55, e: 0.001, spreadN: 0.0002, bstar: 0 });
  // GEO.
  for (let k = 0; k < 120; k++)
    add(nextId++, {
      n: 1.0027 + between(-0.0005, 0.0005),
      e: between(0, 0.0005),
      i: between(0, 5),
      raan: between(0, 360),
      argp: between(0, 360),
      ma: between(0, 360),
      bstar: 0,
      epochMs: aged(),
    });
  // Molniya and GTO: perigees in LEO, apogees out at GEO.
  shell(8, { n: 2.006, i: 63.4, e: 0.72, spreadN: 0.001, bstar: 0 });
  for (let k = 0; k < 10; k++)
    add(nextId++, {
      n: between(2.2, 2.4),
      e: between(0.71, 0.73),
      i: between(6, 28),
      raan: between(0, 360),
      argp: between(0, 360),
      ma: between(0, 360),
      bstar: 0.0001,
      epochMs: aged(),
    });
  // Eccentric orbits reaching down to the ISS's altitude.
  // Read half a day before `FIXTURE_AT_MS`, at perigee two days later.
  const cislunarA = (6_920 + 400_000) / 2;
  add(
    CISLUNAR_ID,
    perigeeOrbit(6_920, cislunarA, {
      i: 88,
      raan: 30,
      argp: 270,
      ma: 360 - 360 * revsPerDay(cislunarA) * 2,
      bstar: 0.0001,
      epochMs: FIXTURE_AT_MS - 0.5 * MS_PER_DAY,
    }),
  );
  add(
    HEO_ID,
    perigeeOrbit(6_800, 45_000, {
      i: 87,
      raan: 150,
      argp: 250,
      ma: 10,
      bstar: 0,
      epochMs: aged(),
    }),
  );
  add(
    ECCENTRIC_LEO_ID,
    perigeeOrbit(6_890, 12_000, {
      i: 89,
      raan: 300,
      argp: 100,
      ma: 200,
      bstar: 0.0001,
      epochMs: aged(),
    }),
  );
  return out;
}
