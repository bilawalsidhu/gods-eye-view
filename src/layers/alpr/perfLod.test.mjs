import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { createAlprOverlay } from './overlay.js';
import { createAlprCamerasLayer, createOverpassAlprSource } from './index.js';
import { createAlprPresentation } from './presentation.js';
import {
  alprIconPosition,
  alprMarkers,
  createAlprMarkerSet,
} from './markerState.js';
import {
  DEPTH_SAMPLE_MAX_DISTANCE_M,
  MARKER_FADE_BY_DISTANCE,
  MARKER_LOD_SWITCH_PX,
  MARKER_PICK_PROXY_SIZE,
  OVERLAY_WEDGE_FADE_START_M,
  OVERLAY_WEDGE_MAX_DISTANCE_M,
} from './policy.js';
import {
  MARKER_IMAGE,
  MICRO_DOT_IMAGE,
  SELECTED_IMAGE,
  wedgeDistanceAlpha,
} from './visuals.js';
import { fakeDrawPort } from '../../testSupport/fakeDrawPort.mjs';
import { fakeDrawScene } from '../../testSupport/fakeDrawScene.mjs';
import { bindFakeCesiumScene } from '../../testSupport/fakeCesiumScene.mjs';
import { fakeInput } from '../../input/testDoubles.mjs';
import { createCesiumDraw } from '../../render/cesium/draw.js';
import { IconSetPrimitive } from '../../render/cesium/iconSetPrimitive.js';
import { rendererOf } from '../../render/rendererOf.js';

function overlayHarness(
  t,
  records,
  {
    eye = Cesium.Cartesian3.fromDegrees(-97, 30, 500),
    floor = 150,
    project = () => ({ x: 100, y: 100 }),
    gpuLod = false,
    canvas = { clientWidth: 800, clientHeight: 600 },
  } = {},
) {
  const previousImage = globalThis.Image;
  const originalProject = Cesium.SceneTransforms.worldToWindowCoordinates;
  globalThis.Image = class {
    complete = true;
    naturalWidth = 128;
  };
  Cesium.SceneTransforms.worldToWindowCoordinates = (_scene, pos) =>
    project(pos);
  let floorAt = typeof floor === 'function' ? floor : () => floor;
  const drawPort = fakeDrawPort();
  const markers = createAlprMarkerSet();
  markers.attach(drawPort.icons({ id: 'alpr-cameras:perf:markers' }), {
    gpuLod,
  });
  const iconSet = drawPort.set('alpr-cameras:perf:markers');
  for (const record of records) {
    const f = floorAt(record.latitude, record.longitude);
    const clamped = !Number.isFinite(f);
    Object.assign(alprMarkers.write(markers.add(record.id)), {
      record,
      clamped,
      position: Cesium.Cartesian3.fromDegrees(
        record.longitude,
        record.latitude,
        clamped ? 0 : f + 1.5,
      ),
    });
  }
  markers.flush();
  const state = {
    enabled: true,
    selectedId: null,
    markers,
    viewer: {
      camera: {
        positionWC: eye,
        directionWC: Cesium.Cartesian3.UNIT_X,
      },
      scene: {
        canvas,
        globe: { show: false, getHeight: () => 150 },
        sampleHeightSupported: true,
      },
    },
  };
  const ports = bindFakeCesiumScene(state.viewer, { draw: drawPort });
  rendererOf(state.viewer).globe = {
    isSettled: () => true,
    isGlobeVisible: () => state.viewer.scene.globe.show,
  };
  let paint,
    mapListener,
    active = false,
    paints = 0;
  let nextFrameId = 1;
  const frames = new Map();
  const cancelledFrames = [];
  const createdImages = [];
  globalThis.Image = class {
    constructor() {
      this.complete = true;
      this.naturalWidth = 128;
      createdImages.push(this);
    }
  };
  const overlay = createAlprOverlay({
    state,
    requestFrame: (step) => {
      const id = nextFrameId++;
      frames.set(id, step);
      return id;
    },
    cancelFrame: (id) => {
      cancelledFrames.push(id);
      frames.delete(id);
    },
    services: {
      groundFloor: {
        cachedGroundFloor: (lat, lon) => floorAt(lat, lon),
      },
      overlays: {
        registerPaintLane(_lane, painter) {
          paint = painter;
          return {
            setActive(value) {
              active = value;
            },
            requestPaint() {
              paints++;
            },
            unregister() {},
          };
        },
        keyholeAlpha: () => 1,
        subscribeMapStack(fn) {
          mapListener = fn;
          return () => {
            mapListener = null;
          };
        },
      },
    },
  });
  overlay.init();
  t.after(() => {
    overlay.destroy();
    if (previousImage === undefined) delete globalThis.Image;
    else globalThis.Image = previousImage;
    Cesium.SceneTransforms.worldToWindowCoordinates = originalProject;
    ports.unbind();
  });
  const draw = [];
  const wedgeAlphas = [];
  const ctx = {
    globalAlpha: 1,
    _stack: [],
    save() {
      this._stack.push(this.globalAlpha);
    },
    restore() {
      this.globalAlpha = this._stack.pop() ?? 1;
    },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    stroke() {},
    fill() {
      draw.push('wedge');
      wedgeAlphas.push(this.globalAlpha);
    },
    createLinearGradient: () => ({ addColorStop() {} }),
    drawImage(image) {
      draw.push(image.src);
    },
  };
  return {
    state,
    records,
    overlay,
    markers,
    iconSet,
    draw,
    wedgeAlphas,
    createdImages,
    cancelledFrames,
    carrier: (id) => markers.get(id),
    icon: (id) => iconSet.items.get(id),
    paint: (occluder) => paint({ ctx, width: 800, height: 600, occluder }),
    frame() {
      const steps = [...frames.values()];
      frames.clear();
      for (const step of steps) step();
      return steps.length > 0;
    },
    pendingFrames: () => frames.size,
    mapChanged() {
      mapListener?.({ detail: { status: 'ready' } });
    },
    setFloor(value) {
      floorAt = typeof value === 'function' ? value : () => value;
    },
    get active() {
      return active;
    },
    get paints() {
      return paints;
    },
  };
}

