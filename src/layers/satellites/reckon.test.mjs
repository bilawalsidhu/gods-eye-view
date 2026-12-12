// src/layers/satellites/reckon.test.mjs — every frame each shown point moves
// to where its satellite is at the world time; samples are taken again when
// time has moved far from them, and dense extras are sampled faster the
// faster time plays.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { twoline2satrec } from 'satellite.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { worldClock } from '../../time/worldClock.js';
import { createCatalog } from './catalog.js';
import { createOrbits } from './orbits.js';
import { createRendering } from './rendering.js';
import { createState } from './state.js';
import { sampleOrbit } from './motion.js';
import {
  SPOTLIGHT_MATCH_RGBA,
  SPOTLIGHT_MATCH_SCALE_FACTOR,
} from '../../data/spotlight.js';
import {
  CORE_REFRESH_FRAMES,
  CORE_ROUND_ROBIN_THRESHOLD,
  CORE_SAMPLES_PER_FRAME_MAX,
  DENSE_REFRESH_FRAMES,
  DENSE_SAMPLES_PER_FRAME_MAX,
  ORBIT_RECKON_LIMIT_MS,
  ORBIT_SAMPLE_HORIZON_MS,
  POINT_STYLES,
} from './policy.js';

const ISS = twoline2satrec(
  '1 25544U 98067A   08264.51782528 -.00002182  00000-0 -11606-4 0  2927',
  '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.72125391563537',
);
const AT_MS = Date.UTC(2008, 8, 20, 12, 30, 0);
const orbits = createOrbits({ state: {}, services: {}, parts: {} });

/** A dot's point item that counts moves (a write of its `pos`). */
function point(show = true) {
  let x = 0;
  const item = {
    show,
    writes: 0,
    pos: { y: 0, z: 0 },
    get position() {
      return item.pos;
    },
  };
  Object.defineProperty(item.pos, 'x', {
    enumerable: true,
    get: () => x,
    set(value) {
      item.writes++;
      x = value;
    },
  });
  return item;
}

function scene(entries, { tracked = null } = {}) {
  const state = {
    _points: new Map(),
    _catalog: new Map(),
    _trackedNorad: tracked,
    _denseIds: [],
    _denseCursor: 0,
  };
  for (const [id, entry] of Object.entries(entries)) {
    state._points.set(id, entry.point);
    state._catalog.set(id, { satrec: ISS, group: 'core', ...entry.sat });
  }
  const rendering = createRendering({
    state,
    services: { focus: {} },
    parts: {},
  });
  return { state, rendering };
}

function sgp4At(atMs) {
  const pos = orbits.propagatePosition(ISS, new Date(atMs));
  return Cesium.Cartesian3.fromDegrees(
    pos.longitude,
    pos.latitude,
    pos.altitude,
  );
}

test('a shown point moves to its satellite at the world time; hidden and tracked ones do not', () => {
  const shown = point();
  const hidden = point(false);
  const tracked = point();
  const { rendering } = scene(
    {
      shown: { point: shown },
      hidden: { point: hidden },
      tracked: { point: tracked },
    },
    { tracked: 'tracked' },
  );
  rendering._reckonPoints(AT_MS);
  assert.ok(Cesium.Cartesian3.distance(shown.position, sgp4At(AT_MS)) < 1);
  assert.equal(hidden.writes, 0);
  assert.equal(tracked.writes, 0);
  // The same time again (the clock paused): nothing is written.
  rendering._reckonPoints(AT_MS);
  assert.equal(shown.writes, 1);
  // Shown while paused, a hidden point moves at once.
  hidden.show = true;
  rendering._reckonPoints(AT_MS);
  assert.equal(hidden.writes, 1);
});

