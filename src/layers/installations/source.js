import { waitForSignal } from '../../sources/requestDeadline.js';
import {
  anchorMilitaryRecord,
  findMilitaryNames,
  foldInstallationName,
  isDistinctInstallationName,
  loadMilitaryNames,
  militaryNamesInView,
  nameMilitaryFragment,
  searchMilitaryNames,
} from '../../data/militaryNames.js';
export {
  findMilitaryNames,
  foldInstallationName,
  isDistinctInstallationName,
  loadMilitaryNames,
  searchMilitaryNames,
};
import { createOpenFreeMapSource } from '../../sources/openFreeMap.js';
import {
  mergeMilitaryFragments,
  militaryOsmKey,
} from '../../sources/militaryTileGeometry.js';
import {
  lonLatToTile,
  tileToBBox,
  tilesForBounds,
} from '../../data/tomtomTiles.js';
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

/**
 * Tiles one selected site's whole footprint may be read from: the selected
 * site alone, never a view's ambient load.
 */
export const SITE_FOOTPRINT_TILE_MAX = 48;

/**
 * Finest tile zoom, z12 down to z9, at which a site's box fits the site
 * footprint tile cap, or null when even z9 does not.
 * @param {{south:number, west:number, north:number, east:number}} box Site box.
 * @returns {number|null} Tile zoom.
 */
export function siteFootprintZoom(box) {
  for (let zoom = 12; zoom >= MILITARY_TILE_MIN_ZOOM; zoom -= 1)
    if (
      tilesForBounds(box, zoom, { maxTiles: SITE_FOOTPRINT_TILE_MAX + 1 })
        .length <= SITE_FOOTPRINT_TILE_MAX
    )
      return zoom;
  return null;
}

/**
 * The neighbouring tiles a tile fragment's polygon runs on into: one for each
 * edge of its tile that the clipped ring lies along.
 * @param {object} fragment A decoded tile fragment with `tileBounds`.
 * @returns {Array<{z:number, x:number, y:number}>} Neighbouring tiles.
 */
function tilesBeyond(fragment) {
  const box = fragment.tileBounds;
  const zoom = fragment.tileZoom;
  if (!box || !Number.isInteger(zoom)) return [];
  const { x, y } = lonLatToTile(
    (box.west + box.east) / 2,
    (box.south + box.north) / 2,
    zoom,
  );
  const epsilon = 1e-8;
  const sides = [
    [0, box.west, -1, 0],
    [0, box.east, 1, 0],
    [1, box.south, 0, 1],
    [1, box.north, 0, -1],
  ];
  const beyond = [];
  for (const [axis, edge, dx, dy] of sides) {
    const along = (fragment.rings || [fragment.footprint]).some((ring) =>
      ring.some(
        (point, i) =>
          i > 0 &&
          Math.abs(point[axis] - edge) < epsilon &&
          Math.abs(ring[i - 1][axis] - edge) < epsilon,
      ),
    );
    const size = 2 ** zoom;
    const next = { z: zoom, x: (x + dx + size) % size, y: y + dy };
    if (along && next.y >= 0 && next.y < size) beyond.push(next);
  }
  return beyond;
}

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
      // xray: ignore-next[JS-QUAL-008]  the first source's own error goes on; the fallback's is secondary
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
    /**
     * One selected site's whole footprint from map tiles: every fragment of
     * the given OSM elements in the tiles its box covers, followed across the
     * edge of those tiles while the polygon runs on, within the site
     * footprint tile cap. A view's tiles hold only what that view covers;
     * this reads the site alone, so its outline closes all the way round.
     * @param {{keys: Set<string>, box: object}} site The site's OSM element
     *   keys (`w123`) or tile feature keys, and a box it is known to cover.
     * @param {{signal?: AbortSignal}} [options]
     * @returns {Promise<{footprints: Array, outlineLines: Array,
     *   tileZoom: number, closed: boolean, partial: boolean}|null>} Null when
     *   every tile was read and they hold none of the site; `closed` false
     *   when the cap or a failed tile left an edge open, `partial` true when
     *   a tile failed. Rejects when a tile failed and the rest hold none of
     *   the site.
     */
    async getSiteFootprint({ keys, box }, { signal } = {}) {
      const { south, west, north, east } = box || {};
      if (
        !(keys instanceof Set) ||
        !keys.size ||
        ![south, west, north, east].every(Number.isFinite) ||
        north < south ||
        east < west
      )
        throw new TypeError('A selected site and its box are required');
      signal?.throwIfAborted();
      const zoom = siteFootprintZoom(box);
      if (zoom === null) return null;
      const tileKey = (tile) => `${tile.x}/${tile.y}`;
      const wanted = new Map(
        tilesForBounds(box, zoom, { maxTiles: SITE_FOOTPRINT_TILE_MAX }).map(
          (tile) => [tileKey(tile), tile],
        ),
      );
      const read = new Set();
      const own = [];
      let closed = true;
      // A tile that failed: the next read may bring it.
      let partial = false;
      // Each round reads the tiles the polygon ran on into; the cap ends it.
      for (;;) {
        const pending = [...wanted.values()].filter(
          (tile) => !read.has(tileKey(tile)),
        );
        if (!pending.length) break;
        const found = [];
        for (let i = 0; i < pending.length; i += MILITARY_TILE_MAX) {
          const tiles = pending.slice(i, i + MILITARY_TILE_MAX);
          const bounds = tiles.map((tile) => tileToBBox(zoom, tile.x, tile.y));
          const result = await mapTiles.fetchBounds(
            {
              south: Math.min(...bounds.map((b) => b.south)),
              north: Math.max(...bounds.map((b) => b.north)),
              west: Math.min(...bounds.map((b) => b.west)),
              east: Math.max(...bounds.map((b) => b.east)),
            },
            { zoom, signal, tiles },
          );
          signal?.throwIfAborted();
          if (result.partial) partial = true;
          for (const tile of tiles) read.add(tileKey(tile));
          for (const tile of result.tiles)
            for (const fragment of tile.military || [])
              if (
                keys.has(
                  militaryOsmKey(fragment.featureKey) ?? fragment.featureKey,
                )
              )
                found.push(fragment);
        }
        own.push(...found);
        // The polygon runs on past a tile not read yet: read that one too.
        for (const fragment of found)
          for (const tile of tilesBeyond(fragment)) {
            if (wanted.has(tileKey(tile))) continue;
            if (wanted.size >= SITE_FOOTPRINT_TILE_MAX) closed = false;
            else wanted.set(tileKey(tile), tile);
          }
      }
      // None of the site in the tiles read: with a tile missing that is no
      // answer (the site may be in that one), so the caller reads again.
      if (!own.length && partial)
        throw Object.assign(new Error('Map tiles temporarily unavailable'), {
          failureReason: 'tiles_unavailable',
        });
      if (!own.length) return null;
      return {
        footprints: own.map(
          (fragment) => fragment.rings || [fragment.footprint],
        ),
        outlineLines: own.flatMap(
          (fragment) => fragment.outlineLines || [fragment.footprint],
        ),
        tileZoom: zoom,
        closed: closed && !partial,
        partial,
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