function settle(t, h, rounds = 60) {
  for (let i = 0; i < rounds; i++) if (!h.frame()) t.mock.timers.tick(250);
}

test('wide city altitudes skip Cesium depth passes, overlay painting, and idle frame loops', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const records = Array.from({ length: 120 }, (_, i) => ({
    id: `camera:${i}`,
    latitude: 30 + i / 20000,
    longitude: -97,
    directionDeg: 90,
  }));
  const h = overlayHarness(t, records, {
    eye: Cesium.Cartesian3.fromDegrees(-97, 30, 8_000),
    floor: 150,
  });
  let depthCalls = 0;
  h.state.viewer.scene.sampleHeight = () => {
    depthCalls += 1;
    return 172;
  };
  const writesBefore = h.iconSet.writes;
  h.overlay.sync(records);
  assert.equal(h.active, false, 'overlay lane stays inactive above 2.5 km');
  assert.equal(h.paints, 0, 'no redundant requestPaint at wide altitude');
  assert.equal(h.pendingFrames(), 0, 'no animation frame scheduled');
  assert.equal(depthCalls, 0, 'zero Cesium depth passes at city altitude');
  assert.equal(h.iconSet.writes, writesBefore, 'no marker carrier churn');
  // Repeated pans/syncs at wide altitude still do zero work.
  h.overlay.sync(records);
  assert.equal(h.paints, 0);
  assert.equal(depthCalls, 0);
  assert.equal(h.iconSet.writes, writesBefore);
});

test('distance gating is elevation-invariant in high-altitude cities like Denver', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  // Denver: 1,600 m terrain; camera at 2,100 m ellipsoid is only 500 m AGL.
  const records = [
    { id: 'denver:0', latitude: 39.7392, longitude: -104.9903, directionDeg: 45 },
  ];
  const h = overlayHarness(t, records, {
    eye: Cesium.Cartesian3.fromDegrees(-104.9903, 39.7392, 2_100),
    floor: 1_600,
  });
  let depthCalls = 0;
  h.state.viewer.scene.sampleHeight = () => {
    depthCalls += 1;
    return 1_618;
  };
  h.overlay.sync(records);
  assert.equal(h.active, true, 'close AGL activates even above 2 km ellipsoid');
  h.paint();
  settle(t, h);
  assert.equal(depthCalls, 1, 'close-in camera in Denver still refines once');
  const height = Cesium.Cartographic.fromCartesian(
    alprMarkers.read(h.carrier('denver:0')).canvasPosition,
  ).height;
  assert.ok(Math.abs(height - 1_619.5) < 0.05);
});

test('viewport frustum culling excludes off-screen cameras before cohort ranking and depth sampling', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const records = Array.from({ length: 100 }, (_, i) => ({
    id: `camera:${i}`,
    latitude: 30 + i / 100000,
    longitude: -97,
    directionDeg: 90,
  }));
  // Even indices are off-screen; odd indices are inside the viewport.
  const oddPositions = new Set();
  const h = overlayHarness(t, records, {
    eye: Cesium.Cartesian3.fromDegrees(-97, 30, 500),
    floor: 150,
    project: (pos) => {
      const carto = Cesium.Cartographic.fromCartesian(pos);
      const idx = Math.round((Cesium.Math.toDegrees(carto.latitude) - 30) * 100000);
      if (idx % 2 === 0) return { x: -400, y: 100 };
      oddPositions.add(idx);
      return { x: 200, y: 200 };
    },
  });
  const sampledLats = [];
  h.state.viewer.scene.sampleHeight = (carto) => {
    sampledLats.push(
      Math.round((Cesium.Math.toDegrees(carto.latitude) - 30) * 100000),
    );
    return 172;
  };
  h.overlay.sync(records);
  h.paint();
  settle(t, h, 120);
  assert.equal(sampledLats.length, 50, 'only the 50 in-frustum cameras sampled');
  assert.ok(
    sampledLats.every((idx) => idx % 2 === 1),
    'zero depth passes spent on off-screen cameras',
  );
  assert.ok(oddPositions.size >= 50);
});

