import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  joinLiveTvCatalog,
  normalizeLiveTvCatalog,
} from '../../../src/layers/liveTv/catalog.js';
import { readResponseJsonCapped, writeJsonAtomic } from '../common/http.js';

export const LIVE_TV_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_FILE = 'catalog.json';
const SOURCES = Object.freeze({
  channels: 'https://iptv-org.github.io/api/channels.json',
  streams: 'https://iptv-org.github.io/api/streams.json',
  logos: 'https://iptv-org.github.io/api/logos.json',
});
const RESPONSE_LIMITS = Object.freeze({
  channels: 24 * 1024 * 1024,
  streams: 48 * 1024 * 1024,
  logos: 16 * 1024 * 1024,
});
const UPSTREAM_TIMEOUT_MS = 60_000;

function validDatasetUrl(value) {
  if (typeof value !== 'string') return null;
  for (const url of Object.values(SOURCES)) if (value === url) return url;
  return null;
}

function isPublicIpv4(address) {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) return false;
  const octets = address.split('.').map(Number);
  if (
    octets.length !== 4 ||
    octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)
  )
    return false;
  const [first, second, third] = octets;
  return !(
    first === 0 ||
    first === 10 ||
    first === 127 ||
    first >= 224 ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 &&
      ((second === 0 && (third === 0 || third === 2)) || second === 168)) ||
    (first === 192 && second === 88 && third === 99) ||
    (first === 198 &&
      (second === 18 || second === 19 || (second === 51 && third === 100))) ||
    (first === 203 && second === 0 && third === 113)
  );
}

function lookupPublicCatalogHost(hostname, options, callback) {
  if (hostname !== 'iptv-org.github.io') {
    callback(new Error('Unregistered Live TV catalog host'));
    return;
  }
  dnsLookup(hostname, { all: true, verbatim: true })
    .then((addresses) => {
      const publicAddresses = addresses.filter(
        ({ address, family }) => family === 4 && isPublicIpv4(address),
      );
      if (!publicAddresses.length)
        throw new Error('No public IPv4 address for Live TV catalog host');
      if (options.all) callback(null, publicAddresses);
      else
        callback(null, publicAddresses[0].address, publicAddresses[0].family);
    })
    .catch(callback);
}

function fetchCatalogUrl(url, { signal }) {
  return new Promise((resolve, reject) => {
    const request = httpsRequest(
      url,
      {
        headers: { Accept: 'application/json' },
        lookup: lookupPublicCatalogHost,
      },
      (incoming) => {
        incoming.once('close', cleanup);
        try {
          resolve(
            new Response(Readable.toWeb(incoming), {
              status: incoming.statusCode,
              headers: incoming.headers,
            }),
          );
        } catch (error) {
          cleanup();
          reject(error);
        }
      },
    );
    const abort = () => request.destroy(signal.reason);
    const cleanup = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    request.once('error', (error) => {
      cleanup();
      reject(error);
    });
    if (signal.aborted) abort();
    else request.end();
  });
}

/** Build the bounded, single-flight catalog proxy with a 24-hour disk cache. */
export function createLiveTvCatalogMiddleware({
  fetchImpl = fetchCatalogUrl,
  now = Date.now,
  cacheDir = path.resolve(process.cwd(), '.gev-cache', 'live-tv'),
  logger = console,
} = {}) {
  const cacheFile = path.join(cacheDir, CACHE_FILE);
  let memoryCache = null;
  let refreshPromise = null;

  async function readDiskCache() {
    let text;
    try {
      const stat = await fs.stat(cacheFile);
      if (!stat.isFile() || stat.size > 96 * 1024 * 1024) return null;
      text = await fs.readFile(cacheFile, 'utf8');
    } catch (error) {
      if (error?.code !== 'ENOENT')
        logger.warn?.('Live TV disk cache could not be read', error);
      return null;
    }
    try {
      const parsed = JSON.parse(text);
      const catalog = normalizeLiveTvCatalog(parsed.catalog);
      if (
        !Number.isFinite(parsed.cachedAt) ||
        now() - parsed.cachedAt < 0 ||
        now() - parsed.cachedAt >= LIVE_TV_CACHE_TTL_MS
      )
        return null;
      return { cachedAt: parsed.cachedAt, catalog };
    } catch (error) {
      logger.warn?.('Live TV disk cache was invalid', error);
      return null;
    }
  }

  async function fetchDataset(name) {
    const url = validDatasetUrl(SOURCES[name]);
    if (!url) throw new Error('Unregistered Live TV catalog URL');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
    try {
      const response = await fetchImpl(url, {
        headers: { Accept: 'application/json' },
        redirect: 'manual',
        signal: controller.signal,
      });
      if (
        !response.ok ||
        response.redirected ||
        (response.url && response.url !== url)
      ) {
        await response.body?.cancel?.();
        throw new Error(
          `iptv-org ${name} catalog returned an invalid response`,
        );
      }
      return await readResponseJsonCapped(
        response,
        RESPONSE_LIMITS[name],
        controller.signal,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async function refresh() {
    const [channels, streams, logos] = await Promise.all([
      fetchDataset('channels'),
      fetchDataset('streams'),
      fetchDataset('logos'),
    ]);
    const catalog = joinLiveTvCatalog({ channels, streams, logos }, { now });
    const cachedAt = now();
    await fs.mkdir(cacheDir, { recursive: true });
    await writeJsonAtomic(cacheFile, { cachedAt, catalog });
    memoryCache = { cachedAt, catalog };
    return memoryCache;
  }

  async function getCatalog() {
    if (memoryCache && now() - memoryCache.cachedAt < LIVE_TV_CACHE_TTL_MS)
      return memoryCache.catalog;
    const disk = await readDiskCache();
    if (disk) {
      memoryCache = disk;
      return disk.catalog;
    }
    if (!refreshPromise)
      refreshPromise = refresh().finally(() => {
        refreshPromise = null;
      });
    return (await refreshPromise).catalog;
  }

  return async function liveTvCatalogMiddleware(req, res) {
    const requestUrl = new URL(req.url || '/', 'http://localhost');
    if (requestUrl.pathname !== '/catalog') {
      res.writeHead(404, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify({ error: 'Unknown Live TV route' }));
      return;
    }
    if (req.method !== 'GET') {
      res.writeHead(405, { Allow: 'GET', 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    try {
      const catalog = await getCatalog();
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=86400',
      });
      res.end(JSON.stringify(catalog));
    } catch (error) {
      logger.error?.('Live TV catalog refresh failed', error);
      res.writeHead(503, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify({ error: 'Live TV catalog is unavailable' }));
    }
  };
}
