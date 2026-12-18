

import { ensureGeoidReady, geoidHeight } from './geoid.js';

const CHUNK_SIZE = 200;

const GEOID_FALLBACK_COOLDOWN_MS = 60_000;

/**
 * In-memory cache: `"lat.toFixed(5),lon.toFixed(5)"` -> `{ellipsoid, source}`.
 * Module-scoped (not exported) — the only reads are through
 * `cachedEllipsoidalGround` and the internal lookup in
 * `resolveEllipsoidalGround`.
 * @type {Map<string, {ellipsoid: number, source: 'reearth'|'geoid-fallback', retryAt?: number}>}
 */
const cache = new Map();

/**
 * Builds the rounded cache key shared between the in-memory cache and the
 * `points` string sent to the proxy (see file header, point 2).
 * @param {number} lat
 * @param {number} lon
 * @returns {string}
 */
function cacheKey(lat, lon) {
  return `${lat.toFixed(5)},${lon.toFixed(5)}`;
}

/**
 * Synchronous read of a previously resolved ellipsoidal ground height.
 * Returns null if this exact (rounded) coordinate hasn't been resolved yet
 * by either the proxy path or the geoid-fallback path.
 * @param {number} lat
 * @param {number} lon
 * @returns {number|null}
 */
export function cachedEllipsoidalGround(lat, lon) {
  const entry = cache.get(cacheKey(lat, lon));
  return entry ? entry.ellipsoid : null;
}

/**
 * Field-test round 5 (2026-07-06, the "sea-level poison"): like
 * cachedEllipsoidalGround but returns null for geoid-FALLBACK entries —
 * only a real Re:Earth value counts. A fallback (cached when the proxy
 * failed mid-burst) is the geoid surface, which at Austin sits ~165 m below
 * the airport: floors built on it sank every sprite/trail, and the mesh
 * sampler's sanity gate rejected REAL surface samples against it. Floor
 * consumers read THIS; the plain read stays for display-only consumers.
 * @param {number} lat
 * @param {number} lon
 * @returns {number|null}
 */
export function cachedRealEllipsoidalGround(lat, lon) {
  const entry = cache.get(cacheKey(lat, lon));
  return entry && entry.source === 'reearth' ? entry.ellipsoid : null;
}

/**
 * Fetches one chunk (<=CHUNK_SIZE points) from the `/api/terrain/heights`
 * proxy. Returns a Map keyed by the same rounded cache key so callers can
 * look results up positionally-independent of upstream response ordering.
 * Throws on any failure (non-ok response, network error, malformed body) —
 * callers decide the fallback behavior per point.
 * @param {Array<{key: string, lat: number, lon: number}>} chunk
 * @returns {Promise<Map<string, number>>} key -> ellipsoid height (m)
 */
async function fetchChunk(chunk) {

  const pointsParam = chunk.map(({ lat, lon }) => `${lon.toFixed(5)},${lat.toFixed(5)}`).join(';');
  const url = `/api/terrain/heights?points=${encodeURIComponent(pointsParam)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`terrain heights proxy HTTP ${res.status}`);
  const body = await res.json();
  if (!Array.isArray(body?.results)) throw new Error('malformed terrain heights response (no results array)');
  if (body.results.length !== chunk.length) {
    throw new Error(
      `terrain heights response length mismatch (expected ${chunk.length}, got ${body.results.length})`
    );
  }
  const out = new Map();

  for (let i = 0; i < chunk.length; i += 1) {
    const ellipsoid = Number(body.results[i]?.ellipsoid);
    if (!Number.isFinite(ellipsoid)) throw new Error(`non-finite ellipsoid height at index ${i}`);
    out.set(chunk[i].key, ellipsoid);
  }
  return out;
}

/**
 * Computes the geoid-fallback ellipsoidal height for one point per the
 * brief's fallback chain: `sourceOrthometricM + geoidHeight` when a finite
 * orthometric source height is available, else `geoidHeight` alone (treats
 * the point as if it were at the geoid, i.e. H≈0 — a coast-level prior).
 * Assumes `ensureGeoidReady()` has already resolved.
 * @param {number} lat
 * @param {number} lon
 * @param {number} [sourceOrthometricM]
 * @returns {number}
 */
function geoidFallback(lat, lon, sourceOrthometricM) {
  const n = geoidHeight(lat, lon);
  return Number.isFinite(sourceOrthometricM) ? sourceOrthometricM + n : n;
}

/**
 * Resolves ellipsoidal ground height for a batch of coordinates, in order.
 *
 * - Results already warm in the in-memory cache are returned without any
 *   network call.
 * - Remaining (deduplicated) coordinates are sent to `/api/terrain/heights`
 *   in sequential chunks of <=200 points.
 * - If a chunk request fails (network error, non-ok HTTP, malformed body),
 *   every point in THAT chunk falls back to geoid math
 *   (`sourceOrthometricM + geoidHeight` or `geoidHeight` alone) rather than
 *   failing the whole batch — a transient proxy outage in the middle of a
 *   large batch shouldn't blank out entities whose chunk happened to land
 *   earlier or later.
 * - Every resolved value (proxy or fallback) is written back into the
 *   in-memory cache before this function returns, so a later call — even
 *   with a real proxy round-trip pending — sees a warm hit.
 *
 * @param {Array<{lat:number, lon:number, sourceOrthometricM?:number}>} coords
 * @returns {Promise<Array<{ellipsoid:number, source:'reearth'|'geoid-fallback'}>>}
 *   Same length and order as `coords`.
 */
export async function resolveEllipsoidalGround(coords) {
  if (!Array.isArray(coords) || coords.length === 0) return [];

  const work = coords.map((c, index) => ({
    index,
    lat: c.lat,
    lon: c.lon,
    sourceOrthometricM: c.sourceOrthometricM,
    key: cacheKey(c.lat, c.lon),
  }));

  const uncached = [];
  const seenKeys = new Set();
  const now = Date.now();
  for (const item of work) {
    const entry = cache.get(item.key);
    const fallbackCooling = entry?.source === 'geoid-fallback'
      && Number.isFinite(entry.retryAt)
      && now < entry.retryAt;
    if ((entry && entry.source === 'reearth') || fallbackCooling || seenKeys.has(item.key)) continue;
    seenKeys.add(item.key);
    uncached.push(item);
  }

  for (let i = 0; i < uncached.length; i += CHUNK_SIZE) {
    const chunk = uncached.slice(i, i + CHUNK_SIZE);
    try {
      const resolved = await fetchChunk(chunk);
      for (const item of chunk) {
        const ellipsoid = resolved.get(item.key);

        if (Number.isFinite(ellipsoid)) {
          cache.set(item.key, { ellipsoid, source: 'reearth' });
        }
      }
    } catch {

      await ensureGeoidReady();
      for (const item of chunk) {
        const ellipsoid = geoidFallback(item.lat, item.lon, item.sourceOrthometricM);
        cache.set(item.key, {
          ellipsoid,
          source: 'geoid-fallback',
          retryAt: Date.now() + GEOID_FALLBACK_COOLDOWN_MS,
        });
      }
    }
  }

  return work.map((item) => {
    const entry = cache.get(item.key);
    return entry
      ? { ellipsoid: entry.ellipsoid, source: entry.source }
      : { ellipsoid: null, source: 'unresolved' };
  });
}
