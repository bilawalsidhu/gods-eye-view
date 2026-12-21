// Bundled EGM96 geoid-undulation lookup.
//
// h = H + N: the globe (Cesium ellipsoid) needs ELLIPSOIDAL height (h);
// most real-world elevation sources (barometric altitude, MSL survey data,
// Caltrans/TfL camera priors) give ORTHOMETRIC height (H, "height above mean
// sea level"). N is the local geoid undulation — the gap between the WGS84
// ellipsoid and the geoid (~mean sea level) surface, ranging roughly
// -106..+85 m worldwide.
//
// The NGA EGM96 15' grid ships as `local_data/egm96/egm96_15.bin`: the bytes
// `egm96-universal` decodes from the base64 text its script carries, written
// once by `scripts/build-egm96-grid.mjs`. Loaded as a file, the page keeps only
// those 2 MB, not the base64 text as well (once as script source, once as a
// string). The first `ensureGeoidReady()` loads it, as it imported the package.
//
// `meanSeaLevel` below is egm96-universal's own lookup, step for step, so it
// answers bit for bit as the package does: N in metres relative to the WGS84
// ellipsoid, bilinear between the four nodes around the point, with its
// longitude wrap and its errors (an out-of-grid read throws the DataView's
// RangeError, as the package's does).

import { loadBundledBytes } from './bundledJson.js';

const GRID_URL = new URL('./local_data/egm96/egm96_15.bin', import.meta.url);

/** @type {DataView|null} The grid: big-endian int16 centimetres, row-major. */
let grid = null;
let readyPromise = null;

const NUM_ROWS = 721;
const NUM_COLS = 1440;

const degreesToRadians = (degrees) => {
  return degrees * (Math.PI / 180);
};

const normalizeRadians = (rads, center = 0) => {
  return (
    rads - 2 * Math.PI * Math.floor((rads + Math.PI - center) / (2 * Math.PI))
  );
};

const INTERVAL = degreesToRadians(15 / 60);

const getValue = (row, col) => {
  const k = row * NUM_COLS + col;
  return grid.getInt16(k * 2, false) / 100;
};

const linearInterpolation = (a, b, prop) => {
  return a + (b - a) * prop;
};

const bilinearInterpolation = (
  topLeft,
  bottomLeft,
  bottomRight,
  topRight,
  x,
  y,
) => {
  const top = linearInterpolation(topLeft, topRight, x);
  const bottom = linearInterpolation(bottomLeft, bottomRight, x);
  return linearInterpolation(top, bottom, y);
};

/** egm96-universal's `meanSeaLevel`, over the loaded grid. */
function meanSeaLevel(latitude, longitude) {
  const lat = normalizeRadians(degreesToRadians(latitude));
  if (lat > Math.PI || lat < -Math.PI) {
    throw new Error('Invalid latitude');
  }
  const lon = normalizeRadians(degreesToRadians(longitude));

  let topRow = Math.floor((Math.PI / 2 - lat) / INTERVAL);
  topRow = topRow === NUM_ROWS - 1 ? topRow - 1 : topRow;
  const bottomRow = topRow + 1;

  const leftCol = Math.floor(normalizeRadians(lon, Math.PI) / INTERVAL);
  const rightCol = (leftCol + 1) % NUM_COLS;

  const topLeft = getValue(topRow, leftCol);
  const bottomLeft = getValue(bottomRow, leftCol);
  const bottomRight = getValue(bottomRow, rightCol);
  const topRight = getValue(topRow, rightCol);

  const lonLeft = normalizeRadians(leftCol * INTERVAL);
  const latTop = Math.PI / 2 - topRow * INTERVAL;

  const leftProp = (lon - lonLeft) / INTERVAL;
  const topProp = (latTop - lat) / INTERVAL;

  return bilinearInterpolation(
    topLeft,
    bottomLeft,
    bottomRight,
    topRight,
    leftProp,
    topProp,
  );
}

/**
 * Loads the EGM96 grid (2 MB, kept out of the main bundle). Safe to call many
 * times; the load only happens once and subsequent calls resolve immediately
 * from the cached promise.
 * @returns {Promise<void>}
 */
export async function ensureGeoidReady() {
  if (!readyPromise) {
    readyPromise = loadBundledBytes(GRID_URL).then((bytes) => {
      grid = bytes;
    });
  }
  return readyPromise;
}

/**
 * Geoid undulation N at a given point, in metres, relative to the WGS84
 * ellipsoid (positive = geoid above ellipsoid). Throws if
 * `ensureGeoidReady()` has not resolved yet.
 * @param {number} latDeg
 * @param {number} lonDeg
 * @returns {number}
 */
export function geoidHeight(latDeg, lonDeg) {
  if (!grid) {
    throw new Error(
      'geoid.js: geoidHeight() called before ensureGeoidReady() resolved — ' +
        'await ensureGeoidReady() first.',
    );
  }
  return meanSeaLevel(latDeg, lonDeg);
}

/**
 * Converts an orthometric (mean-sea-level) height to an ellipsoidal
 * (WGS84 globe-relative) height: h = H + N.
 * @param {number} hMslM - orthometric height in metres (height above MSL)
 * @param {number} latDeg
 * @param {number} lonDeg
 * @returns {number} ellipsoidal height in metres
 */
export function orthometricToEllipsoidal(hMslM, latDeg, lonDeg) {
  return hMslM + geoidHeight(latDeg, lonDeg);
}

/**
 * READOUT-ONLY inverse of {@link orthometricToEllipsoidal}: H = h - N.
 *
 * Cesium reports camera and entity heights against the WGS84 ELLIPSOID, but a
 * viewer reads "ALT" as height above mean sea level — so over San Francisco
 * (N ≈ -32 m) a camera sitting 17 m above the SFO deck reports a startling
 * -15 m until the undulation is taken back out.
 *
 * Takes N as an argument instead of calling {@link geoidHeight} itself, so it
 * stays a pure function a display surface can call every tick against a cached
 * cell, and so it degrades safely: a non-finite N (grid still loading, or the
 * lazy import failed) returns the UNCORRECTED height rather than NaN — a
 * readout that is ~30 m off for a beat beats a readout that blanks.
 *
 * This converts the DATUM of a height that is ALREADY ellipsoidal. It must
 * never be applied to a barometric/aviation altitude: those are MSL-referenced
 * already, and subtracting N there would introduce the very error it removes
 * here, sign-flipped.
 *
 * @param {number} hEllipsoidalM - height above the WGS84 ellipsoid, in metres
 * @param {number|null|undefined} geoidUndulationM - N at that point, in metres
 * @returns {number} height above MSL in metres, or the input when N is unknown
 */
export function ellipsoidalToMslDisplayM(hEllipsoidalM, geoidUndulationM) {
  if (!Number.isFinite(hEllipsoidalM)) return hEllipsoidalM;
  if (!Number.isFinite(geoidUndulationM)) return hEllipsoidalM;
  return hEllipsoidalM - geoidUndulationM;
}
