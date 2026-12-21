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
 * (the object is never passed over). Within it, SGP4's lunar and solar terms
 * move a deep-space orbit's radius by tens of km at most (a Molniya orbit
 * drifts about 20 km from its mean-element radii over seven days); further
 * out they grow without a bound the margin can stand for.
 */
export const ORBIT_SHELL_MAX_AGE_MS = 7 * MS_PER_DAY;

/**
 * Write the shell `satrec` stays in while the time is within `horizonMs` of
 * `atMs` into `out` ([inner km, outer km]), from its mean motion and
 * eccentricity: perigee a(1 - e) and apogee a(1 + e), widened by the most
 * SGP4's drag terms can move them that far from the epoch (its `tempa`
 * scales the semi-major axis by (1 - C1 t - D2 t² - D3 t³ - D4 t⁴)², its
 * `tempe` takes up to B*(C4 t + 2 C5) off the eccentricity). What is left
 * (the short-period and resonance terms, the gap between Kozai and Brouwer
 * mean motion) is a few tens of km and is the caller's margin.
 * @param {object|null|undefined} satrec A satellite.js record.
 * @param {number} atMs Time read at, ms.
 * @param {number} horizonMs How far from `atMs` the shell must hold, ms.
 * @param {Float64Array} out Receives [inner, outer] in km.
 * @returns {boolean} False (and `out` untouched) for missing or odd
 *   elements (e outside [0, 1), mean motion not above 0, a record in
 *   error) or elements older than `ORBIT_SHELL_MAX_AGE_MS`: no shell, the
 *   object is never passed over.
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
  const drag =
    Math.abs(satrec.cc1 || 0) * t +
    Math.abs(satrec.d2 || 0) * t * t +
    Math.abs(satrec.d3 || 0) * t * t * t +
    Math.abs(satrec.d4 || 0) * t * t * t * t;
  if (!(drag < 0.5)) return false;
  const eccShift =
    Math.abs(satrec.bstar || 0) *
    (Math.abs(satrec.cc4 || 0) * t + 2 * Math.abs(satrec.cc5 || 0));
  if (!Number.isFinite(eccShift)) return false;
  const aKm = (XKE / meanMotion) ** (2 / 3) * EARTH_RADIUS_KM;
  out[0] = aKm * (1 - drag) ** 2 * Math.max(0, 1 - e - eccShift);
  out[1] = aKm * (1 + drag) ** 2 * (1 + e + eccShift);
  return true;
}
