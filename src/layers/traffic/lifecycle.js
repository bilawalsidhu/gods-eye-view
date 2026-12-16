import { observeTrafficSurface } from './surface.js';
import { pruneRoadTileCache } from './ingestion.js';
import {
  ACTIVATION_ALTITUDE,
  CAMERA_CHANGED_THRESHOLD,
  CITY_ASCENT_FADE_MS,
  CITY_ASCENT_HOLD_MAX_M,
  CITY_PICK_MIN_ALPHA,
  CITY_XFADE_EASE_MS,
  MAX_LOOKAT_PULL_KM,
  TRAFFIC_TIMING_ENABLED,
  cityCrossfadeAlphas,
  isDetailReadyForCityHandoff,
} from './policy.js';
import { DIRECT_FLOW_MODE, resolveRoadMode } from './roadModes.js';
import { nextBand } from '../../data/viewBands.js';
import { spriteDrawOrder } from '../../data/spriteOrder.js';
import {
  cameraOf,
  canvasOf,
  drawOf,
  findCamera,
  findQuery,
  frameOf,
  rendererOf,
} from '../../render/rendererOf.js';

/** Numbers each layer instance's draw sets apart. */
let instances = 0;

/** Minimum opacity delta before re-writing set options (exact 0/1 always write). */
const ALPHA_WRITE_EPS = 0.02;

function shouldWriteAlpha(prev, next) {
  if (prev === null || prev === undefined) return true;
  if (next === prev) return false;
  if (next === 0 || next === 1) return true;
  return Math.abs(next - prev) >= ALPHA_WRITE_EPS;
}

