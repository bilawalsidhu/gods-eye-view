import { makeRateLimiter, clientNetworkKey } from '../common/rate-limit.js';
import { createBoundedCache } from '../common/boundedCache.js';
import { coalesceProxyRequest } from '../common/http.js';
import { admitSameSiteKeyless } from '../common/same-site.js';
import { fetchRegionalJson } from './http.js';
import { parseRetryAfter } from './nominatimGate.js';
import { validRegionalPoint } from './query.js';

const AIR_QUALITY_MODEL_URL =
  'https://air-quality-api.open-meteo.com/v1/air-quality';

const AIR_QUALITY_MODEL_CACHE_MS = 30 * 60_000;

const AIR_QUALITY_MODEL_MAX_CACHE = 512;

const AIR_QUALITY_MODEL_MAX_RESPONSE_BYTES = 64 * 1024;

const AIR_QUALITY_MODEL_TIMEOUT_MS = 8000;

// The free tier shares 5,000 calls/hour and 10,000/day with the server's weather routes.
const AIR_QUALITY_MODEL_UPSTREAM_PER_HOUR = 1500;
const AIR_QUALITY_MODEL_UPSTREAM_PER_CLIENT_HOUR = 300;
const AIR_QUALITY_MODEL_UPSTREAM_PER_DAY = 5000;
const AIR_QUALITY_MODEL_UPSTREAM_PER_CLIENT_DAY = 1500;
const AIR_QUALITY_MODEL_HOLD_DEFAULT_MS = 60_000;
const AIR_QUALITY_MODEL_HOLD_MIN_MS = 10_000;
const AIR_QUALITY_MODEL_HOLD_MAX_MS = 15 * 60_000;

/**
 * Admits a new upstream ask for `client` when the hourly and daily windows,
 * its share and the total, all have room; charges them only then.
 */
function upstreamBudget(now) {
  const windows = [
    makeRateLimiter({
      windowMs: 3_600_000,
      max: AIR_QUALITY_MODEL_UPSTREAM_PER_CLIENT_HOUR,
      globalMax: AIR_QUALITY_MODEL_UPSTREAM_PER_HOUR,
      now,
    }),
    makeRateLimiter({
      windowMs: 86_400_000,
      max: AIR_QUALITY_MODEL_UPSTREAM_PER_CLIENT_DAY,
      globalMax: AIR_QUALITY_MODEL_UPSTREAM_PER_DAY,
      // Every admitted peer can have a live entry until its last call ages out.
      maxKeys: AIR_QUALITY_MODEL_UPSTREAM_PER_DAY,
      now,
    }),
  ];
  return (client) => {
    if (!windows.every((allow) => allow(client, { charge: false })))
      return false;
    for (const allow of windows) allow(client);
    return true;
  };
}

/** A model value as a number, or null when it is absent or not a concentration. */
const modelNumber = (value) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : null;

/**
 * Open-Meteo's current air quality (CAMS global) as the route answers it:
 * `{usAqi, pm25, pm10, o3, no2, validAt}`, concentrations in µg/m³ and
 * `validAt` the model’s valid time as an ISO timestamp (asked in GMT, which Open-Meteo writes without a
 * zone). Null when it holds no value at all.
 */
function normalizeAirQualityModel(payload) {
  const current = payload?.current;
  if (!current || typeof current !== 'object') return null;
  const reading = {
    usAqi: modelNumber(current.us_aqi),
    pm25: modelNumber(current.pm2_5),
    pm10: modelNumber(current.pm10),
    o3: modelNumber(current.ozone),
    no2: modelNumber(current.nitrogen_dioxide),
  };
  if (Object.values(reading).every((value) => value === null)) return null;
  const time =
    typeof current.time === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(current.time)
      ? Date.parse(`${current.time}Z`)
      : Number.NaN;
  return {
    ...reading,
    validAt: Number.isFinite(time) ? new Date(time).toISOString() : null,
  };
}

/** The 0.1° cell holding a point: the model is asked for, and cached by, its centre. */
function modelCell(point) {
  const round = (value) => Math.round(value * 10) / 10;
  return { latitude: round(point.latitude), longitude: round(point.longitude) };
}

/**
 * `GET /api/air-quality/model?latitude=…&longitude=…`: the CAMS global model's
 * current air quality from Open-Meteo (keyless, `domains=cams_global`) for
 * the 0.1° cell. European cells use the global model too. Answers
 * `{status, coordinates, reading}`. Every request counts against the
 * client's per-minute limit; cached cells answer before the upstream
 * limits; a hold or an exhausted upstream budget (the client's or the
 * total, hourly or daily) returns 503, other upstream failures 502.
 * @param {{fetchImpl?: typeof fetch, timeoutMs?: number,
 *   requestLimiter?: (client: string) => boolean,
 *   rateLimiter?: (key: string, options?: {charge?: boolean}) => boolean,
 *   upstreamLimiter?: (client: string) => boolean, now?: () => number}} [options]
 *   `requestLimiter` counts every request a client makes, cached or not.
 *   `rateLimiter` is checked without charge, and charged only for an
 *   admitted upstream ask. `upstreamLimiter` admits and charges a new
 *   upstream ask for a client.
 */
