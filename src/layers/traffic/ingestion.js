import { requestWithDeadline } from '../../sources/requestDeadline.js';
import {
  defaultRoadSource,
  normalizeRoadMode,
  resolveRoadMode,
  roadModesSimulate,
  ROAD_SOURCE_LABELS,
} from './roadModes.js';
import { phaseTiming } from '../../sources/phaseTiming.js';
import { RoadRequestError, roadRequestError } from './source.js';
import { createSlices, passSliceMs } from './slices.js';
import { viewerRoadSurface } from './surface.js';
import {
  isUnavailableCapability,
  sourceResponseError,
} from '../../sources/capability.js';
import {
  TRAFFIC_TIMING_ENABLED,
  TILE_CACHE_MAX_ENTRIES,
  FAST_FETCH_ALTITUDE,
} from './policy.js';

/** Records parsed between two looks at the clock. */
const PARSE_SLICE_RECORDS = 50;

/** Evict oldest cached road tile snapshots to fit entry and byte limits. */
export function pruneRoadTileCache(
  entries,
  { maxEntries = TILE_CACHE_MAX_ENTRIES, maxBytes = 24 * 1024 * 1024 } = {},
) {
  let bytes = 0;
  for (const value of entries.values()) bytes += value.cacheBytes || 0;
  const entryCap =
    Number.isFinite(maxEntries) && maxEntries > 0
      ? Math.min(TILE_CACHE_MAX_ENTRIES, Math.floor(maxEntries))
      : TILE_CACHE_MAX_ENTRIES;
  const byteCap =
    Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : 24 * 1024 * 1024;
  while (entries.size > entryCap || bytes > byteCap) {
    const oldest = entries.keys().next().value;
    if (oldest === undefined) break;
    bytes -= entries.get(oldest)?.cacheBytes || 0;
    entries.delete(oldest);
  }
}

/** Retain complete parsed snapshots under both an LRU entry cap and a byte budget. */
export function cacheRoadSnapshot(
  entries,
  key,
  entry,
  {
    retain = true,
    maxEntries = TILE_CACHE_MAX_ENTRIES,
    maxBytes = 24 * 1024 * 1024,
  } = {},
) {
  entries.delete(key);
  if (!retain) return;
  entry.cacheBytes = [entry.major, entry.full].reduce(
    (sum, roads) =>
      sum +
      (roads || []).reduce(
        (n, road) =>
          n + 192 + (road.coords || road.coordinates || []).length * 96,
        0,
      ),
    0,
  );
  if (entry.cacheBytes > maxBytes) return;
  entries.set(key, entry);
  pruneRoadTileCache(entries, { maxEntries, maxBytes });
}

