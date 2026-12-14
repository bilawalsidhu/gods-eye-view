import { PbfReader } from 'pbf';
import {
  addTileCell,
  binTilePoints,
  tileCellMeans,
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

/**
 * The tile's `overview` layer, indexed as VectorTile would but without
 * decoding the other layers or any property table, refused once its
 * features pass the cap.
 */
function readOverviewLayer(bytes) {
  const pbf = new PbfReader(bytes);
  let found = null;
  while (pbf.pos < pbf.length) {
    const tag = pbf.readVarint();
    if (tag !== 26) {
      pbf.skip(tag);
      continue;
    }
    const end = pbf.readVarint() + pbf.pos;
    if (end > pbf.length) throw new Error('Incomplete vector tile layer');
    const layer = {
      name: '',
      extent: 4096,
      length: 0,
      _pbf: pbf,
      _features: [],
    };
    while (pbf.pos < end) {
      const field = pbf.readVarint();
      if (field === 10) layer.name = pbf.readString();
      else if (
        field === 18 &&
        (layer.name === '' || layer.name === 'overview')
      ) {
        if (layer._features.length >= OVERVIEW_TILE_MAX_POINTS)
          throw new Error('Mapillary overview tile has too many features');
        layer._features.push(pbf.pos);
        pbf.skip(field);
      } else if (field === 40) layer.extent = pbf.readVarint();
      else pbf.skip(field);
    }
    layer.length = layer._features.length;
    if (layer.name === 'overview' && layer.length) found = layer;
  }
  return found;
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
  const layer = readOverviewLayer(bytes);
  if (!layer) return false;
  let dropped = false;
  binTilePoints(
    layer,
    { x, y, z },
    {
      cellDegrees: OVERVIEW_CELL_DEG,
      maxPoints: OVERVIEW_TILE_MAX_POINTS,
      includePoint: ({ x, y }, extent) =>
        x >= 0 && y >= 0 && x < extent && y < extent,
      addPoint(key, lon, lat) {
        if (!cells.has(key) && cells.size >= maxCells) {
          dropped = true;
          return;
        }
        addTileCell(cells, key, lon, lat);
      },
    },
  );
  return dropped;
}

/** Cells as `[lon, lat, count, pointLon, pointLat]`: the points' mean, their count and one real point, densest first. */
export function compactCells(cells) {
  const r = (v) => Math.round(v * 1000) / 1000;
  return tileCellMeans(cells)
    .map(([lon, lat, n, pointLon, pointLat]) => [
      r(lon),
      r(lat),
      n,
      r(pointLon),
      r(pointLat),
    ])
    .sort((a, b) => b[2] - a[2])
    .slice(0, OVERVIEW_MAX_CELLS);
}

/**
 * Every z3 tile, a few at a time, counted into cells. A refusal (401/403/429)
 * stops the build; any other tile failure is skipped unless all fail. Each
 * tile's cells are kept across builds for the token. Tiles no build has asked
 * yet go first, then the ones asked longest ago, answered or not: a tile that
 * keeps failing cannot hold back the others, and a slow upstream that cuts
 * every build short still reaches every tile over a few builds.
 */
async function buildOverview(token, fetchImpl, now) {
  if (tileStore?.token !== token)
    tileStore = { token, tiles: new Map(), askedAt: new Map() };
  const store = tileStore;
  for (const [key, tile] of store.tiles)
    if (now() - tile.at >= OVERVIEW_TTL_MS) store.tiles.delete(key);
  const controller = new AbortController();
  const deadline = setTimeout(
    () => controller.abort(),
    OVERVIEW_BUILD_DEADLINE_MS,
  );
  const side = 2 ** OVERVIEW_ZOOM;
  const queue = [];
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++)
      queue.push({ x, y, z: OVERVIEW_ZOOM, key: `${x}/${y}` });
  queue.sort(
    (a, b) =>
      (store.askedAt.get(a.key) ?? -Infinity) -
      (store.askedAt.get(b.key) ?? -Infinity),
  );
  const total = queue.length;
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
      const askedBefore = store.askedAt.get(address.key);
      store.askedAt.set(address.key, now());
      try {
        const bytes = await fetchMapillaryTile(address, {
          token,
          fetchImpl,
          signal: controller.signal,
          timeoutMs: FETCH_TIMEOUT_MS,
          maxBytes: OVERVIEW_TILE_MAX_BYTES,
        });
        // The build-wide cell budget counts the kept tiles too.
        let others = 0;
        for (const [key, tile] of store.tiles)
          if (key !== address.key) others += tile.cells.size;
        const cells = new Map();
        if (
          countOverviewPoints(
            bytes,
            address,
            cells,
            OVERVIEW_BUILD_MAX_CELLS - others,
          )
        )
          overflowed = true;
        store.tiles.set(address.key, { at: now(), cells });
      } catch (error) {
        const status = error instanceof TileUpstreamError ? error.status : 0;
        if (status === 401 || status === 403 || status === 429) {
          fatal ??= error;
          controller.abort();
        } else {
          failed++;
          // Cut short by the build (its deadline or another tile's refusal),
          // not by its own answer: the tile keeps its place in the rotation.
          if (controller.signal.aborted) {
            if (askedBefore === undefined) store.askedAt.delete(address.key);
            else store.askedAt.set(address.key, askedBefore);
          }
        }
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
  // With no tile answered this build, the tiles kept from earlier builds
  // still answer, as partial; with none kept, the build failed.
  if (failed === total && store.tiles.size === 0)
    throw new TileUpstreamError(502, 'Mapillary overview tiles failed');
  // Tiles are keyed by address: each counts once; a cell straddling two
  // tiles sums both.
  const cells = new Map();
  for (const tile of store.tiles.values())
    for (const [key, sums] of tile.cells) {
      const cell = cells.get(key);
      if (cell) {
        cell[0] += sums[0];
        cell[1] += sums[1];
        cell[2] += sums[2];
      } else cells.set(key, [...sums]);
    }
  return {
    zoom: OVERVIEW_ZOOM,
    cellDeg: OVERVIEW_CELL_DEG,
    cells: compactCells(cells),
    // A tile left unasked or failed keeps the answer partial (an hour's
    // cache), so the rotation continues; so do cells the build budget left
    // out. Trimming to the densest cells does not: every tile was read.
    partial: failed > 0 || overflowed || store.tiles.size < total,
  };
}

/** @type {{token: string, expiresAt: number, value: object}|null} */
let cached = null;
/** Each z3 tile's cells from the builds for one token, kept across builds;
 * `askedAt`: when each tile was last asked, answered or not.
 * @type {{token: string, tiles: Map<string, {at: number, cells: Map<string, number[]>}>, askedAt: Map<string, number>}|null} */
let tileStore = null;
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
    const promise = buildOverview(token, fetchImpl, now)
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
  tileStore = null;
}
