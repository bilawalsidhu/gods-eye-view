/**
 * Web Worker that reads Sentinel-2 Cloud-Optimised GeoTIFFs and answers
 * `cogClient.js` requests with PNG bytes. Messages in:
 * `{ id, type: 'tile', tile, scenes, render }`, `{ id, type: 'thumbnail', … }`,
 * `{ id, type: 'export', … }`, `{ id, type: 'cancel' }`; `scenes` are STAC
 * granules (`stac.js`). Out: `{ id, ok: true, bytes, drawn }` (bytes
 * transferred, null when nothing is drawn) or `{ id, ok: false, error }` /
 * `{ id, ok: false, cancelled: true }`.
 */

import { fromUrl } from 'geotiff';
import { renderTile, tileBounds } from './cogTiles.js';

const OPEN_LIMIT = 16;
// geotiff reads a remote file in blocks and keeps up to `cacheSize` of them
// per open file: 16 files × 45 blocks × 64 KiB = 47.2 MB at most.
const SOURCE_OPTIONS = Object.freeze({ blockSize: 65536, cacheSize: 45 });
const TILE_SIZE = 256;
// GeoTIFF GTRasterTypeGeoKey: the tie point is a pixel centre.
const RASTER_PIXEL_IS_POINT = 2;
// TIFF NewSubfileType bit of a transparency mask.
const SUBFILE_MASK = 4;

/**
 * A ring as rings that do not cross 180°: a ring with a longitude jump of
 * more than 180° between neighbours is cut at ±180°; any other ring is kept.
 * @param {Array<[number, number]>} ring  [lon, lat] pairs
 * @returns {Array<Array<[number, number]>>}
 */
