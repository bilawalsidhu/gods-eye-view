import { TRAFFIC_TIMING_ENABLED } from './policy.js';
import { createStyle } from './style.js';
import { createTiming } from './timing.js';
import { createModel } from './model.js';
import { createIngestion } from './ingestion.js';
import { createAnimation } from './animation.js';
import { createViewport } from './viewport.js';
import { createFlow } from './flow.js';
import { createRendering } from './rendering.js';
import { createJamCallouts } from './jamCallouts.js';
import { createControls } from './controls.js';
import { createLifecycle } from './lifecycle.js';
import { createRetention } from './retention.js';
import { createState } from './state.js';

/** Construct one layer with its own scene state and supplied application services. */
export function createTrafficLayer({ services, source, detailHooks = null }) {
  if (
    ![
      'requestRoads',
      'getStatus',
      'fetchFlowForBounds',
      'getFlowSessionStats',
      'resetFlowTileCache',
    ].every((key) => typeof source?.[key] === 'function')
  )
    throw new TypeError('A traffic source is required');
  const state = createState({ services, source });
  state._detailHooks =
    detailHooks && typeof detailHooks === 'object' ? detailHooks : null;
  const parts = {};
  const context = { state, services, parts, source };
  parts.style = createStyle(context);
  parts.timing = createTiming(context);
  parts.model = createModel(context);
  parts.ingestion = createIngestion(context);
  parts.animation = createAnimation(context);
  parts.viewport = createViewport(context);
  parts.flow = createFlow(context);
  parts.retention = createRetention(context);
  parts.rendering = createRendering(context);
  parts.jamCallouts = createJamCallouts(context);
  parts.controls = createControls(context);
  parts.lifecycle = createLifecycle(context);
  state._parseRoads = TRAFFIC_TIMING_ENABLED
    ? (data, trace, parsedBySource) =>
        trace
          ? parts.timing.parseRoadsTimed(data, trace, parsedBySource)
          : parts.model.parseRoads(data, trace, parsedBySource)
    : parts.model.parseRoads;

  state._loadRoadsForBounds = TRAFFIC_TIMING_ENABLED
    ? parts.timing.loadRoadsForBoundsTimed
    : parts.ingestion.loadRoadsForBounds;

  const setDetailOpacity = (alpha) => {
    const prevVisible = state._enabled && !(state._detailOpacity <= 0.02);
    const next = Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 1));
    state._detailOpacity = next;
    const visible = state._enabled && next > 0.02;
    if (state._dotSet) {
      state._dotSet.setOptions?.({ alpha: next });
      state._dotSet.show = visible && state._showDots;
    }
    if (state._heatSet) {
      state._heatSet.setOptions?.({ alpha: next });
      state._heatSet.show = visible && state._heatLineCount > 0;
    }
    if (state._heatOverSet) {
      const pulse = state._heatAlphaModulated
        ? state._detailHeatPulseFactor
        : 1;
      state._heatOverSet.setOptions?.({ alpha: next * pulse });
      state._heatOverSet.show = visible && state._heatLineCount > 0;
    }
    if (visible !== prevVisible) {
      parts.animation.syncRenderDemand();
    }
    return true;
  };

  const hasDetailContent = () =>
    state._dots.length > 0 || state._heatLineCount > 0;

  const getDetailState = () => ({
    hasDetail: hasDetailContent(),
    dotCount: state._dots.length,
    heatLineCount: state._heatLineCount,
    roadCount: state._roads.length,
    liveMode: state._liveMode === true,
    fetching: state._fetching === true,
    flowPending: state._flowPending,
    flowError: state._flowError,
    flowStale: state._flowStale === true,
    flowOldestTileAt: state._flowOldestTileAt,
    roadError: state._roadError,
    roadSource: state._roadSource,
    bucketCounts: { ...state._bucketCounts },
    closedRoads: state._closedRoads,
    lastRenderAltitude: state._lastRenderAltitude,
    qualityTier: state._qualityTier,
    stylePreset: state._stylePreset,
    presetDots: state._presetDots,
    volumeCap: state._volumeCap ?? null,
    showDots: state._showDots,
    showLines: state._showLines,
  });

  const clearDetail = () => {
    clearTimeout(state._fetchTimeout);
    clearTimeout(state._retryTimer);
    state._retryTimer = null;
    parts.ingestion.cancelActiveFetch();
    state._loadGeneration++;
    state._fetching = false;
    state._flowPending = 0;
    state._roadError = null;
    state._flowStale = false;
    state._flowOldestTileAt = null;
    parts.animation.clearDots();
    state._lastBounds = null;
    state._lastViewCenter = null;
  };

  return Object.assign(
    {},
    parts.controls.methods,
    parts.lifecycle.methods,
    parts.ingestion.methods,
    {
      setDetailOpacity,
      hasDetailContent,
      getDetailState,
      clearDetail,
      getTrafficTimingDiagnostics: parts.timing.getTrafficTimingDiagnostics,
      deriveTrafficFlowError: parts.flow.deriveTrafficFlowError,
      trafficFeedPresentation: parts.model.trafficFeedPresentation,
    },
  );
}

export { createTrafficSource } from './source.js';
