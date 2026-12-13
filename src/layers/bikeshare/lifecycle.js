import { GBFS_CITY_REGISTRY } from './registry.js';
import {
  BIKESHARE_SELECTED_OVERLAY_SOURCE_ID,
  CAMERA_CHANGED_THRESHOLD,
} from './policy.js';
import { cameraOf } from '../../render/rendererOf.js';

export function createLifecycle({ state: layerState, services, parts }) {
  const { registerPickOwner, unregisterPickOwner } = services.picking;
  const { setOverlaySourceVisible } = services.overlays;

  /** Stop listening to the camera, if the layer is. */
  function detachCamera() {
    layerState._cameraChangedOff?.();
    layerState._cameraChangedOff = null;
  }

  const methods = {
    /**
     * The shell's services: `runNavigation(navigate)` runs a covered city's
     * flight as an explicit camera action, as the other camera controls are.
     * @param {{ runNavigation?: Function }|null} shellServices
     */
    attachShellServices(shellServices) {
      layerState._runNavigation =
        typeof shellServices?.runNavigation === 'function'
          ? shellServices.runNavigation
          : null;
    },

    /**
     * Initialize the bikeshare layer. Makes the station draw sets on the
     * viewer's renderer (`drawOf`) and installs the click handler. Called
     * once during app bootstrap. Given a Cesium viewer with no renderer
     * bound, the caller loads the package's `./render/cesium/unbound` export
     * first.
     * @param {object} viewer - The viewer the layer draws on.
     */
    init(viewer, { panel = null } = {}) {
      parts.rendering.attachSets(viewer);
      layerState._viewer = viewer;
      layerState._panel = panel;

      setOverlaySourceVisible(BIKESHARE_SELECTED_OVERLAY_SOURCE_ID, false);

      parts.selection._installClickHandler(viewer);

      console.log(
        `[Data:Bikeshare] Initialized with ${GBFS_CITY_REGISTRY.length} cities`,
      );
    },

    /**
     * Enable the bikeshare layer. Shows points, attaches the camera listener,
     * and triggers an initial proximity check.
     * @param {object} viewer - The viewer the layer draws on.
     */
    enable(viewer) {
      layerState._enabled = true;
      layerState._unpromotedRelease = false;
      layerState._failedCityIds.clear();
      layerState._stationSet.show = true;
      setOverlaySourceVisible(BIKESHARE_SELECTED_OVERLAY_SOURCE_ID, true);
      parts.selection._installClickHandler(viewer);
      // Pick ownership: station point ids are string render-map keys.
      registerPickOwner(
        'bikeshare',
        (pickedId) =>
          layerState._stationRenderMap.has(pickedId) ||
          (layerState._coverageSet?.show === true &&
            parts.selection.coverageCityOf(pickedId) !== null),
      );

      if (!layerState._cameraChangedOff) {
        // Its own threshold: the camera measures it for this listener alone.
        layerState._cameraChangedOff = cameraOf(viewer).on(
          'changed',
          parts.viewport.onCameraChanged,
          { threshold: CAMERA_CHANGED_THRESHOLD },
        );
      }

      // Kept so a caller can wait for the cities this enable loads.
      layerState._enabling = parts.viewport.runProximityCheck();
    },

    /**
     * Disable the bikeshare layer. Hides points, removes event listeners,
     * aborts all pending fetches, and tears down all city data.
     */
    disable() {
      layerState._enabled = false;
      layerState._proximityGeneration++;
      layerState._altitudeGateEnabled = false;
      clearTimeout(layerState._cameraDebounceTimer);
      layerState._cameraDebounceTimer = null;
      parts.selection._clearSelection();
      setOverlaySourceVisible(BIKESHARE_SELECTED_OVERLAY_SOURCE_ID, false);

      layerState._clickSubscription?.();
      layerState._clickSubscription = null;
      document.removeEventListener('keydown', parts.selection._onKeyDown);
      unregisterPickOwner('bikeshare');

      detachCamera();

      parts.ingestion.abortAllInFlight();
      parts.viewport.deactivateAllCities();
      layerState._unpromotedRelease = false;
      layerState._cityRuntime.clear();
      layerState._statusCache.clear();
      if (layerState._stationSet) layerState._stationSet.show = false;
      parts.viewport.showCoverage(false);
      layerState._count = 0;
      layerState._loadingOps = 0;
    },

    hasRetainedAutoPresentation() {
      return layerState._unpromotedRelease;
    },

    /**
     * Set whether Smart Layers owns the bikeshare layer. Idempotent; safe to
     * call before `enable()` and on every ownership change. While auto-managed,
     * the layer never shows worldwide coverage markers, keeps only the nearest
     * eligible city with hysteresis, caps drawn/retained stations, and uses a
     * compact high-contrast presentation. Passing `{ promote: true }` when
     * releasing auto ownership immediately promotes an enabled layer to full
     * manual behavior.
     * @param {boolean} flag
     * @param {{ promote?: boolean }} [options]
     */
    setAutoManaged(flag, { promote = false } = {}) {
      const next = flag === true;
      const promotingRetiring =
        !next && promote && layerState._unpromotedRelease;
      if (next === layerState._autoManaged && !promotingRetiring) return;
      layerState._autoManaged = next;
      if (!layerState._enabled) {
        layerState._unpromotedRelease = false;
        if (next) layerState._stationInfoCache.clear();
        return;
      }

      if (next) {
        layerState._unpromotedRelease = false;
        parts.viewport.showCoverage(false);
        layerState._enabling = parts.viewport.runProximityCheck();
        return;
      }

      if (!promote) {
        layerState._unpromotedRelease = true;
        clearTimeout(layerState._cameraDebounceTimer);
        layerState._cameraDebounceTimer = null;
        return;
      }
      layerState._unpromotedRelease = false;
      layerState._limitWarned = false;
      layerState._enabling = parts.viewport.runProximityCheck();
    },

    /**
     * Set or clear a constrained-device station volume cap (`null` restores
     * the default cap for the active mode). Reconciles loaded stations
     * immediately without redundant network fetches.
     * @param {{ maxStations?: number }|null} cap
     */
    setVolumeCap(cap) {
      const prevCap = parts.rendering.effectiveStationCap();
      layerState._volumeCap =
        cap && typeof cap === 'object' ? { ...cap } : null;
      if (layerState._unpromotedRelease) return;
      const nextCap = parts.rendering.effectiveStationCap();
      if (nextCap === prevCap) return;
      if (nextCap > prevCap) layerState._limitWarned = false;
      if (layerState._enabled && layerState._cityRuntime.size > 0) {
        parts.rendering.reconcileActiveCities();
        layerState._panel?.invalidate();
      }
    },

    /**
     * Release cached city station and status maps while disabled so
     * constrained-device retirement reclaims memory cleanly.
     * @returns {boolean}
     */
    releaseMemory() {
      if (layerState._enabled) return false;
      layerState._stationInfoCache.clear();
      layerState._statusCache.clear();
      return true;
    },

    /** Permanently release draw sets, handlers, and the selected host source. */
    destroy() {
      if (layerState._enabled) this.disable();
      else {
        parts.selection._clearSelection();
        setOverlaySourceVisible(BIKESHARE_SELECTED_OVERLAY_SOURCE_ID, false);
        layerState._clickSubscription?.();
        layerState._clickSubscription = null;
        document.removeEventListener('keydown', parts.selection._onKeyDown);
        unregisterPickOwner('bikeshare');
      }
      detachCamera();
      parts.ingestion.abortAllInFlight();
      parts.rendering.detachSets();
      layerState._unpromotedRelease = false;
      layerState._panel = null;
      layerState._viewer = null;
    },
  };

  return { methods };
}
