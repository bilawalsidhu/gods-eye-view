// Bundled EGM96 geoid-undulation lookup.
//
// h = H + N: the globe (Cesium ellipsoid) needs ELLIPSOIDAL height (h);
// most real-world elevation sources (barometric altitude, MSL survey data,
// Caltrans/TfL camera priors) give ORTHOMETRIC height (H, "height above mean
// sea level"). N is the local geoid undulation — the gap between the WGS84
// ellipsoid and the geoid (~mean sea level) surface, ranging roughly
// -106..+85 m worldwide.
//
// The NGA EGM96 15' grid ships as `local_data/egm96/egm96_15.grid`, written
// once by `scripts/build-egm96-grid.mjs` from `egm96-universal`'s grid: each
// node stored as what is left after predicting it from its neighbours, then
// gzipped (0.5 MB, since hosts send an `octet-stream` uncompressed). Not
// named `.gz`: static servers (Vite's sirv among them) mark a `.gz` file
// `Content-Encoding: gzip`, so fetch would gunzip it before
// `decodeGeoidGrid` could.
// `decodeGeoidGrid` turns it back into the exact bytes the package decodes
// from the base64 text its script carries. Loaded as a file, the page keeps
// only those 2 MB, not the base64 text as well (once as script source, once as
// a string). The first `ensureGeoidReady()` loads it, as it imported the
// package.
//
// `meanSeaLevel` below is egm96-universal's own lookup, step for step, so it
// answers bit for bit as the package does: N in metres relative to the WGS84
// ellipsoid, bilinear between the four nodes around the point, with its
// longitude wrap and its errors (an out-of-grid read throws the DataView's
// RangeError, as the package's does).

import { loadBundledBytes } from './bundledJson.js';

const GRID_URL = new URL('./local_data/egm96/egm96_15.grid', import.meta.url);

/** @type {DataView|null} The grid: big-endian int16 centimetres, row-major. */
let grid = null;
let readyPromise = null;

const NUM_ROWS = 721;
const NUM_COLS = 1440;
const NUM_NODES = NUM_ROWS * NUM_COLS;

/**
 * The grid's bytes from the shipped file: gunzipped, then the prediction
 * `scripts/build-egm96-grid.mjs` describes undone, into big-endian int16
 * centimetres, row-major, exactly as `egm96-universal` decodes them. Rejects,
 * rather than giving back wrong bytes, when the file is not that grid (say a
 * page served in its place).
 * @param {ArrayBufferView} file - The shipped file's bytes.
 * @returns {Promise<DataView>}
 */
export async function decodeGeoidGrid(file) {
  const gz = new Uint8Array(file.buffer, file.byteOffset, file.byteLength);
  if (gz.length < 2 || gz[0] !== 0x1f || gz[1] !== 0x8b) {
    throw new Error(
      `geoid.js: the EGM96 grid file is not gzip (${gz.length} bytes)`,
    );
  }
  // Gunzipped straight into the grid's size: a longer file is refused as
  // soon as it passes that, a shorter one once it ends.
  const planes = new Uint8Array(NUM_NODES * 2);
  let length = 0;
  let tooLong = false;
  if (typeof DecompressionStream !== 'function') {
    throw new Error(
      'geoid.js: this runtime has no DecompressionStream to gunzip the EGM96 grid',
    );
  }
  const gunzip = new DecompressionStream('gzip');
  const writer = gunzip.writable.getWriter();
  // A file that does not gunzip fails the read below; these settle with it.
  writer.write(gz).catch(() => {});
  writer.close().catch(() => {});
  const reader = gunzip.readable.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.length > planes.length) {
        tooLong = true;
        reader.cancel().catch(() => {});
        break;
      }
      planes.set(value, length);
      length += value.length;
    }
  } catch (error) {
    throw new Error(`geoid.js: the EGM96 grid file did not gunzip`, {
      cause: error,
    });
  }
  if (tooLong) {
    throw new Error(
      `geoid.js: the EGM96 grid is more than ${planes.length} bytes, expected ${planes.length}`,
    );
  }
  if (length !== planes.length) {
    throw new Error(
      `geoid.js: the EGM96 grid is ${length} bytes, expected ${planes.length}`,
    );
  }
  // Zigzag back, and down each column add the row above.
  const d = new Int16Array(NUM_NODES);
  for (let i = 0; i < NUM_NODES; i++) {
    const z = (planes[i] << 8) | planes[NUM_NODES + i];
    d[i] = (z >>> 1) ^ -(z & 1);
    if (i >= NUM_COLS) d[i] += d[i - NUM_COLS];
  }
  // Along each row, the second difference back to values, written big-endian.
  const out = new DataView(new ArrayBuffer(NUM_NODES * 2));
  for (let row = 0; row < NUM_ROWS; row++) {
    const at = row * NUM_COLS;
    let previous = d[at];
    let step = 0;
    out.setInt16(at * 2, previous, false);
    for (let col = 1; col < NUM_COLS; col++) {
      step = ((step + d[at + col]) << 16) >> 16;
      previous = ((previous + step) << 16) >> 16;
      out.setInt16((at + col) * 2, previous, false);
    }
  }
  return out;
}

