import { rectangleCenter } from '../../geo/rectangle.js';
import { toDegrees, toRadians } from '../../geo/vector.js';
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
import { realClock, runAtOnce } from '../../data/layerClock.js';

/** The feeds of a complete catalog that has not answered: one list, so the
 * markers are not placed again on every check. */
const NO_FEEDS = Object.freeze([]);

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
  /** The layer's clock and timers (../../data/layerClock.js). */
  const clock = () => parts.clock ?? realClock;

  /** Whether the host says the server's catalog is the whole feed list. */
  const catalogComplete = source?.catalogComplete === true;

  /**
   * The feeds the camera may activate: the catalog's once read. Until then the
   * registry's, or none when the catalog is the whole list.
   */
  function pollableFeeds() {
    return (
      state._catalogFeeds ||
      (catalogComplete ? NO_FEEDS : TRANSIT_ENABLED_FEEDS)
    );
  }

  /**
   * Read the server's feed catalog once per layer instance, when the source
   * has one (`getFeeds`), once the layer is on: its feeds are polled below
   * the altitude gate and marked above it. A server may serve feeds this build does not
   * register; once the catalog answers, those it describes fully are
   * polled too (transitFeedsWithCatalog), and every registered feed stays
   * as it is. Until it answers, or when it fails, the registry's feeds are
   * used. When the source calls its catalog complete (`catalogComplete`),
   * only the feeds it lists are used, and none until it answers. A catalog
   * that fails is asked for again after
   * catalogRetryDelayMs while the layer is on.
   */
  function loadCatalog() {
    if (state._catalogFeeds || state._catalogRequest) return;
    if (typeof source?.getFeeds !== 'function') return;
    // A failed catalog is asked for again only once its backoff is due: a
    // camera move, or turning the layer off and on, never brings it
    // forward. Until then a retry waits for the time left.
    const waitMs = state._catalogRetryAt - clock().wall();
    if (waitMs > 0) {
      if (state._catalogRetryTimer === null && state._enabled)
        state._catalogRetryTimer = clock().timeout(() => {
          state._catalogRetryTimer = null;
          if (state._enabled) loadCatalog();
        }, waitMs);
      return;
    }
    const controller = new AbortController();
    const request = { controller };
    state._catalogRequest = request;
    (async () => {
      try {
        const catalog = await source.getFeeds({ signal: controller.signal });
        if (state._catalogRequest !== request) return;
        const feeds = transitFeedsWithCatalog(catalog, {
          complete: catalogComplete,
        });
        state._catalogFeeds = feeds;
        state._catalogFailures = 0;
        state._catalogRetryAt = 0;
        state._catalogRequest = null;
        const added = feeds.length - TRANSIT_ENABLED_FEEDS.length;
        if (catalogComplete)
          console.log(`[Data:Transit] Catalog lists ${feeds.length} feeds`);
        else if (added > 0)
          console.log(`[Data:Transit] Catalog adds ${added} GTFS-RT feeds`);
        runProximityCheck();
      } catch (error) {
        if (error?.name === 'AbortError' || state._catalogRequest !== request)
          return;
        state._catalogFailures += 1;
        const delay = catalogRetryDelayMs(state._catalogFailures);
        // Kept across disable and enable, so the backoff holds either way.
        state._catalogRetryAt = clock().wall() + delay;
        console.warn(
          `[Data:Transit] feed catalog unavailable, trying again in ${Math.round(delay / 1000)}s:`,
          error?.message || error,
        );
        if (!state._enabled) return;
        state._catalogRetryTimer = clock().timeout(() => {
          state._catalogRetryTimer = null;
          if (state._enabled) loadCatalog();
        }, delay);
      } finally {
        if (state._catalogRequest === request) state._catalogRequest = null;
      }
    })();
  }

  function cancelCatalog() {
    state._catalogRequest?.controller.abort();
    state._catalogRequest = null;
    clock().clear(state._catalogRetryTimer);
    state._catalogRetryTimer = null;
  }

  function getCameraAltitude(viewer = state._viewer) {
    const height = findCamera(viewer)?.pose().height;
    return Number.isFinite(height) ? height : Infinity;
  }

  /** Where the camera looks: its view rectangle's middle, else under the eye. */
  function getCameraCenterLatLon(viewer = state._viewer) {
    const camera = findCamera(viewer);
    const rect = camera?.viewRectangle();
    if (rect) {
      const center = rectangleCenter({
        west: toRadians(rect.west),
        south: toRadians(rect.south),
        east: toRadians(rect.east),
        north: toRadians(rect.north),
      });
      return { lat: toDegrees(center.lat), lon: toDegrees(center.lon) };
    }
    const pose = camera?.pose();
    if (pose && Number.isFinite(pose.lat) && Number.isFinite(pose.lon))
      return { lat: pose.lat, lon: pose.lon };
    return null;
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
    parts.rendering.requestVisibility();
  }

  function runProximityCheck() {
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
    // Too high for vehicles: the globe marks every feed the layer can load.
    state._coverage?.place(pollableFeeds());
    state._coverage?.show(!state._altitudeGateOpen);
    const center = state._altitudeGateOpen ? getCameraCenterLatLon() : null;
    const desired = new Map();
    if (center) {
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
    if (held && state._activeFeeds.has(held.feedId))
      desired.set(held.feedId, state._activeFeeds.get(held.feedId));
    for (const feedId of [...state._activeFeeds.keys()]) {
      if (!desired.has(feedId)) {
        // A host that tracks its polls itself stops the feed's own way.
        if (parts.ingestion.abortFeed) parts.ingestion.abortFeed(feedId);
        else {
          state._inFlight.get(feedId)?.controller.abort();
          state._inFlight.delete(feedId);
        }
        state._activeFeeds.delete(feedId);
        state._feedStatus.delete(feedId);
        parts.ingestion.removeFeedVehicles(feedId);
        // A host that keeps copies per feed lets this feed's go.
        parts.ingestion.retireRecords?.(feedId);
        changed = true;
      }
    }
    // Nothing is left on the map to date.
    if (desired.size === 0) state._lastUpdate = null;
    for (const [feedId, feed] of desired) {
      if (!state._activeFeeds.has(feedId)) {
        state._activeFeeds.set(feedId, feed);
        void parts.ingestion.pollFeed(feed, state._generation);
        changed = true;
      }
    }
    // After any answer the host still has to take (`afterTakes`), as of
    // the layer's clock then; at once when it gives none.
    (parts.ingestion.afterTakes ?? runAtOnce)(sweepAndHold);
    governorRequestRender('transit-proximity');
    // Repaint now: the row follows the camera, the manager tick is 15 s.
    if (changed) state._panel?.invalidate();
  }

  /** Drop the vehicles aged out, then hold or release the render loop. */
  function sweepAndHold() {
    parts.ingestion.sweepAgedVehicles(clock().wall());
    parts.rendering.syncRenderHold();
  }

  function onCameraChanged() {
    // The bounds update immediately; the feed proximity check stays debounced.
    // A person dragging the globe should not wait a third of a second for the
    // vehicles under the cursor to start moving again.
    refreshViewBounds();
    clock().clear(state._cameraDebounceTimer);
    // Retiring above the altitude ceiling runs immediately so continuous rapid
    // zoom-out never drags local city buses into orbital space.
    if (state._altitudeGateOpen && !altitudeGateOpen(getCameraAltitude())) {
      state._cameraDebounceTimer = null;
      runProximityCheck();
      return;
    }
    state._cameraDebounceTimer = clock().timeout(() => {
      state._cameraDebounceTimer = null;
      runProximityCheck();
    }, CAMERA_DEBOUNCE_MS);
  }

  return {
    refreshViewBounds,
    getCameraAltitude,
    getCameraCenterLatLon,
    altitudeGateOpen,
    runProximityCheck,
    onCameraChanged,
    loadCatalog,
    cancelCatalog,
    pollableFeeds,
  };
}
