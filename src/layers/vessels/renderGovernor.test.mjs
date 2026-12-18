import test from 'node:test';
import assert from 'node:assert/strict';
import { createVesselLayer } from './index.js';
import { VISIBILITY_UPDATE_MS } from './policy.js';
import { bindFakeCesiumScene } from '../../testSupport/fakeCesiumScene.mjs';
import { layerPlacement } from '../../data/placementProvider.js';
import * as Cesium from 'cesium';
import { PACE_MIN_HZ, PACE_WORK_MAX_HZ } from '../../renderPace.js';
import { createIconBook } from '../../render/motion/iconBook.js';

// The layer must let the scene idle: it asks for frames for forced passes,
// for vessels that move, and one trailing frame after the camera stops, and
// never schedules a frame from a pass nothing caused.

const noop = () => {};

function setup({
  focusPassIsNeeded = () => false,
  placement = null,
  render = {},
} = {}) {
  let clock = 10_000;
  const requests = [];
  const holds = new Set();
  const timers = new Map();
  let nextTimer = 1;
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
      labels: {},
      picking: { unregisterPickOwner: noop },
      overlay: {
        setOverlayEntries: noop,
        setOverlaySourceVisible: noop,
        clearOverlaySource: noop,
      },
      geoid: {},
      sprites: {},
      focus: {
        focusNowMs: () => clock,
        getFocusTarget: () => null,
        focusPassIsNeeded,
        forgetSpriteFocus: noop,
      },
      worldFocus: {},
      render: {
        holdContinuousRender: (id) => holds.add(id),
        releaseContinuousRender: (id) => holds.delete(id),
        governorRequestRender: (reason) => requests.push(reason),
        ...render,
      },
      ...(placement ? { placement: layerPlacement(placement, 'vessels') } : {}),
    },
  });
  const camera = {
    positionWC: { x: 0, y: 0, z: 7_000_000 },
    heading: 0,
    pitch: -1.2,
    roll: 0,
  };
  const viewer = { camera, scene: {} };
  bindFakeCesiumScene(viewer);
  layer.testing._setVesselStateForTest({ viewer });
  layer.testing._setAisRuntimeForTest({
    now: () => clock,
    setTimeout(fn, ms) {
      const id = nextTimer++;
      timers.set(id, { fn, at: clock + ms });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
  });
  const advance = (ms) => {
    clock += ms;
    for (const [id, timer] of [...timers]) {
      if (timer.at > clock) continue;
      timers.delete(id);
      timer.fn();
    }
  };
  const frame = () => layer.testing.parts.rendering.updateVisibility();
  return {
    layer,
    camera,
    requests,
    holds,
    timers,
    advance,
    frame,
    now: () => clock,
  };
}

test('a parked camera schedules no frames after the cadence pass', () => {
  const { requests, holds, timers, advance, frame } = setup();
  frame();
  for (let i = 0; i < 20; i += 1) {
    advance(100);
    frame();
  }
  assert.deepEqual(requests, []);
  assert.equal(timers.size, 0);
  assert.equal(holds.has('ais-vessels'), false);
});

test('a camera that stops inside the cadence gets exactly one trailing frame', () => {
  const { layer, camera, requests, timers, advance, frame } = setup();
  frame();
  advance(100);
  camera.heading = 0.5;
  frame();
  advance(100);
  frame();
  assert.equal(timers.size, 1, 'one trailing frame, not one per skipped pass');
  assert.equal(
    layer.testing.vesselState.state.trailingVisibilityTimer !== null,
    true,
  );

  advance(VISIBILITY_UPDATE_MS);
  assert.deepEqual(requests, ['ais-vessels-visibility']);
  // The trailing frame runs the regular pass on the pose the camera stopped
  // on. Its own frames must not schedule another one.
  frame();
  for (let i = 0; i < 20; i += 1) {
    advance(100);
    frame();
  }
  assert.deepEqual(requests, ['ais-vessels-visibility']);
  assert.equal(timers.size, 0);
});

test('following the clock, a time moved inside the cadence gets one trailing frame', () => {
  const { layer, requests, timers, advance, frame } = setup();
  layer.testing._followClockForTest(1_000_000);
  frame();
  advance(100);
  // A seek while paused: the camera is still, the time drawn is not.
  layer.testing._followClockForTest(940_000);
  frame();
  assert.equal(timers.size, 1);
  advance(VISIBILITY_UPDATE_MS);
  assert.deepEqual(requests, ['ais-vessels-visibility']);
  frame();
  for (let i = 0; i < 20; i += 1) {
    advance(100);
    frame();
  }
  assert.deepEqual(requests, ['ais-vessels-visibility']);
  assert.equal(timers.size, 0);
});