test('live zoom-out handoff preserves checked surface height, releases markers, and stops timers', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const records = [
    { id: 'camera:0', latitude: 30, longitude: -97, directionDeg: 90 },
    { id: 'camera:1', latitude: 30.0005, longitude: -97, directionDeg: 180 },
  ];
  const h = overlayHarness(t, records, {
    eye: Cesium.Cartesian3.fromDegrees(-97, 30, 500),
    floor: 150,
  });
  let depthCalls = 0;
  h.state.viewer.scene.sampleHeight = () => {
    depthCalls += 1;
    return 172;
  };
  h.overlay.sync(records);
  h.paint();
  settle(t, h);
  assert.equal(depthCalls, 2);
  const checkedPos = { ...alprIconPosition(h.carrier('camera:0')) };

  // Zoom camera out past 4,000 m during an active frame without waiting for moveEnd.
  h.state.viewer.camera.positionWC = Cesium.Cartesian3.fromDegrees(
    -97,
    30,
    5_000,
  );
  h.draw.length = 0;
  h.paint();
  assert.equal(h.active, false, 'lane deactivates when all cameras zoom out');
  assert.equal(h.draw.length, 0, 'nothing painted on canvas past 4 km');
  assert.equal(h.overlay.pick({ x: 100, y: 100 }), null, 'overlay hits cleared');
  assert.equal(h.pendingFrames(), 0, 'no leaked animation frames');
  assert.equal(h.frame(), false);
  assert.equal(h.icon('camera:0').color, undefined, 'back to native icon');
  assert.equal(h.icon('camera:0').show, true);
  // Zero vertical jump: native icon keeps the exact checked ECEF position.
  assert.deepEqual(
    h.icon('camera:0').pos,
    checkedPos,
    'identical ECEF coordinates across canvas-to-native handoff',
  );
});

test('late floor resolution reconciles a roof sample even after the marker went native', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const records = [
    { id: 'camera:0', latitude: 30, longitude: -97, directionDeg: 90 },
  ];
  const h = overlayHarness(t, records, {
    eye: Cesium.Cartesian3.fromDegrees(-97, 30, 500),
    floor: null,
  });
  h.state.viewer.scene.sampleHeight = () => 400; // rooftop while floor is unknown
  h.overlay.sync(records);
  h.paint();
  settle(t, h);
  const roofHeight = Cesium.Cartographic.fromCartesian(
    alprIconPosition(h.carrier('camera:0')),
  ).height;
  assert.ok(Math.abs(roofHeight - 401.5) < 0.05);

  // Hand back to native (e.g. zoom out past 4 km).
  h.state.viewer.camera.positionWC = Cesium.Cartesian3.fromDegrees(
    -97,
    30,
    5_000,
  );
  h.paint();
  assert.equal(h.icon('camera:0').color, undefined, 'now native');

  // Floor resolves later to 150 m -> roof sample (401.5) falls outside [-30, +40].
  h.setFloor(150);
  const reconciled = h.overlay.reconcileFloor(records[0], h.carrier('camera:0'));
  h.markers.flush();
  assert.equal(reconciled, true);
  const reconciledHeight = Cesium.Cartographic.fromCartesian(
    h.icon('camera:0').pos,
  ).height;
  assert.ok(
    Math.abs(reconciledHeight - 151.5) < 0.05,
    'native marker reconciled onto floor window',
  );
});

test('a transient depth miss on a floor-backed camera keeps the floor and retries once tiles answer', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const records = [
    { id: 'camera:0', latitude: 30, longitude: -97, directionDeg: 90 },
  ];
  const h = overlayHarness(t, records, {
    eye: Cesium.Cartesian3.fromDegrees(-97, 30, 500),
    floor: 150,
  });
  let surfaceHeight = undefined;
  let calls = 0;
  h.state.viewer.scene.sampleHeight = () => {
    calls += 1;
    return surfaceHeight;
  };
  h.overlay.sync(records);
  h.paint();
  // Frame 1 establishes pose, frame 2 samples and misses.
  h.frame();
  t.mock.timers.tick(250);
  h.frame();
  assert.equal(calls, 1);
  const marker = alprMarkers.read(h.carrier('camera:0'));
  assert.equal(
    marker.surfaceCheckedFor,
    undefined,
    'miss must not lock out future retries',
  );
  // Tiles finish streaming: next retry settles cleanly on 173.5 m.
  surfaceHeight = 172;
  settle(t, h);
  assert.equal(calls, 2);
  const settledHeight = Cesium.Cartographic.fromCartesian(
    alprMarkers.read(h.carrier('camera:0')).canvasPosition,
  ).height;
  assert.ok(Math.abs(settledHeight - 173.5) < 0.05);
});

test('selected camera gets first priority in the 1-sample-per-frame budget', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const records = Array.from({ length: 5 }, (_, i) => ({
    id: `camera:${i}`,
    latitude: 30 + i / 10000,
    longitude: -97,
    directionDeg: 90,
  }));
  const h = overlayHarness(t, records, {
    eye: Cesium.Cartesian3.fromDegrees(-97, 30, 500),
    floor: 150,
  });
  const sampledOrder = [];
  h.state.viewer.scene.sampleHeight = (carto) => {
    sampledOrder.push(
      Math.round((Cesium.Math.toDegrees(carto.latitude) - 30) * 10000),
    );
    return 172;
  };
  h.state.selectedId = 'camera:4';
  h.overlay.sync(records);
  h.paint();
  h.frame(); // observe pose
  t.mock.timers.tick(250);
  h.frame(); // first depth sample
  assert.deepEqual(sampledOrder, [4], 'selected camera sampled first');
});

