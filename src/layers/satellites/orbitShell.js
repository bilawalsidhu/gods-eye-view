/**
 * The shell an orbit stays in: the least and greatest distance from the
 * Earth's centre an object's SGP4 position can take over a span of time,
 * read from its mean elements. Two objects whose shells are more than D
 * apart can never come within D of each other: the distance between two
 * points is at least the difference of their distances from the centre.
 * A station's scan for docked objects (stationModel.js) uses this to pass
 * over what can never reach it (GEO, GNSS, other shells of LEO).
 */

/** SGP4's Earth radius (WGS-72), km. */
const EARTH_RADIUS_KM = 6378.135;
/** SGP4's `xke` (WGS-72): sqrt(GM) in Earth radii^1.5 per minute. */
const XKE = 60 / Math.sqrt(EARTH_RADIUS_KM ** 3 / 398600.8);
/** Julian date of the Unix epoch. */
const UNIX_EPOCH_JD = 2440587.5;
const MS_PER_DAY = 86_400_000;
const MS_PER_MINUTE = 60_000;

/**
 * Elements further than this from the time they are read at give no shell
 * (the object is never passed over): the drag and lunar-solar bounds below
 * grow with the time from the epoch, and the margin is measured within it.
 */
export const ORBIT_SHELL_MAX_AGE_MS = 7 * MS_PER_DAY;

/**
 * SGP4's J3/J2 (WGS-72: J3 = -2.53881e-6, J2 = 0.001082616).
 *
 * The J3 long-period term moves the eccentricity vector SGP4 solves Kepler's
 * equation with: `axnl = ep·cos ω`, `aynl = ep·sin ω + temp·aycof`, with
 * `temp = 1 / (am·(1 - ep²))` (am in Earth radii) and
 * `aycof = -0.5·j3oj2·sin i`. The radius is then `am·(1 - el·cos E)` with
 * `el = |(axnl, aynl)|`, so `el ≤ ep + |aycof|·temp = ep + 0.5·|j3oj2|·
 * |sin i| / (am·(1 - ep²))`: up to about 7.5 km / (1 - e²) on the radius
 * (a·Δe = 0.5·|j3oj2|·Re·|sin i| / (1 - e²)), 39 km at e = 0.9, with the
 * smallest am and the largest ep the other bounds allow. Deep space, SGP4
 * takes `aycof` again from the inclination the lunar and solar terms have
 * moved, so |sin i| is taken as 1 there.
 * (Near i = 180° SGP4 divides by 1.5e-12 instead of 1 + cos i in `xlcof`,
 * which moves the mean longitude, not the radius.)
 */
const J3_OVER_J2 = -2.53881e-6 / 0.001082616;

/**
 * Deep-space orbits (SGP4's `method` 'd', periods of 225 minutes and more):
 * on top of the secular `dedt·t`, `dpper` adds lunar and solar periodic
 * terms to the eccentricity. They have no simple closed bound, so they are
 * taken as at most this. Over a grid of deep-space orbits (a 12,500 to
 * 49,000 km, e up to 0.5, inclinations 0 to 179°, several nodes and
 * perigees, ±7 days from the epoch), the radius left a(1 ± e) widened by
 * everything else here by at most 0.0023·a (a = 49,000 km, e = 0.5): this
 * is over four times that.
 */
const DEEP_SPACE_PERIODIC_E = 0.01;
/** Deep-space orbits more eccentric than this are never passed over. */
const DEEP_SPACE_MAX_E = 0.5;
/**
 * Deep-space orbits larger than this (beyond the GEO graveyard: cislunar
 * and lunar-transfer objects, where the Moon's terms dominate) are never
 * passed over.
 */
const DEEP_SPACE_MAX_A_KM = 50_000;