test('a forced pass requests its own frame', () => {
  const { layer, requests } = setup();
  layer.testing.parts.rendering.updateVisibility(true);
  assert.deepEqual(requests, ['ais-vessels-update']);
});

test('destroy cancels a pending trailing frame', (t) => {
  const originalDocument = globalThis.document;
  globalThis.document = { getElementById: () => null };
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  });
  const { layer, camera, requests, timers, advance, frame } = setup();
  frame();
  advance(100);
  camera.heading = 0.5;
  frame();
  assert.equal(timers.size, 1);
  layer.destroy();
  assert.equal(timers.size, 0);
  advance(VISIBILITY_UPDATE_MS);
  assert.deepEqual(requests, []);
});

test('frames inside the cadence with a trailing frame waiting read no camera pose', () => {
  const { camera, timers, advance, frame } = setup();
  let reads = 0;
  const position = camera.positionWC;
  Object.defineProperty(camera, 'positionWC', {
    get: () => (reads++, position),
  });
  frame();
  assert.ok(reads > 0, 'the cadence pass reads it');
  advance(100);
  camera.heading = 0.5;
  reads = 0;
  frame();
  assert.ok(reads > 0, 'a skipped frame reads it to see the camera moved');
  assert.equal(timers.size, 1);
  reads = 0;
  for (let i = 0; i < 5; i += 1) {
    advance(100);
    frame();
  }
  assert.equal(reads, 0, 'the trailing frame already waits');
});

test('a focus pass reads the camera pose even with a trailing frame waiting', () => {
  let focusing = false;
  const { camera, timers, advance, frame } = setup({
    focusPassIsNeeded: () => focusing,
  });
  let reads = 0;
  const position = camera.positionWC;
  Object.defineProperty(camera, 'positionWC', {
    get: () => (reads++, position),
  });
  frame();
  advance(100);
  camera.heading = 0.5;
  frame();
  assert.equal(timers.size, 1);
  focusing = true;
  reads = 0;
  advance(100);
  frame();
  assert.ok(reads > 0, 'the focus pass needs the eye');
});

test('a focus whose emphasis was still changing when it cleared lets its hold go', () => {
  const { layer, holds, advance, frame } = setup({
    focusPassIsNeeded: () => false,
  });
  // The last focus pass saw an emphasis still changing (its first sample,
  // nothing dimmed yet) and held; then the focus cleared.
  layer.testing.vesselState.state.feed.enabled = true;
  layer.testing.vesselState.state.focusTransitioning = true;
  holds.add('ais-vessels');
  advance(1_000);
  frame();
  assert.equal(holds.has('ais-vessels'), false);
  assert.equal(layer.testing.vesselState.state.focusTransitioning, false);
});

test('a placement that places nothing asks for no frames; one that places a drawn vessel moves it in place', (t) => {
  let mono = 0;
  t.mock.method(performance, 'now', () => mono);
  const originalDocument = globalThis.document;
  globalThis.document = { getElementById: () => null };
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  });
  let spot = null;
  const { layer, camera, requests, timers, advance } = setup({
    placement: { layer: () => ({ place: () => spot }) },
  });
  const record = { mmsi: '111', lat: 51.93, lon: 4.05 };
  const viewer = { camera, scene: {} };
  bindFakeCesiumScene(viewer);
  layer.testing._setVesselStateForTest({ viewer, records: [record] });
  const visual = layer.testing.parts.rendering.prepareRecordVisual(record);
  // Drawn: on the camera's side of the horizon.
  visual.visible = true;
  const position = visual.position;
  const before = { ...position };

  // Nothing placed: no frame is asked for, and the vessel stays put.
  for (let i = 0; i < 8; i += 1) {
    mono += 250;
    layer.testing.parts.rendering.followPlacements();
    advance(250);
  }
  assert.equal(timers.size, 0);
  assert.deepEqual(requests, []);
  assert.deepEqual({ ...visual.position }, before);

  // Placed: moved in place, no new positions, and a frame asked for.
  spot = { lat: 51.94, lon: 4.05 };
  mono += 250;
  layer.testing.parts.rendering.followPlacements();
  assert.equal(visual.position, position, 'written in place');
  assert.notDeepEqual({ ...visual.position }, before);
  assert.equal(timers.size, 1);
  advance(1_000);
  assert.deepEqual(requests, ['ais-vessels-placement']);

  // Turning the layer off drops the pending frame.
  mono += 250;
  layer.testing.parts.rendering.followPlacements();
  assert.equal(timers.size, 1);
  layer.destroy();
  assert.equal(timers.size, 0);
  advance(1_000);
  assert.deepEqual(requests, ['ais-vessels-placement']);
});

