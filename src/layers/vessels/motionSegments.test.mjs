import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { createVesselLayer } from './index.js';
import { bindFakeCesiumScene } from '../../testSupport/fakeCesiumScene.mjs';
import { assertOneShape } from '../../testSupport/detectionShape.mjs';
import { aidSprite, vesselSprite } from '../../data/vesselSprites.js';
import { VESSEL_VIEWS } from '../../data/vesselViews.js';
import { loadFleetModelSet } from '../../data/fleetModels.js';
import { poseAt } from '../../testSupport/cameraPoses.mjs';
import { recordFrameTest, viewFrameOf } from '../../geo/viewFrame.js';
import { fetchPublicFile } from '../../testSupport/fleetGlb.mjs';
import {
  FLEET_TEST_POLICY,
  fleetModelFakes,
} from '../../testSupport/fleetModelFakes.mjs';

// Following the world clock on a renderer that moves icons along motion
// segments on its own clock, each vessel's icon is drawn along its track
// between two fixes, and the layer draws it again only when that runs out.

const noop = () => {};

function setup(
  t,
  { capabilities = new Set(['motionSegments']), fleet, scene = false } = {},
) {
  const originalDocument = globalThis.document;
  globalThis.document = { getElementById: () => null };
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  });
  /** Whether the frame under way is an update frame (renderGovernor.js). */
  const frame = { update: true };
  const layer = createVesselLayer({
    source: { getSnapshot: async () => ({ records: [] }) },
    services: {
      context: {
        clearSelectedEntityContextForLayer: noop,
        registerEntityContext: () => null,
      },
      trails: {
        createTrail: () => ({ setPositions: noop, clear: noop, destroy: noop }),
      },
      labels: { formatKnots: (knots) => `${knots} kt` },
      picking: { unregisterPickOwner: noop },
      overlay: {
        setOverlayEntries: noop,
        setOverlaySourceVisible: noop,
        clearOverlaySource: noop,
      },
      geoid: {},
      ...(fleet ? { fleet } : null),
      sprites: {},
      focus: {
        focusNowMs: () => 0,
        getFocusTarget: () => null,
        focusPassIsNeeded: () => false,
        forgetSpriteFocus: noop,
      },
      worldFocus: {},
      render: {
        holdContinuousRender: noop,
        releaseContinuousRender: noop,
        governorRequestRender: noop,
        isUpdateFrame: () => frame.update,
      },
    },
  });
  const camera = {
    positionWC: { x: 0, y: 0, z: 7_000_000 },
    heading: 0,
    pitch: -1.2,
    roll: 0,
  };
  // `scene`: a frame loop the test raises, over a 1000 px tall canvas.
  const viewer = scene
    ? {
        camera,
        scene: { preRender: new Cesium.Event() },
        canvas: { clientHeight: 1000, height: 1000, clientWidth: 1600 },
      }
    : { camera, scene: {} };
  const { draw } = bindFakeCesiumScene(viewer, { capabilities });
  layer.testing._setVesselStateForTest({ viewer, icons: null });
  layer.testing._setAisRuntimeForTest({
    now: () => 0,
    setTimeout: () => 0,
    clearTimeout: noop,
  });
  const icons = () =>
    [...draw.sets.values()].find(
      (record) => record.kind === 'icons' && !record.disposed,
    );
  return { layer, viewer, icons, draw, frame };
}

const T = 1_000_000;
/** Northbound off Rotterdam, a fix a minute (about 1.1 km apart). */
const row = (fixes) => ({
  mmsi: '111',
  lat: fixes.at(-1).lat,
  lon: fixes.at(-1).lon,
  last_position_epoch: fixes.at(-1).atMs / 1000,
  fixes,
});
const minuteFixes = [
  { atMs: T, lat: 51.93, lon: 4.05 },
  { atMs: T + 60_000, lat: 51.94, lon: 4.05 },
  { atMs: T + 120_000, lat: 51.95, lon: 4.05 },
];

