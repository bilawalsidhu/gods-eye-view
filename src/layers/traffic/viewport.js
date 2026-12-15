import { createReticleFootprint } from './footprint.js';
import { canvasOf, findCamera, findQuery } from '../../render/rendererOf.js';
import { groundAtViewCentre } from '../../render/viewCentre.js';
import { approxDistanceKm } from '../../data/approxDistance.js';
import {
  deriveFetchCenter,
  clampBoundsAroundCenter,
} from '../../data/trafficBounds.js';
import {
  ACTIVATION_ALTITUDE,
  CITY_ASCENT_HOLD_MAX_M,
  CITY_OVERVIEW_DEBOUNCE_MS,
  CITY_OVERVIEW_MAX_ALTITUDE,
  CITY_OVERVIEW_RETAIN_MS,
  CITY_XFADE_FLOOR_M,
  FETCH_DEBOUNCE,
  MAX_LOOKAT_PULL_KM,
  MIN_CENTER_SHIFT_KM,
  OVERLAP_THRESHOLD,
  TRAFFIC_TIMING_ENABLED,
} from './policy.js';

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

  /** Note the start of a camera motion so city overview waits until settled. */
  function onCameraMoveStart() {
    if (!layerState._enabled) return;
    layerState._cameraMoving = true;
    const alt = getCameraAltitude();
    if (alt > ACTIVATION_ALTITUDE) {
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
    layerState._flowError = null;
    layerState._flowStale = false;
    layerState._flowOldestTileAt = null;
    layerState._cityFlowStale = false;
    layerState._cityOldestTileAt = null;
    layerState._detailFlow = false;
    layerState._detailBoundsCommitted = false;
    layerState._detailFlowViewChecked = false;
    layerState._cityFlowViewChecked = false;
    layerState._ascentFadeStartedAt = 0;
    layerState._crossfadeRamping = false;
    parts.animation.clearDots();
    parts.rendering?.clearCityOverview?.({ resetCooldown: true });
    layerState._lastBounds = null;
    layerState._lastViewCenter = null;
  }

  /** Debounce camera events and sample the actual settled view, including final flight steps. */
  function onCameraChanged(options) {
    if (!layerState._enabled) return;
    // A retained snapshot may belong to the previous view during debounce or
    // cooldown. Only confirm empty coverage after checking the footprint.
    layerState._flowViewChecked = false;
    clearTimeout(layerState._fetchTimeout);
    const alt = getCameraAltitude();
    parts.lifecycle?.syncCrossfade?.(alt);

    if (alt > CITY_OVERVIEW_MAX_ALTITUDE) {
      clearTrafficForViewChange();
      return;
    }

    if (alt > ACTIVATION_ALTITUDE) {
      layerState._cityFlowViewChecked = false;
      if (!parts.flow?.isCityOverviewEligible?.(alt)) {
        clearTrafficForViewChange();
        return;
      }
      // Cancel any in-flight District fetch and roll back uncommitted bounds
      // so a rapid 16 km -> 4 km -> 16 km -> 4 km reversal never skips loading.
      if (layerState._fetching && !layerState._cityFetching) {
        clearTimeout(layerState._retryTimer);
        layerState._retryTimer = null;
        parts.ingestion.cancelActiveFetch();
        layerState._loadGeneration++;
        layerState._fetching = false;
        layerState._flowPending = 0;
        if (!layerState._detailBoundsCommitted) {
          layerState._lastBounds = null;
          layerState._lastViewCenter = null;
        }
      }
      if (
        alt > CITY_ASCENT_HOLD_MAX_M &&
        !layerState._crossfadeRamping &&
        (layerState._dots.length ||
          layerState._roads.length ||
          layerState._heatLineCount)
      ) {
        layerState._detailFlow = false;
        layerState._detailBoundsCommitted = false;
        parts.animation.clearDots();
        layerState._lastBounds = null;
        layerState._lastViewCenter = null;
      }
      // Never issue sustained city-overview requests while the camera is moving.
      parts.flow.cancelCityRequest();
      if (layerState._cameraMoving) return;
      layerState._fetchTimeout = setTimeout(
        () => {
          if (!layerState._enabled || layerState._cameraMoving) return;
          const settledAlt = getCameraAltitude();
          if (settledAlt <= ACTIVATION_ALTITUDE)
            return onCameraChanged(options);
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

    // Descending into / panning inside District (<= 8.96 km):
    // Cancel any in-flight city fetch, but RETAIN rendered city strokes so
    // dual-alpha cross-fade stays smooth (and instant on re-ascent within TTL).
    layerState._detailFlowViewChecked = false;
    if (layerState._cityFetching || layerState._cityCooldownTimer) {
      parts.flow.cancelCityRequest();
    }
    if (
      layerState._cityActive &&
      alt < CITY_XFADE_FLOOR_M &&
      Date.now() - layerState._cityLastUpdatedAt >= CITY_OVERVIEW_RETAIN_MS
    ) {
      parts.rendering?.clearCityOverview?.({ resetCooldown: false });
    }
    if (layerState._deferredPrefetch) {
      layerState._deferredPrefetch = false;
      parts.lifecycle?.prefetchDetailMetadata?.();
    }

    const interactionAnchor = TRAFFIC_TIMING_ENABLED
      ? parts.timing.markTrafficTimingCameraChange()
      : null;
    layerState._fetchTimeout = setTimeout(
      () => {
        if (!layerState._enabled) return;
        const currentAlt = getCameraAltitude();
        if (currentAlt > ACTIVATION_ALTITUDE) return onCameraChanged(options);
        const footprint = reticleFootprint(
          { camera: cameraPort(), query: queryPort(), ...canvasSize() },
          currentAlt,
        );
        const bounds = footprint || getViewBounds();
        if (!bounds) return;
        const center = footprint ? null : getFetchCenter();
        const clamped =
          footprint ||
          (center
            ? clampBoundsAroundCenter(bounds, center)
            : clampBounds(bounds));
        layerState._flowViewChecked = true;
        layerState._detailFlowViewChecked = true;
        const previous = layerState._lastBounds;
        const shown = getBoundsCenter(clamped);
        const sameCoverage =
          (layerState._detailBoundsCommitted === true ||
            (layerState._fetching && !layerState._cityFetching)) &&
          (clamped.coverage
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
              ) < MIN_CENTER_SHIFT_KM);
        if (
          sameCoverage &&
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
    getViewBounds,
    getFetchCenter,
    getBoundsCenter,
    boundsOverlap,
    clampBounds,
    onCameraMoveStart,
    onCameraChanged,
  };
}
