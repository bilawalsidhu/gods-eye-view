import { makeRateLimiter, clientKey } from '../common/rate-limit.js';
import { haversineKm } from '../common/geo.js';
import { discardBody, readResponseTextCapped } from '../common/http.js';
import { normalizeRouteProfile } from '../../../src/data/placeProviderPayloads.js';
import {
  WITHIN_MAX_MINUTES,
  WITHIN_MIN_MINUTES,
  projectIsochrone,
  isochroneRequest,
} from '../../../src/data/valhallaIsochrone.js';
import {
  ROUTE_AVOID,
  projectValhallaTrip,
  valhallaRequest,
  valhallaSteps,
} from '../../../src/data/valhallaRoute.js';

/** The FOSSGIS Valhalla server, the default routing service. */
const VALHALLA_ENDPOINT = 'https://valhalla1.openstreetmap.de';
/** Valhalla's "Path distance exceeds the max distance limit". */
const VALHALLA_TOO_LONG = 154;
/** Valhalla's "Exceeded max time" for an area. */
const VALHALLA_TOO_MUCH_TIME = 151;

/**
 * OSM routing (FOSSGIS Valhalla) cache: profile|avoid|coords ->
 * { payload, hasSteps, cachedAt }. `hasSteps` records whether the upstream
 * call behind this entry asked for maneuvers, because an entry without them
 * cannot answer a request that wants them.
 */
const ROUTE_CACHE_MS = 600000;

/**
 * Upstream calls currently in flight, keyed by endpoint + route + step shape.
 * Two identical requests that arrive before the first one answers (three rapid
 * reroutes of the same A→B, a second browser tab) await the SAME upstream
 * fetch. The FOSSGIS servers ask for no heavy use; the cheapest way to honour
 * that is not to make the call twice. Module-level, because what it is
 * deduplicating is this process's outbound traffic — the endpoint is part of
 * the key, so two installations pointed at different services never share one.
 * @type {Map<string, Promise<{payload: object|null, error: string|null}>>}
 */
const _routeInflight = new Map();

/** Hard cap on the route response we will buffer. */
const ROUTE_MAX_RESPONSE_BYTES = 8 * 1024 * 1024; // 8 MB

/**
 * Minimum gap between two OUTBOUND route requests, across every client and
 * every profile. The FOSSGIS servers publish "one request per second max", and
 * the per-client rate limiter below cannot honour that on its own: two
 * different clients, or one client switching DRIVE to WALK, are two different
 * cache keys and left 48 ms apart upstream. This is the gate that makes the
 * app's outbound rate what the policy says it may be.
 */
export const ROUTE_UPSTREAM_MIN_INTERVAL_MS = 1000;

/**
 * How many requests may be waiting for that gate at once. Past this the answer
 * is an honest 429 rather than a queue that grows until everything times out.
 */
export const ROUTE_UPSTREAM_QUEUE_MAX = 8;

/** The interval actually in force; only a test ever shortens it. */
let _upstreamIntervalMs = ROUTE_UPSTREAM_MIN_INTERVAL_MS;

/** Earliest wall-clock time the next outbound request may leave. */
let _nextUpstreamAt = 0;
/** Requests currently holding or waiting for the outbound slot. */
let _upstreamQueueDepth = 0;

/** Thrown when the outbound queue is full; answered as a 429. */
class RouteBusyError extends Error {
  constructor(retryAfterMs) {
    super('routing busy');
    this.name = 'RouteBusyError';
    this.retryAfterMs = retryAfterMs;
  }
}

/** Thrown when the routing service itself rate-limited us. */
class UpstreamRateLimitError extends Error {
  constructor(retryAfterSec) {
    super('routing service is rate limited');
    this.name = 'UpstreamRateLimitError';
    this.retryAfterSec = retryAfterSec;
  }
}

/** Thrown when the routing service failed or sent no JSON; answered as 502. */
class UpstreamUnavailableError extends Error {
  constructor() {
    super('routing service unavailable');
    this.name = 'UpstreamUnavailableError';
  }
}

/**
 * Run one outbound request no sooner than the shared gate allows.
 * @template T
 * @param {() => Promise<T>} run The request.
 * @returns {Promise<T>}
 */
