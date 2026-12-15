import { msg } from '../../../../i18n/marker.js';
import { appBaseHref } from '../../../../sources/appBaseUrl.js';
import { requestWithDeadline } from '../../../../sources/requestDeadline.js';
import { readResponseJsonCapped } from '../../../../sources/httpBody.js';
import { NEAREST_RADIUS_M } from '../../policy.js';
import {
  NEAREST_IMAGE_FIELDS,
  NEAREST_LIMIT,
  NEAREST_TIMEOUT_MS,
  OVERVIEW_MAX_BYTES,
  OVERVIEW_MAX_CELLS,
  SEQUENCE_IMAGE_FIELDS,
  SEQUENCE_IMAGES_LIMIT,
} from './policy.js';

/** English data: Street Level's UI translates it. */
const NO_ANSWER = msg('Mapillary did not answer in time — try again');

/** HTTP error flagged `keyRequired`, `keyRejected` or `retryAfterSec` (429). */
export class MapillarySourceError extends Error {
  constructor(message, { status = 0, payload = null, retryAfterSec } = {}) {
    super(message);
    this.name = 'MapillarySourceError';
    this.status = status;
    this.payload = payload;
    this.keyRequired = payload?.keyRequired ?? payload?.error === 'no_key';
    this.keyRejected = payload?.keyRejected === true;
    const wait = Number(retryAfterSec ?? payload?.retryAfter);
    this.retryAfterSec =
      status === 429 ? (Number.isFinite(wait) && wait > 0 ? wait : 60) : null;
  }
}

/**
 * The response's JSON, or an error for a failed status. With `maxBytes` the
 * body is read capped: an oversized body (or an abort) throws.
 */
async function readJsonOrThrow(
  response,
  label,
  { maxBytes = null, signal } = {},
) {
  let payload = null;
  try {
    payload = maxBytes
      ? await readResponseJsonCapped(response, maxBytes, signal)
      : await response.json();
  } catch (error) {
    if (error?.code === 'RESPONSE_TOO_LARGE' || signal?.aborted) throw error;
    /* status is authoritative */
  }
  if (!response.ok)
    throw new MapillarySourceError(
      payload?.error?.message ||
        payload?.error ||
        `${label} HTTP ${response.status}`,
      { status: response.status, payload },
    );
  return payload;
}