function airQualityModelProxy({
  fetchImpl = (...args) => globalThis.fetch(...args),
  timeoutMs = AIR_QUALITY_MODEL_TIMEOUT_MS,
  requestLimiter = makeRateLimiter({ windowMs: 60_000, max: 120 }),
  rateLimiter = makeRateLimiter({ windowMs: 60_000, max: 30, globalMax: 120 }),
  now = () => Date.now(),
  upstreamLimiter = null,
} = {}) {
  const cache = createBoundedCache({
    dir: null,
    ttlMs: AIR_QUALITY_MODEL_CACHE_MS,
    maxMemoryEntries: AIR_QUALITY_MODEL_MAX_CACHE,
    now,
  });
  const inFlight = new Map();
  const allowUpstream = upstreamLimiter ?? upstreamBudget(now);
  let holdUntil = 0;
  const upstreamFetch = async (url, init) => {
    const response = await fetchImpl(url, init);
    if (response.status === 429 || response.status === 503) {
      const receivedAt = now();
      const delay = parseRetryAfter(
        response.headers.get('retry-after'),
        receivedAt,
      );
      if (delay !== null || response.status === 429) {
        const bounded = Math.min(
          AIR_QUALITY_MODEL_HOLD_MAX_MS,
          Math.max(
            AIR_QUALITY_MODEL_HOLD_MIN_MS,
            delay ?? AIR_QUALITY_MODEL_HOLD_DEFAULT_MS,
          ),
        );
        holdUntil = Math.max(holdUntil, receivedAt + bounded);
      }
    }
    return response;
  };

  async function refresh(cell, key) {
    const params = new URLSearchParams({
      latitude: cell.latitude.toFixed(1),
      longitude: cell.longitude.toFixed(1),
      current: 'us_aqi,pm2_5,pm10,ozone,nitrogen_dioxide',
      domains: 'cams_global',
      timezone: 'GMT',
    });
    const reading = normalizeAirQualityModel(
      await fetchRegionalJson(`${AIR_QUALITY_MODEL_URL}?${params}`, {
        fetchImpl: upstreamFetch,
        timeoutMs,
        maxBytes: AIR_QUALITY_MODEL_MAX_RESPONSE_BYTES,
        redirect: 'error',
      }),
    );
    if (!reading) throw new Error('Air-quality model answered no values');
    const payload = {
      status: 'ready',
      coordinates: cell,
      reading,
    };
    await cache.set(key, payload);
    return payload;
  }

  function send(res, status, body, headers = {}) {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  }

  function unavailable(res) {
    const seconds =
      now() < holdUntil
        ? Math.max(1, Math.ceil((holdUntil - now()) / 1000))
        : 60;
    send(
      res,
      503,
      { error: 'Air-quality model unavailable' },
      { 'Retry-After': String(seconds), 'Cache-Control': 'no-store' },
    );
  }

  async function handle(req, res) {
    if (admitSameSiteKeyless(req, res)) return;
    if (req.method !== 'GET') {
      send(res, 405, { error: 'Method Not Allowed' });
      return;
    }
    const target = req.url || '/';
    const separator = target.indexOf('?');
    const path = separator < 0 ? target : target.slice(0, separator);
    if (path && path !== '/') {
      send(res, 404, { error: 'Not Found' });
      return;
    }
    // Every request counts, cached or not; no total, so one client cannot
    // close the route for others.
    const client = clientNetworkKey(req);
    if (!requestLimiter(client)) {
      send(res, 429, { error: 'Rate limit exceeded' }, { 'Retry-After': '10' });
      return;
    }
    const query = separator < 0 ? '' : target.slice(separator + 1);
    const point = validRegionalPoint(new URLSearchParams(query));
    if (!point) {
      send(res, 400, { error: 'Valid latitude and longitude are required' });
      return;
    }
    const cell = modelCell(point);
    const key = `${cell.latitude.toFixed(1)},${cell.longitude.toFixed(1)}`;
    const cached = await cache.get(key);
    if (cached) {
      send(res, 200, cached, {
        'Cache-Control': 'public, max-age=300',
      });
      return;
    }
    // Only a new upstream ask spends the per-minute, hourly and daily budgets.
    if (!inFlight.has(key)) {
      if (!rateLimiter(client, { charge: false })) {
        send(
          res,
          429,
          { error: 'Rate limit exceeded' },
          { 'Retry-After': '10' },
        );
        return;
      }
      if (now() < holdUntil || !allowUpstream(client)) return unavailable(res);
      // The minute slot is spent with the hourly and daily ones, by an ask
      // that goes upstream.
      rateLimiter(client);
    }
    const request = coalesceProxyRequest(inFlight, key, () =>
      refresh(cell, key),
    );
    try {
      const payload = await request.promise;
      send(res, 200, payload, {
        'Cache-Control': 'public, max-age=300',
      });
    } catch {
      if (now() < holdUntil) return unavailable(res);
      send(
        res,
        502,
        { error: 'Air-quality model unavailable' },
        { 'Cache-Control': 'no-store' },
      );
    }
  }

  function install(middlewares) {
    middlewares.use('/api/air-quality/model', handle);
  }

  return {
    name: 'air-quality-model-proxy',
    configureServer(server) {
      install(server.middlewares);
    },
    configurePreviewServer(server) {
      install(server.middlewares);
    },
  };
}

export { airQualityModelProxy };
