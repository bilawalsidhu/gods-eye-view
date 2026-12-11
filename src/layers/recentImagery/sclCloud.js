/**
 * Cloud over a box from Sentinel-2's scene classification (SCL) file: the
 * box is sampled on a lon/lat grid, each point projected onto the scene's
 * UTM grid and read there. On a day with several scenes, the first scene
 * with a class at a point decides it, so overlapping scenes count once.
 * Pure: the COG worker opens and reads the files.
 */
import { boxSideKm } from './model.js';
import { lonLatToUtm, utmFromEpsg } from './utm.js';

/** Cloud shadow (3), cloud medium and high probability (8, 9), thin cirrus (10). */
export const SCL_CLOUD_CLASSES = Object.freeze([3, 8, 9, 10]);
export const SCL_SNOW = 11;
export const SCL_NODATA = 0;
export const MAX_SAMPLES_PER_SIDE = 128;
/** The finest level read is the one where the box needs at most this many blocks. */
export const MAX_SCL_BLOCKS = 4;

const CLOUD = new Uint8Array(256);
for (const value of SCL_CLOUD_CLASSES) CLOUD[value] = 1;

const wrap = (lon) => ((((lon + 180) % 360) + 360) % 360) - 180;

/**
 * Cell centres of a grid over a degrees box, about `cellM` apart and at most
 * MAX_SAMPLES_PER_SIDE a side. A box with west > east crosses 180°.
 * @param {{ west: number, south: number, east: number, north: number }} box
 * @param {{ cellM?: number }} [options]
 * @returns {{ lons: Float64Array, lats: Float64Array, count: number, cols: number, rows: number }} row by row from the north-west
 */
export function samplePoints(box, { cellM = 20 } = {}) {
  const { width, height } = boxSideKm(box);
  const side = (km) =>
    Math.min(
      MAX_SAMPLES_PER_SIDE,
      Math.max(1, Math.ceil(((Number.isFinite(km) ? km : 0) * 1000) / cellM)),
    );
  const nx = side(width);
  const ny = side(height);
  const span =
    box.west <= box.east ? box.east - box.west : box.east - box.west + 360;
  const count = nx * ny;
  const lons = new Float64Array(count);
  const lats = new Float64Array(count);
  for (let j = 0; j < ny; j++) {
    const lat = box.north - ((j + 0.5) * (box.north - box.south)) / ny;
    for (let i = 0; i < nx; i++) {
      lons[j * nx + i] = wrap(box.west + ((i + 0.5) * span) / nx);
      lats[j * nx + i] = lat;
    }
  }
  return { lons, lats, count, cols: nx, rows: ny };
}

/**
 * The points in a scene's UTM metres, or null for a projection that is not
 * WGS84 UTM.
 * @param {{ lons: Float64Array, lats: Float64Array, count: number }} points
 * @param {number | string} epsg
 * @returns {{ xs: Float64Array, ys: Float64Array } | null}
 */
export function projectSamples(points, epsg) {
  const utm = utmFromEpsg(epsg);
  if (!utm) return null;
  const xs = new Float64Array(points.count);
  const ys = new Float64Array(points.count);
  for (let p = 0; p < points.count; p++) {
    const [x, y] = lonLatToUtm(points.lons[p], points.lats[p], utm);
    xs[p] = x;
    ys[p] = y;
  }
  return { xs, ys };
}

const colOf = (x, origin, pixelSize) => Math.floor((x - origin[0]) / pixelSize);
const rowOf = (y, origin, pixelSize) => Math.floor((origin[1] - y) / pixelSize);

/** The window of a level around the points on its raster, or null. */
function windowAt(level, { xs, ys }) {
  const { pixelSize, origin, width, height } = level;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let p = 0; p < xs.length; p++) {
    const col = colOf(xs[p], origin, pixelSize);
    const row = rowOf(ys[p], origin, pixelSize);
    if (!(col >= 0 && col < width && row >= 0 && row < height)) continue;
    if (col < x0) x0 = col;
    if (col > x1) x1 = col;
    if (row < y0) y0 = row;
    if (row > y1) y1 = row;
  }
  return x1 < 0 ? null : [x0, y0, x1 + 1, y1 + 1];
}

function blocksIn(level, [x0, y0, x1, y1]) {
  const tw = level.image?.getTileWidth?.() ?? level.width;
  const th = level.image?.getTileHeight?.() ?? level.height;
  return (
    (Math.ceil(x1 / tw) - Math.floor(x0 / tw)) *
    (Math.ceil(y1 / th) - Math.floor(y0 / th))
  );
}

/**
 * The finest level at which the points need at most MAX_SCL_BLOCKS blocks
 * (else the coarsest), with their window on it.
 * @param {Array<{ pixelSize: number, width: number, height: number, origin: number[], image?: object }>} levels
 * @param {{ xs: Float64Array, ys: Float64Array }} xy
 * @returns {{ overview: number, window: number[] } | null} null when no point falls on the raster
 */
export function sclLevel(levels, xy) {
  let last = null;
  for (let overview = 0; overview < levels.length; overview++) {
    const window = windowAt(levels[overview], xy);
    if (!window) continue;
    last = { overview, window };
    if (blocksIn(levels[overview], window) <= MAX_SCL_BLOCKS) return last;
  }
  return last;
}

/**
 * Marks each undecided point that falls on this scene's window with its
 * class there; a no-data class leaves the point to the next scene.
 * @param {{ count: number }} points
 * @param {{ xs: Float64Array, ys: Float64Array }} xy the points in this scene's UTM
 * @param {{ window: number[], pixelSize: number, origin: number[], values: ArrayLike<number>, width: number }} scene
 * @param {Uint8Array} decided one class per point, 0 while undecided
 */
export function countAt(points, xy, scene, decided) {
  const { window, pixelSize, origin, values, width } = scene;
  const [x0, y0, x1, y1] = window;
  for (let p = 0; p < points.count; p++) {
    if (decided[p] !== SCL_NODATA) continue;
    const col = colOf(xy.xs[p], origin, pixelSize);
    const row = rowOf(xy.ys[p], origin, pixelSize);
    if (col < x0 || col >= x1 || row < y0 || row >= y1) continue;
    decided[p] = values[(row - y0) * width + (col - x0)];
  }
}

/**
 * The cloud and snow shares of the decided points, in percent of the
 * points with a class; null shares when none has one.
 * @param {Uint8Array} decided
 * @returns {{ cloudPct: number | null, snowPct: number | null, validPx: number }}
 */
export function cloudShare(decided) {
  let valid = 0;
  let cloud = 0;
  let snow = 0;
  for (const value of decided) {
    if (value === SCL_NODATA) continue;
    valid += 1;
    cloud += CLOUD[value];
    if (value === SCL_SNOW) snow += 1;
  }
  if (!valid) return { cloudPct: null, snowPct: null, validPx: 0 };
  return {
    cloudPct: (cloud / valid) * 100,
    snowPct: (snow / valid) * 100,
    validPx: valid,
  };
}

/**
 * The decided points as a grid of cloud cells, row by row from the
 * north-west: 1 where the class counts toward the cloud figure.
 * @param {Uint8Array} decided one class per point
 * @param {number} cols
 * @param {number} rows
 * @returns {{ cols: number, rows: number, cloud: Uint8Array }}
 */
export function cloudMask(decided, cols, rows) {
  const cloud = new Uint8Array(decided.length);
  for (let p = 0; p < decided.length; p++) cloud[p] = CLOUD[decided[p]];
  return { cols, rows, cloud };
}
