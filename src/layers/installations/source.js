import { waitForSignal } from '../../sources/requestDeadline.js';
import {
  anchorMilitaryRecord,
  loadMilitaryNames,
  militaryNamesInView,
  nameMilitaryFragment,
} from '../../data/militaryNames.js';
import { createOpenFreeMapSource } from '../../sources/openFreeMap.js';
import { mergeMilitaryFragments } from '../../sources/militaryTileGeometry.js';
import { tilesForBounds } from '../../data/tomtomTiles.js';
import {
  isUnavailableCapability,
  sourceResponseError,
} from '../../sources/capability.js';
import { normalizeMilitaryInstallations } from '../../data/militaryInstallationData.js';

/** Preserve legacy cache admission even when the explicit saturation flag is absent. */
export function installationResponseSaturated(payload) {
  if (typeof payload?.saturated === 'boolean') return payload.saturated;
  const cap = Number(payload?.elementCap);
  if (!Number.isFinite(cap) || cap <= 0) return false;
  return Array.isArray(payload?.elements) && payload.elements.length >= cap;
}

/**
 * OpenMapTiles carries `landuse=military` only from z9; coarser tiles omit it,
 * so a view that needs them would read as an empty (falsely all-clear) area.
 */
export const MILITARY_TILE_MIN_ZOOM = 9;

/** Per-view tile cap for installation tiles. */
export const MILITARY_TILE_MAX = 16;

const ACCESS_DENIAL_STATUSES = new Set([401, 403]);
const ACCESS_DENIAL_CODES = new Set([
  'VIEWER_PASS_UNAVAILABLE',
  'AUTH_REQUIRED',
  'AUTH_UNAVAILABLE',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'ACCESS_DENIED',
]);
const TRANSIENT_OVERPASS_STATUSES = new Set([429, 502, 503, 504]);
const TRANSIENT_OVERPASS_REASONS = new Set([
  'rate_limited',
  'timeout',
  'query_failed',
]);
const TRANSIENT_TRANSPORT_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_CLOSED',
]);

function isAccessDenial(response, body) {
  if (ACCESS_DENIAL_STATUSES.has(response?.status)) return true;
  const code = typeof body?.code === 'string' ? body.code.toUpperCase() : '';
  return ACCESS_DENIAL_CODES.has(code);
}

function isTransientOverpassFailure(response, body) {
  if (isAccessDenial(response, body)) return false;
  return (
    TRANSIENT_OVERPASS_STATUSES.has(response?.status) ||
    TRANSIENT_OVERPASS_REASONS.has(body?.reason)
  );
}

function isTransientTransportError(error) {
  if (!error || error.retryable === false) return false;
  if (error.name === 'TimeoutError' || error instanceof TypeError) return true;
  const code = error.code || error.cause?.code;
  return typeof code === 'string' && TRANSIENT_TRANSPORT_CODES.has(code);
}

function cancelResponseBody(response) {
  try {
    response?.body?.cancel?.()?.catch?.(() => {});
  } catch {
    /* already disturbed or closed */
  }
}

/**
 * Pick the finest installation tile zoom that fits the view, or null when even
 * z9 would exceed the tile cap (the caller uses bundled named points).
 * @param {{south:number, west:number, north:number, east:number}} box View box.
 * @returns {number|null} Tile zoom.
 */
export function installationTileZoom(box) {
  let zoom =
    Math.max(box.north - box.south, box.east - box.west) > 0.2 ? 10 : 12;
  const fits = (z) =>
    tilesForBounds(box, z, { maxTiles: MILITARY_TILE_MAX + 1 }).length <=
    MILITARY_TILE_MAX;
  while (zoom > MILITARY_TILE_MIN_ZOOM && !fits(zoom)) zoom -= 1;
  return fits(zoom) ? zoom : null;
}

/**
 * Square window around a context subject that fits the installation tile cap
 * at the military minimum zoom: 100 km half-width at mid latitudes, shrinking
 * toward the poles where z9 tiles are shorter.
 * @param {{latitude:number, longitude:number}} anchor Subject position.
 * @returns {{south:number, west:number, north:number, east:number,
 *   radiusM:number}|null} Bounded box, or null for an invalid anchor.
 */
