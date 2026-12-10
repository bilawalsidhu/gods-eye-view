import { DOT_FADE_MS } from './retention.js';
import { flowBucket, flowSpeedScale } from '../../data/trafficFlowStyle.js';
import { lerpInto } from '../../geo/vector.js';
import { canvasOf, findCamera, findFrame } from '../../render/rendererOf.js';
import {
  createRenderPace,
  createScreenSpeed,
  paceHzForSpeed,
} from '../../renderPace.js';
import { locateAlongRoad } from '../../data/trafficQueue.js';
import {
  SPEED_MPS,
  MAX_DOTS,
  CREEP_BURST,
  LANE_HEADWAY_M,
  LANE_SPEED_FACTORS,
  SHARED_CREEP_MOVE_MS,
  SHARED_CREEP_STOP_MS,
  laneCountForRoad,
  laneOffsetForRoad,
  laneScaleForAltitude,
  trafficTierBudget,
} from './policy.js';
import {
  TRAFFIC_SPRITE_BASE_SIZE,
  spriteScaleForPixelSize,
  trafficSpriteRef,
} from './sprites.js';

/** How often on-screen dot speed is re-measured for adaptive render pacing. */
const PACE_READ_MS = 250;
/** Minimum held Hz while traffic vehicles are animating. */
const TRAFFIC_MIN_ANIM_HZ = 12;
/** Max strided moving dots sampled into `createScreenSpeed` per pace tick. */
const PACE_SAMPLE_CAP = 64;
/** Clamp boundary overshoot carryover so tab wakes never teleport across roads. */
const MAX_OVERSHOOT_MS = 250;

const SHARED_CREEP_CYCLE_MS = SHARED_CREEP_MOVE_MS + SHARED_CREEP_STOP_MS;

const VEHICLE_SCALE_BY_DISTANCE = Object.freeze({
  near: 300,
  nearValue: 1.0,
  far: 3000,
  farValue: 0.72,
});
/** Real-world car/SUV length (m) for dynamic ground-plane vehicle rendering. */
const VEHICLE_TRUE_SIZE_M = 6.2;

function segmentBearing(road, segIdx, direction) {
  const courses = road?.segmentCourse;
  const raw = courses && segIdx < courses.length ? courses[segIdx] : 0;
  return direction > 0 ? raw : (raw + 180) % 360;
}

