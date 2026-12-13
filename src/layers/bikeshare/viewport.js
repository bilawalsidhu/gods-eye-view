import { rectangleCenter } from '../../geo/rectangle.js';
import { toDegrees, toRadians } from '../../geo/vector.js';
import { findCamera } from '../../render/rendererOf.js';
import { greatCircleKm } from '../../geoDistance.js';
import { CITY_BY_ID, GBFS_CITY_REGISTRY } from './registry.js';
import { isAutoSession } from './state.js';
import {
  ACTIVATION_EXIT_ALTITUDE_M,
  ACTIVATION_ENTER_ALTITUDE_M,
  AUTO_CITY_EXIT_SLACK_KM,
  AUTO_CITY_MAX_RADIUS_KM,
  AUTO_CITY_SWITCH_HYSTERESIS_KM,
  CITY_RANGE_BASE_KM,
  CAMERA_DEBOUNCE_MS,
} from './policy.js';

export function createViewport({ state: layerState, services, parts }) {
  const { governorRequestRender } = services.render;

  /**
   * Get the camera's current altitude in meters above the ellipsoid.
   * @param {object} viewer - The viewer the layer draws on.
   * @returns {number} Altitude in meters, or Infinity if unavailable.
   */

  function getCameraAltitude(viewer) {
    const height = findCamera(viewer)?.pose().height;
    return Number.isFinite(height) ? height : Infinity;
  }

  /** Where the camera looks: its view rectangle's middle, else under the eye. */
  function getCameraCenterLatLon(viewer) {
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

  /**
   * Snapshot the current camera context for panning-aware subset selection.
   * @param {object} [viewer]
   * @returns {{ center: { lat: number, lon: number }|null, altitude: number, viewRect: object|null }}
   */
  function getCameraViewContext(viewer = layerState._viewer) {
    const camera = findCamera(viewer);
    const rect = camera?.viewRectangle?.() ?? null;
    const altitude = getCameraAltitude(viewer);
    const center = getCameraCenterLatLon(viewer);
    return { center, altitude, viewRect: rect };
  }

  /**
   * Determine whether the layer should be active at the given camera altitude.
   * Uses hysteresis (separate enter/exit thresholds) to avoid rapid toggling
   * when the camera hovers near the activation boundary.
   * @param {number} altitude - Camera altitude in meters.
   * @returns {boolean} True if the layer should remain/become active.
   */

  function shouldActivateAtAltitude(altitude) {
    if (!Number.isFinite(altitude)) {
      layerState._altitudeGateEnabled = false;
      return false;
    }
    if (layerState._altitudeGateEnabled) {
      // Deactivate only after crossing the higher exit threshold
      if (altitude >= ACTIVATION_EXIT_ALTITUDE_M)
        layerState._altitudeGateEnabled = false;
    } else if (altitude <= ACTIVATION_ENTER_ALTITUDE_M) {
      // Activate when dropping below the lower enter threshold
      layerState._altitudeGateEnabled = true;
    }
    return layerState._altitudeGateEnabled;
  }

  /**
   * Automatic mode: pick at most one city — the nearest eligible system within
   * `min(loadRadiusKm, AUTO_CITY_MAX_RADIUS_KM)` — with exit slack and switch
   * hysteresis so nearby systems and edge panning never churn.
   * @param {{ lat: number, lon: number }} center - Camera center in degrees.
   * @returns {Set<string>} Set of 0 or 1 active city ids.
   */
  function computeAutoInRangeCities(center) {
    const active = new Set();
    if (!center) return active;

    // Identify the closest currently active city that still falls inside its
    // exit-slack radius, so edge panning or manual->auto demotion keeps one
    // stable system without tearing it down unnecessarily.
    let incumbent = null;
    let incumbentDist = Infinity;
    for (const cityId of layerState._activeCityIds) {
      const city = CITY_BY_ID.get(cityId);
      if (!city) continue;
      const dist = greatCircleKm(center, {
        lat: city.centerLat,
        lon: city.centerLon,
      });
      const exitRadius =
        Math.min(city.loadRadiusKm, AUTO_CITY_MAX_RADIUS_KM) +
        AUTO_CITY_EXIT_SLACK_KM;
      if (dist <= exitRadius && dist < incumbentDist) {
        incumbent = city;
        incumbentDist = dist;
      }
    }

    // Nearest eligible system within the strict enter radius.
    let nearest = null;
    let nearestDist = Infinity;
    for (const city of GBFS_CITY_REGISTRY) {
      const dist = greatCircleKm(center, {
        lat: city.centerLat,
        lon: city.centerLon,
      });
      const enterRadius = Math.min(city.loadRadiusKm, AUTO_CITY_MAX_RADIUS_KM);
      if (dist <= enterRadius && dist < nearestDist) {
        nearest = city;
        nearestDist = dist;
      }
    }

    if (incumbent) {
      if (
        nearest &&
        nearest.id !== incumbent.id &&
        nearestDist + AUTO_CITY_SWITCH_HYSTERESIS_KM < incumbentDist
      ) {
        active.add(nearest.id);
      } else {
        active.add(incumbent.id);
      }
      return active;
    }

    if (nearest) active.add(nearest.id);
    return active;
  }

  /**
   * Determine which cities are close enough to the camera to warrant loading.
   * In automatic mode, keeps at most one nearest eligible city with hysteresis;
   * in manual mode, loads every city within its configured load radius.
   * @param {{ lat: number, lon: number }} center - Camera center in degrees.
   * @returns {Set<string>} Set of city ids currently within load range.
   */

  function computeInRangeCities(center) {
    if (layerState._autoManaged) return computeAutoInRangeCities(center);

    const active = new Set();
    if (!center) return active;

    for (const city of GBFS_CITY_REGISTRY) {
      const distance = greatCircleKm(center, {
        lat: city.centerLat,
        lon: city.centerLon,
      });
      const radius = Math.max(CITY_RANGE_BASE_KM, city.loadRadiusKm);
      if (distance <= radius) active.add(city.id);
    }

    return active;
  }

  /** Drop cached station metadata for cities not currently active. */
  function pruneInactiveStationInfoCache() {
    for (const cityId of Array.from(layerState._stationInfoCache.keys())) {
      if (!layerState._activeCityIds.has(cityId)) {
        layerState._stationInfoCache.delete(cityId);
      }
    }
  }

  /**
   * Fully deactivate a single city: abort pending fetches, drop cached status
   * (and cached station metadata in automatic mode), and remove rendered points.
   * @param {string} cityId - City identifier to deactivate.
   */

  function deactivateCity(cityId) {
    governorRequestRender('bikeshare-deactivate');
    parts.ingestion.abortInFlight(layerState._inFlightInfo, cityId);
    parts.ingestion.abortInFlight(layerState._inFlightStatus, cityId);
    layerState._statusCache.delete(cityId);
    if (isAutoSession(layerState)) {
      layerState._stationInfoCache.delete(cityId);
    }
    parts.rendering.removeCityPoints(cityId);
  }

  /**
   * Show the covered cities' markers, or hide them: shown while the layer is
   * manually on and the camera is too high for stations. Never shown while
   * Smart Layers manages the layer.
   * @param {boolean} shown
   */
  function showCoverage(shown) {
    const set = layerState._coverageSet;
    const visible = Boolean(shown) && !isAutoSession(layerState);
    if (!set || set.show === visible) return;
    set.show = visible;
    governorRequestRender('bikeshare-coverage');
  }

  /** Repaint the row now: it follows the camera, the manager tick is 60 s. */
  function refreshRow() {
    layerState._panel?.invalidate();
  }

  /** Deactivate all currently active cities and clear the active set. */

  function deactivateAllCities() {
    const cityIds = Array.from(layerState._activeCityIds);
    for (const cityId of cityIds) deactivateCity(cityId);
    layerState._activeCityIds.clear();
    if (isAutoSession(layerState)) pruneInactiveStationInfoCache();
    // A failure belongs to a city in range; none are once everything is off.
    layerState._failedCityIds.clear();
    layerState._count = 0;
    // Nothing is left on the map to date.
    layerState._lastUpdate = null;
  }

  /**
   * Activate a city: fetch station info, create point primitives, fetch status,
   * and apply availability colors. Checks generation/runtime identity at each
   * async boundary to bail out if the proximity context has changed.
   * @param {string} cityId - City identifier to activate.
   * @param {number} generation - Proximity generation at time of invocation.
   */

  async function activateCity(cityId, generation) {
    if (
      !layerState._enabled ||
      layerState._unpromotedRelease ||
      !layerState._activeCityIds.has(cityId)
    )
      return;

    let runtime = null;
    try {
      const stationMap = await parts.ingestion.loadCityStationInfo(cityId);
      // Bail if context changed during fetch
      if (
        !layerState._enabled ||
        layerState._unpromotedRelease ||
        !layerState._activeCityIds.has(cityId) ||
        generation !== layerState._proximityGeneration
      )
        return;

      parts.rendering.ensureCityPoints(cityId, stationMap);
      runtime = layerState._cityRuntime.get(cityId) ?? null;

      // Apply any cached status immediately for snappier initial rendering
      const cachedStatus = layerState._statusCache.get(cityId)?.statusMap;
      if (cachedStatus) {
        parts.rendering.applyStatusToPoints(cityId, cachedStatus);
      }

      const statusMap = await parts.ingestion.loadCityStationStatus(cityId);
      if (
        !layerState._enabled ||
        layerState._unpromotedRelease ||
        !layerState._activeCityIds.has(cityId) ||
        layerState._cityRuntime.get(cityId) !== runtime
      )
        return;
      parts.rendering.applyStatusToPoints(cityId, statusMap);
      layerState._lastUpdate = Date.now();
      layerState._failedCityIds.delete(cityId);
    } catch (error) {
      if (error?.name === 'AbortError') return;
      // A rejection from superseded work must not mark (or tear down) a city
      // that a newer proximity check or re-enable now owns.
      const superseded = runtime
        ? layerState._cityRuntime.get(cityId) !== runtime
        : generation !== layerState._proximityGeneration;
      if (
        !layerState._enabled ||
        layerState._unpromotedRelease ||
        !layerState._activeCityIds.has(cityId) ||
        superseded
      )
        return;
      console.warn(`[Data:Bikeshare] ${cityId} activate error:`, error);
      layerState._failedCityIds.add(cityId);
      deactivateCity(cityId);
      layerState._activeCityIds.delete(cityId);
    } finally {
      layerState._count = layerState._stationRenderMap.size;
    }
  }

  /**
   * Core proximity check: determines which cities are in camera range at the
   * current altitude, deactivates out-of-range cities, and activates newly
   * in-range ones. Increments the generation counter to invalidate stale work.
   * @returns {Promise<void>}
   */

  async function runProximityCheck() {
    if (
      !layerState._enabled ||
      !layerState._viewer ||
      layerState._unpromotedRelease
    )
      return;

    const generation = ++layerState._proximityGeneration;
    const altitude = getCameraAltitude(layerState._viewer);
    const wasGateEnabled = layerState._altitudeGateEnabled;
    // Altitude gate: disable all cities when camera is too high
    if (!shouldActivateAtAltitude(altitude)) {
      showCoverage(true);
      deactivateAllCities();
      if (wasGateEnabled) refreshRow();
      return;
    }

    showCoverage(false);
    const center = getCameraCenterLatLon(layerState._viewer);
    if (!center) return;

    // Diff active set against newly computed in-range set
    const nextActive = computeInRangeCities(center);
    for (const cityId of layerState._activeCityIds) {
      if (!nextActive.has(cityId)) {
        deactivateCity(cityId);
      }
    }
    // A failure never outlives its city's range.
    let failureCleared = false;
    for (const cityId of layerState._failedCityIds) {
      if (!nextActive.has(cityId)) {
        layerState._failedCityIds.delete(cityId);
        failureCleared = true;
      }
    }

    const changed =
      !wasGateEnabled ||
      failureCleared ||
      nextActive.size !== layerState._activeCityIds.size ||
      [...nextActive].some((cityId) => !layerState._activeCityIds.has(cityId));
    layerState._activeCityIds = nextActive;
    if (layerState._autoManaged) pruneInactiveStationInfoCache();
    if (nextActive.size === 0) {
      layerState._count = 0;
      layerState._lastUpdate = null;
    }
    if (changed) refreshRow();

    // Activate cities not yet rendered; reconcile already-rendered cities so
    // panning, cap changes, and auto/manual mode switches take effect in place.
    const toActivate = [];
    let reconciledCountChanged = false;
    for (const cityId of layerState._activeCityIds) {
      if (!layerState._cityRuntime.has(cityId)) {
        toActivate.push(cityId);
      } else {
        const prevCount = layerState._count;
        parts.rendering.reconcileCityPoints?.(cityId);
        if (layerState._count !== prevCount) reconciledCountChanged = true;
      }
    }
    if (reconciledCountChanged && !changed) refreshRow();
    if (toActivate.length === 0) return;

    await Promise.all(
      toActivate.map((cityId) => activateCity(cityId, generation)),
    );
    // Superseded loads repaint too: a newer check may have painted the row
    // while this one was still loading, or found nothing to load itself.
    if (layerState._enabled) refreshRow();
  }

  /** Schedule a debounced proximity check after camera movement. */

  function scheduleProximityCheck() {
    clearTimeout(layerState._cameraDebounceTimer);
    layerState._cameraDebounceTimer = setTimeout(() => {
      void runProximityCheck();
    }, CAMERA_DEBOUNCE_MS);
  }

  /** Camera change event handler — triggers a debounced proximity check. */

  function onCameraChanged() {
    if (!layerState._enabled || layerState._unpromotedRelease) return;
    scheduleProximityCheck();
  }
  return {
    computeInRangeCities,
    deactivateAllCities,
    getCameraViewContext,
    runProximityCheck,
    showCoverage,
    onCameraChanged,
  };
}
