import { destroyTrack } from '../../data/contactPlayback.js';
import { TRANSIT_SELECTED_OVERLAY_SOURCE_ID } from './policy.js';
import { TRANSIT_ENABLED_FEEDS } from '../../data/transitFeeds.js';

/**
 * Init / enable / disable / update / destroy for one Transit layer instance.
 * Everything acquired here is released here — primitives, listeners, the
 * pick owner, the render hold, and the camera listener.
 * @param {object} context
 * @returns {object}
 */
export function createLifecycle({ state, services, parts }) {
  const { registerPickOwner, unregisterPickOwner } = services.picking;
  const { releaseContinuousRender } = services.render;

  /**
   * Follow the active post-FX style so the sprites can be restyled for it.
   * The map style arrives on `gev:style-change`; a cockpit vision override
   * (NVG/thermal inside the cockpit view, which sets no map style) arrives on
   * `gev:vision-change` with the effective style and wins while it lasts.
   * Bound once per instance and removed on destroy. Read the document's
   * current style first: a persisted style restores before layers register.
   */
  function bindStyleEvents() {
    if (typeof window === 'undefined') return;
    if (state._styleListeners.length > 0) return;
    parts.rendering.setStylePreset(
      document?.documentElement?.dataset?.gevStyle || 'normal',
    );
    const onStyle = (event) => {
      if (state._cockpitVision) return;
      parts.rendering.setStylePreset(event?.detail?.style);
    };
    const onVision = (event) => {
      state._cockpitVision = event?.detail?.cockpit === true;
      parts.rendering.setStylePreset(event?.detail?.style);
    };
    window.addEventListener('gev:style-change', onStyle);
    window.addEventListener('gev:vision-change', onVision);
    state._styleListeners.push(
      ['gev:style-change', onStyle],
      ['gev:vision-change', onVision],
    );
  }

  function unbindStyleEvents() {
    if (typeof window === 'undefined') return;
    for (const [name, listener] of state._styleListeners) {
      window.removeEventListener(name, listener);
    }
    state._styleListeners.length = 0;
    state._cockpitVision = false;
  }

  let visibilityDocument = null,
    hidden = false;
  function onVisibilityChange() {
    if (visibilityDocument.visibilityState === 'hidden') {
      hidden = true;
      parts.activity?.suspend();
    } else if (hidden) {
      hidden = false;
      parts.viewport.runProximityCheck();
      if (!parts.activity?.active) parts.rendering.resumePlayback();
    }
  }
  function bindVisibility() {
    if (visibilityDocument || typeof document === 'undefined') return;
    visibilityDocument = document;
    hidden = document.visibilityState === 'hidden';
    visibilityDocument.addEventListener('visibilitychange', onVisibilityChange);
  }
  function unbindVisibility() {
    visibilityDocument?.removeEventListener(
      'visibilitychange',
      onVisibilityChange,
    );
    visibilityDocument = null;
    hidden = false;
  }

  // No model assets, frame listener or marker maintenance timer while
  // a single viewport summary answers the whole view.
  function vehicleWork(enabled) {
    if (enabled === (state._maintenanceTimer != null)) return;
    if (!enabled) {
      clearInterval(state._maintenanceTimer);
      state._maintenanceTimer = null;
      parts.rendering.stopFrames();
      state._detectCache = null;
      state._detectBuiltAt = -Infinity;
      clearTimeout(state._visibilityTimer);
      state._visibilityTimer = null;
      parts.rendering.stopModels();
      parts.height.clear();
      return;
    }
    state._maintenanceTimer = setInterval(
      parts.rendering.maintainPresentation,
      250,
    );
    parts.rendering.startFrames(state._viewer);
    parts.rendering.startModels();
  }

  const methods = {
    id: 'transit',
    name: 'Transit',
    icon: '🚌',
    source: 'GTFS-RT',

    /**
     * The shell's services: `runNavigation(navigate)` runs a covered feed's
     * flight as an explicit camera action, as the other camera controls are.
     * @param {{ runNavigation?: Function }|null} shellServices
     */
    attachShellServices(shellServices) {
      state._runNavigation =
        typeof shellServices?.runNavigation === 'function'
          ? shellServices.runNavigation
          : null;
    },

    /**
     * Create the point collection. Called once at bootstrap.
     * @param {object} viewer
     */
    init(viewer, { panel = null } = {}) {
      state._viewer = viewer;
      state._panel = panel;
      parts.rendering.createMarkers(viewer);
      state._overlayHost.setVisible(TRANSIT_SELECTED_OVERLAY_SOURCE_ID, false);
      bindStyleEvents();
      console.log(
        `[Data:Transit] Initialized with ${TRANSIT_ENABLED_FEEDS.length} GTFS-RT feeds`,
      );
    },

    /**
     * Show vehicles, watch the camera, and poll every feed in range.
     * @param {object} viewer
     */
    enable(viewer) {
      state._enabled = true;
      bindVisibility();
      parts.activity?.enable();
      state._generation += 1;
      state._error = null;
      parts.rendering.showMarkers();
      state._overlayHost.setVisible(TRANSIT_SELECTED_OVERLAY_SOURCE_ID, true);
      parts.selection.installClickHandler(viewer);
      registerPickOwner(
        'transit',
        (pickedId) =>
          state._vehicles.has(pickedId) ||
          state._coverage?.feedOf(pickedId) != null,
      );
      // Skip when already listening; watchCamera attaches only when the viewer
      // has a camera, so a later enable retries.
      if (!state._cameraChangedOff)
        parts.rendering.watchCamera(viewer, parts.viewport.onCameraChanged);
      if (!parts.activity) vehicleWork(true);
      parts.viewport.runProximityCheck();
    },

    /**
     * Hide everything, stop polling, drop all vehicles.
     * @param {object} viewer
     */
    disable(viewer) {
      state._enabled = false;
      unbindVisibility();
      parts.activity?.disable();
      parts.testing._stopTransitProbeForTest();
      state._qaFixtureFloors?.clear();
      state._generation += 1;
      clearInterval(state._maintenanceTimer);
      state._maintenanceTimer = null;
      clearTimeout(state._visibilityTimer);
      state._visibilityTimer = null;
      state._detectCache = null;
      state._detectBuiltAt = -Infinity;
      state._visible.clear();
      clearTimeout(state._cameraDebounceTimer);
      state._cameraDebounceTimer = null;
      // A hold ends with the layer (cockpitSubject.js).
      state._cockpitSubjectKey = null;
      parts.selection.clearSelection();
      state._overlayHost.setVisible(TRANSIT_SELECTED_OVERLAY_SOURCE_ID, false);
      parts.selection.removeClickHandler();
      unregisterPickOwner('transit');
      // Unconditional: whatever watching started, none of it outlives this.
      parts.rendering.unwatchCamera();
      parts.rendering.stopFrames();
      parts.viewport.cancelRerank();
      parts.viewport.cancelCatalog();
      parts.ingestion.abortAllInFlight();
      state._activeFeeds.clear();
      state._feedStatus.clear();
      for (const entry of state._vehicles.values()) {
        entry.detectContact = null;
        parts.rendering.cancelWake(entry);
        destroyTrack(entry.track);
        entry.placement?.forget(entry.key);
      }
      state._vehicles.clear();
      parts.rendering.stopModels();
      parts.height.clear();
      parts.rendering.clearMarkers();
      state._coverage?.show(false);
      state._altitudeGateOpen = false;
      state._moving.clear();
      state._heightDirty.clear();
      state._rotationPose = null;
      state._rotationDirty = false;
      if (state._renderHeld) {
        releaseContinuousRender('transit');
        state._renderHeld = false;
      }
    },

    /** Set or clear constrained-device vehicle volume cap (null = desktop default). */
    setVolumeCap(cap) {
      if (!cap && parts.activity?.released) return;
      const prevCap = parts.ingestion.effectiveVehicleCap();
      const previous = state._volumeCap;
      state._volumeCap = cap && typeof cap === 'object' ? cap : null;
      parts.height.trimTerrainCache();
      if (
        state._enabled &&
        parts.activity &&
        Boolean(previous?.summaryOnly) !==
          Boolean(state._volumeCap?.summaryOnly)
      ) {
        parts.viewport.runProximityCheck();
        if (state._volumeCap?.summaryOnly) parts.ingestion.reconcileVolumeCap();
        return;
      }
      const nextCap = parts.ingestion.effectiveVehicleCap();
      if (
        nextCap !== prevCap ||
        previous?.compact !== state._volumeCap?.compact
      )
        parts.activity?.restyle();
      if (nextCap === prevCap) return;
      if (nextCap < prevCap) {
        parts.ingestion.reconcileVolumeCap();
      } else {
        state._limitWarned = false;
        if (
          state._enabled &&
          state._activeFeeds.size > 0 &&
          !state._volumeCap
        ) {
          void methods.update();
        }
      }
    },

    /** Confirm transit caches are released while disabled (`disable()` drops all vehicles and markers). */
    releaseMemory() {
      if (state._enabled) return false;
      return true;
    },

    /**
     * Manager tick (every TRANSIT_POLL_MS): re-poll every active feed, and
     * sweep aged vehicles even when nothing is active, so a layer left over a
     * quiet region does not keep an old fleet on screen.
     * @returns {Promise<void>}
     */
    async update(_viewer, options) {
      if (!state._enabled) return;
      if (state._volumeCap?.summaryOnly && !parts.activity?.active) {
        // Release the last protected feed even if the camera stayed put.
        parts.viewport.runProximityCheck();
        parts.ingestion.reconcileVolumeCap();
      }
      if (parts.activity?.active) {
        await parts.activity.update(options);
        return;
      }
      parts.ingestion.sweepAgedVehicles(Date.now());
      if (state._activeFeeds.size === 0) return;
      // Proximity already started the first poll. An attributed count
      // is a usable arrival until that poll produces a visible vehicle.
      // Another movement must not cancel the admission in the meantime.
      if (state._inFlight.size && parts.activity?.handingOff()) return;
      const generation = state._generation;
      await Promise.all(
        [...state._activeFeeds.values()].map((feed) =>
          parts.ingestion.pollFeed(feed, generation),
        ),
      );
    },

    /**
     * Tear down the collection entirely and release every shared registration.
     * @param {object} viewer
     */
    destroy(viewer) {
      // Marked before disable() so cancelCatalog() tears down any
      // prepareCoverage() metadata request too.
      state._destroyed = true;
      this.disable(viewer);
      parts.rendering.stopModels(true);
      parts.rendering.destroyMarkers(viewer);
      state._overlayHost.clearSource(TRANSIT_SELECTED_OVERLAY_SOURCE_ID);
      parts.height.clear();
      unbindStyleEvents();
      state._panel = null;
      state._viewer = null;
    },
  };

  return { methods, vehicleWork };
}