/** Deterministic 32-bit FNV-1a hash for road+direction speed jitter & creep phase. */
function hashRoadDirection(road, direction) {
  let h = 2166136261 >>> 0;
  const key = road?.key;
  if (typeof key === 'string' && key.length) {
    for (let i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
  } else {
    const a = road?.waypoints?.[0];
    const b = road?.waypoints?.[road.waypoints.length - 1];
    const seed = `${Math.round(a?.x || 0)},${Math.round(a?.y || 0)},${Math.round(b?.x || 0)}`;
    for (let i = 0; i < seed.length; i++) {
      h ^= seed.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
  }
  h ^= direction > 0 ? 1 : 2;
  h = Math.imul(h, 16777619) >>> 0;
  return h;
}

/** Deterministic shared stop-and-go jam creep clock per road+direction. */
function sharedCreepClock(roadHash, now) {
  const phase = (roadHash >>> 16) % SHARED_CREEP_CYCLE_MS;
  const pos =
    (((now + phase) % SHARED_CREEP_CYCLE_MS) + SHARED_CREEP_CYCLE_MS) %
    SHARED_CREEP_CYCLE_MS;
  if (pos < SHARED_CREEP_MOVE_MS) {
    return { moving: true, until: now + (SHARED_CREEP_MOVE_MS - pos) };
  }
  return { moving: false, until: now + (SHARED_CREEP_CYCLE_MS - pos) };
}

/** Evaluate a laterally offset point along segment `segIdx` at fraction `t`. */
function offsetSegmentPoint(road, segIdx, t, off, out) {
  const a = road.waypoints[segIdx];
  const b = road.waypoints[segIdx + 1];
  const right = road.vertexRight;
  if (right && off !== 0 && right[segIdx] && right[segIdx + 1]) {
    const ra = right[segIdx];
    const rb = right[segIdx + 1];
    const ax = a.x + ra.x * off;
    const ay = a.y + ra.y * off;
    const az = a.z + ra.z * off;
    const bx = b.x + rb.x * off;
    const by = b.y + rb.y * off;
    const bz = b.z + rb.z * off;
    out.x = ax + (bx - ax) * t;
    out.y = ay + (by - ay) * t;
    out.z = az + (bz - az) * t;
    return out;
  }
  return lerpInto(a, b, t, out);
}

/** Distance along a road polyline from start to `(segIdx, t)`. */
function arcLengthAt(segmentDist, segIdx, t) {
  let s = 0;
  for (let i = 0; i < segIdx; i++) s += segmentDist[i];
  return s + (segmentDist[segIdx] || 0) * t;
}

export function createAnimation({ state: layerState, services, parts }) {
  /** The dots' draw items, gathered once a frame (or dirty subset in GPU mode). */
  const frameItems = [];
  const canPace = typeof services.render?.governorRequestRender === 'function';
  const pace = canPace
    ? createRenderPace({ owner: 'traffic', render: services.render })
    : null;
  const screenSpeed = createScreenSpeed();
  let paceReadMs = -Infinity;
  const sampleEnd = { x: 0, y: 0, z: 0 };

  function dotLateralOffset(dot) {
    const scale = layerState._laneScale || 1;
    return dot.direction * laneOffsetForRoad(dot.road, dot.lane || 0, scale);
  }

  /** Evaluate a GPU-animated dot's exact ECEF position and `t` at `now`. */
  function syncDotPosition(dot, now = Date.now()) {
    if (!layerState._gpuDots || !dot.segStartPos) return dot.point.pos;
    if (dot.segDurationMs > 0) {
      const frac = Math.min(
        1,
        Math.max(0, (now - dot.segStartMs) / dot.segDurationMs),
      );
      dot.t = dot.segStartT + (dot.segEndT - dot.segStartT) * frac;
      lerpInto(dot.segStartPos, dot.segEndPos, frac, dot.point.pos);
    } else {
      dot.point.pos.x = dot.segStartPos.x;
      dot.point.pos.y = dot.segStartPos.y;
      dot.point.pos.z = dot.segStartPos.z;
    }
    return dot.point.pos;
  }

  /** Compute fade factor in [0, 1] for birth, retirement, and road-end taper. */
  function dotFadeFactor(dot, now) {
    const remaining =
      dot.direction > 0
        ? dot.segIdx === dot.numSegments - 1
          ? (1 - dot.t) * dot.segmentDist[dot.segIdx]
          : Infinity
        : dot.segIdx === 0
          ? dot.t * dot.segmentDist[0]
          : Infinity;
    const endpointFade = Math.min(1, remaining / Math.max(1, dot.mps * 0.25));
    return Math.max(
      0,
      Math.min(
        1,
        (now - dot.born) / DOT_FADE_MS,
        dot.retiring ? 1 - (now - dot.retiring) / DOT_FADE_MS : 1,
        endpointFade,
      ),
    );
  }

  /**
   * Build or update a dot's GPU `IconItem` and schedule its current road
   * segment (`lerp` or `hold`) so the vertex shader moves it without CPU work
   * until the next segment boundary, shared creep toggle, or fade window.
   */
  function planGpuSegment(dot, now, prevCourse = null) {
    const off = dotLateralOffset(dot);
    offsetSegmentPoint(dot.road, dot.segIdx, dot.t, off, dot.segStartPos);
    dot.point.pos.x = dot.segStartPos.x;
    dot.point.pos.y = dot.segStartPos.y;
    dot.point.pos.z = dot.segStartPos.z;

    const bearing = segmentBearing(dot.road, dot.segIdx, dot.direction);
    const fade = dotFadeFactor(dot, now);
    dot.point.pixelSize = dot.nominalSize * fade;

    const hidden = dot.point.show === false;
    let burst = now < (dot.stoppedUntil || 0) ? 0 : 1;
    let creepUntil = Infinity;
    if (burst > 0 && dot.jamCreep) {
      const clock = sharedCreepClock(dot.roadHash, now);
      creepUntil = clock.until;
      if (!clock.moving) burst = 0;
      else burst *= CREEP_BURST;
    }

    const moving = !hidden && burst > 0 && dot.mps > 0;
    let motion;
    if (!moving) {
      dot.segEndPos.x = dot.segStartPos.x;
      dot.segEndPos.y = dot.segStartPos.y;
      dot.segEndPos.z = dot.segStartPos.z;
      dot.segStartMs = now;
      dot.segEndMs = now;
      dot.segDurationMs = 0;
      dot.segStartT = dot.t;
      dot.segEndT = dot.t;
      dot.fadeWakeMs = 0;
      dot.nextEventMs =
        !hidden && dot.mps > 0
          ? now < (dot.stoppedUntil || 0)
            ? dot.stoppedUntil
            : dot.jamCreep
              ? creepUntil
              : Infinity
          : Infinity;
      motion = { kind: 'hold', courseDeg: bearing };
    } else {
      const effMps = Math.max(0.01, dot.mps * burst);
      const length = Math.max(0.001, dot.segmentDist[dot.segIdx]);
      const remFrac = dot.direction > 0 ? 1 - dot.t : dot.t;
      const remM = remFrac * length;
      const segDurMs = (remM / effMps) * 1000;
      let endMs = now + segDurMs;
      let endT = dot.direction > 0 ? 1 : 0;
      if (creepUntil < endMs) {
        const frac = Math.max(0, (creepUntil - now) / Math.max(1, segDurMs));
        endMs = creepUntil;
        endT = dot.t + (endT - dot.t) * frac;
      }
      offsetSegmentPoint(dot.road, dot.segIdx, endT, off, dot.segEndPos);
      dot.segStartMs = now;
      dot.segEndMs = endMs;
      dot.segDurationMs = Math.max(0, endMs - now);
      dot.segStartT = dot.t;
      dot.segEndT = endT;
      dot.nextEventMs = endMs;

      const isLastSeg =
        dot.direction > 0
          ? dot.segIdx === dot.numSegments - 1
          : dot.segIdx === 0;
      if (isLastSeg) {
        const fadeSpanMs = (Math.max(1, dot.mps * 0.25) / effMps) * 1000;
        dot.fadeWakeMs = Math.max(now, endMs - Math.min(280, fadeSpanMs));
      } else {
        dot.fadeWakeMs = 0;
      }

      motion = {
        kind: 'lerp',
        from: {
          x: dot.segStartPos.x,
          y: dot.segStartPos.y,
          z: dot.segStartPos.z,
        },
        to: {
          x: dot.segEndPos.x,
          y: dot.segEndPos.y,
          z: dot.segEndPos.z,
        },
        t0: now,
        t1: Math.max(now + 1, endMs),
        course0Deg: bearing,
        courseSlopeDeg: 0,
      };
    }

    const dotStyle = layerState._dotStyle === 'vehicles' ? 'vehicles' : 'dots';
    const hasHalo = Boolean(dot.point.outlineWidth > 0);
    const baseScale = spriteScaleForPixelSize(dotStyle, dot.nominalSize);
    const scale =
      dotStyle === 'dots' ? baseScale * Math.max(0.05, fade) : baseScale;

    let icon = dot.icon;
    if (!icon) {
      icon = {
        id: dot.point.id,
        pos: { x: 0, y: 0, z: 0 },
        disableDepthTest: 0,
      };
      dot.icon = icon;
    }
    icon.pos.x = dot.segStartPos.x;
    icon.pos.y = dot.segStartPos.y;
    icon.pos.z = dot.segStartPos.z;
    icon.image = trafficSpriteRef(dotStyle, hasHalo);
    icon.size = TRAFFIC_SPRITE_BASE_SIZE[dotStyle];
    icon.scale = scale;
    icon.alpha = fade;
    icon.color = dot.point.color;
    icon.show = !hidden && fade > 0;
    if (dotStyle === 'vehicles') {
      icon.scaleByDistance = VEHICLE_SCALE_BY_DISTANCE;
      icon.fadeByDistance = dot.point.fadeByDistance;
      if (layerState._iconTrueSize) {
        icon.trueSizeM = VEHICLE_TRUE_SIZE_M;
        icon.alignGroundPlane = true;
      } else {
        icon.trueSizeM = undefined;
        icon.alignGroundPlane = undefined;
      }
    } else {
      icon.scaleByDistance = dot.point.scaleByDistance;
      icon.fadeByDistance = dot.point.fadeByDistance;
      icon.trueSizeM = undefined;
      icon.alignGroundPlane = undefined;
    }
    icon.rotationMode = dotStyle === 'dots' ? 'screen' : 'course';
    icon.course = bearing;
    icon.motion = motion;
    if (
      prevCourse !== null &&
      prevCourse !== bearing &&
      layerState._courseGlide &&
      dotStyle !== 'dots'
    ) {
      icon.courseGlide = { fromCourseDeg: prevCourse, t0: now, rateDps: 360 };
    } else {
      icon.courseGlide = undefined;
    }
    dot.course = bearing;
    dot.dirty = false;
    return icon;
  }

  /**
   * Send every dot's point item to the draw set (legacy points mode) or flush
   * only dirty rows (GPU icons mode).
   */
  function flushDots() {
    const dots = layerState._dots;
    frameItems.length = dots.length;
    for (let i = 0; i < dots.length; i++) frameItems[i] = dots[i].point;
    layerState._dotSet?.upsert(frameItems);
  }

  /** Immediately flush dirty dots in GPU mode (after style/flow/speed/zoom changes). */
  function flushDirtyDots(now = Date.now()) {
    if (!layerState._dotSet || !layerState._dots.length) return;
    if (!layerState._gpuDots) {
      for (const dot of layerState._dots) {
        if (!dot.dirty) continue;
        offsetSegmentPoint(
          dot.road,
          dot.segIdx,
          dot.t,
          dotLateralOffset(dot),
          dot.point.pos,
        );
        dot.dirty = false;
      }
      flushDots();
      return;
    }
    frameItems.length = 0;
    for (let i = 0; i < layerState._dots.length; i++) {
      const dot = layerState._dots[i];
      if (!dot.dirty) continue;
      syncDotPosition(dot, now);
      frameItems.push(planGpuSegment(dot, now, null));
    }
    if (frameItems.length) layerState._dotSet.upsert(frameItems);
  }

  function updateRenderPace(now) {
    if (!pace || !layerState._renderHeld) return;
    const budget = trafficTierBudget(layerState._qualityTier);
    const maxHz = budget.paceMaxHz;
    if (layerState._heightPending) {
      pace.set(maxHz);
      return;
    }
    if (now - paceReadMs < PACE_READ_MS) return;
    paceReadMs = now;
    const viewer = layerState._viewer;
    const pose = findCamera(viewer)?.pose?.();
    const canvas = canvasOf(viewer);
    const dots = layerState._dots;
    if (
      !pose ||
      !dots.length ||
      layerState._showDots === false ||
      !screenSpeed.begin(pose, canvas?.clientHeight || 900)
    ) {
      pace.set(Math.min(maxHz, 15));
      return;
    }
    const stride = Math.max(1, Math.floor(dots.length / PACE_SAMPLE_CAP));
    for (let i = 0; i < dots.length; i += stride) {
      const dot = dots[i];
      if (dot.point.show === false || !(dot.mps > 0)) continue;
      const a = dot.waypoints[dot.segIdx];
      const b = dot.waypoints[dot.segIdx + 1];
      const len = Math.max(0.001, dot.segmentDist[dot.segIdx]);
      const dir = dot.direction > 0 ? 1 : -1;
      const dx = ((b.x - a.x) / len) * dot.mps * dir;
      const dy = ((b.y - a.y) / len) * dot.mps * dir;
      const dz = ((b.z - a.z) / len) * dot.mps * dir;
      const pos = syncDotPosition(dot, now);
      sampleEnd.x = pos.x + dx;
      sampleEnd.y = pos.y + dy;
      sampleEnd.z = pos.z + dz;
      screenSpeed.add(pos, sampleEnd, 1);
    }
    const pxPerSec = screenSpeed.pxPerSec(1);
    const desired = Math.max(TRAFFIC_MIN_ANIM_HZ, paceHzForSpeed(pxPerSec));
    pace.set(Math.min(maxHz, desired));
  }

  function syncRenderDemand() {
    // Hidden dots (`dots` off) need no frames; lines-only views idle at 0 Hz.
    const needed = Boolean(
      layerState._enabled &&
      ((layerState._showDots !== false && layerState._dots.length) ||
        parts.rendering.heatPulsing?.()),
    );
    if (!needed && layerState._heightPending) parts.retention.finishHeights();
    if (needed === Boolean(layerState._renderHeld)) {
      if (needed && pace) {
        paceReadMs = -Infinity;
        updateRenderPace(Date.now());
      }
      return;
    }
    layerState._renderHeld = needed;
    if (needed) {
      layerState._lastAnimTime = 0;
      paceReadMs = -Infinity;
      if (pace) {
        const budget = trafficTierBudget(layerState._qualityTier);
        pace.start();
        pace.set(Math.min(budget.paceMaxHz, 20));
      } else {
        services.render.holdContinuousRender('traffic');
      }
      findFrame(layerState._viewer)?.requestRender('traffic');
    } else if (pace) {
      pace.stop();
    } else {
      services.render.releaseContinuousRender('traffic');
    }
  }

  /**
   * Spawn animated dot/vehicle primitives along a single road with lateral
   * lane separation and deterministic per-lane headway & speed (zero
   * overtaking or opposing-lane collisions).
   */
  function spawnDotsForRoad(road, altitude, budgetCount = null) {
    const flow = layerState._liveMode ? road.flow : null;
    if (flow?.closure) return;
    if (layerState._liveMode && !flow && layerState._uncoveredMode === 'hide')
      return;

    const count = Number.isFinite(budgetCount)
      ? Math.max(0, Math.floor(budgetCount))
      : parts.model.computeDotCount(road, altitude);
    const numSegments = road.waypoints.length - 1;
    if (numSegments < 1 || count <= 0) return;

    const baseMps = SPEED_MPS[road.type] || 5;
    const bucket = flow ? flowBucket(flow.level) : null;
    const pixelSize =
      parts.style.baseDotSize(road.type, bucket) +
      (bucket === 'jam' ? 1 : 0) +
      parts.style.activeSizeDelta(bucket);
    const outline = bucket ? parts.style.outlineOf(bucket) : null;
    const flowSpeed = flow ? flowSpeedScale(flow.level) : 1;
    const now = Date.now();
    const dotCap = Math.min(
      MAX_DOTS,
      trafficTierBudget(layerState._qualityTier).maxDots,
    );

    let totalLen = 0;
    for (const d of road.segmentDist) totalLen += d;
    const laneScale = layerState._laneScale || laneScaleForAltitude(altitude);
    const numLanes = laneCountForRoad(road, laneScale);
    const headway = LANE_HEADWAY_M[bucket || 'sim'] || 26;
    const capacity = Math.max(1, Math.floor(totalLen / headway));
    const slotStep = totalLen > 0 ? totalLen / capacity : 0;

    // Collect existing lane-mates on this road so incremental spawns take free
    // headway slots relative to existing traffic without colliding.
    const laneState = new Map();
    for (let i = 0; i < layerState._dots.length; i++) {
      const existing = layerState._dots[i];
      if (existing.road !== road || existing.retiring) continue;
      if (layerState._gpuDots) syncDotPosition(existing, now);
      const laneKey = `${existing.direction}:${existing.lane || 0}`;
      let entry = laneState.get(laneKey);
      const s = arcLengthAt(road.segmentDist, existing.segIdx, existing.t);
      if (!entry) {
        entry = { sRef: s, used: new Set([0]), count: 1 };
        laneState.set(laneKey, entry);
      } else {
        entry.count++;
        if (slotStep > 0) {
          const idx =
            Math.round(
              ((((s - entry.sRef) % totalLen) + totalLen) % totalLen) /
                slotStep,
            ) % capacity;
          entry.used.add(idx);
        }
      }
    }

    const scaleCurve = Object.freeze({
      near: 100,
      nearValue: 1.5,
      far: layerState._fadeScaleFar,
      farValue: bucket === 'jam' && parts.style.jamDensityOn() ? 0.55 : 0.3,
    });
    const fadeCurve = Object.freeze({
      near: 100,
      nearValue: 1.0,
      far: layerState._fadeTransFar,
      farValue: 0.0,
    });
    const color = parts.style.dotColor(bucket);
    const jamCreep = Boolean(bucket === 'jam' && parts.style.jamDensityOn());

    const spawned = [];
    for (let i = 0; i < count; i++) {
      if (layerState._dots.length >= dotCap) break;

      const direction = road.oneway ? road.oneway : i % 2 === 0 ? 1 : -1;
      const roadHash = hashRoadDirection(road, direction);
      const lane = Math.floor(road.oneway ? i : i / 2) % numLanes;
      const laneKey = `${direction}:${lane}`;
      let entry = laneState.get(laneKey);
      if (!entry) {
        const phase =
          ((((roadHash ^ Math.imul(lane + 1, 2654435761)) >>> 0) % 1000) /
            1000) *
          slotStep;
        entry = { sRef: phase, used: new Set(), count: 0 };
        laneState.set(laneKey, entry);
      }
      let slot = entry.count % capacity;
      for (let attempt = 0; attempt < capacity; attempt++) {
        const candidate = (slot + attempt) % capacity;
        if (!entry.used.has(candidate)) {
          slot = candidate;
          break;
        }
      }
      entry.used.add(slot);
      entry.count++;

      const s = totalLen > 0 ? (entry.sRef + slot * slotStep) % totalLen : 0;
      const { segIdx, t } = locateAlongRoad(road.segmentDist, s);

      const laneFactor =
        LANE_SPEED_FACTORS[Math.min(lane, LANE_SPEED_FACTORS.length - 1)];
      const roadJitter = 0.9 + ((roadHash & 0xffff) / 0xffff) * 0.2;
      const laneBaseMps =
        baseMps * layerState._speedScale * laneFactor * roadJitter;
      const mps = laneBaseMps * flowSpeed;

      const id = layerState._nextDotId++;
      const off = direction * laneOffsetForRoad(road, lane, laneScale);
      const point = {
        id: `dot:${id}`,
        pos: offsetSegmentPoint(road, segIdx, t, off, { x: 0, y: 0, z: 0 }),
        pixelSize,
        color,
        scaleByDistance: scaleCurve,
        fadeByDistance: fadeCurve,
        disableDepthTest: 0,
        ...outline,
      };

      const dot = {
        id,
        index: layerState._dots.length,
        born: now,
        retiring: 0,
        nominalSize: pixelSize,
        recycle: false,
        point,
        icon: null,
        dirty: false,
        road,
        roadHash,
        lane,
        bucket,
        waypoints: road.waypoints,
        segmentDist: road.segmentDist,
        numSegments,
        segIdx,
        t,
        mps,
        baseMps: laneBaseMps,
        direction,
        jamCreep,
        // GPU motion-segment schedule fields (unused in legacy points mode).
        segStartPos: { x: point.pos.x, y: point.pos.y, z: point.pos.z },
        segEndPos: { x: point.pos.x, y: point.pos.y, z: point.pos.z },
        segStartMs: now,
        segEndMs: now,
        segDurationMs: 0,
        segStartT: t,
        segEndT: t,
        nextEventMs: now,
        fadeWakeMs: 0,
        course: segmentBearing(road, segIdx, direction),
      };

      if (layerState._gpuDots) {
        spawned.push(planGpuSegment(dot, now, null));
      } else {
        spawned.push(point);
      }

      layerState._bucketCounts[bucket || 'sim'] += 1;
      layerState._motion.added++;
      layerState._dots.push(dot);
    }
    if (spawned.length) layerState._dotSet?.upsert(spawned);
    syncRenderDemand();
  }

  /** Advance dot along segments by `travelM` metres (preserving exact headway). */
  function advanceAlongRoad(dot, travelM, now) {
    let rem = travelM;
    const maxSteps = dot.numSegments + 2;
    for (let step = 0; step < maxSteps && rem > 0; step++) {
      const length = Math.max(0.001, dot.segmentDist[dot.segIdx]);
      const available = (dot.direction > 0 ? 1 - dot.t : dot.t) * length;
      if (rem < available) {
        dot.t += (rem / length) * dot.direction;
        return false;
      }
      rem -= available;
      const next = dot.segIdx + dot.direction;
      if (next < 0 || next >= dot.numSegments) {
        dot.segIdx = dot.direction > 0 ? 0 : dot.numSegments - 1;
        dot.t = dot.direction > 0 ? 0 : 1;
        dot.id = layerState._nextDotId++;
        dot.born = now;
        layerState._motion.recycled++;
        return true;
      }
      dot.segIdx = next;
      dot.t = dot.direction > 0 ? 0 : 1;
    }
    return false;
  }

  /** Advance one dot in GPU mode when a segment/creep/fade/height event fires. */
  function stepGpuDot(dot, now) {
    const prevCourse = dot.course;
    syncDotPosition(dot, now);

    if (dot.recycle) {
      dot.id = layerState._nextDotId++;
      dot.segIdx = dot.direction > 0 ? 0 : dot.numSegments - 1;
      dot.t = dot.direction > 0 ? 0 : 1;
      dot.born = now;
      dot.recycle = false;
      layerState._motion.recycled++;
      return planGpuSegment(dot, now, null);
    }

    if (now >= dot.nextEventMs && dot.point.show !== false && dot.mps > 0) {
      const overshootMs = Math.min(
        MAX_OVERSHOOT_MS,
        Math.max(0, now - dot.nextEventMs),
      );
      let burst = now < (dot.stoppedUntil || 0) ? 0 : 1;
      if (burst > 0 && dot.jamCreep) {
        const clock = sharedCreepClock(dot.roadHash, now);
        burst = clock.moving ? CREEP_BURST : 0;
      }
      // Do not gate on `segDurationMs > 0` — a dot starting at `t = 1` (or `t = 0`
      // reverse) or on a zero-length segment must still advance instead of sticking.
      const atSegmentEnd =
        burst > 0 && (dot.direction > 0 ? dot.t >= 0.9999 : dot.t <= 0.0001);
      if (atSegmentEnd) {
        const next = dot.segIdx + dot.direction;
        if (next < 0 || next >= dot.numSegments) {
          dot.t = dot.direction > 0 ? 1 : 0;
          dot.recycle = true;
          const icon = planGpuSegment(dot, now, null);
          icon.alpha = 0;
          icon.show = false;
          dot.nextEventMs = now;
          return icon;
        }
        dot.segIdx = next;
        dot.t = dot.direction > 0 ? 0 : 1;
        if (overshootMs > 0) {
          advanceAlongRoad(dot, (overshootMs / 1000) * dot.mps * burst, now);
        }
      }
    }

    return planGpuSegment(dot, now, prevCourse);
  }

  /**
   * Per-frame animation callback registered on `scene.preRender`.
   *
   * In GPU icons mode, 97–99% of dots skip GPU upserts in O(1) while the vertex
   * shader moves them smoothly along their offset lane segments; we still keep
   * `dot.point.pos` synced in-place via 3-float lerp (~0.04 ms, zero GPU writes)
   * so 2D detection brackets stay pixel-locked between 125 ms label solves.
   */
  function animate() {
    syncRenderDemand();
    if (!layerState._renderHeld) return;
    const now = Date.now();
    const dt = layerState._lastAnimTime
      ? Math.min((now - layerState._lastAnimTime) / 1000, 0.1)
      : 0.016;
    layerState._lastAnimTime = now;

    const frameNum = layerState._animFrame;
    if (layerState._heightPending) parts.retention.easeHeights(dt, frameNum);

    if (layerState._gpuDots) {
      if (layerState._showDots !== false && layerState._dots.length) {
        frameItems.length = 0;
        const dots = layerState._dots;
        for (let i = 0; i < dots.length; i++) {
          const dot = dots[i];
          const roadMoved = dot.road._heightMovedFrame === frameNum;
          const fading =
            dot.retiring > 0 ||
            now - dot.born < DOT_FADE_MS ||
            (dot.fadeWakeMs > 0 && now >= dot.fadeWakeMs);
          if (!dot.dirty && !roadMoved && !fading && now < dot.nextEventMs) {
            if (dot.point.show !== false) syncDotPosition(dot, now);
            continue;
          }
          frameItems.push(stepGpuDot(dot, now));
        }
        if (frameItems.length)
          layerState._dotSet?.upsert(frameItems, { requestRender: false });
      }
    } else {
      for (let i = 0; i < layerState._dots.length; i++) {
        const dot = layerState._dots[i];
        if (dot.recycle) {
          dot.id = layerState._nextDotId++;
          dot.segIdx = dot.direction > 0 ? 0 : dot.numSegments - 1;
          dot.t = dot.direction > 0 ? 0 : 1;
          dot.born = now;
          dot.recycle = false;
          layerState._motion.recycled++;
        }
        dot.point.pixelSize = dot.nominalSize * dotFadeFactor(dot, now);

        let burst = now < (dot.stoppedUntil || 0) ? 0 : 1;
        if (burst > 0 && dot.jamCreep) {
          const clock = sharedCreepClock(dot.roadHash, now);
          burst = clock.moving ? CREEP_BURST : 0;
        }

        let travel = dot.mps * burst * dt;
        while (travel > 0) {
          const length = Math.max(0.001, dot.segmentDist[dot.segIdx]);
          const available = (dot.direction > 0 ? 1 - dot.t : dot.t) * length;
          if (travel < available) {
            dot.t += (travel / length) * dot.direction;
            break;
          }
          travel -= available;
          const next = dot.segIdx + dot.direction;
          if (next < 0 || next >= dot.numSegments) {
            dot.t = dot.direction > 0 ? 1 : 0;
            dot.point.pixelSize = 0;
            dot.recycle = true;
            break;
          }
          dot.segIdx = next;
          dot.t = dot.direction > 0 ? 0 : 1;
        }

        offsetSegmentPoint(
          dot.road,
          dot.segIdx,
          dot.t,
          dotLateralOffset(dot),
          dot.point.pos,
        );
      }
      flushDots();
    }

    updateRenderPace(now);

    // Subtle O(1) pulse on jam glow lines while dots hold the render loop.
    parts.rendering.pulseHeatLines?.(now);

    layerState._animFrame++;
  }

  /** Remove all primitives and reset dot/road arrays and counters. */
  function clearDots() {
    parts.retention.clear();
    if (layerState._dots.length) layerState._motion.rebuilds++;
    layerState._dotSet?.clear();
    parts.rendering.removeHeatLines();
    parts.jamCallouts?.clear?.();
    layerState._dots = [];
    layerState._roads = [];
    layerState._count = 0;
    layerState._bucketCounts = { free: 0, slow: 0, jam: 0, sim: 0 };
    layerState._closedRoads = 0;
    syncRenderDemand();
  }

  return {
    spawnDotsForRoad,
    animate,
    clearDots,
    syncRenderDemand,
    syncDotPosition,
    flushDirtyDots,
  };
}
