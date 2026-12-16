import test from 'node:test';
import assert from 'node:assert/strict';
import { createState } from './state.js';
import { createStyle } from './style.js';
import { createModel } from './model.js';
import { createAnimation } from './animation.js';
import { createRetention } from './retention.js';
import { createRendering } from './rendering.js';
import { createJamCallouts } from './jamCallouts.js';
import { createControls, trafficBracketAlphaForAltitude } from './controls.js';
import { createLifecycle } from './lifecycle.js';
import { bindRenderer } from '../../render/rendererOf.js';
import { fakeDrawPort } from '../../testSupport/fakeDrawPort.mjs';
import {
  FLOW_BUCKET_COLORS,
  GLOW_LINE_SPEC,
  TRAFFIC_TIER_BUDGETS,
} from './policy.js';
import { spriteDrawOrder } from '../../data/spriteOrder.js';
import { trafficStyleProfile } from '../../data/trafficPresetStyle.js';

function makeMockVehicleSprites() {
  return {
    register: () => true,
    resolve: (_dot, { viewSheets }) => ({
      image: viewSheets
        ? { views: 'aircraft-views', first: 3624, fallback: 'car' }
        : { svg: '<svg/>' },
      size: [20, 20],
      scale: 0.7,
      trueSizeM: 6.2,
      alignGroundPlane: viewSheets ? undefined : true,
    }),
  };
}

function makeGpuFixture(t, { withOverSet = true, vehicleSprites = null } = {}) {
  let now = 100000;
  t.mock.method(Date, 'now', () => now);
  const draw = fakeDrawPort();
  const holds = [];
  const source = {
    getFlowSessionStats: () => ({ tilesFetched: 0 }),
    ...(vehicleSprites ? { vehicleSprites } : {}),
  };
  const state = createState({ source });
  state._enabled = true;
  state._liveMode = true;
  state._gpuDots = true;
  state._courseGlide = true;
  state._dotSet = draw.icons({
    id: 'traffic:gpu:dots',
    blend: 'translucent',
    pickable: false,
    motionClock: { kind: 'live', delayMs: 0, frames: 'owner' },
  });
  state._heatSet = draw.lines({
    id: 'traffic:gpu:heat',
    clampTo: 'tiles',
    pickable: false,
  });
  state._heatOverSet = withOverSet
    ? draw.lines({
        id: 'traffic:gpu:heat-over',
        clampTo: 'tiles',
        pickable: false,
      })
    : null;
  state._viewer = {};
  const parts = {};
  const ctx = {
    state,
    services: {
      render: {
        holdContinuousRender: (id, opts) => holds.push(['hold', id, opts]),
        releaseContinuousRender: (id) => holds.push(['release', id]),
        governorRequestRender: () => {},
      },
    },
    parts,
    source,
  };
  parts.style = createStyle(ctx);
  parts.model = createModel(ctx);
  parts.rendering = createRendering(ctx);
  parts.jamCallouts = createJamCallouts(ctx);
  parts.animation = createAnimation(ctx);
  parts.retention = createRetention(ctx);
  parts.controls = createControls(ctx);
  parts.lifecycle = createLifecycle(ctx);

  const road = parts.model.parseRoads({
    roads: [
      {
        type: 'motorway',
        oneway: 1,
        coordinates: [
          [-97.74, 30.27],
          [-97.73, 30.27],
          [-97.73, 30.28],
        ],
        flow: { level: 0.9, closure: false },
      },
    ],
  })[0];

  const advance = (ms) => {
    now += ms;
    parts.animation.animate();
  };

  t.after(() => {
    parts.animation.clearDots();
    state._dotSet.dispose();
    state._heatSet.dispose();
    state._heatOverSet?.dispose();
  });

  return { state, parts, draw, road, holds, advance, setNow: (v) => (now = v) };
}