test('zoom-tiered GPU LOD, distance attenuation, pick proxy, and WebGL 1 billboard fallback', (t) => {
  const records = [
    { id: 'camera:0', latitude: 30, longitude: -97, directionDeg: 90 },
    { id: 'camera:1', latitude: 30.001, longitude: -97, directionDeg: 90 },
  ];
  // WebGL 2 / GPU LOD enabled.
  const gpu = overlayHarness(t, records, { gpuLod: true });
  alprMarkers.write(gpu.carrier('camera:1')).selected = true;
  gpu.markers.changed(gpu.carrier('camera:1'));
  gpu.markers.flush();
  const unselected = gpu.icon('camera:0');
  assert.equal(unselected.image, MICRO_DOT_IMAGE);
  assert.deepEqual(unselected.imageLod, {
    near: MARKER_IMAGE,
    switchPx: MARKER_LOD_SWITCH_PX,
  });
  assert.deepEqual(unselected.pickProxy, {
    size: [MARKER_PICK_PROXY_SIZE, MARKER_PICK_PROXY_SIZE],
  });
  assert.deepEqual(unselected.fadeByDistance, {
    near: MARKER_FADE_BY_DISTANCE[0],
    nearValue: MARKER_FADE_BY_DISTANCE[1],
    far: MARKER_FADE_BY_DISTANCE[2],
    farValue: MARKER_FADE_BY_DISTANCE[3],
  });
  const selected = gpu.icon('camera:1');
  assert.equal(selected.image, SELECTED_IMAGE);
  assert.equal(selected.imageLod, undefined, 'selected always stays full badge');
  assert.equal(selected.fadeByDistance, undefined, 'selected stays full opacity');

  // WebGL 1 fallback: omits BOTH imageLod and pickProxy so draw port stays billboards.
  const fallback = overlayHarness(t, records, { gpuLod: false });
  const fb = fallback.icon('camera:0');
  assert.equal(fb.image, MARKER_IMAGE);
  assert.equal(fb.imageLod, undefined);
  assert.equal(fb.pickProxy, undefined);
  assert.ok(fb.fadeByDistance, 'billboards still get smooth distance fade');

  // Wedge distance attenuation curve (visible through 3.5-4 km slant range).
  assert.equal(wedgeDistanceAlpha(500), 1);
  assert.equal(wedgeDistanceAlpha(OVERLAY_WEDGE_FADE_START_M), 1);
  assert.ok(
    wedgeDistanceAlpha(3_200) > 0.4 && wedgeDistanceAlpha(3_200) < 0.6,
    `smooth midpoint fade at 3.2 km: ${wedgeDistanceAlpha(3_200)}`,
  );
  assert.ok(
    wedgeDistanceAlpha(3_600) > 0.1,
    'wedges remain visible through 3.5+ km low-oblique slant range',
  );
  assert.equal(wedgeDistanceAlpha(OVERLAY_WEDGE_MAX_DISTANCE_M), 0);
  assert.equal(wedgeDistanceAlpha(OVERLAY_WEDGE_MAX_DISTANCE_M + 500), 0);
  assert.ok(
    OVERLAY_WEDGE_MAX_DISTANCE_M > DEPTH_SAMPLE_MAX_DISTANCE_M,
    'wedges extend past the 2.5 km depth-sampling cutoff without extra depth passes',
  );
});

test('low-oblique 2.5-4 km slant range renders directional wedges with zero Cesium depth passes', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const records = [
    { id: 'camera:0', latitude: 30, longitude: -97, directionDeg: 90 },
  ];
  // 3,200 m above 150 m floor => ~3,050 m slant range (inside 4 km wedges, outside 2.5 km depth).
  const h = overlayHarness(t, records, {
    eye: Cesium.Cartesian3.fromDegrees(-97, 30, 3_200),
    floor: 150,
  });
  let depthCalls = 0;
  h.state.viewer.scene.sampleHeight = () => {
    depthCalls += 1;
    return 172;
  };
  h.overlay.sync(records);
  assert.equal(h.active, true, 'overlay stays active through 3.5-4 km slant range');
  h.paint();
  settle(t, h);
  assert.ok(h.draw.includes('wedge'), 'directional wedge paints at 3 km slant range');
  assert.equal(
    depthCalls,
    0,
    'zero Cesium depth passes between 2.5 km and 4 km slant range',
  );
});

test('real Cesium draw port with cold clamped ALPR GPU rows triggers zero scene.sampleHeight depth passes', async (t) => {
  const scene = fakeDrawScene();
  let surfaceSamples = 0;
  let terrainReads = 0;
  scene.globe = { show: false, getHeight: () => (terrainReads++, 140) };
  scene.sampleHeightSupported = true;
  scene.sampleHeight = () => {
    surfaceSamples += 1;
    return 172;
  };
  let now = 1_700_000_000_000;
  const part = createCesiumDraw({
    scene,
    date: () => now,
    report: (err) => assert.fail(err),
  });
  const box = { south: 30.2, west: -97.8, north: 30.35, east: -97.65 };
  const viewer = {
    camera: {
      positionWC: Cesium.Cartesian3.fromDegrees(-97.74, 30.27, 15_000),
      directionWC: Cesium.Cartesian3.UNIT_X,
      moveEnd: new Cesium.Event(),
      computeViewRectangle: () =>
        Cesium.Rectangle.fromDegrees(box.west, box.south, box.east, box.north),
    },
    scene: {
      ...scene,
      canvas: {
        clientWidth: 1280,
        clientHeight: 720,
        addEventListener() {},
        removeEventListener() {},
      },
      postRender: new Cesium.Event(),
      pick: () => null,
    },
    trackedEntityChanged: new Cesium.Event(),
  };
  const ports = bindFakeCesiumScene(viewer, {
    draw: part.port,
    capabilities: new Set(['iconTrueSize', 'sampleHeight']),
  });
  const input = fakeInput(viewer);
  const records = Array.from({ length: 40 }, (_, i) => ({
    id: `alpr:${i}`,
    osmId: i + 1,
    latitude: 30.26 + i * 0.001,
    longitude: -97.74,
    directionDeg: 90,
  }));
  const noop = () => {};
  const layer = createAlprCamerasLayer({
    source: {
      fetch: async () => ({ records, stale: false, saturated: false }),
    },
    services: {
      render: { governorRequestRender: noop },
      picking: { registerPickOwner: noop, unregisterPickOwner: noop },
      // Cold floors: every camera starts clamped until resolved.
      groundFloor: { cachedGroundFloor: () => null },
      context: {
        clearSelectedEntityContextForLayer: noop,
        getSelectedEntityContext: () => null,
        registerEntityContext: noop,
        removeEntityContextsForLayer: noop,
        selectEntityContext: noop,
      },
    },
  });
  layer.init(viewer);
  layer.enable();
  t.after(() => {
    layer.destroy(viewer);
    input.destroy();
    ports.unbind();
  });
  await layer.update();
  assert.ok(
    scene.added.some((host) => host instanceof IconSetPrimitive),
    'ALPR markers promoted to GPU-instanced IconSetPrimitive',
  );
  // Run frames initially and after the 5-second GPU ground refresh window.
  for (let i = 0; i < 10; i++) part.afterRender();
  now += 10_000;
  for (let i = 0; i < 10; i++) part.afterRender();
  assert.equal(
    surfaceSamples,
    0,
    'clampTo: terrain prevents GPU icon set from firing Cesium depth passes on cold rows',
  );
  assert.ok(terrainReads > 0, 'cold clamped rows used fast terrain lookup only');
});