test('following the clock, an icon moves along its fixes on the scene clock and is drawn again only when that runs out', (t) => {
  const { layer, viewer, icons } = setup(t);
  layer.testing._followClockForTest(T + 10_000);
  layer.testing.parts.snapshots.reconcileVessels(viewer, [row(minuteFixes)]);
  layer.testing._runClockPassForTest(T + 10_000);
  const set = icons();
  assert.deepEqual(set.spec.motionClock, { kind: 'scene' });
  let item = set.items.get('111');
  assert.equal(item.motion.kind, 'lerp');
  assert.deepEqual([item.motion.t0, item.motion.t1], [T, T + 60_000]);
  const writes = set.writes;
  // Within the stretch: the renderer moves it, the layer writes nothing.
  for (let atMs = T + 11_000; atMs < T + 60_000; atMs += 1_000)
    layer.testing._runClockPassForTest(atMs);
  assert.equal(set.writes, writes);
  // The stretch runs out: the next one is drawn, once.
  layer.testing._runClockPassForTest(T + 60_000);
  item = set.items.get('111');
  assert.deepEqual([item.motion.t0, item.motion.t1], [T + 60_000, T + 120_000]);
  assert.equal(set.writes, writes + 1);
  // Past the last fix, it holds there for good.
  layer.testing._runClockPassForTest(T + 200_000);
  assert.equal(set.items.get('111').motion.kind, 'hold');
  const held = set.writes;
  layer.testing._runClockPassForTest(T + 900_000);
  assert.equal(set.writes, held);
});

test('a time moved back before the stretch drawn draws the one it is in', (t) => {
  const { layer, viewer, icons } = setup(t);
  layer.testing._followClockForTest(T + 90_000);
  layer.testing.parts.snapshots.reconcileVessels(viewer, [row(minuteFixes)]);
  layer.testing._runClockPassForTest(T + 90_000);
  assert.equal(icons().items.get('111').motion.t0, T + 60_000);
  layer.testing._runClockPassForTest(T + 30_000);
  const item = icons().items.get('111');
  assert.deepEqual([item.motion.t0, item.motion.t1], [T, T + 60_000]);
});

test('a long stretch between fixes is drawn a piece of at most 10 km at a time', (t) => {
  const { layer, viewer, icons } = setup(t);
  // About 55.6 km in an hour: six pieces of ten minutes.
  const fixes = [
    { atMs: T, lat: 51.5, lon: 4.05 },
    { atMs: T + 3_600_000, lat: 52.0, lon: 4.05 },
  ];
  layer.testing._followClockForTest(T + 700_000);
  layer.testing.parts.snapshots.reconcileVessels(viewer, [row(fixes)]);
  layer.testing._runClockPassForTest(T + 700_000);
  const { motion } = icons().items.get('111');
  assert.deepEqual([motion.t0, motion.t1], [T + 600_000, T + 1_200_000]);
});

test('going live, every icon holds again on the live clock', (t) => {
  const { layer, viewer, icons } = setup(t);
  layer.testing._followClockForTest(T + 10_000);
  layer.testing.parts.snapshots.reconcileVessels(viewer, [row(minuteFixes)]);
  layer.testing._runClockPassForTest(T + 10_000);
  assert.equal(icons().items.get('111').motion.kind, 'lerp');
  layer.testing._followClockForTest(null);
  layer.testing.parts.rendering.syncSegments();
  layer.testing.parts.rendering.followPlacements();
  assert.equal(icons().items.get('111').motion.kind, 'hold');
  assert.equal(icons().spec.motionClock.kind, 'live');
});

test('a renderer without motion segments has the layer move each icon, as before', (t) => {
  const { layer, viewer, icons } = setup(t, { capabilities: new Set() });
  layer.testing._followClockForTest(T + 10_000);
  layer.testing.parts.snapshots.reconcileVessels(viewer, [row(minuteFixes)]);
  layer.testing._runClockPassForTest(T + 10_000);
  assert.equal(icons().items.get('111').motion.kind, 'hold');
  assert.equal(icons().spec.motionClock, undefined);
});