test('GPU icon mode schedules lerp segments and skips steady-state frames with zero upserts', (t) => {
  const f = makeGpuFixture(t);
  f.parts.animation.spawnDotsForRoad(f.road, 500, 10);
  // Pin every spawned dot mid-segment so placement cannot land within
  // 16 ms of a segment boundary or road-end fade window.
  for (const dot of f.state._dots) {
    dot.segIdx = 0;
    dot.t = 0.25;
    dot.direction = 1;
    dot.dirty = true;
  }
  f.parts.animation.flushDirtyDots();
  const record = f.draw.set('traffic:gpu:dots');
  assert.equal(f.state._dots.length, 10);
  assert.equal(record.items.size, 10);
  for (const item of record.items.values()) {
    assert.equal(item.motion.kind, 'lerp');
    assert.equal(item.rotationMode, 'course');
    assert.equal(item.disableDepthTest, 0);
  }

  // Advance past 180 ms birth fade so all dots reach steady-state GPU travel.
  f.advance(250);
  const writesAfterFade = record.writes;
  const posBefore = f.state._dots[0].point.pos.x;
  f.advance(16);
  assert.equal(
    record.writes,
    writesAfterFade,
    'steady-state GPU frame emits zero dot upserts',
  );
  assert.notEqual(
    f.state._dots[0].point.pos.x,
    posBefore,
    'steady-state GPU frame keeps dot.point.pos synced in place for zero-lag brackets',
  );
});

test('dot starting at segment end with zero segDurationMs advances instead of sticking', (t) => {
  const f = makeGpuFixture(t);
  f.parts.animation.spawnDotsForRoad(f.road, 500, 1);
  const dot = f.state._dots[0];
  dot.segIdx = 0;
  dot.t = 1.0;
  dot.segDurationMs = 0;
  dot.direction = 1;
  dot.dirty = true;
  f.parts.animation.flushDirtyDots();
  assert.equal(dot.segDurationMs, 0);
  f.advance(50);
  assert.ok(
    dot.segIdx > 0 || dot.t < 0.99,
    'dot at segment end advances cleanly onto next segment without sticking',
  );
});

test('switching Vehicles/Dots, migrating streaks/pulse, and keeping bucket colors with glow lines work in place', (t) => {
  const f = makeGpuFixture(t);
  f.state._iconTrueSize = true;
  f.parts.animation.spawnDotsForRoad(f.road, 500, 4);
  f.state._roads = [f.road];

  // Defaults: Vehicles style ON, Lines OFF, bucket colors preserved.
  assert.equal(f.state._dotStyle, 'vehicles');
  assert.equal(f.state._showLines, false);
  const dotsRec = f.draw.set('traffic:gpu:dots');
  for (const item of dotsRec.items.values()) {
    assert.deepEqual(item.color, FLOW_BUCKET_COLORS.free);
    assert.equal(item.rotationMode, 'course');
    assert.equal(item.alignGroundPlane, true);
    assert.ok(item.trueSizeM > 4.5 && item.trueSizeM < 6.5);
    assert.ok(item.scaleByDistance.farValue >= 0.7);
  }

  // Toggling lines ON keeps bucket colors on vehicles and builds glow lines.
  f.parts.controls.methods.setParams({ lines: true });
  for (const item of dotsRec.items.values()) {
    assert.deepEqual(item.color, FLOW_BUCKET_COLORS.free);
  }
  const heatRec = f.draw.set('traffic:gpu:heat');
  const line = [...heatRec.items.values()][0];
  assert.equal(line.style.kind, 'glow');
  assert.equal(line.widthPx, GLOW_LINE_SPEC.normal.free.widthPx);

  // Toggling lines OFF then legacy lineStyle:'pulse' migrates to glow lines ON.
  f.parts.controls.methods.setParams({ lines: false });
  assert.equal(f.state._showLines, false);
  f.parts.controls.methods.setParams({ lineStyle: 'pulse' });
  assert.equal(f.state._showLines, true);

  // Legacy dotStyle:'streaks' migrates cleanly to 'dots'.
  f.parts.controls.methods.setParams({ dotStyle: 'streaks' });
  assert.equal(f.state._dotStyle, 'dots');
  for (const item of dotsRec.items.values()) {
    assert.equal(item.rotationMode, 'screen');
    assert.equal(item.alignGroundPlane, undefined);
  }
});

