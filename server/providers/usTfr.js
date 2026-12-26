import {
  TFR_STALE_MAX_MS,
  buildTfrSnapshot,
  parseTfrDetail,
  tfrNoticeIds,
} from '../../src/layers/usTfr/records.js';
import {
  readResponseJsonCapped,
  readResponseTextCapped,
  coalesceProxyRequest,
} from './common/http.js';
import { makeRateLimiter, clientKey } from './common/rate-limit.js';
import { admitSameSiteKeyless } from './common/same-site.js';

// FAA temporary flight restrictions (public, keyless). The site sends no CORS
// header, so the browser cannot read it directly.
const ORIGIN = 'https://tfr.faa.gov';
const LIST_URL = `${ORIGIN}/tfrapi/exportTfrList`;
const POLYGONS_URL =
  `${ORIGIN}/geoserver/TFR/ows?` +
  new URLSearchParams({
    service: 'WFS',
    version: '1.1.0',
    request: 'GetFeature',
    typeName: 'TFR:V_TFR_LOC',
    outputFormat: 'application/json',
  }).toString();
const detailUrl = (noticeId) =>
  `${ORIGIN}/download/detail_${noticeId.replace('/', '_')}.xml`;

const MIB = 1024 * 1024;
const SNAPSHOT_TTL_MS = 5 * 60_000;
/** How long the FAA is left alone after a read that gave no snapshot. */
const FAILURE_WAIT_MS = 60_000;
// The FAA changes a notice by issuing a new number, so a detail keeps.
const DETAIL_TTL_MS = 6 * 3_600_000;
const DETAIL_RETRY_MS = 10 * 60_000;
/** All details of one refresh; a notice left out is retried later. */
const DETAILS_TIMEOUT_MS = 40_000;
const DETAIL_CONCURRENCY = 4;
const MAX_DETAILS = 400;

/** Fixed-origin, bounded FAA TFR route for dev and preview. */
export function usTfrProxy({
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = () => Date.now(),
} = {}) {
  let snapshot = null;
  let details = new Map();
  let retryAt = 0;
  const inFlight = new Map();
  const allow = makeRateLimiter({ windowMs: 60_000, max: 60, globalMax: 1200 });

  async function upstream(url, read, cap, signal) {
    const response = await fetchImpl(url, { signal, redirect: 'error' });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('upstream_unavailable');
    }
    return read(response, cap, signal);
  }

  async function loadDetail(noticeId, deadline) {
    const cached = details.get(noticeId);
    if (cached && now() < cached.retryAt) return cached;
    try {
      const value = parseTfrDetail(
        await upstream(
          detailUrl(noticeId),
          readResponseTextCapped,
          MIB,
          AbortSignal.any([deadline, AbortSignal.timeout(15_000)]),
        ),
      );
      if (!value) throw new Error('invalid_detail');
      return { value, savedAt: now(), retryAt: now() + DETAIL_TTL_MS };
    } catch {
      const keep = cached?.value && now() - cached.savedAt <= TFR_STALE_MAX_MS;
      return {
        value: keep ? cached.value : null,
        savedAt: keep ? cached.savedAt : null,
        retryAt: now() + DETAIL_RETRY_MS,
      };
    }
  }

  async function fetchSnapshot() {
    const signal = AbortSignal.timeout(30_000);
    const [list, collection] = await Promise.all([
      upstream(LIST_URL, readResponseJsonCapped, 2 * MIB, signal),
      upstream(POLYGONS_URL, readResponseJsonCapped, 8 * MIB, signal),
    ]);
    // An answer that cannot be used is refused before its details are read.
    if (!buildTfrSnapshot(list, collection))
      throw new Error('invalid_snapshot');
    const queue = tfrNoticeIds(collection).slice(0, MAX_DETAILS);
    const deadline = AbortSignal.timeout(DETAILS_TIMEOUT_MS);
    const found = new Map();
    await Promise.all(
      Array.from({ length: DETAIL_CONCURRENCY }, async () => {
        while (queue.length) {
          const id = queue.shift();
          found.set(id, await loadDetail(id, deadline));
        }
      }),
    );
    // Only the notices still published keep their detail.
    details = found;
    const values = new Map([...found].map(([id, { value }]) => [id, value]));
    return {
      fetchedAt: now(),
      ...buildTfrSnapshot(list, collection, values),
    };
  }

  async function acquire() {
    if (snapshot && now() - snapshot.fetchedAt < SNAPSHOT_TTL_MS)
      return { value: snapshot, stale: false };
    try {
      if (now() < retryAt) throw new Error('upstream_unavailable');
      const { promise } = coalesceProxyRequest(
        inFlight,
        'snapshot',
        async () => {
          try {
            return (snapshot = await fetchSnapshot());
          } catch (error) {
            retryAt = now() + FAILURE_WAIT_MS;
            throw error;
          }
        },
      );
      return { value: await promise, stale: false };
    } catch (error) {
      // A failed refresh serves the last snapshot, marked stale, for a day.
      if (snapshot && now() - snapshot.fetchedAt <= TFR_STALE_MAX_MS)
        return { value: snapshot, stale: true };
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
    // Keyless and needed to render the layer: refuse cross-site browsers
    // before they spend a client's quota or start a refresh.
    if (admitSameSiteKeyless(req, res)) return;
    if (req.method !== 'GET') return json(405, { error: 'method_not_allowed' });
    const path = (req.url || '/').split('?')[0];
    if (path !== '/' && path !== '')
      return json(404, { error: 'unknown_route' });
    if (!allow(clientKey(req))) return json(429, { error: 'rate_limited' });
    try {
      const { value, stale } = await acquire();
      json(200, stale ? { ...value, stale: true } : value, stale);
    } catch {
      json(502, { error: 'us_tfr_unavailable' });
    }
  }

  return {
    name: 'us-tfr',
    configureServer({ middlewares }) {
      middlewares.use('/api/us-tfr', handler);
    },
    configurePreviewServer({ middlewares }) {
      middlewares.use('/api/us-tfr', handler);
    },
  };
}
