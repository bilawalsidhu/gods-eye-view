/**
 * Local composition of tool services: Core's default services, pointed at a
 * running God's Eye View server's `/api` routes.
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { openFreeMapTileJsonSetting } from '../../build/openFreeMapTileJson.js';
import { photonEndpointSetting } from '../../build/photonEndpoint.js';
import { createPhotonGeocoder } from '../../src/keylessGeocoder.js';
import { openFreeMapTileJsonUrl } from '../../src/sources/openFreeMap.js';
import { createToolServices } from '../../src/tools/services.js';

// Bundled data some sources read by module-relative URL.
const BUNDLED_DATA = new URL('../../src/data/local_data/', import.meta.url);

export const DEFAULT_API_BASE = 'http://localhost:4173';

/**
 * Resolve the sources' relative `/api/...` requests against `apiBase`, and
 * serve `file:` URLs inside the bundled data directory from disk, as a
 * browser would load those module-relative assets.
 */
export function createApiFetch({
  apiBase = DEFAULT_API_BASE,
  fetchImpl = (...args) => globalThis.fetch(...args),
} = {}) {
  const base = new URL(apiBase);
  if (!['http:', 'https:'].includes(base.protocol))
    throw new TypeError(`apiBase must be an http(s) URL: ${apiBase}`);
  return (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith('file:')) return readBundled(url);
    return fetchImpl(
      typeof input === 'string' && input.startsWith('/')
        ? new URL(input, base)
        : input,
      init,
    );
  };
}

async function readBundled(url) {
  const href = new URL(url).href;
  if (!href.startsWith(BUNDLED_DATA.href) || href.includes('/../'))
    return new Response(null, { status: 404 });
  try {
    const body = await readFile(fileURLToPath(href));
    return new Response(body, {
      headers: {
        'Content-Type': href.endsWith('.json')
          ? 'application/json'
          : 'application/octet-stream',
      },
    });
  } catch {
    return new Response(null, { status: 404 });
  }
}

/**
 * Construct every service Core's tools read, backed by the local server. With
 * no geocoder there, place names go to Photon, as the search box's do:
 * `photonUrl` is the operator's PHOTON_URL, and empty turns it off.
 * `openFreeMapTileJsonUrl` is the operator's OPENFREEMAP_TILEJSON_URL, which
 * Street Traffic and Mapped Installations read here as the page does; a path on
 * the app's own origin resolves against `apiBase`, and an invalid value throws.
 */
export function createLocalToolServices({
  photonUrl = process.env.PHOTON_URL,
  openFreeMapTileJsonUrl: tileJsonSetting = process.env
    .OPENFREEMAP_TILEJSON_URL,
  ...options
} = {}) {
  const fetchImpl = createApiFetch(options);
  const endpoint = photonEndpointSetting(photonUrl);
  const appUrl = options.apiBase ?? DEFAULT_API_BASE;
  return createToolServices({
    fetchImpl,
    appUrl,
    tileJsonUrl: openFreeMapTileJsonUrl(
      openFreeMapTileJsonSetting(tileJsonSetting),
      appUrl,
    ),
    panelKey: options.panelKey,
    keylessGeocoder:
      endpoint === null
        ? null
        : createPhotonGeocoder({
            // A browser names its language; Node does not, and Photon then
            // ranks "Sweden" (Sverige) and "Gothenburg" (Göteborg) by local
            // names, where the towns of that name in America match better.
            fetchImpl: (url, init) =>
              fetchImpl(url, { ...init, headers: { 'Accept-Language': 'en' } }),
            endpoint,
          }),
  });
}
