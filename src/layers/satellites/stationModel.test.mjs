// src/layers/satellites/stationModel.test.mjs — a station's model over the
// rendering part's draw items: it loads once the camera nears its range,
// stands in for the station's dot, the docked companions' dots and the
// tracked dot within that range (a display range on the dots, the model's
// own display condition the other side of it), hides the ring up close, and
// gives everything back when it may not show or is destroyed.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { eciToGeodetic, gstime, propagate, twoline2satrec } from 'satellite.js';
import { createOrbits } from './orbits.js';
import { createRendering } from './rendering.js';
import {
  STATION_FULL_MODEL_M,
  createStationModel,
  STATION_DOT_FADE_NEAR_RATIO,
  STATION_DOT_MATCH_PX,
  STATION_MIN_PX_FULL_RATIO,
  stationDotFadeAlpha,
  stationMinPixelSize,
} from './stationModel.js';
import {
  ISS_MODEL_LOCAL_AXES,
  ORBIT_CLOSE_ALPHA_FLOOR,
  POINT_STYLES,
  TRACKED_ORBIT_COLOR,
} from './policy.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { fakeCameraPort } from '../../testSupport/fakeCameraPort.mjs';

const STATION = 25544;
const COMPANION = 49044;
const STRANGER = 32711;
const ISS = twoline2satrec(
  '1 25544U 98067A   08264.51782528 -.00002182  00000-0 -11606-4 0  2927',
  '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.72125391563537',
);
const AT_MS = Date.UTC(2008, 8, 20, 12, 30, 0);
const MAX_M = 1_000_000;
/** The station's own dot and tracked dot fade out over [0.78 * MAX_M, MAX_M]. */
const FAR_RANGE = [MAX_M * STATION_DOT_FADE_NEAR_RATIO, Number.MAX_VALUE];
/** Docked companion ambient dots are suppressed at every altitude (empty range). */
const SUPPRESSED_RANGE = [0, 0];

