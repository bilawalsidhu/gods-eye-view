import { DOT_FADE_MS } from './retention.js';
import { flowBucket, flowSpeedScale } from '../../data/trafficFlowStyle.js';
import { lerpInto } from '../../geo/vector.js';
import { canvasOf, findCamera, findFrame } from '../../render/rendererOf.js';
import {
  createRenderPace,
  createScreenSpeed,
  paceHzForSpeed,
} from '../../renderPace.js';
import { queuePlatoons, locateAlongRoad } from '../../data/trafficQueue.js';
import {
  SPEED_MPS,
  MAX_DOTS,
  JAM_DOT_FAR_SCALE,
  CREEP_MOVE_MS,
  CREEP_STOP_MS,
  CREEP_BURST,
  trafficTierBudget,
} from './policy.js';
import {
  TRAFFIC_SPRITE_BASE_SIZE,
  spriteScaleForPixelSize,
  trafficSpriteRef,
} from './sprites.js';

/** How often on-screen dot speed is re-measured for adaptive render pacing. */
const PACE_READ_MS = 250;
/** Minimum held Hz while traffic vehicles or pulse lines are animating. */
const TRAFFIC_MIN_ANIM_HZ = 12;
/** Max strided moving dots sampled into `createScreenSpeed` per pace tick. */
const PACE_SAMPLE_CAP = 64;

/** Altitude-attenuating distance scales so streaks stay razor-thin at 3–5 km
 *  and vehicles stay realistic drone-shot scale close up without clumping. */
const STREAK_SCALE_BY_DISTANCE = Object.freeze({
  near: 350,
  nearValue: 1.0,
  far: 3200,
  farValue: 0.24,
});
const VEHICLE_SCALE_BY_DISTANCE = Object.freeze({
  near: 250,
  nearValue: 1.0,
  far: 1500,
  farValue: 0.35,
});
const VEHICLE_FADE_BY_DISTANCE = Object.freeze({
  near: 1400,
  nearValue: 1.0,
  far: 2400,
  farValue: 0.0,
});
/** Real-world car length (m) for ground-plane micro-vehicle rendering. */
const VEHICLE_TRUE_SIZE_M = 5.2;

