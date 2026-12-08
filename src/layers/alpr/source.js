import { tilesForBounds, tileToBBox } from '../../data/tomtomTiles.js';
import {
  OVERPASS_URL,
  QUERY_LIMIT,
  MAX_VIEWPORT_DEGREES,
  QUERY_SNAP_DEGREES,
  DETAIL_MIN_ZOOM,
  DETAIL_MAX_ZOOM,
  DETAIL_MAX_TILES,
  SOURCE_RECORD_LIMIT,
  PRECISION_CACHE_LIMIT,
} from './policy.js';
import {
  createVectorTileSource,
  validTileBounds,
} from '../../sources/vectorTiles.js';
import {
  buildOverpassQuery,
  nearestToCentre,
  normalizeAlprNode,
} from './records.js';
import { decodeAlprCoverageTile, decodeAlprTile } from './tileRecords.js';
import { msg } from '../../i18n/marker.js';

/**
 * Finest attributed extract zoom whose tiles for `box` fit the per-view cap,
 * or null when even z9 would not (the layer asks the user to zoom in).
 * @param {{south:number, west:number, north:number, east:number}} box View box.
 * @returns {number|null} Tile zoom.
 */
export function alprDetailZoom(box) {
  for (let zoom = DETAIL_MAX_ZOOM; zoom >= DETAIL_MIN_ZOOM; zoom--)
    if (
      tilesForBounds(box, zoom, { maxTiles: DETAIL_MAX_TILES + 1 }).length <=
      DETAIL_MAX_TILES
    )
      return zoom;
  return null;
}

/**
 * Tile coordinates are quantized per zoom (about 19 m at z9, 2 m at z12).
 * Remember each camera's finest position so zooming out never nudges a marker
 * that a closer view already placed precisely. Bounded, oldest first.
 * @param {number} [limit] Cameras remembered.
 * @returns {{apply: (record: object, zoom: number) => object, clear: () => void,
 *   size: () => number}} Cache.
 */
export function createAlprPrecisionCache(limit = PRECISION_CACHE_LIMIT) {
  const known = new Map();
  return {
    apply(record, zoom) {
      const finer = known.get(record.id);
      if (finer && finer.zoom > zoom)
        return finer.latitude === record.latitude &&
          finer.longitude === record.longitude
          ? record
          : { ...record, latitude: finer.latitude, longitude: finer.longitude };
      known.delete(record.id);
      known.set(record.id, {
        zoom,
        latitude: record.latitude,
        longitude: record.longitude,
      });
      while (known.size > limit) known.delete(known.keys().next().value);
      return record;
    },
    clear: () => known.clear(),
    size: () => known.size,
  };
}