test('between samples the point keeps to the track; far from its sample, a core satellite is sampled again', () => {
  const p = point();
  const { state, rendering } = scene({ iss: { point: p } });
  rendering._reckonPoints(AT_MS);
  const sample = state._catalog.get('iss').orbitSample;
  assert.equal(sample[0], AT_MS);
  // Within the horizon the same sample moves it on.
  const soon = AT_MS + ORBIT_SAMPLE_HORIZON_MS / 2;
  rendering._reckonPoints(soon);
  assert.equal(state._catalog.get('iss').orbitSample[0], AT_MS);
  assert.ok(Cesium.Cartesian3.distance(p.position, sgp4At(soon)) < 5);
  // A seek an hour back samples it again there.
  const back = AT_MS - 3_600_000;
  rendering._reckonPoints(back);
  assert.equal(state._catalog.get('iss').orbitSample[0], back);
  assert.ok(Cesium.Cartesian3.distance(p.position, sgp4At(back)) < 1);
});

test('a dense extra is left for its round-robin, and stays put once too far from its sample', () => {
  const p = point();
  const { rendering } = scene({
    starlink: {
      point: p,
      sat: { group: 'dense', orbitSample: sampleOrbit(ISS, AT_MS) },
    },
  });
  rendering._reckonPoints(AT_MS + ORBIT_SAMPLE_HORIZON_MS * 2);
  assert.equal(p.writes, 1, 'reckoned from its own sample');
  rendering._reckonPoints(AT_MS + ORBIT_RECKON_LIMIT_MS + 1);
  assert.equal(p.writes, 1, 'too far: left where it is');
});

test('the dense slice grows with how fast the world time moves, up to its cap', () => {
  const sampled = (count, worldStepMs) => {
    const state = {
      _denseIds: [],
      _denseCursor: 0,
      _catalog: new Map(),
      _trackedNorad: null,
      now: () => AT_MS,
    };
    for (let i = 0; i < count; i++) {
      state._denseIds.push(String(i));
      state._catalog.set(String(i), { satrec: ISS, group: 'dense' });
    }
    createCatalog({
      state,
      services: {},
      parts: {},
      source: {},
    })._propagateDenseChunk(worldStepMs);
    return [...state._catalog.values()].filter((sat) => sat.orbitSample).length;
  };
  // Real time: the set over DENSE_REFRESH_FRAMES frames.
  assert.equal(sampled(3000, 16), Math.ceil(3000 / DENSE_REFRESH_FRAMES));
  // A tenth of the horizon a frame: a tenth of the set.
  assert.equal(sampled(3000, ORBIT_SAMPLE_HORIZON_MS / 10), 300);
  // A seek, or the first frame: as many as the cap allows.
  assert.equal(sampled(3000, Number.NaN), DENSE_SAMPLES_PER_FRAME_MAX);
  assert.equal(sampled(1000, -ORBIT_SAMPLE_HORIZON_MS * 5), 1000);
});

