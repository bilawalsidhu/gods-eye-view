/**
 * Sentinel-2 scenes (UTM rasters) mosaicked into Web Mercator XYZ tiles.
 * Pure: reading is injected through `readWindow`.
 */

import {
  centralMeridian,
  conformalTan,
  projectParts,
  utmFromEpsg,
} from './utm.js';

const DEG = Math.PI / 180;
const EARTH_CIRCUMFERENCE = 2 * Math.PI * 6378137;

/**
 * Band-to-RGBA functions by name: `(bands, k, rgba, o) => boolean` paints
 * source sample `k` at `rgba[o..o+3]` and returns false for nodata.
 */
const RENDERS = {
  /** True colour image: bands are R, G, B; nodata where all three are 0. */
  tci(bands, k, rgba, o) {
    const r = bands[0][k];
    const g = bands[1][k];
    const b = bands[2][k];
    if (!r && !g && !b) return false;
    rgba[o] = r;
    rgba[o + 1] = g;
    rgba[o + 2] = b;
    rgba[o + 3] = 255;
    return true;
  },
};

/** Latitude (degrees) at a fractional tile row. */
function latOfRow(row, z) {
  return Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / 2 ** z))) / DEG;
}

/**
 * Bounds of a Web Mercator XYZ tile (y=0 at the north), degrees.
 * @param {{ x: number, y: number, z: number }} tile
 * @returns {{ west: number, south: number, east: number, north: number }}
 */
export function tileBounds({ x, y, z }) {
  const n = 2 ** z;
  return {
    west: (x / n) * 360 - 180,
    south: latOfRow(y + 1, z),
    east: ((x + 1) / n) * 360 - 180,
    north: latOfRow(y, z),
  };
}

/** Lon/lat bounds of a ring. */
function ringBounds(ring) {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const [lon, lat] of ring) {
    if (lon < west) west = lon;
    if (lon > east) east = lon;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
  }
  return { west, south, east, north };
}

/** Whether segment a-b meets the box (Liang-Barsky clipping). */
function segmentMeetsBox(ax, ay, bx, by, box) {
  let t0 = 0;
  let t1 = 1;
  const clip = (p, q) => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  const dx = bx - ax;
  const dy = by - ay;
  return (
    clip(-dx, ax - box.west) &&
    clip(dx, box.east - ax) &&
    clip(-dy, ay - box.south) &&
    clip(dy, box.north - ay)
  );
}

/** Even-odd point-in-ring test. */
function pointInRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (
      yi > lat !== yj > lat &&
      lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi
    )
      inside = !inside;
  }
  return inside;
}

/** Whether a ring overlaps a lon/lat box. */
function ringMeetsBox(ring, box) {
  const b = ringBounds(ring);
  if (
    b.west > box.east ||
    b.east < box.west ||
    b.south > box.north ||
    b.north < box.south
  )
    return false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++)
    if (segmentMeetsBox(ring[j][0], ring[j][1], ring[i][0], ring[i][1], box))
      return true;
  return pointInRing(
    (box.west + box.east) / 2,
    (box.south + box.north) / 2,
    ring,
  );
}

/** Every usable footprint ring of a scene. */
function ringsOf(scene) {
  const rings = Array.isArray(scene.footprints)
    ? scene.footprints
    : [scene.footprint];
  return rings.filter((ring) => Array.isArray(ring) && ring.length >= 3);
}

/**
 * Which halves of a box the scenes' footprints reach. Footprints are already
 * split at the antimeridian, so each half is a plain rectangle.
 * @param {object[]} scenes granules with `footprints` (or `footprint`)
 * @param {object[]} halves non-crossing lon/lat boxes
 * @returns {{ presentBoxes: object[], emptyBoxes: object[] }}
 */
export function presenceByHalf(scenes, halves) {
  const reached = (half) =>
    scenes.some((scene) => ringsOf(scene).some((r) => ringMeetsBox(r, half)));
  return {
    presentBoxes: halves.filter(reached),
    emptyBoxes: halves.filter((half) => !reached(half)),
  };
}

/**
 * Makes near-black pixels transparent, in place. A preview of a partial tile
 * is black where the scene has no data; R+G+B <= 12 leaves room for JPEG
 * noise there, so a newer preview does not paint black over an older one.
 * @param {Uint8ClampedArray} rgba
 * @returns {Uint8ClampedArray} the same array
 */
export function clearNoData(rgba) {
  for (let i = 0; i < rgba.length; i += 4)
    if (rgba[i] + rgba[i + 1] + rgba[i + 2] <= 12) rgba[i + 3] = 0;
  return rgba;
}

