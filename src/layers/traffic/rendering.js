import { flowBucket } from '../../data/trafficFlowStyle.js';
import { trafficStyleProfile } from '../../data/trafficPresetStyle.js';
import { fromDegreesInto } from '../../geo/ellipsoid.js';
import {
  CITY_OVERVIEW_LINE_SPEC,
  CITY_OVERVIEW_MAX_POINTS_PER_SEGMENT,
  CITY_PICK_CASING_COLOR,
  DARK_CASING_ALPHA,
  DARK_CASING_PAD_PX,
  FLOW_LINE_CAP,
  GLOW_LINE_SPEC,
  HEAT_LINE_CAP,
  JAM_GLOW_PULSE_AMP,
  JAM_GLOW_PULSE_BASE,
  LOW_TIER_LINE_SPEC,
  TRAFFIC_TIMING_ENABLED,
  cityOverviewBudget,
  laneScaleForAltitude,
  trafficTierBudget,
} from './policy.js';
import {
  DIRECT_FLOW_MODE,
  FLOW_ROAD_TYPES,
  ROAD_SOURCE_LABELS,
  isDrivableFlowSegment,
} from './roadModes.js';
import { roadIdentity } from './retention.js';
import { distance } from '../../geo/vector.js';
import { findCamera } from '../../render/rendererOf.js';

const DARK_CASING_STYLE = Object.freeze({
  kind: 'solid',
  color: Object.freeze([0, 0, 0, DARK_CASING_ALPHA]),
});

const BUCKET_RANK = Object.freeze({ jam: 0, slow: 1, free: 2 });
const CITY_BUCKET_ORDER = Object.freeze(['free', 'slow', 'jam']);
const CITY_ROAD_CLASS_PRIORITY = Object.freeze({
  Motorway: 0,
  'International road': 1,
  'Major road': 2,
  'Secondary road': 3,
  'Connecting road': 4,
  'Major local road': 5,
  'Local road': 6,
  'Minor local road': 7,
});
export const UPPER_CITY_ALTITUDE_M = 22_000;
const UPPER_CITY_OMIT_CLASSES = new Set(['Local road', 'Minor local road']);

/**
 * Thin a polyline's degree coordinates for overview legibility and strict
 * per-segment vertex budgets, always preserving start and end vertices.
 * @param {number[][]} coords
 * @param {number} [maxPoints]
 * @param {number} [minStepDeg]
 * @returns {number[][]}
 */
export function simplifyCityCoords(
  coords,
  maxPoints = CITY_OVERVIEW_MAX_POINTS_PER_SEGMENT,
  minStepDeg = 0.0006,
) {
  if (!Array.isArray(coords) || coords.length < 2) return [];
  const cap = Math.max(2, Math.floor(maxPoints));
  const minStepSq = minStepDeg * minStepDeg;
  const filtered = [];
  for (let i = 0; i < coords.length; i++) {
    const pt = coords[i];
    if (
      !Array.isArray(pt) ||
      !Number.isFinite(pt[0]) ||
      !Number.isFinite(pt[1])
    )
      continue;
    if (!filtered.length || i === coords.length - 1) {
      const prev = filtered[filtered.length - 1];
      if (!prev || prev[0] !== pt[0] || prev[1] !== pt[1]) filtered.push(pt);
      continue;
    }
    const prev = filtered[filtered.length - 1];
    const dx = pt[0] - prev[0];
    const dy = pt[1] - prev[1];
    if (dx * dx + dy * dy >= minStepSq) filtered.push(pt);
  }
  if (filtered.length < 2) return [];
  if (filtered.length <= cap) return filtered;
  const out = new Array(cap);
  const last = filtered.length - 1;
  out[0] = filtered[0];
  out[cap - 1] = filtered[last];
  for (let i = 1; i < cap - 1; i++) {
    const idx = Math.round((i * last) / (cap - 1));
    out[i] = filtered[idx];
  }
  return out;
}

function segmentLengthDeg(coords) {
  let len = 0;
  for (let i = 1; i < coords.length; i++) {
    const dx = coords[i][0] - coords[i - 1][0];
    const dy = coords[i][1] - coords[i - 1][1];
    len += Math.hypot(dx, dy);
  }
  return len;
}

function canonicalCitySegmentId(coords, osmType) {
  const neutral = { directFlow: true, type: osmType || 'road', oneway: 0 };
  const reversed = coords.slice().reverse();
  const forward = roadIdentity({ ...neutral, coords });
  const reverse = roadIdentity({ ...neutral, coords: reversed });
  return forward <= reverse ? forward : reverse;
}

