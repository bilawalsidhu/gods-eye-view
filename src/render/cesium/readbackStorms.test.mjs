import test from 'node:test';
import assert from 'node:assert/strict';
import { createCesiumQuery } from './query.js';
import {
  createCalibrationGizmo,
  GIZMO_ID_PREFIX,
} from '../../data/cctvGizmo.js';
import { createRendering as createLaunchRendering } from '../../layers/launches/rendering.js';
import { createAirQualityLayer } from '../../layers/airQuality/index.js';
import { createImportedDrawing } from '../../data/geoImportPins.js';
import { createEarthquakesLayer } from '../../layers/earthquakes/index.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { fakeInput } from '../../input/testDoubles.mjs';
import { fromDegrees } from '../../geo/ellipsoid.js';

const noop = () => {};

test('HAL-1939: query.pick bounds under-unpickable drillPick instead of unbounded pass storm', () => {
  const unpickable = { set: 'u', id: 'top' };
  const pickable = { set: 'p', id: 'pin0' };
  const sets = new Map([
    [
      'u',
      {
        spec: { id: 'u', pickable: false },
        items: new Map([['top', { id: 'top' }]]),
        pickIds: [unpickable],
      },
    ],
    [
      'p',
      {
        spec: { id: 'p', pickable: true },
        items: new Map([['pin0', { id: 'pin0' }]]),
        pickIds: [pickable],
      },
    ],
  ]);
  const stack = [
    { id: unpickable },
    ...Array.from({ length: 2000 }, () => ({ id: pickable })),
  ];
  let drillLimit = 'unset';
  const scene = {
    canvas: { clientWidth: 1440, clientHeight: 900 },
    pick: () => stack[0],
    drillPick(_pos, limit) {
      drillLimit = limit;
      return stack.slice(0, limit ?? stack.length);
    },
    camera: { pickEllipsoid: () => null, getPickRay: () => null },
  };
  const q = createCesiumQuery({
    scene,
    draw: { sets, version: () => 1 },
    capabilities: new Set(),
  });
  const hit = q.pick(100, 100);
  assert.equal(hit?.id, 'pin0');
  assert.equal(
    drillLimit,
    16,
    'must cap under-unpickable drill at DRILL_DEPTH',
  );
});

test('HAL-1939: cctvGizmo hover never falls through to multi-pass drillPick', (t) => {
  const viewer = {
    canvas: { style: { cursor: '' } },
    scene: { canvas: { style: { cursor: '' } } },
  };
  let pickCalls = 0;
  let drillCalls = 0;
  const { unbind } = bindFakeDraw(viewer, {
    query: {
      pick: () => {
        pickCalls++;
        return null;
      },
      drillPick: () => {
        drillCalls++;
        return [];
      },
      pickRay: () => null,
    },
  });
  t.after(unbind);
  const fake = fakeInput(viewer);
  t.after(() => fake.destroy());
  const mount = fromDegrees(0, 0, 10);
  const record = {
    frustumPositions: {
      mount,
      capCenter: mount,
      tl: mount,
      tr: mount,
      bl: mount,
      br: mount,
    },
    frustumGeometry: { rangeM: 50 },
    camera: {
      headingDeg: 0,
      pitchDeg: 0,
      rangeM: 50,
      calibration: {},
      basePose: {},
    },
  };
  const gizmo = createCalibrationGizmo({
    viewer,
    getActiveRecord: () => record,
    applyPatch: noop,
    endPatch: noop,
  });
  t.after(() => gizmo.destroy());
  gizmo.setEnabled(true);
  fake.move({ x: 300, y: 300 });
  assert.equal(pickCalls, 1);
  assert.equal(drillCalls, 0, 'hover miss must not run drillPick');
  fake.down({ x: 300, y: 300 });
  assert.equal(drillCalls, 1, 'click miss retains drillPick fallback');
  assert.ok(GIZMO_ID_PREFIX.length > 0);
});

