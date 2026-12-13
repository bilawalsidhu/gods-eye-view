import { fromDegrees } from '../../geo/ellipsoid.js';
import { distance, hypot3 } from '../../geo/vector.js';
import { floorReaderOf, roadSurfaceChunks } from './surface.js';
import { t, translateKnown } from '../../i18n/index.js';
import {
  flowDensityMult,
  flowBucket,
  flowSpeedScale,
} from '../../data/trafficFlowStyle.js';
import {
  DOT_HEIGHT_OFFSET,
  DENSITY_MULT,
  LANE_HEADWAY_M,
  laneCountForRoad,
  laneScaleForAltitude,
} from './policy.js';

/**
 * The height each coordinate stands on: the floor `floorAt` reads, or the
 * view estimate where no floor is warm. `coldFloor` is true when a point
 * took the estimate.
 */
function chunkHeights(coords, floorAt, fallbackHeight) {
  let coldFloor = false;
  const heights = coords.map(([lng, lat]) => {
    const floor = floorAt(lat, lng);
    if (Number.isFinite(floor) && Math.abs(floor) <= 9000) return floor;
    coldFloor = true;
    return fallbackHeight;
  });
  return { heights, coldFloor };
}

/** Geographic bearing (degrees clockwise from north) per road segment. */
export function computeSegmentCourses(coords) {
  const count = Math.max(0, coords.length - 1);
  const courses = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const [lon0, lat0] = coords[i];
    const [lon1, lat1] = coords[i + 1];
    const cosLat = Math.cos(((lat0 + lat1) * 0.5 * Math.PI) / 180);
    const dx = (lon1 - lon0) * cosLat;
    const dy = lat1 - lat0;
    courses[i] =
      dx === 0 && dy === 0
        ? 0
        : ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
  }
  return courses;
}

/**
 * Unit horizontal right-of-forward ECEF vector per vertex, mitred across
 * adjacent segments (mitre scale clamped to 2× for sharp corners).
 * @param {Array<{x:number,y:number,z:number}>} waypoints
 * @returns {Array<{x:number,y:number,z:number}>}
 */
export function computeVertexRight(waypoints) {
  const n = waypoints.length;
  if (n < 2) return waypoints.map(() => ({ x: 0, y: 0, z: 0 }));
  const segR = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    const fx = b.x - a.x;
    const fy = b.y - a.y;
    const fz = b.z - a.z;
    const uLen = hypot3(a.x, a.y, a.z) || 1;
    const ux = a.x / uLen;
    const uy = a.y / uLen;
    const uz = a.z / uLen;
    // Right-of-forward in right-handed ECEF = normalize(F × U).
    const rx = fy * uz - fz * uy;
    const ry = fz * ux - fx * uz;
    const rz = fx * uy - fy * ux;
    const rLen = hypot3(rx, ry, rz);
    segR[i] =
      rLen > 1e-6
        ? { x: rx / rLen, y: ry / rLen, z: rz / rLen }
        : { x: 0, y: 0, z: 0 };
  }
  const out = new Array(n);
  out[0] = segR[0];
  out[n - 1] = segR[n - 2];
  for (let i = 1; i < n - 1; i++) {
    const p = segR[i - 1];
    const q = segR[i];
    const mx = p.x + q.x;
    const my = p.y + q.y;
    const mz = p.z + q.z;
    const mLen = hypot3(mx, my, mz);
    if (mLen > 1e-4) {
      const nx = mx / mLen;
      const ny = my / mLen;
      const nz = mz / mLen;
      const cosHalf = Math.max(0.5, nx * q.x + ny * q.y + nz * q.z);
      const scale = 1 / cosHalf;
      out[i] = { x: nx * scale, y: ny * scale, z: nz * scale };
    } else {
      out[i] = q;
    }
  }
  return out;
}