test('expanded core catalogs round-robin SGP4 samples when playing, do zero work when paused, and still honor seeks', () => {
  const sampled = (count, worldStepMs) => {
    const state = {
      _coreIds: [],
      _coreCursor: 0,
      _points: new Map(),
      _catalog: new Map(),
      _trackedNorad: null,
      now: () => AT_MS,
    };
    for (let i = 0; i < count; i++) {
      state._coreIds.push(i);
      state._points.set(i, point(true));
      state._catalog.set(i, { satrec: ISS, group: 'oneweb' });
    }
    const rendering = createRendering({
      state,
      services: { focus: {} },
      parts: {},
    });
    rendering._propagateCoreChunk(worldStepMs);
    return [...state._catalog.values()].filter((sat) => sat.orbitSample).length;
  };
  // Paused (worldStepMs === 0): zero SGP4 samples.
  assert.equal(sampled(3000, 0), 0);
  // Playing real time above threshold: bounded round-robin slice.
  assert.ok(3000 > CORE_ROUND_ROBIN_THRESHOLD);
  assert.equal(sampled(3000, 16), Math.ceil(3000 / CORE_REFRESH_FRAMES));
  // Fast playback / seek scales up to CORE_SAMPLES_PER_FRAME_MAX.
  assert.equal(
    sampled(3000, ORBIT_SAMPLE_HORIZON_MS * 2),
    CORE_SAMPLES_PER_FRAME_MAX,
  );

  // Full-tick seek regression: with 3,500 visible core satellites, a 1-hour seek
  // followed by pause must cap total SGP4 samples across BOTH _propagateCoreChunk
  // and _reckonPoints({ roundRobinCore: true }) to CORE_SAMPLES_PER_FRAME_MAX per
  // tick, converge every visible dot over subsequent paused ticks, and then drop
  // back to 0 samples once converged.
  const seekAt = AT_MS + 3_600_000;
  let nowMs = AT_MS;
  const count = 3500;
  const state = {
    _coreIds: [],
    _coreCursor: 0,
    _points: new Map(),
    _catalog: new Map(),
    _trackedNorad: null,
    now: () => nowMs,
  };
  for (let i = 0; i < count; i++) {
    state._coreIds.push(i);
    state._points.set(i, point(true));
    state._catalog.set(i, {
      satrec: ISS,
      group: 'oneweb',
      orbitSample: sampleOrbit(ISS, AT_MS),
    });
  }
  const rendering = createRendering({
    state,
    services: { focus: {} },
    parts: {},
  });
  nowMs = seekAt;
  const tick1Sampled = rendering._propagateCoreChunk(3_600_000);
  rendering._reckonPoints(seekAt, { roundRobinCore: true });
  const totalAtSeekAfterTick1 = [...state._catalog.values()].filter(
    (sat) => sat.orbitSample[0] === seekAt,
  ).length;
  assert.equal(tick1Sampled, CORE_SAMPLES_PER_FRAME_MAX);
  assert.equal(
    totalAtSeekAfterTick1,
    CORE_SAMPLES_PER_FRAME_MAX,
    '_reckonPoints must not bypass the 400-sample budget on seek',
  );

  // Subsequent paused ticks (worldStepMs === 0) finish converging all 3,500 dots.
  let pausedTicks = 0;
  while (pausedTicks < 20) {
    const n = rendering._propagateCoreChunk(0);
    rendering._reckonPoints(seekAt, { roundRobinCore: true });
    if (n === 0) break;
    assert.ok(n <= CORE_SAMPLES_PER_FRAME_MAX);
    pausedTicks++;
  }
  assert.equal(
    pausedTicks,
    Math.ceil(
      (count - CORE_SAMPLES_PER_FRAME_MAX) / CORE_SAMPLES_PER_FRAME_MAX,
    ),
  );
  const expectedPos = sgp4At(seekAt);
  for (const [id, p] of state._points) {
    assert.equal(
      state._catalog.get(id).orbitSample[0],
      seekAt,
      `satellite ${id} converged to sought epoch`,
    );
    assert.ok(
      Cesium.Cartesian3.distance(p.position, expectedPos) < 1,
      `satellite ${id} dot positioned at sought epoch`,
    );
  }
  // Once converged, paused ticks do 0 SGP4 samples.
  assert.equal(rendering._propagateCoreChunk(0), 0);
});