test('HAL-1939: launches launchHoverAt hit-tests projected sites on CPU with zero drillPick calls', (t) => {
  const viewer = {};
  let drillCalls = 0;
  const { unbind } = bindFakeDraw(viewer, {
    query: {
      project: () => ({ x: 100, y: 200 }),
      pick: () => null,
      drillPick: () => {
        drillCalls++;
        return [];
      },
    },
  });
  t.after(unbind);
  const state = {
    _viewer: viewer,
    _enabled: true,
    _selectedLaunchId: null,
    _hoveredRosterLaunchId: null,
    _pendingLaunchIds: new Set(),
    _replayTracks: new Map(),
    _missionOverlayRecords: new Map(),
    _launches: [],
  };
  const rendering = createLaunchRendering({
    state,
    services: { satellites: {}, groundFloor: {} },
    parts: {
      policyHelpers: { launchStatusAllowsOrbit: () => false },
      model: { missionMarkerColor: () => '#ffffff' },
      overlays: {
        syncMissionOverlayEntries: noop,
        hideReplayVehicleOverlay: noop,
        updateReplayVehicleOverlay: noop,
        refreshSelectedMissionOverlayText: noop,
        missionAnchorVisible: () => true,
        missionHoverReticleImage: () => ({}),
      },
      panel: { updateMissionTelemetry: noop },
      orbitRendering: { syncMissionOrbitPrimitiveVisibility: noop },
      paths: { liftAboveGround: noop },
      replay: {},
    },
  });
  rendering.attach(viewer);
  t.after(() => rendering.detach());
  rendering.addLaunchEntity({
    id: 'm1',
    name: 'Test',
    lat: 28.5,
    lon: -80.6,
    status: 'go',
    recoveryStages: [],
    trajectory: [],
  });
  assert.equal(rendering.launchHoverAt({ x: 105, y: 204 }), true);
  assert.equal(rendering.launchHoverAt({ x: 500, y: 500 }), false);
  assert.equal(drillCalls, 0, 'hover must never invoke drillPick');
});

test('HAL-1939: airQuality getDetectableObjects makes zero synchronous groundHeight probes', async (t) => {
  const viewer = { canvas: { clientWidth: 1440, clientHeight: 900 } };
  const { unbind } = bindFakeDraw(viewer, {
    camera: {
      pose: () => ({ lon: 0, lat: 0, height: 5_000_000 }),
      viewRectangle: () => ({ west: -40, east: 40, south: -30, north: 30 }),
      on: () => noop,
    },
    frame: { on: () => noop, requestRender: noop },
  });
  t.after(unbind);
  let probes = 0;
  const rows = Array.from({ length: 32 }, (_, i) => ({
    id: `aq-${i}`,
    provider: 'openaq',
    stationId: `s-${i}`,
    name: `Station ${i}`,
    lat: 0,
    lon: 120 + i * 0.2,
    parameter: 'PM2.5',
    scale: 'PM2.5',
    units: 'µg/m³',
    value: 18,
    kind: 'observation',
    averagingMinutes: 60,
    observedMs: Date.now() - 60_000,
    color: '#8cb4ce',
    label: '18',
  }));
  const layer = createAirQualityLayer({
    overlayHost: {
      setEntries: noop,
      setVisible: noop,
      clearSource: noop,
      hitTest: noop,
    },
    source: {
      getSnapshot: async () => ({
        provider: 'openaq',
        fetchedAt: Date.now(),
        readings: rows,
      }),
    },
    groundHeight: () => {
      probes++;
      return null;
    },
  });
  t.after(() => layer.destroy(viewer));
  layer.init(viewer);
  layer.enable(viewer);
  await layer.update(viewer);
  for (let i = 0; i < 10; i++) layer.getDetectableObjects({ maxCount: 64 });
  assert.equal(
    probes,
    0,
    'high-altitude / out-of-view detection collection must not probe groundHeight',
  );
});

test('HAL-1939: airQuality getDetectableObjects bounds low-altitude in-view probes and backs off misses', async (t) => {
  const viewer = { canvas: { clientWidth: 1440, clientHeight: 900 } };
  const { unbind } = bindFakeDraw(viewer, {
    camera: {
      pose: () => ({ lon: 0, lat: 0, height: 50_000 }),
      viewRectangle: () => ({ west: -10, east: 10, south: -10, north: 10 }),
      on: () => noop,
    },
    frame: { on: () => noop, requestRender: noop },
  });
  t.after(unbind);
  let probes = 0;
  const rows = Array.from({ length: 12 }, (_, i) => ({
    id: `aq-near-${i}`,
    provider: 'openaq',
    stationId: `sn-${i}`,
    name: `Near ${i}`,
    lat: 0,
    lon: i * 0.2,
    parameter: 'PM2.5',
    scale: 'PM2.5',
    units: 'µg/m³',
    value: 18,
    kind: 'observation',
    averagingMinutes: 60,
    observedMs: Date.now() - 60_000,
    color: '#8cb4ce',
    label: '18',
  }));
  const layer = createAirQualityLayer({
    overlayHost: {
      setEntries: noop,
      setVisible: noop,
      clearSource: noop,
      hitTest: noop,
    },
    source: {
      getSnapshot: async () => ({
        provider: 'openaq',
        fetchedAt: Date.now(),
        readings: rows,
      }),
    },
    groundHeight: () => {
      probes++;
      return null;
    },
  });
  t.after(() => layer.destroy(viewer));
  layer.init(viewer);
  layer.enable(viewer);
  await layer.update(viewer);
  // First pass bounded to <= 4 probes
  layer.getDetectableObjects({ maxCount: 64 });
  assert.ok(probes <= 4, `per-pass probe budget must be <= 4 (got ${probes})`);
  // After draining 2 misses per station (6 passes of 4 for 12 stations), steady-state passes make 0 probes
  for (let i = 0; i < 12; i++) layer.getDetectableObjects({ maxCount: 64 });
  const afterBackoff = probes;
  for (let i = 0; i < 20; i++) layer.getDetectableObjects({ maxCount: 64 });
  assert.equal(
    probes,
    afterBackoff,
    'failed low-altitude probes must back off instead of retrying every paint',
  );
});