test('focusNearest consumes accepted surface or floor without forcing a depth pass', (t) => {
  const record = {
    id: 'camera:0',
    latitude: 30,
    longitude: -97,
    directionDeg: 90,
  };
  const drawPort = fakeDrawPort();
  const markers = createAlprMarkerSet();
  markers.attach(drawPort.icons({ id: 'alpr-cameras:focus:markers' }));
  let depthSamples = 0;
  const flights = [];
  const viewer = {
    camera: {
      positionWC: Cesium.Cartesian3.fromDegrees(-97, 30, 8_000),
      pickEllipsoid: () => Cesium.Cartesian3.fromDegrees(-97, 30),
      flyToBoundingSphere: (sphere, opts) => flights.push({ sphere, opts }),
    },
    scene: {
      canvas: { clientWidth: 800, clientHeight: 600 },
      globe: { show: false, getHeight: () => 150 },
      sampleHeightSupported: true,
      sampleHeight: () => {
        depthSamples += 1;
        return 172;
      },
    },
  };
  const ports = bindFakeCesiumScene(viewer, { draw: drawPort });
  ports.camera.flyToBounds = (bounds, opts) => flights.push({ bounds, opts });
  const state = {
    viewer,
    enabled: true,
    selectedId: null,
    markers,
    records: [record],
    recordById: new Map([[record.id, record]]),
    renderRevision: 0,
    lastAnchorSampleAt: 0,
  };
  let selected = null;
  const presentation = createAlprPresentation({
    state,
    source: { label: 'Test' },
    services: {
      render: { governorRequestRender() {} },
      context: {
        clearSelectedEntityContextForLayer() {
          selected = null;
        },
        getSelectedEntityContext: () => selected,
        registerEntityContext() {},
        removeEntityContextsForLayer() {},
        selectEntityContext(carrier) {
          selected = { id: carrier.id, layerId: 'alpr-cameras' };
        },
      },
      groundFloor: { cachedGroundFloor: () => 150 },
    },
  });
  t.after(() => {
    presentation.destroyOverlay();
    ports.unbind();
  });
  presentation.renderRecords();
  assert.equal(presentation.focusNearest(), true);
  assert.equal(depthSamples, 0, 'focusNearest at city altitude takes 0 depth passes');
  assert.equal(flights.length, 1);
  const targetHeight = Cesium.Cartographic.fromCartesian(
    new Cesium.Cartesian3(
      flights[0].bounds.center.x,
      flights[0].bounds.center.y,
      flights[0].bounds.center.z,
    ),
  ).height;
  assert.ok(Math.abs(targetHeight - 150) < 0.05);

  // Close-in (500 m) focusNearest on a no-lane host also avoids synchronous depth pass.
  viewer.camera.positionWC = Cesium.Cartesian3.fromDegrees(-97, 30, 500);
  presentation.clearSelection();
  assert.equal(presentation.focusNearest(), true);
  assert.equal(
    depthSamples,
    0,
    'focusNearest close-in defers depth sampling until after flight launch',
  );
});

test('cold badge image keeps the overlay lane active and paints wedges on onload without another sync', (t) => {
  const records = [
    { id: 'camera:0', latitude: 30, longitude: -97, directionDeg: 90 },
  ];
  const h = overlayHarness(t, records, {
    eye: Cesium.Cartesian3.fromDegrees(-97, 30, 500),
    floor: 150,
  });
  for (const img of h.createdImages) {
    img.complete = false;
    img.naturalWidth = 0;
  }
  h.overlay.sync(records);
  assert.equal(h.active, true);
  h.paint();
  assert.equal(h.draw.length, 0, 'nothing painted while artwork is cold');
  assert.equal(h.active, true, 'lane stays active while artwork loads');
  const paintsBefore = h.paints;
  for (const img of h.createdImages) {
    img.complete = true;
    img.naturalWidth = 128;
    img.onload?.();
  }
  assert.ok(h.paints > paintsBefore, 'onload requests a repaint');
  h.paint();
  assert.ok(
    h.draw.includes('wedge'),
    'wedge paints once artwork completes without another sync()',
  );
});

