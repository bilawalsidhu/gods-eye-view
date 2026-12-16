import { roadIdentity } from './retention.js';
import { fromDegrees, toCartographicRadians } from '../../geo/ellipsoid.js';
import {
  copyInto,
  distance,
  distanceSquared,
  wrapLongitude,
} from '../../geo/vector.js';
import {
  canvasOf,
  findCamera,
  findFrame,
  findQuery,
} from '../../render/rendererOf.js';
import {
  floorReaderOf,
  roadHeightStations,
  viewerRoadSurface,
} from './surface.js';
import { matchFlowToRoads } from '../../data/flowMatch.js';
import { tileToBBox, tilesForBounds } from './footprint.js';
import { isUnavailableCapability } from '../../sources/capability.js';
import { requestWithDeadline } from '../../sources/requestDeadline.js';
import {
  CITY_OVERVIEW_FRESH_MS,
  CITY_OVERVIEW_MAX_ALTITUDE,
  CITY_OVERVIEW_MAX_TILES,
  CITY_OVERVIEW_MAX_ZOOM,
  CITY_OVERVIEW_MIN_ZOOM,
  CITY_XFADE_FLOOR_M,
  DOT_HEIGHT_OFFSET,
  FAST_FETCH_ALTITUDE,
  cityOverviewBudget,
  effectiveTrafficDotCap,
  roadDotBudget,
  trafficTierBudget,
} from './policy.js';
import {
  DIRECT_FLOW_MODE,
  ROAD_SOURCE_LABELS,
  resolveRoadMode,
} from './roadModes.js';
import { UPPER_CITY_ALTITUDE_M, prepareCityOverview } from './rendering.js';
import { msg } from '../../i18n/index.js';
import { nextTask } from '../../sources/vectorTiles.js';

const CITY_FETCH_TIMEOUT_MS = 12_000;
const CITY_OVERLAP_THRESHOLD = 0.72;
const CITY_MAX_LAT = 85;
/** +12% linear footprint padding so city arterials extend cleanly past viewport edges. */
const CITY_OVERVIEW_FOOTPRINT_PAD = 0.12;

/**
 * Whether `altitude` (metres) falls inside the city arterial overview range:
 * from the cross-fade floor (`CITY_XFADE_FLOOR_M`, 2.0 km) up to the City
 * hysteresis ceiling (`CITY_OVERVIEW_MAX_ALTITUDE`, 50.4 km).
 * @param {number} altitude
 * @returns {boolean}
 */
export function isCityOverviewAltitude(altitude) {
  return (
    Number.isFinite(altitude) &&
    altitude >= CITY_XFADE_FLOOR_M &&
    altitude <= CITY_OVERVIEW_MAX_ALTITUDE
  );
}

function intersection(a, b) {
  const west = Math.max(a.west, b.west);
  const east = Math.min(a.east, b.east);
  const south = Math.max(a.south, b.south);
  const north = Math.min(a.north, b.north);
  return west < east && south < north ? { west, east, south, north } : null;
}

/**
 * Sample the rendered ground footprint across the canvas when `viewRectangle()`
 * is unavailable (e.g. steep oblique tilts with sky along the top edge).
 */
function projectedVisibleBounds(viewer, center) {
  const canvas = canvasOf(viewer);
  const width = canvas?.clientWidth || canvas?.width || 0;
  const height = canvas?.clientHeight || canvas?.height || 0;
  if (!(width > 0 && height > 0)) return null;
  const query = findQuery(viewer);
  if (typeof query?.pickEllipsoid !== 'function') return null;
  const refLon = Number.isFinite(center?.lon) ? center.lon : null;
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  let hits = 0;
  for (let row = 0; row < 4; row++) {
    const y = ((row + 0.5) / 4) * height;
    for (let col = 0; col < 3; col++) {
      const x = (col / 2) * width;
      const pt = query.pickEllipsoid(x, y);
      const carto = pt && toCartographicRadians(pt);
      if (!carto) continue;
      const lat = (carto.lat * 180) / Math.PI;
      let lon = (carto.lon * 180) / Math.PI;
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      if (refLon !== null) {
        lon = refLon + (((((lon - refLon + 540) % 360) + 360) % 360) - 180);
      }
      if (lat < south) south = lat;
      if (lat > north) north = lat;
      if (lon < west) west = lon;
      if (lon > east) east = lon;
      hits += 1;
    }
  }
  if (hits < 2 || !(north > south) || !(east > west) || east - west >= 180) {
    return null;
  }
  return {
    west: wrapLongitude(west),
    east: wrapLongitude(east),
    south: Math.max(-CITY_MAX_LAT, south),
    north: Math.min(CITY_MAX_LAT, north),
  };
}

/**
 * Plan a bounded z9–z10 arterial flow request (zoom 10 ≤ 18 km, zoom 9 > 18 km
 * — never requests unsupported zoom 8, strictly <= `maxTiles` tiles). Uses the
 * projected visible ground footprint (+12% padding, safely capped around the
 * look-at center) so wide oblique views never clip highways mid-city.
 */