test('a vessel shows a minute before its first fix, and hides again when the time moves back before that', (t) => {
  const { layer, viewer, icons } = setup(t);
  layer.testing._followClockForTest(T - 120_000);
  layer.testing.parts.snapshots.reconcileVessels(viewer, [row(minuteFixes)]);
  layer.testing._runClockPassForTest(T - 120_000);
  assert.equal(icons().items.get('111').show, false);
  layer.testing._runClockPassForTest(T - 60_000);
  assert.equal(icons().items.get('111').show, true);
  layer.testing._runClockPassForTest(T - 30_000);
  assert.equal(icons().items.get('111').show, true);
  layer.testing._runClockPassForTest(T - 90_000);
  assert.equal(icons().items.get('111').show, false);
});

test('the detection overlay reads a vessel where it is at the time drawn', (t) => {
  const { layer, viewer } = setup(t);
  layer.testing._followClockForTest(T + 10_000);
  layer.testing.parts.snapshots.reconcileVessels(viewer, [row(minuteFixes)]);
  layer.testing._runClockPassForTest(T + 10_000);
  const record = layer.testing.vesselState.state.records.byId.get('111');
  const visual = layer.testing.parts.rendering.getVisual(record);
  visual.visible = true;
  // Mid-stretch, with no pass reading this vessel since.
  layer.testing._followClockForTest(T + 40_000);
  const [object] = layer.getDetectableObjects();
  assert.equal(object.sourceId, '111');
  assert.ok(Math.abs(visual.drawnLat - (51.93 + 0.01 * (40 / 60))) < 1e-6);
});

test("a vessel's detection object keeps one shape whatever a pass finds", (t) => {
  const { layer, viewer } = setup(t);
  layer.testing._followClockForTest(T + 10_000);
  layer.testing.parts.snapshots.reconcileVessels(viewer, [row(minuteFixes)]);
  layer.testing._runClockPassForTest(T + 10_000);
  const record = layer.testing.vesselState.state.records.byId.get('111');
  layer.testing.parts.rendering.getVisual(record).visible = true;
  const [object] = layer.getDetectableObjects();
  assertOneShape(object, () => {
    // Renamed, a new type and speed, an aircraft searching.
    Object.assign(record, {
      name: 'OTHER',
      type: 'Tanker',
      speed: 12.5,
      sarAircraft: true,
      altitudeM: 300,
    });
    return layer.getDetectableObjects()[0];
  });
});

/** Three vessels a little apart, each on the minute fixes. */
const fleet = () =>
  ['111', '222', '333'].map((mmsi, i) => ({
    ...row(minuteFixes.map((fix) => ({ ...fix, lon: fix.lon + i * 0.01 }))),
    mmsi,
  }));
const latAt = (atMs) => 51.93 + (0.01 * (atMs - T)) / 60_000;

test('positions asked of the layer are where the vessels are drawn at the time drawn', (t) => {
  const { layer, viewer } = setup(t);
  layer.testing._followClockForTest(T + 10_000);
  layer.testing.parts.snapshots.reconcileVessels(viewer, fleet());
  layer.testing._runClockPassForTest(T + 10_000);
  // Mid-stretch, with no pass since.
  layer.testing._followClockForTest(T + 40_000);
  const latOf = (position) =>
    Cesium.Math.toDegrees(
      Cesium.Cartographic.fromCartesian(
        new Cesium.Cartesian3(position.x, position.y, position.z),
      ).latitude,
    );
  const rows = layer.getAllPositions();
  assert.equal(rows.length, 3);
  for (const { id, position } of rows)
    assert.ok(Math.abs(latOf(position) - latAt(T + 40_000)) < 1e-5, id);
  // One vessel asked of by itself is brought there too.
  const record = layer.testing.vesselState.state.records.byId.get('222');
  const visual = layer.testing.parts.rendering.getVisual(record);
  layer.findByQuery('222');
  assert.ok(Math.abs(visual.drawnLat - latAt(T + 40_000)) < 1e-6);
});

