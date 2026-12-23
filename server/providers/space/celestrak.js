import path from 'node:path';
import { promises as fsp } from 'node:fs';
import {
  celestrakOmmUrl,
  celestrakSatcatUrl,
} from '../../../src/data/spaceProviderRequests.js';
import {
  elementsCatalogNumber,
  parseOrbitalElements,
} from '../../../src/sources/orbitalElements.js';
import { providerCooldownMs } from './cooldown.js';
import { admitSameSiteKeyless } from '../common/same-site.js';
import {
  coalesceProxyRequest,
  writeJsonAtomic,
  readResponseTextCapped,
} from '../common/http.js';
import { encodedBody, gzipBody } from '../common/compress.js';

/**
 * Vite plugin: CelesTrak GP proxy.
 *
 * CelesTrak does not send CORS headers, so this middleware fetches
 * satellite OMM JSON server-side and forwards it to the browser.
 * Upstream URL: https://celestrak.org/NORAD/elements/gp.php
 *
 * @returns {import('vite').Plugin}
 */
/**
 * CelesTrak GP proxy with a memory + disk cache.
 * Upstream: https://celestrak.org/NORAD/elements/gp.php?GROUP=<group>&FORMAT=json
 * OMM JSON, because CelesTrak serves no catalog number above 99999 as TLE.
 * Caches written as TLE text before the switch still parse in the browser.
 * Bodies are gzipped for clients that accept it: OMM JSON is ~2.3x the TLE.
 * CelesTrak asks clients not to re-fetch GP data more than ~every 2 h and
 * throttles offenders; every dev reload used to refetch every group. Cache TTL
 * 6 h; on upstream failure the freshest stale copy is served (a stale TLE
 * beats an empty satellites layer). Pattern mirrors openSkyProxy's
 * cache+serve-stale. Adapted from skylight's TleStore (MIT).
 *
 * The same plugin serves CelesTrak SATCAT records for the satellites layer's
 * groups at `/api/celestrak-satcat/<group>` (object type, operational status
 * and owner, which file each object under a class). The catalog changes
 * slowly, so SATCAT is cached for a day. CelesTrak throttles the client, not
 * the endpoint, so a 403 or 429 holds both routes off; any other failure
 * holds off only the route that failed, so a bad SATCAT answer never stops
 * TLE refreshes.
 */
