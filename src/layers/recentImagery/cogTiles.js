/**
 * Draws Sentinel-2 UTM scenes as Web Mercator tiles and plate carrée export
 * bands with a credit footer and PNG credit text. Raster grids place previews
 * and footprint rings determine coverage. Reading and opening are injected.
 */
import { unwrapRing } from '../../data/areaGeometry.js';
import { tileToBBox } from '../../data/tomtomTiles.js';
import { metresPerPixel } from '../../library/relief.js';
import { hypot2, RADIANS_PER_DEGREE as DEG } from '../../geo/vector.js';
import { pointInPolygon, boxSideKm, ringBounds } from './model.js';
import {
  centralMeridian,
  lonLatToUtm,
  conformalTan,
  projectParts,
  utmFromEpsg,
} from './utm.js';

const MAX_RINGS_PER_SCENE = 8;
/** A real tile or band usually meets one to three scenes. More reads hold more windows. */
const FIRST_PASS_READS = 3;

function paintTci(bands, k, rgba, o) {
  const r = bands[0][k];
  const g = bands[1][k];
  const b = bands[2][k];
  if (!r && !g && !b) return false;
  rgba[o] = r;
  rgba[o + 1] = g;
  rgba[o + 2] = b;
  rgba[o + 3] = 255;
  return true;
}

/** Latitude (degrees) at a fractional tile row. */
function latOfRow(row, z) {
  return Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / 2 ** z))) / DEG;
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
  return pointInPolygon(
    (box.west + box.east) / 2,
    (box.south + box.north) / 2,
    ring,
  );
}

/**
 * A ring as rings that do not cross 180°: a ring with a longitude jump of
 * more than 180° between neighbours is cut at ±180°; any other ring is kept.
 * @param {Array<[number, number]>} ring  [lon, lat] pairs
 * @returns {Array<Array<[number, number]>>}
 */
function splitAntimeridian(ring) {
  const count = ring.length;
  const crosses = ring.some(
    ([lon], i) => Math.abs(ring[(i + 1) % count][0] - lon) > 180,
  );
  if (!crosses) return [ring];
  const closed =
    count > 1 &&
    ring[0][0] === ring[count - 1][0] &&
    ring[0][1] === ring[count - 1][1];
  const points = closed ? ring.slice(0, -1) : ring;
  const unwrapped = unwrapRing([...points, points[0]]).slice(0, -1);
  const edge = unwrapped.some(([x]) => x > 180) ? 180 : -180;
  const shift = edge > 0 ? -360 : 360;
  const west = clipAt(unwrapped, edge, true);
  const east = clipAt(unwrapped, edge, false);
  const outer = (edge > 0 ? east : west).map(([x, lat]) => [x + shift, lat]);
  const inner = edge > 0 ? west : east;
  return [inner, outer]
    .filter((part) => part.length >= 3)
    .map((part) => (closed ? [...part, part[0]] : part));
}

/** Sutherland-Hodgman clip of a ring to lon ≤ edge (`west`) or lon ≥ edge. */
function clipAt(points, edge, west) {
  const inside = ([x]) => (west ? x <= edge : x >= edge);
  const out = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    if (inside(a)) out.push(a);
    if ((a[0] - edge) * (b[0] - edge) < 0) {
      const t = (edge - a[0]) / (b[0] - a[0]);
      out.push([edge, a[1] + t * (b[1] - a[1])]);
    }
  }
  return out;
}

/** Every usable footprint ring of a scene. */
export function ringsOf(scene) {
  const rings = Array.isArray(scene.footprints) ? scene.footprints : [];
  return rings
    .filter(
      (ring) =>
        Array.isArray(ring) &&
        ring.length >= 3 &&
        ring.every(
          (p) =>
            Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]),
        ),
    )
    .slice(0, MAX_RINGS_PER_SCENE)
    .flatMap(splitAntimeridian);
}