test('going live, every icon holds where its segment last drew it', (t) => {
  const { layer, viewer, icons } = setup(t);
  layer.testing._followClockForTest(T + 10_000);
  layer.testing.parts.snapshots.reconcileVessels(viewer, fleet());
  layer.testing._runClockPassForTest(T + 10_000);
  layer.testing._runClockPassForTest(T + 40_000);
  layer.testing._followClockForTest(null);
  layer.testing.parts.rendering.syncSegments();
  layer.testing.parts.rendering.followPlacements();
  for (const id of ['111', '222', '333']) {
    const record = layer.testing.vesselState.state.records.byId.get(id);
    const visual = layer.testing.parts.rendering.getVisual(record);
    assert.ok(Math.abs(visual.drawnLat - latAt(T + 40_000)) < 1e-6, id);
    assert.deepEqual(icons().items.get(id).pos, visual.position);
    assert.equal(icons().items.get(id).motion.kind, 'hold');
  }
});

test('a time on the end of a piece draws the next piece', (t) => {
  const { layer, viewer, icons } = setup(t);
  // About 55.6 km in a little under an hour: six pieces, the first of whose
  // ends rounds into the piece before it.
  const fixes = [
    { atMs: T, lat: 51.5, lon: 4.05 },
    { atMs: T + 3_599_002, lat: 52.0, lon: 4.05 },
  ];
  layer.testing._followClockForTest(T);
  layer.testing.parts.snapshots.reconcileVessels(viewer, [row(fixes)]);
  for (let k = 1; k < 6; k += 1) {
    const atMs = T + (3_599_002 * k) / 6;
    layer.testing._runClockPassForTest(atMs);
    const { motion } = icons().items.get('111');
    assert.ok(motion.t0 <= atMs && atMs < motion.t1, `piece ${k}`);
  }
});

test('going live, a vessel a live update has drawn since stays where that drew it', (t) => {
  const { layer, viewer, icons } = setup(t);
  layer.testing._followClockForTest(T + 10_000);
  layer.testing.parts.snapshots.reconcileVessels(viewer, fleet());
  // A later fix while following: each record keeps the move to it.
  const later = { atMs: T + 180_000, lat: 51.96, lon: 4.05 };
  layer.testing.parts.snapshots.reconcileVessels(
    viewer,
    fleet()
      .map((r) => row([...r.fixes, { ...later, lon: r.lon }]))
      .map((r, i) => ({ ...r, mmsi: ['111', '222', '333'][i] })),
  );
  layer.testing._runClockPassForTest(T + 10_000);
  layer.testing._runClockPassForTest(T + 40_000);
  layer.testing._followClockForTest(null);
  // The live feed lands before the next frame, the ship further north.
  const live = fleet().map((row) => ({ ...row, lat: 52.1 }));
  layer.testing.parts.snapshots.reconcileVessels(viewer, live);
  layer.testing.parts.rendering.syncSegments();
  layer.testing.parts.rendering.followPlacements();
  for (const id of ['111', '222', '333']) {
    const record = layer.testing.vesselState.state.records.byId.get(id);
    const visual = layer.testing.parts.rendering.getVisual(record);
    assert.equal(visual.drawnLat, 52.1, id);
    assert.deepEqual(icons().items.get(id).pos, visual.position);
  }
});

