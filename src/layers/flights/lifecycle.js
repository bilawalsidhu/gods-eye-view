import { findCamera, findFrame } from '../../render/rendererOf.js';
import { loadFleetModelSet } from '../../data/fleetModels.js';
import {
  clearSpotlightLayerCount,
  subscribeSpotlight,
} from '../../data/spotlight.js';
import * as ownPlaced from './placed.js';
import { flightThinTuning } from './thinTuning.js';
import { subscribeStaticLayerPresence } from '../../data/staticLayerPresence.js';

/**
 * The layer's lifecycle: init, enable, disable and destroy.
 * @param {object} context The layer's parts context.
 * @param {object} [context.placed] Where the layer's aircraft are placed:
 *   the module whose functions this part calls (./placed.js's, by default),
 *   for a caller that keeps its own placement state.
 */
export function createLifecycle({
  flightState,
  services,
  parts,
  layer,
  resolveAsset,
  placed = ownPlaced,
}) {
  const { forgetPlacedAircraft } = placed;
  const { clearFocusTarget } = services.focus;
  const { onMilitaryLayerActiveChange } = services.militaryRegistry;
  const { ensureGeoidReady } = services.geoid;
  const { registerPickOwner, unregisterPickOwner } = services.picking;

  /**
   * Let go of every contact: its icon, record, fixes, course and floors, the
   * tallies and the last poll's ids. Of the records still held, the airframe
   * facts stay (`records.reset`). The next poll draws the fleet from nothing.
   * @param {'unavailable'|'destroyed'} status What a shared Follow target is
   *   told until a poll answers.
   */
  function forgetContacts(status) {
    parts.icons._clearIcons();
    flightState._simulatedIds.clear();
    flightState._grounded.clear();
    flightState._floorPinned.clear();
    flightState._iconFocusActive = 0;
    flightState._detectionObjects.clear();
    flightState._detectionResult.length = 0;
    flightState.records.reset();
    flightState.records.geoidNCache.clear();
    forgetPlacedAircraft(
      services.placement,
      flightState._positionHistory.keys(),
    );
    flightState._positionHistory.clear();
    flightState._displayCourse.clear();
    flightState._groundSnap.clear();
    flightState._displayFloorState.clear();
    flightState._thinningHashes.clear();
    flightState._lastCamPoseSig = '';
    parts.categories?.clear();
    flightState._focusEvidenceIds.clear();
    flightState._cockpitNearContacts = new Set();
    flightState.feed._count = 0;
    flightState.feed._lastUpdate = null;
    flightState.feed._trackingRefreshEpoch += 1;
    flightState.feed._lastTrackingRefreshOutcome = {
      epoch: flightState.feed._trackingRefreshEpoch,
      status,
      ids: new Set(),
      source: flightState.feed._lastSource,
      coverage: flightState.feed._lastCoverage,
    };
  }

  const methods = {
    /** Configure the source before initialization; an active layer keeps its owner. */
    setSource(source) {
      if (flightState._viewer)
        throw new Error('Configure the source before layer initialization');
      if (typeof source?.getSnapshot !== 'function')
        throw new TypeError('A snapshot source is required');
      flightState.feed._source = source;
      flightState.feed._lastSource =
        source.label || flightState.feed._lastSource;
      this.source = flightState.feed._lastSource;
    },

    /**
     * Initialize the flights layer.
     * Creates the icon set and its primitive, resets all state, and installs the
     * click-to-track handler on the scene canvas.
     * @param {object} viewer - The viewer.
     */
    init(viewer, { panel = null } = {}) {
      if (flightState._viewer)
        throw new Error('Flight layer is already initialized');
      if (typeof flightState.feed._source?.getSnapshot !== 'function')
        throw new TypeError('A snapshot source is required');
      if (flightState.lifetime.signal.aborted)
        flightState.lifetime = new AbortController();
      clearFocusTarget('flights');
      flightState._focusEvidenceIds.clear();
      flightState._viewer = viewer;
      // Asks the layer panel to paint the row again (the category counts).
      flightState._panel = panel;
      parts.icons._createIcons(viewer);
      // The models' draw sets. Every fleet model loads once, up front, for
      // every layer that draws them (fleetModels.js), so no model is fetched
      // while the session runs; until the set has loaded aircraft stay icons.
      parts.rendering._createModelSets(viewer);
      loadFleetModelSet({ resolveAsset }).catch(() => {
        /* aircraft stay icons */
      });
      flightState._grounded.clear();
      flightState._floorPinned.clear();
      flightState._iconFocusActive = 0;
      flightState._detectionObjects = new Map();
      flightState._detectionResult.length = 0;
      flightState.records.data.clear();
      forgetPlacedAircraft(
        services.placement,
        flightState._positionHistory.keys(),
      );
      flightState._positionHistory.clear();
      flightState._displayCourse.clear();
      flightState._groundSnap.clear();
      flightState.feed._count = 0;
      flightState.feed._lastUpdate = null;
      flightState.feed._backoff = false;
      flightState.feed._retryAt = 0;
      flightState.feed._lastError = null;
      flightState.feed._lastStatus = null;
      flightState.feed._timedReads?.reset();
      flightState.feed._lastSource =
        flightState.feed._source.label || 'Aircraft';
      flightState.feed._lastCoverage = 'worldwide upstream snapshot';
      flightState.feed._loadedCountArea = undefined;
      flightState.feed._worldwideCount = null;
      flightState._trackedIcao = null;
      parts.tracking._resetTrackedSelectionState();
      flightState._trackedEntity = null;
      flightState._cockpitSubjectId = null;
      flightState._cockpitContactMode =
        document.body.classList.contains('cockpit-mode');
      flightState._cockpitNearContacts = new Set();
      if (!flightState._cockpitModeListener) {
        flightState._cockpitModeListener = (event) =>
          parts.tracking._applyCockpitState(event?.detail);
        window.addEventListener(
          'gev:cockpit-mode-changed',
          flightState._cockpitModeListener,
        );
      }
      // Fresh session — full bucket, anchor re-seeded on the first sweep.
      flightState._enrichAmbientBudget =
        parts.enrichment._ambientBudgetKnobs().ceil;
      flightState._enrichAmbientRefillAnchorMs = 0;

      parts.tracking._installClickHandler(viewer);

      // React to Military-layer toggles IMMEDIATELY (suppress/restore sweep)
      // instead of waiting out the 30 s poll.
      if (!flightState._milActiveChangeUnsub) {
        flightState._milActiveChangeUnsub = onMilitaryLayerActiveChange(
          parts.tracking._onMilitaryActiveChange,
        );
      }

      console.log('[Data:Flights] Initialized with GPU icons');
    },

    /**
     * Show the icons and re-install the click handler.
     * @param {object} viewer
     */
    enable(viewer) {
      if (flightState._icons) flightState._icons.show = true;
      // Drawn as often as the fleet moves on screen (renderPace.js).
      parts.rendering._startPace();
      parts.rendering._setModelsShown(true);
      parts.tracking._setCockpitContactMode(
        document.body.classList.contains('cockpit-mode'),
      );
      // Height-datum fix: warm the geoid grid once per layer-enable. The poll loop
      // only reads geoidHeight() synchronously after this resolves (guarded by
      // _geoidReady) — never awaited per-aircraft, never blocking a poll tick.
      if (!flightState.records.geoidReady) {
        const lifetime = flightState.lifetime;
        ensureGeoidReady()
          .then(() => {
            if (!lifetime.signal.aborted) flightState.records.geoidReady = true;
          })
          .catch(() => {
            /* geoid grid failed to load — baro path stays un-geoid-corrected until retried */
          });
      }
      parts.tracking._installClickHandler(viewer);
      registerPickOwner(
        'flights',
        (pickedId) => flightState._icons?.has(pickedId) === true,
      );
      const frame = findFrame(viewer);
      if (!flightState._preRenderRemove && frame) {
        flightState._preRenderRemove = frame.on('preRender', () =>
          parts.rendering._fleetTick(),
        );
      }
      if (!flightState._trackedModelPreUpdateRemove && frame) {
        flightState._trackedModelPreUpdateRemove = frame.on('preUpdate', () =>
          parts.rendering._updateTrackedModel(),
        );
      }
      const camera = findCamera(viewer);
      if (!flightState._moveEndRemove && camera) {
        // A settled camera move (voice fly-to, fast pan release) runs the fleet
        // pass on the very next preRender rather than up to FLEET_DR_INTERVAL_MS
        // later, so the model handoff and focus land with the camera.
        flightState._moveEndRemove = camera.on('moveEnd', () => {
          flightState._lastFleetTickMs = 0;
          flightState._thinningDirty = true;
        });
      }
      if (!flightState._spotlightUnsub) {
        flightState._spotlightUnsub = subscribeSpotlight(() => {
          flightState._thinningDirty = true;
          flightState._lastFleetTickMs = 0;
          parts.icons?._syncSpotlightHidden?.();
          services.render?.governorRequestRender?.('flights-spotlight-thin');
        });
      }
      if (!flightState._thinTuningUnsub && parts.thinning) {
        flightState._thinTuningUnsub = flightThinTuning.attachProvider(
          () => parts.thinning.stats(),
          () => {
            flightState._thinningDirty = true;
            flightState._lastFleetTickMs = 0;
            services.render?.governorRequestRender?.('flights-thin-tuning');
          },
        );
      }
      if (!flightState._staticPresenceUnsub) {
        flightState._staticPresenceUnsub = subscribeStaticLayerPresence(() => {
          flightState._thinningDirty = true;
          flightState._lastFleetTickMs = 0;
          services.render?.governorRequestRender?.('flights-subordination');
        });
      }
      flightState._thinningDirty = true;
      flightState.timeline.start();
    },

    /**
     * Hide the icon set, tear down click/keyboard handlers and free every
     * contact. Also clears any active flight tracking so the camera is
     * released.
     * @param {object} viewer
     */
    disable(viewer) {
      flightState.timeline.stop();
      // Off, detection never asks for the aircraft: the objects made for it
      // (and the last list handed) go now, not with the layer.
      flightState._detectionObjects?.clear();
      if (flightState._detectionResult) flightState._detectionResult.length = 0;
      parts.ingestion.abortAll();
      parts.tracking._cancelPendingTrackingRestore();
      if (flightState._icons) flightState._icons.show = false;
      parts.rendering._stopPace();
      parts.rendering._releaseModels();
      parts.rendering._setModelsShown(false);
      parts.tracking._clearTracking();
      parts.tracking._destroyTrail();
      // Remove click handler + keydown listener while disabled to avoid
      // intercepting input when the layer is off
      flightState._clickSubscription?.();
      flightState._clickSubscription = null;
      if (flightState._trackedEntityChangedRemove) {
        flightState._trackedEntityChangedRemove();
        flightState._trackedEntityChangedRemove = null;
      }
      document.removeEventListener('keydown', parts.tracking._onKeyDown);
      unregisterPickOwner('flights');
      if (flightState._preRenderRemove) {
        flightState._preRenderRemove();
        flightState._preRenderRemove = null;
      }
      if (flightState._trackedModelPreUpdateRemove) {
        flightState._trackedModelPreUpdateRemove();
        flightState._trackedModelPreUpdateRemove = null;
      }
      if (flightState._moveEndRemove) {
        flightState._moveEndRemove();
        flightState._moveEndRemove = null;
      }
      if (flightState._spotlightUnsub) {
        flightState._spotlightUnsub();
        flightState._spotlightUnsub = null;
      }
      clearSpotlightLayerCount('flights');
      if (flightState._thinTuningUnsub) {
        flightState._thinTuningUnsub();
        flightState._thinTuningUnsub = null;
      }
      if (flightState._staticPresenceUnsub) {
        flightState._staticPresenceUnsub();
        flightState._staticPresenceUnsub = null;
      }
      parts.thinning?.reset();
      flightState._thinningDirty = true;
      // A lookup is asked once per session, so an aircraft that was asked
      // about keeps its airframe facts: dropped, they would not come back.
      const { data } = flightState.records;
      for (const [icao24, meta] of data) {
        if (!meta.routeCallsign && !flightState._enrich.held(`t:${icao24}`))
          data.delete(icao24);
      }
      forgetContacts('unavailable');
    },

    /**
     * Fully tear down the flights layer — remove primitives, handlers,
     * tracked entities, and clear all internal state maps.
     * @param {object} viewer
     */
    destroy(viewer) {
      flightState.timeline.stop();
      flightState.lifetime.abort();
      flightState._enrich.reset();
      parts.ingestion.abortAll();
      parts.rendering._stopPace(); // direct-destroy path
      parts.tracking._clearTracking();
      parts.tracking._destroyTrail();
      parts.tracking._cancelPendingTrackingRestore();
      flightState._clickSubscription?.();
      flightState._clickSubscription = null;
      if (flightState._trackedEntityChangedRemove) {
        flightState._trackedEntityChangedRemove();
        flightState._trackedEntityChangedRemove = null;
      }
      if (flightState._milActiveChangeUnsub) {
        flightState._milActiveChangeUnsub();
        flightState._milActiveChangeUnsub = null;
      }
      document.removeEventListener('keydown', parts.tracking._onKeyDown);
      if (flightState._cockpitModeListener) {
        window.removeEventListener(
          'gev:cockpit-mode-changed',
          flightState._cockpitModeListener,
        );
        flightState._cockpitModeListener = null;
      }
      unregisterPickOwner('flights');
      if (flightState._preRenderRemove) {
        flightState._preRenderRemove();
        flightState._preRenderRemove = null;
      }
      if (flightState._trackedModelPreUpdateRemove) {
        flightState._trackedModelPreUpdateRemove();
        flightState._trackedModelPreUpdateRemove = null;
      }
      if (flightState._moveEndRemove) {
        flightState._moveEndRemove();
        flightState._moveEndRemove = null;
      }
      if (flightState._spotlightUnsub) {
        flightState._spotlightUnsub();
        flightState._spotlightUnsub = null;
      }
      clearSpotlightLayerCount('flights');
      if (flightState._thinTuningUnsub) {
        flightState._thinTuningUnsub();
        flightState._thinTuningUnsub = null;
      }
      if (flightState._staticPresenceUnsub) {
        flightState._staticPresenceUnsub();
        flightState._staticPresenceUnsub = null;
      }
      parts.thinning?.reset();
      flightState._thinningDirty = true;
      parts.rendering._releaseModels();
      parts.icons._disposeIcons();
      parts.tracking._disposeTrackedIcon();
      parts.rendering._disposeModelSets();
      flightState.records.data.clear();
      forgetContacts('destroyed');
      flightState._restoreCandidate = null;
      flightState._cockpitContactMode = false;
      flightState._cockpitSubjectId = null;
      parts.tracking._resetTrackedSelectionState(); // the next lifecycle starts a fresh selection
      flightState._viewer = null;
    },
  };

  return { methods };
}
