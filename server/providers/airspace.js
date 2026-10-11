import {
  buildAirspaceRows,
  parseTfrDetail,
} from '../../src/layers/airspace/records.js';
import {
  readResponseJsonCapped,
  readResponseTextCapped,
  coalesceProxyRequest,
} from './common/http.js';
import { makeRateLimiter, clientKey } from './common/rate-limit.js';

// FAA temporary flight restrictions (public, keyless). The polygon service
// sends no CORS header, so the browser cannot read it directly.
const ORIGIN = 'https://tfr.faa.gov';
const POLYGONS_URL =
  `${ORIGIN}/geoserver/TFR/ows?` +
  new URLSearchParams({
    service: 'WFS',
    version: '1.1.0',
    request: 'GetFeature',
    typeName: 'TFR:V_TFR_LOC',
    outputFormat: 'application/json',
  }).toString();
const detailUrl = (notamId) =>
  `${ORIGIN}/download/detail_${notamId.replace('/', '_')}.xml`;

const MIB = 1024 * 1024;
const SNAPSHOT_TTL_MS = 5 * 60_000;
// A notice's limits change only by reissue under a new number.
const DETAIL_TTL_MS = 6 * 3_600_000;
// A failed detail is retried sooner than a good one is refreshed.
const DETAIL_RETRY_MS = 10 * 60_000;
const DETAIL_CONCURRENCY = 6;
const MAX_DETAILS = 400;

/** Fixed-origin, bounded FAA TFR route for dev and preview. */
export function airspaceProxy({
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = () => Date.now(),
} = {}) {
  let snapshot = null;
  const details = new Map();
  const inFlight = new Map();
  const allow = makeRateLimiter({ windowMs: 60_000, max: 60, globalMax: 1200 });

  async function upstream(url, timeoutMs) {
    const signal = AbortSignal.timeout(timeoutMs);
    const response = await fetchImpl(url, { signal, redirect: 'error' });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('upstream_unavailable');
    }
    return { response, signal };
  }

  async function loadDetail(notamId) {
    const cached = details.get(notamId);
    if (cached && now() < cached.until) return cached.value;
    let value = null;
    let until = now() + DETAIL_RETRY_MS;
    try {
      const { response, signal } = await upstream(detailUrl(notamId), 15_000);
      value = parseTfrDetail(
        await readResponseTextCapped(response, MIB, signal),
      );
      if (value) until = now() + DETAIL_TTL_MS;
    } catch {
      // Keep the last good limits for this notice while the FAA is unreachable.
      value = cached?.value ?? null;
    }
    details.delete(notamId);
    details.set(notamId, { value, until });
    if (details.size > MAX_DETAILS) details.delete(details.keys().next().value);
    return value;
  }

  async function fetchSnapshot() {
    const { response, signal } = await upstream(POLYGONS_URL, 30_000);
    const collection = await readResponseJsonCapped(response, 8 * MIB, signal);
    // First pass names the notices; the second attaches their limits.
    const outline = buildAirspaceRows(collection);
    if (!outline) throw new Error('invalid_snapshot');
    const ids = [...new Set(outline.map((row) => row.notamId))].slice(
      0,
      MAX_DETAILS,
    );
    const found = new Map();
    let next = 0;
    await Promise.all(
      Array.from({ length: DETAIL_CONCURRENCY }, async () => {
        while (next < ids.length) {
          const id = ids[next++];
          found.set(id, await loadDetail(id));
        }
      }),
    );
    return { fetchedAt: now(), rows: buildAirspaceRows(collection, found) };
  }

  async function acquire() {
    if (snapshot && now() - snapshot.savedAt < SNAPSHOT_TTL_MS)
      return { value: snapshot.value, stale: false };
    try {
      const { promise } = coalesceProxyRequest(
        inFlight,
        'snapshot',
        async () => {
          const value = await fetchSnapshot();
          snapshot = { value, savedAt: now() };
          return value;
        },
      );
      return { value: await promise, stale: false };
    } catch (error) {
      if (snapshot) return { value: snapshot.value, stale: true };
      throw error;
    }
  }

  async function handler(req, res) {
    const json = (status, value, stale = false) => {
      if (res.destroyed) return;
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        ...(status === 405 ? { Allow: 'GET' } : {}),
        ...(status === 429 ? { 'Retry-After': '60' } : {}),
        ...(stale ? { 'X-Data-Stale': 'true' } : {}),
      });
      res.end(JSON.stringify(value));
    };
    if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' });
    const path = (req.url || '/').split('?')[0];
    if (path !== '/' && path !== '')
      return json(404, { error: 'unknown_route' });
    if (!allow(clientKey(req))) return json(429, { error: 'rate_limited' });
    try {
      const { value, stale } = await acquire();
      json(200, stale ? { ...value, stale: true } : value, stale);
    } catch {
      json(502, { error: 'airspace_unavailable' });
    }
  }

  return {
    name: 'airspace',
    configureServer({ middlewares }) {
      middlewares.use('/api/airspace', handler);
    },
    configurePreviewServer({ middlewares }) {
      middlewares.use('/api/airspace', handler);
    },
  };
}