/** `endpoint` with exactly one trailing slash, or '' when unset. */
function endpointBase(endpoint) {
  const text = String(endpoint || '').trim();
  return text ? text.replace(/\/*$/, '/') : '';
}

/**
 * Mapillary network access: tiles and Graph API lookups both go through this
 * app's server, which adds the client token (the browser never holds it).
 * Whether the server holds a token is learned from the status route; the
 * application asks once before it starts and passes the answer as
 * `configured`, so `hasToken()` is right from the first call, and the
 * provider's own status check keeps it current. With `graphEndpoint` (a Graph
 * API base that adds the token itself, such as a same-origin proxy), the
 * source's Graph lookups and the photo viewer's go there instead.
 * @param {{fetchImpl?: Function, endpoints?: object, graphEndpoint?: string,
 *   configured?: boolean}} options
 */
export function createMapillarySource({
  fetchImpl = (...args) => globalThis.fetch(...args),
  endpoints = {},
  graphEndpoint = '',
  configured: knownConfigured = false,
} = {}) {
  const namedGraphBase = endpointBase(graphEndpoint);
  const urls = {
    status: '/api/mapillary/status',
    tiles: '/api/mapillary/tiles',
    overview: '/api/mapillary/overview',
    graph: '/api/mapillary/graph',
    ...endpoints,
  };
  // The Graph base that adds the token: the one named, else this app's own.
  const graphBase = namedGraphBase || endpointBase(urls.graph);
  let configured = knownConfigured === true;

  async function graph(path, params = {}, { signal, timeoutMs = 0 } = {}) {
    if (!timeoutMs) return graphOnce(path, params, { signal });
    // The whole answer, body included, within `timeoutMs`; the caller's
    // abort still wins.
    try {
      return await requestWithDeadline(
        (deadline) => graphOnce(path, params, { signal: deadline }),
        { signal, timeoutMs },
      );
    } catch (error) {
      if (!signal?.aborted && error?.name === 'TimeoutError')
        throw new MapillarySourceError(NO_ANSWER, { status: 504 });
      throw error;
    }
  }

  async function graphOnce(path, params, { signal }) {
    const search = new URLSearchParams(params);
    const response = await fetchImpl(`${graphBase}${path}?${search}`, {
      signal,
    });
    return readJsonOrThrow(response, 'Mapillary graph');
  }

  return {
    /** Absolute Graph endpoint (with trailing slash) for MapillaryJS. */
    get graphEndpoint() {
      if (namedGraphBase) return namedGraphBase;
      // MapillaryJS resolves paths against this with `new URL`, so it must be
      // absolute and end in a slash. In the MCP Apps panel the app's address
      // is the one the panel names, not the host page's.
      return new URL(graphBase, appBaseHref()).href;
    },
    /**
     * Whether a Graph base was named, as opposed to this app's own route
     * (which always exists, token or not).
     */
    hasGraphProxy: () => Boolean(namedGraphBase),
    /** True once the server has said it holds a token. */
    hasToken: () => configured,

    async getStatus({ signal } = {}) {
      const response = await fetchImpl(urls.status, {
        signal,
        cache: 'no-store',
      });
      const status = await readJsonOrThrow(response, 'Mapillary status');
      configured = status?.configured === true;
      return status;
    },

    /** World coverage cells `[lon, lat, count, pointLon, pointLat]` (mean point, count, one real point of the cell); `configured: false` without a server token. */
    async getOverview({ signal } = {}) {
      const response = await fetchImpl(urls.overview, { signal });
      const payload = await readJsonOrThrow(response, 'Mapillary overview', {
        maxBytes: OVERVIEW_MAX_BYTES,
        signal,
      });
      if (
        payload?.cells != null &&
        (!Array.isArray(payload.cells) ||
          payload.cells.length > OVERVIEW_MAX_CELLS)
      )
        throw new MapillarySourceError(
          'Mapillary overview sent too many cells',
          {
            status: response.status,
          },
        );
      return payload;
    },

    /** Raw protobuf bytes for one tile; an empty array means no data. */
    async getTile(layer, z, x, y, { signal } = {}) {
      const response = await fetchImpl(
        `${urls.tiles}/${layer}/${z}/${x}/${y}`,
        {
          signal,
        },
      );
      if (response.status === 204) return new Uint8Array(0);
      if (!response.ok) {
        let payload = null;
        try {
          payload = await response.json();
        } catch {
          /* ignore */
        }
        throw new MapillarySourceError(
          payload?.error || `Tile HTTP ${response.status}`,
          {
            status: response.status,
            payload,
            retryAfterSec: response.headers?.get?.('retry-after') ?? undefined,
          },
        );
      }
      return new Uint8Array(await response.arrayBuffer());
    },

    async getSequenceImages(
      sequenceId,
      { signal, limit = SEQUENCE_IMAGES_LIMIT } = {},
    ) {
      const payload = await graph(
        'images',
        {
          sequence_ids: String(sequenceId),
          fields: SEQUENCE_IMAGE_FIELDS,
          limit: String(limit),
        },
        { signal },
      );
      return Array.isArray(payload?.data) ? payload.data : [];
    },

    /** Images within `NEAREST_RADIUS_M` of a point, in no particular order. */
    async nearestImages({ lat, lon }, { signal } = {}) {
      const payload = await graph(
        'images',
        {
          lat: String(lat),
          lng: String(lon),
          radius: String(NEAREST_RADIUS_M),
          limit: String(NEAREST_LIMIT),
          fields: NEAREST_IMAGE_FIELDS,
        },
        { signal, timeoutMs: NEAREST_TIMEOUT_MS },
      );
      return Array.isArray(payload?.data) ? payload.data : [];
    },
  };
}