const degreesToRadians = (degrees) => {
  return degrees * (Math.PI / 180);
};

const INTERVAL = degreesToRadians(15 / 60);

/**
 * egm96-universal's `meanSeaLevel`, over the loaded grid: its helpers
 * (`degreesToRadians`, `normalizeRadians`, `getValue`, the linear and
 * bilinear interpolations) written out in place, the same operations in the
 * same order. In Maglev each number passed to one of them or returned, as
 * they are not inlined, was boxed into a new heap number.
 */
function meanSeaLevel(latitude, longitude) {
  // normalizeRadians(degreesToRadians(latitude)), about 0.
  const latRadians = latitude * (Math.PI / 180);
  const lat =
    latRadians -
    2 * Math.PI * Math.floor((latRadians + Math.PI - 0) / (2 * Math.PI));
  if (lat > Math.PI || lat < -Math.PI) {
    throw new Error('Invalid latitude');
  }
  // normalizeRadians(degreesToRadians(longitude)), about 0.
  const lonRadians = longitude * (Math.PI / 180);
  const lon =
    lonRadians -
    2 * Math.PI * Math.floor((lonRadians + Math.PI - 0) / (2 * Math.PI));

  let topRow = Math.floor((Math.PI / 2 - lat) / INTERVAL);
  topRow = topRow === NUM_ROWS - 1 ? topRow - 1 : topRow;
  const bottomRow = topRow + 1;

  // normalizeRadians(lon, Math.PI).
  const lonAboutPi =
    lon - 2 * Math.PI * Math.floor((lon + Math.PI - Math.PI) / (2 * Math.PI));
  const leftCol = Math.floor(lonAboutPi / INTERVAL);
  const rightCol = (leftCol + 1) % NUM_COLS;

  // getValue(row, col): the node's centimetres, in metres.
  const topLeft = grid.getInt16((topRow * NUM_COLS + leftCol) * 2, false) / 100;
  const bottomLeft =
    grid.getInt16((bottomRow * NUM_COLS + leftCol) * 2, false) / 100;
  const bottomRight =
    grid.getInt16((bottomRow * NUM_COLS + rightCol) * 2, false) / 100;
  const topRight =
    grid.getInt16((topRow * NUM_COLS + rightCol) * 2, false) / 100;

  // normalizeRadians(leftCol * INTERVAL), about 0.
  const lonLeftRadians = leftCol * INTERVAL;
  const lonLeft =
    lonLeftRadians -
    2 * Math.PI * Math.floor((lonLeftRadians + Math.PI - 0) / (2 * Math.PI));
  const latTop = Math.PI / 2 - topRow * INTERVAL;

  const leftProp = (lon - lonLeft) / INTERVAL;
  const topProp = (latTop - lat) / INTERVAL;

  // bilinearInterpolation: along the top and bottom rows, then between them.
  const top = topLeft + (topRight - topLeft) * leftProp;
  const bottom = bottomLeft + (bottomRight - bottomLeft) * leftProp;
  return top + (bottom - top) * topProp;
}

/**
 * Loads the EGM96 grid (0.5 MB file, 2 MB once decoded; kept out of the main
 * bundle). Safe to call many times; the load only happens once and subsequent
 * calls resolve immediately from the cached promise. Rejects, leaving
 * `geoidHeight` unusable, when the file is not the grid (see
 * {@link decodeGeoidGrid}).
 * @returns {Promise<void>}
 */
export async function ensureGeoidReady() {
  if (!readyPromise) {
    readyPromise = loadBundledBytes(GRID_URL)
      .then(decodeGeoidGrid)
      .then((bytes) => {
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
