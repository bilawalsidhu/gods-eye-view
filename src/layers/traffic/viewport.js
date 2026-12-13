import { createReticleFootprint } from './footprint.js';
import { canvasOf, findCamera, findQuery } from '../../render/rendererOf.js';
import { groundAtViewCentre } from '../../render/viewCentre.js';
import { approxDistanceKm } from '../../data/approxDistance.js';
import {
  deriveFetchCenter,
  clampBoundsAroundCenter,
} from '../../data/trafficBounds.js';
import {
  MAX_LOOKAT_PULL_KM,
  ACTIVATION_ALTITUDE,
  CITY_OVERVIEW_DEBOUNCE_MS,
  OVERLAP_THRESHOLD,
  MIN_CENTER_SHIFT_KM,
  TRAFFIC_TIMING_ENABLED,
  FAST_FETCH_ALTITUDE,
  FETCH_DEBOUNCE,
} from './policy.js';

// Only bridge the major-road band. Below it the coarse paths can cut
// across local streets. Camera events must never extend this deadline.
const CITY_HANDOFF_MS = 2500;

export function createViewport({ state: layerState, parts }) {
  const reticleFootprint = createReticleFootprint();

  /**
   * The renderer's camera and query ports for the layer's scene: the bound
   * renderer's, or those the Cesium adapter builds over a viewer with no
   * renderer bound.
   */
  const cameraPort = () => findCamera(layerState._viewer);
  const queryPort = () => findQuery(layerState._viewer);

  /** The canvas size in CSS pixels, as the layer has always read it. */
  function canvasSize() {
    const canvas = canvasOf(layerState._viewer);
    return {
      width: canvas.clientWidth || canvas.width,
      height: canvas.clientHeight || canvas.height,
    };
  }
  // ─── Camera Monitoring ─────────────────────────────────────

  /**
   * Get the current camera altitude in meters above the ellipsoid.
   * @returns {number} Camera height in meters, or Infinity if unavailable.
   */

  function getCameraAltitude() {
    const height = cameraPort()?.pose().height;
    return Number.isFinite(height) ? height : Infinity;
  }

  /**
   * Compute the current camera view rectangle in degrees.
   * @returns {{south:number, west:number, north:number, east:number}|null}
   *   Bounding box in degrees, or null if the rectangle cannot be computed.
   */

  function getViewBounds() {
    return cameraPort()?.viewRectangle() ?? null;
  }

  /**
   * Derive the road-fetch center from the camera's look-at ground point.
   *
   * C4 fix: at oblique pitch `computeViewRectangle()` spans toward the horizon,
   * so its midpoint can sit tens of km from what the user is looking at. Instead
   * we pick the ellipsoid under the canvas center (`camera.pickEllipsoid` — this
   * works with the globe hidden under Google 3D tiles, where `scene.globe.pick`
   * is NOT reliable), fall back to the camera nadir on a sky/horizon look, and
   * pull horizon-gaze hits back to MAX_LOOKAT_PULL_KM from nadir.
   *
   * @returns {{lat:number, lon:number, source:string}|null} Fetch center in
   *   degrees, or null when the camera position is unavailable.
   */

  function getFetchCenter(maxPullKm = MAX_LOOKAT_PULL_KM) {
    const pose = cameraPort()?.pose();
    if (!pose || !Number.isFinite(pose.lat) || !Number.isFinite(pose.lon))
      return null;
    const nadirLat = pose.lat;
    const nadirLon = pose.lon;
    const hit = groundAtViewCentre(layerState._viewer);

    return deriveFetchCenter({
      nadirLat,
      nadirLon,
      hitLat: hit?.lat,
      hitLon: hit?.lon,
      maxPullKm,
    });
  }

  /**
   * Compute the geographic center of a bounding box.
   * @param {{south:number, west:number, north:number, east:number}} bounds
   * @returns {{lat:number, lon:number}} Center point in degrees.
   */

  function getBoundsCenter(bounds) {
    return {
      lat: (bounds.south + bounds.north) / 2,
      lon: (bounds.west + bounds.east) / 2,
    };
  }

  /**
   * Check whether two bounding boxes overlap by at least a given fraction of
   * the first box's area. Used to decide if a camera move is large enough to
   * warrant a new road fetch.
   *
   * @param {{south:number, west:number, north:number, east:number}} a - Reference bounds.
   * @param {{south:number, west:number, north:number, east:number}} b - Bounds to compare.
   * @param {number} threshold - Minimum overlap fraction (0-1) relative to `a`.
   * @returns {boolean} True if overlap area / a area >= threshold.
   */

  function boundsOverlap(a, b, threshold) {
    // Compute the intersection rectangle
    const overlapS = Math.max(a.south, b.south);
    const overlapN = Math.min(a.north, b.north);
    const overlapW = Math.max(a.west, b.west);
    const overlapE = Math.min(a.east, b.east);

    // No intersection if the rectangle is degenerate
    if (overlapN <= overlapS || overlapE <= overlapW) return false;

    const overlapArea = (overlapN - overlapS) * (overlapE - overlapW);
    const aArea = (a.north - a.south) * (a.east - a.west);

    return aArea > 0 && overlapArea / aArea >= threshold;
  }

  /**
   * Clamp a bounding box to a maximum span to avoid overloading the Overpass API.
   *
   * The box is centered on the input's midpoint with each axis capped at 0.05
   * degrees (~5.5 km at the equator). This keeps query area and response size
   * manageable while still covering the visible neighbourhood.
   *
   * NOTE (C4): the camera-driven path in `onCameraChanged` centers on the
   * derived look-at point via `clampBoundsAroundCenter` instead; this
   * midpoint-centered variant remains as the internal re-clamp guard in
   * `loadRoadsForBounds` (idempotent on already-clamped bounds).
   *
   * @param {{south:number, west:number, north:number, east:number}} bounds
   * @returns {{south:number, west:number, north:number, east:number}} Clamped bounds.
   */

  function clampBounds(bounds) {
    return bounds.coverage
      ? bounds
      : clampBoundsAroundCenter(bounds, getBoundsCenter(bounds));
  }

  // Check the camera position without terrain reads or footprint sampling
  // during motion. At settlement also check the actual District footprint.
  function insideCity(bounds) {
    const pose = cameraPort()?.pose();
    return (
      bounds &&
      pose &&
      pose.lat >= bounds.south &&
      pose.lat <= bounds.north &&
      pose.lon >= bounds.west &&
      pose.lon <= bounds.east
    );
  }

  function cityHandoffDuration(altitude) {
    const now = Date.now();
    const flow = layerState._cityFlow;
    if (
      altitude <= FAST_FETCH_ALTITUDE ||
      !layerState._autoManaged ||
      !layerState._liveMode ||
      !layerState._cityActive ||
      !layerState._cityLineCount ||
      layerState._cityPartial ||
      layerState._flowStale ||
      layerState._flowError ||
      layerState._roadError ||
      !flow ||
      flow.stale ||
      now >= flow.expiresAt ||
      now < layerState._lastUpdate ||
      !insideCity(layerState._lastBounds)
    )
      return 0;
    return Math.min(CITY_HANDOFF_MS, flow.expiresAt - now);
  }

  /** Note the start of a camera motion so city overview waits until settled. */
  function onCameraMoveStart() {
    if (!layerState._enabled) return;
    layerState._cameraMoving = true;
    if (getCameraAltitude() > ACTIVATION_ALTITUDE) {
      clearTimeout(layerState._fetchTimeout);
      parts.flow.cancelCityRequest();
    }
  }

  /** Clear all rendered traffic state and pending work across both scales. */
  function clearTrafficForViewChange() {
    clearTimeout(layerState._retryTimer);
    layerState._retryTimer = null;
    parts.ingestion.cancelActiveFetch();
    layerState._loadGeneration++;
    layerState._fetching = false;
    layerState._cityFetching = false;
    layerState._flowPending = 0;
    layerState._roadError = null;
    layerState._roadPartial = false;
    // Nothing is drawn up here, cached or not.
    layerState._flowError = null;
    layerState._flowStale = false;
    layerState._flowOldestTileAt = null;
    parts.animation.clearDots();
    parts.rendering?.clearCityOverview?.({ resetCooldown: true });
    layerState._lastBounds = null;
    layerState._lastViewCenter = null;
  }

  /** Debounce camera events and sample the actual settled view, including final flight steps. */
  function onCameraChanged(options) {
    if (!layerState._enabled) return;
    // A retained snapshot may belong to the previous view during debounce
    // or cooldown. Only confirm empty coverage after checking the footprint.
    layerState._flowViewChecked = false;
    clearTimeout(layerState._fetchTimeout);
    const alt = getCameraAltitude();
    if (alt > ACTIVATION_ALTITUDE) {
      if (!parts.flow?.isCityOverviewEligible?.(alt)) {
        clearTrafficForViewChange();
        return;
      }
      // Climbing out of District into City scale immediately drops District
      // visuals and cancels any in-flight District load.
      if (
        layerState._cityHandoff ||
        layerState._detailFlow ||
        layerState._dots.length ||
        layerState._roads.length ||
        layerState._heatLineCount ||
        (layerState._fetching && !layerState._cityFetching)
      )
        clearTrafficForViewChange();
      // Never issue sustained city-overview requests while the camera is moving.
      parts.flow.cancelCityRequest();
      if (layerState._cameraMoving) return;
      layerState._fetchTimeout = setTimeout(
        () => {
          if (!layerState._enabled || layerState._cameraMoving) return;
          const settledAlt = getCameraAltitude();
          if (!parts.flow?.isCityOverviewEligible?.(settledAlt))
            return onCameraChanged(options);
          const viewBounds = getViewBounds();
          const maxPullKm = Math.max(
            MAX_LOOKAT_PULL_KM,
            Math.min(40, (settledAlt / 1000) * 0.8),
          );
          const center = getFetchCenter(maxPullKm);
          return parts.flow.loadCityOverviewForView({
            viewBounds,
            center,
            altitude: settledAlt,
          });
        },
        options?.immediate === true ? 0 : CITY_OVERVIEW_DEBOUNCE_MS,
      );
      return;
    }

    const handoff = layerState._cityHandoff;
    if (handoff) {
      if (!insideCity(handoff.bounds)) clearTrafficForViewChange();
      else if (alt <= FAST_FETCH_ALTITUDE || Date.now() < handoff.startedAt)
        handoff.clear();
    }

    // Release City ownership and its overlap key immediately. Only the
    // already published line set can outlive this change of scale.
    if (
      layerState._cityActive ||
      layerState._cityFetching ||
      layerState._cityCooldownTimer
    ) {
      const handoffMs = cityHandoffDuration(alt);
      clearTimeout(layerState._retryTimer);
      layerState._retryTimer = null;
      parts.ingestion.cancelActiveFetch();
      layerState._loadGeneration++;
      layerState._fetching = false;
      layerState._cityFetching = false;
      layerState._flowPending = 0;
      layerState._roadError = null;
      layerState._roadPartial = false;
      parts.rendering?.clearCityOverview?.({ resetCooldown: true, handoffMs });
      layerState._lastBounds = null;
      layerState._lastViewCenter = null;
    }

    const interactionAnchor = TRAFFIC_TIMING_ENABLED
      ? parts.timing.markTrafficTimingCameraChange()
      : null;
    layerState._fetchTimeout = setTimeout(
      () => {
        if (!layerState._enabled || layerState._cameraMoving) return;
        const currentAlt = getCameraAltitude();
        if (currentAlt > ACTIVATION_ALTITUDE) return onCameraChanged(options);
        const footprint = reticleFootprint(
          { camera: cameraPort(), query: queryPort(), ...canvasSize() },
          currentAlt,
        );
        const bounds = footprint || getViewBounds();
        if (!bounds) {
          layerState._cityHandoff?.clear();
          return;
        }
        const center = footprint ? null : getFetchCenter();
        const clamped =
          footprint ||
          (center
            ? clampBoundsAroundCenter(bounds, center)
            : clampBounds(bounds));
        const held = layerState._cityHandoff;
        if (
          held &&
          (currentAlt <= FAST_FETCH_ALTITUDE ||
            !boundsOverlap(clamped, held.bounds, OVERLAP_THRESHOLD))
        )
          held.clear();
        layerState._flowViewChecked = true;
        const previous = layerState._lastBounds;
        const shown = getBoundsCenter(clamped);
        const sameCoverage = clamped.coverage
          ? previous?.coverage?.key === clamped.coverage.key &&
            previous.coverage.viewKey === clamped.coverage.viewKey
          : previous &&
            layerState._lastViewCenter &&
            boundsOverlap(clamped, previous, OVERLAP_THRESHOLD) &&
            approxDistanceKm(
              shown.lat,
              shown.lon,
              layerState._lastViewCenter.lat,
              layerState._lastViewCenter.lon,
            ) < MIN_CENTER_SHIFT_KM;
        // Only a real arrival may refresh the same District snapshot. Debounce,
        // startup kicks and retries should reuse the current flow.
        const detail = layerState._detailFlow;
        const refreshDetail =
          options?.settled &&
          detail &&
          detail.generation === layerState._loadGeneration &&
          layerState._liveMode &&
          !layerState._flowStatusUnavailable &&
          !layerState._flowError &&
          !layerState._fetching &&
          !layerState._flowPending &&
          Date.now() >= detail.refreshAt;
        if (
          sameCoverage &&
          !refreshDetail &&
          !layerState._roadPartial &&
          !layerState._detailError &&
          !layerState._roadError
        ) {
          if (
            Math.abs(currentAlt - layerState._lastRenderAltitude) > 100 &&
            layerState._roads.length
          )
            parts.rendering.renderRoadsForAltitude(
              layerState._roads,
              currentAlt,
              'Cached zoom',
            );
          return;
        }
        return layerState._loadRoadsForBounds(
          clamped,
          currentAlt,
          interactionAnchor,
        );
      },
      options?.immediate === true ? 0 : FETCH_DEBOUNCE,
    );
  }
  return {
    getCameraAltitude,
    getBoundsCenter,
    boundsOverlap,
    clampBounds,
    onCameraMoveStart,
    onCameraChanged,
  };
}