/**
 * Where each scene's preview image goes in a `size` px square covering `box`
 * (plate carrée), oldest first so the newest is drawn last. A scene without
 * a bbox or a preview is left out. A preview covers the scene's whole MGRS
 * tile in UTM; placing it by its lon/lat bbox is an approximation that is
 * fine at thumbnail size.
 * @param {object} box lon/lat box; west > east crosses the dateline
 * @param {object[]} scenes granules with `bbox`, `timeStart`, `assets.thumbnail`
 * @param {number} size
 * @returns {{ scene: object, url: string, x: number, y: number,
 *   width: number, height: number }[]}
 */
export function previewPlacements(box, scenes, size) {
  const crossing = box.west > box.east;
  const east = crossing ? box.east + 360 : box.east;
  const spanX = east - box.west;
  const spanY = box.north - box.south;
  const lonOf = (lon) =>
    crossing && lon < box.west && box.west - lon > 180 ? lon + 360 : lon;
  return scenes
    .filter(
      (scene) =>
        typeof scene?.assets?.thumbnail === 'string' &&
        Array.isArray(scene.bbox) &&
        scene.bbox.slice(0, 4).every(Number.isFinite),
    )
    .sort((a, b) => Date.parse(a.timeStart) - Date.parse(b.timeStart))
    .map((scene) => {
      const [w, s, e, n] = scene.bbox;
      const west = lonOf(w);
      const eastEdge = lonOf(e) < west ? lonOf(e) + 360 : lonOf(e);
      return {
        scene,
        url: scene.assets.thumbnail,
        x: ((west - box.west) / spanX) * size,
        y: ((box.north - n) / spanY) * size,
        width: ((eastEdge - west) / spanX) * size,
        height: ((n - s) / spanY) * size,
      };
    });
}

/**
 * Index of the coarsest level whose pixel size is at most `groundPixel`
 * metres; the finest level when none is.
 * @param {{ pixelSize: number }[]} levels
 * @param {number} groundPixel
 * @returns {number}
 */
export function overviewFor(levels, groundPixel) {
  let best = -1;
  let finest = 0;
  levels.forEach(({ pixelSize }, i) => {
    if (pixelSize < levels[finest].pixelSize) finest = i;
    if (
      pixelSize <= groundPixel &&
      (best < 0 || pixelSize > levels[best].pixelSize)
    )
      best = i;
  });
  return best < 0 ? finest : best;
}

/** First and last index of a monotonic array whose values lie in [lo, hi]. */
function indexRange(values, lo, hi) {
  let first = -1;
  let last = -1;
  for (let i = 0; i < values.length; i++)
    if (values[i] >= lo && values[i] <= hi) {
      if (first < 0) first = i;
      last = i;
    }
  return [first, last];
}

/**
 * One overview level of a scene, in the scene's UTM metres.
 * @typedef {object} SceneLevel
 * @property {number} pixelSize  metres per pixel (square pixels)
 * @property {number} width  pixels
 * @property {number} height  pixels
 * @property {[number, number]} origin  UTM x, y of the top-left corner
 */

/**
 * A scene to draw; other granule fields are ignored.
 * @typedef {object} Scene
 * @property {number} epsg  WGS84 UTM code (326xx or 327xx)
 * @property {Array<Array<[number, number]>>} footprints  every outer ring as
 *   [lon, lat] pairs; no ring crosses 180°: a scene there has a ring on each
 *   side. Falls back to `footprint` (one ring) when absent.
 * @property {SceneLevel[]} levels  finest first
 * @property {*} image  opaque handle, only passed back to `readWindow`
 */

/**
 * Draws one Web Mercator tile from scenes listed newest first: each output
 * pixel centre is mapped to the nearest source pixel of the first scene with
 * data there.
 *
 * `readWindow(scene, { overview, window: [x0, y0, x1, y1], width, height,
 * signal })` reads level `overview` pixels x0..x1-1, y0..y1-1 at native
 * resolution and resolves `{ bands, width, height }`, one row-major array per
 * band; a scene whose result is not the window's size is skipped. `render`
 * is a name (`'tci'`) or a function `(bands, k, rgba, o) => boolean` that
 * paints sample `k` at `rgba[o]` and returns false for nodata.
 *
 * `openScene(scene, signal)`, when given, resolves the full Scene of a listed
 * one (its footprints are read first) or null to skip it; it is called only
 * for a scene that meets the tile while pixels are still empty.
 * @param {object} options
 * @param {{ x: number, y: number, z: number }} options.tile
 * @param {Scene[]} options.scenes
 * @param {number} [options.size]
 * @param {Function} options.readWindow
 * @param {Function} [options.openScene]
 * @param {string | Function} [options.render]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{ rgba: Uint8ClampedArray, drawn: boolean }>}
 */