/** Drive the real preRender callback and render pace with a paused clock. */
function pausedScene(t, count) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  worldClock.seek(AT_MS);
  t.after(() => worldClock.goLive());
  let heldFps = 0;
  const request = t.mock.fn();
  const services = {
    overlays: {},
    focus: {
      focusNowMs: (ms) => ms,
      getFocusTarget: () => null,
      focusPassIsNeeded: () => false,
    },
    render: {
      holdContinuousRender: (_, { maxFps }) => (heldFps = maxFps),
      releaseContinuousRender: () => (heldFps = 0),
      governorRequestRender: request,
    },
  };
  const state = createState({ services });
  state._enabled = true;
  state._params.showOrbits = false;
  state._lastReckonMs = AT_MS;
  state._viewer = {};
  const { unbind } = bindFakeDraw(state._viewer, {
    camera: { pose: () => ({ position: { x: 7_020_000, y: 0, z: 0 } }) },
  });
  t.after(unbind);
  const focus = t.mock.fn();
  const parts = {
    orbits,
    catalog: { _propagateDenseChunk() {} },
    stationPanel: { _syncStationPanel() {} },
    tracking: {
      _getTrackedFramePosition: () => state._trackedFrameGeo,
      _publishTrackedFocusAt: focus,
    },
  };
  const rendering = createRendering({ state, services, parts });
  rendering._attach(state._viewer);
  for (let id = 1; id <= count; id++) {
    state._coreIds.push(id);
    state._catalog.set(id, {
      satrec: ISS,
      group: 'visual',
      orbitSample: sampleOrbit(ISS, AT_MS),
    });
    rendering._addPoint(id, { x: 0, y: 0, z: 0 }, POINT_STYLES.visual);
  }
  rendering._flushPoints();
  rendering._startPace();
  t.after(() => rendering._stopPace());
  request.mock.resetCalls();
  function observe(set) {
    const { upsert } = set;
    return t.mock.method(set, 'upsert', (items, options) => {
      upsert(items, options);
      if (options?.requestRender !== false) request();
    }).mock;
  }
  return {
    state,
    rendering,
    tick: rendering._preRenderTick,
    heldFps: () => heldFps,
    request,
    focus,
    points: observe(state._sets.points),
    tracked: observe(state._sets.tracked),
    rings: observe(state._sets.rings),
  };
}

test('paused tracking never requests its next frame and keeps the original dot current for untracking', (t) => {
  const f = pausedScene(t, 1);
  const { state, rendering } = f;
  const pos = { x: 7e6, y: 0, z: 0 };
  const original = rendering._pointPosition(1);
  state._trackedNorad = 1;
  state._trackedFrameGeo = { atMs: AT_MS };
  rendering._hidePoint(1);
  rendering._addTrackedEntity({
    position: () => pos,
    color: POINT_STYLES.visual.color,
  });
  for (let i = 0; i < 60; i++) f.tick();
  assert.equal(f.request.mock.callCount(), 0);
  assert.equal(f.heldFps(), 0);
  for (const writes of [f.tracked, f.points]) {
    assert.equal(writes.callCount(), 1);
    assert.equal(writes.calls[0].arguments[1]?.requestRender, false);
  }
  // Up close, the ring turns at the tracked dot's drawn epoch between 1 Hz updates.
  state._params.showOrbits = true;
  state._lastRingRotation = Infinity;
  rendering._showOrbitPath(1);
  assert.equal(f.request.mock.callCount(), 1);
  worldClock.seek(AT_MS + 1000);
  worldClock.play();
  pos.y += 100;
  state._trackedFrameGeo = { atMs: AT_MS + 1000 };
  f.tick();
  assert.equal(
    f.request.mock.callCount(),
    1,
    'moving dots and ring do not request another frame',
  );
  assert.ok(f.heldFps() > 0, 'active tracking is paced');
  assert.equal(f.rings.calls.at(-1).arguments[1].requestRender, false);
  assert.equal(state._orbitPaths.get(1).lastRotatedMs, AT_MS + 1000);
  assert.deepEqual(original, pos);
  assert.deepEqual(f.focus.mock.calls.at(-1).arguments[0], pos);
  assert.deepEqual(rendering._trackedDotState(), { pos, atMs: AT_MS + 1000 });
  rendering._removeTrackedEntity();
  state._trackedNorad = null;
  rendering._restorePoint(1, POINT_STYLES.visual);
  rendering._flushPoints();
  const [restored] = f.points.calls.at(-1).arguments[0];
  assert.equal(restored.show, true);
  assert.deepEqual(restored.pos, pos);
});