/** A satellite's ECEF position at `atMs`, as a plain `{x, y, z}`. */
function ecef(satrec, atMs) {
  const date = new Date(atMs);
  const geo = eciToGeodetic(propagate(satrec, date).position, gstime(date));
  const c = Cesium.Cartesian3.fromRadians(
    geo.longitude,
    geo.latitude,
    geo.height * 1000,
  );
  return { x: c.x, y: c.y, z: c.z };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const MODEL_SET = 'satellites:station:test';
const MODEL_ITEM = 'station:test';

/**
 * A station model over the real rendering part, a fake draw port (the
 * model is an item of a `models` set on it) and a fake camera port. The
 * station and a companion share an orbit (docked); a stranger's dot sits
 * 500 km off. `showOrbits` is the layer's orbit toggle.
 */
function fixture(t, { showOrbits = true, phone = false } = {}, overrides = {}) {
  const stationPos = ecef(ISS, AT_MS);
  const strangerPos = { ...stationPos, x: stationPos.x + 500_000 };
  const camera = fakeCameraPort({
    pose: { position: { ...stationPos }, fovy: Math.PI / 3 },
  });
  const viewer = { canvas: { clientHeight: 1000 } };
  const { draw, unbind } = bindFakeDraw(viewer, { camera: camera.port });
  const state = {
    now: () => AT_MS,
    _enabled: true,
    _params: { showPoints: true, showOrbits },
    _points: new Map(),
    _orbitPaths: new Map(),
    _catalog: new Map([
      [STATION, { satrec: ISS, group: 'core', name: 'ISS (ZARYA)' }],
      [COMPANION, { satrec: ISS, group: 'core', name: 'ISS (NAUKA)' }],
    ]),
    _viewer: viewer,
    _trackedNorad: null,
    _trackedFrameGeo: null,
    _trackedFrameNumber: -1,
    _dockedCompanions: new Set(),
    _cockpitHiddenPath: null,
    _cockpitSubjectNorad: null,
    _lastPropagation: -Infinity,
    _lastReckonMs: AT_MS,
    _lastRingRotation: -Infinity,
    _lastFocusUpdate: -Infinity,
    _activeFocusCount: 0,
  };
  const parts = {
    orbits: createOrbits({ state: {}, services: {}, parts: {} }),
    tracking: { _getTrackedFramePosition: () => null },
    catalog: { _propagateDenseChunk() {} },
    controls: {
      _classVisible: () => true,
      satelliteVisualsVisible: (enabled, requested) =>
        Boolean(enabled) && Boolean(requested),
    },
    cockpit: { _cockpitHeld: () => false },
    stationPanel: { _syncStationPanel() {} },
  };
  parts.rendering = createRendering({
    state,
    services: {
      focus: {
        focusNowMs: (ms) => ms,
        getFocusTarget: () => null,
        focusPassIsNeeded: () => false,
        nearFarScalarValueAtDistance: (curve, d) => {
          if (!curve || !(curve.far > curve.near)) return 1;
          const t = Math.max(
            0,
            Math.min(1, (d - curve.near) / (curve.far - curve.near)),
          );
          return curve.nearValue + (curve.farValue - curve.nearValue) * t;
        },
      },
    },
    parts,
  });
  const updates = [];
  const spec = {
    key: 'test',
    label: 'TEST',
    norad: STATION,
    modelUrl: '/models/test.glb',
    scale: 2,
    minPx: 64,
    maxDistanceM: MAX_M,
    orbitHideM: 50_000,
    cardClearM: 60,
    companionRadiusM: 5_000,
    companionCoarseM: 200_000,
    companionScanMs: 0,
    localAxes: ISS_MODEL_LOCAL_AXES,
    isModule: () => true,
    createArticulation: () => ({
      update: (...args) => updates.push(args),
      reset() {},
    }),
    createTelemetry: null,
    cockpitMount: null,
    syncOrbit: null,
    ...overrides,
  };
  const model = createStationModel(spec, {
    state,
    parts,
    resolveAsset: (url) => `/assets${url}`,
    isPhone: () => phone,
  });
  parts.stationModels = [model];
  parts.rendering._attach(viewer);
  parts.rendering._addPoint(STATION, stationPos, POINT_STYLES.iss);
  parts.rendering._addPoint(COMPANION, stationPos, POINT_STYLES.iss);
  parts.rendering._addPoint(STRANGER, strangerPos, POINT_STYLES.iss);
  const points = [...draw.sets.keys()].find((id) => id.endsWith(':points'));
  const set = (suffix) => draw.set(points.replace(':points', suffix));
  let frame = 0;
  t.after(() => unbind());
  const f = {
    state,
    parts,
    model,
    camera,
    draw,
    updates,
    stationPos,
    strangerPos,
    /** The model's draw set, while it is live. */
    modelSet: () => draw.set(MODEL_SET),
    /** The model's draw item, once asked for. */
    modelItem: () => draw.set(MODEL_SET)?.items.get(MODEL_ITEM),
    cameraAt(metres) {
      camera.setPose({
        position: { ...stationPos, x: stationPos.x + metres },
      });
    },
    tick() {
      parts.rendering._preRenderTick({ frame: ++frame });
    },
    /** Bring the camera into loading range and let the renderer load it. */
    async load() {
      f.cameraAt(MAX_M * 1.4);
      f.tick();
      draw.ready(MODEL_SET, MODEL_ITEM);
      await settle();
    },
    /** The renderer reports the model loaded, or failed to. */
    readyModel: () => draw.ready(MODEL_SET, MODEL_ITEM),
    failModel: () => draw.loadFailed(MODEL_SET, MODEL_ITEM),
    /** Track `noradId`, placing the tracked sample on the station. */
    track(noradId, at) {
      state._trackedNorad = noradId;
      state._trackedFrameGeo = { atMs: AT_MS };
      Object.assign(state._trackedFrameCartesian, at);
      parts.rendering._removeTrackedEntity();
      parts.rendering._addTrackedEntity({ position: () => at });
    },
    drawn: (id) => set(':points').items.get(String(id)),
    trackedDot: () => set(':tracked').items.get(String(state._trackedNorad)),
    ring: (id) => set(':rings').items.get(String(id)),
  };
  return f;
}

test('the model loads once the camera nears its range, measured from the dot as drawn', async (t) => {
  const f = fixture(t);
  f.cameraAt(MAX_M * 5);
  f.tick();
  assert.equal(f.modelSet(), undefined, 'a globe-wide view never asks for it');
  f.cameraAt(MAX_M * 1.4);
  f.tick();
  const item = f.modelItem();
  assert.ok(item, 'one item of a models set of its own');
  assert.equal(item.url, '/assets/models/test.glb');
  assert.deepEqual(
    item.meta,
    { norad: STATION },
    'a click on the model tracks the station',
  );
  assert.equal(item.scale, 2);
  assert.equal(item.minPixelSize, 64);
  assert.deepEqual(item.displayRange, [0, MAX_M], 'drawn within its range');
  assert.equal(item.show, false, 'hidden until posed');
  const writes = f.modelSet().writes;
  f.cameraAt(MAX_M * 5);
  f.tick();
  assert.equal(f.modelSet().writes, writes, 'out of range nothing is sent');
  assert.equal(f.model._hitNorad({ set: MODEL_SET, id: MODEL_ITEM }), STATION);
  assert.equal(f.model._hitNorad({ set: 'other', id: MODEL_ITEM }), null);
  assert.equal(f.model._hitNorad(null), null);
  assert.equal(
    f.model._visualPosition(),
    null,
    'the card keeps the dot until the renderer has the model',
  );
});

test('a station with a far model draws it until the camera is close or tracks it', async (t) => {
  const f = fixture(t, {}, { farModelUrl: '/models/test-far.glb' });
  const FAR = '/assets/models/test-far.glb';
  const FULL = '/assets/models/test.glb';
  await f.load();
  assert.equal(f.modelItem().url, FAR, 'asked for from afar');
  const from = (metres) => {
    f.cameraAt(metres);
    f.tick();
    assert.equal(f.modelItem().show, true, 'drawn throughout');
    return f.modelItem().url;
  };
  assert.equal(from(STATION_FULL_MODEL_M + 1_000), FAR);
  assert.equal(from(STATION_FULL_MODEL_M - 1_000), FULL);
  assert.equal(
    from(STATION_FULL_MODEL_M + 1_000),
    FULL,
    'one swap at the edge',
  );
  assert.equal(from(MAX_M * 0.5), FAR, 'far again');
  f.track(STATION, f.stationPos);
  assert.equal(from(MAX_M * 0.5), FULL, 'tracked, from any distance');
});

test('a phone draws the far model at every distance, tracked too', async (t) => {
  const f = fixture(
    t,
    { phone: true },
    { farModelUrl: '/models/test-far.glb' },
  );
  await f.load();
  f.track(STATION, f.stationPos);
  for (const metres of [MAX_M * 0.5, STATION_FULL_MODEL_M - 1_000, 100]) {
    f.cameraAt(metres);
    f.tick();
    assert.equal(f.modelItem().show, true);
    assert.equal(f.modelItem().url, '/assets/models/test-far.glb');
  }
});

test('a far model that fails or stalls does not hold back the full one', async (t) => {
  for (const fails of [true, false]) {
    const f = fixture(t, {}, { farModelUrl: '/models/test-far.glb' });
    f.cameraAt(MAX_M * 0.5);
    f.tick();
    assert.equal(f.modelItem().url, '/assets/models/test-far.glb');
    if (fails) f.failModel();
    f.track(STATION, f.stationPos);
    const { writes } = f.modelSet();
    f.tick();
    assert.equal(f.modelItem().url, '/assets/models/test.glb');
    assert.equal(f.modelSet().writes, writes + 1, 'and is asked for');
    f.readyModel();
    f.tick();
    assert.equal(f.modelItem().show, true);
  }
});

test('a swap that failed does not release the model still drawn', async (t) => {
  const f = fixture(
    t,
    {},
    { farModelUrl: '/models/test-far.glb', retryAfterMs: 0 },
  );
  await f.load();
  f.cameraAt(STATION_FULL_MODEL_M - 1_000);
  f.tick();
  f.failModel();
  const set = f.modelSet();
  // No orbit to pose it on for a frame: hidden, and kept.
  const { satrec } = f.state._catalog.get(STATION);
  f.state._catalog.get(STATION).satrec = null;
  f.tick();
  assert.equal(f.modelSet(), set, 'kept');
  f.state._catalog.get(STATION).satrec = satrec;
  f.tick();
  assert.equal(f.modelItem().show, true, 'drawn again at once');
});

test('leaving the range during a swap goes back to the model drawn', async (t) => {
  const f = fixture(t, {}, { farModelUrl: '/models/test-far.glb' });
  await f.load();
  f.cameraAt(STATION_FULL_MODEL_M - 1_000);
  f.tick();
  assert.equal(f.modelItem().url, '/assets/models/test.glb', 'asked for');
  f.cameraAt(MAX_M * 5);
  f.tick();
  assert.equal(f.modelItem().url, '/assets/models/test-far.glb');
  const { writes } = f.modelSet();
  f.tick();
  assert.equal(f.modelSet().writes, writes, 'and nothing more is sent');
});

test('posed, the model sits on the station with its flight axes as heading, pitch and roll', async (t) => {
  const f = fixture(t);
  await f.load();
  f.cameraAt(20_000);
  f.tick();
  const item = f.modelItem();
  assert.equal(item.show, true);
  assert.ok(Math.abs(item.pos.x - f.stationPos.x) < 1, 'on the station');
  // The renderer places a model by heading, pitch and roll at its position
  // (Cesium's headingPitchRollToFixedFrame): the frame that gives must have
  // the model's local axes where ISS_MODEL_LOCAL_AXES says, zenith away from
  // the Earth and along-track horizontal.
  const { heading, pitch, roll } = item.orientation;
  const at = new Cesium.Cartesian3(item.pos.x, item.pos.y, item.pos.z);
  const m = Cesium.Transforms.headingPitchRollToFixedFrame(
    at,
    new Cesium.HeadingPitchRoll(heading, pitch, roll),
  );
  const column = (c) => [m[c * 4], m[c * 4 + 1], m[c * 4 + 2]];
  const up = Cesium.Cartesian3.normalize(at, new Cesium.Cartesian3());
  const along = (v) => v[0] * up.x + v[1] * up.y + v[2] * up.z;
  const zenith = column(ISS_MODEL_LOCAL_AXES.indexOf('z'));
  assert.ok(
    Math.abs(along(zenith) - 1) < 1e-6,
    'the zenith axis points away from the Earth',
  );
  const track = column(ISS_MODEL_LOCAL_AXES.indexOf('x'));
  assert.ok(Math.abs(along(track)) < 1e-6, 'the along-track axis is level');
  assert.equal(f.updates.length, 1, 'the joints are driven');
  const nodes = f.updates[0][0];
  assert.equal(nodes.ready, true, 'into node poses');
  // What the driver writes to a node is the item's `nodes`, by name, as a
  // column-major matrix the renderer applies to the model's glTF node.
  const turned = new Float64Array(16);
  turned[0] = turned[5] = turned[10] = turned[15] = 1;
  turned[14] = 2.5;
  nodes.getNode('SOLAR_JOINT').matrix = turned;
  f.tick();
  assert.equal(item.nodes, f.model._nodePoses, 'one object for the item');
  assert.deepEqual(Array.from(item.nodes.SOLAR_JOINT), Array.from(turned));
  f.model._destroyStationModel();
  assert.equal(
    Object.keys(f.model._nodePoses).length,
    0,
    'destroyed, every node goes back to its authored pose',
  );
});

test('until the renderer has the model the dots stand at every distance, and stay so when it fails to load', async (t) => {
  const f = fixture(t);
  f.parts.rendering._showOrbitPath(STATION, TRACKED_ORBIT_COLOR);
  f.track(COMPANION, f.stationPos);
  f.cameraAt(MAX_M * 1.4);
  f.tick(); // asks for the model
  f.cameraAt(20_000);
  f.tick();
  f.tick();
  // Loading: station's own dot and tracked dot stay at every distance so the
  // station never goes dark; docked companion ambient dots stay suppressed so
  // they never Z-fight with the station dot.
  assert.equal(f.modelItem().show, false);
  assert.equal(f.drawn(STATION).displayRange, undefined);
  assert.deepEqual(f.drawn(COMPANION).displayRange, SUPPRESSED_RANGE);
  assert.equal(f.trackedDot().displayRange, undefined);
  assert.equal(
    f.ring(STATION).show,
    true,
    'the ring is not hidden for a model not drawn',
  );
  assert.equal(f.model._visualPosition(), null, 'the card keeps the dot');
  assert.equal(f.model._cockpitMount(), null);
  // The load fails: the station dot stays at every distance, frame after frame,
  // while docked companions stay suppressed under it.
  f.failModel();
  for (let i = 0; i < 3; i++) f.tick();
  assert.equal(f.modelItem().show, false);
  assert.equal(f.drawn(STATION).displayRange, undefined);
  assert.deepEqual(f.drawn(COMPANION).displayRange, SUPPRESSED_RANGE);
  assert.equal(f.trackedDot().displayRange, undefined);
  // After the retry delay the model is released, and the next frame asks
  // for it again: one transient failure does not cost the session.
  f.model.spec.retryAfterMs = 0;
  f.tick();
  assert.equal(f.modelSet(), undefined, 'released after a failure');
  f.tick();
  assert.ok(f.modelItem(), 'asked for again');
  // That load finishes: the dots are handed over.
  f.readyModel();
  f.tick();
  assert.equal(f.modelItem().show, true);
  assert.deepEqual(f.drawn(STATION).displayRange, FAR_RANGE);
  assert.deepEqual(f.trackedDot().displayRange, FAR_RANGE);
});

/** A satrec SGP4 cannot use: every read throws, as propagate does then. */
const BROKEN = new Proxy(
  {},
  {
    get() {
      throw new Error('no state for this time');
    },
  },
);

test('while the orbit will not propagate the dots stand at every distance, as for a model not loaded', async (t) => {
  const f = fixture(t);
  await f.load();
  f.parts.rendering._showOrbitPath(STATION, TRACKED_ORBIT_COLOR);
  const ringAlpha = () => f.ring(STATION).style.color[3];
  const fullRingAlpha = ringAlpha();
  f.track(COMPANION, f.stationPos);
  f.cameraAt(20_000);
  f.tick();
  assert.equal(f.modelItem().show, true);
  assert.deepEqual(f.drawn(STATION).displayRange, FAR_RANGE);
  assert.deepEqual(f.drawn(COMPANION).displayRange, SUPPRESSED_RANGE);
  assert.deepEqual(f.trackedDot().displayRange, FAR_RANGE);
  assert.ok(ringAlpha() < fullRingAlpha, 'the ring is dimmed up close');
  // The station's elements no longer propagate (decayed, or a clock far
  // from their epoch): nowhere to draw the model.
  const satrec = f.state._catalog.get(STATION).satrec;
  f.state._catalog.get(STATION).satrec = BROKEN;
  f.tick();
  assert.equal(f.modelItem().show, false);
  assert.equal(f.drawn(STATION).displayRange, undefined);
  assert.equal(f.drawn(COMPANION).displayRange, undefined, 'the docked dot');
  assert.equal(f.trackedDot().displayRange, undefined);
  assert.equal(f.model._standsInFor(COMPANION), false);
  assert.ok(
    Math.abs(ringAlpha() - fullRingAlpha) < 1e-6,
    'the ring is back at full alpha',
  );
  // Frame after frame nothing is handed over and given back again.
  const ranges = [];
  const setRange = f.parts.rendering._setPointDisplayRange;
  f.parts.rendering._setPointDisplayRange = (noradId, range) => {
    ranges.push([noradId, range]);
    return setRange(noradId, range);
  };
  f.tick();
  f.tick();
  assert.deepEqual(ranges, []);
  f.parts.rendering._setPointDisplayRange = setRange;
  // It propagates again: the model draws and stands in again.
  f.state._catalog.get(STATION).satrec = satrec;
  f.tick();
  assert.equal(f.modelItem().show, true);
  assert.deepEqual(f.drawn(COMPANION).displayRange, SUPPRESSED_RANGE);
  assert.ok(ringAlpha() < fullRingAlpha, 'dimmed again');
  // Undrawn so with the camera in range, the model is kept: released, it
  // would be fetched again on the next frame, and again a minute later.
  f.model.spec.unloadAfterMs = 0;
  f.state._catalog.get(STATION).satrec = BROKEN;
  const kept = f.modelSet();
  for (let i = 0; i < 5; i++) f.tick();
  assert.equal(f.modelSet(), kept, 'neither released nor fetched again');
  // Out of range it is released as any undrawn model is.
  f.cameraAt(MAX_M * 5);
  f.tick();
  f.tick();
  assert.equal(f.modelSet(), undefined);
});

test('a docked object holds out to three radii before its dot is given back', async (t) => {
  const f = fixture(t);
  await f.load();
  f.cameraAt(20_000);
  f.tick();
  assert.equal(f.model._standsInFor(COMPANION), true);
  // The companion on the station's elements, its mean anomaly moved: about
  // 117 km a degree along this orbit.
  const at = (anomaly) => {
    f.state._catalog.get(COMPANION).satrec = twoline2satrec(
      '1 25544U 98067A   08264.51782528 -.00002182  00000-0 -11606-4 0  2927',
      `2 25544  51.6416 247.4627 0006703 130.5360 ${anomaly} 15.72125391563537`,
    );
    f.tick();
    return f.model._standsInFor(COMPANION);
  };
  assert.equal(at('325.0968'), true, 'about 8 km: still docked');
  assert.equal(at('325.1988'), false, 'about 20 km: undocked');
  assert.equal(at('325.0968'), false, 'docking needs the radius itself');
  assert.equal(at('325.0288'), true);
});

test('a model still loading counts as undrawn out of range and is released', (t) => {
  const f = fixture(t);
  f.cameraAt(MAX_M * 1.4);
  f.tick(); // asks for the model, which never answers
  f.cameraAt(MAX_M * 5);
  f.tick();
  assert.ok(f.modelSet(), 'kept for a while');
  f.model.spec.unloadAfterMs = 0;
  f.tick();
  assert.equal(f.modelSet(), undefined);
});

test('turning the layer off, or a while undrawn, releases the model; the next approach asks for it again', async (t) => {
  const f = fixture(t);
  await f.load();
  f.cameraAt(20_000);
  f.tick();
  assert.equal(f.modelItem().show, true);
  // Out of range, within the grace: kept.
  f.cameraAt(MAX_M * 5);
  f.tick();
  assert.ok(f.modelSet(), 'kept for a while');
  // Past it: released, and the dots stand everywhere.
  f.model.spec.unloadAfterMs = 0;
  f.tick();
  assert.equal(f.modelSet(), undefined, 'its set is disposed');
  assert.equal(f.drawn(STATION).displayRange, undefined);
  // The next approach asks for it again.
  f.cameraAt(MAX_M * 1.4);
  f.tick();
  assert.ok(f.modelItem(), 'asked for again');
  f.readyModel();
  f.cameraAt(20_000);
  f.tick();
  assert.equal(f.modelItem().show, true);
  // Turning the layer off releases it at once.
  f.model.spec.unloadAfterMs = 60_000;
  // (The layer's disable asks the model once, as here: no frame runs then.)
  f.state._enabled = false;
  f.model._updateStationModel();
  assert.equal(f.modelSet(), undefined);
  assert.equal(f.drawn(STATION).displayRange, undefined);
});

test('within its range the model stands in for the dots and dims the ring; beyond it the dots draw', async (t) => {
  const f = fixture(t);
  await f.load();
  f.parts.rendering._showOrbitPath(STATION, TRACKED_ORBIT_COLOR);
  const fullRingAlpha = f.ring(STATION).style.color[3];
  f.cameraAt(20_000);
  f.tick();
  assert.equal(f.modelItem().show, true);
  assert.equal(f.updates.length, 1, 'the joints are driven');
  assert.deepEqual(f.drawn(STATION).displayRange, FAR_RANGE);
  assert.deepEqual(
    f.drawn(COMPANION).displayRange,
    SUPPRESSED_RANGE,
    'docked, by orbit against orbit, is suppressed at every altitude',
  );
  assert.equal(f.drawn(STRANGER).displayRange, undefined, 'not docked');
  assert.equal(
    f.drawn(STATION).show,
    true,
    'the range alone splits the distances',
  );
  assert.equal(f.model._standsInFor(COMPANION), true);
  assert.equal(f.model._standsInFor(STRANGER), false);
  assert.equal(
    f.ring(STATION).show,
    true,
    'the ring stays visible up close as a dimmed tether',
  );
  assert.ok(
    Math.abs(
      f.ring(STATION).style.color[3] - fullRingAlpha * ORBIT_CLOSE_ALPHA_FLOOR,
    ) < 1e-6,
    `ring dims to persistent close-up floor (got ${f.ring(STATION).style.color[3]})`,
  );
  assert.ok(f.model._visualPosition(), 'the card anchors on the model');
  assert.ok(f.model._cardClearPx() > 0);
  // The tracked dot too, while the tracked satellite is the station (here
  // an object docked to it)…
  f.track(COMPANION, f.stationPos);
  f.tick();
  assert.deepEqual(f.trackedDot().displayRange, FAR_RANGE);
  // …and not once another satellite is tracked.
  f.track(STRANGER, f.strangerPos);
  f.tick();
  assert.equal(f.trackedDot().displayRange, undefined);
  // Beyond its range the model is not drawn and the dots are, by their range.
  f.cameraAt(MAX_M * 2.5);
  f.tick();
  assert.equal(f.modelItem().show, false);
  assert.equal(f.model._visualPosition(), null);
  assert.deepEqual(f.drawn(STATION).displayRange, FAR_RANGE);
  assert.equal(f.ring(STATION).show, true, "back to the layer's orbit toggle");
  assert.ok(
    Math.abs(f.ring(STATION).style.color[3] - fullRingAlpha) < 1e-6,
    'ring returns to full opacity beyond close-up band',
  );
});

test('the dots and full ring opacity come back when the model may not show, and on destroy', async (t) => {
  const f = fixture(t);
  await f.load();
  f.parts.rendering._showOrbitPath(STATION, TRACKED_ORBIT_COLOR);
  const fullRingAlpha = f.ring(STATION).style.color[3];
  f.track(COMPANION, f.stationPos);
  f.cameraAt(20_000);
  f.tick();
  assert.deepEqual(f.drawn(STATION).displayRange, FAR_RANGE);
  assert.deepEqual(f.trackedDot().displayRange, FAR_RANGE);
  assert.equal(f.ring(STATION).show, true);
  assert.ok(
    Math.abs(
      f.ring(STATION).style.color[3] - fullRingAlpha * ORBIT_CLOSE_ALPHA_FLOOR,
    ) < 1e-6,
  );
  // Points off: the model may not show, so every dot draws at any distance.
  f.state._params.showPoints = false;
  f.tick();
  assert.equal(f.modelItem().show, false);
  assert.equal(f.drawn(STATION).displayRange, undefined);
  assert.equal(f.drawn(COMPANION).displayRange, undefined);
  assert.equal(f.trackedDot().displayRange, undefined);
  assert.equal(f.model._standsInFor(COMPANION), false);
  assert.equal(f.ring(STATION).show, true);
  assert.ok(Math.abs(f.ring(STATION).style.color[3] - fullRingAlpha) < 1e-6);
  // Points on again: handed over again.
  f.state._params.showPoints = true;
  f.tick();
  assert.equal(f.modelItem().show, true);
  assert.deepEqual(f.drawn(STATION).displayRange, FAR_RANGE);
  assert.deepEqual(f.drawn(COMPANION).displayRange, SUPPRESSED_RANGE);
  assert.deepEqual(f.trackedDot().displayRange, FAR_RANGE);
  assert.equal(f.ring(STATION).show, true);
  assert.ok(
    Math.abs(
      f.ring(STATION).style.color[3] - fullRingAlpha * ORBIT_CLOSE_ALPHA_FLOOR,
    ) < 1e-6,
  );
  // Destroyed: the model leaves the scene and the dots are given back.
  f.model._destroyStationModel();
  f.parts.rendering._flushPoints();
  assert.equal(f.modelSet(), undefined, 'its set is disposed');
  assert.equal(f.drawn(STATION).displayRange, undefined);
  assert.equal(f.drawn(COMPANION).displayRange, undefined);
  assert.equal(f.trackedDot().displayRange, undefined);
  assert.equal(f.ring(STATION).show, true);
  assert.ok(Math.abs(f.ring(STATION).style.color[3] - fullRingAlpha) < 1e-6);
  assert.equal(f.model._visualPosition(), null);
});

test('station model ramps minPixelSize smoothly from dot size and fades dot & orbit ring across approach', async (t) => {
  // Pure math checks
  assert.equal(
    stationMinPixelSize(MAX_M, 72, MAX_M),
    STATION_DOT_MATCH_PX,
    'starts at dot-matching pixel size at maxDistanceM',
  );
  assert.equal(
    stationMinPixelSize(MAX_M * STATION_MIN_PX_FULL_RATIO, 72, MAX_M),
    72,
    'reaches full minPx by half maxDistanceM',
  );
  const midPx = stationMinPixelSize(MAX_M * 0.75, 72, MAX_M);
  assert.ok(
    midPx > STATION_DOT_MATCH_PX && midPx < 72,
    `smooth midpoint (${midPx}) strictly between ${STATION_DOT_MATCH_PX} and 72`,
  );
  assert.equal(stationDotFadeAlpha(MAX_M, MAX_M), 1);
  assert.equal(
    stationDotFadeAlpha(MAX_M * STATION_DOT_FADE_NEAR_RATIO, MAX_M),
    0,
  );
  const midAlpha = stationDotFadeAlpha(MAX_M * 0.89, MAX_M);
  assert.ok(midAlpha > 0 && midAlpha < 1, `smooth dot fade (${midAlpha})`);

  // Live station fixture integration
  const f = fixture(t);
  await f.load();
  f.parts.rendering._showOrbitPath(STATION, TRACKED_ORBIT_COLOR);
  // At 890 km (inside dot overlap band [780 km, 1000 km]):
  // model minPixelSize is ramped down near dot size, dot alpha is partially faded.
  f.cameraAt(MAX_M * 0.89);
  f.tick();
  const rampPx = f.modelItem().minPixelSize;
  assert.ok(
    rampPx > STATION_DOT_MATCH_PX && rampPx < 64,
    `ramped minPixelSize (${rampPx}) at 89% of maxDistanceM`,
  );
  const dotColor = f.drawn(STATION).color;
  assert.ok(
    dotColor[3] > 0 && dotColor[3] < 1,
    `station dot alpha faded (${dotColor[3]}) over opaque model`,
  );
  // At 500 km (half maxDistanceM): full minPx reached.
  f.cameraAt(MAX_M * 0.5);
  f.tick();
  assert.ok(Math.abs(f.modelItem().minPixelSize - 64) < 1e-9);
  const fullRingAlpha = f.ring(STATION).style.color[3];
  const floorAlpha = fullRingAlpha * ORBIT_CLOSE_ALPHA_FLOOR;
  // At 50 km (inside orbit ring fade band [22.5 km, 70 km]):
  // ring stays shown with intermediate dimmed alpha above the close-up floor.
  f.cameraAt(50_000);
  f.tick();
  const fadingRing = f.ring(STATION);
  assert.equal(fadingRing.show, true);
  assert.ok(
    fadingRing.style.color[3] > floorAlpha &&
      fadingRing.style.color[3] < fullRingAlpha,
    `orbit ring smoothly dimmed (${fadingRing.style.color[3]} between ${floorAlpha} and ${fullRingAlpha})`,
  );
  // At 20 km and 300 m (below 22.5 km): ring stays visible at the persistent ~20% opacity floor.
  f.cameraAt(20_000);
  f.tick();
  assert.equal(f.ring(STATION).show, true);
  assert.ok(
    Math.abs(f.ring(STATION).style.color[3] - floorAlpha) < 1e-6,
    `ring holds persistent floor ${floorAlpha} at 20 km (got ${f.ring(STATION).style.color[3]})`,
  );
  f.cameraAt(300);
  f.tick();
  assert.equal(f.ring(STATION).show, true);
  assert.ok(
    Math.abs(f.ring(STATION).style.color[3] - floorAlpha) < 1e-6,
    `ring holds persistent floor ${floorAlpha} at 300 m (got ${f.ring(STATION).style.color[3]})`,
  );
  // Zooming back out to 100 km restores full orbit ring alpha and show=true.
  f.cameraAt(100_000);
  f.tick();
  assert.equal(f.ring(STATION).show, true);
  assert.ok(
    Math.abs(f.ring(STATION).style.color[3] - fullRingAlpha) < 1e-6,
    'orbit ring alpha restored after close-up',
  );
});

test('computeOrbitPath supports centered seamless station rings with 0.25 s near chords and t=0 launch rings', () => {
  const orbits = createOrbits({ state: {}, services: {}, parts: {} });
  const refDate = new Date(AT_MS);
  const issNow = ecef(ISS, AT_MS);

  // Centered mode (used by satellite orbit rings): interior vertex at t=0, no seam.
  const centered = orbits.computeOrbitPath(ISS, refDate, { centered: true });
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < centered.length; i++) {
    const d = Math.hypot(
      centered[i].x - issNow.x,
      centered[i].y - issNow.y,
      centered[i].z - issNow.z,
    );
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  assert.ok(
    bestIdx > 10 && bestIdx < centered.length - 10,
    `nearest vertex (${bestIdx}/${centered.length}) is interior, away from the antipodal seam`,
  );
  assert.ok(
    bestDist < 1,
    `passes right through the satellite at t=0 (nearest vertex ${bestDist.toFixed(3)} m away)`,
  );
  // Ultra-fine inner window (±20 s at 0.25 s steps ≈ 1.9 km chords -> < 0.08 m sag).
  for (let i = bestIdx - 5; i <= bestIdx + 5; i++) {
    const seg = Math.hypot(
      centered[i + 1].x - centered[i].x,
      centered[i + 1].y - centered[i].y,
      centered[i + 1].z - centered[i].z,
    );
    assert.ok(
      seg > 1_000 && seg < 2_600,
      `ultra-fine 0.25 s chord near station (${(seg / 1000).toFixed(2)} km)`,
    );
  }
  // Check exact midpoint sagitta after GMST Earth rotation at t = +8.125 s
  // (midpoint between the +8.00 s and +8.25 s vertices, right before close rebake).
  const offsetMs = 8_125;
  const liveAtMid = ecef(ISS, AT_MS + offsetMs);
  const idx8 = bestIdx + 32; // +8.00 s at 0.25 s spacing
  const angle = -(gstime(new Date(AT_MS + offsetMs)) - gstime(refDate));
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const rot = (p) => ({
    x: cosA * p.x - sinA * p.y,
    y: sinA * p.x + cosA * p.y,
    z: p.z,
  });
  const p0 = rot(centered[idx8]);
  const p1 = rot(centered[idx8 + 1]);
  const chordMid = {
    x: (p0.x + p1.x) * 0.5,
    y: (p0.y + p1.y) * 0.5,
    z: (p0.z + p1.z) * 0.5,
  };
  const sagM = Math.hypot(
    chordMid.x - liveAtMid.x,
    chordMid.y - liveAtMid.y,
    chordMid.z - liveAtMid.z,
  );
  assert.ok(
    sagM < 0.15,
    `rotated 0.25 s chord midpoint at +8.125 s stays sub-pixel (${sagM.toFixed(4)} m)`,
  );
  // Outside ±20 s (inside ±220 s): 2.5 s mid-range chords (~19 km).
  const midIdx = bestIdx + 90;
  const midSeg = Math.hypot(
    centered[midIdx + 1].x - centered[midIdx].x,
    centered[midIdx + 1].y - centered[midIdx].y,
    centered[midIdx + 1].z - centered[midIdx].z,
  );
  assert.ok(
    midSeg > 10_000 && midSeg < 25_000,
    `mid-window 2.5 s chord outside ±20 s (${(midSeg / 1000).toFixed(1)} km)`,
  );

  // Default non-centered mode (used by launches): path[0] stays at t=0.
  const uncentered = orbits.computeOrbitPath(ISS, refDate);
  const d0 = Math.hypot(
    uncentered[0].x - issNow.x,
    uncentered[0].y - issNow.y,
    uncentered[0].z - issNow.z,
  );
  assert.ok(d0 < 1, `uncentered path starts at t=0 (${d0.toFixed(2)} m)`);
});

test('orbit rebake preserves visibility and composes cockpit dim with station fade independently', async (t) => {
  const f = fixture(t);
  await f.load();
  f.parts.rendering._showOrbitPath(STATION, TRACKED_ORBIT_COLOR);
  const fullAlpha = f.ring(STATION).style.color[3];

  // Apply both Cockpit dim (0.5) and station fade (0.4): product is 0.2.
  f.parts.rendering._setOrbitPathAlpha(STATION, 0.5, 'cockpit');
  f.parts.rendering._setOrbitPathAlpha(STATION, 0.4, 'station');
  assert.ok(
    Math.abs(f.ring(STATION).style.color[3] - fullAlpha * 0.2) < 1e-6,
    'cockpit and station ring alpha factors compose multiplicatively',
  );
  // Restoring station fade keeps cockpit dim intact!
  f.parts.rendering._setOrbitPathAlpha(STATION, 1, 'station');
  assert.ok(
    Math.abs(f.ring(STATION).style.color[3] - fullAlpha * 0.5) < 1e-6,
    'leaving station fade band preserves cockpit dim',
  );

  // Hide ring and advance clock 5 minutes (past ORBIT_LOCAL_REBAKE_MS) -> rebakes in place!
  f.parts.rendering._setOrbitPathShown(STATION, false);
  f.parts.rendering._updateOrbitPathRotations(new Date(AT_MS + 300_000));
  assert.equal(f.ring(STATION).show, false, 'rebake preserves hidden state');
  assert.ok(
    Math.abs(f.ring(STATION).style.color[3] - fullAlpha * 0.5) < 1e-6,
    'rebake preserves composed alpha factor',
  );
});

test('close-up _cardClearPx caps below top HUD margin to prevent vertical snap-flips', async (t) => {
  const f = fixture(t);
  await f.load();
  // Move camera right next to the station (~150 m) so raw cardClearM*ppm (~346 px)
  // would exceed the top HUD margin without the cap.
  f.state._viewer.canvas = { clientHeight: 800 };
  f.cameraAt(150);
  f.tick();
  const clear = f.model._cardClearPx();
  assert.ok(clear !== null && clear > 0, 'clearance reported up close');
  assert.ok(
    clear <= 160,
    `clearance stays capped at <= 160 px (got ${clear.toFixed(1)})`,
  );
});

test('consecutive non-followed free-look ticks never lag a frame behind, while follow/Cockpit reads keep the framed sample', async (t) => {
  const f = fixture(t);
  await f.load();
  const pairs = [];
  let sampledFrame = -1;
  f.state._trackedNorad = STATION;
  f.state._trackedFrameGeo = null;
  f.state._trackedFrameNumber = -1;
  f.state._trackedCameraReadFrame = -1;
  f.parts.tracking._getTrackedFramePosition = () => {
    const key = f.parts.rendering._drawnFrameNumber();
    if (
      key !== f.state._trackedFrameNumber ||
      f.state._trackedFrameGeo === null
    ) {
      sampledFrame = key;
      f.state._trackedFrameNumber = key;
      f.state._trackedFrameGeo = { atMs: AT_MS + key * 16 };
    }
    return f.state._trackedFrameGeo;
  };
  const origUpdate = f.model._updateStationModel;
  f.model._updateStationModel = () => {
    pairs.push([f.parts.rendering._drawnFrameNumber(), sampledFrame]);
    return origUpdate();
  };

  // 4 consecutive free-look ticks with no follow/Cockpit camera read: every
  // tick must pose the model on its OWN fresh frame (N/N), never (N / N-1).
  f.tick();
  f.tick();
  f.tick();
  f.tick();
  for (const [modelFrame, sampleFrame] of pairs) {
    assert.equal(
      sampleFrame,
      modelFrame,
      `free-look tick posed on frame ${sampleFrame}, expected ${modelFrame}`,
    );
  }

  // Follow camera read between tick 4 and tick 5: tick 5 must keep the framed
  // sample (frame 4) for the model so model and follow camera stay locked.
  const prevFrame = f.parts.rendering._drawnFrameNumber();
  f.state._trackedCameraReadFrame = prevFrame;
  pairs.length = 0;
  f.tick();
  assert.equal(
    pairs[0][1],
    prevFrame,
    'follow-camera read keeps model locked to framed sample',
  );
  // Next tick with no camera read returns immediately to fresh N/N free-look.
  pairs.length = 0;
  f.tick();
  assert.equal(
    pairs[0][1],
    pairs[0][0],
    'returning to free-look immediately poses on fresh frame',
  );
});

test('leaving close-up fade band while Cockpit holds ring resets station alpha so release restores full opacity', async (t) => {
  const f = fixture(t);
  await f.load();
  f.parts.rendering._showOrbitPath(STATION, TRACKED_ORBIT_COLOR);
  const fullAlpha = f.ring(STATION).style.color[3];

  // Enter the close-up fade band (35 km is inside [22.5 km, 70 km]): ring dims.
  f.cameraAt(35_000);
  f.tick();
  assert.ok(
    f.ring(STATION).style.color[3] < fullAlpha * 0.6,
    'ring dims inside close-up fade band',
  );

  // Cockpit claims the ring while inside the fade band, then camera leaves it.
  f.state._cockpitHiddenPath = STATION;
  f.parts.rendering._setOrbitPathShown(STATION, false);
  f.cameraAt(200_000);
  f.tick();
  assert.equal(
    f.ring(STATION).show,
    false,
    'Cockpit keeps visibility ownership while held',
  );

  // Cockpit releases the ring outside the fade band: full alpha must be intact.
  f.state._cockpitHiddenPath = null;
  f.parts.rendering._setOrbitPathShown(STATION, true);
  assert.ok(
    Math.abs(f.ring(STATION).style.color[3] - fullAlpha) < 1e-6,
    `ring alpha restored to full ${fullAlpha} after Cockpit release (got ${f.ring(STATION).style.color[3]})`,
  );
});

test('close-up station orbit ring rotates every frame all the way into 300 m close-up instead of stepping at 1 Hz', async (t) => {
  const f = fixture(t);
  await f.load();
  f.parts.rendering._showOrbitPath(STATION, TRACKED_ORBIT_COLOR);
  // Seed lastRingRotation to now so the 1 Hz global timer will NOT fire.
  f.state._lastRingRotation = Date.now();
  let worldMs = AT_MS;
  f.state.now = () => worldMs;
  f.cameraAt(300);
  f.tick();
  const pos0 = Array.from(f.ring(STATION).positions.slice(0, 3));
  // Advance world time by 200 ms (well under RING_ROTATION_MS = 1000 ms).
  worldMs += 200;
  f.tick();
  const pos1 = Array.from(f.ring(STATION).positions.slice(0, 3));
  const moved = Math.hypot(
    pos1[0] - pos0[0],
    pos1[1] - pos0[1],
    pos1[2] - pos0[2],
  );
  assert.ok(
    moved > 10,
    `300 m close-up ring rotated smoothly on frame tick (moved ${moved.toFixed(1)} m)`,
  );
});

test('stationMinPixelSize matches per-station dot size and docked companions fade with the station dot', async (t) => {
  // Smaller Tiangong dot (~12 px) starts at ~12 px rather than ISS's 18 px.
  assert.equal(stationMinPixelSize(MAX_M, 72, MAX_M, 12), 12);
  assert.equal(stationMinPixelSize(MAX_M, 72, MAX_M, 14), 14);
  assert.ok(
    stationMinPixelSize(MAX_M * 0.85, 72, MAX_M, 12) <
      stationMinPixelSize(MAX_M * 0.85, 72, MAX_M, 18),
    'smaller dot match produces smaller handoff floor',
  );

  const f = fixture(t);
  await f.load();
  // ISS style (12 px fill + 2×2 px outline = 16 px outer, scaled at MAX_M)
  // starts at its rendered outer diameter (~23.6 px).
  f.cameraAt(MAX_M);
  f.tick();
  const issOuter = f.modelItem().minPixelSize;
  assert.ok(
    issOuter > 22 && issOuter < 25,
    `ISS ambient dot matches outer diameter with outline (got ${issOuter.toFixed(2)} px)`,
  );
  // Tracked station dot (14 px fill + 2×2 px outline = 18 px outer).
  f.track(STATION, f.stationPos);
  f.tick();
  assert.ok(
    Math.abs(f.modelItem().minPixelSize - 18) < 1e-6,
    `tracked station dot matches 18 px outer diameter (got ${f.modelItem().minPixelSize.toFixed(2)} px)`,
  );
  f.state._trackedNorad = null;
  // Swap station dot to Tiangong's 8 px stations style (0 outline) and confirm model matches ~11.8 px at MAX_M.
  f.parts.rendering._setPointStyle(STATION, POINT_STYLES.stations);
  f.cameraAt(MAX_M);
  f.tick();
  assert.ok(
    f.modelItem().minPixelSize > 11 && f.modelItem().minPixelSize < 13,
    `untracked 8 px station starts near ~11.8 px (got ${f.modelItem().minPixelSize.toFixed(2)})`,
  );

  // Mid-fade band (0.9 * MAX_M): station dot fades smoothly while docked
  // companion dot stays suppressed at all altitudes (empty displayRange).
  f.cameraAt(MAX_M * 0.9);
  f.tick();
  const stationAlpha = f.drawn(STATION).color[3];
  const expectedAlpha = stationDotFadeAlpha(MAX_M * 0.9, MAX_M);
  assert.ok(
    stationAlpha > 0 && stationAlpha < 1,
    `station dot fades smoothly in overlap band (alpha ${stationAlpha.toFixed(3)})`,
  );
  assert.ok(
    Math.abs(stationAlpha - expectedAlpha) < 0.02,
    `station alpha (${stationAlpha.toFixed(3)}) matches stationDotFadeAlpha (${expectedAlpha.toFixed(3)})`,
  );
  assert.deepEqual(
    f.drawn(COMPANION).displayRange,
    SUPPRESSED_RANGE,
    'docked companion remains suppressed across the overlap band',
  );
});

test('stationHandoff override uses exact far range, suppresses dots at <= maxDistanceM, and sends minPixelSize in CSS pixels', async (t) => {
  const f = fixture(t);
  // Retina 2x drawing buffer over 1000 CSS px viewport.
  f.state._viewer.canvas.height = 2000;
  f.state._viewer.canvas.clientHeight = 1000;
  f.parts.stationHandoff = (noradId) =>
    noradId === STATION ? { px: 51, ownsDots: true } : null;
  await f.load();

  // Just inside MAX_M: exactFarRange [MAX_M, MAX_VALUE], dot alpha 0, minPixelSize ≈ 51 CSS px at any ratio
  // (Cesium's getPixelSize already applies the scene's pixel ratio).
  f.cameraAt(MAX_M - 1);
  f.tick();
  assert.deepEqual(f.parts.rendering._pointDisplayRange(STATION), [
    MAX_M,
    Number.MAX_VALUE,
  ]);
  assert.equal(f.drawn(STATION).color[3], 0);
  assert.deepEqual(f.drawn(COMPANION).displayRange, SUPPRESSED_RANGE);
  assert.ok(
    Math.abs(f.modelItem().minPixelSize - 51) < 0.01,
    `Retina 2x minPixelSize ≈ 51 CSS px (got ${f.modelItem().minPixelSize})`,
  );
  // Card clearance stays in CSS pixels (full 51 CSS px diameter -> 24 px anchorRadiusPx, not doubled).
  const clearPx = f.model._cardClearPx();
  assert.ok(
    clearPx >= 50 && clearPx <= 52,
    `card clearance stays in CSS px (~51, got ${clearPx})`,
  );
  // Keep model opaque (no alpha tint shader recompile) so far-field sprites crossfade cleanly on top.
  assert.equal(f.modelItem().alpha, undefined);

  // Just outside MAX_M: station dot alpha immediately returns to 1 while
  // docked companion remains suppressed so it never Z-fights at globe range.
  f.cameraAt(MAX_M + 1_000);
  f.tick();
  assert.equal(f.drawn(STATION).color[3], 1);
  assert.deepEqual(f.drawn(COMPANION).displayRange, SUPPRESSED_RANGE);
});

test('docked station companions stay suppressed at globe range (17.5–25 Mm+), survive GLB unload, release when station is Spotlight-hidden, and reconcile on rebuild', async (t) => {
  const f = fixture(t);
  // Start at 22 Mm (globe scale) BEFORE the 3D GLB is ever loaded.
  f.cameraAt(22_000_000);
  f.tick();
  assert.equal(f.modelSet(), undefined, '3D GLB stays unloaded at 22 Mm');
  assert.deepEqual(
    f.drawn(COMPANION).displayRange,
    SUPPRESSED_RANGE,
    'docked companion dot is suppressed at 22 Mm before GLB loads',
  );
  assert.equal(f.model._suppressesCompanion(COMPANION), true);
  assert.equal(f.model._standsInFor(COMPANION), false, '3D model is not drawn');
  assert.equal(
    f.drawn(STRANGER).displayRange,
    undefined,
    'unrelated satellite stays visible',
  );

  // Approach, load GLB, then zoom back out to 25 Mm and let GLB unload.
  await f.load();
  f.cameraAt(20_000);
  f.tick();
  assert.equal(f.modelItem().show, true);
  f.model.spec.unloadAfterMs = 0;
  f.cameraAt(25_000_000);
  f.tick();
  assert.equal(f.modelSet(), undefined, '3D GLB unloaded out of range');
  assert.deepEqual(
    f.drawn(COMPANION).displayRange,
    SUPPRESSED_RANGE,
    'docked companion stays suppressed at 25 Mm even after GLB unloads',
  );

  // Spotlight hides the station while leaving the companion visible: release companion!
  let stationVisible = false;
  f.parts.controls._pointVisible = (id) =>
    id === STATION ? stationVisible : true;
  f.tick();
  assert.equal(
    f.drawn(COMPANION).displayRange,
    undefined,
    'companion dot reappears when station is hidden by Spotlight',
  );
  assert.equal(f.model._suppressesCompanion(COMPANION), false);

  // Station becomes visible again: companion is suppressed immediately on visibility transition.
  stationVisible = true;
  f.tick();
  assert.deepEqual(f.drawn(COMPANION).displayRange, SUPPRESSED_RANGE);

  // Same-size catalog rebuild replacing the companion: _reconcileCompanions suppresses
  // the replacement BEFORE flush with zero flash, and prunes the old companion ID.
  const NEW_COMPANION = 59001;
  f.parts.rendering._removePoint(COMPANION);
  f.state._catalog.delete(COMPANION);
  f.state._catalog.set(NEW_COMPANION, {
    satrec: ISS,
    group: 'stations',
    name: 'CREW DRAGON',
  });
  f.parts.rendering._addPoint(
    NEW_COMPANION,
    f.stationPos,
    POINT_STYLES.stations,
  );
  f.state._catalogRevision = (f.state._catalogRevision || 0) + 1;
  f.model._reconcileCompanions();
  f.parts.rendering._flushPoints();
  assert.deepEqual(
    f.drawn(NEW_COMPANION).displayRange,
    SUPPRESSED_RANGE,
    'replacement companion is suppressed before flush on rebuild',
  );
  assert.equal(
    f.model._suppressesCompanion(COMPANION),
    false,
    'vanished companion pruned',
  );
  assert.equal(f.model._suppressesCompanion(NEW_COMPANION), true);
});

test('tracked non-station satellite stays welded to the follow camera drawn instant and rotates/fades its orbit ring smoothly', async (t) => {
  const f = fixture(t);
  await f.load();
  const SAT = 36508;
  const CRYOSAT = twoline2satrec(
    '1 36508U 10013A   08264.51782528 -.00002182  00000-0 -11606-4 0  2927',
    '2 36508  92.0282 140.1234 0012345 120.0000 240.0000 14.52125391563537',
  );
  let worldMs = AT_MS;
  f.state.now = () => worldMs;
  const pPrev = ecef(CRYOSAT, worldMs);
  const pNext = ecef(CRYOSAT, worldMs + 100);
  f.state._catalog.set(SAT, {
    satrec: CRYOSAT,
    group: 'imaging',
    name: 'CRYOSAT 2',
  });
  f.parts.rendering._addPoint(SAT, pPrev, POINT_STYLES.visual);
  f.state._trackedNorad = SAT;
  f.state._trackedFrameGeo = {
    longitude: 0,
    latitude: 0,
    altitude: 720_000,
    atMs: worldMs,
  };
  f.state._trackedFrameCartesian = { ...pPrev };
  f.parts.rendering._addTrackedEntity({
    position: () => f.state._trackedFrameCartesian,
    color: POINT_STYLES.visual.color,
  });
  const focusPublished = [];
  f.parts.tracking._publishTrackedFocusAt = (pos) =>
    focusPublished.push({ ...pos });
  // Simulate trailing resample advancing _trackedFrameCartesian to t(N) = pNext.
  f.parts.tracking._getTrackedFramePosition = () => {
    worldMs += 100;
    f.state._trackedFrameGeo = {
      longitude: 0,
      latitude: 0,
      altitude: 720_000,
      atMs: worldMs,
    };
    f.state._trackedFrameCartesian.x = pNext.x;
    f.state._trackedFrameCartesian.y = pNext.y;
    f.state._trackedFrameCartesian.z = pNext.z;
    f.state._trackedFrameNumber = f.parts.rendering._drawnFrameNumber();
    return f.state._trackedFrameGeo;
  };
  // Follow camera read pPrev on the previous frame; now tick runs!
  f.state._trackedFrameNumber = f.parts.rendering._drawnFrameNumber();
  f.state._trackedCameraReadFrame = f.parts.rendering._drawnFrameNumber();
  f.parts.rendering._showOrbitPath(SAT, TRACKED_ORBIT_COLOR);
  f.state._lastRingRotation = Date.now();
  // Place camera 20 km from Cryosat (inside smooth 2000 km & close-up fade [35 km, 10 km]).
  const dirLen = Math.hypot(pPrev.x, pPrev.y, pPrev.z);
  f.camera.setPose({
    position: {
      x: pPrev.x + (pPrev.x / dirLen) * 20_000,
      y: pPrev.y + (pPrev.y / dirLen) * 20_000,
      z: pPrev.z + (pPrev.z / dirLen) * 20_000,
    },
    fovy: Math.PI / 3,
  });

  f.tick();

  // Drawn tracked dot, hidden catalog point, and focus target MUST all match pPrev (NOT pNext!).
  const drawnPos = f.parts.rendering._trackedDrawnPosition();
  const pointPos = f.parts.rendering._pointPosition(SAT);
  assert.deepEqual(
    drawnPos,
    pPrev,
    'tracked dot stays at follow camera instant pPrev',
  );
  assert.deepEqual(
    pointPos,
    pPrev,
    'hidden catalog point welded to drawn instant pPrev',
  );
  assert.deepEqual(
    focusPublished.at(-1),
    pPrev,
    'focus rectangle welded to drawn instant pPrev',
  );

  // Orbit ring dimmed smoothly inside [10 km, 35 km] (between 20% floor and 60% full).
  const ringAlphaAt20km = f.ring(SAT).style.color[3];
  assert.ok(
    ringAlphaAt20km > 0.2 && ringAlphaAt20km < 0.55,
    `non-station tracked orbit ring dims cleanly at 20 km (alpha ${ringAlphaAt20km.toFixed(3)})`,
  );

  // Move right up to 500 m: ring stays visible at the persistent ~20% opacity floor instead of vanishing.
  f.camera.setPose({
    position: {
      x: pPrev.x + (pPrev.x / dirLen) * 500,
      y: pPrev.y + (pPrev.y / dirLen) * 500,
      z: pPrev.z + (pPrev.z / dirLen) * 500,
    },
    fovy: Math.PI / 3,
  });
  f.state._trackedCameraReadFrame = f.parts.rendering._drawnFrameNumber();
  f.tick();
  const ringAlphaAt500m = f.ring(SAT).style.color[3];
  assert.equal(f.ring(SAT).show, true);
  assert.ok(
    Math.abs(ringAlphaAt500m - 0.6 * ORBIT_CLOSE_ALPHA_FLOOR) < 1e-6,
    `non-station tracked orbit ring holds persistent ~20% floor at 500 m (got ${ringAlphaAt500m.toFixed(3)})`,
  );

  // Advance world clock by 200 ms (< 1 Hz timer) and tick again: ring rotates smoothly every frame.
  const ringPos0 = Array.from(f.ring(SAT).positions.slice(0, 3));
  worldMs += 200;
  f.state._trackedFrameGeo.atMs = worldMs;
  f.state._trackedCameraReadFrame = f.parts.rendering._drawnFrameNumber();
  f.tick();
  const ringPos1 = Array.from(f.ring(SAT).positions.slice(0, 3));
  const ringMoved = Math.hypot(
    ringPos1[0] - ringPos0[0],
    ringPos1[1] - ringPos0[1],
    ringPos1[2] - ringPos0[2],
  );
  assert.ok(
    ringMoved > 10,
    `non-station tracked orbit ring rotates smoothly per frame (moved ${ringMoved.toFixed(1)} m)`,
  );

  // Tracked dot alpha fade preserves original base colour on restore.
  f.parts.rendering._setTrackedDotAlphaFactor(0);
  assert.equal(f.trackedDot().color[3], 0);
  f.parts.rendering._setTrackedDotAlphaFactor(1);
  assert.deepEqual(f.trackedDot().color, POINT_STYLES.visual.color);
});

test('the companion revision moves exactly when the companions the model suppresses change', (t) => {
  const f = fixture(t);
  let seen = f.model._companionRevision();
  assert.equal(seen, 0, 'nothing handed yet');
  /** Whether the revision moved since the last look. */
  const moved = () => {
    const now = f.model._companionRevision();
    const changed = now !== seen;
    seen = now;
    return changed;
  };

  // Docked at globe range: the companion is handed over.
  f.cameraAt(22_000_000);
  f.tick();
  assert.equal(f.model._suppressesCompanion(COMPANION), true);
  assert.equal(moved(), true, 'handed over');
  f.tick();
  f.tick();
  assert.equal(moved(), false, 'the same companions: no change');

  // The station hidden: the companion is given back, once.
  let stationVisible = false;
  f.parts.controls._pointVisible = (id) =>
    id === STATION ? stationVisible : true;
  f.tick();
  assert.equal(f.model._suppressesCompanion(COMPANION), false);
  assert.equal(moved(), true, 'given back');
  f.tick();
  assert.equal(moved(), false, 'nothing left to give back');
  stationVisible = true;
  f.tick();
  assert.equal(moved(), true, 'handed over again');

  // The companion undocks (about 20 km off), then docks again.
  const elements = f.state._catalog.get(COMPANION).satrec;
  f.state._catalog.get(COMPANION).satrec = twoline2satrec(
    '1 25544U 98067A   08264.51782528 -.00002182  00000-0 -11606-4 0  2927',
    '2 25544  51.6416 247.4627 0006703 130.5360 325.1988 15.72125391563537',
  );
  f.tick();
  assert.equal(f.model._suppressesCompanion(COMPANION), false);
  assert.equal(moved(), true, 'undocked: given back');
  f.state._catalog.get(COMPANION).satrec = elements;
  f.tick();
  assert.equal(moved(), true, 'docked again');

  // A rebuild without the companion: it is pruned.
  f.parts.rendering._removePoint(COMPANION);
  f.state._catalog.delete(COMPANION);
  f.state._catalogRevision = (f.state._catalogRevision || 0) + 1;
  f.model._reconcileCompanions();
  assert.equal(f.model._suppressesCompanion(COMPANION), false);
  assert.equal(moved(), true, 'pruned');

  // A rebuild with another companion.
  const NEW_COMPANION = 59001;
  f.state._catalog.delete(COMPANION);
  f.state._catalog.set(NEW_COMPANION, {
    satrec: ISS,
    group: 'stations',
    name: 'CREW DRAGON',
  });
  f.parts.rendering._addPoint(NEW_COMPANION, f.stationPos, POINT_STYLES.iss);
  f.state._catalogRevision = (f.state._catalogRevision || 0) + 1;
  f.model._reconcileCompanions();
  assert.equal(f.model._suppressesCompanion(NEW_COMPANION), true);
  assert.equal(moved(), true, 'the new one handed over');
  f.model._reconcileCompanions();
  assert.equal(moved(), false, 'reconciled again: no change');

  // The layer off: every companion given back, once.
  f.state._enabled = false;
  f.model._updateStationModel();
  assert.equal(f.model._suppressesCompanion(NEW_COMPANION), false);
  assert.equal(moved(), true, 'released');
  f.model._updateStationModel();
  assert.equal(moved(), false, 'nothing held: no change');
});