test('a vessel moving visibly asks for its next frame as soon as it moves half a pixel, at most 30 a second; a slow one three times a second', (t) => {
  let mono = 0;
  t.mock.method(performance, 'now', () => mono);
  const originalDocument = globalThis.document;
  globalThis.document = { getElementById: () => null };
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  });
  let spot = { lat: 51.93, lon: 4.05 };
  const { layer, camera, timers, advance, now } = setup({
    placement: { layer: () => ({ place: () => spot }) },
  });
  // 20 km above the vessel, in a 1,000 px tall view about 57° tall.
  camera.positionWC = Cesium.Cartesian3.fromDegrees(4.05, 51.93, 20_000);
  camera.frustum = { fovy: 1 };
  const record = { mmsi: '111', lat: 51.93, lon: 4.05 };
  // Drawn: on the camera's side of the horizon.
  const drawnVisual = (viewer) => {
    bindFakeCesiumScene(viewer);
    layer.testing._setVesselStateForTest({ viewer, records: [record] });
    layer.testing.parts.rendering.prepareRecordVisual(record).visible = true;
  };
  drawnVisual({ camera, scene: {}, canvas: { clientHeight: 1000 } });
  // How long after a pass the next frame is asked for, once the vessel moved
  // `dLat` in the 40 ms since the pass before (passes come at most 30 a
  // second, so a frame 16 ms on would not move it).
  const waitAfterStep = (dLat) => {
    layer.testing.parts.rendering.followPlacements();
    advance(1_000); // whatever frame that asked for comes and goes
    assert.equal(timers.size, 0);
    mono += 40;
    spot = { lat: spot.lat + dLat, lon: spot.lon };
    layer.testing.parts.rendering.followPlacements();
    assert.equal(timers.size, 1);
    const [timer] = [...timers.values()];
    return timer.at - now();
  };
  // About 11 m in a pass, 20 km away: over half a pixel, so the next frame
  // is asked for within the pass's own span.
  assert.ok(waitAfterStep(0.0001) <= 40);
  // About 1 cm in a frame: half a pixel takes seconds, so at the floor.
  assert.ok(Math.abs(waitAfterStep(0.0000001) - 1000 / PACE_MIN_HZ) < 1e-6);
  // A 2D view 40 km across in 1,000 px: 11 m is over a quarter pixel, so the
  // next frame comes within two frames.
  camera.frustum = new Cesium.OrthographicOffCenterFrustum({
    left: -20_000,
    right: 20_000,
    bottom: -20_000,
    top: 20_000,
    near: 1,
    far: 1e8,
  });
  camera.viewMatrix = Cesium.Matrix4.IDENTITY;
  drawnVisual({ camera, scene: {}, canvas: { clientWidth: 1000 } });
  assert.ok(waitAfterStep(0.0001) <= 80);
  // A frame sooner than a thirtieth of a second after a pass moves nothing,
  // whatever the Frame rate: the next pass is asked for when one may come.
  mono += 100;
  spot = { lat: spot.lat + 0.001, lon: spot.lon };
  layer.testing.parts.rendering.followPlacements();
  advance(1_000);
  const drawn = layer.testing.parts.rendering.getVisual(record).drawnLat;
  mono += 16;
  spot = { lat: spot.lat + 0.001, lon: spot.lon };
  layer.testing.parts.rendering.followPlacements();
  assert.equal(layer.testing.parts.rendering.getVisual(record).drawnLat, drawn);
  const [held] = [...timers.values()];
  assert.ok(Math.abs(held.at - now() - (1000 / PACE_WORK_MAX_HZ - 16)) < 1e-6);
});