/**
 * Which halves of a box the scenes' footprints reach. Footprints are already
 * split at the antimeridian, so each half is a plain rectangle.
 * @param {object[]} scenes granules with `footprints`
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

const PREVIEW_TOLERANCE_PX = 0.25;
const PREVIEW_MAX_CELLS = 32;

function previewMesh(unit, box, east, size) {
  const pixelUnit = (x, y) =>
    unit(
      box.west + (x / size) * (east - box.west),
      box.north - (y / size) * (box.north - box.south),
    );
  for (let n = 1; n <= PREVIEW_MAX_CELLS; n *= 2) {
    const edges = Array.from({ length: n + 1 }, (_, i) =>
      Math.round((i * size) / n),
    );
    const stride = 2 * (n + 1);
    const corners = new Float64Array(stride * (n + 1));
    for (let j = 0; j <= n; j++)
      for (let i = 0; i <= n; i++)
        corners.set(pixelUnit(edges[i], edges[j]), j * stride + 2 * i);

    const pieces = [];
    let worst = 0;
    for (let j = 0; j < n; j++) {
      const y0 = edges[j],
        y1 = edges[j + 1],
        midY = (y0 + y1) / 2;
      for (let i = 0; i < n; i++) {
        const x0 = edges[i],
          x1 = edges[i + 1],
          midX = (x0 + x1) / 2;
        if (x1 === x0 || y1 === y0) continue;
        const nw = j * stride + 2 * i,
          ne = nw + 2,
          sw = nw + stride,
          se = sw + 2;
        const u = corners[nw],
          v = corners[nw + 1];
        const pu = (corners[ne] - u) / (x1 - x0),
          pv = (corners[ne + 1] - v) / (x1 - x0);
        const qu = (corners[sw] - u) / (y1 - y0),
          qv = (corners[sw + 1] - v) / (y1 - y0);
        const det = pu * qv - qu * pv;
        if (!det || !Number.isFinite(det)) return [];
        const a = qv / det,
          b = -pv / det,
          c = -qu / det,
          d = pu / det;
        const e = x0 - (a * u + c * v),
          f = y0 - (b * u + d * v);
        pieces.push({ rect: [x0, y0, x1, y1], transform: [a, b, c, d, e, f] });
        const error = (x, y, [u, v]) =>
          hypot2(a * u + c * v + e - x, b * u + d * v + f - y);
        worst = Math.max(
          worst,
          error(x1, y1, corners.subarray(se, se + 2)),
          error(midX, midY, pixelUnit(midX, midY)),
          error(x1, midY, pixelUnit(x1, midY)),
          error(midX, y1, pixelUnit(midX, y1)),
        );
      }
    }
    if (worst <= PREVIEW_TOLERANCE_PX || n === PREVIEW_MAX_CELLS) return pieces;
  }
}

/** Preview unit squares mapped to thumbnail pixels by their raster grids, with one affine per
 * thumbnail cell. Cells are halved until every one is within a quarter pixel (at most 32 a side). */
export function previewPlacements(box, scenes, size) {
  const east = box.east + (box.west > box.east ? 360 : 0);
  return scenes
    .filter(
      (scene) =>
        scene?.grid && scene.assets?.thumbnail && utmFromEpsg(scene.epsg),
    )
    .sort((a, b) => Date.parse(a.timeStart) - Date.parse(b.timeStart))
    .flatMap((scene) => {
      const {
        transform: t,
        shape: [rows, cols],
      } = scene.grid;
      const utm = utmFromEpsg(scene.epsg);
      const unit = (lon, lat) => {
        const [x, y] = lonLatToUtm(lon, lat, utm);
        return [(x - t[2]) / (t[0] * cols), (y - t[5]) / (t[4] * rows)];
      };
      const pieces = previewMesh(unit, box, east, size);
      return pieces.length ? [{ url: scene.assets.thumbnail, pieces }] : [];
    });
}

/**
 * Index of the coarsest level whose pixel size is at most `slack` times
 * `groundPixel` metres, given levels in finest-first order. Defaults to the
 * finest level. A slack of √2 picks the level nearest the ground pixel on a
 * log scale: never more than √2 coarser, and never a finer level than that
 * needs (which reads up to 4× the bytes).
 * @param {{ pixelSize: number }[]} levels
 * @param {number} groundPixel
 * @param {number} [slack]
 * @returns {number}
 */
