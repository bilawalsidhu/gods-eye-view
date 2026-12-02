/**
 * WGS84 UTM (transverse Mercator) without dependencies: Krüger series to
 * sixth order in n, as in Karney (2011), "Transverse Mercator with an
 * accuracy of a few nanometres". Sub-millimetre within a zone.
 */

const DEG = Math.PI / 180;
const A = 6378137;
const F = 1 / 298.257223563;
const N = F / (2 - F);
const E2 = F * (2 - F);
const E = Math.sqrt(E2);
const E2M = 1 - E2;
const K0 = 0.9996;
const FALSE_EASTING = 500000;
const FALSE_NORTHING_SOUTH = 10000000;

const N2 = N * N;
const N3 = N2 * N;
const N4 = N3 * N;
const N5 = N4 * N;
const N6 = N5 * N;

/** k0 times the rectifying radius. */
const K0A = ((K0 * A) / (1 + N)) * (1 + N2 / 4 + N4 / 64 + N6 / 256);

const ALPHA = [
  N / 2 -
    (2 * N2) / 3 +
    (5 * N3) / 16 +
    (41 * N4) / 180 -
    (127 * N5) / 288 +
    (7891 * N6) / 37800,
  (13 * N2) / 48 -
    (3 * N3) / 5 +
    (557 * N4) / 1440 +
    (281 * N5) / 630 -
    (1983433 * N6) / 1935360,
  (61 * N3) / 240 -
    (103 * N4) / 140 +
    (15061 * N5) / 26880 +
    (167603 * N6) / 181440,
  (49561 * N4) / 161280 - (179 * N5) / 168 + (6601661 * N6) / 7257600,
  (34729 * N5) / 80640 - (3418889 * N6) / 1995840,
  (212378941 * N6) / 319334400,
];

const BETA = [
  N / 2 -
    (2 * N2) / 3 +
    (37 * N3) / 96 -
    N4 / 360 -
    (81 * N5) / 512 +
    (96199 * N6) / 604800,
  N2 / 48 +
    N3 / 15 -
    (437 * N4) / 1440 +
    (46 * N5) / 105 -
    (1118711 * N6) / 3870720,
  (17 * N3) / 480 - (37 * N4) / 840 - (209 * N5) / 4480 + (5569 * N6) / 90720,
  (4397 * N4) / 161280 - (11 * N5) / 504 - (830251 * N6) / 7257600,
  (4583 * N5) / 161280 - (108847 * N6) / 3991680,
  (20648693 * N6) / 638668800,
];

/** Longitude in [-180, 180). */
const wrap = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;

/**
 * Zone and hemisphere of a WGS84 UTM EPSG code (326xx north, 327xx south).
 * @param {number | string} epsg
 * @returns {{ zone: number, south: boolean } | null}
 */
export function utmFromEpsg(epsg) {
  const code = Number(epsg);
  if (!Number.isInteger(code)) return null;
  const zone = code % 100;
  const base = code - zone;
  if (zone < 1 || zone > 60 || (base !== 32600 && base !== 32700)) return null;
  return { zone, south: base === 32700 };
}

/** Central meridian of a zone, degrees. */
export const centralMeridian = (zone) => 6 * zone - 183;

/** Tangent of the conformal latitude from the tangent of the geodetic one. */
function conformalFromTan(tau) {
  const root = Math.hypot(1, tau);
  const sigma = Math.sinh(E * Math.atanh((E * tau) / root));
  return tau * Math.hypot(1, sigma) - sigma * root;
}

/**
 * Tangent of the conformal latitude of a latitude in degrees; the part of
 * the forward projection that depends on latitude alone.
 * @param {number} lat
 * @returns {number}
 */
export function conformalTan(lat) {
  return conformalFromTan(Math.tan(lat * DEG));
}