test('two-way paired roads laterally separate opposing traffic and maintain equal lane speed', (t) => {
  const f = makeGpuFixture(t);
  const twoWay = f.parts.model.parseRoads({
    roads: [
      {
        type: 'primary',
        oneway: 0,
        coordinates: [
          [-97.74, 30.27],
          [-97.74, 30.275],
        ],
        flow: { level: 0.9, closure: false },
      },
    ],
  });
  assert.equal(twoWay.length, 2);
  assert.equal(twoWay[0].paired, true);
  assert.equal(twoWay[1].paired, true);
  assert.equal(twoWay[0].vertexRight.length, twoWay[0].waypoints.length);

  f.parts.animation.spawnDotsForRoad(twoWay[0], 500, 4);
  f.parts.animation.spawnDotsForRoad(twoWay[1], 500, 4);
  const fwd = f.state._dots.filter((d) => d.direction === 1);
  const rev = f.state._dots.filter((d) => d.direction === -1);
  assert.equal(fwd.length, 4);
  assert.equal(rev.length, 4);

  // Opposing directions sit on opposite sides of the centerline (non-zero lateral offset).
  const center = twoWay[0].waypoints[0];
  const rVec = twoWay[0].vertexRight[0];
  const signedLateral = (p) =>
    (p.x - center.x) * rVec.x +
    (p.y - center.y) * rVec.y +
    (p.z - center.z) * rVec.z;
  assert.ok(
    signedLateral(fwd[0].segStartPos) > 1.0,
    'forward shifts right of travel',
  );
  assert.ok(
    signedLateral(rev[0].segStartPos) < -1.0,
    'reverse shifts opposite side',
  );

  // Same-lane vehicles share exact speed (no overtaking).
  const lane0 = fwd.filter((d) => d.lane === 0);
  assert.ok(lane0.length >= 2);
  assert.equal(lane0[0].mps, lane0[1].mps);
});

test('getDetectableObjects evaluates live GPU-interpolated vehicle positions on demand', (t) => {
  const f = makeGpuFixture(t);
  f.parts.animation.spawnDotsForRoad(f.road, 500, 1);
  const dot = f.state._dots[0];
  dot.t = 0;
  dot.segIdx = 0;
  dot.dirty = true;
  f.parts.animation.flushDirtyDots();
  const startX = dot.point.pos.x;

  f.advance(1000);
  const detected = f.parts.controls.methods.getDetectableObjects();
  assert.equal(detected.length, 1);
  assert.equal(detected[0].bracketHalfWidth, 8);
  assert.equal(detected[0].bracketHalfHeight, 6);
  assert.equal(detected[0].id, '');
  assert.notEqual(
    detected[0].position.x,
    startX,
    'detected position advances smoothly with GPU clock',
  );
});

test('quality tier scales traffic budgets and render pace cap', (t) => {
  const f = makeGpuFixture(t);
  assert.equal(f.state._showLines, false);
  f.parts.style.setQualityTier('low');
  assert.equal(f.state._qualityTier, 'low');
  assert.equal(f.state._showLines, false);
  f.parts.animation.spawnDotsForRoad(f.road, 500, 5);
  const lastHold = f.holds.filter((h) => h[0] === 'hold').at(-1);
  assert.ok(
    lastHold && lastHold[2].maxFps <= TRAFFIC_TIER_BUDGETS.low.paceMaxHz,
    'low tier caps traffic render pace',
  );
});

