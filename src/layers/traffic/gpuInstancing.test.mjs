import test from 'node:test';
import assert from 'node:assert/strict';
import { createState } from './state.js';
import { createStyle } from './style.js';
import { createModel } from './model.js';
import { createAnimation } from './animation.js';
import { createRetention } from './retention.js';
import { createRendering } from './rendering.js';
import { createControls } from './controls.js';
import { createLifecycle } from './lifecycle.js';
import { bindRenderer } from '../../render/rendererOf.js';
import { fakeDrawPort } from '../../testSupport/fakeDrawPort.mjs';
import { TRAFFIC_TIER_BUDGETS } from './policy.js';
import { spriteDrawOrder } from '../../data/spriteOrder.js';
import { trafficStyleProfile } from '../../data/trafficPresetStyle.js';

function makeGpuFixture(t, { withOverSet = true } = {}) {
  let now = 100000;
  t.mock.method(Date, 'now', () => now);
  const draw = fakeDrawPort();
  const holds = [];
  const state = createState({ source: {} });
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
    source: { getFlowSessionStats: () => ({ tilesFetched: 0 }) },
  };
  parts.style = createStyle(ctx);
  parts.model = createModel(ctx);
  parts.rendering = createRendering(ctx);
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
  // Pin every spawned dot mid-segment so random placement cannot land within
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
    assert.equal(item.rotationMode, 'screen');
    assert.equal(item.disableDepthTest, 0);
  }

  // Advance past 180 ms birth fade so all dots reach steady-state GPU travel.
  f.advance(250);
  const writesAfterFade = record.writes;
  // Next frame (16 ms later) no dot has reached a segment end or fade window:
  // zero upserts should be issued to the draw port.
  f.advance(16);
  assert.equal(
    record.writes,
    writesAfterFade,
    'steady-state GPU frame emits zero dot upserts',
  );
});

test('switching visual styles updates sprites, rotationMode, and batched pulse flow lines in place', (t) => {
  const f = makeGpuFixture(t);
  f.parts.animation.spawnDotsForRoad(f.road, 500, 4);
  f.state._roads = [f.road];

  f.parts.controls.methods.setParams({ dotStyle: 'streaks' });
  const dotsRec = f.draw.set('traffic:gpu:dots');
  for (const item of dotsRec.items.values()) {
    assert.equal(item.rotationMode, 'course');
    assert.equal(item.size[1] > item.size[0], true, 'streaks are elongated');
  }

  f.parts.controls.methods.setParams({ dotStyle: 'vehicles' });
  for (const item of dotsRec.items.values()) {
    assert.equal(item.rotationMode, 'course');
  }

  // Flow-pulse lines mode.
  f.parts.controls.methods.setParams({ lines: true, lineStyle: 'pulse' });
  const heatRec = f.draw.set('traffic:gpu:heat');
  const line = [...heatRec.items.values()][0];
  assert.equal(line.style.kind, 'flow');
  assert.ok(line.style.speed > 0);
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
  assert.notEqual(
    detected[0].position.x,
    startX,
    'detected position advances smoothly with GPU clock',
  );
});

test('quality tier scales traffic budgets and render pace cap', (t) => {
  const f = makeGpuFixture(t);
  f.parts.style.setQualityTier('low');
  assert.equal(f.state._qualityTier, 'low');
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

test('streaks attenuate at high altitude and vehicles use ground-plane trueSizeM when supported', (t) => {
  const f = makeGpuFixture(t);
  f.state._iconTrueSize = true;
  f.parts.animation.spawnDotsForRoad(f.road, 500, 4);
  f.state._roads = [f.road];

  f.parts.controls.methods.setParams({ dotStyle: 'streaks' });
  const dotsRec = f.draw.set('traffic:gpu:dots');
  for (const item of dotsRec.items.values()) {
    assert.ok(item.scaleByDistance.farValue <= 0.3);
    assert.equal(item.alignGroundPlane, undefined);
  }

  f.parts.controls.methods.setParams({ dotStyle: 'vehicles' });
  for (const item of dotsRec.items.values()) {
    assert.equal(item.alignGroundPlane, true);
    assert.ok(item.trueSizeM > 4 && item.trueSizeM < 7);
    assert.ok(item.fadeByDistance.far <= 2500);
  }
});