export function createIngestion({
  state: layerState,
  services,
  parts,
  source,
}) {
  /**
   * Fetch road geometries from the selected vector tile source.
   *
   * Supports AbortController signals so in-flight requests can be cancelled
   * when the camera moves before the response arrives.
   *
   * @param {number} south - Southern latitude bound (degrees).
   * @param {number} west  - Western longitude bound (degrees).
   * @param {number} north - Northern latitude bound (degrees).
   * @param {number} east  - Eastern longitude bound (degrees).
   * @param {Object}  [opts]
   * @param {boolean} [opts.majorOnly=false]  - Restrict to major highway classes.
   * @param {number}  [opts.timeoutSec=25]    - Compatibility deadline for injected sources.
   * @param {AbortSignal} [opts.signal]       - Abort signal for cancellation.
   * @param {Object|null} [trace=null] - Development-only correlated load trace.
   * @returns {Promise<Object>} Parsed JSON response from vector tiles.
   * @throws {Error} If the HTTP response status is not OK.
   */

  function fetchRoads(south, west, north, east, options = {}, trace = null) {
    const generation = layerState._loadGeneration;
    return requestWithDeadline(
      async (signal) => {
        const invalidate = () => options.passAbort?.abort(signal.reason);
        signal.addEventListener('abort', invalidate, { once: true });
        try {
          return await readRoads(
            south,
            west,
            north,
            east,
            {
              ...options,
              signal,
              onTile: (data) => {
                if (
                  !signal.aborted &&
                  generation === layerState._loadGeneration
                )
                  options.onTile?.(data);
              },
            },
            trace,
          );
        } catch (error) {
          options.passAbort?.abort(error);
          throw error;
        } finally {
          signal.removeEventListener('abort', invalidate);
        }
      },
      { signal: options.signal, timeoutMs: (options.timeoutSec ?? 25) * 1000 },
    );
  }

  async function readRoads(
    south,
    west,
    north,
    east,
    { majorOnly = false, timeoutSec = 25, signal, onTile } = {},
    trace = null,
  ) {
    const state =
      TRAFFIC_TIMING_ENABLED && trace
        ? parts.timing.trafficTimingPass(
            trace,
            majorOnly ? 'major' : 'full',
            'proxy',
          )
        : null;
    if (state) trace.currentPass = state.pass;
    const fetchStart = state
      ? parts.timing.trafficTimingMark(state, 'fetch-start')
      : null;
    if (state) {
      parts.timing.trafficTimingMeasure(
        'last-camera-change-to-fetch-start',
        state,
        trace.cameraChangeMark,
        fetchStart,
      );
    }
    const response = await source.requestRoads(
      { south, west, north, east },
      {
        coverage: layerState._lastBounds?.coverage,
        majorOnly,
        timeoutSec,
        signal,
        onTile,
        roadMode: layerState._roadMode,
        flowSnapshot: layerState._roadFlowSnapshot,
        liveModeHint: () => layerState._liveMode,
      },
    );

    if (!response.ok) {
      throw Object.assign(
        roadRequestError(response.status),
        sourceResponseError(
          (await response.json?.().catch(() => ({}))) ?? {},
          response,
          roadRequestError(response.status).message,
        ),
      );
    }

    if (!state) {
      const data = await response.json();
      signal?.throwIfAborted();
      if (!Array.isArray(data?.roads))
        throw new Error('Malformed road snapshot');
      layerState._roadSource =
        data.roadSource || defaultRoadSource(layerState._roadModes);
      layerState._roadWarning = data.roadWarning || null;
      layerState._roadPartial = Boolean(data.partial);
      return data;
    }

    if (state) {
      state.proxyCache = response.headers.get('x-overpass-cache');
      state.proxyUpstream = response.headers.get('x-overpass-upstream');
    }
    const responseStart = state
      ? parts.timing.trafficTimingMark(state, 'response-json-start', {
          responseStatus: response.status,
        })
      : null;
    if (state) {
      parts.timing.trafficTimingMeasure(
        'fetch-to-response',
        state,
        fetchStart,
        responseStart,
        {
          responseStatus: response.status,
        },
      );
    }
    const data = await response.json();
    signal?.throwIfAborted();
    if (!Array.isArray(data?.roads)) throw new Error('Malformed road snapshot');
    if (state) {
      const responseEnd = parts.timing.trafficTimingMark(
        state,
        'response-json-end',
        {
          responseStatus: response.status,
        },
      );
      parts.timing.trafficTimingMeasure(
        'response-json',
        state,
        responseStart,
        responseEnd,
        {
          responseStatus: response.status,
        },
      );
    }
    layerState._roadSource =
      data.roadSource || defaultRoadSource(layerState._roadModes);
    layerState._roadWarning = data.roadWarning || null;
    layerState._roadPartial = Boolean(data.partial);
    return data;
  }

  /** Abort any in-flight road fetch and clear the controller reference. */

  function cancelActiveFetch() {
    layerState._preparedRoads?.clear();
    layerState._preparedRoads = null;
    layerState._matchedFlow?.clear();
    layerState._matchedFlowGeneration = null;
    layerState._surfaceRefineRemove?.();
    layerState._surfaceRefineRemove = null;
    layerState._surfaceRefining = false;
    if (layerState._activeFetchAbort) {
      layerState._activeFetchAbort.abort();
      layerState._activeFetchAbort = null;
    }
  }

  /**
   * Load road data for the given viewport bounds and render traffic dots.
   *
   * Implements a two-pass fetch strategy with tile caching:
   *
   *  1. Check the tile cache (keyed by clamped bounding-box coordinates).
   *     - If a full road set is cached, render immediately and return.
   *     - If only major roads are cached, render those first.
   *  2. Fetch major roads from vector tiles (fast, small payload). Render.
   *  3. If altitude is low enough (< FAST_FETCH_ALTITUDE), fetch the full
   *     road graph (includes tertiary/residential). Render again to upgrade.
   *
   * Each fetch is guarded by a monotonic `_loadGeneration` counter so that
   * stale responses from superseded requests are silently discarded.
   *
   * @param {{south:number, west:number, north:number, east:number}} bounds
   *   Viewport bounds (will be clamped internally).
   * @param {number} altitude - Camera altitude in meters.
   * @param {Object|null} [trace=null] - Development-only correlated load trace.
   * @returns {Promise<void>}
   */

  async function loadRoadsForBounds(bounds, altitude, trace = null) {
    // Increment generation to invalidate any in-flight responses from prior calls
    const generation = ++layerState._loadGeneration;
    cancelActiveFetch();
    layerState._preparedRoads = new Map();
    clearTimeout(layerState._retryTimer);
    layerState._retryTimer = null;
    layerState._flowPending = 0;
    layerState._activeFetchAbort = new AbortController();
    const requestSignal = layerState._activeFetchAbort.signal;
    const clamped = parts.viewport.clampBounds(bounds);
    // This single local estimate is only for visibility selection. Every road
    // still needs measured height stations before any dots can be admitted.
    // Zero-height provisional roads misproject badly in elevated cities.
    layerState._viewHeightEstimate = 0;
    const centerLat = (clamped.south + clamped.north) / 2;
    const centerLon = (clamped.west + clamped.east) / 2;
    let estimated = services.ground?.cachedGroundFloor?.(centerLat, centerLon);
    // A miss is the local mesh still loading.
    if (!Number.isFinite(estimated))
      estimated = viewerRoadSurface(layerState._viewer).loadedHeight({
        lon: centerLon,
        lat: centerLat,
      });
    if (Number.isFinite(estimated) && Math.abs(estimated) <= 9000)
      layerState._viewHeightEstimate = estimated;

    // Only plain OpenStreetMap snapshots are cached here: TomTom and Hybrid
    // roads carry flow, which expires, and recompose from the tile caches.
    // Reads need the mode that will actually be drawn. It is known up front
    // for an explicit OSM choice, or once the TomTom status probe has
    // settled; before that (a session's first load) the cache is skipped
    // rather than waiting on the probe. Writes are decided by the snapshot.
    const cacheMode =
      normalizeRoadMode(layerState._roadMode, layerState._roadModes) === 'osm'
        ? 'osm'
        : layerState._flowStatusKnown
          ? resolveRoadMode(
              layerState._roadMode,
              layerState._liveMode,
              layerState._roadModes,
            )
          : null;
    // Cache key: fixed-precision bounding-box string for deterministic lookups
    const cacheKey =
      clamped.coverage?.key ||
      `${clamped.south.toFixed(4)},${clamped.west.toFixed(4)},${clamped.north.toFixed(4)},${clamped.east.toFixed(4)}`;
    const retryKey = `${layerState._roadMode || 'auto'}:${cacheKey}`;
    const retainSnapshot = (data, roads) =>
      data?.roadMode === 'osm' &&
      !layerState._roadPartial &&
      roads.every((road) => !road.simulatedOnly && !road.directFlow);

    if (retryKey !== layerState._retryBoundsKey) {
      layerState._retryBoundsKey = retryKey;
      layerState._retryDelayMs = 1500;
      layerState._retryAttempts = 0;
      layerState._roadRetryStopped = false;
    }
    layerState._roadError = null;
    layerState._roadWarning = null;

    layerState._fetching = true;
    // Only COMMIT these on success. Committing up-front means a failed road
    // fetch (rate-limited / feed down) still trips the overlap gate in
    // onCameraChanged, so a stationary user never retries (H3/H5). Stage the
    // prospective values and roll back if nothing rendered.
    const prevBounds = layerState._lastBounds;
    const prevViewCenter = layerState._lastViewCenter;
    layerState._lastBounds = clamped;
    layerState._lastViewCenter = parts.viewport.getBoundsCenter(clamped);
    let renderedSomething = false;
    layerState._detailError = null;
    layerState._detailLimited = false;

    let retryable = true;
    let tilePaint = Promise.resolve();
    let streamed = [];
    let majorPass = true;
    let majorFallback = null;
    layerState._retainedPreview = false;
    layerState._detailRoadsReady = false;
    let paintRevision = 0;
    let replacedBy = 0;
    // A replacing snapshot reuses roads parsed earlier in this pass; only
    // records new to it are parsed: clipped coarse roads, TomTom lines, and in
    // Hybrid the fill copies published when flow lands after tiles.
    let parsedBySource = new WeakMap();
    // Parsed in slices, each tile after the ones before it: a pass the view
    // has left stops at its next turn. One budget for the whole load, so
    // small tiles waiting in a row share it.
    const slices = createSlices(passSliceMs(layerState));
    const parseTile = async (data, wanted) => {
      const start = performance.now();
      const parsed = [];
      const records = data.roads || [];
      for (let i = 0; i < records.length; i += PARSE_SLICE_RECORDS) {
        if (slices.spent()) {
          await slices.turn();
          if (!wanted()) return null;
        }
        const roads = records.slice(i, i + PARSE_SLICE_RECORDS);
        for (const road of layerState._parseRoads(
          { ...data, roads },
          trace,
          parsedBySource,
        ))
          parsed.push(road);
      }
      phaseTiming('parse', start, { roads: parsed.length, incremental: true });
      return parsed;
    };
    const onTile = (data, passSignal, preview) => {
      const wanted = () =>
        generation === layerState._loadGeneration && !passSignal.aborted;
      if (!wanted()) return;
      const revision = ++paintRevision;
      if (data.replace) replacedBy = revision;
      layerState._roadSource =
        data.roadSource || defaultRoadSource(layerState._roadModes);
      tilePaint = tilePaint.then(async () => {
        // A whole snapshot already waiting replaces this one unread.
        if (!wanted() || revision < replacedBy) return;
        const parsed = await parseTile(data, wanted);
        if (!parsed) return;
        if (data.replace) streamed = parsed;
        else for (const road of parsed) streamed.push(road);
        if (revision !== paintRevision) return;
        renderedSomething =
          (await parts.flow.applyFlowThenRender(
            streamed.slice(),
            clamped,
            generation,
            altitude,
            'Loaded tile',
            trace,
            preview,
            passSignal,
          )) || renderedSomething;
      });
      tilePaint.catch(() => {});
    };
    try {
      layerState._roadFlowSnapshot = parts.flow
        .warmFlow(clamped, generation)
        .then(
          (segments) => ({
            segments,
            hasKey: layerState._liveMode,
            statusUnavailable: layerState._flowStatusUnavailable,
            partial: source.getFlowSessionStats?.().partial,
          }),
          (error) => {
            if (error?.name === 'AbortError') throw error;
            const reason = parts.flow.deriveTrafficFlowError(error);
            if (generation === layerState._loadGeneration)
              layerState._flowError = reason;
            return {
              segments: [],
              hasKey: layerState._liveMode,
              statusUnavailable: layerState._flowStatusUnavailable,
              error: reason,
            };
          },
        );
      layerState._roadFlowSnapshot.catch(() => {});
      // Warm the exact detail footprint while the major preview is painted.
      // This uses the same shared XYZ cache and cap, with no extra ring.
      if (
        altitude <= FAST_FETCH_ALTITUDE &&
        resolveRoadMode(layerState._roadMode, true, layerState._roadModes) !==
          'tomtom' &&
        (roadModesSimulate(layerState._roadModes) || layerState._liveMode)
      ) {
        source
          .requestOsmRoads?.(clamped, {
            signal: requestSignal,
            coverage: clamped.coverage,
          })
          .then(() => {
            if (generation === layerState._loadGeneration)
              layerState._detailRoadsReady = true;
          })
          .catch(() => {});
      }
      requestSignal.throwIfAborted();
      // Until the probe settles only OpenStreetMap roads can be drawn (or,
      // for a host without them, the TomTom roads still to come).
      layerState._roadSource =
        ROAD_SOURCE_LABELS[
          cacheMode ||
            (roadModesSimulate(layerState._roadModes)
              ? 'osm'
              : resolveRoadMode(
                  layerState._roadMode,
                  true,
                  layerState._roadModes,
                ))
        ];
      let cache =
        cacheMode === 'osm' ? layerState._tileCache.get(cacheKey) : null;
      if (cache) {
        // LRU touch; cacheRoadSnapshot() inserts and evicts on write.
        layerState._tileCache.delete(cacheKey);
        layerState._tileCache.set(cacheKey, cache);
      } else cache = { major: null, full: null };

      // Fast path: full road set already cached — render and return.
      // Flow is (re)applied even on cache hits: roads cache for the session,
      // but congestion data has a 120s shelf life. Locally grounded roads
      // paint independently; late flow recolors in place.
      if (cache.full) {
        layerState._roadPartial = false;
        layerState._detailLimited = Boolean(cache.detailLimited);
        renderedSomething = await parts.flow.applyFlowThenRender(
          cache.full,
          clamped,
          generation,
          altitude,
          'Cache full',
          trace,
        );
        return;
      }

      // Intermediate path: render cached major roads while fetching the rest
      if (cache.major) {
        layerState._roadPartial = false;
        renderedSomething =
          (await parts.flow.applyFlowThenRender(
            cache.major,
            clamped,
            generation,
            altitude,
            'Cache major',
            trace,
          )) || renderedSomething;
        // An unresolved major preview must not starve locally usable detail.
        if (generation !== layerState._loadGeneration || requestSignal.aborted)
          return;
      } else {
        // Fetch major roads first (smaller payload, faster response)
        console.log(`[Data:Traffic] Fast fetch major roads [${cacheKey}]`);
        const passAbort = new AbortController();
        const passSignal = AbortSignal.any([requestSignal, passAbort.signal]);
        const majorData = await fetchRoads(
          clamped.south,
          clamped.west,
          clamped.north,
          clamped.east,
          {
            majorOnly: true,
            onTile: (data) => onTile(data, passSignal, true),
            timeoutSec: 12,
            signal: passSignal,
            passAbort,
          },
          trace,
        );
        // Discard stale response if a newer load was triggered while waiting
        if (generation !== layerState._loadGeneration) return;
        await tilePaint;
        // Left while its tiles were parsed: nothing of it is wanted.
        if (generation !== layerState._loadGeneration || requestSignal.aborted)
          return;
        const parseStart = performance.now();
        cache.major = streamed.length
          ? streamed
          : layerState._parseRoads(majorData, trace);
        phaseTiming('parse', parseStart, { roads: cache.major.length });
        cacheRoadSnapshot(layerState._tileCache, cacheKey, cache, {
          retain: retainSnapshot(majorData, cache.major),
          maxEntries: layerState._volumeCap?.tileCacheMaxEntries,
          maxBytes: layerState._volumeCap?.tileCacheMaxBytes,
        });
        renderedSomething =
          (await parts.flow.applyFlowThenRender(
            cache.major,
            clamped,
            generation,
            altitude,
            'Loaded major',
            trace,
            false,
            passSignal,
          )) || renderedSomething;
        // An unresolved major preview must not starve locally usable detail.
        if (generation !== layerState._loadGeneration || requestSignal.aborted)
          return;
      }

      majorFallback = cache.major;
      // TomTom roads come only from the z12 flow tiles already drawn.
      if (layerState._roadSource === ROAD_SOURCE_LABELS.tomtom) return;
      // At higher altitude, major roads provide sufficient motion density
      if (altitude > FAST_FETCH_ALTITUDE) return;

      streamed = [];
      parsedBySource = new WeakMap();
      majorPass = false;
      // Detailed pass: fetch the full road graph (tertiary, residential, etc.)
      console.log(`[Data:Traffic] Full fetch local roads [${cacheKey}]`);
      const passAbort = new AbortController();
      const passSignal = AbortSignal.any([requestSignal, passAbort.signal]);
      const fullData = await fetchRoads(
        clamped.south,
        clamped.west,
        clamped.north,
        clamped.east,
        {
          majorOnly: false,
          onTile: (data) => onTile(data, passSignal, false),
          timeoutSec: 20,
          signal: passSignal,
          passAbort,
        },
        trace,
      );
      if (generation !== layerState._loadGeneration) return;

      layerState._detailLimited = Boolean(fullData.detailLimited);
      cache.detailLimited = layerState._detailLimited;
      await tilePaint;
      if (generation !== layerState._loadGeneration || requestSignal.aborted)
        return;
      const parseStart = performance.now();
      cache.full = streamed.length
        ? streamed
        : layerState._parseRoads(fullData, trace);
      phaseTiming('parse', parseStart, { roads: cache.full.length });
      cacheRoadSnapshot(layerState._tileCache, cacheKey, cache, {
        retain: retainSnapshot(fullData, cache.full),
        maxEntries: layerState._volumeCap?.tileCacheMaxEntries,
        maxBytes: layerState._volumeCap?.tileCacheMaxBytes,
      });
      if (
        !(await parts.flow.applyFlowThenRender(
          cache.full,
          clamped,
          generation,
          altitude,
          'Loaded full',
          trace,
          false,
          passSignal,
        ))
      )
        return;
      renderedSomething = true;
    } catch (e) {
      if (e?.name === 'AbortError') return;
      // Retained dots let successful detail loads skip coarse surface work.
      // If detail fails, ground the current destination's major roads now;
      // never leave an old city's population masquerading as the fallback.
      if (
        !majorPass &&
        layerState._retainedPreview &&
        majorFallback &&
        generation === layerState._loadGeneration
      ) {
        try {
          renderedSomething =
            (await parts.flow.applyFlowThenRender(
              majorFallback,
              clamped,
              generation,
              altitude,
              'Detail fallback',
              trace,
            )) || renderedSomething;
        } catch (surfaceError) {
          if (surfaceError?.name === 'AbortError') return;
        }
      }
      if (generation === layerState._loadGeneration && !renderedSomething)
        layerState._roadSource =
          ROAD_SOURCE_LABELS[
            resolveRoadMode(
              layerState._roadMode,
              layerState._liveMode,
              layerState._roadModes,
            )
          ];
      retryable = !isUnavailableCapability(e);
      layerState._roadRetryStopped = !retryable;
      if (generation === layerState._loadGeneration && !renderedSomething)
        layerState._roadError =
          e instanceof RoadRequestError
            ? e.message
            : roadRequestError(null, e).message;
      if (generation === layerState._loadGeneration && renderedSomething) {
        layerState._detailError = `Detailed roads unavailable — ${e instanceof RoadRequestError ? e.message : roadRequestError(null, e).message}`;
        layerState._roadPartial = true;
      }
      console.warn('[Data:Traffic] Fetch error:', e);
    } finally {
      if (generation === layerState._loadGeneration) {
        layerState._fetching = false;
        // Roll back the bounds commit if this load rendered nothing (e.g. the
        // road fetch failed). Leaving them committed would make the overlap
        // gate skip the retry while the user sits still. Guarded on generation so
        // a superseding load's commit is not clobbered.
        if (!renderedSomething) {
          layerState._lastBounds = prevBounds;
          layerState._lastViewCenter = prevViewCenter;
        }
        if (!renderedSomething || layerState._roadPartial) {
          if (
            layerState._enabled &&
            retryable &&
            layerState._retryAttempts < 3
          ) {
            layerState._retryAttempts += 1;
            layerState._retryTimer = setTimeout(() => {
              layerState._retryTimer = null;
              parts.viewport.onCameraChanged();
            }, layerState._retryDelayMs);
            layerState._retryDelayMs = Math.min(
              layerState._retryDelayMs * 2,
              30000,
            );
          }
        } else {
          layerState._retryDelayMs = 1500;
          layerState._retryAttempts = 0;
        }
        if (layerState._volumeCapRefreshPending) {
          layerState._volumeCapRefreshPending = false;
          if (
            renderedSomething &&
            layerState._enabled &&
            layerState._lastBounds &&
            layerState._viewer
          ) {
            void layerState._loadRoadsForBounds(
              layerState._lastBounds,
              layerState._lastRenderAltitude,
            );
          }
        }
      }
      // Keep this generation's controller until superseded or disabled: flow
      // can still be running after its paint deadline. An older finally must
      // never clear the controller belonging to a newer destination.
    }
  }
  const methods = {
    /**
     * No-op — traffic updates are entirely camera-driven, not timer-driven.
     * @returns {Promise<void>}
     */
    async update() {
      // No-op — updates are camera-driven
    },
  };

  return { fetchRoads, cancelActiveFetch, loadRoadsForBounds, methods };
}
