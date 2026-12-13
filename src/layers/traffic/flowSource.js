import { isDrivableFlowSegment } from './roadModes.js';
import { readResponseJsonCapped } from '../../sources/httpBody.js';
import { createVectorTileSource } from '../../sources/vectorTiles.js';
import { clipTileLine } from '../../sources/openFreeMap.js';
import { tileToBBox } from '../../data/tomtomTiles.js';
import { decodeFlowTile } from './flowDecode.js';

/** The decoded flow tile cache and District reports use the same lifetime. */
export const FLOW_TILE_FRESH_MS = 120_000;
const STALE_RECHECK_MS = 30_000;

/** Keep stale replies visible during a short hold. Only a later request rechecks them. */
export function flowFreshness(
  oldestTileAt,
  stale,
  lifetime = FLOW_TILE_FRESH_MS,
) {
  const now = Date.now();
  const oldest = Number.isFinite(oldestTileAt)
    ? Math.min(now, oldestTileAt)
    : now;
  const expiresAt = oldest + lifetime;
  const expired = stale === true || expiresAt <= now;
  return {
    stale: expired,
    expiresAt,
    refreshAt: expired ? now + STALE_RECHECK_MS : expiresAt,
  };
}

const FLOW_TILE_PATH = (z, x, y) => `/api/tomtom/flow/${z}/${x}/${y}.pbf`;

/**
 * The machine-readable reason for a status or tile failure: `code` (hosted usage,
 * e.g. USAGE_LIMIT_REACHED or RATE_LIMITED) or the local proxy's `error`
 * (`no_key`, `budget`). Only short identifiers are kept; prose is ignored.
 */
export async function flowFailureCode(response, signal) {
  try {
    if (!/json/i.test(response.headers?.get?.('content-type') || ''))
      return null;
    const body = await readResponseJsonCapped(response, 4096, signal);
    const code = body?.code ?? body?.error;
    return typeof code === 'string' && /^[A-Za-z_]{1,40}$/.test(code)
      ? code
      : null;
  } catch {
    signal?.throwIfAborted();
    return null;
  } finally {
    void response.body?.cancel().catch(() => {});
  }
}

function tileFreshness(response) {
  const status = response.headers?.get?.('x-tomtom-cache') || '';
  const fetchedAt = Number(response.headers?.get?.('x-tomtom-fetched-at'));
  return {
    stale: status.startsWith('STALE'),
    fetchedAt: Number.isFinite(fetchedAt) && fetchedAt > 0 ? fetchedAt : null,
  };
}

/**
 * Clip a flow line to a box. Every piece keeps its uncut line as `line`, so
 * pieces of one line that doubles back are never paired with each other.
 */
function clipFlowSegment(segment, bbox) {
  const line = segment.line || segment;
  return clipTileLine(segment.coords, bbox).map((coords) => ({
    ...segment,
    coords,
    line,
  }));
}

/** Own one bounded decoded flow cache; every request still passes the server tile budget. */
export function createFlowTileSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  // Freshness travels in response headers, but the tile cache keeps only
  // decoded segments: hold each response's freshness until its tile decodes,
  // then key it by the decoded tile, which the cache hands back on a hit.
  const pending = new Map();
  const freshness = new WeakMap();
  const tiles = createVectorTileSource({
    template: FLOW_TILE_PATH('{z}', '{x}', '{y}'),
    allowedOrigin: 'http://localhost',
    decode: (bytes, z, x, y) => {
      // Take the mark before decoding, so a tile that fails to decode
      // leaves nothing behind.
      const path = FLOW_TILE_PATH(z, x, y);
      const entry = pending.get(path);
      const mark = entry?.mark;
      entry?.release();
      const segments = decodeFlowTile(bytes, z, x, y, { strict: true })
        .filter(isDrivableFlowSegment)
        .flatMap((segment) => clipFlowSegment(segment, tileToBBox(z, x, y)));
      if (mark) {
        mark.refreshAt = flowFreshness(mark.fetchedAt, mark.stale).refreshAt;
        freshness.set(segments, mark);
      }
      return segments;
    },
    fetchImpl: async (url, init) => {
      const response = await fetchImpl(url, init);
      if (!response.ok) {
        const code = await flowFailureCode(response, init.signal);
        throw Object.assign(
          // Classified for display by deriveTrafficFlowError.
          new Error(`TomTom flow unavailable (HTTP ${response.status})`),
          { status: response.status, code },
        );
      }
      if (!init.signal.aborted) {
        const path = String(url);
        const entry = {
          mark: tileFreshness(response),
          release() {
            if (pending.get(path) === entry) pending.delete(path);
            init.signal.removeEventListener('abort', entry.release);
          },
        };
        pending.get(path)?.release();
        pending.set(path, entry);
        // The vector source aborts this signal for failed/cancelled body reads,
        // including size-limit failures that never reach decode.
        init.signal.addEventListener('abort', entry.release, { once: true });
      }
      return response;
    },
    ttlMs: FLOW_TILE_FRESH_MS,
    tileExpiresAt: (value) => freshness.get(value)?.refreshAt,
    maxTiles: 16,
  });
  let partial = false;
  /**
   * Flow segments for bounds, with whether any covering tile failed to load
   * for this request, whether any came from the proxy's stale cache, and when
   * the oldest tile was fetched.
   */
  async function fetchFlowDetail(
    bounds,
    { signal, zoom = 12, tiles: selection } = {},
  ) {
    const result = await tiles.fetchBounds(bounds, {
      zoom,
      signal,
      tiles: bounds.coverage?.coarse ?? selection,
    });
    partial = result.partial;
    const segments = bounds.coverage
      ? result.tiles.flat()
      : result.tiles
          .flat()
          .flatMap((segment) => clipFlowSegment(segment, bounds));
    const marks = result.tiles
      .map((tile) => freshness.get(tile))
      .filter(Boolean);
    const times = marks
      .map((mark) => mark.fetchedAt)
      .filter((at) => Number.isFinite(at));
    return {
      segments,
      partial: result.partial === true,
      stale: marks.some((mark) => mark.stale === true),
      oldestTileAt: times.length ? Math.min(...times) : null,
      // Reusing a decoded tile must not restart its cooldown on a new view.
      refreshAt: marks.length
        ? Math.min(...marks.map((mark) => mark.refreshAt))
        : null,
    };
  }
  return {
    fetchFlowDetail,
    async fetchFlowForBounds(bounds, options) {
      return (await fetchFlowDetail(bounds, options)).segments;
    },
    setFlowCacheLimits: tiles.setCacheLimits,
    getFlowSessionStats: () => ({ ...tiles.getStats(), partial }),
    resetFlowTileCache: () => {
      for (const entry of pending.values()) entry.release();
      tiles.clear();
    },
  };
}