/**
 * Write the shell `satrec` stays in while the time is within `horizonMs` of
 * `atMs` into `out` ([inner km, outer km]), from its mean motion and
 * eccentricity: perigee a(1 - e) and apogee a(1 + e), with a and e widened
 * by the most SGP4 can move them that far from the epoch:
 * - drag: `tempa` scales a by (1 - C1 t - D2 t² - D3 t³ - D4 t⁴)², `tempe`
 *   takes up to B*(C4 t + 2 C5) off e;
 * - deep space: `dedt·t` and `DEEP_SPACE_PERIODIC_E` on e;
 * - J3: `0.5·|j3oj2|·|sin i| / (a·(1 - e²))` on e, with the smallest a and
 *   the largest e so far (see `J3_OVER_J2`).
 * What is left (the short-period J2 terms, the gap between Kozai and Brouwer
 * mean motion, the resonance terms of 12 and 24 hour orbits) is a few tens
 * of km and is the caller's margin.
 * @param {object|null|undefined} satrec A satellite.js record.
 * @param {number} atMs Time read at, ms.
 * @param {number} horizonMs How far from `atMs` the shell must hold, ms.
 * @param {Float64Array} out Receives [inner, outer] in km.
 * @returns {boolean} False (and `out` untouched) for missing or odd
 *   elements (e outside [0, 1), mean motion not above 0, a record in
 *   error), elements older than `ORBIT_SHELL_MAX_AGE_MS`, a widened
 *   eccentricity reaching 1, or a deep-space orbit beyond
 *   `DEEP_SPACE_MAX_E` or `DEEP_SPACE_MAX_A_KM`: no shell, the object is
 *   never passed over.
 */
export function orbitShellKm(satrec, atMs, horizonMs, out) {
  if (!satrec || satrec.error) return false;
  const meanMotion = satrec.no;
  const e = satrec.ecco;
  if (!(meanMotion > 0) || !(e >= 0 && e < 1)) return false;
  const epochMs =
    (satrec.jdsatepoch + (satrec.jdsatepochF || 0) - UNIX_EPOCH_JD) *
    MS_PER_DAY;
  const ageMs = Math.abs(atMs - epochMs) + horizonMs;
  if (!(ageMs <= ORBIT_SHELL_MAX_AGE_MS)) return false;
  const t = ageMs / MS_PER_MINUTE;
  const aEarthRadii = (XKE / meanMotion) ** (2 / 3);
  const aKm = aEarthRadii * EARTH_RADIUS_KM;
  const deepSpace = satrec.method === 'd';
  if (deepSpace && (e > DEEP_SPACE_MAX_E || !(aKm <= DEEP_SPACE_MAX_A_KM)))
    return false;
  const drag =
    Math.abs(satrec.cc1 || 0) * t +
    Math.abs(satrec.d2 || 0) * t * t +
    Math.abs(satrec.d3 || 0) * t * t * t +
    Math.abs(satrec.d4 || 0) * t * t * t * t;
  if (!(drag < 0.5)) return false;
  let eMax =
    e +
    Math.abs(satrec.bstar || 0) *
      (Math.abs(satrec.cc4 || 0) * t + 2 * Math.abs(satrec.cc5 || 0));
  if (deepSpace) eMax += Math.abs(satrec.dedt || 0) * t + DEEP_SPACE_PERIODIC_E;
  if (!(eMax < 1)) return false;
  const aLow = aEarthRadii * (1 - drag) ** 2;
  // Deep space, `aycof` is taken from the inclination the lunar and solar
  // terms have moved: |sin i| up to 1.
  const sinI = deepSpace ? 1 : Math.abs(Math.sin(satrec.inclo));
  if (!(sinI <= 1)) return false;
  eMax += (0.5 * Math.abs(J3_OVER_J2) * sinI) / (aLow * (1 - eMax * eMax));
  if (!(eMax < 1)) return false;
  out[0] = aKm * (1 - drag) ** 2 * Math.max(0, 1 - eMax);
  out[1] = aKm * (1 + drag) ** 2 * (1 + eMax);
  return true;
}