export function planCityOverviewRequest({
  viewBounds = null,
  center = null,
  altitude,
  budget = cityOverviewBudget(null),
}) {
  if (!isCityOverviewAltitude(altitude)) return null;
  const view =
    viewBounds &&
    [
      viewBounds.south,
      viewBounds.west,
      viewBounds.north,
      viewBounds.east,
    ].every(Number.isFinite)
      ? viewBounds
      : null;
  const wraps = view && view.east < view.west;
  if (!Number.isFinite(center?.lat) || !Number.isFinite(center?.lon)) {
    if (!view) return null;
    center = {
      lat: (view.south + view.north) / 2,
      lon: wrapLongitude((view.west + view.east + (wraps ? 360 : 0)) / 2),
    };
  }
  const lat = Math.max(-CITY_MAX_LAT, Math.min(CITY_MAX_LAT, center.lat));
  const lon = Math.max(-180, Math.min(180, center.lon));
  const maxTiles = Math.max(
    1,
    Math.min(
      CITY_OVERVIEW_MAX_TILES,
      Math.floor(budget.maxTiles || CITY_OVERVIEW_MAX_TILES),
    ),
  );
  const cosLat = Math.max(0.15, Math.cos((lat * Math.PI) / 180));

  let bounds;
  if (view) {
    // The source takes one monotonic box. At the dateline use the visible
    // side containing the focus, padded +12% and safely capped around the
    // look-at center so shallow horizon views never pull tiles off the city.
    const visibleWest = wraps && lon < 0 ? -180 : Math.max(-180, view.west);
    const visibleEast = wraps && lon >= 0 ? 180 : Math.min(180, view.east);
    const visibleSouth = Math.max(-CITY_MAX_LAT, view.south);
    const visibleNorth = Math.min(CITY_MAX_LAT, view.north);
    const padLat =
      Math.max(0, visibleNorth - visibleSouth) *
      (CITY_OVERVIEW_FOOTPRINT_PAD / 2);
    const padLon =
      Math.max(0, visibleEast - visibleWest) *
      (CITY_OVERVIEW_FOOTPRINT_PAD / 2);
    const paddedVisible = {
      west: Math.max(-180, visibleWest - padLon),
      east: Math.min(180, visibleEast + padLon),
      south: Math.max(-CITY_MAX_LAT, visibleSouth - padLat),
      north: Math.min(CITY_MAX_LAT, visibleNorth + padLat),
    };
    const capSpanKm =
      maxTiles <= 2
        ? Math.max(48, Math.min(84, (altitude / 1000) * 2.2))
        : Math.max(68, Math.min(120, (altitude / 1000) * 3.2));
    const capHalfLat = capSpanKm / (2 * 111.195);
    const capHalfLon = capHalfLat / cosLat;
    bounds = intersection(paddedVisible, {
      west: Math.max(-180, lon - capHalfLon),
      east: Math.min(180, lon + capHalfLon),
      south: Math.max(-CITY_MAX_LAT, lat - capHalfLat),
      north: Math.min(CITY_MAX_LAT, lat + capHalfLat),
    });
  } else {
    const fallbackSpanKm = Math.max(10, Math.min(54, (altitude / 1000) * 1.15));
    const halfLat = fallbackSpanKm / (2 * 111.195);
    const halfLon = halfLat / cosLat;
    bounds = {
      west: Math.max(-180, lon - halfLon),
      east: Math.min(180, lon + halfLon),
      south: Math.max(-CITY_MAX_LAT, lat - halfLat),
      north: Math.min(CITY_MAX_LAT, lat + halfLat),
    };
  }
  if (!bounds) return null;

  // Zoom 10 below/at 18 km, zoom 9 above 18 km — never request zoom 8.
  const preferredZoom = altitude <= 18_000 ? 10 : CITY_OVERVIEW_MIN_ZOOM;
  let zoom = Math.max(
    CITY_OVERVIEW_MIN_ZOOM,
    Math.min(
      preferredZoom,
      Math.floor(budget.maxZoom || CITY_OVERVIEW_MAX_ZOOM),
    ),
  );
  let ranked;
  do {
    ranked = tilesForBounds(bounds, zoom)
      .map((tile) => {
        const bbox = tileToBBox(zoom, tile.x, tile.y);
        const clip = intersection(bounds, bbox);
        const area = clip
          ? (clip.east - clip.west) * (clip.north - clip.south)
          : 0;
        const dLon = ((bbox.west + bbox.east) / 2 - lon) * cosLat;
        const dLat = (bbox.south + bbox.north) / 2 - lat;
        return { tile, area, distSq: dLon * dLon + dLat * dLat };
      })
      .filter(({ area }) => area > 0);
    if (ranked.length <= maxTiles || zoom === CITY_OVERVIEW_MIN_ZOOM) break;
    zoom--;
  } while (true);
  const tiles = ranked
    .sort((a, b) => b.area - a.area || a.distSq - b.distSq)
    .slice(0, maxTiles)
    .map(({ tile }) => tile);
  if (!tiles.length) return null;
  const tileKey = tiles
    .map(({ z, x, y }) => `${z}/${x}/${y}`)
    .sort()
    .join('|');
  return { bounds, zoom, tiles, tileKey, center: { lat, lon } };
}

