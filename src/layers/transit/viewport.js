import { greatCircleKm } from '../../geoDistance.js';
import { rectangleCenter } from '../../geo/rectangle.js';
import { toDegrees, toRadians } from '../../geo/vector.js';
import { groundAtViewCentre } from '../../render/viewCentre.js';
import { findCamera } from '../../render/rendererOf.js';
import { inflateViewBounds } from './policy.js';
import {
  TRANSIT_ENABLED_FEEDS,
  transitFeedsInRange,
  transitFeedsWithCatalog,
} from '../../data/transitFeeds.js';
import {
  ACTIVATION_ENTER_ALTITUDE_M,
  ACTIVATION_EXIT_ALTITUDE_M,
  CAMERA_DEBOUNCE_MS,
  RANGE_SLACK_KM,
} from '../../data/transitPolicy.js';

/** First wait before a failed feed catalog is asked for again (ms)... */
export const CATALOG_RETRY_FIRST_MS = 30_000;
/** ...doubling after each failure in a row, up to this (ms). */
export const CATALOG_RETRY_MAX_MS = 10 * 60_000;

/**
 * How long to wait before asking for the feed catalog again after this many
 * failures in a row.
 * @param {number} failures
 * @returns {number}
 */
export function catalogRetryDelayMs(failures) {
  return Math.min(
    CATALOG_RETRY_MAX_MS,
    CATALOG_RETRY_FIRST_MS * 2 ** Math.max(0, failures - 1),
  );
}

/**
 * Camera-driven feed activation: only the feeds whose coverage circle contains
 * the look-at point are polled, and only below the altitude gate.
 * @param {object} context
 * @returns {object}
 */