test('lifecycle initializes GPU icon set with pickable:false when renderer supports motionSegments', () => {
  const draw = fakeDrawPort();
  const viewer = {};
  bindRenderer(viewer, {
    capabilities: new Set(['motionSegments', 'courseGlide']),
    draw,
    frame: { on: () => () => {}, requestRender() {} },
    camera: { on: () => () => {}, pose: () => ({ height: 500 }) },
  });
  const state = createState({ source: {} });
  const parts = {
    style: {
      refreshBucketColors() {},
      setStylePreset() {},
      setQualityTier() {},
    },
    animation: { syncRenderDemand() {}, clearDots() {} },
    ingestion: { cancelActiveFetch() {} },
    rendering: { removeHeatLines() {} },
  };
  const lifecycle = createLifecycle({
    state,
    parts,
    source: { resetFlowTileCache() {} },
  });
  lifecycle.methods.init(viewer);
  assert.equal(state._gpuDots, true);
  assert.equal(draw.set(state._dotSet.id).spec.pickable, false);
  assert.ok(
    draw.set(state._dotSet.id).spec.drawOrder < spriteDrawOrder('cctv'),
    'traffic icon set draws strictly below CCTV cards and other sprite layers',
  );
  assert.equal(draw.set(state._heatSet.id).spec.pickable, false);
  assert.equal(draw.set(state._heatOverSet.id).spec.pickable, false);
  assert.equal(trafficStyleProfile('nvg'), 'mono');
  assert.equal(trafficStyleProfile('flir'), 'mono');
  assert.equal(trafficStyleProfile('crt'), 'crt');
  lifecycle.methods.destroy(viewer);
});