test('on a renderer that draws view sheets a vessel is a view of its hull, an aid still its buoy', (t) => {
  const { layer, viewer, icons, draw } = setup(t, {
    capabilities: new Set(['motionSegments', 'viewSheets']),
    fleet: { resolveAsset: (url) => `/gev${url}` },
  });
  layer.testing.parts.snapshots.reconcileVessels(viewer, [
    { ...row(minuteFixes), type: 'Cargo' },
    { ...row(minuteFixes), mmsi: '222', type: '36' },
    { ...row(minuteFixes), mmsi: '333', type: '50' },
    { ...row(minuteFixes), mmsi: '993672001', type: 'Port Hand Mark' },
  ]);
  // The sheet, once, at the layer's asset URL.
  assert.deepEqual(draw.viewSheets, [
    [
      VESSEL_VIEWS.id,
      {
        ...VESSEL_VIEWS.sheet,
        image: '/gev/sprites/vessel-views.webp',
        halfImage: '/gev/sprites/vessel-views-half.webp',
      },
    ],
  ]);
  const set = icons();
  const cargo = set.items.get('111');
  assert.deepEqual(cargo.image, {
    views: VESSEL_VIEWS.id,
    first: VESSEL_VIEWS.subjects.cargo,
    fallback: vesselSprite('cargo'),
  });
  assert.equal(cargo.rotationMode, 'course', 'a view lies along its course');
  assert.equal(cargo.imageLod, undefined);
  // Lying flat on the water, it is picked by an upright square a little
  // larger than its icon.
  assert.deepEqual(cargo.pickProxy, { size: [24, 24] });
  assert.equal(set.items.get('222').image.first, VESSEL_VIEWS.subjects.sailing);
  // A pilot boat: its own hull from the sheet, a service boat's flat hull.
  assert.deepEqual(set.items.get('333').image, {
    views: VESSEL_VIEWS.id,
    first: VESSEL_VIEWS.subjects.pilot,
    fallback: vesselSprite('tug'),
  });
  const buoy = set.items.get('993672001');
  assert.equal(buoy.image, aidSprite());
  assert.equal(buoy.rotationMode, 'screen');
  assert.equal(buoy.pickProxy, undefined, 'a buoy stands upright');
});

test('without view sheets a vessel keeps its flat hull', (t) => {
  const { layer, viewer, icons, draw } = setup(t);
  layer.testing.parts.snapshots.reconcileVessels(viewer, [
    { ...row(minuteFixes), type: 'Cargo' },
  ]);
  assert.deepEqual(draw.viewSheets, []);
  assert.equal(icons().items.get('111').image, vesselSprite('cargo'));
  assert.deepEqual(icons().items.get('111').pickProxy, { size: [24, 24] });
});

test('vessels ask the page about its pointer once, and follow it when it changes', (t) => {
  const previous = globalThis.window;
  const coarse = { matches: false };
  let asked = 0;
  globalThis.window = {
    ...previous,
    matchMedia: (query) => {
      asked++;
      assert.equal(query, '(pointer: coarse)');
      return coarse;
    },
  };
  t.after(() => {
    globalThis.window = previous;
  });
  const { layer, viewer, icons } = setup(t);
  layer.testing.parts.snapshots.reconcileVessels(viewer, [
    { ...row(minuteFixes), type: 'Cargo' },
    { ...row(minuteFixes), mmsi: '222', type: 'Tanker' },
    { ...row(minuteFixes), mmsi: '333', type: 'Fishing' },
  ]);
  assert.deepEqual(icons().items.get('111').pickProxy, { size: [24, 24] });
  assert.deepEqual(icons().items.get('333').pickProxy, { size: [24, 24] });
  assert.equal(asked, 1, 'one query for every vessel');
  // A finger now: the same query answers, and new icons are picked larger.
  coarse.matches = true;
  layer.testing.parts.snapshots.reconcileVessels(viewer, [
    { ...row(minuteFixes), mmsi: '444', type: 'Cargo' },
  ]);
  assert.deepEqual(icons().items.get('444').pickProxy, { size: [44, 44] });
  assert.equal(asked, 1);
});

test("a vessel's size follows its range on the aircraft icons' range and recedes toward the horizon", (t) => {
  const { layer, viewer, icons } = setup(t);
  layer.testing.parts.snapshots.reconcileVessels(viewer, [
    { ...row(minuteFixes), type: 'Cargo', speed: 20 },
  ]);
  const set = icons();
  assert.deepEqual(
    set.spec.recede,
    { shrinkFromM: 1_000_000, shrinkPower: 0.35, shrinkFloor: 0.75 },
    "the renderer's own recession with gentle orbital height shrink",
  );
  const curve = set.items.get('111').scaleByDistance;
  // Vessels recede to small pips by continental range, below the 10 px
  // airliners, so the globe stays calm (HAL-1199).
  assert.deepEqual([curve.near, curve.far], [1000, 3000000]);
  assert.ok(curve.farValue < curve.nearValue, 'smaller far than near');
});

