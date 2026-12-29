/**
 * COG worker requests:
 * { id, type: 'tile', tile, scenes, display? }, { id, type: 'thumbnail', box, scenes, size },
 * { id, type: 'export', box, scenes, credit, scale, display? }, { id, type: 'cancel' }.
 * Replies: { id, ok: true, bytes, drawn } or { id, ok: false } with error or cancelled: true.
 */
import GeoTIFF from 'geotiff';
import { readResponseBytesCapped } from '../../sources/httpBody.js';
import { createLru } from '../../data/lru.js';
import {
  createByteCache,
  createFlight,
  createRangeLimiter,
  createRangeSource,
} from './cogSource.js';
import {
  clearNoData,
  exportGeometry,
  pngWithText,
  previewPlacements,
  renderBox,
  renderTile,
} from './cogTiles.js';
import {
  clippedShare,
  isBrightScene,
  paintBandsRgb,
  paintIndex,
  paintReflectance,
} from './tone.js';
import { S2_BAND_ASSETS, boxKey, boxSideKm } from './model.js';
import {
  cloudMask,
  cloudShare,
  countAt,
  projectSamples,
  samplePoints,
  SCL_NODATA,
  sclLevel,
} from './sclCloud.js';
import { withRetry } from './retryFetch.js';

/** The global fetch, asking again when a host says it is busy. */
const fetchWithRetry = withRetry((...args) => globalThis.fetch(...args));

// Eight scenes of a day, each opened as a TCI or as three reflectance bands.
// Cloud masks (SCL) take slots from the same files.
const OPEN_LIMIT = 24;
// Clipped shares of scene previews, by URL.
const PREVIEW_SHARES = 256;
// A preview that has not answered by then counts as no evidence of bright ground.
const PREVIEW_DEADLINE_MS = 5_000;
// Tone decisions of recent days, by their scenes.
const DAY_TONES = 64;
/** Days' cloud over a box, by their scenes and the box. */
const SITE_CLOUDS = 512;
// Compressed blocks of all open files share 32 MiB. Each read holds the blocks it needs.
const BLOCK_CACHE_BYTES = 32 * 1024 * 1024;
// Decoded tiles across all levels share 48 MiB.
const DECODED_CACHE_BYTES = 48 * 1024 * 1024;
// A real TCI tile is 1024 x 1024 x 3 = 3 MiB. Bounding a malformed stream during inflation needs a custom decoder.
const MAX_DECODED_TILE_BYTES = 16 * 1024 * 1024;
// A TCI holds a few hundred internal tiles across its levels.
const MAX_BLOCKS_PER_FILE = 65536;
const MAX_IMAGES = 16;
const MAX_WINDOW_PIXELS = 4096 * 4096;
const MAX_TILES_PER_READ = 64;
const PREVIEW_MAX_BYTES = 2 * 1024 * 1024;
// An export loads at most 24 MiB of compressed tiles ahead of its bands.
// This must stay well below BLOCK_CACHE_BYTES so blocks survive until their bands read them.
const PREFETCH_BYTES = 24 * 1024 * 1024;
const PREVIEW_MAX_PIXELS = 1024 * 1024;
const TILE_SIZE = 256;
// A Sentinel-2 preview is about 343 px across a 109.8 km tile: 320 m a pixel.
const PREVIEW_METRES = 320;
// GeoTIFF GTRasterTypeGeoKey: the tie point is a pixel centre.
const RASTER_PIXEL_IS_POINT = 2;
// TIFF NewSubfileType bit of a transparency mask.
const SUBFILE_MASK = 4;

/** geotiff 2.1.3 getTileOrStrip(x,y,sample,decoder,signal) resolves {x,y,sample,data}. */
export function cacheDecodedTiles(image, prefix, cache) {
  if (typeof image.getTileOrStrip !== 'function') return;
  const read = image.getTileOrStrip.bind(image);
  const flights = new Map();
  image.getTileOrStrip = async (x, y, sample, decoder, signal) => {
    signal?.throwIfAborted();
    const key = [prefix, x, y, sample].join('|');
    const cached = cache.get(key);
    if (cached) return cached;
    let flight = flights.get(key);
    if (!flight) {
      const expected =
        image.getTileWidth() * image.getTileHeight() * image.getBytesPerPixel();
      if (expected > MAX_DECODED_TILE_BYTES)
        throw new Error('Decoded COG tile too large');
      const forget = () => {
        if (flights.get(key) === flight) flights.delete(key);
      };
      flight = createFlight(async (own) => {
        const tile = await read(x, y, sample, decoder, own);
        if (tile.data.byteLength > expected)
          throw new Error('Decoded COG tile too large');
        if (tile.data.byteLength) cache.set(key, tile, tile.data.byteLength);
        return tile;
      }, forget);
      flights.set(key, flight);
      flight.promise.then(forget, forget);
    }
    return flight.join(signal);
  };
}