export function createLifecycle({ state: layerState, parts, source }) {
  const { resetFlowTileCache } = source;

  function prefetchDetailMetadata() {
    if (
      resolveRoadMode(layerState._roadMode, true, layerState._roadModes) !==
      DIRECT_FLOW_MODE
    )
      source.prefetch?.();
  }

  /**
   * Single writer for every draw set's opacity: composes `_layerOpacity`,
   * dual-alpha cross-fade weights (`_cityEffAlpha` / `_detailEffAlpha`), and
   * jam glow pulse (`_heatPulseFactor`).
   */
  function applyLayerOpacity({ force = false } = {}) {
    const base = Math.max(0, Math.min(1, layerState._layerOpacity ?? 1));
    const cityAlpha = Math.max(
      0,
      Math.min(1, base * (layerState._cityEffAlpha ?? 0)),
    );
    const detailAlpha = Math.max(
      0,
      Math.min(1, base * (layerState._detailEffAlpha ?? 1)),
    );
    const heatOverAlpha = Math.max(
      0,
      Math.min(
        1,
        layerState._heatAlphaModulated
          ? detailAlpha * (layerState._heatPulseFactor ?? 1)
          : detailAlpha,
      ),
    );

    if (
      force ||
      shouldWriteAlpha(layerState._lastAppliedDetailAlpha, detailAlpha)
    ) {
      layerState._dotSet?.setOptions?.({ alpha: detailAlpha });
      layerState._heatSet?.setOptions?.({ alpha: detailAlpha });
      layerState._lastAppliedDetailAlpha = detailAlpha;
    }
    if (
      force ||
      shouldWriteAlpha(layerState._lastAppliedHeatOverAlpha, heatOverAlpha)
    ) {
      layerState._heatOverSet?.setOptions?.({ alpha: heatOverAlpha });
      layerState._lastAppliedHeatOverAlpha = heatOverAlpha;
    }
    if (
      force ||
      shouldWriteAlpha(layerState._lastAppliedCityAlpha, cityAlpha)
    ) {
      layerState._citySet?.setOptions?.({ alpha: cityAlpha });
      layerState._cityPickSet?.setOptions?.({ alpha: cityAlpha });
      layerState._lastAppliedCityAlpha = cityAlpha;
    }

    const hasCity =
      layerState._enabled === true &&
      layerState._cityActive === true &&
      layerState._cityLineCount > 0;
    if (layerState._citySet) {
      layerState._citySet.show = hasCity && cityAlpha > ALPHA_WRITE_EPS;
    }
    if (layerState._cityPickSet) {
      layerState._cityPickSet.show =
        hasCity &&
        Boolean(layerState._citySelectedId) &&
        cityAlpha > ALPHA_WRITE_EPS;
    }
    if (layerState._citySelectedId && cityAlpha < CITY_PICK_MIN_ALPHA) {
      parts.cityPick?.clearSelection?.(null, { closeCard: true });
    }
  }

  let cachedCoverBounds = null;
  let cachedCoverLat = NaN;
  let cachedCoverLon = NaN;
  let cachedCoverHeight = NaN;
  let cachedCoverHeading = NaN;
  let cachedCoverPitch = NaN;
  let cachedCoverResult = true;

  function pointInPaddedBounds(lat, lon, bounds, padLat, padLon) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
    if (lat < bounds.south - padLat || lat > bounds.north + padLat)
      return false;
    const midLon = (bounds.west + bounds.east) / 2;
    const halfLon = (bounds.east - bounds.west) / 2 + padLon;
    const dLon = Math.abs(((((lon - midLon + 540) % 360) + 360) % 360) - 180);
    return dLon <= halfLon;
  }

  /**
   * Whether retained city geometry still covers the current camera view.
   * Checks the ground look-at target (matching `viewport.js`) and viewport
   * rectangle so oblique views whose camera eye sits 15-35 km behind the city
   * remain visible, while caching per pose to avoid per-frame raycasts.
   */
  function cityCoversCurrentView(alt) {
    const bounds = layerState._cityBounds;
    if (!bounds) return true;
    const pose = cameraOf(layerState._viewer)?.pose?.();
    if (!pose || !Number.isFinite(pose.lat) || !Number.isFinite(pose.lon))
      return true;
    if (
      cachedCoverBounds === bounds &&
      cachedCoverLat === pose.lat &&
      cachedCoverLon === pose.lon &&
      cachedCoverHeight === pose.height &&
      cachedCoverHeading === pose.heading &&
      cachedCoverPitch === pose.pitch
    ) {
      return cachedCoverResult;
    }

    const padLat = Math.max(0.08, (bounds.north - bounds.south) * 0.35);
    const padLon = Math.max(0.08, (bounds.east - bounds.west) * 0.35);
    const altM = Number.isFinite(alt) ? alt : pose.height;
    const maxPullKm = Math.max(
      MAX_LOOKAT_PULL_KM,
      Math.min(40, ((Number.isFinite(altM) ? altM : 0) / 1000) * 0.8),
    );
    const focus = parts.viewport?.getFetchCenter?.(maxPullKm);
    let covers =
      (focus &&
        pointInPaddedBounds(focus.lat, focus.lon, bounds, padLat, padLon)) ||
      pointInPaddedBounds(pose.lat, pose.lon, bounds, padLat, padLon);

    if (!covers) {
      const view = parts.viewport?.getViewBounds?.();
      if (
        view &&
        Number.isFinite(view.south) &&
        Number.isFinite(view.north) &&
        Number.isFinite(view.west) &&
        Number.isFinite(view.east) &&
        view.north >= bounds.south - padLat &&
        view.south <= bounds.north + padLat
      ) {
        covers =
          view.east >= view.west
            ? view.east >= bounds.west - padLon &&
              view.west <= bounds.east + padLon
            : bounds.east + padLon >= view.west ||
              bounds.west - padLon <= view.east;
      }
    }

    cachedCoverBounds = bounds;
    cachedCoverLat = pose.lat;
    cachedCoverLon = pose.lon;
    cachedCoverHeight = pose.height;
    cachedCoverHeading = pose.heading;
    cachedCoverPitch = pose.pitch;
    cachedCoverResult = covers;
    return covers;
  }

  /**
   * Screen projector + canvas size for center-50% viewport readiness checks.
   * Returns null when the viewer has no canvas or query projection port.
   */
  function detailHandoffView() {
    const viewer = layerState._viewer;
    const canvas = canvasOf(viewer);
    const width = canvas?.clientWidth || canvas?.width || 0;
    const height = canvas?.clientHeight || canvas?.height || 0;
    if (!(width > 0 && height > 0)) return null;
    const query = findQuery(viewer);
    if (typeof query?.project !== 'function') return null;
    return {
      project: (pos) => query.project(pos),
      pose: findCamera(viewer)?.pose?.() ?? null,
      width,
      height,
    };
  }

  /**
   * Synchronize dual-alpha city↔street cross-fade weights, arrival ease-ins,
   * cold-ascent detail hold, and selection dismissal from current altitude.
   * Safe to invoke every `preRender` frame (O(1) scalar math; only writes draw
   * set options when effective alpha moves by >= 0.02 or reaches 0/1).
   */
  function syncCrossfade(altitude = null, now = Date.now()) {
    if (!layerState._enabled) return;
    const alt = Number.isFinite(altitude)
      ? altitude
      : (parts.viewport?.getCameraAltitude?.() ?? 0);
    if (Number.isFinite(alt)) {
      layerState._band = nextBand(layerState._band, alt);
    }

    const citySupported = parts.flow?.canShowCityFlow?.() === true;
    if (!citySupported) {
      layerState._cityEffAlpha = 0;
      layerState._detailEffAlpha = 1;
      layerState._detailWasReady = false;
      layerState._detailReadyAt = 0;
      layerState._crossfadeRamping = false;
      applyLayerOpacity();
      return;
    }

    const { cityAlpha, detailAlpha } = cityCrossfadeAlphas(alt);
    const hasCity = Boolean(
      layerState._cityActive &&
      layerState._cityLineCount > 0 &&
      cityCoversCurrentView(alt),
    );
    const hasRawDetail =
      layerState._dots.length > 0 || layerState._heatLineCount > 0;
    if (!hasCity || !hasRawDetail) {
      layerState._detailWasReady = false;
      layerState._detailReadyAt = 0;
    }
    const detailReadyNow = hasCity
      ? layerState._detailWasReady || layerState._detailEffAlpha > 0
        ? hasRawDetail
        : isDetailReadyForCityHandoff(
            layerState,
            layerState._fetching && hasRawDetail ? detailHandoffView() : null,
          )
      : hasRawDetail;
    // Own the readiness edge transition right here so both synchronous renders
    // and asynchronous retention rAF pumps trigger the smooth arrival ease.
    if (hasCity && detailReadyNow && !layerState._detailWasReady) {
      layerState._detailWasReady = true;
      if (layerState._detailEffAlpha === 0) {
        layerState._detailReadyAt = now;
      }
    }
    const hasDetail = detailReadyNow;

    let gCity = 0;
    if (hasCity) {
      if (layerState._cityReadyAt > 0) {
        gCity = Math.max(
          0,
          Math.min(1, (now - layerState._cityReadyAt) / CITY_XFADE_EASE_MS),
        );
        if (gCity >= 1) layerState._cityReadyAt = 0;
      } else {
        gCity = 1;
      }
    }

    let gDetail = 0;
    if (hasDetail) {
      if (layerState._detailReadyAt > 0) {
        gDetail = Math.max(
          0,
          Math.min(1, (now - layerState._detailReadyAt) / CITY_XFADE_EASE_MS),
        );
        if (gDetail >= 1) layerState._detailReadyAt = 0;
      } else {
        gDetail = 1;
      }
    }

    let cityEff = 0;
    let detailEff = 0;
    let clearDetailAfter = false;

    if (!Number.isFinite(alt) || alt <= ACTIVATION_ALTITUDE) {
      layerState._ascentFadeStartedAt = 0;
      if (hasCity && hasDetail) {
        if (gDetail < 1) {
          detailEff = detailAlpha * gDetail;
          cityEff = 1 - detailEff;
        } else if (gCity < 1) {
          cityEff = cityAlpha * gCity;
          detailEff = 1 - cityEff;
        } else {
          cityEff = cityAlpha;
          detailEff = detailAlpha;
        }
      } else if (hasDetail) {
        // Sole available representation below 8.96 km (e.g. cold ascent before
        // city tiles exist): keep street traffic at full opacity — never fade
        // to zero before city geometry lands.
        cityEff = 0;
        detailEff = 1;
      } else if (hasCity) {
        const waitingForDetail =
          layerState._fetching || !layerState._detailFlowViewChecked;
        cityEff = waitingForDetail ? 1 : cityAlpha;
        detailEff = 0;
      } else {
        cityEff = 0;
        detailEff = 0;
      }
    } else {
      // Climbing above ACTIVATION_ALTITUDE (8.96 km).
      if (hasCity) {
        layerState._ascentFadeStartedAt = 0;
        cityEff = cityAlpha * gCity;
        detailEff = hasDetail ? 1 - cityEff : 0;
        if (gCity >= 1 && hasDetail) clearDetailAfter = true;
      } else if (hasDetail) {
        cityEff = 0;
        if (alt <= CITY_ASCENT_HOLD_MAX_M && !layerState._flowError) {
          layerState._ascentFadeStartedAt = 0;
          detailEff = 1;
        } else {
          if (!layerState._ascentFadeStartedAt)
            layerState._ascentFadeStartedAt = now;
          const elapsed = now - layerState._ascentFadeStartedAt;
          const fade = Math.max(0, 1 - elapsed / CITY_ASCENT_FADE_MS);
          detailEff = fade;
          if (fade <= 0) {
            layerState._ascentFadeStartedAt = 0;
            clearDetailAfter = true;
          }
        }
      } else {
        layerState._ascentFadeStartedAt = 0;
        cityEff = 0;
        detailEff = 0;
      }
    }

    const prevRamping = layerState._crossfadeRamping;
    layerState._crossfadeRamping = Boolean(
      (hasCity && layerState._cityReadyAt > 0 && gCity < 1) ||
      (hasDetail && layerState._detailReadyAt > 0 && gDetail < 1) ||
      (hasDetail && layerState._ascentFadeStartedAt > 0 && !clearDetailAfter),
    );
    layerState._cityEffAlpha = cityEff;
    layerState._detailEffAlpha = detailEff;

    applyLayerOpacity();

    if (clearDetailAfter) {
      layerState._detailFlow = false;
      layerState._detailBoundsCommitted = false;
      layerState._detailWasReady = false;
      parts.animation.clearDots();
      layerState._lastBounds = null;
      layerState._lastViewCenter = null;
    } else if (prevRamping !== layerState._crossfadeRamping) {
      parts.animation.syncRenderDemand?.();
    }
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
      // Single 3-bucket overlay line set for city-scale arterial flow. Kept
      // unpickable so `canBatchOverlayRuns` keeps O(1) uniform alpha and zero
      // WebGL pick-pass cost; clicks resolve via CPU claim in `cityPick.js`.
      layerState._citySet = draw.lines({
        id: `traffic:${instance}:city`,
        clampTo: 'overlay',
        pickable: false,
        show: false,
      });
      // Dedicated 2-item overlay highlight for the clicked city road segment.
      layerState._cityPickSet = draw.lines({
        id: `traffic:${instance}:city-pick`,
        clampTo: 'overlay',
        pickable: false,
        show: false,
      });
      layerState._lastAppliedCityAlpha = null;
      layerState._lastAppliedDetailAlpha = null;
      layerState._lastAppliedHeatOverAlpha = null;
      if (layerState._layerOpacity !== 1) applyLayerOpacity({ force: true });

      // Preset-aware dot styling: adopt the active post-FX style (persisted
      // style restore may run before layer registration, so read the dataset)
      // and follow StyleManager's gev:style-change event thereafter. Guarded
      // for non-browser contexts; bound once per page (init survives layer
      // destroy/re-register).
      if (typeof window !== 'undefined') {
        layerState._stylePreset =
          document?.documentElement?.dataset?.gevStyle || 'normal';
        const initialQuality = document?.documentElement?.dataset?.gevQuality;
        if (initialQuality) {
          layerState._qualityTier = initialQuality;
        }
        if (!layerState._windowListenersAbort) {
          const ac = new AbortController();
          layerState._windowListenersAbort = ac;
          const opts = { signal: ac.signal };
          window.addEventListener(
            'gev:style-change',
            (e) => {
              if (layerState._cockpitVision) return;
              parts.style.setStylePreset(e?.detail?.style);
            },
            opts,
          );
          window.addEventListener(
            'gev:vision-change',
            (e) => {
              layerState._cockpitVision = e?.detail?.cockpit === true;
              parts.style.setStylePreset(e?.detail?.style);
            },
            opts,
          );
          window.addEventListener(
            'gev:quality-change',
            (e) => parts.style.setQualityTier?.(e?.detail?.resolved),
            opts,
          );
          layerState._styleListenerBound = true;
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
      layerState._flowViewChecked = false;
      layerState._detailFlowViewChecked = false;
      layerState._cityFlowViewChecked = false;
      layerState._detailBoundsCommitted = false;
      layerState._retryAttempts = 0;
      layerState._roadRetryStopped = false;
      layerState._retryDelayMs = 1500;
      layerState._cityLastRequestAt = 0;
      layerState._ascentFadeStartedAt = 0;
      layerState._detailWasReady = false;
      layerState._detailReadyAt = 0;
      layerState._crossfadeRamping = false;
      layerState._surfaceFrameRemover = observeTrafficSurface(viewer);
      // Defer detail metadata while the city view needs only flow tiles.
      const initialAlt = parts.viewport?.getCameraAltitude?.() ?? 0;
      const needsPrefetch =
        resolveRoadMode(layerState._roadMode, true, layerState._roadModes) !==
        DIRECT_FLOW_MODE;
      if (needsPrefetch) {
        if (
          parts.flow?.canShowCityFlow?.() &&
          initialAlt > ACTIVATION_ALTITUDE
        ) {
          layerState._deferredPrefetch = true;
        } else {
          layerState._deferredPrefetch = false;
          source.prefetch?.();
        }
      }
      parts.animation.syncRenderDemand();
      layerState._lastAnimTime = 0;
      if (layerState._dotSet) layerState._dotSet.show = layerState._showDots;
      parts.cityPick?.beginInteraction?.(viewer);
      syncCrossfade(initialAlt);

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

      try {
        layerState._moveStartRemover = camera.on('moveStart', () =>
          parts.viewport.onCameraMoveStart(),
        );
      } catch {
        layerState._moveStartRemover = null;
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
        parts.viewport.onCameraChanged({ immediate: true });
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
          layerState._cityActive ||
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
      parts.cityPick?.endInteraction?.();
      layerState._enabled = false;
      layerState._cameraMoving = false;
      layerState._flowViewChecked = false;
      layerState._detailFlowViewChecked = false;
      layerState._cityFlowViewChecked = false;
      layerState._detailBoundsCommitted = false;
      layerState._deferredPrefetch = false;
      layerState._detailFlow = false;
      layerState._ascentFadeStartedAt = 0;
      layerState._detailWasReady = false;
      layerState._detailReadyAt = 0;
      layerState._crossfadeRamping = false;
      parts.animation.syncRenderDemand();
      clearTimeout(layerState._fetchTimeout);
      clearTimeout(layerState._cityCooldownTimer);
      layerState._cityCooldownTimer = null;
      clearInterval(layerState._enableKickTimer);
      layerState._enableKickTimer = null;
      clearTimeout(layerState._retryTimer);
      layerState._retryTimer = null;
      layerState._retryDelayMs = 1500;
      parts.ingestion.cancelActiveFetch();
      layerState._loadGeneration++;
      layerState._fetching = false;
      layerState._cityFetching = false;
      layerState._volumeCapRefreshPending = false;
      layerState._flowPending = 0;
      layerState._roadError = null;
      parts.animation?.clearDots?.();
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
      if (layerState._citySet) layerState._citySet.show = false;
      if (layerState._cityPickSet) layerState._cityPickSet.show = false;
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
      layerState._volumeCap = next;
      pruneRoadTileCache(layerState._tileCache, {
        maxEntries: next?.tileCacheMaxEntries,
        maxBytes: next?.tileCacheMaxBytes,
      });
      source.setFlowCacheLimits?.({
        maxEntries: next?.tileCacheMaxEntries,
        maxCacheBytes: next?.tileCacheMaxBytes,
      });
      if (!layerState._enabled) return;
      if (layerState._cityActive && layerState._citySegments) {
        parts.rendering.rerenderCityOverview();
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
      parts.rendering?.removeHeatLines?.();
      parts.rendering?.clearCityOverview?.({ resetCooldown: true });
      layerState._tileCache.clear();
      resetFlowTileCache();
      layerState._count = 0;
      layerState._lastUpdate = null;
      return true;
    },

    /**
     * Permanently tear down the layer. Disables it, lets the dots',
     * heat-lines', and city draw sets go, and clears the tile cache.
     *
     * @param {Cesium.Viewer} viewer - The Cesium viewer instance.
     */
    destroy(viewer) {
      this.disable(viewer);
      parts.rendering?.removeHeatLines?.();
      parts.rendering?.clearCityOverview?.({ resetCooldown: true });
      layerState._dotSet?.dispose();
      layerState._dotSet = null;
      layerState._heatSet?.dispose();
      layerState._heatSet = null;
      layerState._heatOverSet?.dispose();
      layerState._heatOverSet = null;
      layerState._citySet?.dispose();
      layerState._citySet = null;
      layerState._cityPickSet?.dispose();
      layerState._cityPickSet = null;
      layerState._windowListenersAbort?.abort();
      layerState._windowListenersAbort = null;
      layerState._styleListenerBound = false;
      layerState._qualityListenerBound = false;
      layerState._tileCache.clear();
      resetFlowTileCache();
      layerState._count = 0;
      layerState._cityCount = 0;
      layerState._lastUpdate = null;
      layerState._viewer = null;
    },
  };

  return {
    methods,
    applyLayerOpacity,
    syncCrossfade,
    prefetchDetailMetadata,
  };
}