test('with 3D models off a vessel still grows to its true length, as an aircraft does; an aid keeps its symbol', (t) => {
  const { layer, viewer, icons } = setup(t, {
    capabilities: new Set(['motionSegments', 'viewSheets', 'iconTrueSize']),
    fleet: { resolveAsset: (url) => url },
  });
  layer.testing.parts.snapshots.reconcileVessels(viewer, [
    { ...row(minuteFixes), type: 'Cargo', length: 200 },
    { ...row(minuteFixes), mmsi: '993672001', type: 'Port Hand Mark' },
  ]);
  const cargo = icons().items.get('111');
  // The quad holds the hull's 200 m plus the view's margin.
  assert.ok(cargo.trueSizeM > 200, `trueSizeM ${cargo.trueSizeM}`);
  assert.ok(cargo.trueSizeM < 300, `trueSizeM ${cargo.trueSizeM}`);
  assert.equal(icons().items.get('993672001').trueSizeM ?? 0, 0);
});

test('a vessel with no reported length drawn before the fleet loads takes its true size once it does, 3D models off', async (t) => {
  // The fleet set's load, held until the test lets it go; the layer's own
  // load joins it.
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const info = console.info;
  console.info = () => {};
  t.after(() => (console.info = info));
  const loaded = loadFleetModelSet({
    fetchImpl: async (url) => {
      await gate;
      return fetchPublicFile(url);
    },
  });
  const { layer, viewer, icons } = setup(t, {
    capabilities: new Set(['motionSegments', 'viewSheets', 'iconTrueSize']),
    fleet: {
      policy: FLEET_TEST_POLICY,
      display: () => ({ models3d: false }),
      resolveAsset: (url) => url,
    },
  });
  layer.testing.parts.snapshots.reconcileVessels(viewer, [
    { ...row(minuteFixes), type: 'Cargo' },
  ]);
  assert.equal(icons().items.get('111').trueSizeM ?? 0, 0, 'no length yet');
  release();
  await loaded;
  await new Promise((resolve) => setImmediate(resolve));
  // The cargo model's typical length, drawn with no frame or new fix since.
  assert.ok(icons().items.get('111').trueSizeM > 50);
});

