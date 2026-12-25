import { flowBucket } from '../../data/trafficFlowStyle.js';
import { trafficStyleProfile } from '../../data/trafficPresetStyle.js';
import {
  DARK_CASING_ALPHA,
  DARK_CASING_PAD_PX,
  FLOW_LINE_CAP,
  GLOW_LINE_SPEC,
  HEAT_LINE_CAP,
  JAM_GLOW_PULSE_AMP,
  JAM_GLOW_PULSE_BASE,
  LOW_TIER_LINE_SPEC,
  TRAFFIC_TIMING_ENABLED,
  laneScaleForAltitude,
  trafficTierBudget,
} from './policy.js';
import { distance } from '../../geo/vector.js';
import { findCamera } from '../../render/rendererOf.js';

const DARK_CASING_STYLE = Object.freeze({
  kind: 'solid',
  color: Object.freeze([0, 0, 0, DARK_CASING_ALPHA]),
});

const BUCKET_RANK = Object.freeze({ jam: 0, slow: 1, free: 2 });

export function createRendering({ state: layerState, parts }) {
  /**
   * At high altitude only major roads render — shared by the render pass and
   * the late-flow glow-line rebuild so lines never mark roads without dots.
   * @param {Array} roads    - Parsed road objects.
   * @param {number} altitude - Camera altitude in meters.
   * @returns {Array} The roads visible at this altitude.
   */

  function visibleRoadsForAltitude(roads, altitude) {
    return altitude > 5000
      ? roads.filter(
          (r) =>
            r.type === 'motorway' || r.type === 'trunk' || r.type === 'primary',
        )
      : roads;
  }

  /** Take every road line down and reset any alpha modulation. */

  function removeHeatLines() {
    if (layerState._heatLineCount) {
      layerState._heatSet?.clear();
      layerState._heatOverSet?.clear();
      if (layerState._heatAlphaModulated) {
        const baseAlpha = layerState._detailOpacity ?? 1;
        layerState._heatOverSet?.setOptions?.({ alpha: baseAlpha });
        layerState._heatSet?.setOptions?.({ alpha: baseAlpha });
        layerState._heatAlphaModulated = false;
        layerState._detailHeatPulseFactor = 1;
      }
    }
    layerState._heatJam = [];
    layerState._heatJamStyle = null;
    layerState._heatLineCount = 0;
    parts.animation.syncRenderDemand?.();
  }

  /**
   * Rebuild the unified draped road-line underlay from live flow:
   *
   * - Deduplicates two-way roads sharing the same `waypoints` array, keeping
   *   the worst congestion bucket (`jam` > `slow` > `free`) to halve draped
   *   GroundPolyline instances on two-way streets.
   * - On Balanced/High/Ultra: batched `PolylineGlow` (`kind: 'glow'`) per
   *   bucket (normal alpha blending, never additive), with a batched dark
   *   `kind: 'solid'` casing underneath in mono (NVG/FLIR/noir) and CRT modes.
   *   Casing + free + slow draw in `_heatSet`; jam draws on top in
   *   `_heatOverSet` and pulses O(1) via set alpha while dots hold the loop.
   * - On Low tier: single-primitive `kind: 'solid'` lines (no glow shader, no
   *   casing, no pulse), capped at `low.flowLineCap`.
   *
   * @param {Array} roads - Road objects visible in the current render.
   */

  function rebuildHeatLines(roads) {
    if (
      !layerState._viewer ||
      !layerState._heatSet ||
      !layerState._liveMode ||
      !parts.style.heatlineOn()
    ) {
      removeHeatLines();
      return;
    }
    const showAllBuckets = Boolean(layerState._showLines);
    const lowTier = layerState._qualityTier === 'low';
    const budget = trafficTierBudget(layerState._qualityTier);
    const volumeLineCap = showAllBuckets
      ? layerState._volumeCap?.flowLineCap
      : layerState._volumeCap?.heatLineCap;
    const cap = Math.min(
      showAllBuckets
        ? Math.min(FLOW_LINE_CAP, budget.flowLineCap)
        : Math.min(HEAT_LINE_CAP, budget.heatLineCap),
      Number.isFinite(volumeLineCap) && volumeLineCap > 0
        ? volumeLineCap
        : Infinity,
    );

    // Deduplicate two-way roads sharing one waypoints array (keep worst bucket).
    const byWaypoints = new Map();
    for (const road of roads) {
      const flow = road.flow;
      if (!flow || flow.closure) continue;
      const bucket = flowBucket(flow.level);
      if (bucket === 'free' && !showAllBuckets) continue;
      const existing = byWaypoints.get(road.waypoints);
      if (existing) {
        if (BUCKET_RANK[bucket] < BUCKET_RANK[existing.bucket]) {
          existing.bucket = bucket;
          existing.road = road;
        }
        continue;
      }
      let len = 0;
      for (const d of road.segmentDist) len += d;
      byWaypoints.set(road.waypoints, { road, bucket, len });
    }
    const candidates = [...byWaypoints.values()];
    candidates.sort((a, b) =>
      a.bucket === b.bucket
        ? b.len - a.len
        : BUCKET_RANK[a.bucket] - BUCKET_RANK[b.bucket],
    );
    const kept = candidates.slice(0, cap);

    const profile =
      layerState._presetDots === 'on'
        ? trafficStyleProfile(layerState._stylePreset)
        : 'normal';
    const specTable = lowTier
      ? LOW_TIER_LINE_SPEC[profile] || LOW_TIER_LINE_SPEC.normal
      : GLOW_LINE_SPEC[profile] || GLOW_LINE_SPEC.normal;

    const styles = {};
    for (const bucket of ['free', 'slow', 'jam']) {
      const spec = specTable[bucket];
      styles[bucket] = lowTier
        ? { kind: 'solid', color: spec.color }
        : { kind: 'glow', color: spec.color, power: spec.power };
    }

    const casings = [];
    const underByBucket = { free: [], slow: [], jam: [] };
    const overJam = [];
    const jamItems = [];
    const hasOverSet = Boolean(layerState._heatOverSet);
    const clampTo = showAllBuckets ? 'both' : 'tiles';

    for (let i = 0; i < kept.length; i++) {
      const { road, bucket } = kept[i];
      const spec = specTable[bucket];
      const positions = road.waypoints.map((p) => ({ x: p.x, y: p.y, z: p.z }));
      if (!lowTier && spec.casing) {
        casings.push({
          id: `heat:c:${i}`,
          positions,
          widthPx: spec.widthPx + DARK_CASING_PAD_PX,
          mode: 'draped',
          clampTo,
          style: DARK_CASING_STYLE,
        });
      }
      const item = {
        id: `heat:${i}`,
        positions,
        widthPx: spec.widthPx,
        mode: 'draped',
        clampTo,
        style: styles[bucket],
      };
      if (bucket === 'jam' && hasOverSet) {
        overJam.push(item);
      } else {
        underByBucket[bucket].push(item);
      }
      if (bucket === 'jam' && !lowTier) jamItems.push(item);
    }

    const underItems = [
      ...casings,
      ...underByBucket.free,
      ...underByBucket.slow,
      ...underByBucket.jam,
    ];
    if (layerState._heatAlphaModulated) {
      const baseAlpha = layerState._detailOpacity ?? 1;
      layerState._heatOverSet?.setOptions?.({ alpha: baseAlpha });
      layerState._heatSet.setOptions?.({ alpha: baseAlpha });
      layerState._heatAlphaModulated = false;
      layerState._detailHeatPulseFactor = 1;
    }
    if (underItems.length || layerState._heatLineCount)
      layerState._heatSet.set(underItems);
    if (hasOverSet && (overJam.length || layerState._heatOverSet.size?.()))
      layerState._heatOverSet.set(overJam);

    layerState._heatJam = jamItems;
    layerState._heatJamStyle = styles.jam;
    layerState._heatLineCount = kept.length;
    const heatVisible =
      layerState._enabled &&
      layerState._heatLineCount > 0 &&
      (layerState._detailOpacity ?? 1) > 0.02;
    if (layerState._heatSet) layerState._heatSet.show = heatVisible;
    if (layerState._heatOverSet) layerState._heatOverSet.show = heatVisible;
    parts.animation.syncRenderDemand?.();
    if (candidates.length > kept.length) {
      console.log(
        `[Data:Traffic] Glow lines capped at ${cap} (${candidates.length} roads in view)`,
      );
    }
  }

  /**
   * Lines-only views idle at 0 Hz (no extra render loop demand). Jam glow
   * pulses smoothly in O(1) whenever moving dots already hold the render loop.
   */
  const heatPulsing = () => false;

  /**
   * Subtle O(1) pulse on jam glow lines (`0.89 + 0.11 * sin(now / 260)`)
   * whenever moving dots already hold the render loop.
   * @param {number} now - Epoch ms.
   */
  function pulseHeatLines(now) {
    const jam = layerState._heatJam;
    if (
      !jam?.length ||
      layerState._qualityTier === 'low' ||
      layerState._showDots === false ||
      !layerState._dots?.length
    )
      return;
    const factor = Math.max(
      0,
      Math.min(
        1,
        JAM_GLOW_PULSE_BASE + JAM_GLOW_PULSE_AMP * Math.sin(now / 260),
      ),
    );
    if (
      layerState._heatOverSet &&
      typeof layerState._heatOverSet.setOptions === 'function'
    ) {
      layerState._detailHeatPulseFactor = factor;
      layerState._heatOverSet.setOptions({
        alpha: factor * (layerState._detailOpacity ?? 1),
      });
      layerState._heatAlphaModulated = true;
      return;
    }
    const base = layerState._heatJamStyle;
    if (!base || !layerState._heatSet) return;
    const style = {
      kind: base.kind,
      power: base.power,
      color: [
        base.color[0],
        base.color[1],
        base.color[2],
        base.color[3] * factor,
      ],
    };
    for (const item of jam) item.style = style;
    layerState._heatSet.upsert(jam);
  }

  /**
   * Reconcile road populations without respawning retained dots.
   *
   * When zoomed out (>5 km), only major road types are rendered to reduce clutter.
   * Dot budgets are allocated fairly across visible roads via `allocateRoadDotBudgets`.
   *
   * @param {Array} roads    - Parsed road objects to render.
   * @param {number} altitude - Camera altitude in meters.
   * @param {string} label    - Logging label (e.g. "Cache full", "Loaded major").
   * @param {Object|null} [trace=null] - Development-only correlated load trace.
   */

  function renderRoadsForAltitude(
    roads,
    altitude,
    label,
    trace = null,
    replace = true,
  ) {
    const state =
      TRAFFIC_TIMING_ENABLED && trace
        ? parts.timing.trafficTimingRenderState(trace, label)
        : null;
    const renderId = state ? ++trace.renderSequence : null;

    layerState._lastPaintStage = label;
    layerState._lastRenderAltitude = altitude;
    const nextLaneScale = laneScaleForAltitude(altitude);
    const laneScaleChanged = nextLaneScale !== layerState._laneScale;
    layerState._laneScale = nextLaneScale;

    // At high altitude, drop minor roads to reduce visual noise
    const filteredRoads = visibleRoadsForAltitude(roads, altitude);

    // Closed roads spawn zero dots (computeDotCount/spawnDotsForRoad) — count
    // them here so the closure signal is visible in stats even at zero dots.
    layerState._closedRoads = layerState._liveMode
      ? filteredRoads.reduce((n, r) => n + (r.flow?.closure ? 1 : 0), 0)
      : 0;

    // Fade distances must track the camera-to-AREA distance, not assume a
    // nadir view: oblique pitches put the loaded roads many km away even at
    // low altitude. Probe three roads and stretch the curves accordingly.
    let areaDist = altitude;
    const eye = filteredRoads.length
      ? findCamera(layerState._viewer)?.pose()?.position
      : null;
    if (eye) {
      const probes = [
        filteredRoads[0],
        filteredRoads[Math.floor(filteredRoads.length / 2)],
        filteredRoads[filteredRoads.length - 1],
      ];
      for (const probe of probes) {
        const wp = probe?.waypoints?.[0];
        if (wp) areaDist = Math.max(areaDist, distance(eye, wp));
      }
    }
    layerState._fadeScaleFar = Math.max(8000, areaDist * 1.5);
    layerState._fadeTransFar = Math.max(10000, areaDist * 1.8);

    const dotStart = state
      ? parts.timing.trafficTimingMark(state, 'dot-construction-start', {
          renderId,
          renderLabel: label,
          roadCount: roads.length,
          visibleRoadCount: filteredRoads.length,
        })
      : null;
    parts.retention.reconcile(filteredRoads, altitude, replace);
    if (laneScaleChanged && layerState._dots.length) {
      for (const dot of layerState._dots) dot.dirty = true;
      parts.animation?.flushDirtyDots?.();
    }
    parts.model.recolorDotsInPlace(label);

    const renderMetrics = state
      ? {
          renderId,
          renderLabel: label,
          roadCount: roads.length,
          visibleRoadCount: filteredRoads.length,
          dotCount: layerState._dots.length,
        }
      : null;
    if (state) {
      const dotEnd = parts.timing.trafficTimingMark(
        state,
        'dot-construction-end',
        renderMetrics,
      );
      parts.timing.trafficTimingMeasure(
        'dot-construction',
        state,
        dotStart,
        dotEnd,
        renderMetrics,
      );
    }

    const heatStart = state
      ? parts.timing.trafficTimingMark(
          state,
          'rebuild-heat-lines-start',
          renderMetrics,
        )
      : null;
    // The flow recolor above already rebuilt the lines and JAM callouts from
    // retained roads; without dots to recolor, rebuild them here.
    if (
      !label.includes('tile') &&
      !(layerState._liveMode && layerState._dots.length)
    ) {
      const visible = visibleRoadsForAltitude(layerState._roads, altitude);
      rebuildHeatLines(visible);
      parts.jamCallouts?.update?.(visible, altitude);
    }
    if (state) {
      const heatEnd = parts.timing.trafficTimingMark(
        state,
        'rebuild-heat-lines-end',
        {
          ...renderMetrics,
          heatLineCount: layerState._heatLineCount,
        },
      );
      parts.timing.trafficTimingMeasure(
        'rebuild-heat-lines',
        state,
        heatStart,
        heatEnd,
        {
          ...renderMetrics,
          heatLineCount: layerState._heatLineCount,
        },
      );
    }

    parts.retention.refreshCounts();
    layerState._lastUpdate = Date.now();
    layerState._detailHooks?.onDetailChange?.();
    console.log(
      `[Data:Traffic] ${label}: ${layerState._count} dots (roads=${roads.length}, alt=${Math.round(altitude)}m)`,
    );
    if (state) {
      const renderEnd = parts.timing.trafficTimingMark(
        state,
        'render-return',
        renderMetrics,
      );
      parts.timing.scheduleTrafficTimingPostRender(
        state,
        renderEnd,
        renderId,
        renderMetrics,
      );
    }
  }
  return {
    heatPulsing,
    pulseHeatLines,
    visibleRoadsForAltitude,
    removeHeatLines,
    rebuildHeatLines,
    renderRoadsForAltitude,
  };
}