async function throughUpstreamGate(run) {
  if (_upstreamQueueDepth >= ROUTE_UPSTREAM_QUEUE_MAX) {
    throw new RouteBusyError(
      Math.max(0, _nextUpstreamAt - Date.now()) + _upstreamIntervalMs,
    );
  }
  _upstreamQueueDepth += 1;
  try {
    const now = Date.now();
    const slot = Math.max(now, _nextUpstreamAt);
    _nextUpstreamAt = slot + _upstreamIntervalMs;
    const wait = slot - now;
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    return await run();
  } finally {
    _upstreamQueueDepth -= 1;
  }
}

/** Reject routes whose straight-line spans are obviously abusive (km). */
const ROUTE_MAX_LEG_KM = 600;

const ROUTE_MAX_TOTAL_KM = 2500;

const _routeRateLimiter = makeRateLimiter({
  windowMs: 60_000,
  max: 60,
  globalMax: 200,
});

/** Test seam: forget the outbound state this module keeps between requests. */
export function _resetRouteUpstreamForTest() {
  _routeInflight.clear();
  _nextUpstreamAt = 0;
  _upstreamQueueDepth = 0;
  _upstreamIntervalMs = ROUTE_UPSTREAM_MIN_INTERVAL_MS;
}

/**
 * Test seam: shorten the outbound gate so a queue-overflow test does not have
 * to wait out the real one-per-second policy. The policy value itself is
 * asserted separately.
 * @param {number} ms
 */
export function _setRouteUpstreamIntervalForTest(ms) {
  _upstreamIntervalMs =
    Number.isFinite(ms) && ms >= 0 ? ms : ROUTE_UPSTREAM_MIN_INTERVAL_MS;
}

/** Test seam: how many upstream calls are coalescing right now. */
export function _routeInflightCountForTest() {
  return _routeInflight.size;
}

/**
 * One question to the routing service, through the shared gate.
 * @param {object} request
 * @param {string} request.endpoint Valhalla base URL.
 * @param {'route'|'isochrone'} request.action
 * @param {object} request.body Valhalla's JSON request.
 * @param {Function} request.fetchImpl Injected request function.
 * @returns {Promise<{answer?: object, refused?: number|null}>} Its answer, or
 *   `refused`: the error code of a request it turned down.
 */