test('map-stack change after zoom-out flushes native icon in draw set from stale surface height back to floor', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const records = [
    { id: 'camera:0', latitude: 30, longitude: -97, directionDeg: 90 },
  ];
  const h = overlayHarness(t, records, {
    eye: Cesium.Cartesian3.fromDegrees(-97, 30, 500),
    floor: 150,
  });
  h.state.viewer.scene.sampleHeight = () => 172;
  h.overlay.sync(records);
  h.paint();
  settle(t, h);
  // Zoom out so the marker becomes native at 173.5 m.
  h.state.viewer.camera.positionWC = Cesium.Cartesian3.fromDegrees(
    -97,
    30,
    5_000,
  );
  h.paint();
  const before = Cesium.Cartographic.fromCartesian(h.icon('camera:0').pos).height;
  assert.ok(Math.abs(before - 173.5) < 0.05);
  // Map stack changes while marker is already native.
  h.mapChanged();
  const after = Cesium.Cartographic.fromCartesian(h.icon('camera:0').pos).height;
  assert.ok(
    Math.abs(after - 151.5) < 0.05,
    `draw set updated to floor (got ${after}, expected 151.5)`,
  );
});

test('selected camera with a floor is sampled ahead of unanchored floorless cameras', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const records = [
    { id: 'camera:0', latitude: 30, longitude: -97, directionDeg: 90 },
    { id: 'camera:1', latitude: 30.0001, longitude: -97, directionDeg: 90 },
    { id: 'camera:2', latitude: 30.0002, longitude: -97, directionDeg: 90 },
  ];
  // camera:0 has a floor; camera:1 and camera:2 are floorless.
  const h = overlayHarness(t, records, {
    eye: Cesium.Cartesian3.fromDegrees(-97, 30, 500),
    floor: (lat) => (lat < 30.00005 ? 150 : null),
  });
  const order = [];
  h.state.viewer.scene.sampleHeight = (carto) => {
    order.push(
      Math.round((Cesium.Math.toDegrees(carto.latitude) - 30) * 10000) || 0,
    );
    return 172;
  };
  h.state.selectedId = 'camera:0';
  h.overlay.sync(records);
  h.paint();
  settle(t, h);
  assert.deepEqual(
    order,
    [0, 1, 2],
    'selected camera sampled first across both anchored and floorless paths',
  );
});

test('sampling cancellation cancels queued animation-frame handles on zoom-out and fallback timer win', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const records = [
    { id: 'camera:0', latitude: 30, longitude: -97, directionDeg: 90 },
  ];
  const h = overlayHarness(t, records, {
    eye: Cesium.Cartesian3.fromDegrees(-97, 30, 500),
    floor: 150,
  });
  h.state.viewer.scene.sampleHeight = () => 172;
  h.overlay.sync(records);
  h.paint();
  assert.equal(h.pendingFrames(), 1);
  // Zoom out immediately while the frame callback is still queued.
  h.state.viewer.camera.positionWC = Cesium.Cartesian3.fromDegrees(
    -97,
    30,
    5_000,
  );
  h.paint();
  assert.equal(h.pendingFrames(), 0, 'queued rAF handle cancelled on zoom-out');
  assert.equal(h.cancelledFrames.length, 1);

  // Hidden panel: fallback timer fires before rAF and cancels the losing rAF handle.
  h.state.viewer.camera.positionWC = Cesium.Cartesian3.fromDegrees(-97, 30, 500);
  h.overlay.sync(records);
  h.paint();
  assert.equal(h.pendingFrames(), 1);
  const beforeCancel = h.cancelledFrames.length;
  t.mock.timers.tick(250);
  assert.ok(
    h.cancelledFrames.length > beforeCancel,
    'fallback timer cancels losing rAF callback',
  );
});

test('late floor resolution in a high-elevation city activates the overlay cohort', async (t) => {
  const previousImage = globalThis.Image;
  const originalProject = Cesium.SceneTransforms.worldToWindowCoordinates;
  globalThis.Image = class {
    complete = true;
    naturalWidth = 128;
  };
  Cesium.SceneTransforms.worldToWindowCoordinates = () => ({ x: 100, y: 100 });
  // Denver: eye at 4,800 m ellipsoid; cold marker at 0 m -> 4,800 m > 4,000 m.
  // Once floor resolves to 1,600 m -> distance is 3,200 m <= 4,000 m!
  const record = {
    id: 'denver:cold',
    latitude: 39.7392,
    longitude: -104.9903,
    directionDeg: 90,
  };
  let floorValue = null;
  let releaseFloor;
  const drawPort = fakeDrawPort();
  const markers = createAlprMarkerSet();
  markers.attach(drawPort.icons({ id: 'alpr-cameras:denver:markers' }));
  const viewer = {
    camera: {
      positionWC: Cesium.Cartesian3.fromDegrees(-104.9903, 39.7392, 4_800),
      pickEllipsoid: () => Cesium.Cartesian3.fromDegrees(-104.9903, 39.7392),
    },
    scene: {
      canvas: { clientWidth: 800, clientHeight: 600 },
      globe: { show: false, getHeight: () => null },
    },
  };
  const ports = bindFakeCesiumScene(viewer, { draw: drawPort });
  let active = false;
  const state = {
    viewer,
    enabled: true,
    selectedId: null,
    markers,
    records: [record],
    recordById: new Map([[record.id, record]]),
    renderRevision: 0,
    lastAnchorSampleAt: 0,
  };
  const presentation = createAlprPresentation({
    state,
    source: { label: 'Test' },
    services: {
      render: { governorRequestRender() {} },
      context: {
        clearSelectedEntityContextForLayer() {},
        getSelectedEntityContext: () => null,
        registerEntityContext() {},
        removeEntityContextsForLayer() {},
        selectEntityContext() {},
      },
      groundFloor: {
        cachedGroundFloor: () => floorValue,
        resolveGroundFloorCells: () =>
          new Promise((resolve) => {
            releaseFloor = resolve;
          }),
      },
      overlays: {
        registerPaintLane() {
          return {
            setActive(v) {
              active = v;
            },
            requestPaint() {},
            unregister() {},
          };
        },
        keyholeAlpha: () => 1,
      },
    },
  });
  presentation.initOverlay();
  t.after(() => {
    presentation.destroyOverlay();
    ports.unbind();
    if (previousImage === undefined) delete globalThis.Image;
    else globalThis.Image = previousImage;
    Cesium.SceneTransforms.worldToWindowCoordinates = originalProject;
  });
  presentation.renderRecords();
  assert.equal(active, false, 'cold 0 m marker starts outside 2.5 km from 2,800 m eye');
  floorValue = 1_600;
  releaseFloor();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(
    active,
    true,
    'resolved 1,600 m floor brings marker within 1,200 m and activates overlay',
  );
});

