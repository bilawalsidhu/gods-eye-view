import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { DRONE_ZONE_COUNTRIES } from '../../src/layers/droneZones/countries/index.js';
import {
  ZONES_STALE_MAX_MS,
  zoneSnapshot,
} from '../../src/layers/droneZones/records.js';
import { readResponseJsonCapped, coalesceProxyRequest } from './common/http.js';
import { makeRateLimiter, clientKey } from './common/rate-limit.js';
import { admitSameSiteKeyless } from './common/same-site.js';

// Drone zones that national authorities publish for reuse (keyless). The files
// are megabytes long and mostly outline points, so each country is read,
// checked and simplified here once per refresh, and kept only as the
// compressed answer.
const MAX_BYTES = 32 * 1024 * 1024;
const SNAPSHOT_TTL_MS = 3_600_000;
/** How long a source is left alone after a read that gave no snapshot. */
const FAILURE_WAIT_MS = 60_000;
const READ_TIMEOUT_MS = 60_000;

const compress = promisify(gzip);
const expand = promisify(gunzip);

const acceptsGzip = (req) =>
  /(?:^|,)\s*gzip\s*(?:;\s*q=(?!0(?:\.0*)?\s*(?:,|$))[\d.]+\s*)?(?:,|$)/i.test(
    req.headers?.['accept-encoding'] ?? '',
  );

/** Fixed-origin, bounded drone zone route, one path per country. */
export function droneZonesProxy({
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = () => Date.now(),
  countries = DRONE_ZONE_COUNTRIES,
} = {}) {
  /** Each country's last answer and when its source may be asked again. */
  const held = new Map(
    countries.map((country) => [country.id, { country, snapshot: null }]),
  );
  const inFlight = new Map();
  const allow = makeRateLimiter({ windowMs: 60_000, max: 60, globalMax: 1200 });

  async function fetchSnapshot(country) {
    const signal = AbortSignal.timeout(READ_TIMEOUT_MS);
    const zones = await country.read(async (url) => {
      const response = await fetchImpl(url, { signal, redirect: 'error' });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('upstream_unavailable');
      }
      return readResponseJsonCapped(response, MAX_BYTES, signal);
    });
    const snapshot = zoneSnapshot(zones);
    if (!snapshot) throw new Error('invalid_snapshot');
    const fetchedAt = now();
    const rows = JSON.stringify(snapshot.rows);
    // Unchanged zones keep their version, so the browser need not redraw them.
    const version = createHash('sha256')
      .update(rows)
      .digest('hex')
      .slice(0, 16);
    return {
      fetchedAt,
      body: await compress(
        `{"fetchedAt":${fetchedAt},"version":"${version}","notShown":${snapshot.notShown},"rows":${rows}}`,
      ),
    };
  }

  async function acquire(entry) {
    const { country, snapshot } = entry;
    if (snapshot && now() - snapshot.fetchedAt < SNAPSHOT_TTL_MS)
      return { snapshot, stale: false };
    try {
      if (now() < (entry.retryAt ?? 0)) throw new Error('upstream_unavailable');
      const { promise } = coalesceProxyRequest(
        inFlight,
        country.id,
        async () => {
          try {
            return (entry.snapshot = await fetchSnapshot(country));
          } catch (error) {
            entry.retryAt = now() + FAILURE_WAIT_MS;
            throw error;
          }
        },
      );
      return { snapshot: await promise, stale: false };
    } catch (error) {
      // A failed refresh serves the last snapshot, marked stale, for a day.
      if (snapshot && now() - snapshot.fetchedAt <= ZONES_STALE_MAX_MS)
        return { snapshot, stale: true };
      entry.snapshot = null;
      throw error;
    }
  }

  async function handler(req, res) {
    const send = (status, body, headers = {}) => {
      if (res.destroyed) return;
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        ...headers,
      });
      res.end(body);
    };
    const refuse = (status, error, headers) =>
      send(status, JSON.stringify({ error }), headers);
    // Keyless and needed to render the layer: refuse cross-site browsers
    // before they spend a client's quota or start a refresh.
    if (admitSameSiteKeyless(req, res)) return;
    if (req.method !== 'GET')
      return refuse(405, 'method_not_allowed', { Allow: 'GET' });
    const entry = held.get((req.url || '/').split('?')[0].slice(1));
    if (!entry) return refuse(404, 'unknown_route');
    if (!allow(clientKey(req)))
      return refuse(429, 'rate_limited', { 'Retry-After': '60' });
    try {
      const { snapshot, stale } = await acquire(entry);
      const zipped = acceptsGzip(req);
      send(200, zipped ? snapshot.body : await expand(snapshot.body), {
        Vary: 'Accept-Encoding',
        ...(zipped ? { 'Content-Encoding': 'gzip' } : {}),
        ...(stale ? { 'X-Data-Stale': 'true' } : {}),
      });
    } catch {
      refuse(502, 'drone_zones_unavailable');
    }
  }

  return {
    name: 'drone-zones',
    configureServer({ middlewares }) {
      middlewares.use('/api/drone-zones', handler);
    },
    configurePreviewServer({ middlewares }) {
      middlewares.use('/api/drone-zones', handler);
    },
  };
}