test('ordinary point writes request a frame only outside preRender', (t) => {
  const { rendering, tick, request, points } = pausedScene(t, 1);
  tick();
  assert.equal(points.calls[0].arguments[1]?.requestRender, false);
  assert.equal(request.mock.callCount(), 0);
  rendering._movePoint(1, { x: 7e6, y: 1, z: 2 });
  rendering._syncSpotlight();
  assert.equal(points.callCount(), 2);
  assert.equal(request.mock.callCount(), 1);
});

test('one invalid mean motion cannot restart a paused core seek', (t) => {
  const { state, tick, points, heldFps } = pausedScene(t, 1600);
  const bad = state._catalog.get(1);
  bad.satrec = { ...ISS, no: -1 };
  const seek = AT_MS + 3_600_000;
  worldClock.seek(seek);
  for (let i = 0; i < 4; i++) tick();
  assert.equal(bad.orbitSample[0], AT_MS);
  assert.ok(bad.satrec.error, 'SGP4 attempted the invalid TLE');
  for (const [id, sat] of state._catalog) {
    if (id !== 1) assert.equal(sat.orbitSample[0], seek);
  }
  assert.deepEqual(
    points.calls.map((call) => call.arguments[0].length),
    [399, 400, 400, 400],
  );
  bad.satrec.error = 0;
  for (let i = 0; i < 16; i++) tick();
  assert.equal(points.callCount(), 4, 'no repeat samples of valid satellites');
  assert.equal(bad.satrec.error, 0, 'no retry at the same epoch');
  assert.equal(heldFps(), 0);
  worldClock.seek(seek + 500);
  tick();
  assert.equal(
    heldFps(),
    0,
    'a small clock step respects the failed ID backoff',
  );
  bad.satrec = ISS;
  worldClock.seek(seek + 1000);
  tick();
  tick();
  assert.equal(bad.orbitSample[0], seek + 1000, 'replacement elements recover');
});

test('hiding points suspends a paused seek and releases the hold until reveal', (t) => {
  const { state, rendering, tick, heldFps, points } = pausedScene(t, 1600);
  const seek = AT_MS + 3_600_000;
  worldClock.seek(seek);
  tick();
  assert.equal(heldFps(), 20);
  state._params.showPoints = false;
  rendering._setPointsShown(false);
  assert.equal(heldFps(), 0);
  for (let i = 0; i < 20; i++) tick();
  assert.equal(heldFps(), 0);
  assert.equal(points.callCount(), 1);
  state._params.showPoints = true;
  rendering._setPointsShown(true);
  tick();
  assert.equal(heldFps(), 20);
  for (let i = 0; i < 16; i++) tick();
  assert.equal(heldFps(), 0);
  assert.deepEqual(
    points.calls.map((call) => call.arguments[0].length),
    [400, 400, 400, 400],
  );
  for (const sat of state._catalog.values())
    assert.equal(sat.orbitSample[0], seek);
});