async function askValhalla({ endpoint, action, body, fetchImpl }) {
  const upstream = `${endpoint.replace(/\/$/, '')}/${action}?json=${encodeURIComponent(JSON.stringify(body))}`;
  const controller = new AbortController();
  // The 12 s budget includes queue wait, so Directions (15 s) hears back.
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const upstreamRes = await throughUpstreamGate(async () => {
      // Expiry before dispatch reflects our backlog, not an upstream outage.
      if (controller.signal.aborted)
        throw new RouteBusyError(_upstreamIntervalMs);
      try {
        return await fetchImpl(upstream, {
          signal: controller.signal,
          // The endpoint is configured above; a redirect is the one way out of
          // it, so it is refused rather than followed.
          redirect: 'error',
          headers: { 'User-Agent': 'gods-eye-view/dev (local)' },
        });
      } catch {
        throw new UpstreamUnavailableError();
      }
    });
    if (upstreamRes.status === 429) {
      await discardBody(upstreamRes);
      const retryAfter = Number(upstreamRes.headers.get('retry-after'));
      throw new UpstreamRateLimitError(
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 5,
      );
    }
    // Valhalla answers 400 for a route it cannot find (no road near a point, no
    // path between them) and for one past a travel mode's longest route (250 km
    // on foot, 500 km by bike); other failures are outages.
    if (upstreamRes.status === 400) {
      let code = null;
      try {
        code = JSON.parse(
          await readResponseTextCapped(upstreamRes, ROUTE_MAX_RESPONSE_BYTES),
        )?.error_code;
      } catch {
        // A refusal without its reason is still a refusal.
      }
      return { refused: code ?? null };
    }
    if (!upstreamRes.ok) {
      await discardBody(upstreamRes);
      throw new UpstreamUnavailableError();
    }
    const ctype = upstreamRes.headers.get('content-type') || '';
    if (!ctype.includes('json')) {
      await discardBody(upstreamRes);
      throw new UpstreamUnavailableError();
    }
    // Read and parse failures are outages; later ones stay "route proxy error".
    try {
      return {
        answer: JSON.parse(
          await readResponseTextCapped(upstreamRes, ROUTE_MAX_RESPONSE_BYTES),
        ),
      };
    } catch {
      throw new UpstreamUnavailableError();
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch one route from the routing service and project it.
 * @param {object} request
 * @param {string} request.profile foot | car | bike
 * @param {string} request.endpoint Valhalla base URL.
 * @param {Array<[number, number]>} request.points `[lon, lat]` in order.
 * @param {string[]} request.avoid Keys of `ROUTE_AVOID`; Drive only.
 * @param {boolean} request.withSteps Ask upstream for maneuvers.
 * @param {Function} request.fetchImpl Injected request function.
 * @returns {Promise<{payload: object|null, error: string|null}>}
 */
async function fetchRoute({
  profile,
  endpoint,
  points,
  avoid,
  withSteps,
  fetchImpl,
}) {
  // Maneuvers are opt-in per request. Asking for them on every call made the
  // response several times larger for the callers that never read them (the
  // voice route annotation, fly_route), on someone else's bandwidth.
  const body = valhallaRequest({ profile, points, avoid, withSteps });
  const { answer, refused } = await askValhalla({
    endpoint,
    action: 'route',
    body,
    fetchImpl,
  });
  if (refused === VALHALLA_TOO_LONG)
    return { payload: null, error: 'route too long' };
  const trip = answer?.trip;
  const payload =
    trip?.status === 0 ? projectValhallaTrip(trip, profile) : null;
  if (!payload) return { payload: null, error: 'no route found' };
  if (withSteps) {
    const { steps, truncated } = valhallaSteps(trip);
    payload.steps = steps;
    if (truncated) payload.stepsTruncated = true;
  }
  return { payload, error: null };
}

/**
 * Fetch the area within `minutes` of a point and project it; as `fetchRoute`.
 * @returns {Promise<{payload: object|null, error: string|null}>}
 */
async function fetchArea({
  profile,
  endpoint,
  point,
  minutes,
  avoid,
  fetchImpl,
}) {
  const { answer, refused } = await askValhalla({
    endpoint,
    action: 'isochrone',
    body: isochroneRequest({ profile, point, minutes, avoid }),
    fetchImpl,
  });
  if (refused === VALHALLA_TOO_MUCH_TIME)
    return { payload: null, error: 'time too long' };
  const payload = projectIsochrone(answer, { profile, point, minutes });
  return payload
    ? { payload, error: null }
    : { payload: null, error: 'no road near that place' };
}

export function installRouteMiddleware(
  middlewares,
  {
    endpoint = VALHALLA_ENDPOINT,
    fetchImpl = (...args) => fetch(...args),
  } = {},
) {
  const _routeCache = new Map();

  // Real OSM routing via the public FOSSGIS Valhalla server (foot/car/bike).
  // GET /api/route?profile=foot|car|bike&coords=lon,lat;lon,lat[;...][&steps=1]
  //   [&avoid=motorways,tolls,ferries]
  // `steps=1` adds turn-by-turn maneuvers (src/data/valhallaRoute.js) and is
  // the only shape that asks the upstream for them. A response WITHOUT steps
  // is byte for byte what this endpoint has always returned. `avoid` shapes a
  // drive only; a walk or ride ignores it.
  // GET /api/route?profile=foot|car|bike&coords=lon,lat&minutes=5-60[&avoid=…]
  // answers with the area within that time of one place
  // (src/data/valhallaIsochrone.js), under the same limits, cache and gate.
  middlewares.use('/api/route', async (req, res) => {
    if (req.method !== 'GET') {
      res.writeHead(405, { 'Content-Type': 'application/json', Allow: 'GET' });
      res.end(JSON.stringify({ error: 'Method Not Allowed' }));
      return;
    }
    const fail = (msg) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: msg }));
    };
    const rateLimited = (msg, retryAfterSec) => {
      res.writeHead(429, {
        'Content-Type': 'application/json',
        'Retry-After': String(Math.max(1, Math.round(retryAfterSec || 5))),
      });
      res.end(JSON.stringify({ ok: false, error: msg }));
    };
    try {
      if (!_routeRateLimiter(clientKey(req))) {
        rateLimited('rate limited', 5);
        return;
      }
      const url = new URL(req.url, 'http://localhost');
      const raw = (url.searchParams.get('profile') || 'foot').toLowerCase();
      const profile = normalizeRouteProfile(raw);
      if (!profile) return fail('invalid profile');
      const pairs = (url.searchParams.get('coords') || '')
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean);
      const askedMinutes = url.searchParams.get('minutes');
      const minutes = askedMinutes === null ? null : Number(askedMinutes);
      if (minutes !== null) {
        if (!Number.isInteger(minutes) || minutes < WITHIN_MIN_MINUTES)
          return fail('invalid minutes');
        if (minutes > WITHIN_MAX_MINUTES) return fail('time too long');
        if (pairs.length !== 1) return fail('need 1 coordinate');
      } else if (pairs.length < 2 || pairs.length > 12)
        return fail('need 2-12 coordinates');
      const clean = [];
      const pts = [];
      for (const pr of pairs) {
        const parts = pr.split(',');
        if (parts.length !== 2) return fail('invalid coordinate');
        const lon = Number(parts[0]);
        const lat = Number(parts[1]);
        if (
          !Number.isFinite(lon) ||
          !Number.isFinite(lat) ||
          Math.abs(lat) > 90 ||
          Math.abs(lon) > 180
        ) {
          return fail('invalid coordinate');
        }
        clean.push(`${lon},${lat}`);
        pts.push([lon, lat]);
      }
      // Reject obviously-abusive spans — a real walking/driving route is local,
      // so a cross-continent request is either a bug or an attempt to drive
      // heavy upstream routing work.
      let totalKm = 0;
      for (let i = 1; i < pts.length; i += 1) {
        // pts are [lon, lat]; existing haversineKm takes (lat1, lon1, lat2, lon2).
        const legKm = haversineKm(
          pts[i - 1][1],
          pts[i - 1][0],
          pts[i][1],
          pts[i][0],
        );
        if (legKm > ROUTE_MAX_LEG_KM) return fail('route leg too long');
        totalKm += legKm;
      }
      if (totalKm > ROUTE_MAX_TOTAL_KM) return fail('route too long');
      const avoidKeys = (url.searchParams.get('avoid') || '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      if (avoidKeys.some((key) => !Object.hasOwn(ROUTE_AVOID, key)))
        return fail('invalid avoid');
      // Sorted and unique, so one set of choices is one cached route.
      const avoid = profile === 'car' ? [...new Set(avoidKeys)].sort() : [];
      const cacheKey = `${minutes === null ? '' : `within ${minutes}|`}${profile}|${avoid.join(',')}|${clean.join(';')}`;
      const base = endpoint;
      const now = Date.now();
      const wantSteps =
        minutes === null && url.searchParams.get('steps') === '1';
      // A caller that did not ask for maneuvers never sees them, even when the
      // cached entry carries them for someone else.
      const shapePayload = (payload) =>
        wantSteps ? payload : { ...payload, steps: undefined };
      const cached = _routeCache.get(cacheKey);
      if (
        cached &&
        now - cached.cachedAt <= ROUTE_CACHE_MS &&
        (!wantSteps || cached.hasSteps)
      ) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(shapePayload(cached.payload)));
        return;
      }
      const inflightKey = `${base}|${cacheKey}|${wantSteps ? 's' : 'n'}`;
      // A stepless request can also ride a stepful call already in flight —
      // it just drops the maneuvers on the way out.
      let pending =
        _routeInflight.get(inflightKey) ||
        (wantSteps ? null : _routeInflight.get(`${base}|${cacheKey}|s`));
      if (!pending) {
        const request = { profile, endpoint: base, avoid, fetchImpl };
        pending =
          minutes === null
            ? fetchRoute({ ...request, points: pts, withSteps: wantSteps })
            : fetchArea({ ...request, point: pts[0], minutes });
        _routeInflight.set(inflightKey, pending);
        const settle = () => {
          if (_routeInflight.get(inflightKey) === pending)
            _routeInflight.delete(inflightKey);
        };
        pending.then(settle, settle);
      }
      let payload;
      let error;
      try {
        ({ payload, error } = await pending);
      } catch (upstreamError) {
        if (upstreamError instanceof RouteBusyError) {
          return rateLimited(
            'routing busy — too many routes at once',
            Math.ceil(upstreamError.retryAfterMs / 1000),
          );
        }
        if (upstreamError instanceof UpstreamRateLimitError) {
          // Reporting this as "no route found" would blame the map for
          // something the routing service said about us.
          return rateLimited(
            'routing service is rate limited',
            upstreamError.retryAfterSec,
          );
        }
        if (upstreamError instanceof UpstreamUnavailableError) {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: upstreamError.message }));
          return;
        }
        throw upstreamError;
      }
      if (error || !payload) return fail(error || 'no route found');
      _routeCache.set(cacheKey, {
        payload,
        hasSteps: Array.isArray(payload.steps),
        cachedAt: Date.now(),
      });
      if (_routeCache.size > 200)
        _routeCache.delete(_routeCache.keys().next().value);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(shapePayload(payload)));
    } catch (e) {
      console.error('[Route Proxy]', e?.message || e);
      fail('route proxy error');
    }
  });
}