test('Core default vehicleSprites renders 302-angle car view-sheet and emits body-lifted projected luminous frames', (t) => {
  const f = makeGpuFixture(t);
  f.state._viewSheets = true;
  f.state._iconTrueSize = true;

  // Bind a mock camera + canvas on the fixture viewer so cssMetersPerPixel and
  // true 3D SUV projection compute exact zoom extent, aspect ratio, and lift.
  const roadPos = f.road.waypoints[0];
  const uLen = Math.hypot(roadPos.x, roadPos.y, roadPos.z);
  const ux = roadPos.x / uLen;
  const uy = roadPos.y / uLen;
  const uz = roadPos.z / uLen;
  // Local east/north basis at roadPos for clean oblique + top-down camera rigs.
  const hLen = Math.hypot(roadPos.x, roadPos.y);
  const ex = -roadPos.y / hLen;
  const ey = roadPos.x / hLen;
  const nx = -uz * ey;
  const ny = uz * ex;
  const nz = ux * ey - uy * ex;

  let camAgl = 1800;
  let camElevDeg = 35;
  let camHeightOffset = 0;
  f.state._viewer = {};
  bindRenderer(f.state._viewer, {
    capabilities: new Set(['motionSegments', 'iconTrueSize', 'viewSheets']),
    draw: f.draw,
    frame: { on: () => () => {}, requestRender() {} },
    camera: {
      on: () => () => {},
      pose: () => {
        const elev = (camElevDeg * Math.PI) / 180;
        const range = camAgl / Math.sin(elev);
        const horiz = range * Math.cos(elev);
        // Place camera south of the eastbound road looking north-and-down.
        const px = roadPos.x + ux * camAgl - nx * horiz;
        const py = roadPos.y + uy * camAgl - ny * horiz;
        const pz = roadPos.z + uz * camAgl - nz * horiz;
        const dx = roadPos.x - px;
        const dy = roadPos.y - py;
        const dz = roadPos.z - pz;
        const dLen = Math.hypot(dx, dy, dz);
        return {
          position: { x: px, y: py, z: pz },
          direction: { x: dx / dLen, y: dy / dLen, z: dz / dLen },
          right: { x: ex, y: ey, z: 0 },
          up: { x: ux, y: uy, z: uz },
          height: camAgl + camHeightOffset,
          fovy: Math.PI / 3,
        };
      },
    },
    canvas: { clientHeight: 960, clientWidth: 1536 },
  });

  f.parts.animation.spawnDotsForRoad(f.road, 500, 1);
  const dot = f.state._dots[0];
  dot.segIdx = 0;
  dot.t = 0.5;
  dot.direction = 1;
  dot.dirty = true;
  f.parts.animation.flushDirtyDots();
  const icon = f.draw.set(f.state._dotSet.id).items.values().next().value;
  assert.equal(
    icon.image?.views,
    'aircraft-views',
    'vehicles use the built-in 302-angle car view-sheet when supported',
  );
  assert.ok(
    icon.trueSizeM > 4.5 && icon.trueSizeM < 6.0,
    'vehicle view-sheet carries refined sedan trueSizeM',
  );
  assert.equal(
    icon.alignGroundPlane,
    undefined,
    'view-sheet frames already encode oblique 3D perspective without flat ground-plane distortion',
  );

  // Mid/city zoom (>= 1,100 m AGL): altitude fade hits 0 and skips emitting vehicle frames.
  const farDetected = f.parts.controls.methods.getDetectableObjects();
  assert.equal(
    farDetected.length,
    0,
    'vehicle frames fade to 0 and skip emission at >= 1,100 m AGL',
  );

  // Close street zoom (~160 m AGL, 35 deg oblique): landscape luminous frame lifted to body center.
  camAgl = 160;
  camElevDeg = 35;
  const origPos = {
    x: dot.point.pos.x,
    y: dot.point.pos.y,
    z: dot.point.pos.z,
  };
  const nearDetected = f.parts.controls.methods.getDetectableObjects();
  assert.equal(nearDetected.length, 1);
  const near = nearDetected[0];
  assert.equal(near.bracketShape, 'frame');
  assert.equal(near.bracketCasing, false);
  assert.equal(near.bracketAlpha, 0.75); // free 0.80 quantized to quarters
  assert.ok(
    near.bracketHalfWidth > near.bracketHalfHeight,
    `expected oblique side-on SUV frame to be landscape (${near.bracketHalfWidth} > ${near.bracketHalfHeight})`,
  );
  assert.notEqual(
    near.position,
    dot.point.pos,
    'lifted frame position uses pooled copy, never dot.point.pos reference',
  );
  assert.deepEqual(
    dot.point.pos,
    origPos,
    'body-center lift must never mutate dot.point.pos',
  );
  const liftDot =
    (near.position.x - origPos.x) * ux +
    (near.position.y - origPos.y) * uy +
    (near.position.z - origPos.z) * uz;
  assert.ok(
    liftDot > 0.7 && liftDot < 2.0,
    `expected body-center lift along local vertical (~0.91 m at true size, got ${liftDot})`,
  );

  // Low oblique (< 25 deg): aspect floor guarantees frame never turns portrait.
  camElevDeg = 18;
  const lowOblique = f.parts.controls.methods.getDetectableObjects();
  assert.equal(lowOblique.length, 1);
  assert.ok(
    lowOblique[0].bracketHalfWidth >= lowOblique[0].bracketHalfHeight,
    'frame never becomes portrait below 25 deg camera elevation',
  );

  // Under NVG/FLIR/CRT presets, bracketCasing remains false and frame shape stays set.
  f.state._stylePreset = 'nvg';
  const nvgFrame = f.parts.controls.methods.getDetectableObjects()[0];
  assert.equal(nvgFrame.bracketCasing, false);
  assert.equal(nvgFrame.bracketShape, 'frame');

  // Elevated cities (e.g. Denver 1,600 m ground, camera at 1,660 m ellipsoid = 60 m AGL)
  // use AGL so street frames stay crisp and full-alpha without dark casing.
  f.state._stylePreset = 'normal';
  f.state._viewHeightEstimate = 1600;
  camHeightOffset = 1600;
  camAgl = 60;
  camElevDeg = 35;
  const denverStreet = f.parts.controls.methods.getDetectableObjects();
  assert.equal(denverStreet.length, 1);
  assert.equal(denverStreet[0].bracketShape, 'frame');
  assert.equal(denverStreet[0].bracketCasing, false);
  assert.equal(denverStreet[0].bracketAlpha, 0.75);
  f.state._viewHeightEstimate = 0;

  // Altitude curve: full tier alpha <= 350 m, smooth taper between 350..1100 m, exact 0 >= 1100 m.
  assert.equal(trafficBracketAlphaForAltitude('veh_jam', 200), 1.0);
  assert.equal(trafficBracketAlphaForAltitude('veh_slow', 200), 0.92);
  assert.equal(trafficBracketAlphaForAltitude('veh_free', 200), 0.8);
  assert.equal(trafficBracketAlphaForAltitude('veh_nodata', 200), 0.6);
  assert.equal(trafficBracketAlphaForAltitude('veh_jam', 1100), 0);
  assert.equal(trafficBracketAlphaForAltitude('veh_free', 1200), 0);
  assert.ok(
    trafficBracketAlphaForAltitude('veh_free', 750) > 0 &&
      trafficBracketAlphaForAltitude('veh_free', 750) <
        trafficBracketAlphaForAltitude('veh_free', 200),
  );
});