function allSamplesAre(values, expected) {
  return typeof values === 'number'
    ? values === expected
    : values.every((value) => value === expected);
}

/**
 * Finest image followed by reduced-resolution overviews sharing its origin:
 * 8-bit RGB, with `band` one unsigned 16-bit sample (a reflectance band), or
 * with `classes` one unsigned 8-bit sample (the scene classification).
 */
export async function levelsOf(
  tiff,
  onImage,
  { band = false, classes = false } = {},
) {
  const full = await tiff.getImage(0);
  const fullWidth = full.getWidth();
  const [resX, resY] = full.getResolution();
  const [x, y] = full.getOrigin();
  const geoKeys = full.getGeoKeys?.() ?? {};
  const origin =
    geoKeys.GTRasterTypeGeoKey === RASTER_PIXEL_IS_POINT
      ? [x - Math.abs(resX) / 2, y + Math.abs(resY) / 2]
      : [x, y];
  const levels = [];
  let blocks = 0;
  for (let i = 0; i < MAX_IMAGES; i++) {
    let image;
    try {
      image = i ? await tiff.getImage(i) : full;
    } catch (error) {
      if (i && Number.isInteger(error.index)) break;
      throw error;
    }
    if (!image) break;
    const directory = image.fileDirectory;
    blocks += (directory.TileOffsets ?? directory.StripOffsets)?.length ?? 0;
    if (blocks > MAX_BLOCKS_PER_FILE)
      throw new Error('COG directory too large');
    const width = image.getWidth(),
      height = directory.ImageLength;
    const type = directory.NewSubfileType ?? 0;
    if (
      i &&
      (!(type & 1) ||
        type & SUBFILE_MASK ||
        width >= levels.at(-1).width ||
        Math.abs(
          height - (full.fileDirectory.ImageLength * width) / fullWidth,
        ) > 1)
    )
      continue;
    if (![1, 5, 8, 32946].includes(directory.Compression ?? 1))
      throw new Error('Unsupported COG compression');
    if (
      (band || classes
        ? directory.SamplesPerPixel !== 1
        : (directory.SamplesPerPixel ?? 3) < 3) ||
      !allSamplesAre(directory.BitsPerSample ?? 8, band ? 16 : 8) ||
      !allSamplesAre(directory.SampleFormat ?? 1, 1)
    )
      throw new Error('Unsupported COG samples');
    for (const size of [
      directory.TileWidth,
      directory.TileLength,
      directory.RowsPerStrip,
    ])
      if (size !== undefined && !(Number.isSafeInteger(size) && size > 0))
        throw new Error('Bad COG tile size');
    onImage?.(image, i);
    // Overviews are not exact halves (10980 → 1373 px is 79.97 m).
    levels.push({
      pixelSize: Math.abs(resX) * (fullWidth / width),
      width,
      height,
      origin,
      image,
    });
  }
  return { epsg: geoKeys.ProjectedCSTypeGeoKey ?? null, levels };
}

/** Whether a window of an image is more than one read may take. */
function windowTooLarge(image, [x0, y0, x1, y1]) {
  if ((x1 - x0) * (y1 - y0) > MAX_WINDOW_PIXELS) return true;
  if (!image.getTileWidth || !image.getTileHeight) return false;
  const tw = image.getTileWidth();
  const th = image.getTileHeight();
  return (
    (Math.ceil(x1 / tw) - Math.floor(x0 / tw)) *
      (Math.ceil(y1 / th) - Math.floor(y0 / th)) >
    MAX_TILES_PER_READ
  );
}

/** A level's window in a band read at `factor` times its pixel size, rounded out. */
function bandWindow([x0, y0, x1, y1], factor) {
  return factor === 1
    ? [x0, y0, x1, y1]
    : [
        Math.floor(x0 / factor),
        Math.floor(y0 / factor),
        Math.ceil(x1 / factor),
        Math.ceil(y1 / factor),
      ];
}

/**
 * A band read at `factor` times the level's pixel size, upsampled nearest
 * neighbour to the level's window.
 */