function isNonRetryableCityError(error) {
  if (!error) return false;
  if (isUnavailableCapability(error)) return true;
  if (error.retryable === false) return true;
  const code = typeof error.code === 'string' ? error.code : null;
  if (
    code === 'USAGE_LIMIT_REACHED' ||
    code === 'RATE_LIMITED' ||
    code === 'key_rejected' ||
    code === 'no_key' ||
    code === 'budget'
  )
    return true;
  const status = Number.isFinite(error.status) ? error.status : null;
  return status === 401 || status === 403 || status === 429;
}

export function createFlow({ state: layerState, services, parts, source }) {
  const { registerDynamicCredit, TOMTOM_CREDIT } = services.credits;
  const { fetchFlowForBounds } = source;

  // ─── Live Flow (TomTom) ────────────────────────────────────

  /**
   * Map a failed flow fetch onto one short, honest user-facing reason.
   *
   * `fetchFlowForBounds` only rejects when EVERY covering tile failed, so a
   * non-null result here always means "there is no live flow to show right
   * now" — the dots fall back to simulated white. Mirrors the
   * `deriveAisFeedError` honesty helper.
   *
   * @param {Error|{name?:string, message?:string}|null|undefined} error - Rejection from the flow fetch.
   * @returns {string|null} Short reason, or null for an aborted (superseded) fetch.
   */

  function deriveTrafficFlowError(error) {
    if (!error || error.name === 'AbortError') return null;
    const message = String(error.message || error);
    const status = Number.isFinite(error.status)
      ? error.status
      : Number(message.match(/HTTP (\d{3})/)?.[1]);
    const code = typeof error.code === 'string' ? error.code : null;
    // English in state; trafficFeedPresentation translates it for the panel.
    // A hosted deployment limits each account (code from the server); the
    // local proxy has one daily budget (`budget`) and answers `no_key`.
    if (code === 'USAGE_LIMIT_REACHED')
      return msg('Monthly traffic allowance used');
    if (code === 'RATE_LIMITED') return msg('Traffic rate limit reached');
    if (status === 503 && code && code !== 'no_key')
      return msg('Traffic service unavailable');
    // TomTom refused the key on both of its flow endpoints.
    if (code === 'key_rejected') return msg('TomTom key rejected');
    if (status === 503) return msg('TomTom key unavailable');
    if (status === 429) return msg('TomTom daily budget reached');
    if (status === 502 || status === 504)
      return msg('TomTom upstream unreachable');
    if (Number.isFinite(status)) return `TomTom flow error (HTTP ${status})`;
    return msg('TomTom flow unavailable');
  }

  /** Share the probe, retaining confirmed availability (including keyless) only. */
  function ensureFlowStatus(signal) {
    if (layerState._flowStatusSignal?.aborted)
      layerState._flowStatusPromise = null;
    if (!layerState._flowStatusPromise) {
      layerState._flowStatusSignal = signal;
      const promise = source
        .getStatus({ signal })
        .then((status) => {
          signal?.throwIfAborted();
          layerState._flowStatusSignal = null;
          layerState._liveMode = Boolean(status?.hasKey);
          layerState._flowStatusUnavailable = false;
          layerState._flowStatusKnown = true;
          if (layerState._liveMode) {
            console.log('[Data:Traffic] TomTom key present — live flow mode');
            registerDynamicCredit(layerState._viewer, TOMTOM_CREDIT);
          }
        })
        .catch((e) => {
          if (layerState._flowStatusPromise === promise) {
            layerState._flowStatusPromise = null;
            layerState._flowStatusSignal = null;
          }
          signal?.throwIfAborted();
          if (e?.name === 'AbortError') throw e;
          layerState._liveMode = false;
          layerState._flowStatusUnavailable = true;
          layerState._flowStatusKnown = true;
          console.warn(
            '[Data:Traffic] TomTom status unreachable — simulated traffic:',
            e?.message || e,
          );
          return e;
        });
      layerState._flowStatusPromise = promise;
    }
    return layerState._flowStatusPromise;
  }

  /**
   * Live mode only: fetch TomTom flow for the clamped bounds, match it onto the
   * parsed roads, and attach `road.flow` (`{level, closure}` or null).
   *
   * Reuses the load-generation guard: stale flow responses are discarded, and
   * the shared AbortController lets `cancelActiveFetch()` (next load / disable)
   * cancel an in-flight flow fetch. Any failure leaves roads unmatched — the
   * dots then render in today's simulated white, never a phantom color — and is
   * recorded in `_flowError` so `getStats()` degrades honestly instead of
   * reporting a stale "LIVE · N% cov" over simulated dots.
   *
   * @param {Array} roads - Parsed road objects (mutated: `road.flow`).
   * @param {{south:number,west:number,north:number,east:number}} clamped - Fetch bounds.
   * @param {number} generation - `_loadGeneration` at call time.
   * @returns {Promise<void>}
   */

  async function applyFlowToRoads(roads, clamped, generation, signal) {
    // Claim the work synchronously, before the first await, so `stats.loading`
    // covers this request from the same tick the caller started it — the
    // loading batch must not be able to close underneath an in-flight fetch.
    layerState._flowPending += 1;
    layerState._flowRoads = roads;
    // Geometry survives in the session cache; congestion does not. Never paint
    // an old match as current while a refresh is pending or has failed.
    let clearedMatch = false;
    for (const road of roads) {
      road.key ||= roadIdentity(road);
      if (!road.directFlow) {
        if (road.flow) clearedMatch = true;
        road.flow = null;
      }
    }
    if (clearedMatch) layerState._flowRevision++;
    try {
      if (!layerState._flowStatusPromise) return; // status check not started — sim mode
      await layerState._flowStatusPromise;
      if (!layerState._liveMode || !layerState._enabled) return;
      if (generation !== layerState._loadGeneration || signal?.aborted) return;
      if (!Array.isArray(roads) || roads.length === 0) return;
      let flowError = null;
      try {
        // Cached paths reach here without a live controller; the fetch paths
        // reuse theirs so one cancel covers both roads and flow.
        if (!layerState._activeFetchAbort)
          layerState._activeFetchAbort = new AbortController();
        const segments = await warmFlow(clamped, generation);
        if (
          generation !== layerState._loadGeneration ||
          !layerState._enabled ||
          signal?.aborted
        )
          return;
        if (layerState._matchedFlowGeneration !== generation) {
          layerState._matchedFlowGeneration = generation;
          layerState._matchedFlow = new Map();
        }
        const memo = layerState._matchedFlow;
        const matchable = roads.filter(
          (road) =>
            !road.directFlow && !road.simulatedOnly && !memo.has(road.key),
        );
        const { matches } = matchFlowToRoads(matchable, segments);
        for (let i = 0; i < matchable.length; i++)
          memo.set(matchable[i].key, matches[i]);
        for (const road of roads)
          if (!road.directFlow && !road.simulatedOnly)
            road.flow = memo.get(road.key) || null;
      } catch (e) {
        if (e?.name === 'AbortError') return;
        // Same guard the success path gets: a superseded request rejecting late
        // (or after disable() cleared the state) must not restore a stale
        // outage over newer good data.
        if (
          generation !== layerState._loadGeneration ||
          !layerState._enabled ||
          signal?.aborted
        )
          return;
        // Every covering tile failed: there is no live flow on screen. Drop the
        // now-false coverage number and surface the reason through getStats().
        flowError = deriveTrafficFlowError(e);
        console.warn(
          '[Data:Traffic] Flow fetch failed (sim colors remain):',
          e?.message || e,
        );
      }
      if (layerState._flowRoads === roads) {
        layerState._flowError = flowError;
        // Road geometry and dot count can stay the same when a flow reply lands.
        layerState._flowRevision++;
      }
    } finally {
      if (generation === layerState._loadGeneration)
        layerState._flowPending -= 1;
    }
  }

  // One flow acquisition per generation, started alongside road acquisition.
  function warmFlow(clamped, generation) {
    if (layerState._warmFlowGeneration === generation)
      return layerState._warmFlow;
    layerState._warmFlowGeneration = generation;
    const signal = layerState._activeFetchAbort?.signal;
    layerState._warmFlow = ensureFlowStatus(signal).then(async () => {
      if (!layerState._liveMode || generation !== layerState._loadGeneration)
        return [];
      if (typeof source.fetchFlowDetail !== 'function')
        return fetchFlowForBounds(clamped, { signal });
      // The proxy serves cached tiles once the TomTom budget is spent or the
      // upstream fails; carry that mark so getStats() reads STALE, not LIVE.
      const detail = await source.fetchFlowDetail(clamped, { signal });
      if (generation === layerState._loadGeneration) {
        layerState._flowStale = detail.stale === true;
        layerState._flowOldestTileAt = detail.oldestTileAt ?? null;
      }
      return detail.segments;
    });
    layerState._warmFlow.catch(() => {});
    return layerState._warmFlow;
  }

  /** Paint locally resolved roads incrementally; flow never delays surface work. */
  async function applyFlowThenRender(
    roads,
    clamped,
    generation,
    altitude,
    label,
    trace = null,
    majorPreview = false,
    signal = layerState._activeFetchAbort?.signal,
  ) {
    if (generation !== layerState._loadGeneration || signal?.aborted)
      return false;
    const revision = (layerState._surfaceRevision || 0) + 1;
    layerState._surfaceRevision = revision;
    const current = () =>
      generation === layerState._loadGeneration &&
      revision === layerState._surfaceRevision &&
      !signal?.aborted;
    if (!current()) return false;
    // Once traffic exists, retain it while the concurrently acquired detail
    // snapshot finishes. Repeated coarse/tile previews sample roads that are
    // immediately replaced, delaying the final population after every move.
    if (
      altitude <= FAST_FETCH_ALTITUDE &&
      layerState._roadSource !== 'TomTom' &&
      (layerState._dots.length ||
        (layerState._detailRoadsReady && layerState._motion?.added > 0)) &&
      (majorPreview || label === 'Loaded tile' || label === 'Loaded major')
    ) {
      layerState._retainedPreview = true;
      return true;
    }
    const preparedRoads =
      layerState._preparedRoads || (layerState._preparedRoads = new Map());
    const refining = label.includes('refined');
    if (!refining) {
      layerState._surfaceRefining = false;
      layerState._surfaceRefineRemove?.();
      layerState._surfaceRefineRemove = null;
    }
    if (!roads.length) {
      // A streamed tile with no roads changes nothing on screen. A completed
      // pass with none (TomTom roads only, where TomTom has no flow) is valid
      // empty coverage: clear the old view and do not retry.
      if (label === 'Loaded tile') return false;
      parts.rendering.renderRoadsForAltitude([], altitude, label, trace);
      return true;
    }
    // Separate whole-graph preparation from tile completion and publication.
    await nextTask();
    if (!current()) return false;
    const surface = viewerRoadSurface(layerState._viewer);
    const canvas = canvasOf(layerState._viewer);
    // The enable-time estimate can predate the first local mesh (especially
    // after an intercontinental jump). Once previews have measured roads, use
    // that local evidence to select the detail view at its real elevation.
    const localHeights = [];
    for (const prepared of preparedRoads.values()) {
      const height =
        toCartographicRadians(prepared.waypoints[0]).height - DOT_HEIGHT_OFFSET;
      if (Number.isFinite(height) && Math.abs(height) <= 9000)
        localHeights.push(height);
      if (localHeights.length === 9) break;
    }
    if (localHeights.length) {
      localHeights.sort((a, b) => a - b);
      layerState._viewHeightEstimate =
        localHeights[Math.floor(localHeights.length / 2)];
    }
    // A rendered center-depth pick follows the current city's elevation even
    // while older coarse samples are being replaced. It is selection-only.
    // The renderer's query port answers the pick and the projections below;
    // its camera port says where the eye is.
    const query = findQuery(layerState._viewer);
    let depthHeight;
    if (query && canvas?.clientWidth) {
      try {
        const hit = query.pickPosition(
          canvas.clientWidth / 2,
          canvas.clientHeight * 0.6,
        );
        const height = hit && toCartographicRadians(hit)?.height;
        if (Number.isFinite(height) && Math.abs(height) <= 9000)
          depthHeight = height;
      } catch {
        /* no rendered depth yet */
      }
    }
    if (depthHeight !== undefined) layerState._viewHeightEstimate = depthHeight;
    const floorAt = floorReaderOf(services.ground);
    for (const road of roads) {
      road.key ||= roadIdentity(road);
      const prepared = !refining && preparedRoads.get(road.key);
      if (prepared) {
        for (let i = 0; i < road.waypoints.length; i++)
          copyInto(prepared.waypoints[i], road.waypoints[i]);
      } else if (
        (!road.surfaceReady || refining) &&
        (localHeights.length ||
          depthHeight !== undefined ||
          // false: a surface preparation failed (0 m where no floor was
          // warm), or an earlier provisional selection set it.
          road.surfaceReady === false)
      ) {
        road.surfaceReady = false;
        // Opposite source directions may share waypoint arrays. Provisional
        // selection must not overwrite an already measured sibling.
        road.waypoints = road.waypoints.map(({ x, y, z }) => ({ x, y, z }));
        for (let i = 0; i < road.coords.length; i++) {
          const [lon, lat] = road.coords[i];
          const floor = floorAt(lat, lon);
          const height =
            Number.isFinite(floor) && Math.abs(floor) <= 9000
              ? Math.max(floor, layerState._viewHeightEstimate)
              : layerState._viewHeightEstimate;
          copyInto(
            fromDegrees(lon, lat, height + DOT_HEIGHT_OFFSET),
            road.waypoints[i],
          );
        }
      }
    }
    const camera = findCamera(layerState._viewer)?.pose().position;
    const tierBudget = trafficTierBudget(layerState._qualityTier);
    const useProjectMany = Boolean(
      canvas?.clientWidth && typeof query?.projectMany === 'function',
    );
    let projSrc = null;
    let projOut = null;
    const selected = parts.rendering
      .visibleRoadsForAltitude(roads, altitude)
      .filter((road) => {
        const localHeight = Math.max(
          0,
          altitude - (layerState._viewHeightEstimate || 0),
        );
        const radius = clamped.coverage
          ? clamped.coverage.rangeKm * 1000 + 1500
          : Math.max(1200, localHeight * 2);
        if (
          camera &&
          road.waypoints.every(
            (point) => distanceSquared(camera, point) > radius * radius,
          )
        )
          return false;
        // Spend surface work on roads crossing the canvas, with a small pan margin.
        if (!canvas?.clientWidth) return true;
        let minX = Infinity,
          minY = Infinity,
          maxX = -Infinity,
          maxY = -Infinity;
        if (useProjectMany) {
          const n = road.waypoints.length;
          if (!projSrc || projSrc.length < n * 3) {
            projSrc = new Float64Array(Math.max(n * 3, 256 * 3));
            projOut = new Float64Array(Math.max(n * 2, 256 * 2));
          }
          for (let i = 0; i < n; i++) {
            const p = road.waypoints[i];
            projSrc[i * 3] = p.x;
            projSrc[i * 3 + 1] = p.y;
            projSrc[i * 3 + 2] = p.z;
          }
          query.projectMany(projSrc.subarray(0, n * 3), projOut);
          for (let i = 0; i < n; i++) {
            const sx = projOut[i * 2];
            const sy = projOut[i * 2 + 1];
            if (!(sx === sx) || !(sy === sy)) continue;
            if (sx < minX) minX = sx;
            if (sx > maxX) maxX = sx;
            if (sy < minY) minY = sy;
            if (sy > maxY) maxY = sy;
          }
        } else {
          for (const point of query ? road.waypoints : []) {
            const screen = query.project(point);
            if (!screen) continue;
            minX = Math.min(minX, screen.x);
            maxX = Math.max(maxX, screen.x);
            minY = Math.min(minY, screen.y);
            maxY = Math.max(maxY, screen.y);
          }
        }
        road.coverageBand = maxY < canvas.clientHeight / 2 ? 1 : 0;
        if (clamped.coverage && camera) {
          road.baseDensityWeight ??= road.densityWeight || 1;
          road.densityWeight =
            road.baseDensityWeight /
            Math.max(1, distance(camera, road.waypoints[0]) / 1500);
        }
        // Without a query port nothing is projected: every road is kept.
        if (!query) return true;
        return (
          maxX >= -100 &&
          minX <= canvas.clientWidth + 100 &&
          maxY >= -100 &&
          minY <= canvas.clientHeight + 100
        );
      });
    const dotCap = effectiveTrafficDotCap(
      layerState._qualityTier,
      layerState._volumeCap,
    );
    const budgets = parts.model.allocateRoadDotBudgets(
      selected,
      altitude,
      roadDotBudget(altitude, dotCap),
    );
    const admitted = selected.filter((r, i) => budgets[i] > 0);
    if (camera)
      admitted.sort(
        (a, b) =>
          distanceSquared(camera, a.waypoints[0]) -
          distanceSquared(camera, b.waypoints[0]),
      );
    // The wide pass is a fast preview when detailed tiles follow. Preparing
    // the entire coarse graph only to replace it doubles surface work.
    const preview =
      label.includes('tile') ||
      (altitude <= FAST_FETCH_ALTITUDE &&
        layerState._roadSource !== 'TomTom' &&
        (majorPreview || label.includes('major')));
    if (preview) admitted.length = Math.min(admitted.length, 32);
    // Mesh picks are synchronous GPU work. Bound the unique height stations
    // as well as the dot count: a one-dot long road can otherwise cost dozens
    // of picks. Nearest roads win, and the fixed coordinate budget gives cold
    // and warm views the same deterministic coverage.
    const stationCap = tierBudget.stationCap;
    const stations = new Set();
    const bounded = [];
    const upper = clamped.coverage
      ? admitted.filter((r) => r.coverageBand === 1)
      : [];
    const lower = clamped.coverage
      ? admitted.filter((r) => r.coverageBand !== 1)
      : admitted;
    const ordered = [];
    for (let i = 0; i < Math.max(upper.length, lower.length); i++) {
      if (lower[i]) ordered.push(lower[i]);
      if (upper[i]) ordered.push(upper[i]);
    }
    for (const road of ordered) {
      const keys = roadHeightStations(road.coords).indices.map(
        (i) =>
          `${road.coords[i][0].toFixed(6)},${road.coords[i][1].toFixed(6)}`,
      );
      const fresh = [...new Set(keys)].filter((key) => !stations.has(key));
      if (stations.size + fresh.length > stationCap) continue;
      for (const key of fresh) stations.add(key);
      bounded.push(road);
    }
    layerState._surfaceBudgetOmitted = admitted.length - bounded.length;
    admitted.length = 0;
    admitted.push(...bounded);
    const ready = [];
    const unresolved = [];
    for (const road of admitted) {
      road.key ||= roadIdentity(road);
      const prepared = !refining && preparedRoads.get(road.key);
      if (prepared) {
        for (let i = 0; i < road.waypoints.length; i++)
          copyInto(prepared.waypoints[i], road.waypoints[i]);
        for (let i = 0; i < road.segmentDist.length; i++)
          road.segmentDist[i] = prepared.segmentDist[i];
        road.surfaceReady = true;
        road.surfaceSettled = prepared.surfaceSettled;
        ready.push(road);
      } else unresolved.push(road);
    }
    let lastPaint = 0;
    let painted = 0;
    const paint = (complete = false) => {
      if (!current() || !ready.length) return;
      if (!complete && painted === ready.length) return;
      parts.rendering.renderRoadsForAltitude(
        complete ? ready : ready.slice(painted),
        altitude,
        label,
        trace,
        complete && !preview,
      );
      painted = ready.length;
      lastPaint = performance.now();
    };
    paint();
    const flowJob = applyFlowToRoads(admitted, clamped, generation, signal);
    flowJob
      .then(() => {
        if (current()) parts.model.recolorDotsInPlace(label);
      })
      .catch(() => {});
    const options = {
      // A tileset can briefly report loaded before finer destination tiles
      // start streaming. The one completed-mesh pass must replace those early
      // cache entries even when camera distance stayed in the same band.
      revalidate: refining,
      maxAttempts: tierBudget.depthPickAttempts,
      onReady: (road) => {
        if (!current()) return;
        ready.push(road);
        preparedRoads.set(road.key, road);
        if (!lastPaint || performance.now() - lastPaint >= 120) paint();
      },
    };
    // The first bounded surface slice needs its own task, not the prefix's tail.
    await nextTask();
    if (!current()) return false;
    let prepared = await viewerRoadSurface(layerState._viewer).prepare(
      unresolved,
      services.ground,
      signal,
      options,
    );
    paint();
    // Missing mesh is a surface state, never an OpenFreeMap provider failure.
    // Only completed snapshots retry locally. A provisional tile/major pass
    // must never hold the detail fetch behind unresolved preview stations.
    const deadline = performance.now() + 1500;
    while (
      !preview &&
      !ready.length &&
      prepared.pending.length &&
      current() &&
      performance.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (!current()) return false;
      prepared = await viewerRoadSurface(layerState._viewer).prepare(
        prepared.pending,
        services.ground,
        signal,
        options,
      );
      paint();
    }
    paint(true);
    if (current()) layerState._surfacePending = prepared.pending.length;
    // The frame port says when a frame has drawn, and so when the surface
    // may have loaded the finer tiles a refinement waits for.
    const frame = findFrame(layerState._viewer);
    if (
      current() &&
      !preview &&
      !label.includes('refined') &&
      tierBudget.revalidateSurface !== false &&
      frame &&
      (!surface.ready() ||
        prepared.pending.length ||
        ready.some((road) => road.surfaceSettled === false))
    ) {
      layerState._surfaceRefineRemove?.();
      const stop = () => {
        remove();
        clearTimeout(timer);
        if (layerState._surfaceRefineRemove === stop)
          layerState._surfaceRefineRemove = null;
      };
      const remove = frame.on('postRender', () => {
        if (!current()) {
          stop();
          return;
        }
        if (!surface.drawnReady()) return;
        stop();
        // Revalidate only local samples taken at a coarser rendered LOD. This
        // background upgrade never holds road acquisition or first paint.
        layerState._surfaceRefining = true;
        applyFlowThenRender(
          roads,
          clamped,
          generation,
          altitude,
          `${label} refined`,
          trace,
          false,
          signal,
        )
          .catch(() => {})
          .finally(() => {
            if (
              generation === layerState._loadGeneration &&
              layerState._surfaceRevision === revision + 1
            )
              layerState._surfaceRefining = false;
          });
      });
      const timer = setTimeout(stop, 10000);
      layerState._surfaceRefineRemove = stop;
    }
    return current() && ready.length > 0;
  }

  function canShowCityFlow() {
    return (
      typeof source.fetchCityFlow === 'function' &&
      resolveRoadMode(layerState._roadMode, true, layerState._roadModes) !==
        'osm'
    );
  }

  /**
   * City arterial flow works for both auto-managed and manually-enabled views
   * whenever the source supports coarse flow tiles and altitude is in range.
   */
  function isCityOverviewEligible(altitude) {
    return (
      layerState._enabled === true &&
      canShowCityFlow() &&
      isCityOverviewAltitude(altitude)
    );
  }

  function cancelCityRequest() {
    clearTimeout(layerState._cityCooldownTimer);
    layerState._cityCooldownTimer = null;
    if (!layerState._cityFetching) return;
    layerState._loadGeneration++;
    parts.ingestion.cancelActiveFetch();
    layerState._fetching = false;
    layerState._cityFetching = false;
    layerState._flowPending = 0;
  }

  /**
   * Fetch and render coarse live arterial flow lines for the settled city
   * viewport. Uses `source.fetchCityFlow(bounds, { zoom, tiles, signal })`
   * exclusively and only after `ensureFlowStatus` confirms live authorization.
   */
  async function loadCityOverviewForView({ viewBounds, center, altitude }) {
    cancelCityRequest();
    if (layerState._cameraMoving || !isCityOverviewEligible(altitude)) return;
    const budget = cityOverviewBudget(
      layerState._activityTier ?? layerState._qualityTier,
      layerState._volumeCap,
    );
    const resolvedViewBounds =
      viewBounds || projectedVisibleBounds(layerState._viewer, center);
    const plan = planCityOverviewRequest({
      viewBounds: resolvedViewBounds,
      center,
      altitude,
      budget,
    });
    if (!plan) return;

    // Skip redundant fetches when the settled view remains in the same healthy
    // tile set with high overlap.
    if (
      layerState._cityActive &&
      Date.now() - layerState._cityLastUpdatedAt < CITY_OVERVIEW_FRESH_MS &&
      !layerState._flowError &&
      !layerState._cityPartial &&
      !layerState._roadError &&
      layerState._cityLastTileKey === plan.tileKey &&
      layerState._cityBounds &&
      parts.viewport.boundsOverlap(
        plan.bounds,
        layerState._cityBounds,
        CITY_OVERLAP_THRESHOLD,
      )
    ) {
      layerState._flowViewChecked = true;
      layerState._cityFlowViewChecked = true;
      const crossedBand =
        altitude > UPPER_CITY_ALTITUDE_M !==
        layerState._cityAltitude > UPPER_CITY_ALTITUDE_M;
      if (crossedBand && layerState._citySegments)
        parts.rendering.paintCityOverview(layerState._citySegments, altitude);
      else parts.lifecycle?.syncCrossfade?.();
      return;
    }

    // Enforce per-tier minimum interval between distinct city overview fetches.
    const elapsed = Date.now() - layerState._cityLastRequestAt;
    if (
      layerState._cityLastRequestAt > 0 &&
      elapsed >= 0 &&
      elapsed < budget.minRequestIntervalMs
    ) {
      const waitMs = budget.minRequestIntervalMs - elapsed;
      layerState._cityCooldownTimer = setTimeout(() => {
        layerState._cityCooldownTimer = null;
        if (!layerState._enabled || layerState._cameraMoving) return;
        parts.viewport.onCameraChanged({ immediate: true });
      }, waitMs);
      return;
    }

    const generation = ++layerState._loadGeneration;
    parts.ingestion.cancelActiveFetch();
    clearTimeout(layerState._retryTimer);
    layerState._retryTimer = null;
    layerState._activeFetchAbort = new AbortController();
    const requestSignal = layerState._activeFetchAbort.signal;

    const retryKey = `city:${plan.tileKey}`;
    if (retryKey !== layerState._retryBoundsKey) {
      layerState._retryBoundsKey = retryKey;
      layerState._retryDelayMs = 1500;
      layerState._retryAttempts = 0;
      layerState._roadRetryStopped = false;
    }

    layerState._fetching = true;
    layerState._cityFetching = true;
    layerState._flowPending = 1;
    layerState._roadError = null;
    layerState._roadWarning = null;
    layerState._detailError = null;
    layerState._detailLimited = false;
    layerState._roadSource = ROAD_SOURCE_LABELS[DIRECT_FLOW_MODE];

    let retryable = false;
    const isCurrent = () =>
      generation === layerState._loadGeneration &&
      !requestSignal.aborted &&
      !layerState._cameraMoving &&
      isCityOverviewEligible(parts.viewport.getCameraAltitude());

    try {
      const statusError = await ensureFlowStatus(requestSignal);
      if (!isCurrent()) return;
      if (!layerState._liveMode) {
        parts.rendering.clearCityOverview({ keepError: false });
        retryable =
          layerState._flowStatusUnavailable &&
          !isNonRetryableCityError(statusError);
        layerState._roadRetryStopped = !retryable;
        return;
      }

      layerState._cityLastRequestAt = Date.now();
      const detail = await requestWithDeadline(
        (signal) =>
          source.fetchCityFlow(plan.bounds, {
            zoom: plan.zoom,
            tiles: plan.tiles,
            signal,
          }),
        { signal: requestSignal, timeoutMs: CITY_FETCH_TIMEOUT_MS },
      );
      if (!isCurrent()) return;

      const segments = Array.isArray(detail?.segments) ? detail.segments : [];
      const now = Date.now();
      layerState._flowError = null;
      layerState._cityFlowStale = detail?.stale === true;
      layerState._cityOldestTileAt = detail?.oldestTileAt ?? null;
      layerState._flowViewChecked = true;
      layerState._cityFlowViewChecked = true;
      layerState._cityPartial = detail?.partial === true;
      layerState._roadPartial = layerState._cityPartial;
      layerState._citySegments = prepareCityOverview(segments);
      layerState._cityLastTileKey = plan.tileKey;
      layerState._cityTileCount = plan.tiles.length;
      layerState._cityZoom = plan.zoom;
      layerState._cityBounds = plan.bounds;
      layerState._cityLastUpdatedAt = now;
      layerState._lastUpdate = now;
      layerState._retryDelayMs = 1500;
      layerState._retryAttempts = 0;

      parts.rendering.paintCityOverview(
        layerState._citySegments,
        parts.viewport.getCameraAltitude(),
      );
    } catch (error) {
      if (error?.name === 'AbortError' || !isCurrent()) return;
      const reason = deriveTrafficFlowError(error);
      parts.rendering.clearCityOverview({ keepError: true });
      layerState._flowError = reason;
      layerState._flowStale = false;
      layerState._flowOldestTileAt = null;
      layerState._cityBounds = null;
      retryable = !isNonRetryableCityError(error);
      layerState._roadRetryStopped = !retryable;
      console.warn(
        '[Data:Traffic] City overview flow fetch failed:',
        error?.message || error,
      );
    } finally {
      if (generation === layerState._loadGeneration) {
        layerState._fetching = false;
        layerState._cityFetching = false;
        layerState._flowPending = 0;
        if (retryable && isCurrent() && layerState._retryAttempts < 3) {
          layerState._retryAttempts += 1;
          layerState._retryTimer = setTimeout(() => {
            layerState._retryTimer = null;
            if (isCurrent())
              parts.viewport.onCameraChanged({ immediate: true });
          }, layerState._retryDelayMs);
          layerState._retryDelayMs = Math.min(
            layerState._retryDelayMs * 2,
            30_000,
          );
        }
      }
    }
  }

  return {
    deriveTrafficFlowError,
    ensureFlowStatus,
    applyFlowToRoads,
    warmFlow,
    applyFlowThenRender,
    isCityOverviewEligible,
    canShowCityFlow,
    cancelCityRequest,
    loadCityOverviewForView,
  };
}