export function overviewFor(levels, groundPixel, slack = Math.SQRT2) {
  return Math.max(
    0,
    levels.findLastIndex(({ pixelSize }) => pixelSize <= groundPixel * slack),
  );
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

/** Index of the first value >= x in an ascending array (its length if none). */
function firstAtLeast(values, x) {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Sorted, disjoint spans covering all the input intervals. */
function mergeSpans(spans) {
  const merged = [];
  for (const [start, end] of spans.sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && last[1] >= start) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

/**
 * For each centre of a grid (`lons` ascending, `lats`), the index of the
 * first scene whose rings hold it (even-odd rule per ring), or the scene
 * count where none does. One scanline per row. Each claimed cell is written once.
 * @param {Float64Array} lons
 * @param {Float64Array} lats
 * @param {Array<Array<Array<[number, number]>>>} ringsByScene
 * @returns {Uint16Array}
 */
function firstCover(lons, lats, ringsByScene) {
  const width = lons.length;
  const none = Math.min(ringsByScene.length, 0xffff);
  const cover = new Uint16Array(width * lats.length).fill(none);
  const crossings = [];
  for (let j = 0; j < lats.length; j++) {
    const lat = lats[j];
    let claimed = [];
    for (let s = 0; s < none; s++) {
      const spans = [];
      for (const ring of ringsByScene[s]) {
        crossings.length = 0;
        for (let i = 0, k = ring.length - 1; i < ring.length; k = i++) {
          const [ax, ay] = ring[k];
          const [bx, by] = ring[i];
          if (ay > lat !== by > lat)
            crossings.push(ax + ((lat - ay) / (by - ay)) * (bx - ax));
        }
        crossings.sort((a, b) => a - b);
        for (let c = 0; c + 1 < crossings.length; c += 2) {
          const start = firstAtLeast(lons, crossings[c]);
          const end = firstAtLeast(lons, crossings[c + 1]);
          if (start < end) spans.push([start, end]);
        }
      }
      if (!spans.length) continue;
      const merged = mergeSpans(spans);
      const row = j * width;
      let k = 0;
      for (const [start, end] of merged) {
        let cursor = start;
        while (k < claimed.length && claimed[k][0] < end) {
          const [left, right] = claimed[k];
          if (left > cursor) cover.fill(s, row + cursor, row + left);
          cursor = Math.max(cursor, right);
          if (right >= end) break;
          k++;
        }
        if (cursor < end) cover.fill(s, row + cursor, row + end);
      }
      claimed = mergeSpans([...claimed, ...merged]);
      if (
        claimed.length === 1 &&
        claimed[0][0] === 0 &&
        claimed[0][1] === width
      )
        break;
    }
  }
  return cover;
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
 *   side.
 * @property {SceneLevel[]} levels  finest first
 */

/**
 * Draws one Web Mercator tile from scenes listed newest first: each output
 * pixel centre is mapped to the nearest source pixel of the first scene with
 * data there. Reads use the nearest overview (see overviewFor).
 *
 * `readWindow(scene, { overview, window: [x0, y0, x1, y1], width, height,
 * signal })` reads level `overview` pixels x0..x1-1, y0..y1-1 at native
 * resolution and resolves `{ bands, width, height, paint? }`, one row-major
 * array per band; a scene whose result is not the window's size is skipped.
 * `paint(bands, k, rgba, o)` writes sample k at rgba[o] and says whether it
 * had data; without one, the bands are TCI bytes, black being no data.
 *
 * `openScene(scene, signal)`, resolves the full Scene of a listed
 * one (its footprints are read first) or null to skip it. The scenes that
 * meet the tile outside every newer footprint are opened and read in parallel;
 * an older scene is opened later only for pixels a newer footprint holds
 * but that scene left empty.
 * @param {object} options
 * @param {{ x: number, y: number, z: number }} options.tile
 * @param {Scene[]} options.scenes
 * @param {number} [options.size]
 * @param {Function} options.readWindow
 * @param {Function} options.openScene
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{ rgba: Uint8ClampedArray, drawn: boolean }>}
 */
export async function renderTile({
  tile,
  scenes,
  size = 256,
  readWindow,
  openScene,
  signal,
}) {
  signal?.throwIfAborted();
  const box = tileToBBox(tile.z, tile.x, tile.y);
  const stepLon = (box.east - box.west) / size;
  const lons = new Float64Array(size);
  const lats = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    lons[i] = box.west + (i + 0.5) * stepLon;
    lats[i] = latOfRow(tile.y + (i + 0.5) / size, tile.z);
  }
  const groundPixel = metresPerPixel(tile.z, tile.y, size);
  return paintScenes({
    box,
    lons,
    lats,
    groundPixel,
    scenes,
    readWindow,
    openScene,
    signal,
  });
}

/** Every listed scene's rings that meet the box (none for an empty entry). */
function ringsMeeting(scenes, box) {
  return scenes.map((listed) =>
    listed ? ringsOf(listed).filter((ring) => ringMeetsBox(ring, box)) : [],
  );
}

/**
 * Grid cells near a scene's rings: per ring, the index ranges of the cells
 * whose centres lie within one cell of its bounds.
 */
function ringCells(rings, grid) {
  const { lons, lats, stepLon, stepLat } = grid;
  const cells = [];
  for (const ring of rings) {
    const b = ringBounds(ring);
    const [i0, i1] = indexRange(lons, b.west - stepLon, b.east + stepLon);
    const [j0, j1] = indexRange(lats, b.south - stepLat, b.north + stepLat);
    if (i0 >= 0 && j0 >= 0) cells.push([i0, i1, j0, j1]);
  }
  return cells;
}

/** Whether a cell near the rings passes `wanted(p)`. */
function anyWanted(cells, width, wanted) {
  for (const [i0, i1, j0, j1] of cells)
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) if (wanted(j * width + i)) return true;
  return false;
}

/**
 * The source pixel, at the overview for `groundPixel`, of every grid cell
 * near the scene's rings that passes `wanted(p)` and falls on the raster,
 * with their bounding window; null when there is none.
 */
function sceneCells(scene, cells, grid, groundPixel, slack, wanted) {
  const utm = utmFromEpsg(scene?.epsg);
  const levels = scene?.levels;
  if (!utm || !Array.isArray(levels) || !levels.length) return null;
  const overview = overviewFor(levels, groundPixel, slack);
  const {
    pixelSize,
    width: levelWidth,
    height: levelHeight,
    origin,
  } = levels[overview];
  const { lons, tauPs, width, seen } = grid;
  const mark = ++grid.mark;
  let total = 0;
  for (const [i0, i1, j0, j1] of cells) total += (i1 - i0 + 1) * (j1 - j0 + 1);
  total = Math.min(total, width * grid.lats.length);
  const pixels = new Int32Array(total);
  const cols = new Int32Array(total);
  const rows = new Int32Array(total);
  const lam0 = centralMeridian(utm.zone);
  const sinLam = new Float64Array(width);
  const cosLam = new Float64Array(width);
  for (let i = 0; i < width; i++) {
    // Sine and cosine need no wrap across 180°.
    const lam = (lons[i] - lam0) * DEG;
    sinLam[i] = Math.sin(lam);
    cosLam[i] = Math.cos(lam);
  }
  const xy = new Float64Array(2);
  let n = 0;
  let minCol = Infinity;
  let minRow = Infinity;
  let maxCol = -Infinity;
  let maxRow = -Infinity;
  for (const [i0, i1, j0, j1] of cells)
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const p = j * width + i;
        if (seen[p] === mark || !wanted(p)) continue;
        seen[p] = mark;
        projectParts(tauPs[j], sinLam[i], cosLam[i], utm.south, xy);
        const col = Math.floor((xy[0] - origin[0]) / pixelSize);
        const row = Math.floor((origin[1] - xy[1]) / pixelSize);
        if (!(col >= 0 && col < levelWidth && row >= 0 && row < levelHeight))
          continue;
        pixels[n] = p;
        cols[n] = col;
        rows[n] = row;
        n++;
        if (col < minCol) minCol = col;
        if (col > maxCol) maxCol = col;
        if (row < minRow) minRow = row;
        if (row > maxRow) maxRow = row;
      }
  if (!n) return null;
  return {
    overview,
    pixelSize,
    levelWidth,
    levelHeight,
    n,
    pixels,
    cols,
    rows,
    window: [minCol, minRow, maxCol + 1, maxRow + 1],
  };
}

/** A lon/lat grid with the per-cell state every scene of a paint shares. */
function gridOf(box, lons, lats) {
  const width = lons.length;
  const tauPs = new Float64Array(lats.length);
  for (let j = 0; j < lats.length; j++) tauPs[j] = conformalTan(lats[j]);
  return {
    lons,
    lats,
    tauPs,
    width,
    stepLon: (box.east - box.west) / width,
    stepLat: (box.north - box.south) / lats.length,
    seen: new Int32Array(width * lats.length),
    mark: 0,
  };
}

/** Scene footprints, ownership and candidate cells on a lon/lat grid. */
function coverageOf(scenes, box, lons, lats) {
  const grid = gridOf(box, lons, lats);
  const met = ringsMeeting(scenes, box);
  const cover = firstCover(lons, lats, met);
  const cells = met.map((rings) => ringCells(rings, grid));
  return { grid, met, cover, cells };
}

/**
 * Paints a lon/lat grid of pixel centres (`lons` west to east, `lats` north
 * to south, spanning `box`) from scenes listed newest first; see renderTile.
 * `slack` chooses the overview (see overviewFor).
 */
async function paintScenes({
  box,
  lons,
  lats,
  groundPixel,
  slack,
  scenes,
  readWindow,
  openScene,
  signal,
}) {
  const { grid, met, cover, cells } = coverageOf(scenes, box, lons, lats);
  const { width } = grid;
  const count = width * lats.length;
  const rgba = new Uint8ClampedArray(count * 4);
  const filled = new Uint8Array(count);
  let empty = count;

  /** Opens scene s and reads the window of its cells that pass `wanted`. */
  async function read(s, wanted) {
    const scene = await openScene(scenes[s], signal);
    signal?.throwIfAborted();
    const plan = sceneCells(scene, cells[s], grid, groundPixel, slack, wanted);
    if (!plan) return null;
    const [x0, y0, x1, y1] = plan.window;
    const result = await readWindow(scene, {
      overview: plan.overview,
      window: plan.window,
      width: x1 - x0,
      height: y1 - y0,
      signal,
    });
    signal?.throwIfAborted();
    if (
      !result?.bands ||
      // Three TCI bytes, or the bands a painter reads (two for an index).
      result.bands.length < (result.paint ? 1 : 3) ||
      result.width !== x1 - x0 ||
      result.height !== y1 - y0
    )
      return null;
    return { plan, bands: result.bands, paintPixel: result.paint ?? paintTci };
  }

  function paint(job) {
    if (!job) return;
    const { plan, bands, paintPixel } = job;
    const [x0, y0, x1] = plan.window;
    const windowWidth = x1 - x0;
    for (let k = 0; k < plan.n; k++) {
      const p = plan.pixels[k];
      if (filled[p]) continue;
      const sample = (plan.rows[k] - y0) * windowWidth + (plan.cols[k] - x0);
      if (paintPixel(bands, sample, rgba, p * 4)) {
        filled[p] = 1;
        empty--;
      }
    }
  }

  const starts = [];
  met.forEach((rings, s) => {
    const own = (p) => cover[p] >= s;
    if (rings.length && anyWanted(cells[s], width, own)) starts.push([s, own]);
  });
  function start([s, own]) {
    const job = read(s, own);
    // A later job can reject while we are still waiting for its predecessor.
    job.catch(() => {});
    return job;
  }
  const jobs = starts.slice(0, FIRST_PASS_READS).map(start);
  for (let i = 0; i < starts.length; i++) {
    const job = await jobs[i];
    jobs[i] = null;
    if (i + FIRST_PASS_READS < starts.length)
      jobs.push(start(starts[i + FIRST_PASS_READS]));
    paint(job);
  }
  // Then, one by one, what a newer footprint held but its scene left empty.
  for (let s = 0; s < scenes.length && empty > 0; s++) {
    const left = (p) => !filled[p] && cover[p] < s;
    if (met[s].length && anyWanted(cells[s], width, left))
      paint(await read(s, left));
  }
  return { rgba, drawn: empty < count };
}

/** Longest side of an exported image, in pixels. */
const EXPORT_MAX_SIDE = 4096;
/** Output pixels a band of an export holds at most (4 MB of RGBA). */
const BAND_PIXELS = 1 << 20;
/** Every how many output pixels an export samples to plan its reads. */
const PLAN_STRIDE = 8;

/** Canvas area cap, footer included: 4,096², the largest canvas Safari allows. */
const EXPORT_MAX_PIXELS = 16777216;
/** Narrowest canvas, so a thin export still has room for its credit footer. */
const EXPORT_MIN_WIDTH = 480;

/** Raster and footer dimensions within the canvas area budget. */
export function exportGeometry(box) {
  const km = boxSideKm(box);
  const widthM = km.width * 1000,
    heightM = km.height * 1000;
  if (!(widthM > 0 && heightM > 0)) return null;
  let spacing = Math.max(10, Math.max(widthM, heightM) / EXPORT_MAX_SIDE);
  for (;;) {
    const width = Math.max(1, Math.round(widthM / spacing)),
      height = Math.max(1, Math.round(heightM / spacing));
    const canvasWidth = Math.max(width, EXPORT_MIN_WIDTH);
    const footer = footerLayout(canvasWidth, height);
    const canvasHeight = height + footer.height;
    if (canvasWidth * canvasHeight <= EXPORT_MAX_PIXELS)
      return {
        width,
        height,
        canvasWidth,
        canvasHeight,
        footer,
        left: Math.floor((canvasWidth - width) / 2),
        metresPerPixel: Math.max(widthM / width, heightM / height),
      };
    spacing *= 1.01;
  }
}

/**
 * Where the footer strip below an exported image goes: two lines of text
 * (`textBaseline` top) at `lines[i]`, each at most `maxWidth` wide.
 * @param {number} width canvas width, px (the footer spans it)
 * @param {number} top first row below the image
 * @returns {{ top: number, height: number, fontPx: number, maxWidth: number,
 *   lines: { x: number, y: number }[] }}
 */
export function footerLayout(width, top) {
  const fontPx = Math.max(12, Math.min(40, Math.round(width / 80)));
  const lineHeight = Math.round(fontPx * 1.3);
  const padding = Math.round(fontPx * 0.6);
  return {
    top,
    height: 2 * padding + 2 * lineHeight,
    fontPx,
    maxWidth: Math.max(1, width - 2 * padding),
    lines: [
      { x: padding, y: top + padding },
      { x: padding, y: top + padding + lineHeight },
    ],
  };
}

/** Every `stride`-th index of 0..count-1, from the middle of the first stride. */
function sampledIndices(count, stride) {
  const out = [];
  for (let i = Math.floor(stride / 2); ; i += stride) {
    out.push(Math.min(i, count - 1));
    if (i >= count - 1) break;
  }
  return out;
}

function bandBox(box, top, rows, stepLat) {
  return {
    west: box.west,
    east: box.east,
    north: box.north - top * stepLat,
    south: box.north - (top + rows) * stepLat,
  };
}

/**
 * The windows each band of renderBox is expected to read, planned on every
 * PLAN_STRIDE-th pixel and padded by a stride: per band, `{ scene, overview,
 * window }` newest scene first. A scene is opened only when it meets a band
 * outside the newer footprints.
 */
async function planBands({
  box,
  width,
  height,
  bandRows,
  metresPerPixel,
  scenes,
  openScene,
  signal,
}) {
  const stepLon = (box.east - box.west) / width;
  const stepLat = (box.north - box.south) / height;
  const lons = Float64Array.from(
    sampledIndices(width, PLAN_STRIDE),
    (i) => box.west + (i + 0.5) * stepLon,
  );
  const bands = [];
  const wanted = new Set();
  for (let top = 0; top < height; top += bandRows) {
    const rows = Math.min(bandRows, height - top);
    const lats = Float64Array.from(
      sampledIndices(rows, PLAN_STRIDE),
      (j) => box.north - (top + j + 0.5) * stepLat,
    );
    const edges = bandBox(box, top, rows, stepLat);
    const { grid, met, cover, cells } = coverageOf(scenes, edges, lons, lats);
    const needed = [];
    met.forEach((rings, s) => {
      const own = (p) => cover[p] >= s;
      if (rings.length && anyWanted(cells[s], grid.width, own)) {
        needed.push({ s, cells: cells[s], own });
        wanted.add(s);
      }
    });
    bands.push({ grid, needed });
  }
  const opened = new Map(
    await Promise.all(
      [...wanted].map(async (s) => [s, await openScene(scenes[s], signal)]),
    ),
  );
  signal?.throwIfAborted();
  return bands.map(({ grid, needed }) =>
    needed.flatMap(({ s, cells, own }) => {
      const scene = opened.get(s);
      const plan = scene
        ? sceneCells(scene, cells, grid, metresPerPixel, 1, own)
        : null;
      if (!plan) return [];
      const pad =
        Math.ceil((PLAN_STRIDE * metresPerPixel) / plan.pixelSize) + 1;
      const [x0, y0, x1, y1] = plan.window;
      return [
        {
          scene,
          overview: plan.overview,
          window: [
            Math.max(0, x0 - pad),
            Math.max(0, y0 - pad),
            Math.min(plan.levelWidth, x1 + pad),
            Math.min(plan.levelHeight, y1 + pad),
          ],
        },
      ];
    }),
  );
}

/**
 * Draws a plate carrée box of `width` x `height` pixels from scenes listed
 * newest first, as renderTile does, in bands of at most `bandRows` rows
 * from the north; `onBand(rgba, top, rows, drawn)` takes each band before the next
 * is drawn. No-data pixels stay transparent. Reads use the coarsest overview
 * no coarser than `metresPerPixel`, so an export keeps full detail.
 *
 * `prefetch(requests, signal)`, when given, is handed every window the
 * bands are expected to read, as `{ scene, overview, window }` in band
 * order, before the first band and again (the rest) before each later
 * one, so their bytes load at once instead of band after band. Its
 * result is not awaited and its failure is ignored: a read still fetches
 * what it needs.
 * @param {object} options
 * @param {object} options.box lon/lat box, west <= east
 * @param {number} options.width
 * @param {number} options.height
 * @param {number} options.metresPerPixel
 * @param {Scene[]} options.scenes
 * @param {Function} options.readWindow
 * @param {Function} options.openScene
 * @param {Function} [options.planScene] opens scenes for the prefetch plan; defaults to openScene
 * @param {number} [options.bandRows]
 * @param {(rgba: Uint8ClampedArray, top: number, rows: number, drawn: boolean) => unknown}
 *   options.onBand may return a promise, which is awaited
 * @param {(requests: object[], signal?: AbortSignal) => unknown} [options.prefetch]
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{ drawn: boolean }>}
 */
export async function renderBox({
  box,
  width,
  height,
  metresPerPixel,
  scenes,
  readWindow,
  openScene,
  planScene = openScene,
  bandRows = Math.max(1, Math.floor(BAND_PIXELS / width)),
  onBand,
  prefetch,
  signal,
}) {
  signal?.throwIfAborted();
  const stepLon = (box.east - box.west) / width;
  const stepLat = (box.north - box.south) / height;
  const lons = new Float64Array(width);
  for (let i = 0; i < width; i++) lons[i] = box.west + (i + 0.5) * stepLon;
  const ahead = prefetch
    ? await planBands({
        box,
        width,
        height,
        bandRows,
        metresPerPixel,
        scenes,
        openScene: planScene,
        signal,
      })
    : [];
  let drawn = false;
  for (let top = 0, band = 0; top < height; top += bandRows, band++) {
    const rest = ahead.slice(band).flat();
    if (rest.length)
      Promise.resolve()
        .then(() => prefetch(rest, signal))
        .catch(() => {});
    const rows = Math.min(bandRows, height - top);
    const lats = new Float64Array(rows);
    for (let j = 0; j < rows; j++)
      lats[j] = box.north - (top + j + 0.5) * stepLat;
    const result = await paintScenes({
      box: bandBox(box, top, rows, stepLat),
      lons,
      lats,
      groundPixel: metresPerPixel,
      slack: 1,
      scenes,
      readWindow,
      openScene,
      signal,
    });
    drawn ||= result.drawn;
    await onBand(result.rgba, top, rows, result.drawn);
    signal?.throwIfAborted();
  }
  return { drawn };
}

let crcTable = null;

/** CRC-32 of bytes, as PNG chunks use it. */
function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * A PNG with a Latin-1 tEXt chunk after its header.
 * @param {ArrayBuffer | Uint8Array} png
 * @param {string} keyword a PNG keyword such as `Copyright`
 * @param {string} text
 * @returns {Uint8Array}
 */
export function pngWithText(png, keyword, text) {
  const bytes = png instanceof Uint8Array ? png : new Uint8Array(png);
  const ihdrEnd = 8 + 12 + 13;
  const name = Uint8Array.from(keyword, (c) => c.charCodeAt(0));
  const value = Uint8Array.from(text, (c) => c.charCodeAt(0));
  const length = name.length + 1 + value.length;
  const chunk = new Uint8Array(length + 12);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, length);
  chunk.set(
    Uint8Array.from('tEXt', (char) => char.charCodeAt(0)),
    4,
  );
  chunk.set(name, 8);
  chunk.set(value, 9 + name.length);
  view.setUint32(length + 8, crc32(chunk.subarray(4, length + 8)));
  const out = new Uint8Array(bytes.length + chunk.length);
  out.set(bytes.subarray(0, ihdrEnd));
  out.set(chunk, ihdrEnd);
  out.set(bytes.subarray(ihdrEnd), ihdrEnd + chunk.length);
  return out;
}