function upsample(raster, [x0, y0, x1, y1], factor) {
  if (factor === 1) return raster;
  const [bx0, by0] = bandWindow([x0, y0, x1, y1], factor);
  const width = x1 - x0;
  const height = y1 - y0;
  const out = new raster.constructor(width * height);
  for (let row = 0; row < height; row++) {
    const from = (Math.floor((y0 + row) / factor) - by0) * raster.width;
    for (let col = 0; col < width; col++)
      out[row * width + col] =
        raster[from + Math.floor((x0 + col) / factor) - bx0];
  }
  return out;
}

/**
 * The levels of a scene opened as several band files: the finest band's
 * levels, each with every band's image at the same pixel size or, for a band
 * at half the resolution (a 20 m band beside a 10 m one), the image with half
 * the width and its `factor` 2. Levels a band cannot match are left out.
 * Throws when the finest level cannot be matched.
 * @param {{ levels: Array<{ width: number, image: object }> }[]} files
 */
export function matchBandLevels(files) {
  const reference = files.reduce((finest, file) =>
    file.levels[0].width > finest.levels[0].width ? file : finest,
  );
  const levels = [];
  for (const level of reference.levels) {
    const matched = files.map((file) => {
      const same = file.levels.find(({ width }) => width === level.width);
      if (same) return { image: same.image, factor: 1 };
      const half = file.levels.find(
        ({ width }) => Math.abs(width * 2 - level.width) <= 1,
      );
      return half ? { image: half.image, factor: 2 } : null;
    });
    if (matched.every(Boolean))
      levels.push({
        ...level,
        images: matched.map(({ image }) => image),
        factors: matched.map(({ factor }) => factor),
      });
    else if (!levels.length) throw new Error('Band COGs differ');
  }
  return levels;
}

/**
 * `cogTiles.js` reader: the window of one level at native size, one array
 * per band. The renderer verifies the returned band count and dimensions.
 * A level with `images` is reflectance bands, read side by side (a coarser
 * band upsampled to the level's window) and painted by the level's `paint`,
 * true colour through the tone curve by default.
 */
export async function readWindow(scene, { overview, window, signal }) {
  const { image, images, factors, paint } = scene.levels[overview];
  if (images) {
    const windows = images.map((_, i) => bandWindow(window, factors?.[i] ?? 1));
    if (images.some((band, i) => windowTooLarge(band, windows[i])))
      throw new Error('COG window too large');
    const rasters = await Promise.all(
      images.map((band, i) =>
        band.readRasters({
          window: windows[i],
          samples: [0],
          interleave: false,
          signal,
        }),
      ),
    );
    return {
      bands: rasters.map((raster, i) =>
        upsample(
          Object.assign(raster[0], { width: raster.width }),
          window,
          factors?.[i] ?? 1,
        ),
      ),
      width: window[2] - window[0],
      height: window[3] - window[1],
      paint: paint ?? paintReflectance,
    };
  }
  if (windowTooLarge(image, window)) throw new Error('COG window too large');
  const rasters = await image.readRasters({
    window,
    samples: [0, 1, 2],
    interleave: false,
    signal,
  });
  return { bands: rasters, width: rasters.width, height: rasters.height };
}

/**
 * The internal tiles (or strips) of a geotiff 2.1.3 image under a window, as
 * its getTileOrStrip(x, y, sample) reads them: `{ x, y, sample, offset,
 * length }`, each RGB sample's own tile when the image is planar.
 */
export function tileSlices(image, [x0, y0, x1, y1]) {
  const directory = image.fileDirectory ?? {};
  const tiled = Boolean(directory.TileOffsets);
  const offsets = tiled ? directory.TileOffsets : directory.StripOffsets;
  const counts = tiled ? directory.TileByteCounts : directory.StripByteCounts;
  const tileWidth = image.getTileWidth?.();
  const tileHeight = image.getTileHeight?.();
  if (!offsets || !counts || !(tileWidth > 0) || !(tileHeight > 0)) return [];
  const across = Math.ceil(image.getWidth() / tileWidth);
  const down = Math.ceil(directory.ImageLength / tileHeight);
  const samples =
    directory.PlanarConfiguration === 2
      ? Math.min(directory.SamplesPerPixel ?? 1, 3)
      : 1;
  const slices = [];
  for (let sample = 0; sample < samples; sample++)
    for (
      let y = Math.floor(y0 / tileHeight);
      y < Math.ceil(y1 / tileHeight);
      y++
    )
      for (
        let x = Math.floor(x0 / tileWidth);
        x < Math.ceil(x1 / tileWidth);
        x++
      ) {
        const index = (sample * down + y) * across + x;
        const offset = offsets[index];
        const length = counts[index];
        if (Number.isSafeInteger(offset) && Number.isSafeInteger(length))
          slices.push({ x, y, sample, offset, length });
      }
  return slices;
}

