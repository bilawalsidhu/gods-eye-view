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
  OVERLAP_THRESHOLD,
  MIN_CENTER_SHIFT_KM,
  TRAFFIC_TIMING_ENABLED,
  FETCH_DEBOUNCE,
  MOVING_LOAD_INTERVAL,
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

  function getFetchCenter() {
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
      maxPullKm: MAX_LOOKAT_PULL_KM,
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

  function detailCeiling() {
    const custom = layerState._detailHooks?.activationAltitude;
    return Number.isFinite(custom) && custom > 0 ? custom : ACTIVATION_ALTITUDE;
  }

  /** From here a view that keeps moving waits this long before it may load. */
  function holdMovingLoads() {
    clearTimeout(layerState._movingLoadTimer);
    layerState._movingLoadWanted = false;
    layerState._movingLoadTimer = setTimeout(() => {
      layerState._movingLoadTimer = null;
      // A view that has not changed since its load has nothing to load.
      if (layerState._movingLoadWanted) onCameraChanged();
    }, MOVING_LOAD_INTERVAL);
  }

  /** Debounce camera events and sample the actual settled view, including final flight steps. */
  function onCameraChanged(options) {
    if (!layerState._enabled) return;
    clearTimeout(layerState._fetchTimeout);
    const immediate = options?.immediate === true;
    // Kept until a load starts: the view may change again before it can.
    if (layerState._cameraMoving && !immediate)
      layerState._movingLoadWanted = true;
    const altNow = getCameraAltitude();
    const ceiling = detailCeiling();
    if (altNow > ceiling) {
      clearTimeout(layerState._retryTimer);
      layerState._retryTimer = null;
      parts.ingestion.cancelActiveFetch();
      layerState._loadGeneration++;
      layerState._fetching = false;
      layerState._flowPending = 0;
      layerState._roadError = null;
      // A host wrapper may hold rendered street detail above the fetch ceiling
      // while cross-fading or awaiting coarse city tiles on cold ascent.
      if (layerState._detailHooks?.shouldHoldDetail?.(altNow) === true) {
        return;
      }
      // Nothing is drawn up here, cached or not.
      layerState._flowStale = false;
      layerState._flowOldestTileAt = null;
      parts.animation.clearDots();
      layerState._lastBounds = null;
      layerState._lastViewCenter = null;
      return;
    }
    const interactionAnchor = TRAFFIC_TIMING_ENABLED
      ? parts.timing.markTrafficTimingCameraChange()
      : null;
    layerState._fetchTimeout = setTimeout(
      () => {
        if (!layerState._enabled) return;
        const alt = getCameraAltitude();
        if (alt > detailCeiling()) return onCameraChanged();
        const footprint = reticleFootprint(
          { camera: cameraPort(), query: queryPort(), ...canvasSize() },
          alt,
        );
        const bounds = footprint || getViewBounds();
        if (!bounds) return;
        const center = footprint ? null : getFetchCenter();
        const clamped =
          footprint ||
          (center
            ? clampBoundsAroundCenter(bounds, center)
            : clampBounds(bounds));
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
        if (
          sameCoverage &&
          !layerState._roadPartial &&
          !layerState._detailError &&
          !layerState._roadError
        ) {
          if (
            Math.abs(alt - layerState._lastRenderAltitude) > 100 &&
            layerState._roads.length
          )
            parts.rendering.renderRoadsForAltitude(
              layerState._roads,
              alt,
              'Cached zoom',
            );
          return;
        }
        if (layerState._cameraMoving) {
          // A slow stretch of a drag passes the debounce, but the next one
          // would replace its load. With no roads drawn yet, load even so.
          if (
            !immediate &&
            layerState._movingLoadTimer !== null &&
            layerState._roads.length
          ) {
            // The change that began the move came before its moveStart.
            layerState._movingLoadWanted = true;
            return;
          }
          holdMovingLoads();
        }
        return layerState._loadRoadsForBounds(clamped, alt, interactionAnchor);
      },
      // A moving view whose wait is over loads now: it may never settle.
      immediate ||
        (layerState._movingLoadWanted && layerState._movingLoadTimer === null)
        ? 0
        : FETCH_DEBOUNCE,
    );
  }
  return {
    getBoundsCenter,
    clampBounds,
    onCameraChanged,
    holdMovingLoads,
  };
}