function coordsBBox(coords) {
  let west = Infinity;
  let east = -Infinity;
  let south = Infinity;
  let north = -Infinity;
  for (let i = 0; i < coords.length; i++) {
    const lon = coords[i][0];
    const lat = coords[i][1];
    if (lon < west) west = lon;
    if (lon > east) east = lon;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
  }
  return { west, south, east, north };
}

/**
 * Rank once when the response arrives. Keep at most one full tier's worth
 * of roads for each of the two views, sharing their common entries, along with
 * canonical pick metadata (`id`, `roadType`, `osmType`, `trafficLevel`, `fetchedAt`).
 */
export function prepareCityOverview(segments) {
  const candidates = [];
  let closedCount = 0;
  for (const segment of segments || []) {
    if (!Array.isArray(segment?.coords) || segment.coords.length < 2) continue;
    if (!isDrivableFlowSegment(segment)) continue;
    if (segment.closure === true) {
      closedCount += 1;
      continue;
    }
    if (!Number.isFinite(segment.trafficLevel)) continue;
    const bucket = flowBucket(segment.trafficLevel);
    const classRank = CITY_ROAD_CLASS_PRIORITY[segment.roadType] ?? 8;
    const length = segmentLengthDeg(segment.coords);
    if (!(length > 0)) continue;
    candidates.push({
      coords: segment.coords,
      local: UPPER_CITY_OMIT_CLASSES.has(segment.roadType),
      bucket,
      bucketRank: BUCKET_RANK[bucket] ?? 2,
      classRank,
      length,
      roadType: segment.roadType || '',
      osmType: FLOW_ROAD_TYPES[segment.roadType] || null,
      trafficLevel: segment.trafficLevel,
      fetchedAt: Number.isFinite(segment.fetchedAt) ? segment.fetchedAt : null,
      stale: segment.stale === true,
    });
  }

  candidates.sort(
    (a, b) =>
      a.bucketRank - b.bucketRank ||
      a.trafficLevel - b.trafficLevel ||
      a.classRank - b.classRank ||
      b.length - a.length,
  );

  const limit = cityOverviewBudget('ultra').maxSegments;
  const kept = [];
  const seenIds = new Set();
  let throughRoads = 0;
  for (const item of candidates) {
    if (kept.length >= limit && item.local) continue;
    if (throughRoads >= limit) break;
    const coords = simplifyCityCoords(
      item.coords,
      CITY_OVERVIEW_MAX_POINTS_PER_SEGMENT,
      0,
    );
    if (coords.length < 2) continue;
    // Canonical undirected ID merges two-way opposite lines (worst bucket wins
    // because candidates are sorted jam -> slow -> free).
    const id = canonicalCitySegmentId(coords, item.osmType);
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    kept.push({
      id,
      coords,
      local: item.local,
      bucket: item.bucket,
      roadType: item.roadType,
      osmType: item.osmType,
      trafficLevel: item.trafficLevel,
      closure: false,
      fetchedAt: item.fetchedAt,
      stale: item.stale,
    });
    if (!item.local) throughRoads++;
  }
  return { candidates: kept, closedCount };
}

/**
 * Build single-batched solid overlay `LineItem`s from live flow segments under
 * strict segment and total-point caps, with no terrain or vehicle work.
 * Also returns `drawnSegments` (simplified geometry + bbox + metadata) for
 * zero-pick-pass CPU click-claim hit-testing and Context card lookup.
 */
