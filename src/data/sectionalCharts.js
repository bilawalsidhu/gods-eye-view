import { createImageryOverlayLayer } from './osmOverlays.js';
import { msg } from '../i18n/marker.js';
import { t } from '../i18n/index.js';

/**
 * @file The FAA's VFR sectional charts, draped on the globe or on the Google
 * Photorealistic tiles as the other raster overlays are (osmOverlays.js).
 *
 * The FAA serves the current edition (a new one every 56 days) as Web
 * Mercator tiles, keyless and open to any origin, levels 8 to 12 only. Two
 * things are done to them here, in `fetchTile`:
 *  - Over 3D tiles Cesium puts about one imagery tile on each piece of the
 *    model, whatever its size on screen, which blurs 256 px tiles. So one
 *    tile of this layer is drawn from the 4 x 4 chart tiles two levels finer.
 *  - Around the charts the FAA fills its tiles with one flat grey-white.
 *    That filling is made see-through.
 * @module data/sectionalCharts
 */

const TILES =
  'https://tiles.arcgis.com/tiles/ssFJjBXIUyZDrSYZ/arcgis/rest/services/VFR_Sectional/MapServer/tile';
/** The FAA's coarsest and finest levels. */
const CHART_MIN = 8;
const CHART_MAX = 12;
const CHART_PX = 256;
/** Levels between a tile of this layer and the chart tiles it is drawn from. */
const MOSAIC = 2;
/** The farthest out the charts show: here a tile takes 8 x 8 chart tiles. */
const COARSEST = 5;
const TILE_PX = CHART_PX * 2 ** MOSAIC;
/**
 * Below this level a tile is averaged down to half size: the FAA's coarser
 * tiles are grainy, and from afar each is drawn smaller than it is.
 */
const FULL_SIZE_LEVEL = 9;
/** Tiles drawn at a time, each mostly 16 requests. */
const MOSAICS_AT_ONCE = 6;
/**
 * Level 8 boxes that hold every chart (x0, x1, y0, y1): the FAA answers
 * a flat tile everywhere else, so nothing is asked there.
 */
const COVERAGE = Object.freeze([
  [0, 42, 48, 118], // Alaska and Hawaii
  [37, 90, 84, 118], // the 48 states
  [243, 255, 76, 92], // the Aleutians past 180 degrees
  [227, 234, 113, 121], // Guam
  [2, 10, 134, 141], // American Samoa
]);

const OPACITY = Object.freeze({ light: 0.5, strong: 1 });

export const SECTIONAL_CHARTS = Object.freeze({
  id: 'sectional-charts',
  name: 'Sectional Charts',
  icon: 'map',
  source: 'FAA',
  credit:
    'Sectional charts: Federal Aviation Administration, Aeronautical Information Services · Not for navigation',
  what: msg('FAA charts for flying by sight, not for navigation'),
  zoomHint: msg('Over the United States · zoom in to see them'),
  zoomHintAboveM: 1_000_000,
});

/**
 * The chart tiles a tile of this layer is drawn from, each with its place and
 * size in px; none where there is no chart, or from too far out.
 * @param {{x: number, y: number, level: number}} tile
 */
export function chartTilesFor({ x, y, level }) {
  if (level < COARSEST) return [];
  const from = Math.min(CHART_MAX, Math.max(CHART_MIN, level + MOSAIC));
  const across = 2 ** (from - level);
  const size = TILE_PX / across;
  const shift = from - CHART_MIN;
  const parts = [];
  for (let dy = 0; dy < across; dy++)
    for (let dx = 0; dx < across; dx++) {
      const part = { level: from, x: x * across + dx, y: y * across + dy };
      const x8 = part.x >> shift;
      const y8 = part.y >> shift;
      if (
        COVERAGE.some(
          ([x0, x1, y0, y1]) => x8 >= x0 && x8 <= x1 && y8 >= y0 && y8 <= y1,
        )
      )
        parts.push({ ...part, left: dx * size, top: dy * size, size });
    }
  return parts;
}

/** The FAA's filling: one flat colour, where snow on a chart is pure white. */
const FILL = 253;
/** At least this bright: the chart's edge blurred into the filling. */
const NEARLY_WHITE = 236;
const EDGE_BLUR_PX = 8;

/**
 * Make the filling around the charts see-through, in place.
 * @param {Uint8ClampedArray} data RGBA pixels.
 * @param {number} width
 * @param {number} height
 * @returns {boolean} Whether any pixel changed.
 */