/** ECEF waypoints at `heights`, and their segment distances in metres. */
function geometryAt(coords, heights) {
  const waypoints = coords.map(([lng, lat], i) =>
    fromDegrees(lng, lat, heights[i] + DOT_HEIGHT_OFFSET),
  );
  const segmentDist = [];
  for (let i = 0; i < waypoints.length - 1; i++)
    segmentDist.push(distance(waypoints[i], waypoints[i + 1]));
  const segmentCourse = computeSegmentCourses(coords);
  const vertexRight = computeVertexRight(waypoints);
  return { waypoints, segmentDist, segmentCourse, vertexRight };
}

/**
 * ECEF waypoints for one chunk at its `chunkHeights`, their segment
 * distances in metres, and those heights.
 */
export function chunkGeometry(coords, floorAt, fallbackHeight) {
  const { heights, coldFloor } = chunkHeights(coords, floorAt, fallbackHeight);
  return { ...geometryAt(coords, heights), heights, coldFloor };
}

/**
 * New objects for the roads parsed from one record, with their own
 * waypoints and segmentDist: paints write heights into these in place.
 * A chunk's two directions share one pair, as a parse leaves them; coords
 * stay shared. With `reread`, a chunk that may stand on other heights now
 * (it took the view estimate, or mesh floors apply) reads them again and,
 * where they differ from its parse, is built at them as a fresh parse would.
 */
export function copyParsedRoads(parsed, flow, reread = null) {
  const copies = new Map();
  return parsed.map((road) => {
    let geometry = copies.get(road.waypoints);
    if (!geometry) {
      const chunk = reread?.chunks.get(road.coords);
      const heights =
        chunk && (chunk.coldFloor || reread.meshFloor)
          ? chunkHeights(road.coords, reread.floorAt, reread.fallbackHeight)
              .heights
          : null;
      geometry = heights?.some((height, i) => height !== chunk.heights[i])
        ? geometryAt(road.coords, heights)
        : {
            waypoints: road.waypoints.map(({ x, y, z }) => ({ x, y, z })),
            segmentDist: road.segmentDist.slice(),
            segmentCourse: road.segmentCourse,
            vertexRight: road.vertexRight,
          };
      copies.set(road.waypoints, geometry);
    }
    return {
      ...road,
      waypoints: geometry.waypoints,
      segmentDist: geometry.segmentDist,
      segmentCourse: geometry.segmentCourse,
      vertexRight: geometry.vertexRight,
      flow,
    };
  });
}

