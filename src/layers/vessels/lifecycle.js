import { createAircraftOverlapThinner } from '../../data/aircraftThinning.js';
import { VESSEL_OVERLAY_SOURCE_ID } from '../../data/vesselLabels.js';
import {
  clearSpotlightLayerCount,
  subscribeSpotlight,
} from '../../data/spotlight.js';
import { msg, t } from '../../i18n/index.js';
import { findCamera } from '../../render/rendererOf.js';
import { AIS_FIRST_CONNECT_GRACE_MS, AIS_HEALTHY_STATUSES } from './policy.js';

export function createLifecycle({ vesselState, services, parts: components }) {
  const { state } = vesselState;
  const { releaseContinuousRender } = services.render;
  const { ensureGeoidReady } = services.geoid;
  const { registerPickOwner, unregisterPickOwner } = services.picking;

  function clearFirstConnectTimer() {
    if (state.feed.firstConnectTimer === null) return;
    vesselState._aisRuntime.clearTimeout(state.feed.firstConnectTimer);
    state.feed.firstConnectTimer = null;
  }

  function invalidateAisSession() {
    clearFirstConnectTimer();
    state.feed.sessionId = ++vesselState._aisSessionSequence;
    state.feed.firstConnectPhase = 'idle';
    state.feed.firstConnectStartedAt = null;
    state.feed.firstConnectDeadline = null;
  }

  function beginAisSession() {
    clearFirstConnectTimer();
    const sessionId = ++vesselState._aisSessionSequence;
    const startedAt = vesselState._aisRuntime.now();
    state.feed.sessionId = sessionId;
    state.feed.firstConnectPhase = 'loading';
    state.feed.firstConnectStartedAt = startedAt;
    state.feed.firstConnectDeadline = startedAt + AIS_FIRST_CONNECT_GRACE_MS;
    state.feed.error = null;
    state.feed.loadingLabel = t('awaiting first AIS position…');
    scheduleFirstConnectExpiry(sessionId, AIS_FIRST_CONNECT_GRACE_MS);
  }

  function scheduleFirstConnectExpiry(sessionId, delayMs) {
    state.feed.firstConnectTimer = vesselState._aisRuntime.setTimeout(() => {
      if (
        !state.feed.enabled ||
        state.feed.sessionId !== sessionId ||
        state.feed.firstConnectPhase !== 'loading'
      )
        return;
      const remainingMs =
        state.feed.firstConnectDeadline - vesselState._aisRuntime.now();
      if (remainingMs > 0) {
        scheduleFirstConnectExpiry(sessionId, remainingMs);
        return;
      }
      state.feed.firstConnectTimer = null;
      state.feed.firstConnectPhase = 'unavailable';
      state.feed.loadingLabel = '';
      state.feed.error = state.feed.lastMessageAt
        ? t('awaiting usable AIS positions…')
        : t('awaiting first AIS message…');
      state.feed.stale = state.feed.count > 0;
    }, delayMs);
  }

  function settleFirstConnectPhase(phase) {
    clearFirstConnectTimer();
    state.feed.firstConnectPhase = phase;
    state.feed.loadingLabel = '';
  }

  function isGraceEligibleTransport(status) {
    return AIS_HEALTHY_STATUSES.has(status) || status === 'connecting';
  }

  function isDefinitiveTransportFailure(status) {
    return Boolean(status) && !isGraceEligibleTransport(status);
  }

  function markAisUnavailable(reason) {
    settleFirstConnectPhase('unavailable');
    state.feed.error = reason || msg('AIS live load failed');
    state.feed.stale = state.feed.count > 0;
  }

  function resetState() {
    components.rendering.resetRecordVisuals();
    components.rendering.forgetStationGround();
    state.feed.abort?.abort();
    state.trailAbort?.abort();
    state.trailAbort = null;
    clearFirstConnectTimer();
    state.viewer = null;
    state.feed.enabled = false;
    state.feed.loading = false;
    state.feed.loaded = false;
    state.feed.stale = false;
    state.feed.partial = false;
    state.feed.error = null;
    state.feed.loadingLabel = '';
    state.feed.lastUpdate = null;
    state.feed.loadedCountArea = undefined;
    state.feed.count = 0;
    vesselState.categoryCounts = new Map();
    state.feed.newestPositionAt = null;
    state.feed.transportStatus = null;
    state.feed.nextAttemptAt = null;
    state.feed.lastMessageAt = null;
    state.feed.rawRowCount = 0;
    state.feed.acceptedRowCount = 0;
    state.feed.sessionId = ++vesselState._aisSessionSequence;
    state.feed.firstConnectPhase = 'idle';
    state.feed.firstConnectStartedAt = null;
    state.feed.firstConnectDeadline = null;
    state.feed.firstConnectTimer = null;
    state.feed.abort = null;
    state.feed.lastArea = null;
    state.feed.appliedArea = undefined;
    state.feed.appliedAtMs = null;
    state.icons = null;
    if (services.placement)
      for (const id of state.records.byId.keys()) services.placement.forget(id);
    state.records.reset();
    state.clickSubscription = null;
    state.keyTarget = null;
    state.keydownHandler = null;
    state.trackedEntityRemover = null;
    // Its frame pass let go of, not only forgotten: the next enable installs
    // another, and two would run.
    state.preRenderRemover?.();
    state.preRenderRemover = null;
    components.rendering.cancelTrailingVisibilityPass();
    state.lastVisibilityUpdate = 0;
    state.lastFocusUpdate = 0;
    state.activeFocusCount = 0;
    state.focusTransitioning = false;
    state.activeLabelCount = 0;
    state.selectedRecord = null;
    state.trail = null;
    state.trailHeadOff?.();
    state.trailHeadOff = null;
    state.trailPositions = [];
    state.trailTimes = [];
    state.trailBodyCount = -1;
    state.trailId = null;
  }
  const methods = {
    /** Configure the source before initialization; an active layer keeps its owner. */
    setSource(source) {
      if (state.viewer)
        throw new Error('Configure the source before layer initialization');
      if (typeof source?.getSnapshot !== 'function')
        throw new TypeError('A snapshot source is required');
      vesselState._source = source;
      this.source = source.label || this.source;
    },

    init(viewer, { panel = null } = {}) {
      if (typeof vesselState._source?.getSnapshot !== 'function')
        throw new TypeError('A snapshot source is required');
      state.viewer = viewer;
      vesselState._panel = panel;
      components.rendering.ensureCollections(viewer);
      vesselState._vesselOverlayHost.setVisible(
        VESSEL_OVERLAY_SOURCE_ID,
        false,
      );
      components.selection.installInteraction(viewer);
      components.rendering.installRuntime(viewer);
    },

    enable(viewer) {
      const wasEnabled = state.feed.enabled;
      state.feed.enabled = true;
      if (!wasEnabled) beginAisSession();
      const activeViewer = viewer || state.viewer;
      components.rendering.ensureCollections(activeViewer);
      components.selection.installInteraction(activeViewer);
      // Its frame pass again (let go of while it was off).
      components.rendering.installRuntime(activeViewer);
      components.rendering.setVisible(true);
      // Height-datum fix: warm the geoid grid once per layer-enable, never
      // blocking a poll. The first refresh may land pre-resolve (N = 0), and
      // the next is up to 60 s out — so re-floor in place on resolve. A load
      // failure leaves N = 0 forever, which is safe: sprites are depth-test-
      // free, so vessels stay visible either way.
      if (!vesselState._geoidReady) {
        const sessionId = state.feed.sessionId;
        ensureGeoidReady()
          .then(() => {
            if (!state.feed.enabled || state.feed.sessionId !== sessionId)
              return;
            vesselState._geoidReady = true;
            components.tracking.refloorVesselRecords();
          })
          .catch(() => {
            /* grid failed to load — anchors stay at ellipsoid 0 */
          });
      }
      // Pick ownership: a vessel icon's pick id is its row id, the record's id.
      registerPickOwner('ais-live-vessels', (pickedId) =>
        state.records.byId.has(pickedId),
      );
      // Vessels are asked for by view, so ask again when the view moves away.
      removeViewListener();
      const camera = findCamera(activeViewer);
      if (camera)
        state.feed.removeViewListener = camera.on('moveEnd', () => {
          components.ingestion.refreshIfMoved(activeViewer);
          components.rendering.updateVisibility(true);
        });
      // Vessels are drawn on the surface the globe shows: at 0 on a flat one.
      components.tracking.watchSurface(activeViewer);
      if (!vesselState._spotlightUnsub) {
        vesselState._spotlightUnsub = subscribeSpotlight(() => {
          if (state.feed.enabled) components.rendering.updateVisibility(true);
        });
      }
      // A focus target that appears, changes or clears wakes a settled
      // layer's focus pass. A host's own rendering may have no such pass.
      if (!vesselState._focusTargetUnsub) {
        vesselState._focusTargetUnsub =
          services.focus?.onFocusTargetChange?.(() => {
            components.rendering.wakeFocusPass?.();
          }) ?? null;
      }
      vesselState.timeline?.start();
      return components.ingestion.loadLivePositions(activeViewer);
    },

    disable() {
      vesselState.timeline?.stop();
      removeViewListener();
      components.tracking.unwatchSurface();
      if (vesselState._spotlightUnsub) {
        vesselState._spotlightUnsub();
        vesselState._spotlightUnsub = null;
      }
      if (vesselState._focusTargetUnsub) {
        vesselState._focusTargetUnsub();
        vesselState._focusTargetUnsub = null;
      }
      clearSpotlightLayerCount('ais-live-vessels');
      vesselState._thinner.begin(0);
      vesselState._thinner.clear();
      vesselState._thinHigh = false;
      state.feed.enabled = false;
      state.focusTransitioning = false;
      // Off, detection never asks for the vessels: the objects made for it
      // and the last list handed it go now, not with the layer.
      components.queries?.forgetDetection?.();
      components.rendering.forgetStationGround();
      invalidateAisSession();
      releaseContinuousRender('ais-vessels');
      components.rendering.cancelTrailingVisibilityPass();
      components.rendering.cancelPlacementFrame();
      // No frame pass while off, as the aircraft layers stop theirs: it is
      // made again by the next enable.
      state.preRenderRemover?.();
      state.preRenderRemover = null;
      unregisterPickOwner('ais-live-vessels');
      components.rendering.setVisible(false);
      vesselState._vesselOverlayHost.clearSource(VESSEL_OVERLAY_SOURCE_ID);
      components.selection.clearVesselInspection();
      components.tracking.destroySelectedVesselTrail();
      components.selection.removeVesselInteraction();
      if (state.feed.abort) {
        state.feed.abort.abort();
        state.feed.abort = null;
      }
      state.feed.loading = false;
      state.feed.loadingLabel = '';
    },

    /**
     * Reclaim cached vessel records, GPU icon collections, and 3D fleet models
     * while the layer is disabled (invoked by Smart Layers on constrained
     * retirement). Preserves `state.viewer` and runtime listeners so the next
     * `enable()` re-hydrates cleanly.
     */
    releaseMemory() {
      if (state.feed.enabled) return false;
      components.rendering.resetRecordVisuals();
      components.rendering.disposeCollections();
      components.rendering.destroyModels();
      vesselState._thinner.clear();
      vesselState._thinner = createAircraftOverlapThinner();
      vesselState._thinningHashes.clear();
      if (services.placement) {
        for (const id of state.records.byId.keys())
          services.placement.forget(id);
      }
      state.records.reset();
      vesselState.categoryCounts = new Map();
      state.feed.loaded = false;
      state.feed.count = 0;
      state.feed.rawRowCount = 0;
      state.feed.acceptedRowCount = 0;
      state.feed.lastUpdate = null;
      state.feed.loadedCountArea = undefined;
      state.feed.lastArea = null;
      state.feed.appliedArea = undefined;
      state.feed.appliedAtMs = null;
      state.icons = null;
      return true;
    },

    destroy(viewer) {
      vesselState.timeline?.stop();
      removeViewListener();
      components.tracking.unwatchSurface();
      if (vesselState._spotlightUnsub) {
        vesselState._spotlightUnsub();
        vesselState._spotlightUnsub = null;
      }
      if (vesselState._focusTargetUnsub) {
        vesselState._focusTargetUnsub();
        vesselState._focusTargetUnsub = null;
      }
      clearSpotlightLayerCount('ais-live-vessels');
      vesselState._thinner.begin(0);
      vesselState._thinner.clear();
      vesselState._thinHigh = false;
      vesselState._thinningHashes.clear();
      const activeViewer = viewer || state.viewer;
      invalidateAisSession();
      releaseContinuousRender('ais-vessels');
      components.rendering.cancelTrailingVisibilityPass();
      components.rendering.cancelPlacementFrame();
      if (state.feed.abort) state.feed.abort.abort();
      unregisterPickOwner('ais-live-vessels');
      components.selection.clearVesselInspection();
      components.tracking.destroySelectedVesselTrail();
      components.rendering.disposeCollections();
      vesselState._vesselOverlayHost.clearSource(VESSEL_OVERLAY_SOURCE_ID);
      vesselState._vesselOverlayHost.setVisible(
        VESSEL_OVERLAY_SOURCE_ID,
        false,
      );
      components.selection.removeVesselInteraction();
      if (state.preRenderRemover) {
        state.preRenderRemover();
      }
      components.rendering.destroyModels();
      vesselState._panel = null;
      resetState();
    },
  };

  function removeViewListener() {
    const remove = state.feed.removeViewListener;
    state.feed.removeViewListener = null;
    if (typeof remove === 'function') remove();
  }

  return {
    clearFirstConnectTimer,
    beginAisSession,
    settleFirstConnectPhase,
    isGraceEligibleTransport,
    isDefinitiveTransportFailure,
    markAisUnavailable,
    resetState,
    methods,
  };
}