test('following the clock moves drawn vessels in place each world time, prepares missing ones and leaves hidden ones be', (t) => {
  let mono = 0;
  t.mock.method(performance, 'now', () => mono);
  const originalDocument = globalThis.document;
  globalThis.document = { getElementById: () => null };
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  });
  const { layer, camera, timers, advance } = setup();
  camera.positionWC = Cesium.Cartesian3.fromDegrees(4.05, 51.93, 20_000);
  camera.frustum = { fovy: 1 };
  const motion = {
    fromLat: 51.93,
    fromLon: 4.05,
    fromMs: 0,
    toLat: 51.94,
    toLon: 4.05,
    toMs: 60_000,
  };
  const vessel = (mmsi) => ({
    mmsi,
    lat: 51.94,
    lon: 4.05,
    motion: { ...motion },
  });
  const drawn = vessel('111');
  const hidden = vessel('222');
  const owned = vessel('333');
  const missing = vessel('444');
  const viewer = { camera, scene: {}, canvas: { clientHeight: 1000 } };
  bindFakeCesiumScene(viewer);
  layer.testing._setVesselStateForTest({
    viewer,
    records: [drawn, hidden, owned, missing],
  });
  const visuals = [drawn, hidden, owned].map((record) =>
    layer.testing.parts.rendering.prepareRecordVisual(record),
  );
  // Drawn as an icon (on the camera's side of the horizon), hidden, and
  // drawn by its model.
  visuals[0].visible = true;
  visuals[1].visible = false;
  visuals[2].visible = false;
  visuals[2].modelOwnsVisual = true;
  const before = visuals.map((visual) => ({ ...visual.position }));
  const positions = visuals.map((visual) => visual.position);

  // The first pass moves hidden vessels too.
  layer.testing._runClockPassForTest(10_000);
  mono += 16;
  layer.testing._runClockPassForTest(20_000);
  assert.equal(visuals[0].position, positions[0], 'written in place');
  assert.notDeepEqual({ ...visuals[0].position }, before[0]);
  assert.notDeepEqual({ ...visuals[2].position }, before[2], 'model moves');
  const hiddenAt = { ...visuals[1].position };
  assert.ok(
    layer.testing.parts.rendering.getVisual(missing).position,
    'a missing visual is prepared',
  );
  assert.equal(timers.size, 1, 'moving vessels ask for a frame');

  // Hidden vessels move a share each pass, each within HIDDEN_FOLLOW_MS.
  mono += 250;
  layer.testing._runClockPassForTest(40_000);
  assert.notDeepEqual({ ...visuals[1].position }, hiddenAt);

  // The same world time again moves nothing and asks for no frame.
  advance(1_000);
  assert.equal(timers.size, 0);
  const still = { ...visuals[0].position };
  mono += 16;
  layer.testing._runClockPassForTest(40_000);
  assert.deepEqual({ ...visuals[0].position }, still);
  assert.equal(timers.size, 0);

  // Scrubbed back, a vessel moves back.
  mono += 16;
  layer.testing._runClockPassForTest(20_000);
  assert.notDeepEqual({ ...visuals[0].position }, still);

  // Each vessel moves once per world time: new fixes at the same world time
  // are drawn when the snapshot that brings them prepares the visual.
  const backAt = { ...visuals[0].position };
  drawn.motion = { ...motion, toLat: 52 };
  mono += 16;
  layer.testing._runClockPassForTest(20_000);
  assert.deepEqual({ ...visuals[0].position }, backAt);

  // Past the newest fix, vessels hold still and ask for nothing.
  mono += 16;
  layer.testing._runClockPassForTest(70_000);
  advance(1_000);
  mono += 16;
  layer.testing._runClockPassForTest(80_000);
  assert.equal(timers.size, 0);
});

test('following the clock, a vessel draws no icon before it was there, and draws it once the time comes', (t) => {
  const originalDocument = globalThis.document;
  globalThis.document = { getElementById: () => null };
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  });
  const { layer, camera } = setup();
  const viewer = { camera, scene: {} };
  const { draw } = bindFakeCesiumScene(viewer);
  layer.testing._setVesselStateForTest({ viewer, icons: null });
  const first = 1_000_000;
  layer.testing._followClockForTest(first - 10 * 60_000);
  layer.testing.parts.snapshots.reconcileVessels(viewer, [
    {
      mmsi: '111',
      lat: 51.93,
      lon: 4.05,
      last_position_epoch: first / 1000,
      fixes: [
        { atMs: first, lat: 51.93, lon: 4.05 },
        { atMs: first + 60_000, lat: 51.94, lon: 4.05 },
      ],
    },
  ]);
  const shown = () => {
    const [set] = [...draw.sets.values()].filter(
      (record) => record.kind === 'icons',
    );
    return set.items.get('111').show;
  };
  layer.testing.parts.rendering.updateVisibility(true);
  assert.equal(shown(), false, 'ten minutes before its first fix');
  layer.testing._followClockForTest(first - 30_000);
  layer.testing.parts.rendering.updateVisibility(true);
  assert.equal(shown(), true, 'half a minute before it: reaching it');
  // A scrub past the snapshots loaded: held at its first fix, not hidden,
  // until the snapshot for the time lands.
  layer.testing._followClockForTest(first - 10 * 60_000, false);
  layer.testing.parts.rendering.updateVisibility(true);
  assert.equal(shown(), true, 'held while the time is past what is loaded');
});

/** Motion north along a meridian off Rotterdam, `toMs` after the epoch. */
const northbound = (toLat, toMs) => ({
  fromLat: 51.93,
  fromLon: 4.05,
  fromMs: 0,
  toLat,
  toLon: 4.05,
  toMs,
});

/** Put the double camera `heightM` above `lon`/`lat`, as Cesium's camera
 * reports its position in both forms. */
function placeCamera(camera, lon, lat, heightM) {
  camera.positionWC = Cesium.Cartesian3.fromDegrees(lon, lat, heightM);
  camera.positionCartographic = Cesium.Cartographic.fromDegrees(
    lon,
    lat,
    heightM,
  );
}

