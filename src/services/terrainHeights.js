import { ensureGeoidReady, geoidHeight } from '../data/geoid.js';
import { FIXED_INDEX_LIMIT_DEG, fixedIndex } from './fixedIndex.js';

/** Default live-entry ceiling for the in-memory cache (see CACHE_MAX_ENTRIES). */
export const DEFAULT_MAX_CACHE_ENTRIES = 20_000;

/**
 * Construct an instance-owned terrainHeights service with explicit dependencies.
 * `maxCacheEntries` overrides the cache bound; it exists so the bound is
 * testable without minting twenty thousand coordinates, mirroring the injectable
 * `maxBytes` on the GBFS reader.
 */
export function createTerrainHeights({
  source,
  signal,
  maxCacheEntries = DEFAULT_MAX_CACHE_ENTRIES,
}) {
  if (typeof source?.getHeights !== 'function')
    throw new TypeError('Terrain heights require a source');
  signal?.throwIfAborted();
  // Resolves ELLIPSOIDAL ground height per (lat, lon) via the server-side
  // `/api/terrain/heights` proxy (Re:Earth `heights.json`, disk-cached,
  // serve-stale). When the proxy is unreachable (or errors) AND the point isn't
  // already warm in this module's in-memory cache, falls back to bundled-geoid
  // math (`src/data/geoid.js`):
  //
  //   sourceOrthometricM (if finite) + geoidHeight(lat, lon)  → source:'geoid-fallback'
  //   else geoidHeight(lat, lon) alone (H≈0 "at the geoid/coast" prior) → source:'geoid-fallback'
  //
  // Two constraints of the proxy shape these requests:
  // 1. A long GET can exceed Node's header-size ceiling before the request
  //    handler runs. Send chunks of CHUNK_SIZE (64 points) sequentially.
  // 2. The disk cache keys on the raw points query string and has no
  //    eviction. Round coordinates to five decimal places (~1.1 m) for both
  //    the in-memory key and the query so repeat requests share entries.

  /** Max points per outgoing request to `/api/terrain/heights` (see file header, point 1). */
  // Match the server's upstream batch so sequential upstream work also fits
  // within this client's 30-second request deadline when Re:Earth slows.
  const CHUNK_SIZE = 64;

  /** Avoid repeatedly hitting a known-failing proxy from warm fallback reads. */
  const GEOID_FALLBACK_COOLDOWN_MS = 60_000;

  /** Default shared pause when the terrain proxy reports HTTP 429. */
  const TERRAIN_RATE_LIMIT_COOLDOWN_MS = 60_000;

  /** Bound provider-directed terrain cooldowns. */
  const TERRAIN_RATE_LIMIT_COOLDOWN_MIN_MS = 1_000;
  const TERRAIN_RATE_LIMIT_COOLDOWN_MAX_MS = 15 * 60_000;

  /*
   * All terrain consumers share this gate. Serializing only the outbound proxy
   * portion lets callers already waiting observe a cooldown established by the
   * request ahead of them.
   */
  let terrainCooldownUntil = 0;
  let terrainRequestTail = Promise.resolve();

  /**
   * Live entry ceiling for the cache below. The rounding in point 2 of the file
   * header makes repeated visits to one place share a key; it does nothing to
   * bound the number of DISTINCT places a session visits, and this cache had no
   * eviction, so a long session kept every coordinate it ever resolved for the
   * lifetime of the page.
   *
   * This is a bound, not a budget. At the ~111 m floor grid a city-scale
   * session stays well under it, so eviction is the pathological case rather
   * than the normal one and a well-behaved session sees no extra network. Sized
   * above the sibling caches (adsb.lol points 80, track history 200, TomTom
   * tiles 256) because a miss here costs a proxy round trip, not just RAM.
   */
  const CACHE_MAX_ENTRIES =
    Number.isFinite(maxCacheEntries) && maxCacheEntries > 0
      ? Math.floor(maxCacheEntries)
      : DEFAULT_MAX_CACHE_ENTRIES;

  /**
   * Rounded coordinate -> its node (the entry and its place in the recency
   * list), keyed by `readKey(lat, lon)`. Write through `cacheStore` and read
   * hits through `cacheTouch` to keep eviction least-recently-used.
   * @type {Map<number|string, LruNode>}
   */
  const cache = new Map();
  /**
   * Keys kept however cold (`pinKey`), each with how many times it is
   * pinned: a consumer that reads its cells only when the cache changes
   * (`cacheRevision`) keeps them so, rather than reading each every frame
   * to keep it recent.
   * @type {Map<number|string, number>}
   */
  const pins = new Map();
  /** Bumped by every change to `cache` (`cacheRevision`). */
  let revision = 0;
  // What changed in `cache` since `takeCacheChanges`, for a copy kept
  // elsewhere; kept only once a copy asks.
  let tracking = false;
  let cleared = false;
  const changed = new Set();
  const dropped = new Set();

  /** 5-decimal indices at or past this do not pack into one integer. */
  const CELL_INDEX_LIMIT = FIXED_INDEX_LIMIT_DEG * 1e5;

  /**
   * The `cache` key of a coordinate: the two 5-decimal indices of its
   * `cacheKey` text packed into one integer (below 2^53), or that text where
   * an index is out of range. The Map treats an index of -0 as 0, so
   * "-0.00000" and "0.00000", the same point, share an entry.
   * @param {number} lat
   * @param {number} lon
   * @returns {number|string}
   */
  function readKey(lat, lon) {
    const latIndex = fixedIndex(lat, 5);
    const lonIndex = fixedIndex(lon, 5);
    if (
      !(Math.abs(latIndex) < CELL_INDEX_LIMIT) ||
      !(Math.abs(lonIndex) < CELL_INDEX_LIMIT)
    )
      return cacheKey(lat, lon);
    return latIndex * 1e8 + lonIndex;
  }

  /**
   * Recency, least recent first: a list linked through each key's node,
   * `oldest` to `newest`. A store or a read moves the node to `newest`, and
   * eviction drops `oldest`: both constant time, and a read changes two
   * links rather than moving its key to the end of `cache`.
   * @type {LruNode|null}
   */
  let oldest = null;
  /** @type {LruNode|null} */
  let newest = null;

  /** Take `node` out of the recency list. */
  function unlink(node) {
    if (node.older) node.older.newer = node.newer;
    else oldest = node.newer;
    if (node.newer) node.newer.older = node.older;
    else newest = node.older;
    node.older = node.newer = null;
  }

  /** Put `node` at the newest end of the recency list. */
  function linkNewest(node) {
    node.older = newest;
    node.newer = null;
    if (newest) newest.newer = node;
    else oldest = node;
    newest = node;
  }

  /**
   * Store an entry and drop the coldest ones once past the cap: the least
   * recently stored or read.
   *
   * Recency rather than plain insertion order because revisits here are
   * spatial: a session comes back to cells near where it already was, so the
   * cell it is parked on must not be evicted merely for having been resolved
   * early.
   * @param {number|string} key
   * @param {{ellipsoid: number, source: 'reearth'|'geoid-fallback', elevation?: number, retryAt?: number}} entry
   */
  function cacheStore(key, entry) {
    revision++;
    let node = cache.get(key);
    if (node) unlink(node);
    else {
      node = new LruNode(key);
      cache.set(key, node);
    }
    node.entry = entry;
    linkNewest(node);
    if (tracking) {
      // Re-added so `changed` stays in the order of each key's last store,
      // the order a copy must store them in to match this recency list.
      changed.delete(key);
      changed.add(key);
      dropped.delete(key);
    }
    // The coldest let go first, but for those pinned (`pinKey`).
    let victim = oldest;
    while (cache.size > CACHE_MAX_ENTRIES) {
      while (victim !== null && pins.has(victim.key)) victim = victim.newer;
      if (victim === null) break;
      const coldest = victim;
      victim = victim.newer;
      unlink(coldest);
      cache.delete(coldest.key);
      if (tracking) {
        changed.delete(coldest.key);
        dropped.add(coldest.key);
      }
    }
    // A copy that stopped asking is sent everything when it asks again, so
    // what is kept for it stays no larger than the cache.
    if (tracking && dropped.size > CACHE_MAX_ENTRIES) {
      cleared = true;
      changed.clear();
      dropped.clear();
    }
  }

  /**
   * What the cache has gained and lost since the last call, for a copy kept
   * elsewhere (`importCacheChanges`). The first call gives every entry,
   * least recent first, as does one with `all` (a new copy) and one after the
   * cache was cleared; later calls give the entries stored since, in the
   * order they were last stored, and the keys evicted since. A copy that
   * imports each gets the same entries in the same recency order as long as
   * only stores and evictions change it: a read's promotion is not sent.
   * @param {boolean} [all]
   * @returns {{cleared: boolean, set: Array<[number|string, object]>, drop: Array<number|string>}}
   */
  function takeCacheChanges(all = false) {
    const whole = all || !tracking || cleared;
    const set = [];
    if (!whole) {
      for (const key of changed) {
        const node = cache.get(key);
        if (node !== undefined) set.push([key, { ...node.entry }]);
      }
    } else {
      for (let node = oldest; node; node = node.newer)
        set.push([node.key, { ...node.entry }]);
    }
    const out = { cleared: whole, set, drop: whole ? [] : [...dropped] };
    tracking = true;
    cleared = false;
    changed.clear();
    dropped.clear();
    return out;
  }

  /**
   * Take what another copy's `takeCacheChanges` gave: drops first, then each
   * entry stored as a local store would, at the newest end in the order
   * given. Nothing is evicted and nothing recorded for this cache's own
   * `takeCacheChanges`.
   */
  function importCacheChanges({ cleared: wasCleared, set, drop }) {
    revision++;
    if (wasCleared) {
      cache.clear();
      oldest = newest = null;
    }
    for (const key of drop) {
      const node = cache.get(key);
      if (node === undefined) continue;
      unlink(node);
      cache.delete(key);
    }
    for (const [key, entry] of set) {
      let node = cache.get(key);
      if (node) unlink(node);
      else {
        node = new LruNode(key);
        cache.set(key, node);
      }
      node.entry = entry;
      linkNewest(node);
    }
  }

  /**
   * A count that changes whenever an entry is stored, evicted or cleared:
   * what a read answers is the same while it does not change.
   * @returns {number}
   */
  function cacheRevision() {
    return revision;
  }

  /**
   * Keep `key`'s entry, stored now or later, however cold: eviction passes
   * over it until it is unpinned as many times. The cache may hold more
   * than its ceiling while pinned entries fill it.
   * @param {number|string} key A key of `cellKeyAt`.
   */
  function pinKey(key) {
    pins.set(key, (pins.get(key) ?? 0) + 1);
  }

  /** Let go of one pin of `key` (`pinKey`). */
  function unpinKey(key) {
    const count = pins.get(key);
    if (count === undefined) return;
    if (count <= 1) pins.delete(key);
    else pins.set(key, count - 1);
  }

  /**
   * Read an entry and promote it to newest, so a coordinate a consumer keeps
   * asking about survives eviction. Returns undefined on a miss.
   * @param {number|string} key
   * @returns {{ellipsoid: number, source: 'reearth'|'geoid-fallback', elevation?: number, retryAt?: number}|undefined}
   */
  function cacheTouch(key) {
    const node = cache.get(key);
    if (node === undefined) return undefined;
    if (node !== newest) {
      unlink(node);
      linkNewest(node);
    }
    return node.entry;
  }

  /**
   * The 5-decimal text sent to the proxy in `points` (see file header,
   * point 2); `readKey` turns the same rounding into the `cache` key.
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
  function cachedEllipsoidalGround(lat, lon) {
    const entry = cacheTouch(readKey(lat, lon));
    return entry ? entry.ellipsoid : null;
  }

  /**
   * Like cachedEllipsoidalGround, but only a real Re:Earth value counts. A geoid fallback
   * can sit far below the ground, sinking floors and making the mesh gate reject real
   * samples. Display-only consumers can use the plain read.
   * @param {number} lat
   * @param {number} lon
   * @returns {number|null}
   */
  function cachedRealEllipsoidalGround(lat, lon) {
    const entry = cacheTouch(readKey(lat, lon));
    return entry && entry.source === 'reearth' ? entry.ellipsoid : null;
  }

  /**
   * `cachedRealEllipsoidalGround(latIndex / 1000, lonIndex / 1000)` for a
   * coarse cell given by its 3-decimal indices (`fixedIndex(deg, 3)`), the
   * same entry by the same key: `fixedIndex(i / 1000, 5)` is `i * 100` for
   * every index in range. Takes integers so a per-frame caller passes no
   * fractional degrees.
   * @param {number} latIndex
   * @param {number} lonIndex
   * @returns {number|null}
   */
  function cachedRealEllipsoidalGroundAtCell(latIndex, lonIndex) {
    const latKey = latIndex * 100;
    const lonKey = lonIndex * 100;
    if (
      !(Math.abs(latKey) < CELL_INDEX_LIMIT) ||
      !(Math.abs(lonKey) < CELL_INDEX_LIMIT)
    )
      return cachedRealEllipsoidalGround(latIndex / 1000, lonIndex / 1000);
    const entry = cacheTouch(latKey * 1e8 + lonKey);
    return entry && entry.source === 'reearth' ? entry.ellipsoid : null;
  }

  /**
   * The `cache` key `cachedRealEllipsoidalGroundAtCell(latIndex, lonIndex)`
   * reads, for a caller that reads one cell many times: worked out once, it
   * is handed back to {@link realEllipsoidalGroundByKey} on every read.
   * @param {number} latIndex
   * @param {number} lonIndex
   * @returns {number|string}
   */
  function cellKeyAt(latIndex, lonIndex) {
    const latKey = latIndex * 100;
    const lonKey = lonIndex * 100;
    if (
      !(Math.abs(latKey) < CELL_INDEX_LIMIT) ||
      !(Math.abs(lonKey) < CELL_INDEX_LIMIT)
    )
      return readKey(latIndex / 1000, lonIndex / 1000);
    return latKey * 1e8 + lonKey;
  }

  /**
   * `cachedRealEllipsoidalGroundAtCell` by a key from {@link cellKeyAt}: the
   * same entry, read (and kept recent) the same way. The height is written to
   * `out[0]`, not returned, so a reader per frame boxes no number for it.
   * @param {number|string} key
   * @param {Float64Array} out
   * @returns {boolean} Whether a real height was written.
   */
  function realEllipsoidalGroundByKey(key, out) {
    const entry = cacheTouch(key);
    if (!entry || entry.source !== 'reearth') return false;
    out[0] = entry.ellipsoid;
    return true;
  }

  /**
   * The terrain service's own height above sea level (orthometric, against
   * its own geoid) for a warm real entry, or null: a fallback entry, a cold
   * point, or a service that sent no elevation. Comparing this with a
   * threshold avoids the bundled geoid's difference from the service's
   * (±1–2 m), which `cachedRealEllipsoidalGround` minus the bundled geoid
   * would carry.
   * @param {number} lat
   * @param {number} lon
   * @returns {number|null}
   */
  function cachedRealOrthometricGround(lat, lon) {
    const entry = cacheTouch(readKey(lat, lon));
    return entry &&
      entry.source === 'reearth' &&
      Number.isFinite(entry.elevation)
      ? entry.elevation
      : null;
  }

  /**
   * Fetches one chunk (<=CHUNK_SIZE points) from the `/api/terrain/heights`
   * proxy. Returns a Map keyed by the same rounded cache key so callers can
   * look results up positionally-independent of upstream response ordering.
   * Throws on any failure (non-ok response, network error, malformed body) —
   * callers decide the fallback behavior per point.
   * @param {Array<{key: string, lat: number, lon: number}>} chunk
   * @returns {Promise<Map<string, {ellipsoid: number, source: 'reearth', elevation?: number}>>}
   *   key -> the cache entry for that point
   */
  async function fetchChunk(chunk, requestSignal = signal) {
    /*
     * Join one service-wide request queue. A request waiting behind a 429 must
     * observe the cooldown established by the request ahead of it before it
     * can contact the proxy.
     */
    const previous = terrainRequestTail;
    let release;
    terrainRequestTail = new Promise((resolve) => {
      release = resolve;
    });

    try {
      await previous;
      requestSignal?.throwIfAborted();

      if (Date.now() < terrainCooldownUntil) {
        const error = new Error('terrain proxy cooling down');
        error.status = 429;
        error.coolingDown = true;
        throw error;
      }

      let results;
      try {
        // The proxy expects points in lon,lat order.
        results = await source.getHeights(chunk, {
          signal: requestSignal
            ? AbortSignal.any([
                requestSignal,
                AbortSignal.timeout(30000),
              ])
            : AbortSignal.timeout(30000),
        });
      } catch (error) {
        if (error?.status === 429) {
          const requested = Number.isFinite(error.retryAfterMs)
            ? error.retryAfterMs
            : TERRAIN_RATE_LIMIT_COOLDOWN_MS;

          const delay = Math.min(
            Math.max(TERRAIN_RATE_LIMIT_COOLDOWN_MIN_MS, requested),
            TERRAIN_RATE_LIMIT_COOLDOWN_MAX_MS,
          );

          terrainCooldownUntil = Math.max(
            terrainCooldownUntil,
            Date.now() + delay,
          );
        }

        throw error;
      }

      if (!Array.isArray(results)) {
        throw new Error(
          'malformed terrain heights response (no results array)',
        );
      }

      if (results.length !== chunk.length) {
        throw new Error(
          `terrain heights response length mismatch (expected ${chunk.length}, got ${results.length})`,
        );
      }

      const out = new Map();

      // The proxy preserves input order, so map positionally.
      for (let i = 0; i < chunk.length; i += 1) {
        const ellipsoid = results[i]?.ellipsoid;
        if (!Number.isFinite(ellipsoid)) {
          throw new Error(
            `non-finite ellipsoid height at index ${i}`,
          );
        }

        out.set(chunk[i].key, realEntry(results[i]));
      }

      return out;
    } finally {
      release();
    }
  }

  /**
   * Computes the geoid-fallback ellipsoidal height by the fallback chain:
   * `sourceOrthometricM + geoidHeight` when a finite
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
   *   in sequential chunks of <=64 points.
   * - If a chunk request fails (network error, non-ok HTTP, malformed body),
   *   every point in THAT chunk without a real height in the failure's
   *   `partial` falls back to geoid math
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
  async function resolveEllipsoidalGround(
    coords,
    { signal: consumerSignal } = {},
  ) {
    const requestSignal =
      signal && consumerSignal
        ? AbortSignal.any([signal, consumerSignal])
        : consumerSignal || signal;
    requestSignal?.throwIfAborted();
    if (!Array.isArray(coords) || coords.length === 0) return [];

    // Build the per-input work list up front so the final assembly can map
    // back positionally regardless of how many inputs shared a cache key or a
    // chunk. `slot` keys `cache` and dedupes requests; `key` is the proxy text,
    // sent for the first point of a slot.
    const work = coords.map((c, index) => {
      const key = cacheKey(c.lat, c.lon);
      return {
        index,
        lat: c.lat,
        lon: c.lon,
        sourceOrthometricM: c.sourceOrthometricM,
        key,
        slot: readKey(c.lat, c.lon),
      };
    });

    // Points not yet warm in the cache, deduplicated by slot (multiple inputs —
    // even within the same call — naming the same rounded coordinate should
    // only ever hit the network once). A geoid fallback waits
    // GEOID_FALLBACK_COOLDOWN_MS before retrying, so warm reads do not hammer a
    // failing proxy. A successful response replaces it.
    const uncached = [];
    const seenSlots = new Set();
    const now = Date.now();
    // What this call resolved or found warm, so the assembly below can report a
    // point even if a later chunk's writes pushed it past CACHE_MAX_ENTRIES.
    // Without it a batch big enough to evict its own entries would lose points
    // it had resolved.
    const resolvedThisCall = new Map();
    for (const item of work) {
      const entry = cacheTouch(item.slot);
      const fallbackCooling =
        entry?.source === 'geoid-fallback' &&
        Number.isFinite(entry.retryAt) &&
        now < entry.retryAt;
      if ((entry && entry.source === 'reearth') || fallbackCooling) {
        resolvedThisCall.set(item.slot, entry);
        continue;
      }
      if (seenSlots.has(item.slot)) continue;
      seenSlots.add(item.slot);
      uncached.push(item);
    }

    // Resolve the network path in sequential <=CHUNK_SIZE chunks. Each chunk's
    // failure is isolated to that chunk's points (geoid fallback), so a single
    // bad chunk doesn't lose results for the rest of a large batch.
    for (let i = 0; i < uncached.length; i += CHUNK_SIZE) {
      const chunk = uncached.slice(i, i + CHUNK_SIZE);
      try {
        const resolved = await fetchChunk(chunk, requestSignal);
        requestSignal?.throwIfAborted();
        for (const item of chunk) {
          const entry = resolved.get(item.key);
          resolvedThisCall.set(item.slot, entry);
          cacheStore(item.slot, entry);
        }
      } catch (error) {
        requestSignal?.throwIfAborted();
        // Proxy down (or cold cache had nothing to serve-stale) — fall back to
        // geoid math for the points in this chunk. A failure that still
        // carries real heights (the proxy's `partial`, e.g. cached points
        // during an upstream 429 pause) keeps them; only the rest use the
        // geoid. `ensureGeoidReady()` is awaited lazily, only on the fallback
        // path, so the common (proxy healthy) case never pays for the geoid
        // grid's dynamic import.
        const partial =
          Array.isArray(error?.partial) && error.partial.length === chunk.length
            ? error.partial
            : [];
        const fallback = [];
        chunk.forEach((item, index) => {
          if (!Number.isFinite(partial[index]?.ellipsoid)) {
            fallback.push(item);
            return;
          }
          const entry = realEntry(partial[index]);
          resolvedThisCall.set(item.slot, entry);
          cacheStore(item.slot, entry);
        });
        if (fallback.length === 0) continue;
        await ensureGeoidReady();
        requestSignal?.throwIfAborted();
        for (const item of fallback) {
          const ellipsoid = geoidFallback(
            item.lat,
            item.lon,
            item.sourceOrthometricM,
          );
          const entry = {
            ellipsoid,
            source: 'geoid-fallback',
            retryAt: Date.now() + GEOID_FALLBACK_COOLDOWN_MS,
          };
          resolvedThisCall.set(item.slot, entry);
          cacheStore(item.slot, entry);
        }
      }
    }

    // Every point is in `resolvedThisCall`: warm, fetched, partial or geoid
    // fallback. One non-finite height in a 200 response sends the whole chunk
    // (up to 64 points) to the geoid fallback.
    return work.map((item) => {
      const { ellipsoid, source } =
        cache.get(item.slot)?.entry || resolvedThisCall.get(item.slot);
      return { ellipsoid, source };
    });
  }

  signal?.addEventListener(
    'abort',
    () => {
      revision++;
      cache.clear();
      oldest = newest = null;
      cleared = true;
      changed.clear();
      dropped.clear();
    },
    { once: true },
  );
  return {
    /** How long a point that fell back to the geoid waits before it is asked for again. */
    FALLBACK_RETRY_MS: GEOID_FALLBACK_COOLDOWN_MS,
    cacheRevision,
    cachedEllipsoidalGround,
    cachedRealEllipsoidalGround,
    cachedRealEllipsoidalGroundAtCell,
    cellKeyAt,
    realEllipsoidalGroundByKey,
    cachedRealOrthometricGround,
    resolveEllipsoidalGround,
    takeCacheChanges,
    importCacheChanges,
    pinKey,
    unpinKey,
  };
}

/**
 * A cache entry for one real terrain answer: its ellipsoidal height, and its
 * height above sea level when the service sent one (`elevation`).
 * @param {{ellipsoid: number, elevation?: number}} result
 * @returns {{ellipsoid: number, source: 'reearth', elevation?: number}}
 */
function realEntry(result) {
  const entry = { ellipsoid: result.ellipsoid, source: 'reearth' };
  if (Number.isFinite(result.elevation)) entry.elevation = result.elevation;
  return entry;
}

/** A cached key's entry and its neighbours in the recency list. */
class LruNode {
  /** @param {number|string} key */
  constructor(key) {
    this.key = key;
    /** @type {{ellipsoid: number, source: 'reearth'|'geoid-fallback', elevation?: number, retryAt?: number}|null} */
    this.entry = null;
    /** @type {LruNode|null} */
    this.older = null;
    /** @type {LruNode|null} */
    this.newer = null;
  }
}
