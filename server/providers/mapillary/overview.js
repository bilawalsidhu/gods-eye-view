import { PbfReader } from 'pbf';
import { VectorTile, VectorTileFeature } from '@mapbox/vector-tile';
import {
  addTileCell,
  binTilePoints,
} from '../../../src/layers/streetLevel/tileMath.js';
import {
  mapillaryToken,
  refusedNow,
  fetchMapillaryTile,
  TileUpstreamError,
} from './tiles.js';

/**
 * The `overview` layer is in z0–5 tiles. z3 is 64 tiles worldwide, each
 * ~1.2 km per tile unit at the equator: city resolution in few requests.
 */
export const OVERVIEW_ZOOM = 3;
/** Points are counted per cell of this many degrees. */
const OVERVIEW_CELL_DEG = 0.25;
/** A low-zoom tile is small; anything past this is wrong. */
const OVERVIEW_TILE_MAX_BYTES = 16 * 1024 * 1024;
// A z3 tile normally carries far fewer points.
const OVERVIEW_TILE_MAX_POINTS = 1_000_000;
const OVERVIEW_CONCURRENCY = 4;
const OVERVIEW_PARTIAL_TTL_MS = 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 30_000;
/** Coverage at world scale changes slowly. */
const OVERVIEW_TTL_MS = 6 * 60 * 60 * 1000;
/** The whole build stops here: unanswered tiles count as failed. */
export const OVERVIEW_BUILD_DEADLINE_MS = 90_000;
/** After a failed build (not a 429) no new one starts for this long. */
const OVERVIEW_FAILURE_COOLDOWN_MS = 5 * 60 * 1000;
/** Bound on the cells answered, densest kept. */
const OVERVIEW_MAX_CELLS = 20_000;
// About a quarter of the 0.25° world grid. Any cells omitted during the build make it partial.
const OVERVIEW_BUILD_MAX_CELLS = 250_000;

/** Decode type and geometry without reading the feature's property tags. */
function geometryOnlyFeature(layer, index) {
  const pbf = layer._pbf;
  pbf.pos = layer._features[index];
  const length = pbf.readVarint();
  const end = pbf.pos + length;
  if (end > pbf.length) throw new Error('Incomplete vector tile feature');
  const feature = Object.create(VectorTileFeature.prototype);
  Object.assign(feature, { _pbf: pbf, _geometry: -1, type: 0 });
  while (pbf.pos < end) {
    const tag = pbf.readVarint();
    if (tag === 24) feature.type = pbf.readVarint();
    else {
      if (tag === 34) feature._geometry = pbf.pos;
      pbf.skip(tag);
    }
    if (pbf.pos > end) throw new Error('Incomplete vector tile field');
  }
  return feature;
}

/**
 * Count a tile's `overview` points into `cells` (key → [lonSum, latSum, n]).
 * @param {Uint8Array} bytes
 * @param {{x: number, y: number, z: number}} address
 * @param {Map<string, number[]>} cells
 * @param {number} [maxCells] Build-wide cap.
 * @returns {boolean} Whether a new cell was omitted.
 */
export function countOverviewPoints(
  bytes,
  { x, y, z },
  cells,
  maxCells = OVERVIEW_BUILD_MAX_CELLS,
) {
  if (!bytes?.length) return false;
  const layer = new VectorTile(new PbfReader(bytes)).layers.overview;
  if (!layer) return false;
  if (layer.length > OVERVIEW_TILE_MAX_POINTS)
    throw new TileUpstreamError(
      502,
      'Mapillary overview tile has too many features',
    );
  const local = new Map();
  let added = 0;
  let dropped = false;
  try {
    binTilePoints(
      layer,
      { x, y, z },
      {
        cellDegrees: OVERVIEW_CELL_DEG,
        maxPoints: OVERVIEW_TILE_MAX_POINTS,
        featureAt: (i) => geometryOnlyFeature(layer, i),
        includePoint: ({ x, y }, extent) =>
          x >= 0 && y >= 0 && x < extent && y < extent,
        addPoint(key, lon, lat) {
          const seen = local.has(key) || cells.has(key);
          if (!seen && cells.size + added >= maxCells) {
            dropped = true;
            return;
          }
          addTileCell(local, key, lon, lat);
          if (!seen) added++;
        },
      },
    );
  } catch (error) {
    throw new TileUpstreamError(
      502,
      error.message === 'Vector tile point limit exceeded'
        ? 'Mapillary overview tile has too many points'
        : 'Unreadable Mapillary overview tile',
    );
  }
  for (const [key, sums] of local) {
    const cell = cells.get(key);
    if (cell) {
      cell[0] += sums[0];
      cell[1] += sums[1];
      cell[2] += sums[2];
    } else cells.set(key, sums);
  }
  return dropped;
}

/** Cells as `[lon, lat, count]` at their points' mean, densest first. */
export function compactCells(cells) {
  const out = [];
  for (const [lonSum, latSum, n] of cells.values())
    out.push([
      Math.round((lonSum / n) * 1000) / 1000,
      Math.round((latSum / n) * 1000) / 1000,
      n,
    ]);
  out.sort((a, b) => b[2] - a[2]);
  return out.slice(0, OVERVIEW_MAX_CELLS);
}