test('while the camera turns, live placement passes run at most PACE_WORK_MAX_HZ times a second, whatever the Frame rate', (t) => {
  // 600 frames 8.5 ms apart (an unlimited Frame rate), the camera turning
  // at a globe view and the vessel moving on every frame: the passes are
  // counted, on the test's own clock.
  let mono = 0;
  t.mock.method(performance, 'now', () => mono);
  const originalDocument = globalThis.document;
  globalThis.document = { getElementById: () => null };
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  });
  let spot = { lat: 51.93, lon: 4.05 };
  let passes = 0;
  const { layer, camera, advance } = setup({
    placement: {
      layer: () => ({
        place: () => {
          passes++;
          return spot;
        },
      }),
    },
    // An unlimited Frame rate offered, so a wait read from it would show.
    render: { frameRateCap: () => 0, isUpdateFrame: () => true },
  });
  camera.frustum = { fovy: 1 };
  const record = { mmsi: '111', lat: 51.93, lon: 4.05 };
  layer.testing._setVesselStateForTest({
    viewer: { camera, scene: {}, canvas: { clientHeight: 1000 } },
    records: [record],
  });
  layer.testing.parts.rendering.prepareRecordVisual(record).visible = true;
  const FRAME_MS = 8.5;
  const FRAMES = 600;
  for (let i = 0; i < FRAMES; i++) {
    placeCamera(camera, 4.05 + i * 0.25, 30, 23_000_000);
    spot = { lat: spot.lat + 0.001, lon: spot.lon };
    mono += FRAME_MS;
    advance(FRAME_MS);
    layer.testing.parts.rendering.followPlacements();
  }
  const most = Math.ceil((FRAMES * FRAME_MS * PACE_WORK_MAX_HZ) / 1000) + 1;
  assert.ok(passes <= most, `${passes} passes in ${FRAMES} frames`);
  assert.ok(passes >= most / 2, `${passes} passes: the vessel still moves`);
});

/** Stand in a page with no overlay host element, for the label pass. */
function noOverlayDocument(t) {
  const originalDocument = globalThis.document;
  globalThis.document = { getElementById: () => null };
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  });
}

test('following the clock, drawn vessels move again once the fastest would have moved half a pixel, a second has gone by or the camera changed height', (t) => {
  let mono = 0;
  t.mock.method(performance, 'now', () => mono);
  noOverlayDocument(t);
  const { layer, camera } = setup();
  // 20 km above, in a 1,000 px tall view about 57° tall: half a pixel is
  // about 11 m. The vessel makes about 1.9 m a second of world time.
  placeCamera(camera, 4.05, 51.93, 20_000);
  camera.frustum = { fovy: 1 };
  const record = {
    mmsi: '111',
    lat: 51.93,
    lon: 4.05,
    motion: northbound(51.94, 600_000),
  };
  const viewer = { camera, scene: {}, canvas: { clientHeight: 1000 } };
  bindFakeCesiumScene(viewer);
  layer.testing._setVesselStateForTest({ viewer, records: [record] });
  const visual = layer.testing.parts.rendering.prepareRecordVisual(record);
  // Drawn: on the camera's side of the horizon.
  visual.visible = true;
  const at = () => ({ ...visual.position });
  const pass = (atMs, wallMs = 16) => {
    mono += wallMs;
    layer.testing._runClockPassForTest(atMs);
  };
  // Two passes a world second apart measure how fast it moves on screen.
  pass(10_000);
  pass(11_000);
  let drawn = at();
  // A few metres more stay under half a pixel: it is left where it is.
  pass(12_000);
  pass(14_000);
  assert.deepEqual(at(), drawn);
  // About 13 m on from where it was drawn: it moves.
  pass(18_000);
  assert.notDeepEqual(at(), drawn);
  drawn = at();
  // Under half a pixel, but a second later: it moves.
  pass(19_000, 1_000);
  assert.notDeepEqual(at(), drawn);
  drawn = at();
  pass(20_000);
  assert.deepEqual(at(), drawn);
  // Under half a pixel, but the camera came down by half: it moves.
  placeCamera(camera, 4.05, 51.93, 10_000);
  pass(21_000);
  assert.notDeepEqual(at(), drawn);
  // Scrubbed well back, it moves back at once.
  drawn = at();
  pass(1_000);
  assert.notDeepEqual(at(), drawn);
});

