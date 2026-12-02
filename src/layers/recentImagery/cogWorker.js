/**
 * Web Worker that reads Sentinel-2 Cloud-Optimised GeoTIFFs and answers
 * `cogClient.js` requests with PNG bytes. Messages in:
 * `{ id, type: 'tile', tile, scenes, render }`,
 * `{ id, type: 'thumbnail', … }`,
 * `{ id, type: 'export', box, scenes, maxSide, render, credit, scale }`,
 * `{ id, type: 'cancel' }`; `scenes` are STAC
 * granules (`stac.js`). Out: `{ id, ok: true, bytes, drawn }` (bytes
 * transferred, null when nothing is drawn; an export adds `metresPerPixel`)
 * or `{ id, ok: false, error }` / `{ id, ok: false, cancelled: true }`.
 */

import { fromUrl } from 'geotiff';
import {
  EXPORT_MAX_SIDE,
  clearNoData,
  exportGeometry,
  footerLayout,
  pngWithText,
  previewPlacements,
  renderBox,
  renderTile,
} from './cogTiles.js';

const OPEN_LIMIT = 8;
// geotiff reads a remote file in 64 KiB blocks and keeps them in a QuickLRU
// of `cacheSize`, which holds up to 2 × cacheSize − 1 blocks (current and
// previous generation). The block caches of the cached files stay within
// 8 files × 89 blocks × 64 KiB = 46.7 MB.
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
      height: image.fileDirectory.ImageLength,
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

/** RGBA pixels as PNG bytes. */
async function encodePngCanvas(rgba, width, height) {
  const canvas = new OffscreenCanvas(width, height);
  canvas
    .getContext('2d')
    .putImageData(new ImageData(rgba, width, height), 0, 0);
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return blob.arrayBuffer();
}

/** Previews fetched and decoded at once. */
const PREVIEW_CONCURRENCY = 4;

/**
 * A scene preview (a small JPEG) as a decoded canvas with its no-data pixels
 * transparent; the decoded bitmap is released at once.
 */
async function loadPreviewImage(url, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const bitmap = await createImageBitmap(await response.blob());
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height);
    clearNoData(pixels.data);
    context.putImageData(pixels, 0, 0);
    return canvas;
  } finally {
    bitmap.close();
  }
}

/** Placed preview images drawn on a `size` px square, as PNG bytes. */
async function drawPreviewCanvas(placed, size) {
  const canvas = new OffscreenCanvas(size, size);
  const context = canvas.getContext('2d');
  for (const { image, x, y, width, height } of placed)
    context.drawImage(image, x, y, width, height);
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  return blob.arrayBuffer();
}

/**
 * The export's canvas: bands of the image put from the top, then the footer
 * text on a dark strip, encoded as PNG.
 * @param {number} width
 * @param {number} height image and footer, px
 */
function createExportCanvas(width, height) {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');
  return {
    putBand(rgba, top, rows) {
      context.putImageData(new ImageData(rgba, width, rows), 0, top);
    },
    drawFooter(layout, lines) {
      context.fillStyle = '#111';
      context.fillRect(0, layout.top, width, layout.height);
      context.fillStyle = '#eee';
      context.font = `${layout.fontPx}px sans-serif`;
      context.textBaseline = 'top';
      lines.forEach((text, i) => {
        const { x, y } = layout.lines[i];
        context.fillText(String(text ?? ''), x, y, layout.maxWidth);
      });
    },
    async encode() {
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      return blob.arrayBuffer();
    },
  };
}

/**
 * The worker's request handler, with reading, encoding and posting injected.
 * @param {object} [options]
 * @param {(url: string) => Promise<object>} [options.open]  URL → GeoTIFF
 * @param {(rgba: Uint8ClampedArray, width: number, height: number)
 *   => Promise<ArrayBuffer>} [options.encodePng]
 * @param {(url: string, signal: AbortSignal) => Promise<object>}
 *   [options.loadPreview] URL → decoded preview image
 * @param {(placed: object[], size: number) => Promise<ArrayBuffer>}
 *   [options.drawPreviews] placed images → PNG bytes
 * @param {(width: number, height: number) => { putBand: Function,
 *   drawFooter: Function, encode: () => Promise<ArrayBuffer> }}
 *   [options.exportCanvas] the export's canvas
 * @param {(message: object, transfer?: Transferable[]) => void} options.post
 * @returns {{ handle: (message: object) => Promise<void> }}
 */
