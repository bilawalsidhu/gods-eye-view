import {
  normalizeRoadMode,
  resolveRoadMode,
  roadModesSimulate,
  trafficSourceLabel,
} from './roadModes.js';
import {
  trafficBucketTier,
  trafficStyleProfile,
} from '../../data/trafficPresetStyle.js';
import {
  ACTIVATION_ALTITUDE,
  CITY_OVERVIEW_FRESH_MS,
  TRAFFIC_TIMING_ENABLED,
  VEHICLE_SCALE_BY_DISTANCE,
  VEHICLE_TRUE_SIZE_M,
} from './policy.js';
import { spriteScaleForPixelSize, TRAFFIC_DOT_STYLES } from './sprites.js';
import { stableSampleHash } from '../../data/detectionCohort.js';
import { cssMetersPerPixel, iconDrawnPx } from '../../data/iconTrueSize.js';
import { t, translateKnown } from '../../i18n/index.js';
import { canvasOf, findCamera, findFrame } from '../../render/rendererOf.js';
import { citySegmentToRecord, trafficAnalystRecords } from './records.js';
import { hypot3 } from '../../geo/vector.js';

/** Street-level ambient bracket alpha multiplier (close zoom <= 350 m). */
const BRACKET_ALPHA_NEAR = Object.freeze({
  veh_jam: 1.0,
  veh_slow: 0.96,
  veh_free: 0.92,
  veh_nodata: 0.72,
  vehicle: 0.88,
});
/** City-overview ambient bracket alpha floor (>= 1200 m) to prevent freeway hash. */
const BRACKET_ALPHA_FAR = Object.freeze({
  veh_jam: 0.85,
  veh_slow: 0.58,
  veh_free: 0.36,
  veh_nodata: 0.28,
  vehicle: 0.38,
});
const BRACKET_TAPER_NEAR_M = 350;
const BRACKET_TAPER_FAR_M = 1200;
const BRACKET_DAYLIGHT_CASING_MAX_M = 450;
const DOT_BRACKET_HALF_W_PX = 8;
const DOT_BRACKET_HALF_H_PX = 6;
const VEHICLE_BRACKET_MIN_HALF_PX = 6;
const VEHICLE_BRACKET_MAX_HALF_PX = 48;

/**
 * Smoothly taper vehicle bracket opacity with camera altitude so close-up
 * street reticles stay crisp while city-scale freeways stay calm (jammed
 * corridors stay prominent).
 * @param {string|undefined} tier
 * @param {number|undefined} camHeight Camera altitude (m).
 * @returns {number}
 */
export function trafficBracketAlphaForAltitude(tier, camHeight) {
  const key = tier || 'vehicle';
  const nearAlpha = BRACKET_ALPHA_NEAR[key] ?? BRACKET_ALPHA_NEAR.vehicle;
  if (!Number.isFinite(camHeight) || camHeight <= BRACKET_TAPER_NEAR_M) {
    return nearAlpha;
  }
  const farAlpha = BRACKET_ALPHA_FAR[key] ?? BRACKET_ALPHA_FAR.vehicle;
  if (camHeight >= BRACKET_TAPER_FAR_M) return farAlpha;
  const u =
    (camHeight - BRACKET_TAPER_NEAR_M) /
    (BRACKET_TAPER_FAR_M - BRACKET_TAPER_NEAR_M);
  return nearAlpha + (farAlpha - nearAlpha) * u;
}

function vehicleDistanceScale(camPos, pos) {
  if (!camPos || !pos) return VEHICLE_SCALE_BY_DISTANCE.nearValue;
  const dx = camPos.x - pos.x;
  const dy = camPos.y - pos.y;
  const dz = camPos.z - pos.z;
  const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const { near, nearValue, far, farValue } = VEHICLE_SCALE_BY_DISTANCE;
  if (dist <= near) return nearValue;
  if (dist >= far) return farValue;
  const t = (dist - near) / (far - near);
  return nearValue + (farValue - nearValue) * t;
}