export function buildCityOverviewLines(
  segments,
  {
    altitude = 20_000,
    budget = cityOverviewBudget(null),
    styleProfile = 'normal',
    lineBreaks = true,
  } = {},
) {
  const maxSegments = Math.max(1, Math.floor(budget.maxSegments || 1));
  const maxPoints = Math.max(2, Math.floor(budget.maxPoints || 2));
  const omitLocal = altitude > UPPER_CITY_ALTITUDE_M;
  const minStepDeg =
    altitude > 32_000 ? 0.0018 : altitude > 18_000 ? 0.001 : 0.0006;

  const { candidates, closedCount } = Array.isArray(segments)
    ? prepareCityOverview(segments)
    : segments;

  const specTable =
    CITY_OVERVIEW_LINE_SPEC[styleProfile] || CITY_OVERVIEW_LINE_SPEC.normal;

  const byBucket = { free: [], slow: [], jam: [] };
  const bucketCounts = { free: 0, slow: 0, jam: 0, sim: 0 };
  const drawnSegments = [];
  let segmentCount = 0;
  let pointCount = 0;

  for (const candidate of candidates) {
    if (omitLocal && candidate.local) continue;
    if (segmentCount >= maxSegments) break;
    const remaining = maxPoints - pointCount;
    if (remaining < 2) break;
    const perSegCap = Math.min(CITY_OVERVIEW_MAX_POINTS_PER_SEGMENT, remaining);
    const pts = simplifyCityCoords(candidate.coords, perSegCap, minStepDeg);
    if (pts.length < 2) continue;
    byBucket[candidate.bucket].push(pts);
    bucketCounts[candidate.bucket] += 1;
    segmentCount += 1;
    pointCount += pts.length;

    const mid = pts[Math.floor((pts.length - 1) / 2)];
    drawnSegments.push({
      id: candidate.id,
      coords: pts,
      bbox: coordsBBox(pts),
      lat: mid[1],
      lon: mid[0],
      bucket: candidate.bucket,
      roadType: candidate.roadType,
      osmType: candidate.osmType,
      trafficLevel: candidate.trafficLevel,
      closure: candidate.closure === true,
      fetchedAt: candidate.fetchedAt,
      stale: candidate.stale === true,
      widthPx: specTable[candidate.bucket]?.widthPx ?? 3,
    });
  }

  const items = [];
  const tmp = { x: 0, y: 0, z: 0 };

  // Emit free -> slow -> jam so congested corridors draw on top.
  for (const bucket of CITY_BUCKET_ORDER) {
    const runs = byBucket[bucket];
    if (!runs.length) continue;
    const spec = specTable[bucket];
    const style = { kind: 'solid', color: spec.color };
    if (lineBreaks) {
      let totalPts = 0;
      for (const run of runs) totalPts += run.length;
      const positions = new Float64Array(totalPts * 3);
      const breaks = runs.length > 1 ? new Uint32Array(runs.length - 1) : null;
      let cursor = 0;
      for (let r = 0; r < runs.length; r++) {
        if (r > 0) breaks[r - 1] = cursor;
        const run = runs[r];
        for (let i = 0; i < run.length; i++) {
          fromDegreesInto(run[i][0], run[i][1], 0, tmp);
          const off = cursor * 3;
          positions[off] = tmp.x;
          positions[off + 1] = tmp.y;
          positions[off + 2] = tmp.z;
          cursor += 1;
        }
      }
      items.push({
        id: `city:${bucket}`,
        positions,
        ...(breaks ? { breaks } : {}),
        widthPx: spec.widthPx,
        mode: 'draped',
        clampTo: 'overlay',
        style,
      });
    } else {
      for (let r = 0; r < runs.length; r++) {
        const run = runs[r];
        const positions = new Float64Array(run.length * 3);
        for (let i = 0; i < run.length; i++) {
          fromDegreesInto(run[i][0], run[i][1], 0, tmp);
          positions[i * 3] = tmp.x;
          positions[i * 3 + 1] = tmp.y;
          positions[i * 3 + 2] = tmp.z;
        }
        items.push({
          id: `city:${bucket}:${r}`,
          positions,
          widthPx: spec.widthPx,
          mode: 'draped',
          clampTo: 'overlay',
          style,
        });
      }
    }
  }

  return {
    items,
    drawnSegments,
    segmentCount,
    pointCount,
    bucketCounts,
    closedCount,
    droppedCount: Math.max(0, candidates.length - segmentCount),
  };
}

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
        layerState._heatAlphaModulated = false;
        layerState._heatPulseFactor = 1;
        if (typeof parts.lifecycle?.applyLayerOpacity === 'function') {
          parts.lifecycle.applyLayerOpacity({ force: true });
        } else {
          const base =
            (layerState._layerOpacity ?? 1) * (layerState._detailEffAlpha ?? 1);
          layerState._heatOverSet?.setOptions?.({ alpha: base });
          layerState._heatSet?.setOptions?.({ alpha: base });
        }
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
      layerState._heatAlphaModulated = false;
      layerState._heatPulseFactor = 1;
      if (typeof parts.lifecycle?.applyLayerOpacity === 'function') {
        parts.lifecycle.applyLayerOpacity({ force: true });
      } else {
        const base =
          (layerState._layerOpacity ?? 1) * (layerState._detailEffAlpha ?? 1);
        layerState._heatOverSet?.setOptions?.({ alpha: base });
        layerState._heatSet.setOptions?.({ alpha: base });
      }
    }
    if (underItems.length || layerState._heatLineCount)
      layerState._heatSet.set(underItems);
    if (hasOverSet && (overJam.length || layerState._heatOverSet.size?.()))
      layerState._heatOverSet.set(overJam);

    layerState._heatJam = jamItems;
    layerState._heatJamStyle = styles.jam;
    layerState._heatLineCount = kept.length;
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
      layerState._heatPulseFactor = factor;
      layerState._heatAlphaModulated = true;
      if (typeof parts.lifecycle?.applyLayerOpacity === 'function') {
        parts.lifecycle.applyLayerOpacity();
      } else {
        layerState._heatOverSet.setOptions({
          alpha:
            factor *
            (layerState._layerOpacity ?? 1) *
            (layerState._detailEffAlpha ?? 1),
        });
      }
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
    const hadDetail =
      layerState._dots.length > 0 || layerState._heatLineCount > 0;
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
    const hasDetailNow =
      layerState._dots.length > 0 || layerState._heatLineCount > 0;
    if (layerState._liveMode) {
      layerState._detailFlow = true;
    }
    if (!hadDetail && hasDetailNow) {
      layerState._detailReadyAt =
        layerState._cityActive && layerState._cityLineCount > 0
          ? Date.now()
          : 0;
    }
    parts.lifecycle?.syncCrossfade?.();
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

  /** Paint a selected city arterial segment in the dedicated 2-item highlight set. */
  function paintCitySelection(segment) {
    const pickSet = layerState._cityPickSet;
    if (!pickSet) return;
    if (
      !segment ||
      !Array.isArray(segment.coords) ||
      segment.coords.length < 2
    ) {
      if (pickSet.size?.() > 0) pickSet.clear();
      pickSet.show = false;
      return;
    }
    const profile =
      layerState._presetDots === 'on'
        ? trafficStyleProfile(layerState._stylePreset)
        : 'normal';
    const specTable =
      CITY_OVERVIEW_LINE_SPEC[profile] || CITY_OVERVIEW_LINE_SPEC.normal;
    const spec = specTable[segment.bucket] || specTable.slow;
    const baseWidth = segment.widthPx ?? spec.widthPx ?? 3;
    const positions = new Float64Array(segment.coords.length * 3);
    const tmp = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < segment.coords.length; i++) {
      fromDegreesInto(segment.coords[i][0], segment.coords[i][1], 0, tmp);
      positions[i * 3] = tmp.x;
      positions[i * 3 + 1] = tmp.y;
      positions[i * 3 + 2] = tmp.z;
    }
    const altM =
      parts.viewport?.getCameraAltitude?.() ?? layerState._cityAltitude ?? 0;
    const highCity = Number.isFinite(altM) && altM > 12_000;
    const coreColor = [spec.color[0], spec.color[1], spec.color[2], 1];
    pickSet.set([
      {
        id: 'city:pick:casing',
        positions,
        widthPx: baseWidth + (highCity ? 5.5 : 4),
        mode: 'draped',
        clampTo: 'overlay',
        style: { kind: 'solid', color: CITY_PICK_CASING_COLOR },
      },
      {
        id: 'city:pick:core',
        positions,
        widthPx: baseWidth + (highCity ? 2 : 1.5),
        mode: 'draped',
        clampTo: 'overlay',
        style: { kind: 'solid', color: coreColor },
      },
    ]);
    const effAlpha =
      (layerState._layerOpacity ?? 1) * (layerState._cityEffAlpha ?? 1);
    pickSet.setOptions?.({ alpha: effAlpha });
    pickSet.show = effAlpha > 0.02;
  }

  /** Paint cached city overview segments into the single batched overlay set. */
  function paintCityOverview(segments, altitude) {
    const hadCity =
      layerState._cityActive === true && layerState._cityLineCount > 0;
    const budget = cityOverviewBudget(
      layerState._activityTier ?? layerState._qualityTier,
      layerState._volumeCap,
    );
    const styleProfile =
      layerState._presetDots === 'on'
        ? trafficStyleProfile(layerState._stylePreset)
        : 'normal';
    const built = buildCityOverviewLines(segments, {
      altitude,
      budget,
      styleProfile,
      lineBreaks: Boolean(layerState._lineBreaks),
    });
    if (layerState._citySet) {
      if (built.items.length) {
        layerState._citySet.set(built.items);
      } else {
        if (layerState._cityLineCount || layerState._citySet.size?.() > 0)
          layerState._citySet.clear();
        layerState._citySet.show = false;
      }
    }
    layerState._cityActive = true;
    layerState._cityFlow = true;
    layerState._cityAltitude = altitude;
    layerState._cityLineCount = built.segmentCount;
    layerState._cityPointCount = built.pointCount;
    layerState._cityDrawnSegments = built.drawnSegments;
    const byId = layerState._cityDrawnById;
    byId.clear();
    for (let i = 0; i < built.drawnSegments.length; i++) {
      byId.set(built.drawnSegments[i].id, built.drawnSegments[i]);
    }
    const detailPresent =
      layerState._dots.length > 0 || layerState._heatLineCount > 0;
    if (!hadCity && built.segmentCount > 0) {
      // Always ease city arterials in over CITY_XFADE_EASE_MS so they never
      // hard-pop in a single frame on cold enable or cold ascent.
      layerState._cityReadyAt = Date.now();
    }
    layerState._cityCount = built.segmentCount;
    layerState._cityBucketCounts = built.bucketCounts;
    layerState._cityClosedRoads = built.closedCount;
    if (!detailPresent) {
      layerState._count = built.segmentCount;
      layerState._bucketCounts = built.bucketCounts;
      layerState._closedRoads = built.closedCount;
    }
    layerState._roadSource = ROAD_SOURCE_LABELS[DIRECT_FLOW_MODE];
    layerState._flowRevision += 1;
    parts.cityPick?.reconcileSelection?.();
    // Always sync against the live camera altitude (never cached build altitude).
    parts.lifecycle?.syncCrossfade?.();
    parts.animation?.syncRenderDemand?.();
    return built;
  }

  /** Re-render already-fetched city overview segments after a quality/style/cap change. */
  function rerenderCityOverview() {
    if (
      !layerState._enabled ||
      !layerState._cityActive ||
      !layerState._citySegments
    )
      return false;
    paintCityOverview(
      layerState._citySegments,
      layerState._cityAltitude || parts.viewport.getCameraAltitude(),
    );
    return true;
  }

  /** Remove rendered city overview lines and reset city-scale state. */
  function clearCityOverview({
    keepError = false,
    resetCooldown = false,
  } = {}) {
    clearTimeout(layerState._cityCooldownTimer);
    layerState._cityCooldownTimer = null;
    if (resetCooldown) layerState._cityLastRequestAt = 0;
    const wasActive = layerState._cityActive;
    const hadLines = layerState._cityLineCount > 0;
    parts.cityPick?.clearSelection?.(null, { closeCard: true });
    if (layerState._citySet) {
      if (hadLines || layerState._citySet.size?.() > 0)
        layerState._citySet.clear();
      layerState._citySet.show = false;
    }
    layerState._cityActive = false;
    layerState._cityFlow = false;
    layerState._citySegments = null;
    layerState._cityDrawnSegments = [];
    layerState._cityDrawnById.clear();
    layerState._cityLastTileKey = null;
    layerState._cityLastUpdatedAt = 0;
    layerState._cityBounds = null;
    layerState._cityLineCount = 0;
    layerState._cityPointCount = 0;
    layerState._cityTileCount = 0;
    layerState._cityZoom = null;
    layerState._cityPartial = false;
    layerState._cityAltitude = 0;
    layerState._cityReadyAt = 0;
    layerState._cityCount = 0;
    layerState._cityBucketCounts = { free: 0, slow: 0, jam: 0, sim: 0 };
    layerState._cityClosedRoads = 0;
    layerState._cityFlowStale = false;
    layerState._cityOldestTileAt = null;
    layerState._cityFlowViewChecked = false;
    if (wasActive || hadLines) {
      const detailPresent =
        layerState._dots.length > 0 || layerState._heatLineCount > 0;
      if (!detailPresent) {
        layerState._count = 0;
        layerState._bucketCounts = { free: 0, slow: 0, jam: 0, sim: 0 };
        layerState._closedRoads = 0;
      }
      layerState._flowRevision += 1;
      if (!keepError && !detailPresent) {
        layerState._flowError = null;
        layerState._flowStale = false;
        layerState._flowOldestTileAt = null;
      }
      parts.lifecycle?.syncCrossfade?.();
      parts.animation?.syncRenderDemand?.();
    }
  }

  return {
    heatPulsing,
    pulseHeatLines,
    visibleRoadsForAltitude,
    removeHeatLines,
    rebuildHeatLines,
    renderRoadsForAltitude,
    paintCitySelection,
    paintCityOverview,
    rerenderCityOverview,
    clearCityOverview,
  };
}
