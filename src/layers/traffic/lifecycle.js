import { observeTrafficSurface } from './surface.js';
import { pruneRoadTileCache } from './ingestion.js';
import {
  ACTIVATION_ALTITUDE,
  CAMERA_CHANGED_THRESHOLD,
  TRAFFIC_TIMING_ENABLED,
} from './policy.js';
import { DIRECT_FLOW_MODE, resolveRoadMode } from './roadModes.js';
import { spriteDrawOrder } from '../../data/spriteOrder.js';
import {
  cameraOf,
  drawOf,
  frameOf,
  rendererOf,
} from '../../render/rendererOf.js';

/** Numbers each layer instance's draw sets apart. */
let instances = 0;

export function createLifecycle({ state: layerState, parts, source }) {
  const { resetFlowTileCache } = source;

  function applyLayerOpacity() {
    const alpha = layerState._layerOpacity ?? 1;
    layerState._dotSet?.setOptions?.({ alpha });
    layerState._heatSet?.setOptions?.({ alpha });
    layerState._heatOverSet?.setOptions?.({
      alpha: layerState._heatAlphaModulated
        ? alpha * (layerState._heatPulseFactor ?? 1)
        : alpha,
    });
    layerState._citySet?.setOptions?.({ alpha });
  }

  const methods = {
    /**
     * One-time initialisation. Makes the dots' draw set (hidden; it is
     * shown and hidden with the layer) and the heat-lines' (emptied when
     * the layer is disabled); both are let go on destroy.
     *
     * @param {Cesium.Viewer} viewer - The Cesium viewer instance.
     */
    init(viewer) {
      layerState._viewer = viewer;
      const instance = ++instances;
      const draw = drawOf(viewer);
      const caps = rendererOf(viewer)?.capabilities;
      const gpuDots = Boolean(
        caps?.has?.('motionSegments') && typeof draw.icons === 'function',
      );
      layerState._gpuDots = gpuDots;
      layerState._courseGlide = Boolean(gpuDots && caps?.has?.('courseGlide'));
      layerState._iconTrueSize = Boolean(
        gpuDots && caps?.has?.('iconTrueSize'),
      );
      layerState._viewSheets = Boolean(
        gpuDots && layerState._vehicleSprites?.register?.(draw, caps),
      );
      layerState._lineBreaks = Boolean(caps?.has?.('lineBreaks'));
      layerState._dotSet = gpuDots
        ? draw.icons({
            id: `traffic:${instance}:dots`,
            blend: 'translucent',
            pickable: false,
            drawOrder: spriteDrawOrder('traffic'),
            motionClock: { kind: 'live', delayMs: 0, frames: 'owner' },
            show: false,
          })
        : draw.points({
            id: `traffic:${instance}:dots`,
            blend: 'translucent',
            pickable: false,
            show: false,
          });
      // Heat-lines drape on the 3D tiles only, as the dots' roads are
      // sampled there; flow lines ask for terrain too, item by item.
      layerState._heatSet = draw.lines({
        id: `traffic:${instance}:heat`,
        clampTo: 'tiles',
        pickable: false,
      });
      // The slow heat-lines, made after the jam ones' set so they draw over
      // them, as their primitive was added after the jam lines'.
      layerState._heatOverSet = draw.lines({
        id: `traffic:${instance}:heat-over`,
        clampTo: 'tiles',
        pickable: false,
      });
      // Single batched overlay line set for auto-managed city overview.
      layerState._citySet = draw.lines({
        id: `traffic:${instance}:city`,
        clampTo: 'overlay',
        pickable: false,
        show: false,
      });
      if (layerState._layerOpacity !== 1) applyLayerOpacity();

      // Preset-aware dot styling: adopt the active post-FX style (persisted
      // style restore may run before layer registration, so read the dataset)
      // and follow StyleManager's gev:style-change event thereafter. Guarded
      // for non-browser contexts; bound once per page (init survives layer
      // destroy/re-register).
      if (typeof window !== 'undefined') {
        layerState._stylePreset =
          document?.documentElement?.dataset?.gevStyle || 'normal';
        if (!layerState._styleListenerBound) {
          window.addEventListener('gev:style-change', (e) => {
            if (layerState._cockpitVision) return;
            parts.style.setStylePreset(e?.detail?.style);
          });
          window.addEventListener('gev:vision-change', (e) => {
            layerState._cockpitVision = e?.detail?.cockpit === true;
            parts.style.setStylePreset(e?.detail?.style);
          });
          layerState._styleListenerBound = true;
        }
        const initialQuality = document?.documentElement?.dataset?.gevQuality;
        if (initialQuality) {
          layerState._qualityTier = initialQuality;
        }
        if (!layerState._qualityListenerBound) {
          window.addEventListener('gev:quality-change', (e) =>
            parts.style.setQualityTier?.(e?.detail?.resolved),
          );
          layerState._qualityListenerBound = true;
        }
      }
      parts.style.refreshBucketColors();
      console.log(
        `[Data:Traffic] Initialized (${gpuDots ? 'gpu-icons' : 'points'})`,
      );
    },

    /**
     * Enable the traffic layer. Shows the dots, subscribes to the frame
     * port's preRender for the animation and to the camera port's events,
     * and kicks off an initial viewport check.
     *
     * @param {Cesium.Viewer} viewer - The Cesium viewer instance.
     */
    enable(viewer) {
      if (layerState._enabled) return;
      layerState._enabled = true;
      layerState._cameraMoving = false;
      layerState._retryAttempts = 0;
      layerState._roadRetryStopped = false;
      layerState._retryDelayMs = 1500;
      layerState._cityLastRequestAt = 0;
      layerState._surfaceFrameRemover = observeTrafficSurface(viewer);
      // Defer detail metadata while the city view needs only flow tiles.
      const initialAlt = parts.viewport.getCameraAltitude?.() ?? 0;
      const needsPrefetch =
        resolveRoadMode(layerState._roadMode, true, layerState._roadModes) !==
        DIRECT_FLOW_MODE;
      if (needsPrefetch) {
        if (layerState._autoManaged && initialAlt > ACTIVATION_ALTITUDE) {
          layerState._deferredPrefetch = true;
        } else {
          layerState._deferredPrefetch = false;
          source.prefetch?.();
        }
      }
      parts.animation.syncRenderDemand();
      layerState._lastAnimTime = 0;
      if (layerState._dotSet) layerState._dotSet.show = layerState._showDots;

      const camera = cameraOf(viewer);
      layerState._preRenderRemover = frameOf(viewer).on(
        'preRender',
        parts.animation.animate,
      );
      if (TRAFFIC_TIMING_ENABLED) {
        parts.timing.clearTrafficTimingEntries();
        layerState._trafficTimingCurrentAnchor = null;
        layerState._trafficTimingPostRenderRemovers = new Set();
        layerState._trafficTimingMoveEndRemover = camera.on(
          'moveEnd',
          parts.timing.markTrafficTimingMoveEnd,
        );
      }

      // Only sources offering city flow need a separate motion gate.
      if (typeof source.fetchCityFlow === 'function') {
        layerState._moveStartRemover = camera.on('moveStart', () =>
          parts.viewport.onCameraMoveStart?.(),
        );
      }
      // Its own 5% movement threshold: the camera measures it for this
      // listener alone.
      layerState._cameraRemover = camera.on(
        'changed',
        () => parts.viewport.onCameraChanged(),
        { threshold: CAMERA_CHANGED_THRESHOLD },
      );
      // Always inspect the final view, even when the last flight step is below
      // the changed threshold.
      layerState._arrivalRemover = camera.on('moveEnd', () => {
        layerState._cameraMoving = false;
        parts.viewport.onCameraChanged({ immediate: true, settled: true });
      });

      // Enabling is explicit intent, not a camera gesture that needs settling.
      parts.viewport.onCameraChanged({ immediate: true });

      // Boot-order guard (field-test round 1: layer sat empty until the user
      // moved): when the persisted layer state re-enables traffic during the
      // intro flyTo, the initial check bails at high altitude — and a camera
      // that then parks never re-fires camera.changed. Retry cheaply until the
      // first load commits, then self-clear. Also acts as a safety kick if a
      // failed first fetch left the viewport unloaded while parked.
      clearInterval(layerState._enableKickTimer);
      layerState._enableKickTimer = setInterval(() => {
        if (
          !layerState._enabled ||
          layerState._lastUpdate ||
          layerState._roadRetryStopped ||
          layerState._retryAttempts >= 3
        ) {
          clearInterval(layerState._enableKickTimer);
          layerState._enableKickTimer = null;
          return;
        }
        if (!layerState._fetching && !layerState._retryTimer)
          parts.viewport.onCameraChanged();
      }, 1500);
    },

    /**
     * Disable the traffic layer. Cancels pending fetches, clears all dots,
     * unsubscribes from events, and hides the point collection.
     *
     * @param {Cesium.Viewer} viewer - The Cesium viewer instance.
     */
    disable(viewer) {
      layerState._enabled = false;
      parts.animation.syncRenderDemand();
      clearTimeout(layerState._fetchTimeout);
      clearInterval(layerState._enableKickTimer);
      layerState._enableKickTimer = null;
      clearTimeout(layerState._retryTimer);
      layerState._retryTimer = null;
      layerState._retryDelayMs = 1500;
      parts.ingestion.cancelActiveFetch();
      layerState._loadGeneration++;
      layerState._fetching = false;
      layerState._cityFetching = false;
      layerState._cameraMoving = false;
      layerState._volumeCapRefreshPending = false;
      layerState._flowPending = 0;
      layerState._roadError = null;
      layerState._roadPartial = false;
      parts.animation.clearDots();
      parts.rendering?.clearCityOverview?.({ resetCooldown: true });
      layerState._lastBounds = null;
      layerState._lastViewCenter = null;
      // A stale outage from the last session would misreport a fresh enable —
      // the next load re-derives feed health from real evidence.
      layerState._flowError = null;
      layerState._flowStale = false;
      layerState._flowOldestTileAt = null;

      layerState._surfaceFrameRemover?.();
      layerState._surfaceFrameRemover = null;
      if (layerState._preRenderRemover) {
        layerState._preRenderRemover();
        layerState._preRenderRemover = null;
      }
      if (TRAFFIC_TIMING_ENABLED) {
        layerState._trafficTimingMoveEndRemover?.();
        layerState._trafficTimingMoveEndRemover = null;
        for (const remove of layerState._trafficTimingPostRenderRemovers || [])
          remove();
        layerState._trafficTimingPostRenderRemovers = null;
        layerState._trafficTimingCurrentAnchor = null;
      }

      layerState._moveStartRemover?.();
      layerState._moveStartRemover = null;
      layerState._cameraRemover?.();
      layerState._cameraRemover = null;
      layerState._arrivalRemover?.();
      layerState._arrivalRemover = null;
      if (layerState._dotSet) layerState._dotSet.show = false;
    },

    /** Adjust the coarse view to the current automatic rendering budget. */
    setActivityTier(tier) {
      if (layerState._activityTier === tier) return;
      layerState._activityTier = tier;
      if (layerState._cityActive) parts.rendering.rerenderCityOverview();
    },

    /**
     * Notify the layer whether Smart Layers currently owns it. While
     * auto-managed and live direct-flow capable, the layer supports a bounded
     * city-scale overview above District; returning to manual ownership clears
     * any city overview without disturbing District vehicles.
     * @param {boolean} flag
     * @param {{ promote?: boolean }} [_options]
     */
    setAutoManaged(flag, _options = {}) {
      const next = flag === true;
      if (next === layerState._autoManaged) return;
      layerState._autoManaged = next;
      if (!next) layerState._activityTier = null;
      if (!layerState._enabled) return;
      if (next) {
        const alt = parts.viewport.getCameraAltitude?.() ?? Infinity;
        if (parts.flow?.isCityOverviewEligible?.(alt))
          parts.viewport.onCameraChanged({ immediate: true });
        return;
      }
      layerState._cityHandoff?.clear();
      // Leaving auto-managed ownership restores pure manual behavior: clear
      // any city overview or in-flight city request without touching District.
      if (
        layerState._cityActive ||
        layerState._cityFetching ||
        layerState._cityCooldownTimer ||
        parts.viewport.getCameraAltitude() > ACTIVATION_ALTITUDE
      ) {
        clearTimeout(layerState._fetchTimeout);
        clearTimeout(layerState._retryTimer);
        layerState._retryTimer = null;
        parts.ingestion.cancelActiveFetch();
        layerState._loadGeneration++;
        layerState._fetching = false;
        layerState._cityFetching = false;
        layerState._flowPending = 0;
        layerState._roadError = null;
        layerState._roadPartial = false;
        parts.rendering?.clearCityOverview?.({ resetCooldown: true });
        layerState._lastBounds = null;
        layerState._lastViewCenter = null;
      }
    },

    /**
     * Apply a layer-wide opacity multiplier across all traffic draw sets
     * (district dots, heat/flow lines, and city overview lines).
     * @param {number} value - Opacity in [0, 1].
     * @returns {boolean}
     */
    setLayerOpacity(value) {
      const clamped = Number.isFinite(value)
        ? Math.max(0, Math.min(1, value))
        : 1;
      if (clamped === layerState._layerOpacity) return true;
      layerState._layerOpacity = clamped;
      applyLayerOpacity();
      return true;
    },

    /**
     * Set or clear constrained-device volume caps (pushed by Smart Layers on
     * mobile profiles; `null` restores full desktop defaults). Reconciles the
     * tile cache, active dot budgets, heat lines, and parked views immediately.
     */
    setVolumeCap(cap) {
      const prev = layerState._volumeCap;
      const next = cap && typeof cap === 'object' ? cap : null;
      const capKeys = [
        'maxDots',
        'flowLineCap',
        'heatLineCap',
        'tileCacheMaxEntries',
        'tileCacheMaxBytes',
        'cityMaxTiles',
        'cityMaxSegments',
        'cityMaxPoints',
        'cityMinRequestIntervalMs',
        'cityMaxZoom',
      ];
      if (
        prev === next ||
        (prev && next && capKeys.every((key) => prev[key] === next[key]))
      ) {
        return;
      }
      const val = (obj, key) =>
        Number.isFinite(obj?.[key]) && obj[key] > 0 ? obj[key] : Infinity;
      const loosened =
        val(next, 'maxDots') > val(prev, 'maxDots') ||
        val(next, 'flowLineCap') > val(prev, 'flowLineCap') ||
        val(next, 'heatLineCap') > val(prev, 'heatLineCap');
      const cityLoosened =
        val(next, 'cityMaxTiles') > val(prev, 'cityMaxTiles') ||
        val(next, 'cityMaxZoom') > val(prev, 'cityMaxZoom');
      layerState._volumeCap = next;
      source.setFlowCacheLimits?.({
        maxEntries: next?.tileCacheMaxEntries,
        maxCacheBytes: next?.tileCacheMaxBytes,
      });
      pruneRoadTileCache(layerState._tileCache, {
        maxEntries: next?.tileCacheMaxEntries,
        maxBytes: next?.tileCacheMaxBytes,
      });
      if (!layerState._enabled) return;
      if (layerState._cityActive) {
        parts.rendering?.rerenderCityOverview?.();
        if (cityLoosened && !layerState._cameraMoving) {
          parts.viewport.onCameraChanged({ immediate: true });
        }
        return;
      }
      if (layerState._roads.length) {
        parts.rendering.renderRoadsForAltitude(
          layerState._roads,
          layerState._lastRenderAltitude,
          'VolumeCap',
        );
      }
      if (loosened && layerState._lastBounds && layerState._viewer) {
        if (layerState._fetching) {
          layerState._volumeCapRefreshPending = true;
        } else {
          layerState._volumeCapRefreshPending = false;
          void layerState._loadRoadsForBounds(
            layerState._lastBounds,
            layerState._lastRenderAltitude,
          );
        }
      }
    },

    /**
     * Reclaim cached road tile snapshots, flow tile caches, and draped heat
     * lines while the layer is disabled so constrained retirement frees memory
     * while keeping draw-set handles alive for clean re-enable.
     */
    releaseMemory() {
      if (layerState._enabled) return false;
      parts.rendering.removeHeatLines();
      parts.rendering?.clearCityOverview?.({ resetCooldown: true });
      layerState._tileCache.clear();
      resetFlowTileCache();
      layerState._count = 0;
      layerState._lastUpdate = null;
      return true;
    },

    /**
     * Permanently tear down the layer. Disables it, lets the dots',
     * heat-lines' and city-overview draw sets go, and clears the tile cache.
     *
     * @param {Cesium.Viewer} viewer - The Cesium viewer instance.
     */
    destroy(viewer) {
      this.disable(viewer);
      parts.rendering.removeHeatLines();
      parts.rendering?.clearCityOverview?.({ resetCooldown: true });
      layerState._dotSet?.dispose();
      layerState._dotSet = null;
      layerState._heatSet?.dispose();
      layerState._heatSet = null;
      layerState._heatOverSet?.dispose();
      layerState._heatOverSet = null;
      layerState._citySet?.dispose();
      layerState._citySet = null;
      layerState._autoManaged = false;
      layerState._tileCache.clear();
      resetFlowTileCache();
      layerState._count = 0;
      layerState._lastUpdate = null;
    },
  };

  return { methods };
}