/** Construct the viewport-bounded OpenStreetMap hourly extract adapter. */
export function createAlprTileSource({
  tileFetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  const sources = ['us', 'ca'].map((country) =>
    createVectorTileSource({
      tileJsonUrl: `https://tiles.dontgetflocked.com/cameras-${country}-hourly.json`,
      allowedOrigin: 'https://tiles.dontgetflocked.com',
      // Below z9 the extract holds every camera as a bare point: coverage.
      decode: (bytes, z, x, y) =>
        z < DETAIL_MIN_ZOOM
          ? decodeAlprCoverageTile(bytes, z, x, y)
          : decodeAlprTile(bytes, z, x, y),
      fetchImpl: tileFetchImpl,
      respectRetryAfter: true,
      maxTiles: DETAIL_MAX_TILES,
      ttlMs: 60 * 60 * 1000,
    }),
  );
  const precision = createAlprPrecisionCache();
  const precise = precision.apply;
  return {
    /**
     * Read the camera records for every extract tile covering `box`.
     * @param {{south:number, west:number, north:number, east:number}} box View box.
     * @param {AbortSignal} [signal] Cancellation.
     * @returns {Promise<{records: Array<object>, stale: boolean, saturated: boolean,
     *   partial?: boolean, noCoverage?: boolean, zoomIn?: boolean, coverage?: object,
     *   zoom?: number, retryAfterSec?: number}>}
     *   Records inside the fetched tiles; `coverage` is those tiles' bounds;
     *   `partial`: a tile was refused or failed.
     */
    async fetch(box, signal) {
      if (
        !validTileBounds(box) ||
        box.north - box.south >
          MAX_VIEWPORT_DEGREES + 2 * QUERY_SNAP_DEGREES + 1e-9 ||
        box.east - box.west >
          MAX_VIEWPORT_DEGREES + 2 * QUERY_SNAP_DEGREES + 1e-9
      )
        throw new TypeError('ALPR requires a bounded city viewport');
      signal?.throwIfAborted();
      // Fast geographic rejection; the exact extract extents below refine coverage.
      if (box.east < -180 || box.west > -50 || box.north < 17 || box.south > 84)
        return {
          records: [],
          stale: false,
          saturated: false,
          noCoverage: true,
        };
      const zoom = alprDetailZoom(box);
      if (zoom === null)
        return { records: [], stale: false, saturated: false, zoomIn: true };
      const tiles = tilesForBounds(box, zoom, {
        maxTiles: DETAIL_MAX_TILES + 1,
      });
      const tileBounds = tiles.map((tile) => tileToBBox(zoom, tile.x, tile.y));
      const coverage = {
        south: Math.min(...tileBounds.map((b) => b.south)),
        west: Math.min(...tileBounds.map((b) => b.west)),
        north: Math.max(...tileBounds.map((b) => b.north)),
        east: Math.max(...tileBounds.map((b) => b.east)),
      };
      const records = new Map();
      let covered = false,
        partial = false;
      let retryAfterSec = 0;
      for (const [index, source] of sources.entries()) {
        if (
          index === 1 &&
          (box.north < 41 ||
            box.south > 84 ||
            box.east < -142 ||
            box.west > -52)
        )
          continue;
        const metadata = await source.getMetadata(signal);
        const [west, south, east, north] = metadata.bounds || [];
        if (![west, south, east, north].every(Number.isFinite))
          throw new Error(msg('Camera coverage unavailable'));
        if (
          box.east < west ||
          box.west > east ||
          box.north < south ||
          box.south > north
        )
          continue;
        covered = true;
        const result = await source.fetchBounds(box, { zoom, signal });
        partial ||= result.partial;
        retryAfterSec = Math.max(retryAfterSec, result.retryAfterSec ?? 0);
        for (const record of result.tiles.flat())
          records.set(record.id, precise(record, zoom));
      }
      signal?.throwIfAborted();
      let list = [...records.values()];
      const truncated = list.length > SOURCE_RECORD_LIMIT;
      // Keep the cameras nearest the view centre when a dense metro overflows.
      if (truncated) list = nearestToCentre(list, box, SOURCE_RECORD_LIMIT);
      return {
        records: list,
        stale: false,
        saturated: partial || truncated,
        partial,
        noCoverage: !covered,
        // A partial or truncated read does not cover its tiles; reuse only the box.
        coverage: partial || truncated ? { ...box } : coverage,
        zoom,
        ...(retryAfterSec > 0 && { retryAfterSec }),
      };
    },
    detailZoom: alprDetailZoom,
    /**
     * Camera counts per cell across both extracts, from each one's single z0
     * heat tile (one request per country, cached an hour).
     * @param {AbortSignal} [signal] Cancellation.
     * @returns {Promise<{cells: Array<[number, number, number]>, partial: boolean, retryAfterSec?: number}>} Cells, whether an extract is missing and its requested wait.
     */
    async coverage(signal) {
      const world = { south: -85, west: -180, north: 85, east: 180 };
      const reads = await Promise.allSettled(
        sources.map((source) =>
          source.fetchBounds(world, {
            zoom: 0,
            tiles: [{ z: 0, x: 0, y: 0 }],
            signal,
          }),
        ),
      );
      signal?.throwIfAborted();
      const good = reads.filter((read) => read.status === 'fulfilled');
      const longestWait = reads
        .filter((read) => read.status === 'rejected')
        .map((read) => read.reason)
        .sort((a, b) => (b.retryAfterSec ?? 0) - (a.retryAfterSec ?? 0))[0];
      if (!good.length) throw longestWait;
      return {
        cells: good.flatMap((read) => read.value.tiles.flat()),
        partial: good.length < reads.length,
        ...(longestWait?.retryAfterSec && {
          retryAfterSec: longestWait.retryAfterSec,
        }),
      };
    },
    destroy() {
      for (const source of sources) source.clear();
      precision.clear();
    },
    label: msg('OpenStreetMap · community mapped'),
    attribution: {
      name: 'OpenStreetMap',
      description: '© OpenStreetMap contributors, ODbL',
      text: '© OpenStreetMap contributors, ODbL',
      href: 'https://www.openstreetmap.org/copyright',
    },
  };
}

/** Construct the bounded OSM request adapter without starting a request. */
export function createOverpassAlprSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  async function fetchAlprNodes(box, signal) {
    signal?.throwIfAborted();
    if (
      !box ||
      ![box.south, box.west, box.north, box.east].every(Number.isFinite) ||
      box.south < -90 ||
      box.north > 90 ||
      box.west < -180 ||
      box.east > 180 ||
      box.north <= box.south ||
      box.east <= box.west ||
      box.north - box.south >
        MAX_VIEWPORT_DEGREES + 2 * QUERY_SNAP_DEGREES + 1e-9 ||
      box.east - box.west > MAX_VIEWPORT_DEGREES + 2 * QUERY_SNAP_DEGREES + 1e-9
    ) {
      throw new TypeError('ALPR requires a bounded city viewport');
    }
    const query = buildOverpassQuery(box.south, box.west, box.north, box.east);
    const response = await fetchImpl(OVERPASS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `data=${encodeURIComponent(query)}`,
      signal,
    });
    if (!response.ok) {
      try {
        await response.body?.cancel();
      } catch {
        /* already closed */
      }
      const message =
        response.status === 429
          ? 'Overpass rate-limited'
          : response.status === 504
            ? 'Overpass timed out'
            : 'Overpass temporarily unavailable';
      const retryHeader = response.headers?.get?.('retry-after');
      const retryAfterSec =
        retryHeader != null && /^\d+$/.test(String(retryHeader).trim())
          ? Number(retryHeader)
          : 0;
      const error = new Error(message);
      if (retryAfterSec > 0) error.retryAfterSec = retryAfterSec;
      throw error;
    }
    const stale = response.headers.get('x-overpass-cache') === 'STALE';
    const payload = await response.json();
    signal?.throwIfAborted();
    // The shared proxy already rejects query errors. Validate here too so a
    // malformed or partial response never becomes an authoritative empty map.
    if (!Array.isArray(payload?.elements) || payload.remark) {
      throw new Error(msg('Overpass returned an incomplete camera response'));
    }
    return {
      records: [
        ...new Map(
          payload.elements
            .slice(0, QUERY_LIMIT)
            .map(normalizeAlprNode)
            .filter(Boolean)
            .map((record) => [record.id, record]),
        ).values(),
      ],
      stale,
      saturated: payload.elements.length >= QUERY_LIMIT,
    };
  }
  return {
    fetch: fetchAlprNodes,
    label: msg('OpenStreetMap · community mapped'),
    attribution: {
      name: 'OpenStreetMap',
      description: 'OpenStreetMap contributors (ODbL 1.0; community mapped)',
      text: '© OpenStreetMap contributors',
      href: 'https://www.openstreetmap.org/copyright',
    },
  };
}

export { buildOverpassQuery } from './records.js';
