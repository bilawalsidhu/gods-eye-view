import { sameSiteGated } from './common/same-site.js';
import {
  makeRateLimiter,
  clientKey,
  clientNetworkKey,
} from './common/rate-limit.js';
import {
  fetchTile,
  mapillaryToken,
  parseTilePath,
  retryAfterWait,
  TileUpstreamError,
} from './mapillary/tiles.js';
import { getOverview } from './mapillary/overview.js';

/**
 * Tile requests per client IP per minute, cache hits included: over 60 new
 * 9-tile views a minute, more than a person flying the camera reaches.
 */
export const TILE_ROUTE_MAX_PER_MIN = 600;

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function sendRetryLater(res, status, error, header) {
  const retryAfter = retryAfterWait(header);
  res.setHeader('Retry-After', String(retryAfter));
  sendJson(res, status, { error, retryAfter });
}

/** Return whether the upstream refusal was sent to the client. */
function sendRefusal(res, error) {
  const status = error instanceof TileUpstreamError ? error.status : 0;
  if (status === 401 || status === 403) {
    sendJson(res, 403, {
      error: 'Mapillary rejected the access token',
      keyRejected: true,
    });
    return true;
  }
  if (status === 429) {
    sendRetryLater(
      res,
      429,
      'Mapillary is rate-limiting tile requests',
      error.retryAfter,
    );
    return true;
  }
  return false;
}

/** GET /api/mapillary/status — whether a token is configured, never its value. */
function handleStatus(req, res) {
  if (req.method !== 'GET')
    return sendJson(res, 405, { error: 'Method not allowed' });
  sendJson(res, 200, { configured: Boolean(mapillaryToken()) });
}

/** GET /api/mapillary/tiles/coverage/{z}/{x}/{y} — trimmed protobuf tile. */
async function handleTile(req, res, allow) {
  if (req.method !== 'GET')
    return sendJson(res, 405, { error: 'Method not allowed' });
  if (!allow(clientKey(req))) {
    res.setHeader('Retry-After', '5');
    return sendJson(res, 429, {
      error: 'Too many tile requests',
      retryAfter: 5,
    });
  }
  const address = parseTilePath((req.url || '').split('?')[0]);
  if (!address)
    return sendJson(res, 400, {
      error: 'Tile path must be /coverage/{z}/{x}/{y} with z 11–14',
    });
  if (!mapillaryToken())
    return sendJson(res, 503, { error: 'no_key', keyRequired: true });
  // A client that leaves (a tile the camera moved past) cancels its fetch.
  const left = new AbortController();
  res.on?.('close', () => {
    if (!res.writableEnded) left.abort();
  });
  try {
    const { bytes, source } = await fetchTile(address, { signal: left.signal });
    res.statusCode = bytes.length ? 200 : 204;
    res.setHeader('Content-Type', 'application/x-protobuf');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('X-Gev-Cache', source);
    res.end(bytes.length ? bytes : undefined);
  } catch (error) {
    if (left.signal.aborted) return;
    if (sendRefusal(res, error)) return;
    // An upstream 400 must not read as a malformed request to this proxy.
    sendJson(res, 502, { error: error?.message || 'Tile fetch failed' });
  }
}

/**
 * GET /api/mapillary/overview — world coverage as `{configured, zoom,
 * cellDeg, cells: [[lon, lat, count, pointLon, pointLat]], partial}`: each
 * cell's mean point, its count and one real point of the cell; `partial`
 * while some tiles were not read or the build's cell budget left cells out.
 * `{configured: false, cells: []}` without a token.
 */
export async function handleOverview(
  req,
  res,
  load = getOverview,
  allow = () => true,
) {
  if (req.method !== 'GET')
    return sendJson(res, 405, { error: 'Method not allowed' });
  const path = (req.url || '/').split('?')[0];
  if (path && path !== '/') return sendJson(res, 404, { error: 'Not Found' });
  if (!allow(clientNetworkKey(req)))
    return sendRetryLater(res, 429, 'Too many overview requests', '10');
  try {
    const overview = await load();
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    // "Not configured" must not outlive a token being added.
    res.setHeader(
      'Cache-Control',
      overview?.configured === false ? 'no-store' : 'public, max-age=3600',
    );
    res.end(JSON.stringify(overview));
  } catch (error) {
    if (sendRefusal(res, error)) return;
    // A build that failed holds off the next one: the wait goes with it.
    if (error?.retryAfter)
      return sendRetryLater(
        res,
        502,
        'Mapillary overview unavailable',
        error.retryAfter,
      );
    console.warn('[Mapillary Proxy] overview failed:', error?.message);
    sendJson(res, 502, { error: 'Overview fetch failed' });
  }
}

/**
 * Vite plugin: Mapillary coverage tiles with the token added server-side, a
 * status route, and the world coverage overview (12 asks a minute per
 * client). All refuse cross-site requests so another page cannot spend the
 * token.
 */
export function mapillaryProxy() {
  const install = (middlewares) => {
    const allow = makeRateLimiter({
      windowMs: 60_000,
      max: TILE_ROUTE_MAX_PER_MIN,
      globalMax: TILE_ROUTE_MAX_PER_MIN * 4,
    });
    middlewares.use('/api/mapillary/status', sameSiteGated(handleStatus));
    // The overview is one cached world answer: a few asks a minute each.
    const allowOverview = makeRateLimiter({
      windowMs: 60_000,
      max: 12,
      globalMax: 120,
    });
    middlewares.use(
      '/api/mapillary/overview',
      sameSiteGated((req, res) =>
        handleOverview(req, res, getOverview, allowOverview),
      ),
    );
    middlewares.use(
      '/api/mapillary/tiles',
      sameSiteGated((req, res) => handleTile(req, res, allow)),
    );
  };
  return {
    name: 'mapillary-proxy',
    configureServer: (server) => install(server.middlewares),
    configurePreviewServer: (server) => install(server.middlewares),
  };
}