test('a vessel is drawn lifted above the sea surface, its waterline on it, as Cesium places them', () => {
  const { layer, camera } = setup();
  const record = { mmsi: '111', lat: 51.93, lon: 4.05 };
  const viewer = { camera, scene: {} };
  bindFakeCesiumScene(viewer);
  layer.testing._setVesselStateForTest({ viewer, records: [record] });
  const visual = layer.testing.parts.rendering.prepareRecordVisual(record);
  const heightOf = (position) =>
    Cesium.Ellipsoid.WGS84.cartesianToCartographic(
      new Cesium.Cartesian3(position.x, position.y, position.z),
    ).height;
  const close = (actual, expected) =>
    assert.ok(
      Cesium.Cartesian3.distance(
        new Cesium.Cartesian3(actual.x, actual.y, actual.z),
        expected,
      ) < 1e-6,
      `${JSON.stringify(actual)} is not ${expected}`,
    );
  close(
    visual.position,
    Cesium.Cartesian3.fromDegrees(4.05, 51.93, heightOf(visual.position)),
  );
  close(
    visual.waterline,
    Cesium.Cartesian3.fromDegrees(4.05, 51.93, heightOf(visual.waterline)),
  );
  assert.ok(heightOf(visual.position) > heightOf(visual.waterline));
});

test('following the clock, a pass moves hidden vessels in proportion to the wall time since the last, so all move within HIDDEN_FOLLOW_MS', (t) => {
  let mono = 0;
  t.mock.method(performance, 'now', () => mono);
  noOverlayDocument(t);
  const { layer, camera } = setup();
  const records = Array.from({ length: 100 }, (_, i) => ({
    mmsi: String(i),
    lat: 51.93,
    lon: 4.05,
    motion: northbound(51.94, 600_000),
  }));
  const viewer = { camera, scene: {}, canvas: { clientHeight: 1000 } };
  bindFakeCesiumScene(viewer);
  layer.testing._setVesselStateForTest({ viewer, records });
  const visuals = records.map((record) =>
    layer.testing.parts.rendering.prepareRecordVisual(record),
  );
  // Hidden: past the horizon.
  for (const visual of visuals) visual.visible = false;
  layer.testing._runClockPassForTest(10_000);
  const moved = (atMs) => visuals.filter((v) => v.followedAtMs === atMs).length;
  assert.equal(moved(10_000), 100, 'the first pass moves them all');
  mono += 25;
  layer.testing._runClockPassForTest(20_000);
  assert.equal(moved(20_000), 10, 'a tenth of HIDDEN_FOLLOW_MS, a tenth');
  for (let i = 0; i < 9; i += 1) {
    mono += 25;
    layer.testing._runClockPassForTest(20_000);
  }
  assert.equal(moved(20_000), 100, 'all within HIDDEN_FOLLOW_MS');
});

test('following the clock, the step gate measures each vessel from when it was drawn, and reopens for a pan, a zoom or a pause', (t) => {
  let mono = 0;
  t.mock.method(performance, 'now', () => mono);
  noOverlayDocument(t);
  const { layer, camera } = setup();
  placeCamera(camera, 4.05, 51.93, 20_000);
  camera.frustum = { fovy: 1 };
  const record = {
    mmsi: '111',
    lat: 51.93,
    lon: 4.05,
    motion: northbound(51.94, 600_000),
  };
  const viewer = { camera, scene: {}, canvas: { clientHeight: 1000 } };
  bindFakeCesiumScene(viewer);
  layer.testing._setVesselStateForTest({ viewer, records: [record] });
  const visual = layer.testing.parts.rendering.prepareRecordVisual(record);
  visual.visible = true;
  const at = () => ({ ...visual.position });
  const pass = (atMs) => {
    mono += 16;
    layer.testing._runClockPassForTest(atMs);
  };
  // About 0.08 px a world second: measured over a second.
  pass(10_000);
  pass(11_000);
  pass(13_000);
  // A snapshot draws it afresh just before the next pass: the pass after
  // it measures the move over that short time, not since 11 s.
  layer.testing._followClockForTest(17_900);
  layer.testing.parts.rendering.prepareRecordVisual(record);
  pass(18_000);
  let drawn = at();
  pass(19_000);
  assert.deepEqual(at(), drawn, 'the speed it measured is still its own');
  pass(24_500);
  assert.notDeepEqual(at(), drawn, 'and it moves once half a pixel is up');

  // Panned sideways by more than a tenth of the camera's height: it moves.
  drawn = at();
  pass(25_000);
  assert.deepEqual(at(), drawn);
  placeCamera(camera, 4.1, 51.93, 20_000);
  pass(25_500);
  assert.notDeepEqual(at(), drawn);

  // Zoomed in by narrowing the view: it moves.
  drawn = at();
  pass(26_000);
  assert.deepEqual(at(), drawn);
  camera.frustum = { fovy: 0.5 };
  pass(26_500);
  assert.notDeepEqual(at(), drawn);

  // Paused just after a pass that left it short: the next frame at the same
  // time draws it where it is.
  drawn = at();
  pass(27_000);
  assert.deepEqual(at(), drawn);
  pass(27_000);
  assert.notDeepEqual(at(), drawn);
  const where = at();
  pass(27_000);
  assert.deepEqual(at(), where, 'then holds');
});