export function installationAnchorBox(anchor) {
  const { latitude, longitude } = anchor || {};
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    Math.abs(latitude) > 85 ||
    Math.abs(longitude) > 180
  )
    return null;
  for (let radiusM = 100_000; radiusM >= 10_000; radiusM *= 0.8) {
    const latSpan = radiusM / 111_320;
    const lonSpan =
      latSpan / Math.max(0.05, Math.cos((latitude * Math.PI) / 180));
    const box = {
      south: Math.max(-85, latitude - latSpan),
      north: Math.min(85, latitude + latSpan),
      west: Math.max(-180, longitude - lonSpan),
      east: Math.min(180, longitude + lonSpan),
    };
    if (
      tilesForBounds(box, MILITARY_TILE_MIN_ZOOM, {
        maxTiles: MILITARY_TILE_MAX + 1,
      }).length <= MILITARY_TILE_MAX
    )
      return { ...box, radiusM: Math.round(radiusM) };
  }
  return null;
}

/** Read mapped installations and explicit nearby-place searches through fixed endpoints. */
export function createInstallationSource({
  fetchImpl = (...args) => globalThis.fetch(...args),
  tileFetchImpl = (...args) => globalThis.fetch(...args),
  loadNames = loadMilitaryNames,
  mapTiles = createOpenFreeMapSource({
    fetchImpl: tileFetchImpl,
    selectDecoded: ({ military }) => ({ military }),
  }),
} = {}) {
  let overpassUnavailable = false;
  const installationIds = new Map();
  // Marker points of unnamed areas, shared by every tile zoom and by Overpass
  // so a change of source or zoom never moves a marker.
  const installationAnchors = new Map();
  async function getNamedSites(box, signal, thinned = true) {
    const names = await waitForSignal(loadNames(), signal).catch((cause) => {
      signal?.throwIfAborted();
      throw Object.assign(
        new Error('Mapped names temporarily unavailable', { cause }),
        {
          failureReason: 'names_unavailable',
        },
      );
    });
    signal?.throwIfAborted();
    // The map keeps one site per display cell; queries can ask for all.
    const { records, count } = militaryNamesInView(
      names,
      box,
      thinned ? undefined : Infinity,
      thinned,
    );
    return {
      records,
      namedInView: count,
      wide: true,
      status: 'ready',
      tileSource: true,
      saturated: false,
      droppedCount: 0,
      source: 'OpenStreetMap',
    };
  }
  async function getTileSites(box, signal, thinned) {
    const zoom = installationTileZoom(box);
    if (zoom === null) return getNamedSites(box, signal, thinned);
    let names = null;
    const namesJob = waitForSignal(loadNames(), signal)
      .then((loaded) => {
        names = loaded;
        return loaded;
      })
      .catch(() => null);
    let result;
    try {
      result = await mapTiles.fetchBounds(box, { zoom, signal });
    } catch (error) {
      signal?.throwIfAborted();
      if (error?.name === 'AbortError') throw error;
      // Name the tile source: an Overpass reason here would be untrue.
      throw Object.assign(
        error instanceof Error ? error : new Error(String(error)),
        {
          failureReason: 'tiles_unavailable',
        },
      );
    }
    signal?.throwIfAborted();
    const snapshot = (names) => {
      const fragments = result.tiles
        .flatMap((tile) => tile.military)
        .map((record) => nameMilitaryFragment(record, names));
      const retrievedAt = new Date().toISOString();
      return {
        records: mergeMilitaryFragments(
          fragments.slice(0, 2048),
          installationIds,
          installationAnchors,
        ).map((record) => ({
          ...record,
          // Polygons are answered at once, ahead of the names pack. Until it
          // loads, any of them may prove to be a named installation whose
          // marker belongs at its label point, so none is given a marker yet.
          ...(names ? {} : { markerPending: true }),
          retrievedAt,
          sources: record.sources.map((source) => ({ ...source, retrievedAt })),
        })),
        status: 'ready',
        droppedCount: 0,
        saturated: result.partial || fragments.length > 2048,
        source: 'OpenStreetMap tiles',
        tileSource: true,
      };
    };
    const payload = snapshot(names);
    if (!names)
      payload.enrichment = namesJob.then((loaded) =>
        loaded && !signal?.aborted ? snapshot(loaded) : null,
      );
    return payload;
  }
  async function fallbackToTiles(box, signal, thinned, originalError) {
    try {
      return await getTileSites(box, signal, thinned);
    } catch (tileError) {
      signal?.throwIfAborted();
      if (tileError?.name === 'AbortError') throw tileError;
      throw originalError;
    }
  }
  return {
    destroy() {
      mapTiles.clear();
      installationIds.clear();
      installationAnchors.clear();
    },
    async getMappedSites(box, { exact = false, thinned = true, signal } = {}) {
      const { south, west, north, east } = box || {};
      if (
        ![south, west, north, east].every(Number.isFinite) ||
        south < -90 ||
        north > 90 ||
        west < -180 ||
        west > 180 ||
        east < -180 ||
        east > 180 ||
        north <= south ||
        east === west
      )
        throw new TypeError('A bounded installation viewport is required');
      signal?.throwIfAborted();
      if (east < west || north - south > 10 || east - west > 10)
        return getNamedSites(box, signal, thinned);
      if (overpassUnavailable) return getTileSites(box, signal, thinned);
      const query = new URLSearchParams(
        Object.entries({ south, west, north, east }).map(([key, value]) => [
          key,
          value.toFixed(5),
        ]),
      );
      if (exact) query.set('exact', '1');
      // The names pack holds each named area's marker point. It is read
      // alongside Overpass and awaited before the answer, so a site is never
      // drawn at its bounds midpoint and then moved. A pack that cannot be
      // read leaves each site at its own point for good.
      const namesJob = waitForSignal(loadNames(), signal).catch(() => null);
      let response;
      try {
        response = await fetchImpl(`/api/military-installations?${query}`, {
          signal,
        });
      } catch (error) {
        signal?.throwIfAborted();
        if (error?.name === 'AbortError') throw error;
        if (isTransientTransportError(error))
          return fallbackToTiles(box, signal, thinned, error);
        throw error;
      }
      if (signal?.aborted) {
        cancelResponseBody(response);
        signal.throwIfAborted();
      }
      let body = null;
      if (response.ok) {
        try {
          body = await response.json();
        } catch (error) {
          cancelResponseBody(response);
          signal?.throwIfAborted();
          if (error?.name === 'AbortError') throw error;
          if (isTransientTransportError(error))
            return fallbackToTiles(box, signal, thinned, error);
          throw error;
        }
      } else {
        try {
          body = await response.json();
        } catch (error) {
          cancelResponseBody(response);
          signal?.throwIfAborted();
          if (error?.name === 'AbortError') throw error;
          body = null;
        }
      }
      if (signal?.aborted) {
        cancelResponseBody(response);
        signal.throwIfAborted();
      }
      if (isAccessDenial(response, body))
        throw Object.assign(
          sourceResponseError(
            body,
            response,
            'Installation context unavailable',
          ),
          { failureReason: 'unavailable' },
        );
      if (isUnavailableCapability(body)) {
        overpassUnavailable = true;
        return getTileSites(box, signal, thinned);
      }
      if (!response.ok) {
        const failureReason = TRANSIENT_OVERPASS_REASONS.has(body?.reason)
          ? body.reason
          : response.status === 429
            ? 'rate_limited'
            : response.status === 504
              ? 'timeout'
              : 'unavailable';
        const error = Object.assign(
          sourceResponseError(
            body,
            response,
            'Installation context unavailable',
          ),
          { failureReason },
        );
        if (isTransientOverpassFailure(response, body))
          return fallbackToTiles(box, signal, thinned, error);
        throw error;
      }
      if (!Array.isArray(body?.elements))
        throw new Error('Malformed installation snapshot');
      const normalized = normalizeMilitaryInstallations(
        body,
        body.retrievedAt || new Date().toISOString(),
      );
      const names = await namesJob;
      signal?.throwIfAborted();
      return {
        ...normalized,
        records: normalized.records.map((record) =>
          anchorMilitaryRecord(record, names, installationAnchors),
        ),
        status: body.status,
        saturated: installationResponseSaturated(body),
      };
    },
    async searchNearby({ latitude, longitude, radiusM }, { signal } = {}) {
      if (
        ![latitude, longitude, radiusM].every(Number.isFinite) ||
        Math.abs(latitude) > 90 ||
        Math.abs(longitude) > 180 ||
        radiusM < 1000 ||
        radiusM > 50000
      )
        throw new TypeError('Invalid nearby installation search');
      signal?.throwIfAborted();
      const response = await fetchImpl(
        `/api/google/text-search?${new URLSearchParams({
          q: 'military installation',
          lat: latitude.toFixed(5),
          lon: longitude.toFixed(5),
          radiusM: String(radiusM),
        })}`,
        { signal },
      );
      const payload = await response.json();
      signal?.throwIfAborted();
      if (!response.ok)
        throw new Error(
          payload?.error || `Google Places HTTP ${response.status}`,
        );
      if (!Array.isArray(payload?.places))
        throw new Error('Malformed nearby-place snapshot');
      return payload;
    },
  };
}