test('host-supplied source.vehicleSprites overrides the built-in sedan provider and controls expose Vehicles first', (t) => {
  const custom = makeMockVehicleSprites();
  const f = makeGpuFixture(t, { vehicleSprites: custom });
  f.state._viewSheets = true;
  f.state._iconTrueSize = true;
  f.parts.animation.spawnDotsForRoad(f.road, 500, 1);
  const icon = f.draw.set(f.state._dotSet.id).items.values().next().value;
  assert.equal(icon.trueSizeM, 6.2);
  const controls = f.parts.controls.methods.getRowControls();
  assert.deepEqual(
    controls.segmented.options.map((o) => o.id),
    ['traffic-style-vehicles', 'traffic-style-dots'],
  );
});

test('jammed vehicles crawl steadily without lockstep stop-and-go freezes', (t) => {
  const f = makeGpuFixture(t);
  f.state._liveMode = true;
  f.road.flow = { level: 0.2, closure: false };
  f.parts.animation.spawnDotsForRoad(f.road, 500, 2);
  const dot = f.state._dots[0];
  assert.equal(dot.bucket, 'jam');
  const icon = f.draw.set(f.state._dotSet.id).items.get(dot.point.id);
  assert.equal(
    icon.motion.kind,
    'lerp',
    'jammed vehicles glide continuously instead of freezing in a lockstep caravan',
  );
});