/**
 * Opener with a least-recently-used cache of `limit` GeoTIFFs by URL; a
 * failed open is not kept.
 * @param {(url: string) => Promise<object>} open
 * @param {number} [limit]
 * @returns {(url: string) => Promise<object>}
 */
export function createOpenCache(open, limit = OPEN_LIMIT) {
  const cache = createLru(limit);
  const cachedOpen = (url) => {
    const hit = cache.get(url);
    if (hit) return hit;
    const entry = Promise.resolve().then(() => open(url));
    cache.set(url, entry);
    entry.catch(() => {
      if (cache.get(url) === entry) cache.delete(url);
    });
    return entry;
  };
  cachedOpen.forget = (url) => cache.delete(url);
  return cachedOpen;
}

export function createCogOpener({
  fetchImpl = withRetry((...args) => globalThis.fetch(...args)),
  // A cloud mask's few small reads go ahead of queued image reads, so a
  // large drape cannot hold back the day's cloud figure.
  urgent = (url) => /\/SCL\.tif$/.test(url),
} = {}) {
  const blocks = createByteCache(BLOCK_CACHE_BYTES);
  const limiter = createRangeLimiter();
  const pending = new Map();
  return createOpenCache((url) =>
    GeoTIFF.fromSource(
      createRangeSource(url, {
        fetchImpl,
        blocks,
        limiter,
        pending,
        urgent: urgent(url),
      }),
    ),
  );
}

async function pngBytes(canvas) {
  return (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer();
}

/** RGBA pixels as PNG bytes. */
async function encodePngCanvas(rgba, width, height) {
  const canvas = new OffscreenCanvas(width, height);
  canvas
    .getContext('2d')
    .putImageData(new ImageData(rgba, width, height), 0, 0);
  return pngBytes(canvas);
}

/** Previews fetched and decoded at once. */
const PREVIEW_CONCURRENCY = 4;

/** The size declared by the JPEG frame before the compressed scan. */
function jpegSize(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const u16 = (offset) => (bytes[offset] << 8) | bytes[offset + 1];
  let i = 2;
  while (i < bytes.length && bytes[i++] === 0xff) {
    while (bytes[i] === 0xff) i++;
    const marker = bytes[i++];
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (i + 2 > bytes.length) break;
    const length = u16(i);
    if (length < 2 || i + length > bytes.length) break;
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      ![0xc4, 0xc8, 0xcc].includes(marker)
    ) {
      if (length < 8) break;
      const height = u16(i + 3);
      const width = u16(i + 5);
      return width && height ? { width, height } : null;
    }
    i += length;
  }
  return null;
}

/**
 * A scene preview (a small JPEG, its dimensions checked before decoding) as a decoded canvas with its no-data pixels
 * transparent; the decoded bitmap is released at once.
 */