test('transient depth miss on no-lane selected readout retries after 1 s and locks once depth answers', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 10_000 });
  const record = {
    id: 'camera:0',
    latitude: 30,
    longitude: -97,
    directionDeg: 90,
  };
  const drawPort = fakeDrawPort();
  const markers = createAlprMarkerSet();
  markers.attach(drawPort.icons({ id: 'alpr-cameras:nolane:markers' }));
  let depthAnswer = undefined;
  let depthCalls = 0;
  const viewer = {
    camera: {
      positionWC: Cesium.Cartesian3.fromDegrees(-97, 30, 500),
      pickEllipsoid: () => Cesium.Cartesian3.fromDegrees(-97, 30),
    },
    scene: {
      canvas: { clientWidth: 800, clientHeight: 600 },
      globe: { show: false, getHeight: () => null },
      sampleHeightSupported: true,
      sampleHeight: () => {
        depthCalls += 1;
        return depthAnswer;
      },
    },
  };
  const ports = bindFakeCesiumScene(viewer, { draw: drawPort });
  const state = {
    viewer,
    enabled: true,
    selectedId: null,
    markers,
    records: [record],
    recordById: new Map([[record.id, record]]),
    renderRevision: 0,
    lastAnchorSampleAt: 0,
  };
  let selected = null;
  const presentation = createAlprPresentation({
    state,
    source: { label: 'Test' },
    services: {
      render: { governorRequestRender() {} },
      context: {
        clearSelectedEntityContextForLayer() {
          selected = null;
        },
        getSelectedEntityContext: () => selected,
        registerEntityContext() {},
        removeEntityContextsForLayer() {},
        selectEntityContext(carrier) {
          selected = { id: carrier.id, layerId: 'alpr-cameras' };
        },
      },
      groundFloor: { cachedGroundFloor: () => 150 },
    },
  });
  t.after(() => {
    presentation.destroyOverlay();
    ports.unbind();
  });
  presentation.renderRecords();
  presentation.selectRecord('camera:0');
  assert.equal(depthCalls, 1);
  const fallbackH = Cesium.Cartographic.fromCartesian(
    alprMarkers.read(markers.get('camera:0')).displayPosition,
  ).height;
  assert.ok(Math.abs(fallbackH - 150) < 0.05, 'fell back to floor on depth miss');

  // Depth becomes available 1 s later: retries and locks in.
  depthAnswer = 187;
  t.mock.timers.tick(1000);
  presentation.updateSelectedAnchor();
  assert.equal(depthCalls, 2);
  const refinedH = Cesium.Cartographic.fromCartesian(
    alprMarkers.read(markers.get('camera:0')).displayPosition,
  ).height;
  assert.ok(Math.abs(refinedH - 187) < 0.05, 'upgraded once depth answered');

  // Further 1 s ticks do not re-sample once accepted.
  t.mock.timers.tick(2000);
  presentation.updateSelectedAnchor();
  assert.equal(depthCalls, 2, 'locked after accepting depth sample');

  // Refocusing the same camera via focusNearest() preserves 187 m for both
  // flight target and readout with zero additional depth calls.
  const flights = [];
  ports.camera.flyToBounds = (bounds, opts) => flights.push({ bounds, opts });
  assert.equal(presentation.focusNearest(), true);
  assert.equal(depthCalls, 2, 'refocus takes zero extra depth passes');
  assert.equal(flights.length, 1);
  const flightH = Cesium.Cartographic.fromCartesian(
    new Cesium.Cartesian3(
      flights[0].bounds.center.x,
      flights[0].bounds.center.y,
      flights[0].bounds.center.z,
    ),
  ).height;
  assert.ok(
    Math.abs(flightH - 187) < 0.05,
    `flight target kept accepted 187 m depth height (got ${flightH})`,
  );
  const afterFocusH = Cesium.Cartographic.fromCartesian(
    alprMarkers.read(markers.get('camera:0')).displayPosition,
  ).height;
  assert.ok(
    Math.abs(afterFocusH - 187) < 0.05,
    `readout kept accepted 187 m depth height after focusNearest (got ${afterFocusH})`,
  );
});

