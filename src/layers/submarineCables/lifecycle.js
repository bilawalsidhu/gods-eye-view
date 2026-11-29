import { cameraOf, findFrame, frameOf } from '../../render/rendererOf.js';
import {
  cableClassificationTypeForScene,
  cableClassificationTypeForStack,
} from './surface.js';
import { cableAnalystRecords } from './records.js';

export function createLifecycle({ state, parts, source, mapStackEventTarget }) {
  return {
    id: 'telegeography-submarine-cables',
    name: 'Submarine Cables',
    icon: '≋',
    source: source.label,
    updateInterval: 0,
    statsRefreshInterval: 500,

    init(viewer) {
      state._viewer = viewer;
      state._clampTo = cableClassificationTypeForScene(viewer);
      parts.rendering.attach(viewer);
      if (!state._mapStackListener && mapStackEventTarget?.addEventListener) {
        state._mapStackListener = (event) => {
          parts.rendering.applyCableClassification(
            event?.detail?.activeId
              ? cableClassificationTypeForStack(event.detail.activeId)
              : cableClassificationTypeForScene(state._viewer),
          );
        };
        mapStackEventTarget.addEventListener(
          'gev:map-stack-changed',
          state._mapStackListener,
        );
      }
      parts.interaction.beginInteraction(viewer);
      // The eye the sweep gate's motion probe reads, only when it probes.
      const eye = {
        get positionWC() {
          return cameraOf(viewer).pose()?.position ?? null;
        },
      };
      if (!state._preRenderRemover) {
        state._preRenderRemover = frameOf(viewer).on('preRender', () => {
          // The camera is handed to the gate so tracked/orbit cameras — which
          // never emit moveEnd — reach the motion fallback. No render is
          // requested for a fallback sweep: it only fires while the camera is
          // already moving, so frames are flowing by construction.
          if (
            !state._enabled ||
            !state._loaded ||
            !state._referenceSweepGate.shouldRun(eye)
          )
            return;
          parts.rendering.updateReferenceVisibility();
        });
      }
      if (!state._moveEndRemover) {
        state._moveEndRemover = cameraOf(viewer).on('moveEnd', () => {
          if (!state._enabled) return;
          state._referenceSweepGate.markDirty();
          findFrame(viewer)?.requestRender('submarine-cables');
        });
      }
    },

    enable(viewer) {
      state._enabled = true;
      parts.rendering.updateVisibility();
      state._overlayPublisher.show();
      // A hide() cleared the host source, so an identical cohort must still
      // republish on the next sweep.
      parts.rendering.resetPublishSignature();
      state._referenceSweepGate.markDirty();
      // The gate is dirty-only; ask for the frame its sweep needs in case the
      // camera is parked and nothing else is rendering.
      findFrame(viewer || state._viewer)?.requestRender('submarine-cables');
      void parts.ingestion.load(viewer || state._viewer);
    },

    disable() {
      state._enabled = false;
      parts.rendering.select(null);
      state._overlayPublisher.hide();
      parts.rendering.resetPublishSignature();
      if (state._loading && state._abort) {
        state._abort.abort();
        state._loading = false;
        state._loadingLabel = '';
      }
      // Free the items rather than hide them; enable() rebuilds from the
      // cached JSON. An in-flight load's own post-await ownership check
      // keeps that stale generation from drawing anything later.
      parts.rendering.releaseDrawing();
      parts.rendering.updateVisibility();
    },

    update(viewer) {
      return parts.ingestion.load(viewer || state._viewer);
    },

    destroy() {
      if (state._abort) state._abort.abort();
      parts.rendering.releaseDrawing({ clearSets: false });
      parts.rendering.detach();
      state._cachedCableJson = null;
      state._cachedLandingJson = null;
      // hide() clears every published host entry and goes invisible while
      // keeping the publisher reusable — the legacy layer supported re-init
      // after destroy, and hidden publishers already drop late publishes.
      // Pinned by the direct-destroy host test: removing this line leaves a
      // visible overlay source with orphan labels.
      state._overlayPublisher.hide();
      state._clickSubscription?.();
      state._clickSubscription = null;
      state._selectionYield?.();
      state._selectionYield = null;
      if (state._preRenderRemover) {
        state._preRenderRemover();
        state._preRenderRemover = null;
      }
      if (state._moveEndRemover) {
        state._moveEndRemover();
        state._moveEndRemover = null;
      }
      if (state._mapStackListener && mapStackEventTarget?.removeEventListener) {
        mapStackEventTarget.removeEventListener(
          'gev:map-stack-changed',
          state._mapStackListener,
        );
        state._mapStackListener = null;
      }
      state._viewer = null;
      state._enabled = false;
      state._loading = false;
      state._loaded = false;
      state._count = 0;
      state._error = null;
      state._lastUpdate = null;
      state._loadingLabel = '';
      state._referenceRecords = [];
      parts.rendering.select(null);
      state._surfaceItems = [];
      state._referenceLabelCount = 0;
      state._publishScratch.length = 0;
      parts.rendering.resetPublishSignature();
      state._referenceSweepGate.reset();
    },

    /** The cables and landing points drawn, as plain records (records.js). */
    getAnalystRecords(maxCount = Infinity) {
      return cableAnalystRecords(state, maxCount);
    },

    /**
     * The cable collection the layer loaded, read-only, while the layer is
     * on; null while it is off. The bridge radar's chart draws it, whichever
     * source the application gave the layer.
     */
    loadedCables() {
      return state._enabled ? state._cachedCableJson : null;
    },

    getStats() {
      return {
        count: state._count,
        lastUpdate: state._lastUpdate,
        loading: state._loading,
        loadingLabel: state._loadingLabel,
        error: state._error,
        referenceLabelCount: state._referenceLabelCount,
      };
    },
  };
}