test("an aid's buoy model takes over by its drawn size, not at a fixed range where it is a pixel or two wide", async (t) => {
  const models = await fleetModelFakes();
  const { layer, viewer, draw } = setup(t, {
    capabilities: new Set(['motionSegments', 'viewSheets', 'iconTrueSize']),
    fleet: models.fleet,
    scene: true,
  });
  models.watch(draw);
  const aid = {
    mmsi: '993672155',
    type: 'Safe Water',
    length: 10,
    lat: 51.95,
    lon: 4.05,
    last_position_epoch: T / 1000,
  };
  layer.testing.parts.snapshots.reconcileVessels(viewer, [aid]);
  layer.testing.parts.rendering.installRuntime(viewer);
  // Straight down from `heightM` above the buoy, a few frames for its
  // model to load and be placed.
  const lookFrom = async (heightM) => {
    const eye = Cesium.Cartesian3.fromDegrees(4.05, 51.95, heightM);
    const down = Cesium.Cartesian3.negate(
      Cesium.Cartesian3.normalize(eye, new Cesium.Cartesian3()),
      new Cesium.Cartesian3(),
    );
    viewer.camera.positionWC = eye;
    viewer.camera.positionCartographic = Cesium.Cartographic.fromDegrees(
      4.05,
      51.95,
      heightM,
    );
    viewer.camera.directionWC = down;
    for (let i = 0; i < 3; i++) {
      viewer.scene.preRender.raiseEvent();
      models.load();
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  await lookFrom(1_300);
  assert.equal(models.drawn('993672155').length, 0, 'at 1.3 km: its icon');
  await lookFrom(40);
  assert.equal(models.drawn('993672155').length, 1, 'close: its buoy');
});

test('the vessels do their frame pass on update frames only, while the map draws every frame', async (t) => {
  const models = await fleetModelFakes();
  const { layer, viewer, draw, frame } = setup(t, {
    capabilities: new Set(['motionSegments', 'viewSheets', 'iconTrueSize']),
    fleet: models.fleet,
    scene: true,
  });
  models.watch(draw);
  const aid = {
    mmsi: '993672155',
    type: 'Safe Water',
    length: 10,
    lat: 51.95,
    lon: 4.05,
    last_position_epoch: T / 1000,
  };
  layer.testing.parts.snapshots.reconcileVessels(viewer, [aid]);
  layer.testing.parts.rendering.installRuntime(viewer);
  const eye = Cesium.Cartesian3.fromDegrees(4.05, 51.95, 40);
  viewer.camera.positionWC = eye;
  viewer.camera.positionCartographic = Cesium.Cartographic.fromDegrees(
    4.05,
    51.95,
    40,
  );
  viewer.camera.directionWC = Cesium.Cartesian3.negate(
    Cesium.Cartesian3.normalize(eye, new Cesium.Cartesian3()),
    new Cesium.Cartesian3(),
  );
  const frames = async () => {
    for (let i = 0; i < 3; i++) {
      viewer.scene.preRender.raiseEvent();
      models.load();
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  frame.update = false;
  await frames();
  assert.equal(models.drawn('993672155').length, 0, 'no pass between them');
  frame.update = true;
  await frames();
  assert.equal(models.drawn('993672155').length, 1, 'an update frame');
});

test('deep zoom brackets follow hull length, beam and heading on both query paths', (t) => {
  const { layer, viewer } = setup(t, {
    scene: true,
    capabilities: new Set(['motionSegments', 'viewSheets', 'iconTrueSize']),
  });
  layer.testing.parts.snapshots.reconcileVessels(viewer, [
    {
      mmsi: '111',
      lat: 0,
      lon: 90,
      length: 220,
      beam: 30,
      type: 'Cargo',
      heading: 0,
      course: 90,
    },
  ]);
  const record = layer.testing.vesselState.state.records.byId.get('111');
  const visual = layer.testing.parts.rendering.getVisual(record);
  visual.visible = true;
  const { position } = layer.getDetectableObjects()[0];
  const camera = viewer.camera;
  camera.positionWC = { ...position, y: position.y + 500 };
  camera.directionWC = { x: 0, y: -1, z: 0 };
  camera.upWC = { x: 0, y: 0, z: 1 };
  const mpp = (2 * 500 * Math.tan(Math.PI / 6)) / 1000;
  const halfLength = Math.ceil(220 / (2 * mpp)) + 2;
  const halfBeam = Math.ceil(30 / (2 * mpp)) + 2;
  const north = layer.getDetectableObjects()[0];
  assert.equal(north.bracketHalfWidth, halfBeam);
  assert.equal(north.bracketHalfHeight, halfLength);
  record.heading = 90;
  const east = layer.getDetectableObjectById('111');
  assert.equal(east.bracketHalfWidth, halfLength);
  assert.equal(east.bracketHalfHeight, halfBeam);
  camera.positionWC.y += 100_000;
  const far = layer.getDetectableObjectById('111');
  assert.equal(far.bracketHalfWidth, far.bracketHalfHeight);
  assert.ok(far.bracketHalfWidth >= 5 && far.bracketHalfWidth < halfBeam);
});

test('following the clock, a vessel is in view where it is drawn at the time', (t) => {
  const { layer, viewer } = setup(t);
  layer.testing._followClockForTest(T + 10_000);
  layer.testing.parts.snapshots.reconcileVessels(viewer, [row(minuteFixes)]);
  layer.testing._runClockPassForTest(T + 10_000);
  const record = layer.testing.vesselState.state.records.byId.get('111');
  const analystRow = {
    id: 'PACIFIC STAR',
    vesselId: '111',
    lat: record.lat,
    lon: record.lon,
  };
  // About 700 m of water, north to south.
  const over = (lat) => recordFrameTest(viewFrameOf(poseAt(lat, 4.05, 600)));
  for (const layerId of ['ais-live-vessels', 'vessels'])
    for (const item of [record, analystRow]) {
      assert.equal(over(51.9317)(layerId, item), true);
      assert.equal(over(51.95)(layerId, item), false, 'its last report');
    }
});
