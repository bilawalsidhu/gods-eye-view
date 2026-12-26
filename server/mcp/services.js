/**
 * Local composition of tool services: Core's default services, pointed at a
 * running God's Eye View server's `/api` routes.
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { photonEndpointSetting } from '../../build/photonEndpoint.js';
import { createPhotonGeocoder } from '../../src/keylessGeocoder.js';
import { ToolError } from '../../src/tools/catalog.js';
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
  return async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith('file:')) return readBundled(url);
    const target =
      typeof input === 'string' && input.startsWith('/')
        ? new URL(input, base)
        : input;
    try {
      return await fetchImpl(target, init);
    } catch (error) {
      throw unreachableError(error, target, base) ?? error;
    }
  };
}

// Why a connection failed, by Node's error code: general enough to show a
// model, and enough for a person to know where to look.
const CONNECTION_REASONS = [
  [/^(ENOTFOUND|EAI_AGAIN)$/, 'its name did not resolve'],
  [/^ECONNREFUSED$/, 'the connection was refused'],
  [/^(ECONNRESET|UND_ERR_SOCKET)$/, 'the connection was reset'],
  [/^(ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT)$/, 'the connection timed out'],
  [
    /CERT|^UNABLE_TO_(GET_ISSUER|VERIFY_LEAF)|SELF_SIGNED/,
    'its HTTPS certificate was not trusted (a proxy or antivirus inspecting HTTPS can cause this)',
  ],
];

/**
 * Turn a failure to connect at all into an error the tool can report: which
 * host this process could not reach and why. Node's fetch reports these as a
 * TypeError ("fetch failed") whose `cause` carries the system code. Only the
 * codes in CONNECTION_REASONS are rewritten: Node's fetch fails the same way
 * after the host has answered (a refused redirect, a headers timeout), and
 * those, like an abort or an HTTP status, return null and pass through.
 * Only the host is named, never the path or query, which can carry keys.
 */
export function unreachableError(error, target, apiBase) {
  // A TypeError without a cause is a bad request, not a failed connection.
  if (error?.name !== 'TypeError' || error.cause == null) return null;
  let url;
  try {
    url = new URL(String(target instanceof Request ? target.url : target));
  } catch {
    return null;
  }
  const code = String(error.cause.code ?? '');
  const reason = CONNECTION_REASONS.find(([pattern]) => pattern.test(code));
  if (!reason) return null;
  const why = ` (${reason[1]})`;
  if (url.origin === apiBase.origin)
    return new ToolError(
      'unavailable',
      `Could not reach God's Eye View at ${apiBase.origin}${why}. ` +
        'Check that the app is running and that --api-base points at it.',
    );
  return new ToolError(
    'unavailable',
    `Could not reach ${url.host} from the MCP server${why}. ` +
      'The app may still load it in the browser: this server is a separate ' +
      'Node process and does not use the browser or system proxy settings.',
  );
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
 */
export function createLocalToolServices({
  photonUrl = process.env.PHOTON_URL,
  ...options
} = {}) {
  const fetchImpl = createApiFetch(options);
  const endpoint = photonEndpointSetting(photonUrl);
  return createToolServices({
    fetchImpl,
    appUrl: options.apiBase ?? DEFAULT_API_BASE,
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