export function createControls({ state: layerState, parts, source }) {
  /** One status line: feed, drawn road source, then degraded-coverage notes. */
  function roadStatusLabel(feed) {
    const source = layerState._roadSource;
    if (layerState._roadError)
      return t('UNAVAILABLE · {source} · Roads unavailable', { source });
    const notes = feed.loadingLabel ? [feed.loadingLabel] : [];
    if ((!layerState._liveMode && feed.mode !== 'live') || feed.error)
      notes.push(t('Roads: {source}', { source }));
    // Only a simulation-capable source can fall back to other roads.
    const requested = roadModesSimulate(layerState._roadModes)
      ? layerState._roadMode
      : resolveRoadMode(layerState._roadMode, true, layerState._roadModes);
    if (
      !layerState._liveMode &&
      ['tomtom', 'hybrid'].includes(requested) &&
      roadModesSimulate(layerState._roadModes)
    )
      notes.push(
        layerState._flowStatusUnavailable
          ? requested === 'tomtom'
            ? t(
                'TomTom roads unavailable while the traffic service is unreachable',
              )
            : t('Hybrid unavailable while the traffic service is unreachable')
          : requested === 'tomtom'
            ? t('TomTom roads need a TomTom key')
            : t('Hybrid needs a TomTom key'),
      );
    if (layerState._surfacePending)
      notes.push(t('Local surface still loading'));
    // The warning is a road-source message (source.js marks the known ones).
    if (layerState._roadWarning)
      notes.push(translateKnown(layerState._roadWarning));
    else if (layerState._roadPartial) notes.push(t('Partial coverage'));
    if (layerState._detailError) notes.push(t('Detailed roads unavailable'));
    else if (layerState._detailLimited)
      notes.push(t('Reduced detail coverage'));
    return notes.join(' · ');
  }

  const { getFlowSessionStats } = source;

  const methods = {
    id: 'traffic',

    name: 'Street Traffic',

    icon: '🚗',

    source: source?.label ?? trafficSourceLabel(layerState._roadModes),

    /** @type {number} Zero — layer is self-managed via camera listener + preRender */
    updateInterval: 0,

    /**
     * Update user-adjustable parameters (road source, row toggles, density and
     * speed scaling).
     *
     * @param {Object}  [params]
     * @param {'tomtom'|'osm'|'hybrid'|null} [params.roadMode] - Road source; null = default; outside the host's modes = ignored.
     * @param {boolean} [params.lines] - Draw flow-colored road lines (live mode).
     * @param {boolean} [params.dots]  - Draw the moving dots.
     * @param {number}  [params.densityScale] - Dot density multiplier (clamped 0.2–2.5).
     * @param {number}  [params.speedScale]   - Dot speed multiplier (clamped 0.3–3.0).
     * @param {{origin?:string}} [options] - Intent origin; restores never beat `?trafficRoads=`.
     */
    setParams(params = {}, { origin } = {}) {
      const previousDensity = layerState._densityScale;
      const previousSpeed = layerState._speedScale;
      if (
        Object.hasOwn(params, 'roadMode') &&
        (params.roadMode === null ||
          normalizeRoadMode(params.roadMode, layerState._roadModes))
      ) {
        const explicit = ['user', 'voice', 'tool'].includes(origin);
        const mode =
          !explicit && layerState._roadModeUrlOverride
            ? layerState._roadModeUrlOverride
            : params.roadMode;
        if (explicit) layerState._roadModeUrlOverride = null;
        if (mode !== layerState._roadMode) {
          layerState._roadMode = mode;
          // Redraw from scratch: a different source means different roads.
          parts.ingestion.cancelActiveFetch();
          clearTimeout(layerState._retryTimer);
          layerState._retryTimer = null;
          layerState._loadGeneration++;
          layerState._fetching = false;
          layerState._cityFetching = false;
          layerState._lastBounds = null;
          layerState._lastViewCenter = null;
          parts.animation.clearDots();
          parts.rendering?.clearCityOverview?.({ resetCooldown: true });
          if (layerState._enabled)
            parts.viewport.onCameraChanged({ immediate: true });
        }
      }
      // Migrate removed pulse-flow param onto unified glow lines.
      const linesParam =
        typeof params.lines === 'boolean'
          ? params.lines
          : params.lineStyle === 'pulse'
            ? true
            : undefined;
      if (
        typeof linesParam === 'boolean' &&
        linesParam !== layerState._showLines
      ) {
        layerState._showLines = linesParam;
        if (layerState._enabled) {
          parts.style?.restyleDotsInPlace?.();
        }
      }
      if (
        typeof params.dots === 'boolean' &&
        params.dots !== layerState._showDots
      ) {
        layerState._showDots = params.dots;
        // Hidden dots are kept, so showing them again is instant.
        if (layerState._enabled && layerState._dotSet)
          layerState._dotSet.show = params.dots;
        parts.animation.syncRenderDemand();
        if (layerState._viewer)
          findFrame(layerState._viewer)?.requestRender?.('traffic');
      }
      if (typeof params.densityScale === 'number') {
        layerState._densityScale = Math.max(
          0.2,
          Math.min(2.5, params.densityScale),
        );
      }
      if (typeof params.speedScale === 'number') {
        layerState._speedScale = Math.max(
          0.3,
          Math.min(3.0, params.speedScale),
        );
      }
      if (layerState._speedScale !== previousSpeed) {
        const ratio = layerState._speedScale / previousSpeed;
        for (const dot of layerState._dots) {
          dot.baseMps *= ratio;
          dot.mps *= ratio;
          dot.dirty = true;
        }
        parts.animation?.flushDirtyDots?.();
      }
      const rawDotStyle =
        params.dotStyle === 'streaks' ? 'dots' : params.dotStyle;
      const nextDotStyle =
        rawDotStyle === 'vehicles' && !layerState._vehicleSprites
          ? 'dots'
          : rawDotStyle;
      if (
        TRAFFIC_DOT_STYLES.includes(nextDotStyle) &&
        nextDotStyle !== layerState._dotStyle
      ) {
        layerState._dotStyle = nextDotStyle;
        parts.style?.restyleDotsInPlace?.(true);
      }
      if (
        layerState._densityScale !== previousDensity &&
        layerState._enabled &&
        layerState._roads.length
      )
        parts.rendering.renderRoadsForAltitude(
          layerState._roads,
          layerState._lastRenderAltitude,
          'Density',
        );
      // Live-mode treatment of roads TomTom has no flow data for:
      // 'sim' (default) keeps them as today's white ambient dots — colored =
      // real data, white = simulation; 'hide' spawns nothing on them (strict
      // data-integrity view). Owner-explorable; re-render applies on the next
      // camera-driven load.
      if (params.uncoveredRoads === 'sim' || params.uncoveredRoads === 'hide') {
        layerState._uncoveredMode = params.uncoveredRoads;
      }
      // Jam-viz prototype toggle (owner A/B): 'none' = shipped main behavior;
      // live mode only, applies on the next camera-driven load like the
      // uncoveredRoads param above.
      if (['none', 'density', 'heatline', 'both'].includes(params.jamViz)) {
        layerState._jamViz = params.jamViz;
      }
      // Preset-aware dot styling kill switch (owner A/B): 'off' forces the
      // shipped palette under every post-FX preset. Applies immediately via
      // in-place restyle — no refetch — so A/B legs share identical dots.
      if (params.presetDots === 'on' || params.presetDots === 'off') {
        if (params.presetDots !== layerState._presetDots) {
          layerState._presetDots = params.presetDots;
          parts.style.restyleDotsInPlace();
        }
      }
    },

    /**
     * Return the current user-adjustable parameters.
     * @returns {{roadMode:string|null, lines:boolean, dots:boolean,
     *   densityScale:number, speedScale:number}}
     */
    getParams() {
      return {
        roadMode: layerState._roadMode,
        lines: layerState._showLines,
        dots: layerState._showDots,
        dotStyle: layerState._dotStyle,
        densityScale: layerState._densityScale,
        speedScale: layerState._speedScale,
        uncoveredRoads: layerState._uncoveredMode,
        jamViz: layerState._jamViz,
        presetDots: layerState._presetDots,
      };
    },

    /**
     * Street Traffic row chips: a road-source chip per offered mode (none for
     * a single mode), then Lines and Dots toggles while live flow colors them.
     */
    getRowControls() {
      // At City band only arterial flow lines exist; street marker & line
      // toggles apply once the camera is in District (or street roads are active).
      const inCityBand =
        (layerState._band != null && layerState._band <= 5) ||
        ((layerState._cityActive || layerState._cityFetching) &&
          !layerState._roads.length);
      if (inCityBand) return { chips: [], segmented: null };
      const modes = layerState._roadModes;
      const selected =
        layerState._roadMode ||
        resolveRoadMode(null, layerState._liveMode, modes);
      const live = layerState._liveMode;
      const titles = {
        tomtom: live
          ? t('TomTom roads only, each with its live flow')
          : t(
              'TomTom roads only, each with its live flow (needs a TomTom key)',
            ),
        osm: t('OpenStreetMap roads, with TomTom flow matched when available'),
        hybrid: live
          ? t('TomTom roads first; OpenStreetMap fills the rest, simulated')
          : t(
              'TomTom roads first; OpenStreetMap fills the rest, simulated (needs a TomTom key)',
            ),
      };
      // TomTom and OSM are provider names and stay as they are.
      const labels = { tomtom: 'TomTom', osm: 'OSM', hybrid: t('Hybrid') };
      const lines = {
        id: 'lines',
        label: t('Lines'),
        title: t('Road lines colored by live flow: green to red'),
        active: layerState._showLines,
        params: { lines: !layerState._showLines },
      };
      const dots = {
        id: 'dots',
        label: t('Markers'),
        title: live
          ? t('Moving traffic markers colored by live flow')
          : t('Moving traffic markers'),
        active: layerState._showDots,
        params: { dots: !layerState._showDots },
      };
      // Lines need live flow. Markers, once hidden (a live choice, a restore or
      // a share link), stay offered so they can always be shown again.
      const toggles = live ? [lines, dots] : layerState._showDots ? [] : [dots];
      const styleOptions = [
        {
          id: 'traffic-style-vehicles',
          label: t('Vehicles'),
          title: t('Top-down overhead micro-vehicles'),
          active: layerState._dotStyle === 'vehicles',
          params: { dotStyle: 'vehicles' },
        },
        {
          id: 'traffic-style-dots',
          label: t('Dots'),
          title: t('GPU-instanced moving dots'),
          active: layerState._dotStyle === 'dots',
          params: { dotStyle: 'dots' },
        },
      ];
      return {
        chips: [
          ...(modes.length > 1
            ? modes.map((mode) => ({
                id: `roads-${mode}`,
                label: labels[mode],
                title: titles[mode],
                active: mode === selected,
                params: { roadMode: mode },
              }))
            : []),
          ...toggles,
        ],
        segmented:
          layerState._showDots && layerState._vehicleSprites
            ? {
                id: 'traffic-style',
                label: t('Style'),
                ariaLabel: t('Traffic visual style'),
                options: styleOptions,
              }
            : null,
      };
    },

    /**
     * Return compact, thinned detection brackets for moving dots plus stable
     * corridor-anchored `JAM` callouts (rebuilt only on road/flow updates).
     *
     * @param {Object}  [options]
     * @param {number}  [options.maxCount] - Maximum objects to return (defaults to all).
     * @returns {Array<{position:{x:number, y:number, z:number}, id:string, type:string}>}
     */
    getDetectableObjects(options = {}) {
      const result = (layerState._detectResult ??= []);
      result.length = 0;
      const detailOpacity =
        (Number.isFinite(layerState._layerOpacity)
          ? layerState._layerOpacity
          : 1) *
        (Number.isFinite(layerState._detailEffAlpha)
          ? layerState._detailEffAlpha
          : 1);
      if (
        !layerState._enabled ||
        (layerState._band != null && layerState._band <= 5) ||
        detailOpacity < 0.5
      )
        return result;
      const liveMode = layerState._liveMode === true;
      const jamCallouts =
        liveMode && (layerState._showDots || layerState._showLines)
          ? layerState._jamCallouts || []
          : [];
      const dotsVisible = layerState._showDots && layerState._dots.length > 0;
      if (!dotsVisible && !jamCallouts.length) return result;

      const maxCount = Number.isFinite(options.maxCount)
        ? Math.max(1, Math.floor(options.maxCount))
        : Infinity;
      const dotMax = Math.max(0, maxCount - jamCallouts.length);

      if (dotsVisible && dotMax > 0) {
        const total = layerState._dots.length;
        const threshold =
          dotMax >= total
            ? 0x100000000
            : Math.floor((0x100000000 * dotMax) / total);
        const pool = (layerState._detectPool ??= []);
        const now = layerState._gpuDots ? Date.now() : 0;
        const isVehicles = layerState._dotStyle === 'vehicles';
        const camPose = layerState._viewer
          ? findCamera(layerState._viewer)?.pose?.()
          : null;
        const rawCamHeight = camPose?.height;
        const viewGroundH = Number.isFinite(layerState._viewHeightEstimate)
          ? layerState._viewHeightEstimate
          : 0;
        const camAgl = Number.isFinite(rawCamHeight)
          ? Math.max(0, rawCamHeight - viewGroundH)
          : undefined;
        const viewportH =
          isVehicles && camPose
            ? canvasOf(layerState._viewer)?.clientHeight || 0
            : 0;
        const camPos = camPose?.position || null;
        const bracketCasing = Boolean(
          layerState._stylePreset === 'normal' &&
          Number.isFinite(camAgl) &&
          camAgl < BRACKET_DAYLIGHT_CASING_MAX_M,
        );

        for (let i = 0; i < total; i++) {
          const dot = layerState._dots[i];
          if (dot.point?.show === false) continue;
          const hash = stableSampleHash('traffic', dot.id);
          if (threshold < 0x100000000 && hash >= threshold) continue;
          const tier = liveMode
            ? trafficBucketTier(dot.bucket || 'sim')
            : undefined;
          const bracketAlpha = trafficBracketAlphaForAltitude(tier, camAgl);

          const pos = layerState._gpuDots
            ? parts.animation?.syncDotPosition?.(dot, now) || dot.point.pos
            : dot.point.pos;
          if (!pos) continue;

          let halfW = DOT_BRACKET_HALF_W_PX;
          let halfH = DOT_BRACKET_HALF_H_PX;
          if (isVehicles && camPose && viewportH > 0) {
            const basePx = Math.max(
              dot.icon?.size?.[0] || 20,
              dot.icon?.size?.[1] || 20,
            );
            const scale =
              dot.icon?.scale ||
              spriteScaleForPixelSize('vehicles', dot.nominalSize);
            const symPx = basePx * scale * vehicleDistanceScale(camPos, pos);
            const trueSizeM = layerState._iconTrueSize
              ? dot.icon?.trueSizeM || VEHICLE_TRUE_SIZE_M
              : 0;
            const mpp =
              trueSizeM > 0 ? cssMetersPerPixel(camPose, pos, viewportH) : 0;
            const drawnPx =
              mpp > 0 ? iconDrawnPx(symPx, trueSizeM, mpp) : symPx;
            const half = Math.max(
              VEHICLE_BRACKET_MIN_HALF_PX,
              Math.min(
                VEHICLE_BRACKET_MAX_HALF_PX,
                Math.ceil(drawnPx * 0.4) + 3,
              ),
            );
            halfW = half;
            halfH = half;
          }

          const slot = result.length;
          let entry = pool[slot];
          if (!entry) {
            entry = {
              position: null,
              sourceId: 0,
              id: '',
              metric: '',
              type: 'VEH',
              tier: undefined,
              salience: 0,
              depthTested: true,
              bracketHalfWidth: halfW,
              bracketHalfHeight: halfH,
              bracketAlpha: 1,
              bracketCasing: false,
            };
            pool[slot] = entry;
          }
          entry.position = pos;
          entry.sourceId = dot.id;
          // Individual dots are bracket-only (corridor callouts carry JAM text).
          entry.id = '';
          entry.metric = '';
          entry.type = 'VEH';
          entry.tier = tier;
          entry.salience = 0;
          entry.depthTested = true;
          entry.bracketHalfWidth = halfW;
          entry.bracketHalfHeight = halfH;
          entry.bracketAlpha = bracketAlpha * detailOpacity;
          entry.bracketCasing = bracketCasing;
          result.push(entry);
          if (result.length >= dotMax) break;
        }
      }

      // Append corridor-anchored JAM callouts last so they are never sampled out.
      const jamPool = (layerState._jamDetectPool ??= []);
      for (let i = 0; i < jamCallouts.length && result.length < maxCount; i++) {
        const callout = jamCallouts[i];
        if (detailOpacity >= 0.999) {
          result.push(callout);
        } else {
          let entry = jamPool[i];
          if (!entry) {
            entry = { ...callout };
            jamPool[i] = entry;
          } else {
            Object.assign(entry, callout);
          }
          entry.bracketAlpha =
            (Number.isFinite(callout.bracketAlpha)
              ? callout.bracketAlpha
              : 0.92) * detailOpacity;
          result.push(entry);
        }
      }
      return result;
    },

    /** Visit stable dot identities and their owning geometry without allocating snapshots. */
    visitMotionDots(visitor) {
      const now = layerState._gpuDots ? Date.now() : 0;
      for (let i = 0; i < layerState._dots.length; i++) {
        const dot = layerState._dots[i];
        if (layerState._gpuDots) parts.animation?.syncDotPosition?.(dot, now);
        visitor(dot.id, dot.road.key, dot.point, dot.road);
      }
    },

    /**
     * Return current layer statistics for UI status chips.
     * `mode` is the CONFIGURED source — 'live' (a TomTom key is present) or
     * 'sim' (keyless simulation, which the manager renders as a FALLBACK chip);
     * `error` carries this instant's health, so a live-configured layer whose
     * flow feed went down reads DEGRADED with the reason instead of a stale
     * LIVE coverage number. `flowCoveragePct` is shown dots on matched roads /
     * all shown dots (0–100 int, kept within 1–99 while both kinds are shown),
     * excluding closures; `tilesFetched` counts flow-tile requests
     * issued to the proxy this session (decode-cache hits excluded).
     * @returns {{count:number, lastUpdate:number|null, loading:boolean,
     *   mode:'live'|'sim', error:string|null, flowCoveragePct:number,
     *   tilesFetched:number}}
     */
    getLoadingDiagnostics() {
      let movingWaypoints = 0,
        maxResidualM = 0;
      for (const road of layerState._roads) {
        if (!road.heightMoving) continue;
        for (let i = 0; i < road.waypoints.length; i++) {
          const a = road.waypoints[i],
            b = road.targetWaypoints[i];
          const residual = hypot3(a.x - b.x, a.y - b.y, a.z - b.z);
          if (residual >= 0.01) movingWaypoints++;
          maxResidualM = Math.max(maxResidualM, residual);
        }
      }
      return {
        fetching: Boolean(layerState._fetching),
        flowPending: layerState._flowPending,
        surfaceRefining: Boolean(layerState._surfaceRefining),
        populationPending: Boolean(layerState._populationPending),
        heightPending: Boolean(layerState._heightPending),
        generation: layerState._loadGeneration,
        surfaceRevision: layerState._surfaceRevision,
        lastPaintStage: layerState._lastPaintStage || null,
        movingWaypoints,
        maxResidualM,
      };
    },

    /** The drawn road segments as plain records (records.js). */
    getAnalystRecords(maxCount = Infinity) {
      return trafficAnalystRecords(layerState, maxCount);
    },

    /** Direct O(1) Context card record lookup for a selected/refreshed road segment. */
    getContextRecord(id) {
      if (!layerState._enabled || id == null) return null;
      const key = String(id);
      const citySeg = layerState._cityDrawnById?.get?.(key);
      if (citySeg) return citySegmentToRecord(citySeg, layerState);
      if (layerState._citySelectedSegment?.id === key)
        return citySegmentToRecord(layerState._citySelectedSegment, layerState);
      return (
        trafficAnalystRecords(layerState).find((rec) => rec.id === key) || null
      );
    },

    /** Whether a city arterial road segment (or specific `id`) is selected. */
    isSelected(id) {
      return parts.cityPick?.isSelected?.(id) === true;
    },

    /** Clear any selected city arterial segment highlight (called on card close). */
    clearSelection(id) {
      parts.cityPick?.clearSelection?.(id);
    },

    /** Whether the configured source can render city-scale arterial flow. */
    canShowCityFlow() {
      return parts.flow?.canShowCityFlow?.() === true;
    },

    /** Note whether Smart Layers currently manages this layer. */
    setAutoManaged(managed) {
      const next = Boolean(managed);
      if (next === layerState._autoManaged) return;
      layerState._autoManaged = next;
    },

    /** Update Smart Layers' adaptive activity tier (`low`|`balanced`|`high`|`ultra`). */
    setActivityTier(tier) {
      const next = typeof tier === 'string' && tier ? tier : null;
      if (next === layerState._activityTier) return;
      layerState._activityTier = next;
      if (layerState._enabled && layerState._cityActive) {
        parts.rendering.rerenderCityOverview();
      }
    },

    /** Compose layer-wide opacity multiplier with cross-fade and jam pulse. */
    setLayerOpacity(opacity) {
      const next = Number.isFinite(opacity)
        ? Math.max(0, Math.min(1, opacity))
        : 1;
      if (Object.is(next, layerState._layerOpacity)) return;
      layerState._layerOpacity = next;
      parts.lifecycle?.applyLayerOpacity?.({ force: true });
    },

    getStats() {
      // Outstanding flow work counts as loading: the paint race can leave a
      // TomTom request in flight after the roads have settled, and the shared
      // loading batch has to stay open long enough to announce its failure.
      const loading =
        layerState._fetching ||
        layerState._flowPending > 0 ||
        Boolean(layerState._surfaceRefining) ||
        Boolean(layerState._populationPending) ||
        Boolean(layerState._heightPending);
      const showingCitySummary = Boolean(
        layerState._cityActive &&
        (!layerState._roads.length ||
          layerState._cityEffAlpha > layerState._detailEffAlpha ||
          (layerState._band != null && layerState._band <= 5)),
      );
      const activeCount = showingCitySummary
        ? layerState._cityCount
        : layerState._count;
      const activeBuckets = showingCitySummary
        ? layerState._cityBucketCounts
        : layerState._bucketCounts;
      const activeClosed = showingCitySummary
        ? layerState._cityClosedRoads
        : layerState._closedRoads;
      const { free, slow, jam, sim } = activeBuckets;
      const matched = free + slow + jam;
      // The label reads 0 as "no matches" and 100 as nothing simulated, so
      // rounding must not reach either while both kinds of dot are shown.
      const flowCoveragePct =
        matched + sim > 0
          ? Math.min(
              sim > 0 ? 99 : 100,
              Math.max(
                matched > 0 ? 1 : 0,
                Math.round((100 * matched) / (matched + sim)),
              ),
            )
          : 0;
      const cityStale =
        showingCitySummary &&
        (layerState._cityFlowStale ||
          (layerState._cityLastUpdatedAt > 0 &&
            Date.now() - layerState._cityLastUpdatedAt >=
              CITY_OVERVIEW_FRESH_MS));
      const stale = showingCitySummary ? cityStale : layerState._flowStale;
      const oldestTileAt = showingCitySummary
        ? (layerState._cityOldestTileAt ?? null)
        : (layerState._flowOldestTileAt ?? null);
      const canSimulate = roadModesSimulate(layerState._roadModes);
      const scaleChecked = showingCitySummary
        ? layerState._cityFlowViewChecked
        : layerState._detailFlowViewChecked;
      const scaleFlow = showingCitySummary
        ? layerState._cityFlow
        : layerState._detailFlow;
      const awaitingCoverage = Boolean(
        layerState._enabled &&
        (layerState._cameraMoving || !scaleChecked || !scaleFlow),
      );
      const feed = parts.model.trafficFeedPresentation({
        liveMode: layerState._liveMode,
        fetching: loading,
        awaitingCoverage,
        flowError: layerState._flowError,
        stale,
        coveragePct: flowCoveragePct,
        statusUnavailable: layerState._flowStatusUnavailable,
        roadSource: layerState._roadSource,
        canSimulate,
        statusKnown: Boolean(layerState._flowStatusKnown),
      });
      return {
        count: activeCount,
        motion: { ...layerState._motion },
        surfaceBudgetOmitted: layerState._surfaceBudgetOmitted || 0,
        lastUpdate: layerState._lastUpdate,
        recordsRevision: layerState._flowRevision,
        loading,
        mode: feed.mode,
        // Cached proxy tiles (TomTom budget spent or upstream failing): the
        // manager reads this as stale and shows their age. Any error (flow, roads, detail) reads
        // DEGRADED instead.
        stale: Boolean(
          layerState._liveMode &&
          stale &&
          !(
            layerState._roadError ||
            layerState._roadWarning ||
            layerState._detailError ||
            feed.error
          ),
        ),
        oldestTileAt,
        error:
          layerState._roadError ||
          layerState._roadWarning ||
          layerState._detailError ||
          feed.error,
        roadBounds: layerState._lastBounds,
        surfacePending: layerState._surfacePending || 0,
        roadWarning: layerState._roadWarning || null,
        detailError: layerState._detailError || null,
        detailLimited: Boolean(layerState._detailLimited),
        flowCoveragePct,
        tilesFetched: getFlowSessionStats().tilesFetched,
        ...(TRAFFIC_TIMING_ENABLED
          ? { trafficTiming: parts.timing.getTrafficTimingDiagnostics() }
          : {}),
        // Per-bucket rendered-dot counts (sim = white ambient). Drives the
        // qa-traffic color assertions and the sync-chip mode label below.
        flowBuckets: { ...activeBuckets },
        closedRoads: activeClosed,
        // Jam-viz prototype diagnostics (additive — harness contract untouched).
        heatLines: layerState._heatLineCount,
        cityOverview: Boolean(layerState._cityActive),
        cityLines: layerState._cityLineCount,
        cityZoom: layerState._cityZoom,
        cityEffAlpha: layerState._cityEffAlpha,
        detailEffAlpha: layerState._detailEffAlpha,
        citySelectedId: layerState._citySelectedId,
        jamCallouts: layerState._jamCallouts?.length || 0,
        jamViz: layerState._jamViz,
        dotStyle: layerState._dotStyle,
        gpuDots: Boolean(layerState._gpuDots),
        qualityTier: layerState._qualityTier,
        // Preset-styling diagnostics (additive): active style + profile.
        stylePreset: layerState._stylePreset,
        styleProfile:
          layerState._presetDots === 'on'
            ? trafficStyleProfile(layerState._stylePreset)
            : 'normal',
        // Sync-chip text: shown while busy, and flashed on its own for 1.5 s
        // after each completed load (ui.js _updateTrafficSyncChip semantics).
        // The settled flash carries NO progress number beside it — this label's
        // coverage figure is the chip's only percentage — so a label that ends
        // in one had better be the honest one. This is also where LIVE vs
        // SIMULATED mode is surfaced, and it must never imply a live feed the
        // layer does not have.
        roadMode: resolveRoadMode(
          layerState._roadMode,
          layerState._liveMode,
          layerState._roadModes,
        ),
        roadModeRequested: layerState._roadMode,
        roadSource: layerState._roadSource,
        source: layerState._roadSource,
        loadingLabel: roadStatusLabel(feed),
      };
    },
  };

  return { methods };
}