async function loadPreviewImage(url, signal) {
  const response = await fetchWithRetry(url, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const bytes = await readResponseBytesCapped(
    response,
    PREVIEW_MAX_BYTES,
    signal,
  ).catch((error) => {
    if (error.code === 'RESPONSE_TOO_LARGE')
      throw new Error('Preview too large');
    throw error;
  });
  const size = jpegSize(bytes);
  if (!size || size.width * size.height > PREVIEW_MAX_PIXELS)
    throw new Error('Preview too large');
  const bitmap = await createImageBitmap(new Blob([bytes]));
  try {
    if (bitmap.width * bitmap.height > PREVIEW_MAX_PIXELS)
      throw new Error('Preview too large');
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
  for (const { image, pieces } of placed) {
    for (const {
      rect: [x0, y0, x1, y1],
      transform: [a, b, c, d, e, f],
    } of pieces) {
      context.save();
      context.beginPath();
      context.rect(x0, y0, x1 - x0, y1 - y0);
      context.clip();
      context.setTransform(
        a / image.width,
        b / image.width,
        c / image.height,
        d / image.height,
        e,
        f,
      );
      context.drawImage(image, 0, 0);
      context.restore();
    }
  }
  return pngBytes(canvas);
}

/**
 * The export's canvas: bands of the image put from the top, then the footer
 * text on a dark strip, encoded as PNG.
 * @param {object} geometry Image placement, full canvas dimensions and footer layout.
 */
function createExportCanvas({
  width,
  left,
  canvasWidth,
  canvasHeight,
  footer: layout,
}) {
  const canvas = new OffscreenCanvas(canvasWidth, canvasHeight);
  const context = canvas.getContext('2d');
  return {
    putBand(rgba, top, rows) {
      context.putImageData(new ImageData(rgba, width, rows), left, top);
    },
    drawFooter(lines) {
      context.fillStyle = '#111';
      context.fillRect(0, layout.top, canvasWidth, layout.height);
      context.fillStyle = '#eee';
      context.font = `${layout.fontPx}px sans-serif`;
      context.textBaseline = 'top';
      lines.forEach((text, i) => {
        const { x, y } = layout.lines[i];
        context.fillText(String(text ?? ''), x, y, layout.maxWidth);
      });
    },
    async encode() {
      return pngBytes(canvas);
    },
  };
}

const BAND_ASSETS = ['red', 'green', 'blue'];

/**
 * A tile request's `display` (a `bands` preset) as `{ bands, paint }`, or
 * null when there is none or it names a band or op the worker does not read.
 */
function bandsDisplay(display) {
  const bands = display?.bands;
  if (
    !Array.isArray(bands) ||
    !bands.every((name) => Object.hasOwn(S2_BAND_ASSETS, name))
  )
    return null;
  if (display.op === 'rgb' && bands.length === 3)
    return { bands, paint: paintBandsRgb };
  if (display.op === 'nd' && bands.length === 2 && Array.isArray(display.ramp))
    try {
      return { bands, paint: paintIndex(display.ramp) };
    } catch {
      return null;
    }
  return null;
}

/** The promise's value, unless the signal aborts first. */
function untilAborted(promise, signal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const leave = () => reject(signal.reason);
    signal.addEventListener('abort', leave, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', leave);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', leave);
        reject(error);
      },
    );
  });
}

/** Whether a granule lists the named reflectance bands (true colour's three by default). */
function hasBands(granule, names = BAND_ASSETS) {
  return names.every((name) => typeof granule.assets?.[name] === 'string');
}

/** The granules of a request that have a TCI to draw. */
function listedScenes(scenes) {
  return (Array.isArray(scenes) ? scenes : []).filter(
    (granule) => typeof granule?.assets?.visual === 'string',
  );
}

/** Percent of a scene preview's pixels that are clipped (see tone.js). */
async function measurePreview(url, signal) {
  const canvas = await loadPreviewImage(url, signal);
  const { width, height } = canvas;
  return clippedShare(
    canvas.getContext('2d').getImageData(0, 0, width, height).data,
  );
}

/**
 * The worker's request handler, with reading, encoding and posting injected.
 * @param {object} [options]
 * @param {(url: string) => Promise<object>} [options.open]  URL → GeoTIFF
 * @param {(rgba: Uint8ClampedArray, width: number, height: number)
 *   => Promise<ArrayBuffer>} [options.encodePng]
 * @param {(url: string, signal: AbortSignal) => Promise<object>}
 *   [options.loadPreview] URL → decoded preview image
 * @param {(url: string, signal: AbortSignal) => Promise<number | null>}
 *   [options.previewShare] URL → percent of the preview's pixels that are
 *   clipped (see tone.js)
 * @param {number} [options.previewDeadlineMs] how long a preview may take
 * @param {(placed: object[], size: number) => Promise<ArrayBuffer>}
 *   [options.drawPreviews] placed images, each with its pieces → PNG bytes
 * @param {(geometry: object) => { putBand: Function,
 *   drawFooter: Function, encode: () => Promise<ArrayBuffer> }}
 *   [options.exportCanvas] the export's canvas
 * @param {(message: object, transfer?: Transferable[]) => void} options.post
 * @returns {{ handle: (message: object) => Promise<void> }}
 */