export function createCogHandler({
  open = createCogOpener(),
  encodePng = encodePngCanvas,
  loadPreview = loadPreviewImage,
  drawPreviews = drawPreviewCanvas,
  exportCanvas = createExportCanvas,
  post,
}) {
  const running = new Map();

  /**
   * The granules as listed scenes, opened and read on demand. Files are
   * opened only for a scene that meets the pixels while they are still
   * empty (renderTile's openScene). A scene that cannot be opened or read
   * is skipped and its error kept in `failures`: with nothing drawn, it is
   * the answer, so a passing failure is not kept as empty imagery.
   */
  function sceneAccess(scenes, signal) {
    const listed = (Array.isArray(scenes) ? scenes : [])
      .filter((granule) => typeof granule?.assets?.visual === 'string')
      .map((granule) => ({ granule, footprints: footprintsOf(granule) }));
    const failures = [];
    const skip = (error) => {
      if (signal.aborted) throw error;
      failures.push(error);
      return null;
    };
    const openScene = async ({ granule }) => {
      try {
        return await sceneFromGranule(
          granule,
          await open(granule.assets.visual),
        );
      } catch (error) {
        return skip(error);
      }
    };
    const readOrRetry = async (scene, options) => {
      try {
        return await readWindow(scene, options);
      } catch (error) {
        if (signal.aborted) throw error;
        // geotiff can fail one of several reads sharing a block; try again.
        return readWindow(scene, options).catch(skip);
      }
    };
    return { listed, failures, openScene, readWindow: readOrRetry };
  }

  async function drawTile({ tile, scenes, render = 'tci' }, signal) {
    const access = sceneAccess(scenes, signal);
    const { rgba, drawn } = await renderTile({
      tile,
      scenes: access.listed,
      size: TILE_SIZE,
      readWindow: access.readWindow,
      openScene: access.openScene,
      render,
      signal,
    });
    if (access.failures.length && !drawn) throw access.failures[0];
    const bytes = drawn ? await encodePng(rgba, TILE_SIZE, TILE_SIZE) : null;
    signal.throwIfAborted();
    return { bytes, drawn };
  }

  /**
   * The box at native resolution up to `maxSide` px a side, drawn in row
   * bands onto one canvas, with the credit and scale in a footer below the
   * image and the credit in the PNG's `Copyright` text.
   */
  async function drawExport(
    {
      box,
      scenes,
      maxSide = EXPORT_MAX_SIDE,
      render = 'tci',
      credit = '',
      scale = '',
    },
    signal,
  ) {
    if (box && Number(box.west) > Number(box.east))
      throw new Error('An export cannot cross the dateline');
    const geometry = exportGeometry(box, { maxSide });
    if (!geometry) throw new Error('An export needs a box with an area');
    const { width, height, metresPerPixel } = geometry;
    const layout = footerLayout(width, height);
    const access = sceneAccess(scenes, signal);
    // Only bands with a pixel drawn are put on the canvas, which is made for
    // the first of them.
    let canvas = null;
    const { drawn } = await renderBox({
      box,
      width,
      height,
      metresPerPixel,
      scenes: access.listed,
      readWindow: access.readWindow,
      openScene: access.openScene,
      render,
      signal,
      onBand(rgba, top, rows) {
        let opaque = false;
        for (let i = 3; i < rgba.length && !opaque; i += 4)
          opaque = rgba[i] > 0;
        if (!opaque) return;
        canvas ??= exportCanvas(width, height + layout.height);
        canvas.putBand(rgba, top, rows);
      },
    });
    if (access.failures.length && !drawn) throw access.failures[0];
    if (!drawn) return { bytes: null, drawn: false, metresPerPixel };
    canvas.drawFooter(layout, [credit, scale]);
    const png = await canvas.encode();
    signal.throwIfAborted();
    const bytes = pngWithText(png, 'Copyright', credit).buffer;
    return { bytes, drawn: true, metresPerPixel };
  }

  /** The scenes' previews placed in the box's square; a failed one is skipped. */
  async function drawThumbnail({ box, scenes, size = 256 }, signal) {
    const placements = previewPlacements(
      box,
      Array.isArray(scenes) ? scenes : [],
      size,
    );
    const failures = [];
    const loaded = new Array(placements.length).fill(null);
    let next = 0;
    // At most PREVIEW_CONCURRENCY loads run at once; a failed one is skipped.
    const lane = async () => {
      while (next < placements.length) {
        const index = next++;
        signal.throwIfAborted();
        try {
          loaded[index] = {
            ...placements[index],
            image: await loadPreview(placements[index].url, signal),
          };
        } catch (error) {
          if (signal.aborted) throw error;
          failures.push(error);
        }
      }
    };
    try {
      const lanes = await Promise.allSettled(
        Array.from(
          { length: Math.min(PREVIEW_CONCURRENCY, placements.length) },
          lane,
        ),
      );
      const stopped = lanes.find((result) => result.status === 'rejected');
      if (stopped) throw stopped.reason;
      signal.throwIfAborted();
      const placed = loaded.filter(Boolean);
      if (!placed.length) {
        if (failures.length) throw failures[0];
        return { bytes: null, drawn: false };
      }
      const bytes = await drawPreviews(placed, size);
      signal.throwIfAborted();
      return { bytes, drawn: true };
    } finally {
      // Every decoded image is released, drawn or not.
      for (const entry of loaded) entry?.image?.close?.();
    }
  }

  async function handle(message) {
    const { id, type } = message ?? {};
    if (type === 'cancel') {
      running.get(id)?.abort();
      return;
    }
    if (type === 'thumbnail' && message.kind !== 'preview') {
      post({ id, ok: false, error: `Unknown thumbnail kind: ${message.kind}` });
      return;
    }
    const draw = new Map([
      ['tile', drawTile],
      ['thumbnail', drawThumbnail],
      ['export', drawExport],
    ]).get(type);
    if (!draw) {
      post({ id, ok: false, error: `Unknown request type: ${type}` });
      return;
    }
    const controller = new AbortController();
    running.set(id, controller);
    try {
      const { bytes, drawn, metresPerPixel } = await draw(
        message,
        controller.signal,
      );
      post(
        metresPerPixel === undefined
          ? { id, ok: true, bytes, drawn }
          : { id, ok: true, bytes, drawn, metresPerPixel },
        bytes ? [bytes] : [],
      );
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
