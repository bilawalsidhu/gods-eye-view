import {
  TSUNAMI_CENTERS,
  parseTsunamiFeed,
} from '../../src/layers/tsunami/records.js';
import { readResponseTextCapped, coalesceProxyRequest } from './common/http.js';
import { makeRateLimiter, clientKey } from './common/rate-limit.js';

// US tsunami warning centre Atom feeds (public, keyless). They send no CORS
// header, so the browser cannot read them directly.
const feedUrl = (code) => `https://www.tsunami.gov/events/xml/${code}Atom.xml`;
const MIB = 1024 * 1024;
const TTL_MS = 60_000;

/** Fixed-origin, bounded tsunami bulletin route for dev and preview. */
export function tsunamiProxy({
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = () => Date.now(),
} = {}) {
  let snapshot = null;
  // The last good bulletins from each centre, kept while it is unreachable.
  const lastGood = new Map();
  const inFlight = new Map();
  const allow = makeRateLimiter({ windowMs: 60_000, max: 60, globalMax: 1200 });

  async function fetchCenter(center, code) {
    const signal = AbortSignal.timeout(15_000);
    const response = await fetchImpl(feedUrl(code), {
      signal,
      redirect: 'error',
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('upstream_unavailable');
    }
    const rows = parseTsunamiFeed(
      await readResponseTextCapped(response, MIB, signal),
      center,
    );
    if (!rows) throw new Error('invalid_feed');
    return rows;
  }

  async function fetchSnapshot() {
    const centers = Object.entries(TSUNAMI_CENTERS);
    const results = await Promise.allSettled(
      centers.map(([center, code]) => fetchCenter(center, code)),
    );
    // One centre down must not hide the other's bulletins.
    if (results.every((result) => result.status === 'rejected'))
      throw new Error('upstream_unavailable');
    const unavailable = [];
    for (const [index, [center]] of centers.entries()) {
      if (results[index].status === 'fulfilled')
        lastGood.set(center, results[index].value);
      else unavailable.push(center);
    }
    return {
      fetchedAt: now(),
      rows: centers.flatMap(([center]) => lastGood.get(center) ?? []),
      ...(unavailable.length ? { unavailable } : {}),
    };
  }

  async function acquire() {
    if (snapshot && now() - snapshot.savedAt < TTL_MS)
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
      json(502, { error: 'tsunami_unavailable' });
    }
  }

  return {
    name: 'tsunami',
    configureServer({ middlewares }) {
      middlewares.use('/api/tsunami', handler);
    },
    configurePreviewServer({ middlewares }) {
      middlewares.use('/api/tsunami', handler);
    },
  };
}