/**
 * Every z3 tile, a few at a time, counted into cells. A refusal (401/403/429)
 * stops the build; any other tile failure is skipped unless all fail.
 */
async function buildOverview(token, fetchImpl) {
  const controller = new AbortController();
  const deadline = setTimeout(
    () => controller.abort(),
    OVERVIEW_BUILD_DEADLINE_MS,
  );
  const side = 2 ** OVERVIEW_ZOOM;
  const queue = [];
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) queue.push({ x, y, z: OVERVIEW_ZOOM });
  const total = queue.length;
  const cells = new Map();
  let failed = 0;
  let overflowed = false;
  let fatal = null;
  async function worker() {
    while (queue.length && !fatal && !controller.signal.aborted) {
      if (mapillaryToken() !== token) {
        fatal ??= new TileUpstreamError(503, 'Mapillary token changed');
        controller.abort();
        break;
      }
      // A 429 on the tile route holds the build too.
      const held = refusedNow(token);
      if (held) {
        fatal ??= held;
        controller.abort();
        break;
      }
      const address = queue.shift();
      try {
        const bytes = await fetchMapillaryTile(address, {
          token,
          fetchImpl,
          signal: controller.signal,
          timeoutMs: FETCH_TIMEOUT_MS,
          maxBytes: OVERVIEW_TILE_MAX_BYTES,
          label: 'Mapillary overview tile',
        });
        if (countOverviewPoints(bytes, address, cells)) overflowed = true;
      } catch (error) {
        const status = error instanceof TileUpstreamError ? error.status : 0;
        if (status === 401 || status === 403 || status === 429) {
          fatal ??= error;
          controller.abort();
        } else failed++;
      }
    }
  }
  try {
    await Promise.all(
      Array.from({ length: OVERVIEW_CONCURRENCY }, () => worker()),
    );
  } finally {
    clearTimeout(deadline);
  }
  if (fatal) throw fatal;
  // Tiles the deadline left unasked count as failed.
  failed += queue.length;
  if (failed === total)
    throw new TileUpstreamError(502, 'Mapillary overview tiles failed');
  return {
    zoom: OVERVIEW_ZOOM,
    cellDeg: OVERVIEW_CELL_DEG,
    cells: compactCells(cells),
    partial: failed > 0 || overflowed || cells.size > OVERVIEW_MAX_CELLS,
  };
}

/** @type {{token: string, expiresAt: number, value: object}|null} */
let cached = null;
/** @type {{token: string, promise: Promise<object>}|null} */
let building = null;
/** A failed build's cooldown. A 429 uses the shared tile hold.
 * @type {{token: string, until: number, status: number}|null} */
let refusal = null;

/**
 * The world's Mapillary coverage as cells, from memory or built once from
 * the z3 tiles. `{configured: false, cells: []}` without a token.
 * @param {{fetchImpl?: Function, now?: () => number}} [options]
 */
export async function getOverview({
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = Date.now,
} = {}) {
  const token = mapillaryToken();
  if (!token) return { configured: false, cells: [] };
  if (cached?.token === token && now() < cached.expiresAt) return cached.value;
  // A 429 on the tile route holds the overview too.
  const rateLimited = refusedNow(token);
  if (rateLimited) throw rateLimited;
  if (refusal?.token === token && refusal.until > now())
    throw new TileUpstreamError(
      refusal.status,
      undefined,
      String(Math.ceil((refusal.until - now()) / 1000)),
    );
  if (building?.token !== token) {
    const promise = buildOverview(token, fetchImpl)
      .then((result) => {
        const value = { configured: true, ...result };
        // A build for a token since replaced answers its callers only.
        if (mapillaryToken() !== token) return value;
        // A partial answer is kept for an hour, not the full TTL.
        cached = {
          token,
          expiresAt:
            now() +
            (result.partial ? OVERVIEW_PARTIAL_TTL_MS : OVERVIEW_TTL_MS),
          value,
        };
        return value;
      })
      .catch((error) => {
        const status = error instanceof TileUpstreamError ? error.status : 502;
        if (mapillaryToken() !== token) throw error;
        // Several tiles can have been refused before the build stopped.
        if (status === 429) throw refusedNow(token) ?? error;
        // Other failures hold off only the next overview build.
        refusal = {
          token,
          status,
          until: now() + OVERVIEW_FAILURE_COOLDOWN_MS,
        };
        // The first answer carries the wait too, as the held ones do.
        if (status !== 401 && status !== 403)
          throw new TileUpstreamError(
            status,
            error?.message,
            String(OVERVIEW_FAILURE_COOLDOWN_MS / 1000),
          );
        throw error;
      })
      .finally(() => {
        if (building?.promise === promise) building = null;
      });
    building = { token, promise };
  }
  return building.promise;
}

/** Test seam: forget the cached overview. */
export function _resetOverviewForTest() {
  cached = null;
  building = null;
  refusal = null;
}