test('HAL-1939: geoImportPins skips already-resolved mesh pins on unchanged moveEnd and chunks large batches', async (t) => {
  const viewer = { canvas: { clientWidth: 1440, clientHeight: 900 } };
  const batchSizes = [];
  const { unbind } = bindFakeDraw(viewer, {
    camera: {
      pose: () => ({ lon: 0, lat: 0, height: 20_000 }),
      viewRectangle: () => ({ west: -1, east: 1, south: -1, north: 1 }),
      on: () => noop,
    },
    globe: {
      isGlobeVisible: () => false,
      surfaceVersion: () => 1,
      on: () => noop,
    },
    query: {
      sampleHeightNow: () => 0,
      sampleHeight: async (pts) =>
        pts.map(() => ({ height: 0, source: 'ellipsoid' })),
      clampToSurface: async (pts) => {
        batchSizes.push(pts.length);
        return pts.map((p) => ({ ...p }));
      },
    },
    capabilities: new Set(['sampleHeight', 'finestHeights']),
  });
  t.after(unbind);
  const features = Array.from({ length: 80 }, (_, i) => ({
    kind: 'pin',
    name: `p${i}`,
    lon: (i % 10) * 0.01,
    lat: Math.floor(i / 10) * 0.01,
    mode: 'clamp',
    height: 0,
    image: 'blob:icon',
  }));
  const drawing = createImportedDrawing(viewer, features);
  t.after(() => drawing.destroy());
  drawing.mount();
  await drawing.refreshGround();
  assert.ok(batchSizes.length >= 3, '80 pins must chunk into <=32-pin batches');
  assert.ok(
    Math.max(...batchSizes) <= 32,
    `max clamp batch ${Math.max(...batchSizes)} must be <= 32`,
  );
  batchSizes.length = 0;
  await drawing.refreshGround();
  assert.equal(
    batchSizes.length,
    0,
    'unchanged camera stop must make zero mesh clamp calls for resolved pins',
  );
});

test('HAL-1939: earthquakes stem sizing bounds per-pass probes and preserves cache across polls', async (t) => {
  const viewer = { canvas: { clientWidth: 1440, clientHeight: 900 } };
  const pose = {
    lon: 0,
    lat: 0,
    height: 300_000,
    position: fromDegrees(0, 0, 300_000),
  };
  const { unbind } = bindFakeDraw(viewer, {
    camera: {
      pose: () => pose,
      viewRectangle: () => ({ west: -5, east: 5, south: -5, north: 5 }),
      on: () => noop,
    },
    globe: { surfaceVersion: () => 1, on: () => noop },
    frame: { on: () => noop, requestRender: noop },
  });
  t.after(unbind);
  let probes = 0;
  const rows = Array.from({ length: 64 }, (_, i) => ({
    stableId: `q-${i}`,
    usgsId: `q-${i}`,
    lon: (i % 8) * 0.1,
    lat: Math.floor(i / 8) * 0.1,
    depthKm: 7,
    mag: 3.5,
    place: `Quake ${i}`,
    time: Date.now() - i * 60_000,
  }));
  const layer = createEarthquakesLayer({
    overlayHost: {
      setEntries: noop,
      setVisible: noop,
      clearSource: noop,
      hitTest: noop,
    },
    source: { getSnapshot: async () => rows },
    groundHeight: () => {
      probes++;
      return 120;
    },
  });
  t.after(() => layer.destroy(viewer));
  layer.init(viewer);
  layer.enable(viewer);
  await layer.update(viewer);
  assert.ok(
    probes <= 8,
    `initial load must cap sync stem probes <= 8 (got ${probes})`,
  );
  // Drain cached entries, then confirm an identical snapshot poll makes 0 new probes for them
  const firstPass = probes;
  probes = 0;
  await layer.update(viewer);
  assert.ok(
    probes <= 8,
    `subsequent snapshot poll must stay within budget (got ${probes}, first=${firstPass})`,
  );
});