export function splitAntimeridian(ring) {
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
  // Unwrap: every longitude within 180° of the one before.
  const unwrapped = [];
  for (const [lon, lat] of points) {
    let x = lon;
    const prev = unwrapped.at(-1)?.[0];
    if (prev !== undefined) {
      while (x - prev > 180) x -= 360;
      while (x - prev < -180) x += 360;
    }
    unwrapped.push([x, lat]);
  }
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

/** Every footprint ring of a granule, none crossing 180°. */
function footprintsOf(granule) {
  const rings = Array.isArray(granule?.footprints)
    ? granule.footprints
    : [granule?.footprint];
  return rings
    .filter((ring) => Array.isArray(ring) && ring.length >= 3)
    .flatMap(splitAntimeridian);
}

/**
 * The `cogTiles.js` scene of a granule from its opened GeoTIFF: one level per
 * image (full resolution first, then overviews; masks skipped), all sharing
 * the full image's top-left pixel corner.
 * @param {object} granule  a `stac.js` granule
 * @param {object} tiff  an opened `geotiff` GeoTIFF
 * @returns {Promise<object>}
 */
export async function sceneFromGranule(granule, tiff) {
  const full = await tiff.getImage(0);
  const count = await tiff.getImageCount();
  const fullWidth = full.getWidth();
  const [resX, resY] = full.getResolution();
  const [x, y] = full.getOrigin();
  const geoKeys = full.getGeoKeys?.() ?? {};
  const origin =
    geoKeys.GTRasterTypeGeoKey === RASTER_PIXEL_IS_POINT
      ? [x - Math.abs(resX) / 2, y + Math.abs(resY) / 2]
      : [x, y];
  const levels = [];
  for (let i = 0; i < count; i++) {
    const image = i ? await tiff.getImage(i) : full;
    if (i && (image.fileDirectory?.NewSubfileType ?? 0) & SUBFILE_MASK)
      continue;
    const width = image.getWidth();
    // Overviews are not exact halves (10980 → 1373 px is 79.97 m).
    levels.push({
      pixelSize: Math.abs(resX) * (fullWidth / width),
      width,
      height: image.getHeight(),
      origin,
      image,
    });
  }
  return {
    id: granule.id,
    epsg: granule.epsg ?? geoKeys.ProjectedCSTypeGeoKey,
    footprints: footprintsOf(granule),
    levels,
    image: tiff,
  };
}

/**
 * `cogTiles.js` reader: the window of one level at native size, one array
 * per band; null when the read is not the window's size.
 */
export async function readWindow(scene, { overview, window, signal }) {
  const { image } = scene.levels[overview];
  const rasters = await image.readRasters({
    window,
    interleave: false,
    signal,
  });
  const width = window[2] - window[0];
  const height = window[3] - window[1];
  if (rasters?.width !== width || rasters?.height !== height) return null;
  return { bands: rasters, width, height };
}

/**
 * Opener with a least-recently-used cache of `limit` GeoTIFFs by URL; a
 * failed open is not kept.
 * @param {(url: string) => Promise<object>} open
 * @param {number} [limit]
 * @returns {(url: string) => Promise<object>}
 */
export function createOpenCache(open, limit = OPEN_LIMIT) {
  const cache = new Map();
  return (url) => {
    let entry = cache.get(url);
    if (entry) cache.delete(url);
    else {
      entry = Promise.resolve().then(() => open(url));
      entry.catch(() => {
        if (cache.get(url) === entry) cache.delete(url);
      });
    }
    cache.set(url, entry);
    while (cache.size > limit) cache.delete(cache.keys().next().value);
    return entry;
  };
}

/** How many GeoTIFFs the worker keeps open. */
export const COG_OPEN_LIMIT = OPEN_LIMIT;

/**
 * The worker's opener: `fromUrl` with bounded block caches, behind the
 * open-file cache.
 * @param {typeof fromUrl} [openUrl]
 * @returns {(url: string) => Promise<object>}
 */
export function createCogOpener(openUrl = fromUrl) {
  return createOpenCache((url) => openUrl(url, { ...SOURCE_OPTIONS }));
}

/** Whether a granule's footprint meets a lon/lat box. */
function nearBox(rings, box) {
  return rings.some((ring) => {
    let west = Infinity;
    let south = Infinity;
    let east = -Infinity;
    let north = -Infinity;
    for (const [lon, lat] of ring) {
      west = Math.min(west, lon);
      east = Math.max(east, lon);
      south = Math.min(south, lat);
      north = Math.max(north, lat);
    }
    return (
      west <= box.east &&
      east >= box.west &&
      south <= box.north &&
      north >= box.south
    );
  });
}

/** RGBA pixels as PNG bytes. */
async function encodePngCanvas(rgba, width, height) {
  const canvas = new OffscreenCanvas(width, height);
  canvas
    .getContext('2d')
    .putImageData(new ImageData(rgba, width, height), 0, 0);
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return blob.arrayBuffer();
}

/**
 * The worker's request handler, with reading, encoding and posting injected.
 * @param {object} [options]
 * @param {(url: string) => Promise<object>} [options.open]  URL → GeoTIFF
 * @param {(rgba: Uint8ClampedArray, width: number, height: number) => Promise<ArrayBuffer>} [options.encodePng]
 * @param {(message: object, transfer?: Transferable[]) => void} options.post
 * @returns {{ handle: (message: object) => Promise<void> }}
 */
export function createCogHandler({
  open = createCogOpener(),
  encodePng = encodePngCanvas,
  post,
}) {
  const running = new Map();

  async function drawTile({ tile, scenes, render = 'tci' }, signal) {
    const box = tileBounds(tile);
    const granules = (Array.isArray(scenes) ? scenes : [])
      .map((granule) => ({ granule, rings: footprintsOf(granule) }))
      .filter(
        ({ granule, rings }) =>
          typeof granule?.assets?.visual === 'string' && nearBox(rings, box),
      );
    // A scene that cannot be opened or read is skipped; the tile fails only
    // when every scene does.
    const failures = [];
    const skip = (error) => {
      if (signal.aborted) throw error;
      failures.push(error);
      return null;
    };
    const opened = await Promise.all(
      granules.map(async ({ granule }) => {
        try {
          return await sceneFromGranule(
            granule,
            await open(granule.assets.visual),
          );
        } catch (error) {
          return skip(error);
        }
      }),
    );
    const { rgba, drawn } = await renderTile({
      tile,
      scenes: opened.filter(Boolean),
      size: TILE_SIZE,
      readWindow: (scene, options) => readWindow(scene, options).catch(skip),
      render,
      signal,
    });
    if (granules.length && failures.length === granules.length)
      throw failures[0];
    const bytes = drawn ? await encodePng(rgba, TILE_SIZE, TILE_SIZE) : null;
    signal.throwIfAborted();
    return { bytes, drawn };
  }

  async function handle(message) {
    const { id, type } = message ?? {};
    if (type === 'cancel') {
      running.get(id)?.abort();
      return;
    }
    if (type === 'thumbnail' || type === 'export') {
      post({ id, ok: false, error: 'not implemented' });
      return;
    }
    if (type !== 'tile') {
      post({ id, ok: false, error: `Unknown request type: ${type}` });
      return;
    }
    const controller = new AbortController();
    running.set(id, controller);
    try {
      const { bytes, drawn } = await drawTile(message, controller.signal);
      post({ id, ok: true, bytes, drawn }, bytes ? [bytes] : []);
    } catch (error) {
      if (controller.signal.aborted) post({ id, ok: false, cancelled: true });
      else post({ id, ok: false, error: String(error?.message ?? error) });
    } finally {
      running.delete(id);
    }
  }

  return { handle };
}

if (
  typeof WorkerGlobalScope !== 'undefined' &&
  globalThis instanceof WorkerGlobalScope
) {
  const handler = createCogHandler({
    post: (message, transfer) => globalThis.postMessage(message, transfer),
  });
  globalThis.onmessage = (event) => {
    void handler.handle(event.data);
  };
}