export function createModel({ state: layerState, services, parts }) {
  /**
   * Build scene waypoints from source records; thinning and terrain remain rendering policy.
   *
   * `parsedBySource` (source record → its roads as parsed) is filled here. A
   * record already in it is not parsed again: its roads come back as new
   * copies of that parse, with their own waypoints and segmentDist and the
   * record's flow. A chunk that took the view estimate, and every chunk while
   * mesh floors apply, reads the floor again and is built again where its
   * heights changed. What paints wrote to earlier roads does not carry over.
   */
  function parseRoads(roadData, _trace, parsedBySource) {
    if (!roadData || !roadData.roads) {
      return [];
    }

    const roads = [];
    const floorAt = floorReaderOf(services.ground);
    const meshFloor = Boolean(services.ground?.meshFloorPreferred?.());
    for (const road of roadData.roads) {
      if (!road.coordinates || road.coordinates.length < 2) continue;
      // A replacing snapshot repeats records this pass already parsed.
      const known = parsedBySource?.get(road);
      if (known) {
        roads.push(
          ...copyParsedRoads(known.roads, road.flow || null, {
            chunks: known.chunks,
            floorAt,
            fallbackHeight: layerState._viewHeightEstimate || 0,
            meshFloor,
          }),
        );
        continue;
      }
      const first = roads.length;
      const chunks = parsedBySource && new Map();

      for (const coords of roadSurfaceChunks(road.coordinates)) {
        const type = road.type;
        const oneway = road.oneway;
        const geometry = chunkGeometry(
          coords,
          floorAt,
          layerState._viewHeightEstimate || 0,
        );
        chunks?.set(coords, {
          heights: geometry.heights,
          coldFloor: geometry.coldFloor,
        });
        const { waypoints, segmentDist, segmentCourse, vertexRight } = geometry;
        const paired = !oneway || Boolean(road.paired);
        const leftHandTraffic = Boolean(road.leftHandTraffic);

        for (const direction of oneway ? [oneway] : [1, -1])
          roads.push({
            densityWeight: road.densityWeight ?? (oneway ? 1 : 0.5),
            drivable: road.drivable,
            roadClass: road.roadClass,
            roadProperties: road.roadProperties,
            directFlow: road.directFlow,
            simulatedOnly: road.simulatedOnly,
            paired,
            leftHandTraffic,
            coords,
            type,
            oneway: direction,
            waypoints,
            segmentDist,
            segmentCourse,
            vertexRight,
            flow: road.flow || null,
          });
      }
      parsedBySource?.set(road, {
        roads: copyParsedRoads(roads.slice(first), null),
        chunks,
      });
    }

    return roads;
  }

  // ─── Road Length Estimation ────────────────────────────────

  /**
   * Estimate the total length of a road in meters from its degree-based coordinates.
   *
   * Uses Euclidean distance in degree-space then multiplies by the equatorial
   * approximation of 111 km per degree. Accurate enough for dot density spacing
   * but not for navigation.
   *
   * @param {number[][]} coords - Array of [lon, lat] pairs.
   * @returns {number} Approximate road length in meters.
   */

  function estimateRoadLengthDeg(coords) {
    let len = 0;
    for (let i = 0; i < coords.length - 1; i++) {
      const dx = coords[i + 1][0] - coords[i][0];
      const dy = coords[i + 1][1] - coords[i][1];
      len += Math.sqrt(dx * dx + dy * dy);
    }
    // Rough conversion: 1 degree ~ 111,000 meters at equator
    return len * 111000;
  }

  // ─── Dot Spawning ──────────────────────────────────────────

  /**
   * Compute the ideal number of dots for a single road at a given camera altitude.
   *
   * Spacing increases with altitude so fewer dots are rendered when zoomed out.
   * The result is further scaled by the road-type density multiplier and the
   * user-adjustable `_densityScale`.
   *
   * @param {{coords:number[][], type:string}} road - Parsed road object.
   * @param {number} altitude - Current camera altitude in meters.
   * @returns {number} Ideal dot count (minimum 1).
   */

  function computeDotCount(road, altitude) {
    // Live flow: closed roads carry zero traffic; congestion packs more dots.
    // `road.flow` is only ever set in live mode, so the keyless path is
    // untouched (flow stays undefined → multiplier 1, identical output).
    const flow = layerState._liveMode ? road.flow : null;
    if (flow?.closure) return 0;
    // Strict data-integrity view: uncovered roads spawn nothing when hidden.
    if (layerState._liveMode && !flow && layerState._uncoveredMode === 'hide')
      return 0;

    const lengthM = estimateRoadLengthDeg(road.coords);

    // Altitude-adaptive spacing: closer camera = denser dots
    const clearance = Math.max(
      0,
      altitude - (layerState._viewHeightEstimate || 0),
    );
    let spacing;
    if (clearance < 1000) spacing = 30;
    else if (clearance < 3000) spacing = 80;
    else if (clearance < 5000) spacing = 150;
    else spacing = 250;

    const mult =
      (DENSITY_MULT[road.type] || 1) *
      layerState._densityScale *
      (flow
        ? flowDensityMult(flow.level, { jamBoost: parts.style.jamDensityOn() })
        : 1);
    return Math.max(
      1,
      Math.floor((lengthM / spacing) * mult * (road.densityWeight || 1)),
    );
  }

  /**
   * Distribute a fixed dot budget fairly across all visible roads.
   *
   * Algorithm:
   *  1. Compute ideal dot count per road via `computeDotCount`.
   *  2. Seed one dot to every road that wants at least one (fairness pass).
   *  3. Distribute remaining budget proportionally to each road's ideal count.
   *  4. Assign leftover dots (from floor rounding) to roads with the highest
   *     fractional residuals (largest-remainder method).
   *
   * This prevents high-density motorways from starving smaller residential roads
   * when the global MAX_DOTS cap is reached.
   *
   * @param {Array} roads    - Parsed road objects.
   * @param {number} altitude - Camera altitude in meters (affects spacing).
   * @param {number} dotCap   - Maximum total dots to allocate.
   * @returns {number[]} Per-road dot budgets, same length as `roads`.
   */

  function allocateRoadDotBudgets(roads, altitude, dotCap) {
    const laneScale = laneScaleForAltitude(altitude);
    const planned = roads.map((road) => {
      const ideal = computeDotCount(road, altitude);
      if (ideal <= 0) return 0;
      let lengthM = 0;
      for (const d of road.segmentDist) lengthM += d;
      const bucket =
        layerState._liveMode && road.flow ? flowBucket(road.flow.level) : 'sim';
      const headway = LANE_HEADWAY_M[bucket] || LANE_HEADWAY_M.sim;
      const capPerLane = Math.max(1, Math.floor(lengthM / headway));
      const lanes = laneCountForRoad(road, laneScale);
      return Math.min(ideal, lanes * capPerLane);
    });
    const budgets = new Array(roads.length).fill(0);
    let remaining = Math.max(0, dotCap);

    // Pass 1 — fairness seed: give one dot to every road (highest-demand first)
    const firstPassOrder = planned
      .map((count, index) => ({ count, index }))
      .sort((a, b) => b.count - a.count);

    for (const entry of firstPassOrder) {
      if (remaining <= 0) break;
      if (entry.count <= 0) continue;
      budgets[entry.index] = 1;
      remaining -= 1;
    }

    if (remaining <= 0) return budgets;

    // Pass 2 — proportional distribution of the remaining budget
    let totalRemainder = 0;
    for (let i = 0; i < planned.length; i++) {
      totalRemainder += Math.max(0, planned[i] - budgets[i]);
    }
    if (totalRemainder <= 0) return budgets;

    const residuals = [];
    let assigned = 0;
    for (let i = 0; i < planned.length; i++) {
      const cap = Math.max(0, planned[i] - budgets[i]);
      if (cap <= 0) continue;
      const ideal = (cap / totalRemainder) * remaining;
      const add = Math.min(cap, Math.floor(ideal));
      budgets[i] += add;
      assigned += add;
      residuals.push({ index: i, residual: ideal - add });
    }

    // Pass 3 — largest-remainder: hand out leftover dots from floor rounding
    let leftover = remaining - assigned;
    if (leftover > 0 && residuals.length > 0) {
      residuals.sort((a, b) => b.residual - a.residual);
      let cursor = 0;
      while (leftover > 0 && residuals.length > 0) {
        const idx = residuals[cursor % residuals.length].index;
        if (budgets[idx] < planned[idx]) {
          budgets[idx] += 1;
          leftover -= 1;
        }
        cursor += 1;
        // Safety valve: avoid infinite loop if all roads are already at their ideal
        if (cursor > residuals.length * 3 && leftover > 0) break;
      }
    }

    return budgets;
  }

  /**
   * Derive the layer's honest feed presentation from its live-flow state.
   *
   * The three states a user can be in, and what each must read as:
   *  - keyless → `mode:'sim'` (the manager maps that to a FALLBACK chip) with a
   *    label that never claims live data;
   *  - live and healthy → LIVE with real coverage;
   *  - live but flow-down → an `error` string, so the chip degrades and says
   *    the colors on screen are simulated. Never a stale "LIVE · N% cov".
   *
   * @param {Object} [input]
   * @param {boolean} [input.liveMode] - `/api/tomtom/status` reported a key.
   * @param {boolean} [input.fetching] - A viewport load is in flight.
   * @param {boolean} [input.awaitingCoverage] - Auto has no accepted snapshot for this scale.
   * @param {string|null} [input.flowError] - `deriveTrafficFlowError` result, if any.
   * @param {boolean} [input.stale] - The flow came from cached proxy tiles.
   * @param {number} [input.coveragePct] - Share of shown dots on matched roads, 0–100.
   * @param {boolean} [input.statusUnavailable] - The status probe itself failed.
   * @param {string} [input.roadSource] - Name of the geometry being drawn.
   * @returns {{mode:'live'|'sim', error:string|null, loadingLabel:string}}
   */

  function trafficFeedPresentation({
    liveMode = false,
    fetching = false,
    awaitingCoverage = false,
    flowError = null,
    stale = false,
    coveragePct = 0,
    statusUnavailable = false,
    roadSource = 'OpenStreetMap',
    canSimulate = true,
    statusKnown = true,
  } = {}) {
    // A live-only source is still syncing until its status probe settles.
    if (!liveMode && !canSimulate && !statusKnown) {
      return {
        mode: 'live',
        error: null,
        loadingLabel: t('Syncing flow · Roads: {source}', {
          source: roadSource,
        }),
      };
    }
    if (!liveMode && !canSimulate && statusKnown) {
      const reason = statusUnavailable
        ? t('Traffic service unavailable')
        : t('Provider API key required');
      return { mode: 'live', error: reason, loadingLabel: reason };
    }
    // `mode` is the CONFIGURED source (live key present vs keyless), not this
    // instant's health — health rides on `error`. The qa-traffic harness pins
    // that meaning.
    const mode = liveMode ? 'live' : 'sim';
    if (liveMode && flowError) {
      if (!canSimulate) {
        const reason = translateKnown(flowError);
        return { mode, error: reason, loadingLabel: reason };
      }
      // One string for both fields. The manager's meta line renders `error` and
      // drops `loadingLabel` in its error branch, so the owner's SIMULATED copy
      // has to BE the error text or the steady state reverts to a bare
      // "TomTom daily budget reached" that never says what is on screen.
      // The reason is ours (flow.js marks it) or carries an HTTP code.
      const degraded = t('SIMULATED — {reason}', {
        reason: translateKnown(flowError),
      });
      return { mode, error: degraded, loadingLabel: degraded };
    }
    // Cached proxy tiles (TomTom budget spent or upstream failing) are not live.
    if (liveMode && stale && !fetching) {
      return {
        mode,
        error: null,
        loadingLabel: t('STALE · Roads: {source} · Flow: cached TomTom tiles', {
          source: roadSource,
        }),
      };
    }
    // TomTom and Hybrid name their geometry; OpenStreetMap keeps its match copy.
    if (liveMode && roadSource === 'TomTom') {
      // Withdrawal or cancellation between scales has no result to
      // announce. A completed empty snapshot still carries a status.
      if (awaitingCoverage && !fetching && !coveragePct)
        return { mode, error: null, loadingLabel: '' };
      return {
        mode,
        error: null,
        loadingLabel: fetching
          ? t('Syncing flow · Roads: {source}', { source: roadSource })
          : coveragePct > 0
            ? t('LIVE · Roads: {source} · Roads without flow hidden', {
                source: roadSource,
              })
            : t('LIVE · Roads: {source} · No flow roads in view', {
                source: roadSource,
              }),
      };
    }
    if (liveMode && roadSource === 'TomTom + OpenStreetMap') {
      return {
        mode,
        error: null,
        loadingLabel: fetching
          ? t('Syncing flow · Roads: {source}', { source: roadSource })
          : coveragePct > 0
            ? t('LIVE · Roads: {source} · Flow {percent}%', {
                source: roadSource,
                percent: coveragePct,
              })
            : t('SIMULATED · Roads: {source} · Flow {percent}%', {
                source: roadSource,
                percent: coveragePct,
              }),
      };
    }
    if (liveMode) {
      return {
        mode,
        error: null,
        loadingLabel: fetching
          ? t(
              'Syncing flow · Roads: OpenStreetMap · Flow: TomTom · Unmatched: simulated',
            )
          : coveragePct > 0
            ? coveragePct < 100
              ? t(
                  'LIVE · Roads: OpenStreetMap · Flow: TomTom · {percent}% cov · Unmatched: simulated',
                  {
                    percent: coveragePct,
                  },
                )
              : t(
                  'LIVE · Roads: OpenStreetMap · Flow: TomTom · {percent}% cov',
                  {
                    percent: coveragePct,
                  },
                )
            : t('SIMULATED · Roads: OpenStreetMap · Flow: TomTom (no matches)'),
      };
    }
    // Keyless simulation — one terse line that names the mode and the remedy
    // (owner's copy shape). The chip's own progress text carries "working";
    // this line must never imply a live feed.
    return {
      mode,
      error: null,
      loadingLabel: statusUnavailable
        ? t('SIMULATED — traffic service unreachable')
        : t('SIMULATED — add TomTom key for live'),
    };
  }

  /**
   * Apply late-arriving flow data to already-rendered dots without a respawn:
   * color, jam size, and speed update in place; closed roads' dots hide.
   * Density bunching intentionally waits for the next natural re-render —
   * color and speed are the live signal, dot count is a refinement.
   * @param {string} label - Render log label (for the console trace).
   */

  function recolorDotsInPlace(label) {
    if (!layerState._liveMode || !layerState._dots.length) return;
    layerState._bucketCounts = { free: 0, slow: 0, jam: 0, sim: 0 };
    let closedDots = 0;
    const now = Date.now();
    for (const dot of layerState._dots) {
      const flow = dot.road?.source ? dot.road.source.flow : dot.road?.flow;
      dot.road.flow = flow;
      if (flow?.closure || (!flow && layerState._uncoveredMode === 'hide')) {
        parts.style.showDot(dot, false);
        dot.mps = 0;
        closedDots += 1;
        continue;
      }
      parts.style.showDot(dot, true);
      const bucket = flow ? flowBucket(flow.level) : null;
      dot.bucket = bucket;
      parts.style.paintDot(dot, bucket);
      dot.nominalSize =
        parts.style.baseDotSize(dot.road?.type, bucket) +
        (bucket === 'jam' ? 1 : 0) +
        parts.style.activeSizeDelta(bucket);
      // Late flow can move a dot between buckets — keep the preset halo in
      // step (no-op writes under the normal profile, whose dots have none).
      if (parts.style.presetProfileActive())
        parts.style.applyOutline(dot.point, bucket);
      dot.mps = dot.baseMps * (flow ? flowSpeedScale(flow.level) : 1);
      dot.dirty = true;
      // Late flow tags/untags shared road-level stop-and-go creep + city-scale
      // prominence the same way it rescales speed.
      if (bucket === 'jam' && parts.style.jamDensityOn()) {
        dot.jamCreep = true;
        parts.style.emphasizeJamDot(dot);
      } else {
        dot.jamCreep = false;
      }
      layerState._bucketCounts[bucket || 'sim'] += 1;
    }
    parts.animation?.flushDirtyDots?.(now);
    layerState._count = layerState._dots.length - closedDots;
    layerState._closedRoads = layerState._roads.reduce(
      (n, r) => n + (r.flow?.closure ? 1 : 0),
      0,
    );
    const visible = parts.rendering.visibleRoadsForAltitude(
      layerState._roads,
      layerState._lastRenderAltitude,
    );
    parts.rendering.rebuildHeatLines(visible);
    parts.jamCallouts?.update?.(visible, layerState._lastRenderAltitude);
    console.log(
      `[Data:Traffic] Flow recolor (${label}): ${layerState._dots.length} dots, closedDots=${closedDots}`,
    );
  }
  return {
    parseRoads,
    computeDotCount,
    allocateRoadDotBudgets,
    trafficFeedPresentation,
    recolorDotsInPlace,
  };
}