export function createViewport({ state, services, parts, source }) {
  const { governorRequestRender } = services.render;

  /** The feeds the camera may activate: the catalog's once read, else the registry's. */
  function pollableFeeds() {
    return state._catalogFeeds || TRANSIT_ENABLED_FEEDS;
  }

  /**
   * Resolve and detach every pending `prepareCoverage` caller awaiting `request`.
   * @param {object} request
   * @param {ReadonlyArray<object>|undefined} result
   */
  function settleWaiters(request, result) {
    if (!request?.waiters?.size) return;
    const waiters = [...request.waiters];
    request.waiters.clear();
    for (const waiter of waiters) waiter.finish(result);
  }

  /**
   * Attach one `prepareCoverage` caller to an in-flight catalog request.
   * Aborting the caller's signal resolves only that caller with `undefined`,
   * and aborts the shared fetch only when neither the live layer nor any
   * remaining caller still needs it.
   * @param {object} request
   * @param {AbortSignal|null|undefined} signal
   * @returns {Promise<ReadonlyArray<object>|undefined>}
   */
  function awaitCatalogRequest(request, signal) {
    if (state._destroyed || signal?.aborted) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        request.waiters.delete(waiter);
        waiter.finish(undefined);
        if (
          state._catalogRequest === request &&
          !request.layerNeeds &&
          request.waiters.size === 0
        ) {
          state._catalogRequest = null;
          request.controller.abort();
        }
      };
      const waiter = {
        finish(result) {
          if (settled) return;
          settled = true;
          signal?.removeEventListener?.('abort', onAbort);
          resolve(result);
        },
      };
      request.waiters.add(waiter);
      signal?.addEventListener?.('abort', onAbort, { once: true });
    });
  }

  function beginCatalogRequest({ layerNeeds }) {
    clearTimeout(state._catalogRetryTimer);
    state._catalogRetryTimer = null;
    const request = {
      controller: new AbortController(),
      layerNeeds,
      waiters: new Set(),
    };
    state._catalogRequest = request;
    return request;
  }

  async function runCatalogRequest(request) {
    const { controller } = request;
    try {
      const catalog = await source.getFeeds({ signal: controller.signal });
      if (state._destroyed || state._catalogRequest !== request) {
        settleWaiters(request, undefined);
        return;
      }
      const feeds = transitFeedsWithCatalog(catalog);
      state._catalogFeeds = feeds;
      state._catalogFailures = 0;
      state._catalogRetryAt = 0;
      state._catalogRequest = null;
      const added = feeds.length - TRANSIT_ENABLED_FEEDS.length;
      if (added > 0)
        console.log(`[Data:Transit] Catalog adds ${added} GTFS-RT feeds`);
      settleWaiters(request, feeds);
      if (state._enabled) runProximityCheck();
    } catch (error) {
      if (
        state._destroyed ||
        controller.signal.aborted ||
        error?.name === 'AbortError' ||
        state._catalogRequest !== request
      ) {
        settleWaiters(request, undefined);
        return;
      }
      state._catalogRequest = null;
      state._catalogFailures += 1;
      const delay = catalogRetryDelayMs(state._catalogFailures);
      // Kept across disable and enable, so the backoff holds either way.
      state._catalogRetryAt = Date.now() + delay;
      console.warn(
        `[Data:Transit] feed catalog unavailable, trying again in ${Math.round(delay / 1000)}s:`,
        error?.message || error,
      );
      settleWaiters(request, undefined);
      if (!state._enabled) return;
      if (state._catalogRetryTimer === null) {
        state._catalogRetryTimer = setTimeout(() => {
          state._catalogRetryTimer = null;
          if (state._enabled && !state._destroyed) loadCatalog();
        }, delay);
      }
    } finally {
      if (state._catalogRequest === request) state._catalogRequest = null;
      settleWaiters(request, undefined);
    }
  }

  /**
   * Read the server's feed catalog once per layer instance, when the source
   * has one (`getFeeds`), once the layer is on: its feeds are polled below
   * the altitude gate and marked above it. A server may serve feeds this build does not
   * register; once the catalog answers, those it describes fully are
   * polled too (transitFeedsWithCatalog), and every registered feed stays
   * as it is. Until it answers, or when it fails, the registry's feeds are
   * used. A catalog that fails is asked for again after
   * catalogRetryDelayMs while the layer is on.
   */
  function loadCatalog() {
    if (state._destroyed || state._catalogFeeds) return;
    if (state._catalogRequest) {
      state._catalogRequest.layerNeeds = true;
      return;
    }
    if (typeof source?.getFeeds !== 'function') return;
    // A failed catalog is asked for again only once its backoff is due: a
    // camera move, or turning the layer off and on, never brings it
    // forward. Until then a retry waits for the time left.
    const waitMs = state._catalogRetryAt - Date.now();
    if (waitMs > 0) {
      if (state._catalogRetryTimer === null && state._enabled)
        state._catalogRetryTimer = setTimeout(() => {
          state._catalogRetryTimer = null;
          if (state._enabled && !state._destroyed) loadCatalog();
        }, waitMs);
      return;
    }
    const request = beginCatalogRequest({ layerNeeds: true });
    void runCatalogRequest(request);
  }

  /**
   * Metadata-only catalog warm-up for Smart Layers before enabling the layer.
   * Reuses any loaded catalog or in-flight request, honors retry backoff,
   * cancellation and layer teardown, and performs no vehicle snapshots,
   * timers, proximity checks or viewer work while the layer is disabled.
   * @param {{ signal?: AbortSignal | null }} [options]
   * @returns {Promise<ReadonlyArray<object> | undefined>}
   */
  async function prepareCoverage(options) {
    const signal = options?.signal;
    if (state._destroyed || signal?.aborted) return undefined;
    if (state._catalogFeeds) return state._catalogFeeds;
    if (typeof source?.getFeeds !== 'function') return pollableFeeds();
    if (state._catalogRequest) {
      return awaitCatalogRequest(state._catalogRequest, signal);
    }
    if (state._catalogRetryAt - Date.now() > 0) return undefined;
    const request = beginCatalogRequest({ layerNeeds: state._enabled });
    const pending = awaitCatalogRequest(request, signal);
    void runCatalogRequest(request);
    return pending;
  }

  function cancelCatalog({ teardown = state._destroyed } = {}) {
    clearTimeout(state._catalogRetryTimer);
    state._catalogRetryTimer = null;
    const request = state._catalogRequest;
    if (!request) return;
    request.layerNeeds = false;
    if (teardown || request.waiters.size === 0) {
      state._catalogRequest = null;
      request.controller.abort();
      settleWaiters(request, undefined);
    }
  }

  function getCameraAltitude(viewer = state._viewer) {
    const height = findCamera(viewer)?.pose().height;
    return Number.isFinite(height) ? height : Infinity;
  }

  /** Where the camera looks: its view rectangle's middle, else under the eye. */
  function getCameraCenterLatLon(
    viewer = state._viewer,
    rect = findCamera(viewer)?.viewRectangle(),
  ) {
    if (rect) {
      const center = rectangleCenter({
        west: toRadians(rect.west),
        south: toRadians(rect.south),
        east: toRadians(rect.east),
        north: toRadians(rect.north),
      });
      return { lat: toDegrees(center.lat), lon: toDegrees(center.lon) };
    }
    const pose = findCamera(viewer)?.pose();
    if (pose && Number.isFinite(pose.lat) && Number.isFinite(pose.lon))
      return { lat: pose.lat, lon: pose.lon };
    return null;
  }

  // Admission uses the actual footprint, before the animation margin.
  // Only admitted tracks survive a snapshot. A clipped feed keeps one
  // point describing where that decision was made.
  function detailView() {
    const bounds = findCamera(state._viewer)?.viewRectangle() ?? null;
    const center =
      (parts.activity && groundAtViewCentre(state._viewer)) ||
      getCameraCenterLatLon(state._viewer, bounds);
    return { bounds, center };
  }

  function altitudeGateOpen(altitude) {
    if (state._altitudeGateOpen) return altitude <= ACTIVATION_EXIT_ALTITUDE_M;
    return altitude <= ACTIVATION_ENTER_ALTITUDE_M;
  }

  /**
   * Refresh the bounds the per-frame pass uses to decide what is worth
   * animating. Cheap, and only on a settled camera — never per frame.
   */
  function refreshViewBounds() {
    const rect = findCamera(state._viewer)?.viewRectangle();
    state._viewBounds = rect ? inflateViewBounds(rect) : null;
    // The sweep itself is deferred: `marker.show` is a dirty flag, and a drag
    // fires this on every frame, so re-deciding visibility inline would put the
    // whole fleet back into the vertex buffer once a frame — the exact cost
    // this is meant to remove.
    state._visibilityDirty = true;
    state._cameraRevision++;
    if (!parts.activity?.active) parts.rendering.requestVisibility();
  }

  // A long pan can leave every admitted contact behind. Re-rank clipped
  // feeds on arrival, after the normal camera debounce. All overlapping
  // feeds share two extra reads every four seconds. Ordinary polling can
  // satisfy a queued pan first, so retain no feeds or camera snapshots.
  const recentReranks = [-Infinity, -Infinity];
  const rerankIntervalMs = 4000;
  let rerankTimer;
  function cancelRerank() {
    clearTimeout(rerankTimer);
    rerankTimer = null;
  }
  function rerankClippedFeeds(center, altitude, desired) {
    if (
      !center ||
      !state._volumeCap?.maxVehicles ||
      state._cameraDebounceTimer != null
    )
      return;
    const distanceKm = Math.max(0.5, Math.min(12, altitude / 2000));
    const now = Date.now();
    let retry = Infinity;
    const candidates = [];
    for (const [id, feed] of desired) {
      const status = state._feedStatus.get(id);
      if (
        !status?.clippedNear ||
        status.error ||
        status.stale ||
        state._inFlight.has(id) ||
        greatCircleKm(status.clippedNear, center) < distanceKm
      )
        continue;
      candidates.push({ feed, status });
    }
    // Visit the least recently refreshed feeds first. On ties, preserve
    // the distance ordering from the current proximity check.
    candidates.sort(
      (a, b) => (a.status.rerankedAt ?? 0) - (b.status.rerankedAt ?? 0),
    );
    for (const { feed, status } of candidates) {
      const wait =
        Math.max(status.rerankedAt ?? -Infinity, recentReranks[0]) +
        rerankIntervalMs -
        now;
      if (wait > 0) {
        retry = Math.min(retry, wait);
        continue;
      }
      recentReranks[0] = recentReranks[1];
      recentReranks[1] = now;
      status.rerankedAt = now;
      void parts.ingestion.pollFeed(feed, state._generation);
    }
    if (Number.isFinite(retry))
      rerankTimer = setTimeout(runProximityCheck, retry);
  }

  // A seek supersedes detail before the next visible frame, even when
  // document visibility prevents starting any new network work.
  function dropLiveFeeds() {
    cancelRerank();
    parts.ingestion.abortAllInFlight();
    for (const feedId of state._activeFeeds.keys())
      parts.ingestion.removeFeedVehicles(feedId);
    state._activeFeeds.clear();
    state._feedStatus.clear();
    state._lastUpdate = null;
    parts.rendering.flushMarkers();
    parts.lifecycle.vehicleWork(false);
    parts.rendering.syncRenderHold();
  }

  function runProximityCheck() {
    cancelRerank();
    if (
      globalThis.document?.hidden ||
      globalThis.document?.visibilityState === 'hidden'
    )
      return;
    if (!state._enabled || !state._viewer) return;
    refreshViewBounds();
    const altitude = getCameraAltitude();
    const wasGateOpen = state._altitudeGateOpen;
    state._altitudeGateOpen = altitudeGateOpen(altitude);
    let changed = state._altitudeGateOpen !== wasGateOpen;
    // The catalog's feeds are marked too, so it is asked for whatever the
    // height.
    loadCatalog();
    const center = state._altitudeGateOpen
      ? (parts.activity && groundAtViewCentre(state._viewer)) ||
        getCameraCenterLatLon()
      : null;
    const overview = parts.activity?.sync(center, altitude, pollableFeeds());
    // The worldwide feed directory belongs to a manual pullback only.
    const directory = !overview && !state._altitudeGateOpen;
    if (directory) state._coverage?.place(pollableFeeds());
    state._coverage?.show(directory);
    const desired = new Map();
    if (!overview && state._volumeCap?.summaryOnly) {
      const selected = state._vehicles.get(state._selectedKey);
      if (selected && state._activeFeeds.has(selected.feedId))
        desired.set(selected.feedId, state._activeFeeds.get(selected.feedId));
    } else if (center && !overview) {
      const feeds = pollableFeeds();
      for (const feed of transitFeedsInRange(
        center.lat,
        center.lon,
        0,
        feeds,
      )) {
        desired.set(feed.id, feed);
      }
      // Hysteresis: a feed already active stays active a little past its edge.
      for (const feed of transitFeedsInRange(
        center.lat,
        center.lon,
        RANGE_SLACK_KM,
        feeds,
      )) {
        if (state._activeFeeds.has(feed.id)) desired.set(feed.id, feed);
      }
    }
    // A vehicle a first-person view rides keeps its feed polled.
    const held = state._vehicles.get(state._cockpitSubjectKey);
    if (!overview && held && state._activeFeeds.has(held.feedId))
      desired.set(held.feedId, state._activeFeeds.get(held.feedId));
    for (const feedId of [...state._activeFeeds.keys()]) {
      if (!desired.has(feedId)) {
        state._inFlight.get(feedId)?.controller.abort();
        state._inFlight.delete(feedId);
        state._activeFeeds.delete(feedId);
        state._feedStatus.delete(feedId);
        parts.ingestion.removeFeedVehicles(feedId);
        changed = true;
      }
    }
    if (overview && changed) parts.rendering.flushMarkers();
    if (parts.activity)
      parts.lifecycle.vehicleWork(!overview && desired.size > 0);
    // Nothing is left on the map to date.
    if (desired.size === 0) state._lastUpdate = null;
    for (const [feedId, feed] of desired) {
      if (!state._activeFeeds.has(feedId)) {
        state._activeFeeds.set(feedId, feed);
        void parts.ingestion.pollFeed(feed, state._generation);
        changed = true;
      }
    }
    if (!overview && parts.activity?.automatic)
      rerankClippedFeeds(center, altitude, desired);
    parts.ingestion.sweepAgedVehicles(Date.now());
    parts.rendering.syncRenderHold();
    governorRequestRender('transit-proximity');
    // Repaint now: the row follows the camera, the manager tick is 15 s.
    if (changed) state._panel?.invalidate();
  }

  function onCameraChanged() {
    if (rerankTimer != null) cancelRerank();
    // The bounds update immediately; the feed proximity check stays debounced.
    // A person dragging the globe should not wait a third of a second for the
    // vehicles under the cursor to start moving again.
    refreshViewBounds();
    clearTimeout(state._cameraDebounceTimer);
    // Retiring above the altitude ceiling runs immediately so continuous rapid
    // zoom-out never drags local city buses into orbital space.
    if (state._altitudeGateOpen && !altitudeGateOpen(getCameraAltitude())) {
      state._cameraDebounceTimer = null;
      runProximityCheck();
      return;
    }
    state._cameraDebounceTimer = setTimeout(() => {
      state._cameraDebounceTimer = null;
      runProximityCheck();
    }, CAMERA_DEBOUNCE_MS);
    if (parts.activity?.active || parts.activity?.handingOff())
      parts.activity.cameraMoved(
        getCameraAltitude(),
        () => groundAtViewCentre(state._viewer) || getCameraCenterLatLon(),
      );
  }

  return {
    refreshViewBounds,
    dropLiveFeeds,
    cancelRerank,
    getCameraAltitude,
    getCameraCenterLatLon,
    detailView,
    altitudeGateOpen,
    runProximityCheck,
    onCameraChanged,
    loadCatalog,
    prepareCoverage,
    cancelCatalog,
    pollableFeeds,
  };
}