export async function renderTile({
  tile,
  scenes,
  size = 256,
  readWindow,
  openScene,
  render = 'tci',
  signal,
}) {
  signal?.throwIfAborted();
  const paint = typeof render === 'function' ? render : RENDERS[render];
  if (!paint) throw new Error(`Unknown render: ${render}`);
  const count = size * size;
  const rgba = new Uint8ClampedArray(count * 4);
  const filled = new Uint8Array(count);
  let empty = count;

  const box = tileBounds(tile);
  const stepLon = (box.east - box.west) / size;
  const stepLat = (box.north - box.south) / size;
  const lons = new Float64Array(size);
  const lats = new Float64Array(size);
  const tauPs = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    lons[i] = box.west + (i + 0.5) * stepLon;
    lats[i] = latOfRow(tile.y + (i + 0.5) / size, tile.z);
    tauPs[i] = conformalTan(lats[i]);
  }
  const groundPixel =
    (EARTH_CIRCUMFERENCE * Math.cos(latOfRow(tile.y + 0.5, tile.z) * DEG)) /
    (size * 2 ** tile.z);

  const sinLam = new Float64Array(size);
  const cosLam = new Float64Array(size);
  const seen = new Int32Array(count);
  const pixels = new Int32Array(count);
  const cols = new Int32Array(count);
  const rows = new Int32Array(count);
  const xy = new Float64Array(2);

  for (let s = 0; s < scenes.length && empty > 0; s++) {
    const listed = scenes[s];
    if (!listed) continue;
    const rings = ringsOf(listed).filter((ring) => ringMeetsBox(ring, box));
    if (!rings.length) continue;
    const scene = openScene ? await openScene(listed, signal) : listed;
    signal?.throwIfAborted();
    const utm = utmFromEpsg(scene?.epsg);
    const levels = scene?.levels;
    if (!utm || !Array.isArray(levels) || !levels.length) continue;
    const overview = overviewFor(levels, groundPixel);
    const { pixelSize, width, height, origin } = levels[overview];
    const lam0 = centralMeridian(utm.zone);
    for (let i = 0; i < size; i++) {
      // Sine and cosine need no wrap across 180°.
      const lam = (lons[i] - lam0) * DEG;
      sinLam[i] = Math.sin(lam);
      cosLam[i] = Math.cos(lam);
    }

    // Source pixel of every still-empty output pixel near a ring.
    const mark = s + 1;
    let n = 0;
    let minCol = Infinity;
    let minRow = Infinity;
    let maxCol = -Infinity;
    let maxRow = -Infinity;
    for (const ring of rings) {
      const b = ringBounds(ring);
      const [i0, i1] = indexRange(lons, b.west - stepLon, b.east + stepLon);
      const [j0, j1] = indexRange(lats, b.south - stepLat, b.north + stepLat);
      if (i0 < 0 || j0 < 0) continue;
      for (let j = j0; j <= j1; j++)
        for (let i = i0; i <= i1; i++) {
          const p = j * size + i;
          if (filled[p] || seen[p] === mark) continue;
          seen[p] = mark;
          projectParts(tauPs[j], sinLam[i], cosLam[i], utm.south, xy);
          const col = Math.floor((xy[0] - origin[0]) / pixelSize);
          const row = Math.floor((origin[1] - xy[1]) / pixelSize);
          if (!(col >= 0 && col < width && row >= 0 && row < height)) continue;
          pixels[n] = p;
          cols[n] = col;
          rows[n] = row;
          n++;
          if (col < minCol) minCol = col;
          if (col > maxCol) maxCol = col;
          if (row < minRow) minRow = row;
          if (row > maxRow) maxRow = row;
        }
    }
    if (!n) continue;

    const windowWidth = maxCol - minCol + 1;
    const windowHeight = maxRow - minRow + 1;
    const result = await readWindow(scene, {
      overview,
      window: [minCol, minRow, maxCol + 1, maxRow + 1],
      width: windowWidth,
      height: windowHeight,
      signal,
    });
    signal?.throwIfAborted();
    if (
      !result?.bands ||
      result.width !== windowWidth ||
      result.height !== windowHeight
    )
      continue;
    for (let k = 0; k < n; k++) {
      const p = pixels[k];
      const sample = (rows[k] - minRow) * windowWidth + (cols[k] - minCol);
      if (paint(result.bands, sample, rgba, p * 4)) {
        filled[p] = 1;
        empty--;
      }
    }
  }
  return { rgba, drawn: empty < count };
}