test('camera moves during active Overpass backoff do not issue new fetches or bump retryAt upward', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  let box = { south: 30.25, west: -97.76, north: 30.29, east: -97.72 };
  let fetches = 0;
  let succeed = false;
  const moveEnd = new Cesium.Event();
  const viewer = {
    camera: {
      positionWC: Cesium.Cartesian3.fromDegrees(-97.74, 30.27, 5_000),
      moveEnd,
      computeViewRectangle: () =>
        box
          ? Cesium.Rectangle.fromDegrees(
              box.west,
              box.south,
              box.east,
              box.north,
            )
          : null,
    },
    scene: {
      canvas: { clientWidth: 800, clientHeight: 600 },
      globe: { ellipsoid: Cesium.Ellipsoid.WGS84 },
      postRender: new Cesium.Event(),
      pick: () => null,
    },
    trackedEntityChanged: new Cesium.Event(),
  };
  const ports = bindFakeCesiumScene(viewer, { draw: fakeDrawPort() });
  const input = fakeInput(viewer);
  const noop = () => {};
  const layer = createAlprCamerasLayer({
    source: createOverpassAlprSource({
      fetchImpl: async () => {
        fetches += 1;
        if (!succeed) {
          return {
            ok: false,
            status: 429,
            headers: new Headers({ 'Retry-After': '240' }),
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            elements: [
              {
                type: 'node',
                id: 1,
                lat: 30.27,
                lon: -97.74,
                tags: { 'surveillance:type': 'ALPR' },
              },
            ],
          }),
        };
      },
    }),
    services: {
      render: { governorRequestRender: noop },
      picking: { registerPickOwner: noop, unregisterPickOwner: noop },
      groundFloor: { cachedGroundFloor: () => 150 },
      context: {
        clearSelectedEntityContextForLayer: noop,
        getSelectedEntityContext: () => null,
        registerEntityContext: noop,
        removeEntityContextsForLayer: noop,
        selectEntityContext: noop,
      },
    },
  });
  layer.init(viewer);
  layer.enable();
  t.after(() => {
    layer.destroy(viewer);
    input.destroy();
    ports.unbind();
  });

  // Initial load hits Overpass 429 with 240 s Retry-After.
  await layer.update();
  assert.equal(fetches, 1);
  const initialRetryAt = layer.getStats().retryAt;
  assert.equal(layer.getStats().status, 'unavailable');
  assert.equal(layer.getStats().retryInSec, 240);

  // Advance 17 s -> countdown at 223 s, then pan/orbit and settle twice.
  t.mock.timers.tick(17_000);
  assert.equal(layer.getStats().retryInSec, 223);
  box = { south: 30.26, west: -97.75, north: 30.3, east: -97.71 };
  moveEnd.raiseEvent();
  t.mock.timers.tick(3_000);
  assert.equal(fetches, 1, 'moveEnd during cooldown must not fire a new fetch');
  assert.equal(
    layer.getStats().retryAt,
    initialRetryAt,
    'retryAt must not jump upward on camera settle',
  );
  assert.equal(layer.getStats().retryInSec, 220, 'countdown decreases monotonically');

  // Another pan mid-countdown still fires zero fetches and keeps retryAt unchanged.
  box = { south: 30.24, west: -97.77, north: 30.28, east: -97.73 };
  moveEnd.raiseEvent();
  t.mock.timers.tick(5_000);
  assert.equal(fetches, 1);
  assert.equal(layer.getStats().retryAt, initialRetryAt);
  assert.equal(layer.getStats().retryInSec, 215);

  // When the remaining 215 s cooldown expires, the scheduled retry fires once.
  succeed = true;
  t.mock.timers.tick(215_000);
  await new Promise(setImmediate);
  assert.equal(fetches, 2, 'scheduled retry fires once cooldown ends');
  assert.equal(layer.getStats().status, 'ready');
  assert.equal(layer.getStats().count, 1);
});

test('zooming out past detail range during active backoff still exits cooldown to zoom-in', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 2_000_000 });
  let box = { south: 30.25, west: -97.76, north: 30.29, east: -97.72 };
  const moveEnd = new Cesium.Event();
  const viewer = {
    camera: {
      positionWC: Cesium.Cartesian3.fromDegrees(-97.74, 30.27, 5_000),
      moveEnd,
      computeViewRectangle: () =>
        box
          ? Cesium.Rectangle.fromDegrees(
              box.west,
              box.south,
              box.east,
              box.north,
            )
          : null,
    },
    scene: {
      canvas: { clientWidth: 800, clientHeight: 600 },
      globe: { ellipsoid: Cesium.Ellipsoid.WGS84 },
      postRender: new Cesium.Event(),
      pick: () => null,
    },
    trackedEntityChanged: new Cesium.Event(),
  };
  const ports = bindFakeCesiumScene(viewer, { draw: fakeDrawPort() });
  const input = fakeInput(viewer);
  const noop = () => {};
  const layer = createAlprCamerasLayer({
    source: {
      fetch: async () => {
        throw new Error('Overpass rate-limited');
      },
    },
    services: {
      render: { governorRequestRender: noop },
      picking: { registerPickOwner: noop, unregisterPickOwner: noop },
      groundFloor: { cachedGroundFloor: () => 150 },
      context: {
        clearSelectedEntityContextForLayer: noop,
        getSelectedEntityContext: () => null,
        registerEntityContext: noop,
        removeEntityContextsForLayer: noop,
        selectEntityContext: noop,
      },
    },
  });
  layer.init(viewer);
  layer.enable();
  t.after(() => {
    layer.destroy(viewer);
    input.destroy();
    ports.unbind();
  });

  await layer.update();
  assert.equal(layer.getStats().status, 'unavailable');
  assert.ok(layer.getStats().retryAt > Date.now());

  // Zoom out past detail bounds: clears retry timer and enters zoom-in.
  box = null;
  moveEnd.raiseEvent();
  assert.equal(layer.getStats().status, 'zoom-in');
  assert.equal(layer.getStats().retryAt, 0);
});