function segmentBearing(road, segIdx, direction) {
  const courses = road?.segmentCourse;
  const raw = courses && segIdx < courses.length ? courses[segIdx] : 0;
  return direction > 0 ? raw : (raw + 180) % 360;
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
   * until the next segment boundary, creep toggle, stop-light, or fade window.
   */
  function planGpuSegment(dot, now, prevCourse = null) {
    const a = dot.waypoints[dot.segIdx];
    const b = dot.waypoints[dot.segIdx + 1];
    lerpInto(a, b, dot.t, dot.segStartPos);
    dot.point.pos.x = dot.segStartPos.x;
    dot.point.pos.y = dot.segStartPos.y;
    dot.point.pos.z = dot.segStartPos.z;

    const bearing = segmentBearing(dot.road, dot.segIdx, dot.direction);
    const fade = dotFadeFactor(dot, now);
    dot.point.pixelSize = dot.nominalSize * fade;

    const hidden = dot.point.show === false;
    let burst = now < dot.stoppedUntil ? 0 : 1;
    if (dot.creep) {
      if (now >= dot.creep.until) {
        dot.creep.moving = !dot.creep.moving;
        const [lo, hi] = dot.creep.moving ? CREEP_MOVE_MS : CREEP_STOP_MS;
        dot.creep.until = now + lo + Math.random() * (hi - lo);
      }
      if (!dot.creep.moving) burst = 0;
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
      if (hidden || dot.mps <= 0) dot.nextEventMs = Infinity;
      else if (now < dot.stoppedUntil) dot.nextEventMs = dot.stoppedUntil;
      else if (dot.creep && !dot.creep.moving)
        dot.nextEventMs = dot.creep.until;
      else dot.nextEventMs = Infinity;
      motion = { kind: 'hold', courseDeg: bearing };
    } else {
      const effMps = Math.max(0.01, dot.mps * burst);
      const length = Math.max(0.001, dot.segmentDist[dot.segIdx]);
      const remFrac = dot.direction > 0 ? 1 - dot.t : dot.t;
      const remM = remFrac * length;
      const segDurMs = (remM / effMps) * 1000;
      let endMs = now + segDurMs;
      let endT = dot.direction > 0 ? 1 : 0;
      if (dot.creep && dot.creep.until < endMs) {
        const frac = Math.max(
          0,
          (dot.creep.until - now) / Math.max(1, segDurMs),
        );
        endMs = dot.creep.until;
        endT = dot.t + (endT - dot.t) * frac;
      }
      lerpInto(a, b, endT, dot.segEndPos);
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

    const dotStyle = layerState._dotStyle || 'dots';
    const hasHalo = Boolean(dot.point.outlineWidth > 0);
    const speedRatio = dot.road?.flow ? flowSpeedScale(dot.road.flow.level) : 1;
    const baseScale = spriteScaleForPixelSize(
      dotStyle,
      dot.nominalSize,
      speedRatio,
    );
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
    if (dotStyle === 'streaks') {
      icon.scaleByDistance = STREAK_SCALE_BY_DISTANCE;
      icon.fadeByDistance = dot.point.fadeByDistance;
      icon.trueSizeM = undefined;
      icon.alignGroundPlane = undefined;
    } else if (dotStyle === 'vehicles') {
      icon.scaleByDistance = VEHICLE_SCALE_BY_DISTANCE;
      icon.fadeByDistance = VEHICLE_FADE_BY_DISTANCE;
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

  /** Immediately flush dirty dots in GPU mode (after style/flow/speed changes). */
  function flushDirtyDots(now = Date.now()) {
    if (!layerState._dotSet || !layerState._dots.length) return;
    if (!layerState._gpuDots) {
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
    // Hidden dots (`dots` off) need no frames; lines need them while jam
    // heat-lines pulse or animated flow-pulse lines are drawn.
    const needed = Boolean(
      layerState._enabled &&
      ((layerState._showDots !== false && layerState._dots.length) ||
        parts.rendering.heatPulsing?.()),
    );
    // Height easing only runs in a held frame. Settle it before releasing, so
    // a population emptied mid-correction cannot report loading forever.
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
   * Spawn animated dot primitives along a single road.
   *
   * Each dot is placed at a random position along the road, assigned a
   * randomized speed (base +/-30%), and given a direction (alternating
   * forward/backward to simulate two-way traffic).
   *
   * @param {{waypoints:Array<{x:number, y:number, z:number}>, segmentDist:number[], type:string, coords:number[][]}} road
   *   Parsed road object with pre-computed waypoints.
   * @param {number} altitude      - Camera altitude (used if budgetCount is null).
   * @param {number|null} [budgetCount=null] - Pre-allocated dot count. Falls back
   *   to `computeDotCount` when null.
   */

  function spawnDotsForRoad(road, altitude, budgetCount = null) {
    // Live flow styling (`road.flow` only exists in live mode; keyless path is
    // byte-identical): closures spawn nothing, congestion colors/slows dots.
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

    let placements = null;
    if (bucket === 'jam' && parts.style.jamDensityOn()) {
      let totalLen = 0;
      for (const d of road.segmentDist) totalLen += d;
      const platoons = queuePlatoons(totalLen, count);
      if (platoons.length) {
        placements = [];
        for (let p = 0; p < platoons.length; p++) {
          const dir = road.oneway ? road.oneway : p % 2 === 0 ? 1 : -1;
          for (const s of platoons[p]) {
            const { segIdx, t } = locateAlongRoad(road.segmentDist, s);
            placements.push({ segIdx, t, direction: dir });
          }
        }
      }
    }

    const scaleCurve = Object.freeze({
      near: 100,
      nearValue: 1.5,
      far: layerState._fadeScaleFar,
      farValue:
        bucket === 'jam' && parts.style.jamDensityOn()
          ? JAM_DOT_FAR_SCALE
          : 0.3,
    });
    const fadeCurve = Object.freeze({
      near: 100,
      nearValue: 1.0,
      far: layerState._fadeTransFar,
      farValue: 0.0,
    });
    const color = parts.style.dotColor(bucket);

    const spawned = [];
    for (let i = 0; i < count; i++) {
      if (layerState._dots.length >= dotCap) break;

      const segIdx = placements
        ? placements[i].segIdx
        : Math.floor(Math.random() * numSegments);
      const t = placements ? placements[i].t : Math.random();

      const noisedMps =
        baseMps * layerState._speedScale * (0.7 + Math.random() * 0.6);
      const mps = noisedMps * flowSpeed;

      const direction = placements
        ? placements[i].direction
        : road.oneway
          ? road.oneway
          : i % 2 === 0
            ? 1
            : -1;

      const id = layerState._nextDotId++;
      const point = {
        id: `dot:${id}`,
        pos: lerpInto(road.waypoints[segIdx], road.waypoints[segIdx + 1], t, {
          x: 0,
          y: 0,
          z: 0,
        }),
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
        bucket,
        waypoints: road.waypoints,
        segmentDist: road.segmentDist,
        numSegments,
        segIdx,
        t,
        mps,
        baseMps: noisedMps,
        direction,
        stoppedUntil: 0,
        creep:
          bucket === 'jam' && parts.style.jamDensityOn()
            ? { moving: Math.random() < 0.4, until: now + Math.random() * 2000 }
            : null,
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

    // Only advance past segment boundaries when our scheduled segment finished.
    if (now >= dot.nextEventMs && dot.point.show !== false && dot.mps > 0) {
      if (dot.creep && now >= dot.creep.until) {
        dot.creep.moving = !dot.creep.moving;
        const [lo, hi] = dot.creep.moving ? CREEP_MOVE_MS : CREEP_STOP_MS;
        dot.creep.until = now + lo + Math.random() * (hi - lo);
      }
      const atSegmentEnd =
        dot.segDurationMs > 0 &&
        (dot.direction > 0 ? dot.t >= 0.9999 : dot.t <= 0.0001);
      if (atSegmentEnd) {
        const next = dot.segIdx + dot.direction;
        if (next < 0 || next >= dot.numSegments) {
          dot.t = dot.direction > 0 ? 1 : 0;
          dot.recycle = true;
          // Hold invisible for one tick, then recycle at entry with fade-in.
          const icon = planGpuSegment(dot, now, null);
          icon.alpha = 0;
          icon.show = false;
          dot.nextEventMs = now;
          return icon;
        }
        dot.segIdx = next;
        dot.t = dot.direction > 0 ? 0 : 1;
        maybeStopLight(dot, now);
      }
    }

    return planGpuSegment(dot, now, prevCourse);
  }

  /**
   * Per-frame animation callback registered on `scene.preRender`.
   *
   * In GPU icons mode, 97–99% of dots are skipped in O(1) while the vertex
   * shader moves them smoothly along their road segments; only dots crossing a
   * segment boundary, toggling creep/stop-light, fading, or sitting on easing
   * road heights are written via dirty-row upserts.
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
          if (!dot.dirty && !roadMoved && !fading && now < dot.nextEventMs)
            continue;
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

        let burst = now < dot.stoppedUntil ? 0 : 1;
        if (dot.creep) {
          if (now >= dot.creep.until) {
            dot.creep.moving = !dot.creep.moving;
            const [lo, hi] = dot.creep.moving ? CREEP_MOVE_MS : CREEP_STOP_MS;
            dot.creep.until = now + lo + Math.random() * (hi - lo);
          }
          if (!dot.creep.moving) burst = 0;
          else burst *= CREEP_BURST;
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
          maybeStopLight(dot, now);
          if (now < dot.stoppedUntil) break;
        }

        const a = dot.waypoints[dot.segIdx];
        const b = dot.waypoints[dot.segIdx + 1];
        lerpInto(a, b, dot.t, dot.point.pos);
      }
      flushDots();
    }

    updateRenderPace(now);

    // Jam heat-lines throb (~1.6 s period); steady flow lines never pulse.
    parts.rendering.pulseHeatLines?.(now);

    layerState._animFrame++;
  }

  /**
   * Randomly pause a dot near road endpoints to simulate stop-light behaviour.
   *
   * @param {Object} dot - The dot state object.
   * @param {number} now - Current timestamp in milliseconds.
   */

  function maybeStopLight(dot, now) {
    const nearEnd = dot.segIdx <= 1 || dot.segIdx >= dot.numSegments - 2;
    if (nearEnd && Math.random() < 0.008) {
      dot.stoppedUntil = now + 2000 + Math.random() * 4000;
    }
  }

  /** Remove all primitives and reset dot/road arrays and counters. */

  function clearDots() {
    parts.retention.clear();
    if (layerState._dots.length) layerState._motion.rebuilds++;
    layerState._dotSet?.clear();
    parts.rendering.removeHeatLines();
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