/**
 * Forward projection from precomputed parts: `tauP` from `conformalTan`,
 * and the sine and cosine of the longitude from the central meridian.
 * Writes easting and northing (metres) into `out`.
 * @param {number} tauP
 * @param {number} sinLam
 * @param {number} cosLam
 * @param {boolean} south
 * @param {Float64Array | number[]} out
 */
export function projectParts(tauP, sinLam, cosLam, south, out) {
  const xiP = Math.atan2(tauP, cosLam);
  const etaP = Math.asinh(sinLam / Math.hypot(tauP, cosLam));
  const s1 = Math.sin(2 * xiP);
  const c1 = Math.cos(2 * xiP);
  const ex = Math.exp(2 * etaP);
  const sh1 = (ex - 1 / ex) / 2;
  const ch1 = (ex + 1 / ex) / 2;
  let s = s1;
  let c = c1;
  let sh = sh1;
  let ch = ch1;
  let xi = xiP;
  let eta = etaP;
  for (let j = 0; j < 6; j++) {
    xi += ALPHA[j] * s * ch;
    eta += ALPHA[j] * c * sh;
    const s2 = s * c1 + c * s1;
    c = c * c1 - s * s1;
    s = s2;
    const sh2 = sh * ch1 + ch * sh1;
    ch = ch * ch1 + sh * sh1;
    sh = sh2;
  }
  out[0] = FALSE_EASTING + K0A * eta;
  out[1] = (south ? FALSE_NORTHING_SOUTH : 0) + K0A * xi;
}

/**
 * Longitude/latitude (degrees) to UTM easting/northing (metres).
 * @param {number} lon
 * @param {number} lat
 * @param {{ zone: number, south: boolean }} utm
 * @returns {[number, number]}
 */
export function lonLatToUtm(lon, lat, { zone, south }) {
  const lam = wrap(lon - centralMeridian(zone)) * DEG;
  const out = [0, 0];
  projectParts(conformalTan(lat), Math.sin(lam), Math.cos(lam), south, out);
  return out;
}

/**
 * UTM easting/northing (metres) to longitude/latitude (degrees).
 * @param {number} x
 * @param {number} y
 * @param {{ zone: number, south: boolean }} utm
 * @returns {[number, number]}
 */
export function utmToLonLat(x, y, { zone, south }) {
  const xi = (y - (south ? FALSE_NORTHING_SOUTH : 0)) / K0A;
  const eta = (x - FALSE_EASTING) / K0A;
  const s1 = Math.sin(2 * xi);
  const c1 = Math.cos(2 * xi);
  const ex = Math.exp(2 * eta);
  const sh1 = (ex - 1 / ex) / 2;
  const ch1 = (ex + 1 / ex) / 2;
  let s = s1;
  let c = c1;
  let sh = sh1;
  let ch = ch1;
  let xiP = xi;
  let etaP = eta;
  for (let j = 0; j < 6; j++) {
    xiP -= BETA[j] * s * ch;
    etaP -= BETA[j] * c * sh;
    const s2 = s * c1 + c * s1;
    c = c * c1 - s * s1;
    s = s2;
    const sh2 = sh * ch1 + ch * sh1;
    ch = ch * ch1 + sh * sh1;
    sh = sh2;
  }
  const sinhEta = Math.sinh(etaP);
  const cosXi = Math.cos(xiP);
  const tauP = Math.sin(xiP) / Math.hypot(sinhEta, cosXi);
  // Newton's method for the geodetic tangent from the conformal one.
  let tau = tauP / E2M;
  for (let i = 0; i < 5; i++) {
    const tauPi = conformalFromTan(tau);
    const step =
      (((tauP - tauPi) / Math.hypot(1, tauPi)) * (1 + E2M * tau * tau)) /
      (E2M * Math.hypot(1, tau));
    tau += step;
    if (Math.abs(step) < 1e-14 * Math.max(1, Math.abs(tau))) break;
  }
  const lam = Math.atan2(sinhEta, cosXi) / DEG;
  return [wrap(centralMeridian(zone) + lam), Math.atan(tau) / DEG];
}