test('following the clock, a vessel the visibility pass shows before the clock passes moved it is drawn at the time', (t) => {
  let mono = 0;
  t.mock.method(performance, 'now', () => mono);
  noOverlayDocument(t);
  const { layer, camera } = setup();
  placeCamera(camera, 4.05, 51.93, 20_000);
  camera.frustum = { fovy: 1 };
  const vessel = (mmsi) => ({
    mmsi,
    lat: 51.93,
    lon: 4.05,
    motion: northbound(52.93, 3_600_000),
  });
  const records = Array.from({ length: 40 }, (_, i) => vessel(String(i)));
  const last = records.at(-1);
  const viewer = { camera, scene: {}, canvas: { clientHeight: 1000 } };
  const { query } = bindFakeCesiumScene(viewer);
  // Every label off screen: the labels are not placed.
  query.projectMany = (_world, screen) => screen.fill(Number.NaN);
  layer.testing._setVesselStateForTest({ viewer, records });
  layer.testing._followClockForTest(0);
  const visual = layer.testing.parts.rendering.prepareRecordVisual(last);
  for (const record of records.slice(0, -1))
    layer.testing.parts.rendering.prepareRecordVisual(record);
  // Hidden until the visibility pass finds them in view.
  for (const record of records)
    layer.testing.parts.rendering.getVisual(record).visible = false;
  layer.testing._runClockPassForTest(10_000);
  // Paused, a seek far on: the next frame moves only a share of the hidden
  // vessels, not the last.
  mono += 16;
  layer.testing._runClockPassForTest(11_000);
  mono += 16;
  layer.testing._runClockPassForTest(1_800_000);
  assert.notEqual(visual.followedAtMs, 1_800_000);
  layer.testing.parts.rendering.updateVisibility(true);
  assert.equal(visual.visible, true);
  const { latitude } = Cesium.Ellipsoid.WGS84.cartesianToCartographic(
    new Cesium.Cartesian3(
      visual.position.x,
      visual.position.y,
      visual.position.z,
    ),
  );
  assert.ok(Math.abs(Cesium.Math.toDegrees(latitude) - 52.43) < 1e-6);
});

test('a placement pass writes the vessels it moved to the set at once, not one a vessel', (t) => {
  let mono = 0;
  t.mock.method(performance, 'now', () => mono);
  const originalDocument = globalThis.document;
  globalThis.document = { getElementById: () => null };
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  });
  const spots = new Map([
    ['111', { lat: 51.93, lon: 4.05 }],
    ['222', { lat: 51.94, lon: 4.06 }],
  ]);
  const { layer, camera } = setup({
    placement: { layer: () => ({ place: (id) => spots.get(id) }) },
  });
  camera.positionWC = Cesium.Cartesian3.fromDegrees(4.05, 51.93, 20_000);
  camera.frustum = { fovy: 1 };
  const writes = [];
  const icons = createIconBook({
    id: 'vessels',
    upsert: (list) => writes.push(list.map((item) => item.id)),
    remove: noop,
  });
  const records = [
    { mmsi: '111', lat: 51.93, lon: 4.05 },
    { mmsi: '222', lat: 51.94, lon: 4.06 },
  ];
  const viewer = { camera, scene: {}, canvas: { clientHeight: 1000 } };
  bindFakeCesiumScene(viewer);
  layer.testing._setVesselStateForTest({ viewer, records, icons });
  for (const record of records) {
    const visual = layer.testing.parts.rendering.prepareRecordVisual(record);
    visual.visible = true;
    // Drawn already, as the layer draws a vessel it was sent.
    icons.put({ id: visual.iconId }, { expiresAt: null });
  }
  layer.testing.parts.rendering.followPlacements();
  mono += 100;
  for (const [id, spot] of spots)
    spots.set(id, { lat: spot.lat + 0.001, lon: spot.lon });
  writes.length = 0;
  layer.testing.parts.rendering.followPlacements();
  assert.deepEqual(writes, [['111', '222']]);
});