test('HAL-1704: mobile maxDots cap bounds retention dot spawning and setVolumeCap prunes tile cache & reconciles dots', (t) => {
  const rafQueue = [];
  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (fn) => {
    rafQueue.push(fn);
    return rafQueue.length;
  };
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    if (origRaf === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = origRaf;
    if (origCancelRaf === undefined) delete globalThis.cancelAnimationFrame;
    else globalThis.cancelAnimationFrame = origCancelRaf;
  });
  const drainRetention = (steps = 12) => {
    for (let i = 0; i < steps && rafQueue.length; i++) {
      f.advance(200);
      const batch = rafQueue.splice(0);
      for (const fn of batch) fn();
    }
  };

  const f = makeGpuFixture(t);
  f.state._qualityTier = 'high';
  f.state._enabled = true;
  f.state._lastRenderAltitude = 450;
  f.state._volumeCap = {
    maxDots: 1200,
    flowLineCap: 300,
    heatLineCap: 150,
    tileCacheMaxEntries: 2,
    tileCacheMaxBytes: 1024,
  };

  // Build 240 primary roads (~500 m each) at 450 m on high quality:
  // without volume cap in retention, high tier would spawn up to 4,500 dots.
  const rawRoads = [];
  for (let i = 0; i < 240; i++) {
    const lon = -97.75 + (i % 20) * 0.002;
    const lat = 30.25 + Math.floor(i / 20) * 0.002;
    rawRoads.push({
      type: 'primary',
      oneway: 1,
      coordinates: [
        [lon, lat],
        [lon + 0.005, lat],
      ],
      flow: { level: 0.9, closure: false },
    });
  }
  const roads = f.parts.model.parseRoads({ roads: rawRoads });
  f.parts.retention.reconcile(roads, 450, true);
  drainRetention(15);

  assert.ok(
    f.state._dots.length > 0 && f.state._dots.length <= 1200,
    `expected retention dots (${f.state._dots.length}) to stay <= mobile cap 1200`,
  );

  // Changing volume cap prunes tile cache immediately and reconciles active dots down.
  f.state._tileCache.set('a', { cacheBytes: 400 });
  f.state._tileCache.set('b', { cacheBytes: 400 });
  f.state._tileCache.set('c', { cacheBytes: 400 });
  const lifecycle = createLifecycle({
    state: f.state,
    parts: {
      ...f.parts,
      ingestion: { cancelActiveFetch() {} },
    },
    source: { resetFlowTileCache() {} },
  });
  lifecycle.methods.setVolumeCap({
    maxDots: 300,
    tileCacheMaxEntries: 2,
    tileCacheMaxBytes: 900,
  });
  assert.equal(
    f.state._tileCache.size,
    2,
    'setVolumeCap prunes existing tile cache entries to the new cap',
  );
  drainRetention(15);
  assert.ok(
    f.state._dots.length <= 300,
    `expected reconciled dots (${f.state._dots.length}) to shrink <= 300`,
  );

  // Loosening the cap while an active fetch is in progress queues a post-fetch refresh.
  f.state._lastBounds = {
    south: 30.25,
    west: -97.75,
    north: 30.27,
    east: -97.73,
  };
  f.state._fetching = true;
  lifecycle.methods.setVolumeCap(null);
  assert.equal(
    f.state._volumeCapRefreshPending,
    true,
    'clearing volume cap mid-fetch schedules refresh once active load completes',
  );
});

