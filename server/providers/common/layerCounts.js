import { clientNetworkKey, makeRateLimiter } from './rate-limit.js';
import { admitSameSiteKeyless } from './same-site.js';

/**
 * Last-known counts from providers' own caches. A layer with nothing cached
 * may ask its provider to fill the cache once in the background, through the
 * provider's own fetch path, so a later request finds the count.
 */

/**
 * @typedef {{count: number, at: number|null}} CachedLayerCount
 * @typedef {() => (CachedLayerCount|null|Promise<CachedLayerCount|null>)} LayerCountReader
 * @typedef {() => (Promise<unknown>|null)} LayerCountWarmer Starts a cache
 *   fill, or returns null when the provider declines (no key, backoff).
 * @typedef {LayerCountReader|{read: LayerCountReader, warm?: LayerCountWarmer}} LayerCountSource
 */

/** Minimum time between warm-up attempts for one layer, failed or not. */
export const LAYER_COUNT_WARM_COOLDOWN_MS = 30 * 60_000;

/**
 * One layer's warm-up gate: one run in flight, at most one start per
 * cooldown. Returns whether a run is in flight after the call.
 * @param {LayerCountWarmer} warm
 * @param {{cooldownMs: number, now: () => number}} options
 */
function createWarmGate(warm, { cooldownMs, now }) {
  let running = null;
  let startedAt = -Infinity;
  return () => {
    if (running) return true;
    if (now() < startedAt + cooldownMs) return false;
    let run;
    try {
      run = warm();
    } catch {
      run = null;
    }
    if (!run) return false;
    startedAt = now();
    running = Promise.resolve(run)
      .catch(() => {})
      .finally(() => {
        running = null;
      });
    return true;
  };
}

/**
 * Every registered layer that has a count: `[{layerId, count, at}]`.
 * A reader that throws or has nothing is left out.
 * @param {Array<[string, LayerCountReader]>} readers
 * @returns {Promise<Array<{layerId: string, count: number, at: ?number}>>}
 */
async function readLayerCounts(readers) {
  const rows = await Promise.all(
    readers.map(async ([layerId, read]) => {
      try {
        const found = await read();
        if (!Number.isFinite(found?.count) || found.count <= 0) return null;
        return { layerId, count: found.count, at: found.at ?? null };
      } catch {
        return null;
      }
    }),
  );
  return rows.filter(Boolean);
}

/**
 * `GET /api/layer-counts` → `{now, counts: [{layerId, count, at}], warming}`.
 * Answers from the providers' caches; `warming` names the layers with no
 * count whose background cache fill is running. Same-site, no key.
 * @param {Record<string, LayerCountSource>} sources
 * @param {{warmCooldownMs?: number, now?: () => number}} [options]
 */
export function layerCountsEndpoint(
  sources,
  { warmCooldownMs = LAYER_COUNT_WARM_COOLDOWN_MS, now = Date.now } = {},
) {
  const entries = [];
  const warmers = new Map();
  for (const [layerId, source] of Object.entries(sources)) {
    const read = typeof source === 'function' ? source : source?.read;
    if (typeof read !== 'function') continue;
    entries.push([layerId, read]);
    if (typeof source?.warm === 'function')
      warmers.set(
        layerId,
        createWarmGate(source.warm, { cooldownMs: warmCooldownMs, now }),
      );
  }
  const warmMissing = (counts) => {
    const found = new Set(counts.map((row) => row.layerId));
    const warming = [];
    for (const [layerId, start] of warmers)
      if (!found.has(layerId) && start()) warming.push(layerId);
    return warming;
  };
  const allow = makeRateLimiter({ windowMs: 60_000, max: 60, globalMax: 1200 });
  const install = (server) => {
    server.middlewares.use('/api/layer-counts', async (req, res, next) => {
      if ((req.url || '/').split('?', 1)[0] !== '/') return next();
      if (admitSameSiteKeyless(req, res)) return;
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, {
          Allow: 'GET, HEAD',
          'Content-Type': 'application/json',
        });
        res.end(JSON.stringify({ error: 'method not allowed' }));
        return;
      }
      const head = req.method === 'HEAD';
      const limited = !allow(clientNetworkKey(req));
      const counts = head || limited ? [] : await readLayerCounts(entries);
      const warming = head || limited ? [] : warmMissing(counts);
      res.writeHead(limited ? 429 : 200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        ...(limited && { 'Retry-After': '60' }),
      });
      res.end(
        JSON.stringify(
          limited
            ? { error: 'rate_limited' }
            : { now: Date.now(), counts, warming },
        ),
      );
    });
  };
  return {
    name: 'layer-counts',
    configureServer: install,
    configurePreviewServer: install,
  };
}