test('a coalesced idle placement tick moves the vessel even when aligned slightly before PLACEMENT_FRAME_MS', (t) => {
  let mono = 10_040;
  t.mock.method(performance, 'now', () => mono);
  const originalDocument = globalThis.document;
  globalThis.document = { getElementById: () => null };
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  });
  let spot = { lat: 51.93, lon: 4.05 };
  const { layer, camera, requests, timers, advance } = setup({
    placement: { layer: () => ({ place: () => spot }) },
  });
  camera.positionWC = Cesium.Cartesian3.fromDegrees(4.05, 51.93, 200_000);
  camera.frustum = { fovy: 1 };
  const record = { mmsi: '111', lat: 51.93, lon: 4.05 };
  const viewer = { camera, scene: {}, canvas: { clientHeight: 1000 } };
  bindFakeCesiumScene(viewer);
  layer.testing._setVesselStateForTest({ viewer, records: [record] });
  const visual = layer.testing.parts.rendering.prepareRecordVisual(record);
  visual.visible = true;
  const at = () => ({ ...visual.position });

  // First two passes establish a slow on-screen speed so askFrameIn schedules a 3 Hz coalesced tick.
  layer.testing.parts.rendering.followPlacements();
  mono += 350;
  spot = { lat: 51.9301, lon: 4.05 };
  layer.testing.parts.rendering.followPlacements();
  assert.equal(timers.size, 1, 'slow vessel scheduled a coalesced timer');
  const drawn = at();

  // Advance to the coalesced timer fire (which lands slightly under 333.3 ms after the prior pass).
  const [[, timer]] = [...timers];
  const waitMs = Math.max(1, Math.ceil(timer.at - 10_000));
  requests.length = 0;
  advance(waitMs);
  assert.deepEqual(requests, ['ais-vessels-placement']);

  // The woken frame arrives at < PLACEMENT_FRAME_MS after the prior pass; it must move immediately
  // rather than skipping underClockStep() and requesting a duplicate frame.
  mono += 300;
  spot = { lat: 51.9302, lon: 4.05 };
  layer.testing.parts.rendering.followPlacements();
  assert.notDeepEqual(
    at(),
    drawn,
    'coalesced wake moved the vessel on its scheduled frame',
  );
});

test('intervening frames within PLACEMENT_MIN_WAIT_MS or underClockStep do not replace a pending coalesced timer, and followPlacements writes with requestRender: false', (t) => {
  let mono = 10_000;
  t.mock.method(performance, 'now', () => mono);
  const originalDocument = globalThis.document;
  globalThis.document = { getElementById: () => null };
  t.after(() => {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  });
  let spot = { lat: 51.93, lon: 4.05 };
  const { layer, camera, requests, timers, advance } = setup({
    placement: { layer: () => ({ place: () => spot }) },
  });
  camera.positionWC = Cesium.Cartesian3.fromDegrees(4.05, 51.93, 23_000_000);
  camera.frustum = { fovy: 1 };
  const upsertOptions = [];
  const icons = createIconBook({
    id: 'vessels',
    upsert: (_list, options) => upsertOptions.push(options),
    remove: noop,
  });
  const record = { mmsi: '111', lat: 51.93, lon: 4.05 };
  const viewer = { camera, scene: {}, canvas: { clientHeight: 1000 } };
  bindFakeCesiumScene(viewer);
  layer.testing._setVesselStateForTest({ viewer, records: [record], icons });
  const visual = layer.testing.parts.rendering.prepareRecordVisual(record);
  visual.visible = true;
  icons.put({ id: visual.iconId }, { expiresAt: null });

  // Establish slow orbital speed -> arms a ~333 ms coalesced timer.
  layer.testing.parts.rendering.followPlacements();
  mono += 350;
  spot = { lat: 51.9301, lon: 4.05 };
  upsertOptions.length = 0;
  layer.testing.parts.rendering.followPlacements();
  assert.deepEqual(
    upsertOptions,
    [{ requestRender: false }],
    'in-frame placement write suppresses redundant draw-set render request',
  );
  assert.equal(timers.size, 1);
  const [[initialId, initialTimer]] = [...timers];
  const initialAt = initialTimer.at;

  // Intervening frame from another layer 16 ms later (< PLACEMENT_MIN_WAIT_MS):
  // must NOT cancel the 333 ms timer and arm a 17 ms double-wake!
  mono += 16;
  advance(16);
  layer.testing.parts.rendering.followPlacements();
  assert.equal(timers.size, 1);
  const [[afterMinWaitId, afterMinWaitTimer]] = [...timers];
  assert.equal(afterMinWaitId, initialId, 'pending coalesced timer preserved');
  assert.equal(afterMinWaitTimer.at, initialAt);
  assert.deepEqual(requests, []);

  // Second intervening frame at +100 ms (hits underClockStep): must also keep pending timer.
  mono += 84;
  advance(84);
  layer.testing.parts.rendering.followPlacements();
  assert.equal(timers.size, 1);
  const [[afterUnderStepId, afterUnderStepTimer]] = [...timers];
  assert.equal(afterUnderStepId, initialId);
  assert.equal(afterUnderStepTimer.at, initialAt);
  assert.deepEqual(requests, []);
});
