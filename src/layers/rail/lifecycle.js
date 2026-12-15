import { destroyTrack } from '../../data/contactPlayback.js';
import { RAIL_SELECTED_OVERLAY_SOURCE_ID } from './policy.js';
import { RAIL_STOP_OVERLAY_SOURCE_ID } from './stopLabels.js';
import {
  RAIL_ENABLED_FEEDS,
  railFeedNeedsSchedulePack,
} from '../../data/railFeeds.js';

/**
 * Init / enable / disable / update / destroy for one Rail layer instance.
 * Everything acquired here is released here: the icon set, the pick owner,
 * listeners (the camera's at this layer's own threshold), and the render
 * hold.
 * @param {object} context
 * @returns {object}
 */
export function createLifecycle({ state, services, parts, timetable }) {
  const { registerPickOwner, unregisterPickOwner } = services.picking;
  const { setOverlaySourceVisible, clearOverlaySource } = services.overlays;

  let visibilityDocument = null;
  let hidden = false;
  function isHidden(doc = visibilityDocument ?? globalThis.document) {
    return Boolean(
      doc && (doc.hidden === true || doc.visibilityState === 'hidden'),
    );
  }
  function onVisibilityChange() {
    if (isHidden(visibilityDocument)) {
      hidden = true;
      parts.rendering.stopPace();
    } else if (hidden) {
      hidden = false;
      parts.rendering.syncRenderHold();
    }
  }
  function bindVisibility() {
    if (visibilityDocument || typeof document === 'undefined') return;
    visibilityDocument = document;
    hidden = isHidden(visibilityDocument);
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

  function dropAllTrains() {
    for (const entry of state._trains.values()) {
      parts.rendering.cancelWake(entry);
      destroyTrack(entry.track);
      entry.placement?.forget(entry.key);
    }
    state._trains.clear();
    state._moving.clear();
    parts.rendering.clearMarkers();
  }

  const methods = {
    id: 'rail',
    name: 'Rail',
    icon: '🚆',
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

    /** Create the train icon set. Called once at bootstrap. */
    init(viewer, { panel = null } = {}) {
      state._viewer = viewer;
      state._panel = panel;
      parts.rendering.createMarkers(viewer);
      state._enabled = false;
      setOverlaySourceVisible(RAIL_SELECTED_OVERLAY_SOURCE_ID, false);
      setOverlaySourceVisible(RAIL_STOP_OVERLAY_SOURCE_ID, false);
      // A feed that needs its schedule pack runs only once the server's
      // catalog lists it (its pack is built); the catalog's own count is
      // logged when it arrives (viewport.js).
      const packless = RAIL_ENABLED_FEEDS.filter(
        (feed) => !railFeedNeedsSchedulePack(feed),
      ).length;
      console.log(
        `[Data:Rail] Initialized: ${RAIL_ENABLED_FEEDS.length} train feeds registered, ${packless} need no schedule pack`,
      );
    },

    /** Show trains, watch the camera, and poll every feed in range. */
    enable(viewer) {
      state._enabled = true;
      bindVisibility();
      state._generation += 1;
      state._error = null;
      parts.rendering.showMarkers(true);
      setOverlaySourceVisible(RAIL_SELECTED_OVERLAY_SOURCE_ID, true);
      setOverlaySourceVisible(RAIL_STOP_OVERLAY_SOURCE_ID, true);
      parts.selection.installClickHandler(viewer);
      registerPickOwner(
        'rail',
        (pickedId) =>
          state._trains.has(pickedId) ||
          state._coverage?.feedOf(pickedId) != null,
      );
      // Skip when already listening; watchCamera attaches only when the viewer
      // has a camera, so a later enable retries.
      if (!state._cameraChangedOff) parts.viewport.watchCamera(viewer);
      parts.rendering.startFrames(viewer);
      state._networkFade = -1;
      parts.rendering.startModels();
      parts.viewport.loadCatalog();
      parts.viewport.runProximityCheck();
    },

    /** Hide everything, stop polling, drop all trains. */
    disable(viewer) {
      state._enabled = false;
      unbindVisibility();
      state._generation += 1;
      clearTimeout(state._cameraDebounceTimer);
      state._cameraDebounceTimer = null;
      parts.selection.clearSelection();
      setOverlaySourceVisible(RAIL_SELECTED_OVERLAY_SOURCE_ID, false);
      setOverlaySourceVisible(RAIL_STOP_OVERLAY_SOURCE_ID, false);
      parts.selection.removeClickHandler();
      unregisterPickOwner('rail');
      // Unconditional: whatever watching started, none of it outlives this.
      parts.viewport.unwatchCamera();
      parts.rendering.stopFrames();
      parts.viewport.cancelCatalog();
      timetable.stop();
      parts.ingestion.abortAllInFlight();
      state._activeFeeds.clear();
      state._heldFeedId = null;
      state._cockpitSubjectKey = null;
      state._cockpitLostFeedId = null;
      state._feedStatus.clear();
      dropAllTrains();
      parts.rendering.stopModels();
      // Floor cells and track samples queued for trains now gone.
      parts.rendering.reset();
      parts.routes.hideAll();
      parts.rendering.showMarkers(false);
      state._coverage?.show(false);
      state._altitudeGateOpen = false;
      parts.rendering.stopPace();
    },

    /** Set or clear constrained-device train volume cap (null = desktop default). */
    setVolumeCap(cap) {
      const prevCap = parts.ingestion.effectiveTrainCap();
      state._volumeCap = cap && typeof cap === 'object' ? cap : null;
      const nextCap = parts.ingestion.effectiveTrainCap();
      if (nextCap === prevCap) return;
      if (nextCap < prevCap) {
        parts.ingestion.reconcileVolumeCap();
      } else {
        state._capWarned = false;
        if (state._enabled && state._activeFeeds.size > 0) {
          void methods.update();
        }
      }
    },

    /** Confirm rail caches are released while disabled (`disable()` drops all trains and models). */
    releaseMemory() {
      if (state._enabled) return false;
      parts.routes.releaseIdleFeeds?.(Infinity);
      return true;
    },

    /** Manager tick (every RAIL_POLL_MS): sweep, then re-poll active feeds. */
    async update() {
      if (!state._enabled) return;
      parts.ingestion.sweepAgedTrains(Date.now());
      parts.routes.releaseIdleFeeds(Date.now());
      const generation = state._generation;
      await Promise.all(
        [...state._activeFeeds.values()].map((feed) =>
          parts.ingestion.pollFeed(feed, generation),
        ),
      );
    },

    /** Tear down the icon set and release every shared registration. */
    destroy(viewer) {
      this.disable(viewer);
      parts.rendering.stopModels(true);
      parts.routes.destroy();
      parts.rendering.destroyMarkers();
      clearOverlaySource(RAIL_SELECTED_OVERLAY_SOURCE_ID);
      state._panel = null;
      state._viewer = null;
    },
  };

  return { methods };
}
