import { clientNetworkKey, makeRateLimiter } from './rate-limit.js';
import { admitSameSiteKeyless } from './same-site.js';

/**
 * Last-known counts from providers' own caches. A layer with nothing cached,
 * or only part of it, may ask its provider to fill the cache in the background,
 * through the provider's own fetch path, at most once per 30 minutes per layer,
 * so a later request finds the count.
 */

/**
 * @typedef {{count: number, at: number|null, complete?: boolean}} CachedLayerCount False completeness means the cache still needs filling.
 * @typedef {() => (CachedLayerCount|null|Promise<CachedLayerCount|null>)} LayerCountReader
 * @typedef {() => (Promise<unknown>|null)} LayerCountWarmer Starts a cache
 *   fill, or returns null when the provider declines (no key, backoff).
 * @typedef {{read: LayerCountReader, warm?: LayerCountWarmer}} LayerCountSource
 */

/** Minimum time between warm-up starts for one layer, failed or not. A declined warm-up (null) does not start it. */
export const LAYER_COUNT_WARM_COOLDOWN_MS = 30 * 60_000;

/**
 * One layer's warm-up gate: one run in flight, at most one start per
 * cooldown.
 * @param {LayerCountWarmer} warm
 * @param {{cooldownMs: number, now: () => number}} options
 */
function createWarmGate(warm, { cooldownMs, now }) {
  let running = null;
  let startedAt = -Infinity;
  return {
    running: () => running !== null,
    /** Start a fill if allowed and return whether one is in flight. */
    start() {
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
    },
  };
}

/**
 * Every registered layer that has a count: `[{layerId, count, at, complete}]`,
 * `complete` false while the provider's cache is only partly filled.
 * A reader that throws or has nothing is left out.
 * @param {Array<[string, LayerCountReader]>} readers
 * @returns {Promise<Array<{layerId: string, count: number, at: ?number, complete: boolean}>>}
 */
async function readLayerCounts(readers) {
  const rows = await Promise.all(
    readers.map(async ([layerId, read]) => {
      try {
        const found = await read();
        if (!Number.isFinite(found?.count) || found.count <= 0) return null;
        return {
          layerId,
          count: found.count,
          at: found.at ?? null,
          complete: found.complete !== false,
        };
      } catch {
        return null;
      }
    }),
  );
  return rows.filter(Boolean);
}

/**
 * `GET /api/layer-counts` → `{now, counts: [{layerId, count, at}], warming}`.
 * Answers from the providers' caches; `warming` names the layers with missing or partial
 * counts whose background cache fill is running or ended during this read. Same-site, no key.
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
    const read = source?.read;
    if (typeof read !== 'function') continue;
    entries.push([layerId, read]);
    if (typeof source?.warm === 'function')
      warmers.set(
        layerId,
        createWarmGate(source.warm, { cooldownMs: warmCooldownMs, now }),
      );
  }
  const warmMissing = (counts, wasRunning) => {
    const settled = new Set(
      counts.filter((row) => row.complete).map((row) => row.layerId),
    );
    const warming = [];
    for (const [layerId, gate] of warmers)
      if (!settled.has(layerId) && (gate.start() || wasRunning.has(layerId)))
        warming.push(layerId);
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
      // Name a fill that ends during the read once more so the browser asks again.
      const wasRunning = new Set(
        [...warmers]
          .filter(([, gate]) => gate.running())
          .map(([layerId]) => layerId),
      );
      const counts = head || limited ? [] : await readLayerCounts(entries);
      const warming = head || limited ? [] : warmMissing(counts, wasRunning);
      res.writeHead(limited ? 429 : 200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        ...(limited && { 'Retry-After': '60' }),
      });
      res.end(
        JSON.stringify(
          limited
            ? { error: 'rate_limited' }
            : {
                now: Date.now(),
                counts: counts.map(({ layerId, count, at }) => ({
                  layerId,
                  count,
                  at,
                })),
                warming,
              },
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