test('lifted vehicle detection frames stay locked 1:1 to moving vehicles across animation ticks without re-querying detection, and dot mode keeps its overview floor and daylight casing', (t) => {
  const f = makeGpuFixture(t);
  f.state._enabled = true;
  f.state._dotStyle = 'vehicles';
  f.state._viewSheets = true;
  f.state._iconTrueSize = true;
  const roadPos = f.road.waypoints[0];
  const rLen = Math.hypot(roadPos.x, roadPos.y, roadPos.z);
  const ux = roadPos.x / rLen;
  const uy = roadPos.y / rLen;
  const uz = roadPos.z / rLen;
  const hLen = Math.hypot(roadPos.x, roadPos.y);
  const ex = -roadPos.y / hLen;
  const ey = roadPos.x / hLen;
  const nx = -uz * ey;
  const ny = uz * ex;
  const nz = ux * ey - uy * ex;

  let camAgl = 160;
  let camGroundOffset = 0;
  f.state._viewer = {};
  bindRenderer(f.state._viewer, {
    capabilities: new Set(['motionSegments', 'iconTrueSize', 'viewSheets']),
    draw: f.draw,
    frame: { on: () => () => {}, requestRender() {} },
    camera: {
      on: () => () => {},
      pose: () => {
        const elev = (35 * Math.PI) / 180;
        const range = camAgl / Math.sin(elev);
        const horiz = range * Math.cos(elev);
        const px = roadPos.x + ux * camAgl - nx * horiz;
        const py = roadPos.y + uy * camAgl - ny * horiz;
        const pz = roadPos.z + uz * camAgl - nz * horiz;
        const dx = roadPos.x - px;
        const dy = roadPos.y - py;
        const dz = roadPos.z - pz;
        const dLen = Math.hypot(dx, dy, dz);
        return {
          position: { x: px, y: py, z: pz },
          direction: { x: dx / dLen, y: dy / dLen, z: dz / dLen },
          right: { x: ex, y: ey, z: 0 },
          up: { x: ux, y: uy, z: uz },
          height: camAgl + camGroundOffset,
          fovy: Math.PI / 3,
        };
      },
    },
    canvas: { clientHeight: 960, clientWidth: 1536 },
  });

  f.parts.animation.spawnDotsForRoad(f.road, 500, 1);
  const dot = f.state._dots[0];
  dot.segIdx = 0;
  dot.t = 0.25;
  dot.direction = 1;
  dot.dirty = true;
  f.parts.animation.flushDirtyDots();

  // Query detection once to acquire the cached lifted entry.position.
  const entries = f.parts.controls.methods.getDetectableObjects();
  const entry = entries.find((e) => e.sourceId === dot.id);
  assert.ok(entry, 'expected detectable vehicle frame entry');
  assert.equal(entry.bracketShape, 'frame');
  assert.equal(entry.bracketCasing, false);
  assert.notEqual(
    entry.position,
    dot.point.pos,
    'vehicle frame is lifted above ground',
  );

  const startDotPos = { ...dot.point.pos };
  const startFramePos = { ...entry.position };

  // Advance animation 112 ms WITHOUT calling getDetectableObjects() again.
  for (let step = 0; step < 7; step++) {
    f.advance(16);
    f.parts.animation.animate();
  }
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const vehicleTravel = dist(startDotPos, dot.point.pos);
  const cachedFrameTravel = dist(startFramePos, entry.position);
  assert.ok(
    vehicleTravel > 0.5,
    `expected vehicle to travel over 112 ms, got ${vehicleTravel} m`,
  );
  assert.ok(
    Math.abs(cachedFrameTravel - vehicleTravel) < 1e-6,
    `cached frame travel (${cachedFrameTravel} m) must match vehicle travel (${vehicleTravel} m) without re-querying detection`,
  );

  // Ordinary dot-mode preserves exact A1 AGL opacity, normal-only daylight casing, and 1,200 m floor.
  f.state._dotStyle = 'dots';
  f.state._stylePreset = 'normal';
  dot.bucket = 'free';
  f.state._liveFlowMode = true;
  const closeDots = f.parts.controls.methods.getDetectableObjects();
  assert.ok(closeDots.length > 0, 'dot-mode returns detectable dots at 160 m');
  assert.equal(closeDots[0].bracketShape, undefined);
  assert.equal(
    closeDots[0].bracketCasing,
    true,
    'normal dot-mode keeps daylight casing at 160 m',
  );
  assert.equal(
    closeDots[0].bracketAlpha,
    0.92,
    'dot-mode keeps exact unquantized near opacity',
  );

  // Night-vision preset drops daylight casing at 160 m.
  f.state._stylePreset = 'nvg';
  assert.equal(
    f.parts.controls.methods.getDetectableObjects()[0].bracketCasing,
    false,
    'night-vision dot-mode omits daylight casing at 160 m',
  );

  // Elevated terrain (1,600 m ground, 60 m AGL) retains daylight casing and near opacity.
  f.state._stylePreset = 'normal';
  camAgl = 60;
  camGroundOffset = 1600;
  f.state._viewHeightEstimate = 1600;
  const elevatedDot = f.parts.controls.methods.getDetectableObjects()[0];
  assert.equal(
    elevatedDot.bracketCasing,
    true,
    'elevated terrain 60 m AGL retains daylight casing',
  );
  assert.equal(
    elevatedDot.bracketAlpha,
    0.92,
    'elevated terrain 60 m AGL retains near opacity',
  );

  // Far overview (1,200 m AGL) keeps exact 0.36 floor.
  camAgl = 1200;
  camGroundOffset = 0;
  f.state._viewHeightEstimate = 0;
  const farDots = f.parts.controls.methods.getDetectableObjects();
  assert.ok(farDots.length > 0, 'dot-mode stays visible at 1,200 m');
  assert.equal(
    farDots[0].bracketAlpha,
    0.36,
    'dot-mode keeps exact 0.36 floor at 1,200 m',
  );
});