export function clearFilling(data, width, height) {
  const flat = (at) =>
    Math.abs(data[at * 4] - FILL) <= 1 &&
    Math.abs(data[at * 4 + 1] - FILL) <= 1 &&
    Math.abs(data[at * 4 + 2] - FILL) <= 1;
  const bright = (at) =>
    data[at * 4] >= NEARLY_WHITE &&
    data[at * 4 + 1] >= NEARLY_WHITE &&
    data[at * 4 + 2] >= NEARLY_WHITE;
  // The filling reaches the tile's edge: most tiles have none there.
  const last = width * (height - 1);
  let touches = false;
  for (let x = 0; x < width && !touches; x++)
    touches = flat(x) || flat(last + x);
  for (let at = 0; at < last && !touches; at += width)
    touches = flat(at) || flat(at + width - 1);
  if (!touches) return false;
  /** Whether `test` holds for each pixel beside `at`. */
  const besideAll = (at, test) => {
    const x = at % width;
    return (
      (x === 0 || test(at - 1)) &&
      (x === width - 1 || test(at + 1)) &&
      (at < width || test(at - width)) &&
      (at >= last || test(at + width))
    );
  };
  const gone = new Uint8Array(width * height);
  let edge = [];
  for (let at = 0; at < gone.length; at++)
    if (flat(at) && besideAll(at, flat)) {
      gone[at] = 1;
      edge.push(at);
    }
  if (!edge.length) return false;
  for (let step = 0; step < EDGE_BLUR_PX && edge.length; step++) {
    const next = [];
    const clear = (beside) => {
      if (!gone[beside] && bright(beside)) {
        gone[beside] = 1;
        next.push(beside);
      }
      return true;
    };
    for (const at of edge) besideAll(at, clear);
    edge = next;
  }
  for (let at = 0; at < gone.length; at++) if (gone[at]) data[at * 4 + 3] = 0;
  return true;
}

const canvasOf = (size, options) => {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  return [canvas, canvas.getContext('2d', options)];
};

const encoded = (canvas, type) =>
  new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        blob
          ? resolve(
              blob
                .arrayBuffer()
                .then((bytes) => ({ bytes, contentType: blob.type })),
            )
          : reject(new Error('Sectional tile could not be drawn')),
      type,
      0.95,
    );
  });

let clearTile = null;

/** Draw one tile of this layer from the FAA's (see the file comment). */
async function fetchChartTile({ tile, signal }) {
  const parts = chartTilesFor(tile);
  if (!parts.length) {
    clearTile ??= encoded(canvasOf(1)[0], 'image/png');
    return clearTile;
  }
  const [canvas, context] = canvasOf(TILE_PX);
  await Promise.all(
    parts.map(async ({ x, y, level, left, top, size }) => {
      const response = await fetch(`${TILES}/${level}/${y}/${x}`, { signal });
      if (response.status === 404) return;
      if (!response.ok) {
        const error = new Error(`Sectional tile answered ${response.status}`);
        error.statusCode = response.status;
        throw error;
      }
      const image = await createImageBitmap(await response.blob());
      const [chart, pen] = canvasOf(CHART_PX, { willReadFrequently: true });
      pen.drawImage(image, 0, 0);
      image.close();
      const pixels = pen.getImageData(0, 0, CHART_PX, CHART_PX);
      if (clearFilling(pixels.data, CHART_PX, CHART_PX))
        pen.putImageData(pixels, 0, 0);
      context.drawImage(chart, left, top, size, size);
    }),
  );
  signal.throwIfAborted();
  if (tile.level >= FULL_SIZE_LEVEL) return encoded(canvas, 'image/webp');
  const [half, averaged] = canvasOf(TILE_PX / 2);
  averaged.imageSmoothingQuality = 'high';
  averaged.drawImage(canvas, 0, 0, TILE_PX / 2, TILE_PX / 2);
  return encoded(half, 'image/webp');
}

/** The charts' imagery spec. */
export function sectionalChartsSpec() {
  return {
    kind: 'xyz',
    url: `${TILES}/{z}/{y}/{x}`,
    // Half the size drawn, so the globe asks for tiles a level finer.
    tileSize: TILE_PX / 2,
    // One past the finest detail: Cesium stops one short over 3D tiles.
    maxLevel: CHART_MAX - MOSAIC + 1,
    maxConcurrentRequests: MOSAICS_AT_ONCE,
    fetchTile: fetchChartTile,
    credit: { text: SECTIONAL_CHARTS.credit },
  };
}

/**
 * The Sectional Charts layer: a raster overlay with two strengths.
 * @param {{globeOf?: (viewer: object) => object|null}} [options]
 */
export function createSectionalChartsLayer(options) {
  let opacity = 'strong';
  let imagery = null;
  const layer = createImageryOverlayLayer(SECTIONAL_CHARTS, {
    ...options,
    specOf: sectionalChartsSpec,
    onAdded(added) {
      imagery = added;
      imagery.alpha = OPACITY[opacity];
    },
  });
  return Object.assign(layer, {
    zoomHintAboveM: SECTIONAL_CHARTS.zoomHintAboveM,
    setParams(params = {}) {
      if (!Object.hasOwn(OPACITY, params.opacity)) return;
      opacity = params.opacity;
      if (imagery) imagery.alpha = OPACITY[opacity];
    },
    getParams: () => ({ opacity }),
    getRowControls() {
      const chips = Object.keys(OPACITY).map((value) => ({
        id: `opacity-${value}`,
        label: value === 'light' ? t('Soft') : t('Vivid'),
        active: opacity === value,
        params: { opacity: value },
      }));
      return {
        chips,
        summary: { settings: [{ id: 'opacity', label: t('OPACITY'), chips }] },
      };
    },
  });
}