export function celestrakProxy({ extraGroups = [] } = {}) {
  const TLE_TTL_MS = 6 * 3600_000;
  const SATCAT_TTL_MS = 24 * 3600_000;
  const CACHE_DIR = path.join(process.cwd(), '.gev-cache');
  /** The satellites layer's core groups (src/layers/satellites/policy.js). */
  const coreGroups = [
    'stations',
    'visual',
    'gps-ops',
    'glo-ops',
    'galileo',
    'geo',
    'resource',
    'weather',
    'planet',
    'sar',
    'science',
    'last-30-days',
  ];
  const validatedExtras = Array.isArray(extraGroups)
    ? extraGroups.filter(
        (group) => typeof group === 'string' && /^[A-Za-z0-9-]+$/.test(group),
      )
    : [];
  const feeds = [
    {
      route: '/api/celestrak',
      ttlMs: TLE_TTL_MS,
      cacheHeader: 'x-tle-cache',
      cachedAtHeader: 'X-TLE-Cached-At',
      diskName: (group) => `celestrak-${group}.json`,
      upstreamUrl: celestrakOmmUrl,
      groups: new Set([
        ...coreGroups,
        ...validatedExtras,
        'starlink',
        // Space Missions (`getActiveTle`) reads the full active catalog.
        'active',
      ]),
      // An error page or a cut-off body parses to zero records — treat as
      // failure, keep cache. The request asks for JSON, so TLE text is one too.
      validate: (body) =>
        /^\s*\[/.test(body) && parseOrbitalElements(body).length > 0,
      invalid: 'no OMM records in response',
    },
    {
      route: '/api/celestrak-satcat',
      ttlMs: SATCAT_TTL_MS,
      cacheHeader: 'x-satcat-cache',
      cachedAtHeader: 'X-SATCAT-Cached-At',
      diskName: (group) => `celestrak-satcat-${group}.json`,
      upstreamUrl: celestrakSatcatUrl,
      groups: new Set(coreGroups),
      // A real answer, even for an empty group, starts with the CSV header.
      validate: (body) => /^OBJECT_NAME,/.test(body),
      invalid: 'no SATCAT header in response',
    },
  ];
  // CelesTrak throttling (403/429) is per client, so it holds every feed
  // off; any other failure holds off only the feed that failed, so a bad
  // SATCAT answer never blocks the element sets the layer cannot do without.
  let hostCooldownUntil = 0;

  /** The largest group (`active`) measures ~7 MB as OMM JSON; this bounds a runaway body. */
  const CELESTRAK_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

  function createFeedHandler(feed) {
    let feedCooldownUntil = 0;
    const cooldownUntil = () => Math.max(hostCooldownUntil, feedCooldownUntil);
    const mem = new Map(); // group -> { at: epochMs, body: string }
    const inflight = new Map(); // group -> Promise<{at, body}|null>
    const diskPath = (group) => path.join(CACHE_DIR, feed.diskName(group));
    // One gzip per cached body, shared by every request that serves it.
    const gzipped = new WeakMap(); // entry -> Promise<Buffer|null>
    const gzipEntry = (entry) => {
      if (!gzipped.has(entry))
        gzipped.set(
          entry,
          gzipBody(entry.body).catch(() => null),
        );
      return gzipped.get(entry);
    };

    async function readDisk(group) {
      try {
        const parsed = JSON.parse(await fsp.readFile(diskPath(group), 'utf8'));
        if (typeof parsed?.body === 'string' && Number.isFinite(parsed?.at))
          return parsed;
      } catch {
        /* no disk cache yet */
      }
      return null;
    }

    async function restoreFromDisk(group) {
      const saved = await readDisk(group);
      // A feed refresh can finish while this disk read is pending.
      const current = mem.get(group);
      if (current) return current;
      if (saved) mem.set(group, saved);
      return saved;
    }

    async function writeDisk(group, entry) {
      try {
        await fsp.mkdir(CACHE_DIR, { recursive: true });
        await writeJsonAtomic(diskPath(group), entry);
      } catch {
        console.warn('[celestrak-proxy] cache write failed');
      }
    }

    async function fetchUpstream(group) {
      const url = feed.upstreamUrl(group);
      const signal = AbortSignal.timeout(20000);
      const res = await fetch(url.toString(), {
        signal,
        // CelesTrak 403s bulk groups (e.g. `active`) unless the request carries a
        // descriptive User-Agent with a contact point.
        headers: {
          'User-Agent':
            'gods-eye-view-celestrak-proxy/1.0 (+https://github.com/bilawalsidhu/gods-eye-view)',
        },
      });
      if (!res.ok) {
        // Group refreshes run in parallel: a later failure without Retry-After
        // must never shorten a longer deadline an earlier one already set.
        const until = Date.now() + providerCooldownMs(res);
        if (res.status === 403 || res.status === 429)
          hostCooldownUntil = Math.max(hostCooldownUntil, until);
        else feedCooldownUntil = Math.max(feedCooldownUntil, until);
        void res.body?.cancel().catch(() => {});
        throw new Error(`HTTP ${res.status}`);
      }
      const body = await readResponseTextCapped(
        res,
        CELESTRAK_MAX_RESPONSE_BYTES,
        signal,
      );
      if (!feed.validate(body)) throw new Error(feed.invalid);
      return { at: Date.now(), body };
    }

    /** Refresh one group from upstream, single-flight; null on failure. */
    function refresh(group) {
      if (!inflight.has(group)) {
        inflight.set(
          group,
          fetchUpstream(group)
            .then(async (fresh) => {
              mem.set(group, fresh);
              await writeDisk(group, fresh);
              return fresh;
            })
            .catch((err) => {
              if (Date.now() >= feedCooldownUntil)
                feedCooldownUntil = Date.now() + 60000;
              console.warn(
                '[celestrak-proxy] refresh failed — serving cache if any',
              );
              return null;
            })
            .finally(() => inflight.delete(group)),
        );
      }
      return inflight.get(group);
    }

    /** Loads a group's disk cache into memory, unless memory has one. */
    async function restore(group) {
      if (!mem.has(group)) await restoreFromDisk(group);
    }

    /** Whether a group's cache in memory is missing, old or empty. */
    function stale(group) {
      const entry = mem.get(group);
      return !(
        entry &&
        Date.now() - entry.at < feed.ttlMs &&
        parseOrbitalElements(entry.body).length
      );
    }

    const handler = async (req, res) => {
      const group = String(req.url || '')
        .replace(/^\//, '')
        .split('?')[0];
      // Keyless and needed to render the satellites layer: refuse cross-site
      // browsers but keep the documented reverse-proxy deployment working.
      if (admitSameSiteKeyless(req, res)) return;
      if (req.method !== 'GET') {
        res.writeHead(405);
        res.end();
        return;
      }
      if (!feed.groups.has(group)) {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('invalid group');
        return;
      }
      const send = async (status, body, cacheStatus, entry) => {
        // Guard against a double-send (e.g. a throw AFTER a response already
        // went out routing into the catch's send): writeHead after headersSent
        // throws "Cannot set headers after they are sent".
        if (res.headersSent) return;
        const encoded =
          entry && body === entry.body
            ? encodedBody(req, body, await gzipEntry(entry))
            : { body, headers: {} };
        if (res.headersSent) return;
        res.writeHead(status, {
          'Content-Type': 'text/plain',
          ...encoded.headers,
          [feed.cacheHeader]: cacheStatus,
          'Cache-Control': 'no-store',
          ...(entry
            ? { [feed.cachedAtHeader]: new Date(entry.at).toISOString() }
            : {}),
          ...(cooldownUntil() > 0 && Date.now() < cooldownUntil()
            ? {
                'Retry-After': String(
                  Math.ceil((cooldownUntil() - Date.now()) / 1000),
                ),
              }
            : {}),
        });
        res.end(encoded.body);
      };
      try {
        const now = Date.now();
        const entry = mem.get(group) ?? (await restoreFromDisk(group));
        if (entry && now - entry.at < feed.ttlMs) {
          await send(200, entry.body, 'HIT', entry);
          return;
        }
        if (Date.now() < cooldownUntil()) {
          await send(
            entry ? 200 : 502,
            entry?.body || 'celestrak upstream cooling down',
            entry ? 'STALE-ERROR' : 'NONE',
            entry,
          );
          return;
        }
        // Stale or missing → refresh, single-flight per group.
        const fresh = await refresh(group);
        if (fresh) {
          await send(200, fresh.body, 'MISS', fresh);
        } else if (entry) {
          await send(200, entry.body, 'STALE-ERROR', entry); // upstream down — stale beats empty
        } else {
          await send(
            502,
            'celestrak fetch failed and no cache available',
            'NONE',
          );
        }
      } catch (err) {
        console.error('[celestrak-proxy] request failed');
        await send(500, 'celestrak proxy error', 'ERROR');
      }
    };
    return {
      route: feed.route,
      handler,
      mem,
      readDisk,
      restore,
      stale,
      refresh,
      cooldownUntil,
    };
  }

  const handlers = feeds.map(createFeedHandler);
  const [tle] = handlers;
  const countRequests = new Map();
  const readLayerCount = () =>
    coalesceProxyRequest(countRequests, 'count', scanLayerCount).promise;

  async function scanLayerCount() {
    const saved = await Promise.all(
      coreGroups.map((group) =>
        tle.mem.has(group) ? null : tle.readDisk(group),
      ),
    );
    const ids = new Set();
    let at = Infinity;
    let missing = 0;
    for (const [index, group] of coreGroups.entries()) {
      // Counts don't warm the route cache. Prefer any refresh that landed
      // in memory while the count was reading the disk.
      const entry = tle.mem.get(group) ?? saved[index];
      // OMM JSON, or TLE text from a cache written before the switch.
      const records = entry ? parseOrbitalElements(entry.body) : [];
      if (!records.length) {
        missing++;
        continue;
      }
      at = Math.min(at, entry.at);
      for (const record of records) ids.add(elementsCatalogNumber(record));
    }
    return ids.size ? { count: ids.size, at, complete: missing === 0 } : null;
  }

  /** Fetch the core TLE groups into the feed cache, unless the feed is cooling down. */
  function warmLayerCount() {
    if (Date.now() < tle.cooldownUntil()) return null;
    return (async () => {
      // Every group's disk cache is read before any group fetches, so the
      // cooldown is checked once for the round, after the reads: a group's
      // failure never stops a sibling (which one fetched would depend on the
      // disk), and one from outside the round, during the reads, still holds
      // it off. Which groups are stale is read after the reads too, so a
      // refresh that landed meanwhile is not fetched again.
      await Promise.all(coreGroups.map((group) => tle.restore(group)));
      if (Date.now() < tle.cooldownUntil()) return;
      await Promise.all(
        coreGroups
          .filter((group) => tle.stale(group))
          .map((group) => tle.refresh(group)),
      );
    })();
  }

  const installMiddleware = (server) => {
    for (const { route, handler } of handlers)
      server.middlewares.use(route, handler);
  };
  return {
    name: 'celestrak-proxy',
    api: { readLayerCount, warmLayerCount },
    configureServer: installMiddleware,
    configurePreviewServer: installMiddleware,
  };
}