test('selecting a GNSS satellite emphasizes visible same-constellation siblings while yielding to Spotlight and hidden states', () => {
  const makePt = (show = true) => ({
    show,
    pixelSize: 4,
    _basePixelSize: 4,
    color: [0.3, 0.7, 1, 1],
    _baseColor: [0.3, 0.7, 1, 1],
    outlineColor: [0, 0, 0, 0.5],
    _baseOutline: [0, 0, 0, 0.5],
    outlineWidth: 0,
    _baseOutlineWidth: 0,
    _focusAlpha: 0.4,
    _spotlightHighlighted: false,
  });
  const gps1 = makePt(true);
  const gps2 = makePt(true);
  const gpsHidden = makePt(false);
  const gpsSpotlight = makePt(true);
  gpsSpotlight._spotlightHighlighted = true;
  const beidou1 = makePt(true);
  const beidou2 = makePt(true);
  const starlink1 = makePt(true);
  const state = {
    _points: new Map([
      [1, gps1],
      [2, gps2],
      [3, gpsHidden],
      [4, gpsSpotlight],
      [5, beidou1],
      [6, beidou2],
      [7, starlink1],
    ]),
    _catalog: new Map([
      [1, { satrec: ISS, constellation: 'gps' }],
      [2, { satrec: ISS, constellation: 'gps' }],
      [3, { satrec: ISS, constellation: 'gps' }],
      [4, { satrec: ISS, constellation: 'gps' }],
      [5, { satrec: ISS, constellation: 'beidou' }],
      [6, { satrec: ISS, constellation: 'beidou' }],
      [7, { satrec: ISS, constellation: 'starlink' }],
    ]),
    _trackedNorad: 1,
    _constellationHighlight: null,
  };
  const rendering = createRendering({
    state,
    services: { focus: {} },
    parts: {},
  });

  // Track GPS #1 -> GPS #2 highlighted (bold scale + luminous halo), non-constellation
  // satellites gently dimmed (~0.28 alpha), tracked #1 excluded, hidden stays hidden,
  // Spotlight retains precedence.
  rendering._setConstellationHighlight('gps');
  assert.equal(state._constellationHighlight, 'gps');
  assert.equal(Boolean(gps1._constellationHighlighted), false);
  assert.equal(gps2._constellationHighlighted, true);
  assert.ok(gps2.pixelSize >= 4 * 1.8, 'sibling dot scales prominently');
  assert.equal(gps2.color[3], 1, 'sibling shines at full alpha');
  assert.ok(gps2.outlineWidth >= 2.5, 'sibling gains crisp halo outline');
  assert.equal(gpsHidden.show, false, 'hidden sibling stays hidden');
  assert.equal(
    gpsSpotlight.pixelSize,
    4 * SPOTLIGHT_MATCH_SCALE_FACTOR,
    'Spotlight highlight keeps its own scale over GNSS sibling emphasis',
  );
  assert.equal(
    gpsSpotlight.outlineWidth,
    0,
    'Spotlight highlight is not given GNSS sibling outline',
  );
  assert.equal(
    gpsSpotlight.color[0],
    SPOTLIGHT_MATCH_RGBA[0],
    'Spotlight highlight keeps its gold color over GNSS sibling emphasis',
  );
  assert.equal(Boolean(beidou1._constellationHighlighted), false);
  assert.ok(
    starlink1.color[3] <= 0.35 && starlink1.color[3] >= 0.2,
    `non-constellation satellite gently dimmed while GNSS active (got ${starlink1.color[3]})`,
  );
  assert.ok(
    beidou1.color[3] <= 0.35 && beidou1.color[3] >= 0.2,
    'other GNSS constellations dim while GPS is selected',
  );

  // Switch to BeiDou #5 -> GPS #2 dims, BeiDou #6 highlights.
  state._trackedNorad = 5;
  rendering._setConstellationHighlight('beidou');
  assert.equal(Boolean(gps2._constellationHighlighted), false);
  assert.equal(gps2.pixelSize, 4);
  assert.equal(gps2.outlineWidth, 0);
  assert.ok(
    gps2.color[3] <= 0.35,
    'former GPS sibling dims when switching to BeiDou',
  );
  assert.equal(Boolean(beidou1._constellationHighlighted), false);
  assert.equal(beidou2._constellationHighlighted, true);
  assert.ok(beidou2.pixelSize >= 4 * 1.8);
  assert.equal(beidou2.color[3], 1);

  // Switch to non-GNSS (Starlink #7) -> clears completely and restores full alpha on all points.
  state._trackedNorad = 7;
  rendering._setConstellationHighlight('starlink');
  assert.equal(state._constellationHighlight, null);
  assert.equal(Boolean(beidou2._constellationHighlighted), false);
  assert.equal(beidou2.pixelSize, 4);
  assert.equal(beidou2.outlineWidth, 0);
  assert.equal(
    beidou2.color[3],
    0.4,
    'restores point to its exact prior focus alpha on deselect',
  );
  assert.equal(
    starlink1.color[3],
    0.4,
    'non-constellation satellites restore cleanly on deselect',
  );
});
