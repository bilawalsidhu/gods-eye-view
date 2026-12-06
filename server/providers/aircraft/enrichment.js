import path from 'node:path';
import { promises as fsp } from 'node:fs';
import {
  makeRateLimiter,
  resolvePerMinuteCap,
  clientNetworkKey,
} from '../common/rate-limit.js';
import { discardBody, readResponseJsonCapped } from '../common/http.js';

/** Route and aircraft lookups are a few hundred bytes; 1 MiB is a hard bound. */
const ADSBDB_MAX_RESPONSE_BYTES = 1024 * 1024;
/**
 * adsbdb.com enrichment proxy: callsign → route (airline + origin/destination
 * airports) and hex → aircraft type/registration. Free community API — cached
 * aggressively: successes and 404s are kept per key for 24 hours (TTL_MS) and
 * persisted to disk so restarts don't re-hammer it; other failures are not
 * cached and answer 503, so a client asks again after its cool-down. Adapted
 * from skylight
 * (MIT) server/src/enrich/routes.ts.
 */
export function adsbdbProxy(options = {}) {
  // Destructured in the body, not the signature: `proxyErrorResponses.test.mjs`
  // extracts these proxies by slicing to the first closing brace in column zero.
  const {
    cacheMaxEntries = 20_000,
    cacheMaxDiskBytes = 16 * 1024 * 1024,
    cachePath,
  } = options;
  const TTL_MS = 24 * 3600_000;
  const CACHE_PATH =
    cachePath || path.join(process.cwd(), '.gev-cache', 'adsbdb.json');
  /**
   * Entry ceiling per store.
   *
   * Both keyspaces are enumerable by the caller — a callsign is 2-8 of
   * `[A-Z0-9]`, a hex is six of `[0-9a-f]` — and every distinct key that
   * reaches upstream is cached, 404s included. Without a ceiling the maps, and
   * the file they are written to, grow for as long as a caller keeps asking.
   * Sized from a real session's own file: `.gev-cache/adsbdb.json` held 397
   * aircraft entries (~100 B each) and 3 route entries (~231 B each), so
   * 20,000 per store is roughly fifty times an ordinary working set and still
   * bounds the file at about 7 MB.
   */
  const CACHE_MAX_ENTRIES = cacheMaxEntries;
  const CACHE_MAX_DISK_BYTES = cacheMaxDiskBytes;
  /**
   * Requests/minute per client — an IPv4 address or an IPv6 /64
   * (`GEV_RATELIMIT_ADSBDB_PER_MIN`; unset takes the
   * default, `0` disables). Each browser queue drips at most five lookups a
   * second (`ENRICH_DISPATCH_GAP_MS`, 200 ms), and one tab can run two — the
   * Flights layer's and Local ADS-B's — so a real session tops out at 600.
   * The assistant's aviation tools look up through the same source, unqueued
   * but one at a time per tool call. 720 leaves all of that untouched while
   * still capping an enumerating caller.
   *
   * All clients together get three times one client's cap (2,160/minute at
   * the default), not the twenty times the paid-API proxies allow: adsbdb is
   * a free community API, and the cache answers repeat keys without it.
   */
  const ADSBDB_WINDOW_MS = 60_000;
  const ADSBDB_GLOBAL_MULTIPLE = 3;
  const perClientMax = resolvePerMinuteCap(
    process.env.GEV_RATELIMIT_ADSBDB_PER_MIN,
    720,
  );
  const allow =
    perClientMax > 0
      ? makeRateLimiter({
          windowMs: ADSBDB_WINDOW_MS,
          max: perClientMax,
          globalMax: perClientMax * ADSBDB_GLOBAL_MULTIPLE,
        })
      : () => true;
  // Maps, not plain objects: `size` is O(1), so the ceiling can be enforced on
  // every write, and iteration is true insertion order (an all-digit callsign
  // like "1234" would sort ahead of everything else as an object key).
  let cache = { routes: new Map(), aircraft: new Map() };
  let dirty = false;
  let loading = null;
  const inflight = new Map();

  /**
   * Rehydrate one store, dropping entries that expired while we were down.
   * The file holds each store as `[key, entry]` pairs, oldest write first. A
   * file from before that held a plain object, whose integer-like keys (an
   * all-digit hex such as `123456`) JSON puts first whatever their age, so
   * its order is rebuilt from each entry's write time instead.
   */
  function toStore(raw) {
    // Entries without a numeric write time are dropped before sorting: one
    // NaN comparison would leave the sort order undefined for the rest.
    const rows = Array.isArray(raw)
      ? raw
      : Object.entries(raw ?? {})
          .filter(([, entry]) => Number.isFinite(entry?.at))
          .sort(([, a], [, b]) => a.at - b.at);
    const store = new Map();
    const now = Date.now();
    for (const row of rows) {
      if (!Array.isArray(row) || typeof row[0] !== 'string') continue;
      const [key, entry] = row;
      const at = entry?.at;
      if (!Number.isFinite(at) || now - at >= TTL_MS) continue;
      store.delete(key); // a repeated key keeps its last position
      store.set(key, entry);
    }
    prune(store);
    return store;
  }

  /** Hold the store at its ceiling, dropping least-recently-written first. */
  function prune(store) {
    while (store.size > CACHE_MAX_ENTRIES) {
      const oldest = store.keys().next().value;
      if (oldest === undefined) break;
      store.delete(oldest);
    }
  }

  /** Write `key` as the newest entry, then restore the ceiling. */
  function remember(store, key, entry) {
    store.delete(key); // re-insert so insertion order tracks last write
    store.set(key, entry);
    prune(store);
    dirty = true;
  }

  /**
   * Read the cache file once. Every request awaits the same promise, so a
   * request that arrives while the file is still being read waits for it
   * rather than answering from, and writing into, the empty cache the file
   * then replaces.
   */
  function loadOnce() {
    loading ??= load();
    return loading;
  }

  async function load() {
    // Missing is a first run. Present but unreadable (permissions, an I/O
    // error) may still hold good entries, so this run never saves over it.
    // Checked before the size: an oversized file that cannot be read is still
    // one we cannot see into, while one that can be read is safe to replace.
    const keepUnreadable = (err) => {
      if (err?.code === 'ENOENT') return false;
      console.warn('[adsbdb-proxy] cache file unreadable — not saving it');
      return true;
    };
    try {
      await fsp.access(CACHE_PATH, fsp.constants.R_OK);
    } catch (err) {
      if (keepUnreadable(err)) return;
    }
    let sizeBytes = null;
    try {
      sizeBytes = (await fsp.stat(CACHE_PATH)).size;
    } catch {
      sizeBytes = null; // cannot measure it — let the read below decide
    }
    if (sizeBytes !== null && sizeBytes > CACHE_MAX_DISK_BYTES) {
      console.warn('[adsbdb-proxy] cache file above ceiling — starting empty');
    } else {
      let text = null;
      try {
        text = await fsp.readFile(CACHE_PATH, 'utf8');
      } catch (err) {
        if (keepUnreadable(err)) return;
      }
      if (text !== null) {
        try {
          const parsed = JSON.parse(text);
          cache = {
            routes: toStore(parsed.routes),
            aircraft: toStore(parsed.aircraft),
          };
        } catch {
          /* unparseable: nothing to keep, the next save replaces it */
        }
      }
    }
    setInterval(async () => {
      if (!dirty) return;
      dirty = false;
      try {
        await fsp.mkdir(path.dirname(CACHE_PATH), { recursive: true });
        await fsp.writeFile(
          CACHE_PATH,
          JSON.stringify({
            // Ordered pairs, not objects: an object would put integer-like
            // keys first and lose the least-recently-written order.
            routes: [...cache.routes],
            aircraft: [...cache.aircraft],
          }),
          'utf8',
        );
      } catch {
        dirty = true;
      } // retry next tick
    }, 15_000).unref?.();
  }

  const fresh = (e) => e && Date.now() - e.at < TTL_MS;

  function parseRoute(json) {
    const fr = json?.response?.flightroute;
    if (!fr?.origin || !fr?.destination) return null;
    const airport = (a) => ({
      code: a.iata_code || a.icao_code || '',
      name: a.municipality || a.name || '',
      lat: Number.isFinite(a.latitude) ? a.latitude : null,
      lon: Number.isFinite(a.longitude) ? a.longitude : null,
    });
    return {
      airline: fr.airline?.name || null,
      origin: airport(fr.origin),
      destination: airport(fr.destination),
    };
  }

  function parseAircraft(json) {
    const a = json?.response?.aircraft;
    if (!a) return null;
    return {
      typeCode: a.icao_type || null, // ICAO designator, e.g. "B738" — feeds classifyAircraft
      typeName:
        a.manufacturer && a.type
          ? `${a.manufacturer} ${a.type}`
          : a.type || null,
      registration: a.registration || null,
    };
  }

  function lookup(kind, key) {
    const store = kind === 'route' ? cache.routes : cache.aircraft;
    if (fresh(store.get(key))) return Promise.resolve(store.get(key).data);
    const ik = `${kind}:${key}`;
    if (!inflight.has(ik)) {
      inflight.set(
        ik,
        (async () => {
          try {
            const url =
              kind === 'route'
                ? `https://api.adsbdb.com/v0/callsign/${encodeURIComponent(key)}`
                : `https://api.adsbdb.com/v0/aircraft/${encodeURIComponent(key)}`;
            const signal = AbortSignal.timeout(8000);
            const res = await fetch(url, { signal });
            if (res.ok) {
              const payload = await readResponseJsonCapped(
                res,
                ADSBDB_MAX_RESPONSE_BYTES,
                signal,
              );
              const data =
                kind === 'route' ? parseRoute(payload) : parseAircraft(payload);
              // data may be null — negative cache
              remember(store, key, { at: Date.now(), data });
              return data;
            }
            if (res.status === 404) {
              await discardBody(res);
              remember(store, key, { at: Date.now(), data: null }); // known-missing — cache the miss
              return null;
            }
            // Any other status is temporary: it stays uncached and the request
            // answers 503, so the client retries after its cool-down.
            await discardBody(res);
            throw new Error(`adsbdb HTTP ${res.status}`);
          } finally {
            inflight.delete(ik);
          }
        })(),
      );
    }
    return inflight.get(ik);
  }

  const installMiddleware = (server) => {
    server.middlewares.use('/api/adsbdb', async (req, res) => {
      const send = (status, obj, headers = {}) => {
        res.writeHead(status, {
          'Content-Type': 'application/json',
          ...headers,
        });
        res.end(JSON.stringify(obj));
      };
      // Before any work: a refused request must not touch the cache, the disk,
      // or api.adsbdb.com.
      // Keyed by network, not address: one IPv6 host can rotate through its
      // whole /64, and must not mint a fresh budget with each address.
      if (!allow(clientNetworkKey(req)))
        return send(
          429,
          { error: 'Rate limit exceeded' },
          // The limiter keeps no per-client time-left, and its window slides:
          // a refused client is sure of a free slot once one window passes.
          { 'Retry-After': String(ADSBDB_WINDOW_MS / 1000) },
        );
      await loadOnce();
      const answer = async (kind, key) => {
        let data;
        try {
          data = await lookup(kind, key);
        } catch {
          return send(503, { error: 'adsbdb unavailable' });
        }
        return send(200, data ? { found: true, ...data } : { found: false });
      };
      try {
        const [, kind, rawKey] = String(req.url || '')
          .split('?')[0]
          .split('/');
        if (kind === 'route') {
          const cs = String(rawKey || '').toUpperCase();
          if (!/^[A-Z0-9]{2,8}$/.test(cs))
            return send(400, { error: 'invalid callsign' });
          return await answer('route', cs);
        }
        if (kind === 'type') {
          const hex = String(rawKey || '').toLowerCase();
          if (!/^[0-9a-f]{6}$/.test(hex))
            return send(400, { error: 'invalid hex' });
          return await answer('aircraft', hex);
        }
        return send(404, { error: 'unknown endpoint' });
      } catch (err) {
        console.error('[adsbdb-proxy] request failed');
        return send(500, { error: 'adsbdb proxy error' });
      }
    });
  };
  return {
    name: 'adsbdb-proxy',
    configureServer: installMiddleware,
    configurePreviewServer: installMiddleware,
  };
}