export function createCogHandler({
  open = createCogOpener(),
  encodePng = encodePngCanvas,
  loadPreview = loadPreviewImage,
  previewShare = measurePreview,
  previewDeadlineMs = PREVIEW_DEADLINE_MS,
  drawPreviews = drawPreviewCanvas,
  exportCanvas = createExportCanvas,
  post,
}) {
  const running = new Map();
  const opened = new WeakMap();
  const decoded = createByteCache(DECODED_CACHE_BYTES);
  const prefixes = new WeakMap();
  const shares = createLru(PREVIEW_SHARES);
  const tones = createLru(DAY_TONES);
  const siteClouds = createLru(SITE_CLOUDS);
  function levelsFor(tiff, url, options) {
    if (!opened.has(tiff)) {
      const value = levelsOf(
        tiff,
        (image, index) => {
          prefixes.set(image, url + '|' + index);
          // Class blocks are counted once and let go, never kept decoded.
          if (!options?.classes)
            cacheDecodedTiles(image, url + '|' + index, decoded);
        },
        options,
      );
      opened.set(tiff, value);
      value.catch(() => {
        opened.delete(tiff);
        open.forget?.(url);
      });
    }
    return opened.get(tiff);
  }

  /**
   * A preview's clipped share, measured once. A failure or a preview past
   * the deadline answers null and is not kept.
   */
  function shareOf(url) {
    let entry = shares.get(url);
    if (!entry) {
      const controller = new AbortController();
      let timer;
      const late = new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('Preview timed out'));
        }, previewDeadlineMs);
      });
      entry = Promise.race([
        Promise.resolve().then(() => previewShare(url, controller.signal)),
        late,
      ])
        .catch(() => {
          if (shares.get(url) === entry) shares.delete(url);
          return null;
        })
        .finally(() => clearTimeout(timer));
      shares.set(url, entry);
    }
    return entry;
  }

  /**
   * Whether a day is drawn from its reflectance bands: when any of its
   * scenes with bands has a preview that clips at least 10 points beyond its
   * cloud cover (bright ground the TCI flattens). The day is decided once,
   * on its first request, so its tiles and its export match; a request
   * cancelled meanwhile leaves without waiting.
   */
  function brightDay(listed, signal) {
    const measured = listed.filter(
      (granule) =>
        hasBands(granule) && typeof granule.assets.thumbnail === 'string',
    );
    if (!measured.length) return Promise.resolve(false);
    const key = listed.map((granule) => granule.assets.visual).join(' ');
    let tone = tones.get(key);
    if (!tone) {
      tone = anyBright(measured);
      tones.set(key, tone);
    }
    return untilAborted(tone, signal);
  }

  /** True once one scene's preview is bright, false when none is. */
  function anyBright(granules) {
    return new Promise((resolve) => {
      let left = granules.length;
      for (const granule of granules)
        shareOf(granule.assets.thumbnail).then((share) => {
          if (isBrightScene(share, granule.cloud)) resolve(true);
          else if (--left === 0) resolve(false);
        });
    });
  }

  /**
   * The listed scenes of one request. A failed open or read is collected in
   * failures and answers null, unless the request was aborted. On a `bright`
   * day a scene with bands is opened as its three bands, and with a `display`
   * (see bandsDisplay) a scene listing the preset's bands as those; one that
   * fails to open or read falls back to its TCI, unless `strict` (an
   * export's preset bands), where the failure is collected instead.
   */
  function sceneAccess(
    scenes,
    signal,
    bright = false,
    display = null,
    strict = false,
  ) {
    const listed = listedScenes(scenes);
    const failures = [];
    const skip = (error) => {
      if (signal.aborted) throw error;
      failures.push(error);
      return null;
    };
    const sameProjection = (epsg, granule) => {
      if (epsg != null && granule.epsg != null && epsg !== granule.epsg)
        throw new Error('COG projection differs from the catalog');
      return epsg ?? granule.epsg;
    };
    const openTci = async (granule) => {
      const url = granule.assets.visual;
      const { epsg, levels } = await levelsFor(await open(url), url);
      return { epsg: sameProjection(epsg, granule), levels };
    };
    const openBands = async (granule, names = BAND_ASSETS, paint) => {
      const files = await Promise.all(
        names.map(async (name) => {
          const url = granule.assets[name];
          return levelsFor(await open(url), url, { band: true });
        }),
      );
      const [first] = files;
      if (files.some(({ epsg }) => epsg !== first.epsg))
        throw new Error('Band COGs differ');
      let tci = null;
      return {
        epsg: sameProjection(first.epsg, granule),
        levels: matchBandLevels(files).map((level) =>
          paint ? { ...level, paint } : level,
        ),
        // The TCI shares the bands' grid, so a failed read can redo the same
        // window there.
        tci: () => (tci ??= openTci(granule)),
      };
    };
    const openScene = async (granule) => {
      try {
        if (display && hasBands(granule, display.bands))
          try {
            return await openBands(granule, display.bands, display.paint);
          } catch (error) {
            if (signal.aborted || strict) throw error;
          }
        else if (bright && hasBands(granule))
          try {
            return await openBands(granule);
          } catch (error) {
            if (signal.aborted) throw error;
          }
        return await openTci(granule);
      } catch (error) {
        return skip(error);
      }
    };
    const readOrFallBack = async (scene, options) => {
      try {
        return await readWindow(scene, options);
      } catch (error) {
        if (signal.aborted || !scene.tci || (strict && display))
          return skip(error);
        try {
          const tci = await scene.tci();
          const level = tci.levels[options.overview];
          const band = scene.levels[options.overview];
          if (level?.width !== band.width || level?.height !== band.height)
            throw error;
          return await readWindow(tci, options);
        } catch (fallback) {
          return skip(fallback);
        }
      }
    };
    return { listed, failures, openScene, readWindow: readOrFallBack };
  }

  /**
   * renderBox's prefetch: starts loading the compressed tiles under the
   * windows, in order, up to PREFETCH_BYTES, through each file's range
   * source. Tiles already decoded are skipped.
   */
  function prefetchWindows(requests, signal) {
    const bySource = new Map();
    let bytes = 0;
    const images = requests.flatMap(({ scene, overview, window }) => {
      const level = scene?.levels?.[overview];
      return (level?.images ?? [level?.image]).map((image, i) => ({
        image,
        window: bandWindow(window, level?.factors?.[i] ?? 1),
      }));
    });
    for (const { image, window } of images) {
      const source = image?.source;
      if (
        typeof source?.prefetch !== 'function' ||
        windowTooLarge(image, window)
      )
        continue;
      const prefix = prefixes.get(image);
      const entry = bySource.get(source) ?? { slices: [], offsets: new Set() };
      bySource.set(source, entry);
      for (const slice of tileSlices(image, window)) {
        if (entry.offsets.has(slice.offset)) continue;
        if (
          prefix &&
          decoded.get([prefix, slice.x, slice.y, slice.sample].join('|'))
        )
          continue;
        bytes += slice.length;
        if (bytes > PREFETCH_BYTES) break;
        entry.offsets.add(slice.offset);
        entry.slices.push(slice);
      }
      if (bytes > PREFETCH_BYTES) break;
    }
    return Promise.all(
      [...bySource]
        .filter(([, { slices }]) => slices.length)
        .map(([source, { slices }]) => source.prefetch(slices, signal)),
    );
  }

  async function drawTile({ tile, scenes, display }, signal) {
    const preset = bandsDisplay(display);
    // A preset's own bands set its look, so the bright-day test is skipped.
    const bright = preset
      ? false
      : await brightDay(listedScenes(scenes), signal);
    const access = sceneAccess(scenes, signal, bright, preset);
    const { rgba, drawn } = await renderTile({
      tile,
      scenes: access.listed,
      size: TILE_SIZE,
      readWindow: access.readWindow,
      openScene: access.openScene,
      signal,
    });
    if (access.failures.length && !drawn) throw access.failures[0];
    const bytes = drawn ? await encodePng(rgba, TILE_SIZE, TILE_SIZE) : null;
    signal.throwIfAborted();
    return { bytes, drawn };
  }

  /**
   * The box at native resolution up to about 4,000 px a side (see exportGeometry), drawn in row
   * bands onto one canvas, with the credit and scale in a footer below the
   * image and the credit in the PNG's `Copyright` text.
   */
  async function drawExport(
    { box, scenes, credit = '', scale = '', display },
    signal,
  ) {
    if (box && Number(box.west) > Number(box.east))
      throw new Error('An export cannot cross the dateline');
    const geometry = exportGeometry(box);
    if (!geometry) throw new Error('An export needs a box with an area');
    const { width, height, metresPerPixel } = geometry;
    // A bands preset draws the box as its tiles do (see drawTile), but a
    // band that fails fails the export rather than export true colour.
    const preset = bandsDisplay(display);
    const bright = preset
      ? false
      : await brightDay(listedScenes(scenes), signal);
    const access = sceneAccess(scenes, signal, bright, preset, true);
    const plan = sceneAccess(scenes, signal, bright, preset, true);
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
      planScene: plan.openScene,
      prefetch: prefetchWindows,
      signal,
      onBand(rgba, top, rows, drawn) {
        if (!drawn) return;
        canvas ??= exportCanvas(geometry);
        canvas.putBand(rgba, top, rows);
      },
    });
    if (access.failures.length) throw access.failures[0];
    if (!drawn) return { bytes: null, drawn: false };
    canvas.drawFooter([credit, scale]);
    const png = await canvas.encode();
    signal.throwIfAborted();
    const bytes = pngWithText(png, 'Copyright', credit).buffer;
    return { bytes, drawn: true };
  }

  /**
   * A box the previews would show at under half the thumbnail's detail is
   * drawn from the scenes' files instead, at the thumbnail's own scale, as
   * its tiles are. No-data stays transparent.
   */
  async function drawThumbnailFromFiles(box, scenes, size, metres, signal) {
    const bright = await brightDay(listedScenes(scenes), signal);
    const access = sceneAccess(scenes, signal, bright);
    const rgba = new Uint8ClampedArray(size * size * 4);
    const { drawn } = await renderBox({
      box,
      width: size,
      height: size,
      metresPerPixel: metres,
      scenes: access.listed,
      readWindow: access.readWindow,
      openScene: access.openScene,
      signal,
      onBand(band, top) {
        rgba.set(band, top * size * 4);
      },
    });
    if (access.failures.length && !drawn) throw access.failures[0];
    if (!drawn) return { bytes: null, drawn: false };
    const bytes = await encodePng(rgba, size, size);
    signal.throwIfAborted();
    return { bytes, drawn: true };
  }

  /** The scenes' previews placed in the box's square; a failed one is skipped. */
  async function drawThumbnail({ box, scenes, size = 256 }, signal) {
    const km = box && box.west <= box.east ? boxSideKm(box) : null;
    const metres = km ? (Math.max(km.width, km.height) * 1000) / size : NaN;
    if (metres > 0 && metres * 2 < PREVIEW_METRES)
      return drawThumbnailFromFiles(box, scenes, size, metres, signal);
    const placements = previewPlacements(
      box,
      Array.isArray(scenes) ? scenes : [],
      size,
    );
    const failures = [];
    const loaded = new Array(placements.length).fill(null);
    let next = 0;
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

  /**
   * Cloud over the box from the day's SCL files, with the grid of cloud
   * cells it counts: the first scene with a class at a sample point decides
   * it. A scene that fails is skipped; with
   * every scene failed, the first failure is thrown.
   */
  async function measureCloud({ box, scenes }, signal) {
    const masked = (Array.isArray(scenes) ? scenes : []).filter(
      (granule) => typeof granule?.assets?.scl === 'string',
    );
    if (!masked.length) throw new Error('No cloud mask');
    const key = [...masked.map((granule) => granule.id), boxKey(box)].join('|');
    const known = siteClouds.get(key);
    if (known) return { bytes: null, drawn: false, result: known };
    const points = samplePoints(box);
    const decided = new Uint8Array(points.count);
    const failures = [];
    for (const granule of masked) {
      signal.throwIfAborted();
      // Later scenes cannot change a point the earlier ones decided.
      if (!decided.includes(SCL_NODATA)) break;
      try {
        const url = granule.assets.scl;
        const { epsg, levels } = await levelsFor(await open(url), url, {
          classes: true,
        });
        const xy = projectSamples(points, epsg ?? granule.epsg);
        if (!xy) throw new Error('Unsupported cloud mask projection');
        const chosen = sclLevel(levels, xy);
        if (!chosen) continue;
        const level = levels[chosen.overview];
        const [values] = await level.image.readRasters({
          window: chosen.window,
          samples: [0],
          interleave: false,
          signal,
        });
        countAt(
          points,
          xy,
          {
            window: chosen.window,
            pixelSize: level.pixelSize,
            origin: level.origin,
            values,
            width: chosen.window[2] - chosen.window[0],
          },
          decided,
        );
      } catch (error) {
        if (signal.aborted) throw error;
        failures.push(error);
      }
    }
    if (failures.length === masked.length) throw failures[0];
    const result = {
      ...cloudShare(decided),
      mask: cloudMask(decided, points.cols, points.rows),
    };
    // A day with a failed scene may be missing points; it is not kept.
    if (!failures.length) siteClouds.set(key, result);
    return { bytes: null, drawn: false, result };
  }

  const draws = new Map([
    ['tile', drawTile],
    ['thumbnail', drawThumbnail],
    ['export', drawExport],
    ['cloud', measureCloud],
  ]);

  async function handle(message) {
    const { id, type } = message ?? {};
    if (type === 'cancel') {
      running.get(id)?.abort();
      return;
    }
    const draw = draws.get(type);
    if (!draw) {
      post({ id, ok: false, error: `Unknown request type: ${type}` });
      return;
    }
    const controller = new AbortController();
    running.set(id, controller);
    try {
      const { bytes, drawn, result } = await draw(message, controller.signal);
      post(
        { id, ok: true, bytes, drawn, ...(result && { result }) },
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
