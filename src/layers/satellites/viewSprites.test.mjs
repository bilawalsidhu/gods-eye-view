import assert from 'node:assert/strict';
import test from 'node:test';
import { gstime } from 'satellite.js';
import {
  advanceDissolveTrack,
  BUDGET_DISSOLVE_MS,
  createSatelliteViewSprites,
  logDistanceWeight,
  MAX_SPRITE_PX,
  MIN_SPRITE_PX,
  NEARBY_DEBRIS_MAX_M,
  NEARBY_DENSE_MAX_M,
  NEARBY_PAYLOAD_MAX_M,
  NEARBY_SPRITE_BUDGET,
  NEARBY_STARLINK_MAX_M,
  satelliteSpriteColor,
  satelliteSpriteDistanceWeight,
  satelliteSpriteSizePx,
  satelliteVelocityCourseDeg,
  STATION_HANDOFF_SPRITE_PX,
  STATION_SPRITE_MAX_M,
  stationHandoffModelPx,
} from './viewSprites.js';
import { bindRenderer } from '../../render/rendererOf.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import * as focusDeemphasis from '../../data/focusDeemphasis.js';
import {
  ISS_MODEL_MAX_DISTANCE_M,
  ISS_NORAD,
  POINT_STYLES,
  TIANGONG_NORAD,
} from './policy.js';
import { createRendering } from './rendering.js';
import { stationFlightAxes } from './stationModel.js';
import {
  SPOTLIGHT_MATCH_RGBA,
  SPOTLIGHT_MATCH_SCALE_FACTOR,
  applySpotlight,
  clearSpotlight,
  getSpotlightLiveCount,
  setSpotlight,
} from '../../data/spotlight.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { worldClock } from '../../time/worldClock.js';
import { Session } from 'node:inspector/promises';
import { predictableTests } from '../../testSupport/predictableV8.mjs';

// Sampled in a predictable V8 of its own (testSupport/predictableV8.mjs).
const allocationTest = predictableTests(import.meta.url);

test('satelliteVelocityCourseDeg agrees with stationFlightAxes forward within 0.5 deg across inclinations', () => {
  // Test equatorial, ISS-like (51.6 deg), and polar orbits across longitudes.
  const R = 6_791_000;
  const cases = [
    // Equatorial eastward over (0, 0)
    {
      pos: { x: R, y: 0, z: 0 },
      vel: { x: 0, y: 7660, z: 0 },
      expectedDeg: 90,
    },
    // Polar northward over (0, 0)
    { pos: { x: R, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 7660 }, expectedDeg: 0 },
    // Polar southward over (0, 90E)
    {
      pos: { x: 0, y: R, z: 0 },
      vel: { x: 0, y: 0, z: -7660 },
      expectedDeg: 180,
    },
    // ISS-like northeastward at 51.6 deg inclination over (0, 0)
    {
      pos: { x: R, y: 0, z: 0 },
      vel: {
        x: 0,
        y: 7660 * Math.cos((51.6 * Math.PI) / 180),
        z: 7660 * Math.sin((51.6 * Math.PI) / 180),
      },
      expectedDeg: 90 - 51.6,
    },
  ];
  for (const { pos, vel, expectedDeg } of cases) {
    const courseDeg = satelliteVelocityCourseDeg(pos, vel);
    const rad = (courseDeg * Math.PI) / 180;
    const axes = stationFlightAxes(pos, vel);
    const hx = -pos.y;
    const hy = pos.x;
    const hLen = Math.hypot(hx, hy);
    const east = [hx / hLen, hy / hLen, 0];
    const up = axes.z;
    const north = [
      up[1] * east[2] - up[2] * east[1],
      up[2] * east[0] - up[0] * east[2],
      up[0] * east[1] - up[1] * east[0],
    ];
    const reconstructedFwd = [
      east[0] * Math.sin(rad) + north[0] * Math.cos(rad),
      east[1] * Math.sin(rad) + north[1] * Math.cos(rad),
      east[2] * Math.sin(rad) + north[2] * Math.cos(rad),
    ];
    const dot =
      reconstructedFwd[0] * axes.x[0] +
      reconstructedFwd[1] * axes.x[1] +
      reconstructedFwd[2] * axes.x[2];
    const angleErrDeg =
      (Math.acos(Math.min(1, Math.max(-1, dot))) * 180) / Math.PI;
    assert.ok(
      angleErrDeg < 0.5,
      `view forward matches stationFlightAxes within 0.5 deg (got ${angleErrDeg.toFixed(4)} deg)`,
    );
    const diff = Math.abs(((courseDeg - expectedDeg + 540) % 360) - 180);
    assert.ok(
      diff < 0.5,
      `course ${courseDeg.toFixed(2)} matches expected ${expectedDeg.toFixed(2)}`,
    );
  }
});

test('distance weights enforce strict anti-soup bands per class', () => {
  assert.equal(
    satelliteSpriteDistanceWeight({
      noradId: ISS_NORAD,
      satelliteClass: 'stations',
      distanceM: 5_000_000,
      tracked: false,
    }),
    0,
  );
  assert.equal(
    satelliteSpriteDistanceWeight({
      noradId: TIANGONG_NORAD,
      satelliteClass: 'stations',
      distanceM: 2_500_000,
      tracked: false,
    }),
    1,
  );
  // Starlink admits inside 1,000 km (full by 800 km); debris stays dots past 300 km.
  assert.equal(
    satelliteSpriteDistanceWeight({
      noradId: 50001,
      satelliteClass: 'starlink',
      distanceM: 1_100_000,
      tracked: false,
    }),
    0,
  );
  assert.equal(
    satelliteSpriteDistanceWeight({
      noradId: 50001,
      satelliteClass: 'starlink',
      distanceM: 700_000,
      tracked: false,
    }),
    1,
  );
  assert.equal(
    satelliteSpriteDistanceWeight({
      noradId: 50002,
      satelliteClass: 'debris',
      distanceM: 400_000,
      tracked: false,
    }),
    0,
  );
  assert.equal(
    satelliteSpriteDistanceWeight({
      noradId: 50002,
      satelliteClass: 'debris',
      distanceM: 200_000,
      tracked: false,
    }),
    1,
  );
  // Payloads (imaging/telecom/probes) admit inside 2,500 km.
  assert.equal(
    satelliteSpriteDistanceWeight({
      noradId: 40001,
      satelliteClass: 'imaging',
      distanceM: 2_600_000,
      tracked: false,
    }),
    0,
  );
  assert.equal(
    satelliteSpriteDistanceWeight({
      noradId: 40001,
      satelliteClass: 'imaging',
      distanceM: 1_500_000,
      tracked: false,
    }),
    1,
  );
  // Tracked satellite always gets weight 1 at any distance.
  assert.equal(
    satelliteSpriteDistanceWeight({
      noradId: 50001,
      satelliteClass: 'starlink',
      distanceM: 20_000_000,
      tracked: true,
    }),
    1,
  );
  assert.equal(NEARBY_SPRITE_BUDGET, 48);
  assert.equal(NEARBY_STARLINK_MAX_M, 1_000_000);
  assert.equal(NEARBY_DEBRIS_MAX_M, 300_000);
  assert.equal(NEARBY_DENSE_MAX_M, 300_000);
  assert.equal(NEARBY_PAYLOAD_MAX_M, 2_500_000);
});

test('sprite sizes grow smoothly, stay within [12, 64] px for nearby, and stations meet GLB at 64 px native cell', () => {
  const issFar = satelliteSpriteSizePx({
    subject: 'iss',
    distanceM: STATION_SPRITE_MAX_M,
    dotDrawnPx: 16,
    isStation: true,
  });
  const issNear = satelliteSpriteSizePx({
    subject: 'iss',
    distanceM: ISS_MODEL_MAX_DISTANCE_M,
    dotDrawnPx: 18,
    isStation: true,
  });
  const issTrackedNear = satelliteSpriteSizePx({
    subject: 'iss',
    distanceM: ISS_MODEL_MAX_DISTANCE_M,
    dotDrawnPx: 18,
    isStation: true,
    tracked: true,
  });
  const issTrackedFar = satelliteSpriteSizePx({
    subject: 'iss',
    distanceM: STATION_SPRITE_MAX_M,
    dotDrawnPx: 16,
    isStation: true,
    tracked: true,
  });
  assert.ok(Math.abs(issFar - 16 * 1.3) < 1e-6);
  assert.equal(STATION_HANDOFF_SPRITE_PX, 64);
  assert.equal(stationHandoffModelPx(ISS_NORAD), 57);
  assert.equal(stationHandoffModelPx(TIANGONG_NORAD), 58);
  assert.equal(issNear, STATION_HANDOFF_SPRITE_PX);
  assert.equal(
    issTrackedNear,
    STATION_HANDOFF_SPRITE_PX,
    'tracked 1.25x boost eases out to 1.0x at 1,500 km so both meet the GLB at 64 px',
  );
  assert.ok(
    issTrackedFar > issFar * 1.2,
    'tracked station keeps scale boost at outer band edge',
  );
  // If GLB is absent inside 1,500 km, close flyby grows perspectively using 2 * radiusM / fill (~185 m).
  const issFallbackClose = satelliteSpriteSizePx({
    subject: 'iss',
    distanceM: 500,
    mpp: 1.0,
    dotDrawnPx: 18,
    isStation: true,
  });
  assert.ok(
    issFallbackClose > 180,
    `station fallback uses 2 * radiusM / fill (~185 px at 1 m/px, got ${issFallbackClose.toFixed(1)})`,
  );

  // Close approach grows smoothly up to MAX_SPRITE_PX = 64.
  const closeImg = satelliteSpriteSizePx({
    subject: 'imaging',
    distanceM: 500,
    mpp: 0.1,
  });
  assert.equal(closeImg, MAX_SPRITE_PX);
  const farDebris = satelliteSpriteSizePx({
    subject: 'debrisFrag',
    distanceM: 3_000_000,
  });
  assert.ok(farDebris >= MIN_SPRITE_PX);
});

test('tracked catalog subjects are readable across orbits, dense ambient subjects keep their sizes', () => {
  for (const subject of [
    'imaging',
    'telecom',
    'probes',
    'starlink',
    'debrisRB',
    'debrisFrag',
  ]) {
    for (const distanceM of [726_000, 20_200_000, 35_786_000]) {
      const px = satelliteSpriteSizePx({ subject, distanceM, tracked: true });
      assert.ok(
        px >= 60 && px <= 64,
        `${subject} at ${distanceM} m: ${px} CSS px`,
      );
    }
  }
  for (const subject of ['imaging', 'telecom', 'probes']) {
    assert.ok(satelliteSpriteSizePx({ subject, distanceM: 300_000 }) >= 48);
  }
  assert.equal(
    satelliteSpriteSizePx({ subject: 'starlink', distanceM: 300_000 }),
    20,
  );
  assert.equal(
    satelliteSpriteSizePx({ subject: 'debrisFrag', distanceM: 300_000 }),
    17.5,
  );
});

test('ISS stays warm cream across its entire sprite band, classes mix toward white for readability, IR boost is pure white', () => {
  const issFar = satelliteSpriteColor({
    noradId: ISS_NORAD,
    baseColor: [1, 0.267, 0.267, 1],
    distanceM: STATION_SPRITE_MAX_M,
  });
  const issAtGlb = satelliteSpriteColor({
    noradId: ISS_NORAD,
    baseColor: [1, 0.267, 0.267, 1],
    distanceM: ISS_MODEL_MAX_DISTANCE_M,
  });
  assert.deepEqual(
    issFar,
    issAtGlb,
    'ISS keeps one consistent warm cream tint across [4000, 1500 km]',
  );
  assert.ok(
    issAtGlb[1] > 0.95 && issAtGlb[2] > 0.88,
    'warm cream matching untinted GLB',
  );

  const untrackedStarlink = satelliteSpriteColor({
    noradId: 50001,
    baseColor: [0.4, 0.5, 0.6, 1],
    satelliteClass: 'starlink',
    tracked: false,
  });
  assert.ok(
    Math.abs(untrackedStarlink[0] - (0.4 + 0.6 * 0.6)) < 1e-6,
    'starlink sprites mix 60% white for dark-globe legibility',
  );

  const trackedBlue = satelliteSpriteColor({
    noradId: 40001,
    baseColor: [0, 0.5, 1, 1],
    satelliteClass: 'imaging',
    distanceM: 1_000_000,
    tracked: true,
  });
  assert.ok(Math.abs(trackedBlue[0] - 0.4) < 1e-6);
  assert.ok(Math.abs(trackedBlue[1] - 0.7) < 1e-6);

  const ir = satelliteSpriteColor({
    noradId: ISS_NORAD,
    baseColor: [1, 0, 0, 1],
    distanceM: 3_000_000,
    irBoost: true,
  });
  assert.deepEqual(ir, [1, 1, 1, 1]);
});

test('advanceDissolveTrack reverses smoothly from current alpha without jumps', () => {
  const t0 = 10_000;
  const start = advanceDissolveTrack(null, true, BUDGET_DISSOLVE_MS, t0);
  assert.equal(start.alpha, 0);
  const mid = advanceDissolveTrack(start, true, BUDGET_DISSOLVE_MS, t0 + 110);
  assert.ok(Math.abs(mid.alpha - 0.5) < 1e-6);
  const rev = advanceDissolveTrack(mid, false, BUDGET_DISSOLVE_MS, t0 + 110);
  assert.ok(Math.abs(rev.alpha - 0.5) < 1e-6, 'reversal keeps exact alpha');
  const end = advanceDissolveTrack(rev, false, BUDGET_DISSOLVE_MS, t0 + 220);
  assert.equal(end.done, true);
  assert.ok(end.alpha <= 0.001);
});

test('logDistanceWeight is strictly monotonic over log distance', () => {
  assert.equal(logDistanceWeight(2_000_000, 2_500_000, 2_500_000), 0);
  assert.equal(logDistanceWeight(2_000_000, 2_500_000, 2_000_000), 1);
  const a = logDistanceWeight(2_000_000, 2_500_000, 2_400_000);
  const b = logDistanceWeight(2_000_000, 2_500_000, 2_200_000);
  assert.ok(a > 0 && b > a && b < 1);
});

test('createSatelliteViewSprites stays inactive without viewSheets capability', () => {
  const viewer = {};
  bindRenderer(viewer, {
    capabilities: new Set(),
    canvas: { clientHeight: 1000 },
    draw: {
      icons: () => {
        throw new Error('must not allocate icon set');
      },
    },
    camera: {
      pose: () => ({ position: { x: 0, y: 0, z: 0 }, fovy: Math.PI / 3 }),
    },
    frame: { requestRender() {} },
    query: { project: () => ({ x: 500, y: 500 }) },
  });
  const state = {
    _enabled: true,
    _viewer: viewer,
    _params: { showPoints: true },
    _catalog: new Map(),
    _trackedNorad: null,
    now: () => Date.now(),
  };
  const vs = createSatelliteViewSprites({ state, services: {}, parts: {} });
  assert.equal(vs._attach(viewer), false);
  vs._updateViewSprites(1000);
  assert.equal(vs._activeCountForTest(), 0);
});

test('createSatelliteViewSprites enforces declutter, budget, tracked hollow ring, and click picking', () => {
  const viewsRegistered = [];
  const drawn = new Map();
  let setId = null;
  const viewer = {};
  const screenByPos = new Map();
  bindRenderer(viewer, {
    capabilities: new Set(['viewSheets']),
    canvas: { clientHeight: 1000 },
    draw: {
      views(id, sheet) {
        viewsRegistered.push([id, sheet]);
      },
      icons(spec) {
        setId = spec.id;
        return {
          id: spec.id,
          show: true,
          upsert(list) {
            for (const item of list) drawn.set(item.id, item);
          },
          remove(ids) {
            for (const id of ids) drawn.delete(id);
          },
          clear() {
            drawn.clear();
          },
          dispose() {
            drawn.clear();
          },
        };
      },
    },
    camera: {
      pose: () => ({
        position: { x: 6_800_000, y: 0, z: 0 },
        fovy: Math.PI / 3,
      }),
    },
    frame: { requestRender() {} },
    query: {
      project: (pos) => screenByPos.get(pos.x) ?? { x: 500, y: 500 },
    },
  });

  const points = new Map();
  const catalog = new Map();
  // Two nearby imaging satellites overlapping within 10 px on screen (28 px declutter drops the farther one).
  const p1 = { x: 7_300_000, y: 0, z: 0 }; // 500 km away
  const p2 = { x: 7_400_000, y: 0, z: 0 }; // 600 km away, within 10 px on screen
  const p3 = { x: 7_500_000, y: 0, z: 0 }; // 700 km away, 100 px away on screen (admitted)
  screenByPos.set(p1.x, { x: 500, y: 500 });
  screenByPos.set(p2.x, { x: 508, y: 500 });
  screenByPos.set(p3.x, { x: 600, y: 500 });

  for (const [id, pos] of [
    [40001, p1],
    [40002, p2],
    [40003, p3],
  ]) {
    points.set(id, pos);
    catalog.set(id, {
      name: `SAT-${id}`,
      satelliteClass: 'imaging',
      group: 'resource',
    });
  }

  let ring = null;
  const dotAlphas = new Map();
  const state = {
    _enabled: true,
    _viewer: viewer,
    _params: { showPoints: true },
    _catalog: catalog,
    _trackedNorad: 40001,
    _trackedFrameCartesian: p1,
    _trackedFrameGeo: { atMs: 1_000_000 },
    now: () => 1_000_000,
  };
  const parts = {
    controls: {
      _classVisible: () => true,
      _pointStyleFor: () => ({ pixelSize: 6, color: [0.3, 0.85, 1, 1] }),
    },
    rendering: {
      _pointPosition: (id) => points.get(id) ?? null,
      _setPointAlpha: (id, a) => dotAlphas.set(id, a),
      _setTrackedDotRing: (r) => {
        ring = r;
      },
      _movePoint() {},
    },
    stationModels: [],
  };

  const vs = createSatelliteViewSprites({ state, services: {}, parts });
  assert.equal(vs._attach(viewer), true);
  assert.equal(viewsRegistered.length, 1);
  assert.equal(viewsRegistered[0][0], 'satellite-views');

  // Tick at t=0 (starts 220 ms dissolve), then t=300 (fully opaque).
  vs._updateViewSprites(1000);
  vs._updateViewSprites(1300);

  assert.equal(drawn.has('40001'), true, 'tracked satellite drawn as sprite');
  assert.equal(
    drawn.has('40002'),
    false,
    'crowded lower-priority satellite within 28 px stays a dot',
  );
  assert.equal(
    drawn.has('40003'),
    true,
    'un-crowded nearby satellite admitted',
  );
  assert.ok(
    ring && ring.pixelSize > 20,
    'tracked dot becomes hollow white ring around sprite',
  );
  assert.equal(dotAlphas.get(40003), 0, 'admitted nearby dot faded to 0');
  assert.equal(
    vs._hitSpriteId({ set: setId, id: '40003' }),
    40003,
    'hit resolves NORAD id',
  );

  // Spotlight exclude/isolate hide close-range sprites & pick proxies; clear restores.
  setSpotlight({
    mode: 'exclude',
    layers: ['satellites'],
    matchIdsByLayer: { satellites: ['40003'] },
  });
  vs._updateViewSprites(1400);
  assert.equal(drawn.has('40003'), false);
  assert.equal(vs._hitSpriteId({ set: setId, id: '40003' }), null);

  setSpotlight({
    mode: 'isolate',
    layers: ['satellites'],
    matchIdsByLayer: { satellites: ['40001'] },
  });
  vs._updateViewSprites(1500);
  assert.equal(drawn.has('40003'), false);

  clearSpotlight();
  vs._updateViewSprites(1600);
  vs._updateViewSprites(1900);
  assert.equal(drawn.has('40003'), true);

  vs._destroy();
  assert.equal(ring, null, 'destroy clears tracked ring');
});

/** A drawn item's data, without its functions, as a copy. */
const plainItem = (item) =>
  Object.fromEntries(
    Object.entries(item).filter(([, v]) => typeof v !== 'function'),
  );

function makeHarness({
  eye = { x: 6_800_000, y: 0, z: 0 },
  viewport = { clientWidth: 1200, clientHeight: 1000 },
  project = () => ({ x: 600, y: 500 }),
  isOccluded = () => false,
  horizonInto,
  stationModels = [],
  classVisible = () => true,
  cockpitHeld = () => false,
  onSyncIssOverlay = () => {},
} = {}) {
  const drawn = new Map();
  // Every upsert and removal, in the order the renderer is asked.
  const calls = [];
  let upsertCalls = 0;
  let removeCalls = 0;
  let renderRequests = 0;
  let setId = null;
  let iconSpec = null;
  let cameraPose = {
    position: eye,
    direction: { x: 1, y: 0, z: 0 },
    up: { x: 0, y: 0, z: 1 },
    fovy: Math.PI / 3,
    aspectRatio: 1.2,
  };
  const viewer = {};
  bindRenderer(viewer, {
    capabilities: new Set(['viewSheets']),
    canvas: viewport,
    draw: {
      views() {},
      icons(spec) {
        setId = spec.id;
        iconSpec = spec;
        return {
          id: spec.id,
          show: true,
          upsert(list) {
            upsertCalls += 1;
            calls.push(['upsert', list.map(plainItem)]);
            for (const item of list) drawn.set(item.id, item);
          },
          remove(ids) {
            removeCalls += 1;
            calls.push(['remove', [...ids]]);
            for (const id of ids) drawn.delete(id);
          },
          clear() {
            drawn.clear();
          },
          dispose() {
            drawn.clear();
          },
        };
      },
    },
    camera: { pose: () => cameraPose },
    frame: {
      requestRender() {
        renderRequests += 1;
      },
    },
    query: { project, isOccluded, horizonInto },
  });
  const points = new Map();
  const catalog = new Map();
  const dotAlphas = new Map();
  const focusAlphas = new Map();
  let ring = null;
  let worldMs = 1_000_000;
  const state = {
    _enabled: true,
    _viewer: viewer,
    _params: {
      showPoints: true,
      catalog: 'core',
      classes: { stations: true, imaging: true },
    },
    _catalog: catalog,
    _points: points,
    _catalogRevision: 1,
    _trackedNorad: null,
    _cockpitSubjectNorad: null,
    _trackedFrameCartesian: null,
    _trackedFrameGeo: null,
    _trackedDockedToStation: null,
    _dockedCompanions: new Set(),
    _cockpitHiddenPoints: new Set(),
    now: () => worldMs,
  };
  let trackedDotState = null;
  const parts = {
    controls: {
      _classVisible: classVisible,
      _pointStyleFor: (id) =>
        id === ISS_NORAD
          ? { pixelSize: 12, color: [1, 0.267, 0.267, 1] }
          : { pixelSize: 6, color: [0.3, 0.85, 1, 1] },
    },
    rendering: {
      _pointPosition: (id) => points.get(id) ?? null,
      _setPointAlpha: (id, a) => dotAlphas.set(id, a),
      _pointSpriteAlpha: (id) => dotAlphas.get(id) ?? 1,
      _pointFocusAlpha: (id) => focusAlphas.get(id) ?? 1,
      _setTrackedDotRing: (r) => {
        ring = r;
      },
      _trackedDotState: () => trackedDotState,
      // The rendering copies the position into its dot's own.
      _movePoint(id, pos) {
        points.set(id, { x: pos.x, y: pos.y, z: pos.z });
      },
    },
    labels: { _syncIssOverlay: onSyncIssOverlay },
    cockpit: { _cockpitHeld: cockpitHeld },
    stationModels,
  };
  const vs = createSatelliteViewSprites({ state, services: {}, parts });
  vs._attach(viewer);
  return {
    vs,
    state,
    parts,
    points,
    catalog,
    drawn,
    dotAlphas,
    focusAlphas,
    getSetId: () => setId,
    getIconSpec: () => iconSpec,
    getRing: () => ring,
    getUpsertCalls: () => upsertCalls,
    /** The renderer calls since the last take, in order. */
    takeCalls: () => calls.splice(0),
    getRemoveCalls: () => removeCalls,
    getRenderRequests: () => renderRequests,
    setWorldMs: (ms) => {
      worldMs = ms;
    },
    setEye: (nextEye) => {
      cameraPose = { ...cameraPose, position: nextEye };
    },
    setTrackedDotState: (next) => {
      trackedDotState = next;
    },
  };
}

test('a payload is drawn as its silhouette or its dot, never held between the two', () => {
  const at = (m) => ({ x: 6_800_000 + m, y: 0, z: 0 });
  const imager = {
    name: 'LANDSAT-9',
    satelliteClass: 'imaging',
    group: 'resource',
  };
  const h = makeHarness({ eye: at(0) });
  h.catalog.set(40001, imager);
  const settle = (m, ms) => {
    h.setWorldMs(ms);
    h.points.set(40001, at(m));
    h.vs._updateViewSprites(ms);
    h.vs._updateViewSprites(ms + 500);
    return [h.drawn.get('40001')?.alpha ?? 0, h.dotAlphas.get(40001) ?? 1];
  };
  assert.deepEqual(settle(2_400_000, 1000), [0, 1], 'outside: the dot');
  assert.deepEqual(settle(2_340_000, 2000), [1, 0], 'inside: the silhouette');
  assert.deepEqual(settle(2_490_000, 3000), [1, 0], 'held to the reach');
  // Past it, the dissolve fades out from what was drawn, never flashing up.
  h.points.set(40001, at(2_510_000));
  h.vs._updateViewSprites(4000);
  h.vs._updateViewSprites(4110);
  const mid = h.drawn.get('40001').alpha;
  assert.ok(mid > 0.2 && mid < 0.8, `${mid}`);
  assert.deepEqual(settle(2_510_000, 4400), [0, 1]);
});

test('a custom payloadSpriteReachM draws payload silhouettes further out and updates a stationary scene', () => {
  const h = makeHarness({ eye: { x: 6_800_000, y: 0, z: 0 } });
  h.points.set(40001, { x: 6_800_000 + 5_500_000, y: 0, z: 0 });
  h.catalog.set(40001, {
    name: 'LANDSAT-9',
    satelliteClass: 'imaging',
    group: 'resource',
  });
  // Settle stationary scene at default 2,500 km reach: dot only.
  h.vs._updateViewSprites(1000);
  h.vs._updateViewSprites(1500);
  assert.equal(h.drawn.has('40001'), false);

  // Expanding reach while paused/stationary must invalidate the stationary gate.
  h.state._params.payloadSpriteReachM = 7_000_000;
  h.vs._updateViewSprites(2000);
  h.vs._updateViewSprites(2500);
  assert.equal(h.drawn.get('40001')?.alpha, 1);
  assert.equal(h.dotAlphas.get(40001), 0);

  // Non-positive or unset reach falls back to NEARBY_PAYLOAD_MAX_M.
  h.state._params.payloadSpriteReachM = 0;
  h.vs._updateViewSprites(3000);
  h.vs._updateViewSprites(3500);
  assert.equal(h.drawn.has('40001'), false);
  assert.equal(h.dotAlphas.get(40001), 1);
});

test('stationary paused scene stops scanning and upserting once steady', () => {
  const h = makeHarness();
  h.points.set(40001, { x: 7_300_000, y: 0, z: 0 });
  h.catalog.set(40001, {
    name: 'SAT-1',
    satelliteClass: 'imaging',
    group: 'resource',
  });

  h.vs._updateViewSprites(1000);
  h.vs._updateViewSprites(1300); // finishes 220 ms dissolve
  const upsertsSteady = h.getUpsertCalls();
  const requestsSteady = h.getRenderRequests();

  // Repeat ticks with unchanged worldMs and camera must perform 0 upserts & 0 render requests.
  h.vs._updateViewSprites(1400);
  h.vs._updateViewSprites(1500);
  h.vs._updateViewSprites(2000);
  assert.equal(
    h.getUpsertCalls(),
    upsertsSteady,
    'no redundant upserts while stationary',
  );
  assert.equal(
    h.getRenderRequests(),
    requestsSteady,
    'no render loop while stationary',
  );
});

test('accelerated playback and seek move sprites immediately without stale extrapolation', () => {
  const h = makeHarness();
  const t0 = 1_000_000;
  const g0 = gstime(new Date(t0));
  const cosG = Math.cos(g0);
  const sinG = Math.sin(g0);
  // TEME state whose ECEF position at t0 is (7300 km, 0, 0) — 500 km from eye.
  const sample = new Float64Array([
    t0,
    7300 * cosG,
    7300 * sinG,
    0,
    -7.5 * sinG,
    7.5 * cosG,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
  ]);
  h.points.set(40001, { x: 7_300_000, y: 0, z: 0 });
  h.catalog.set(40001, {
    name: 'SAT-FAST',
    satelliteClass: 'imaging',
    group: 'resource',
    orbitSample: sample,
  });

  h.vs._updateViewSprites(1000);
  const p0 = h.drawn.get('40001');
  assert.ok(p0, 'sprite admitted at t0');
  assert.equal(
    p0.motion.kind,
    'hold',
    'uses hold motion driven directly by satellites clock',
  );

  // Advance world time by 30 s in only 16 ms of wall time (accelerated playback).
  h.setWorldMs(t0 + 30_000);
  h.vs._updateViewSprites(1016);
  const p1 = h.drawn.get('40001');
  assert.ok(p1, 'sprite stays admitted after 30 s step');
  const movedM = Math.hypot(
    p1.pos.x - p0.pos.x,
    p1.pos.y - p0.pos.y,
    p1.pos.z - p0.pos.z,
  );
  assert.ok(movedM > 100_000, `sprite moved smoothly at 60x+: ${movedM} m`);

  // Beyond ORBIT_RECKON_LIMIT_MS (120 s) with no satrec, falls back to dot position instead of diverging.
  const dotFallback = { x: 7_350_000, y: 1000, z: 0 };
  h.points.set(40001, dotFallback);
  h.setWorldMs(t0 + 500_000);
  h.vs._updateViewSprites(1032);
  const pStale = h.drawn.get('40001');
  assert.deepEqual(
    pStale.pos,
    dotFallback,
    'stale sample beyond 120s never extrapolates',
  );
});

test('off-camera and out-of-viewport candidates never consume the 48 nearby budget', () => {
  const proj = new Map();
  const h = makeHarness({
    viewport: { clientWidth: 1000, clientHeight: 800 },
    project: (pos) => proj.get(pos.x) ?? null,
  });

  // 48 nearer satellites with null projection + 10 out-of-viewport satellites.
  for (let i = 0; i < 48; i++) {
    const pos = { x: 6_800_000 + 200_000 + i * 1000, y: 0, z: 0 };
    proj.set(pos.x, null);
    h.points.set(41000 + i, pos);
    h.catalog.set(41000 + i, {
      name: `BEHIND-${i}`,
      satelliteClass: 'imaging',
      group: 'resource',
    });
  }
  for (let i = 0; i < 10; i++) {
    const pos = { x: 6_800_000 + 300_000 + i * 1000, y: 0, z: 0 };
    proj.set(pos.x, { x: 5000, y: 5000 });
    h.points.set(42000 + i, pos);
    h.catalog.set(42000 + i, {
      name: `OFFSCREEN-${i}`,
      satelliteClass: 'imaging',
      group: 'resource',
    });
  }
  // One farther visible satellite must still be admitted!
  const visPos = { x: 6_800_000 + 600_000, y: 0, z: 0 };
  proj.set(visPos.x, { x: 500, y: 400 });
  h.points.set(43001, visPos);
  h.catalog.set(43001, {
    name: 'VISIBLE-1',
    satelliteClass: 'imaging',
    group: 'resource',
  });

  h.vs._updateViewSprites(1000);
  h.vs._updateViewSprites(1300);
  assert.equal(
    h.drawn.has('43001'),
    true,
    'visible satellite admitted despite 58 invisible nearer ones',
  );
  assert.equal(h.drawn.size, 1, 'invisible candidates are never drawn');
});

test('tracking a docked companion suppresses duplicate station sprite and class-hide clears stations immediately', () => {
  let stationsVisible = true;
  const h = makeHarness({
    classVisible: (id) => (id === ISS_NORAD ? stationsVisible : true),
  });
  const sharedPos = { x: 6_800_000 + 2_000_000, y: 0, z: 0 };
  h.points.set(ISS_NORAD, sharedPos);
  h.catalog.set(ISS_NORAD, {
    name: 'ISS (ZARYA)',
    satelliteClass: 'stations',
    group: 'stations',
  });
  h.points.set(55001, { x: sharedPos.x + 200, y: 0, z: 0 });
  h.catalog.set(55001, {
    name: 'CREW DRAGON',
    satelliteClass: 'probes',
    group: 'stations',
  });

  // Track docked companion while ISS GLB is absent: only companion sprite draws & picks.
  h.state._trackedNorad = 55001;
  h.state._trackedDockedToStation = ISS_NORAD;
  h.setTrackedDotState({
    pos: { x: sharedPos.x + 200, y: 0, z: 0 },
    atMs: 1_000_000,
  });
  h.vs._updateViewSprites(1000);
  h.vs._updateViewSprites(1400);
  assert.equal(h.drawn.has('55001'), true, 'tracked companion sprite drawn');
  assert.equal(
    h.drawn.has(String(ISS_NORAD)),
    false,
    'overlapping station sprite suppressed',
  );

  // Untrack companion so ISS draws as station sprite, then hide stations class: ISS vanishes immediately.
  h.state._trackedNorad = null;
  h.state._trackedDockedToStation = null;
  h.setTrackedDotState(null);
  h.vs._updateViewSprites(2000);
  h.vs._updateViewSprites(2400);
  assert.equal(
    h.drawn.has(String(ISS_NORAD)),
    true,
    'ISS station sprite admitted',
  );
  assert.equal(
    h.vs._hitSpriteId({ set: h.getSetId(), id: String(ISS_NORAD) }),
    ISS_NORAD,
  );

  stationsVisible = false;
  h.state._params.classes.stations = false;
  h.vs._updateViewSprites(2420);
  assert.equal(
    h.drawn.has(String(ISS_NORAD)),
    false,
    'hiding stations removes ISS immediately',
  );
  assert.equal(
    h.vs._hitSpriteId({ set: h.getSetId(), id: String(ISS_NORAD) }),
    null,
  );
});

test('ISS label overlay refreshes as ISS sprite grows, and tracked dot crossfades smoothly', () => {
  let syncCalls = 0;
  const h = makeHarness({
    eye: { x: 6_800_000, y: 0, z: 0 },
    onSyncIssOverlay: () => {
      syncCalls += 1;
    },
  });
  h.points.set(ISS_NORAD, { x: 6_800_000 + 3_500_000, y: 0, z: 0 });
  h.catalog.set(ISS_NORAD, {
    name: 'ISS (ZARYA)',
    satelliteClass: 'stations',
    group: 'stations',
  });

  h.vs._updateViewSprites(1000);
  h.vs._updateViewSprites(1400);
  const farPx = h.vs._issSpritePx();
  const callsAtFar = syncCalls;
  assert.ok(farPx > 18 && callsAtFar >= 1, 'ISS label synced on entry');

  // Zoom in to 1,600 km: ISS sprite grows and triggers overlay refresh for updated gapPx.
  h.setEye({ x: 6_800_000 + 1_900_000, y: 0, z: 0 });
  h.vs._updateViewSprites(1450);
  assert.ok(h.vs._issSpritePx() > farPx + 20, 'ISS sprite grew toward 72 px');
  assert.ok(syncCalls > callsAtFar, 'ISS overlay refreshed on gapPx change');

  // Track a nearby payload and check mid-dissolve ring interpolation (no empty ring pop).
  h.points.set(40099, { x: 6_800_000 + 2_200_000, y: 0, z: 0 });
  h.catalog.set(40099, {
    name: 'SAT-TRACK',
    satelliteClass: 'imaging',
    group: 'resource',
  });
  h.state._trackedNorad = 40099;
  h.setTrackedDotState({
    pos: { x: 6_800_000 + 2_200_000, y: 0, z: 0 },
    atMs: 1_000_000,
  });
  h.vs._updateViewSprites(2000);
  h.vs._updateViewSprites(2110); // halfway through 220 ms dissolve
  const midRing = h.getRing();
  assert.ok(
    midRing && midRing.fillAlpha > 0.3 && midRing.fillAlpha < 0.7,
    'tracked fill crossfades',
  );
  h.vs._updateViewSprites(2300);
  const endRing = h.getRing();
  assert.ok(
    endRing && endRing.fillAlpha <= 0.01,
    'tracked ring hollow once sprite opaque',
  );
});

test('declutter hysteresis prevents boundary flicker for already-admitted nearby sprites', () => {
  const proj = new Map();
  const h = makeHarness({
    project: (pos) => proj.get(pos.x) ?? { x: 500, y: 500 },
  });
  const p1 = { x: 6_800_000 + 500_000, y: 0, z: 0 };
  const p2 = { x: 6_800_000 + 520_000, y: 0, z: 0 };
  proj.set(p1.x, { x: 500, y: 500 });
  proj.set(p2.x, { x: 530, y: 500 }); // 30 px apart (> 28 px): both admitted
  h.points.set(40001, p1);
  h.points.set(40002, p2);
  h.catalog.set(40001, {
    name: 'SAT-A',
    satelliteClass: 'imaging',
    group: 'resource',
  });
  h.catalog.set(40002, {
    name: 'SAT-B',
    satelliteClass: 'imaging',
    group: 'resource',
  });

  h.vs._updateViewSprites(1000);
  h.vs._updateViewSprites(1300);
  assert.equal(h.drawn.has('40002'), true);

  // Drift slightly closer to 25 px (inside 28 px entry radius, outside 22.4 px hysteresis radius).
  proj.set(p2.x, { x: 525, y: 500 });
  h.setWorldMs(1_001_000);
  h.vs._updateViewSprites(1350);
  assert.equal(
    h.drawn.has('40002'),
    true,
    'hysteresis keeps active sprite at 25 px',
  );
});

test('gev:vision-change toggles IR white tint on view sprites', () => {
  const listeners = new Map();
  const prevWindow = globalThis.window;
  globalThis.window = {
    addEventListener(name, fn) {
      listeners.set(name, fn);
    },
    removeEventListener(name) {
      listeners.delete(name);
    },
  };
  try {
    const h = makeHarness();
    h.points.set(40001, { x: 7_300_000, y: 0, z: 0 });
    h.catalog.set(40001, {
      name: 'SAT-IR',
      satelliteClass: 'imaging',
      group: 'resource',
    });

    h.vs._updateViewSprites(1000);
    h.vs._updateViewSprites(1300);
    assert.ok(
      h.drawn.get('40001').color[0] < 0.7,
      'normal colour before thermal',
    );

    listeners.get('gev:vision-change')?.({
      detail: { style: 'thermal', cockpit: false },
    });
    h.vs._updateViewSprites(1350);
    assert.deepEqual(
      h.drawn.get('40001').color,
      [1, 1, 1, 1],
      'pure white in thermal',
    );

    h.vs._destroy();
    assert.equal(listeners.size, 0, 'listeners removed on destroy');
  } finally {
    globalThis.window = prevWindow;
  }
});

test('rendering dot opacity composes sprite fade, focus dim, outline fade, rebuild and untrack', () => {
  const viewer = {};
  bindFakeDraw(viewer);
  const state = {
    _viewer: viewer,
    _points: new Map(),
    _catalog: new Map([[ISS_NORAD, { group: 'stations' }]]),
    _orbitPaths: new Map(),
    _trackedNorad: null,
    _trackedFrameGeo: null,
    _trackedFrameCartesian: { x: 0, y: 0, z: 0 },
    now: () => 1_000_000,
  };
  const rendering = createRendering({
    state,
    services: { focus: focusDeemphasis, render: { requestRender() {} } },
    parts: {
      controls: { _pointStyleFor: () => POINT_STYLES.iss },
      viewSprites: null,
    },
    source: {},
  });
  rendering._attach(viewer);

  // Add ISS dot with visible outline and fade to 0 via sprite crossfade.
  rendering._addPoint(
    ISS_NORAD,
    { x: 7e6, y: 0, z: 0 },
    POINT_STYLES.iss,
    true,
  );
  rendering._setPointAlpha(ISS_NORAD, 0);
  const pt1 = state._points.get(ISS_NORAD);
  assert.equal(pt1.color[3], 0, 'fill alpha faded to 0');
  assert.equal(pt1.outlineColor[3], 0, 'ISS outline alpha also faded to 0');

  // Catalog rebuild replaces the point object: re-applying 0 must NOT early-return!
  rendering._addPoint(
    ISS_NORAD,
    { x: 7e6, y: 0, z: 0 },
    POINT_STYLES.iss,
    true,
  );
  const pt2 = state._points.get(ISS_NORAD);
  assert.equal(
    pt2.color[3],
    POINT_STYLES.iss.color[3],
    'fresh rebuilt point starts opaque',
  );
  rendering._setPointAlpha(ISS_NORAD, 0);
  assert.equal(pt2.color[3], 0, 'rebuilt point immediately fades back to 0');
  assert.equal(pt2.outlineColor[3], 0, 'rebuilt point outline also fades to 0');

  // Untrack restores the point: re-applying 0 must NOT early-return!
  rendering._restorePoint(ISS_NORAD, POINT_STYLES.iss, true);
  assert.equal(
    pt2.color[3],
    POINT_STYLES.iss.color[3],
    'restored point starts opaque',
  );
  rendering._setPointAlpha(ISS_NORAD, 0.5);
  assert.ok(Math.abs(pt2.color[3] - POINT_STYLES.iss.color[3] * 0.5) < 1e-6);

  // Focus pass multiplies focus factor with sprite factor instead of clobbering either.
  const focusTarget = {
    ownerLayer: 'satellites',
    id: 99999,
    screenRect: { left: 440, right: 560, top: 460, bottom: 540 },
    paddingPx: 18,
    cameraDistance: 1_000_000,
  };
  rendering.applySatellitePointFocusDeemphasis({
    points: state._points,
    trackedId: 99999,
    target: focusTarget,
    previousActiveCount: 0,
    nowMs: 10_000,
    screenPositionFor: () => ({ x: 500, y: 500 }),
    cameraDistanceFor: () => 1_500_000,
    baseColorFor: () => POINT_STYLES.iss.color,
  });
  // Advance focus dim past its transition so focusFactor < 1.
  rendering.applySatellitePointFocusDeemphasis({
    points: state._points,
    trackedId: 99999,
    target: focusTarget,
    previousActiveCount: 1,
    nowMs: 11_000,
    screenPositionFor: () => ({ x: 500, y: 500 }),
    cameraDistanceFor: () => 1_500_000,
    baseColorFor: () => POINT_STYLES.iss.color,
  });
  const focusFactor = pt2._focusAlpha;
  assert.ok(focusFactor < 0.9, `focus dimmed dot: ${focusFactor}`);
  // Changing sprite factor preserves focus dimming instead of brightening the dot!
  rendering._setPointAlpha(ISS_NORAD, 0.8);
  assert.ok(
    Math.abs(pt2.color[3] - POINT_STYLES.iss.color[3] * focusFactor * 0.8) <
      1e-5,
    'sprite fade preserves focus dimming multiplicatively',
  );
  rendering._detach();
});

test('icon set uses owner-paced motionClock, rejects occluded and seek-distant sprites, and forwards focus', () => {
  const occludedX = new Set();
  const h = makeHarness({
    eye: { x: 6_800_000, y: 0, z: 0 },
    isOccluded: (pos) => occludedX.has(Math.round(pos.x)),
  });

  // 1. Icon set declares `motionClock.frames = 'owner'` so live upserts never bypass adaptive pace.
  assert.deepEqual(h.getIconSpec().motionClock, {
    kind: 'live',
    frames: 'owner',
  });
  assert.ok(h.getIconSpec().positionBoundsPaddingPx >= 256);

  // 2. Earth-occluded candidate with valid in-viewport screen coords must not displace a visible sprite.
  const occPos = { x: 6_800_000 + 200_000, y: 0, z: 0 };
  const visPos = { x: 6_800_000 + 400_000, y: 0, z: 0 };
  occludedX.add(occPos.x);
  h.points.set(44001, occPos);
  h.points.set(44002, visPos);
  h.catalog.set(44001, {
    name: 'OCCLUDED',
    satelliteClass: 'imaging',
    group: 'resource',
  });
  h.catalog.set(44002, {
    name: 'VISIBLE',
    satelliteClass: 'imaging',
    group: 'resource',
  });

  // 3. Nearby sprite carries focus factor and updates immediately when focus changes.
  h.focusAlphas.set(44002, 0.3);
  h.vs._updateViewSprites(1000);
  h.vs._updateViewSprites(1300);
  assert.equal(
    h.drawn.has('44001'),
    false,
    'occluded satellite never admitted',
  );
  assert.equal(
    h.drawn.has('44002'),
    true,
    'visible satellite admitted despite same screen coord',
  );
  assert.equal(h.drawn.get('44002').focus, 0.3, 'sprite carries focus dimming');

  // Changing focus while camera & world time are stationary wakes update & refreshes focus.
  h.focusAlphas.set(44002, 0.85);
  h.vs._updateViewSprites(1400);
  assert.equal(
    h.drawn.get('44002').focus,
    0.85,
    'focus refresh updates sprite',
  );

  // 4. Seeking a dense satellite whose cached dot is still near (<300 km) while its sampled
  //    orbit position is >300 km away rejects admission and clears immediately without fading dot.
  const t0 = 1_000_000;
  const g0 = gstime(new Date(t0));
  const cosG = Math.cos(g0);
  const sinG = Math.sin(g0);
  // TEME state starting at ECEF (6900 km, 0, 0) (100 km from eye) moving 7.6 km/s sideways.
  const denseSample = new Float64Array([
    t0,
    6900 * cosG,
    6900 * sinG,
    0,
    -7.6 * sinG,
    7.6 * cosG,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
  ]);
  h.points.set(50001, { x: 6_900_000, y: 0, z: 0 }); // stale cached dot stays at 100 km
  h.catalog.set(50001, {
    name: 'DEBRIS-SEEK',
    satelliteClass: 'debris',
    group: 'dense',
    orbitSample: denseSample,
  });
  // First verify it IS admitted at t0 (100 km from eye).
  h.setWorldMs(t0);
  h.vs._updateViewSprites(1450);
  assert.equal(
    h.drawn.has('50001'),
    true,
    'dense satellite admitted at t0 (100 km)',
  );

  // Now seek +60 s: cached dot stays at 100 km, sampled position is ~460 km away (>300 km debris cutoff).
  h.setWorldMs(t0 + 60_000);
  h.vs._updateViewSprites(1500);
  assert.equal(
    h.drawn.has('50001'),
    false,
    'seek-distant dense satellite rejected at sampled position despite stale cached dot',
  );
  assert.equal(
    h.dotAlphas.get(50001),
    1,
    'rejected satellite dot alpha restored to 1',
  );
});

test('ISS GLB handoff keeps dots suppressed (zero red-dot flash) and zoom-out reseeds sprite at full alpha', () => {
  let glbActive = false;
  const issPos = { x: 6_800_000 + 1_600_000, y: 0, z: 0 };
  const h = makeHarness({
    eye: { x: 6_800_000, y: 0, z: 0 },
    stationModels: [
      {
        norad: ISS_NORAD,
        _visualPosition: () => (glbActive ? issPos : null),
        _standsInFor: (id) => id === ISS_NORAD,
        _trackedOnStation: () => h.state._trackedNorad === ISS_NORAD,
      },
    ],
  });
  h.points.set(ISS_NORAD, issPos);
  h.catalog.set(ISS_NORAD, {
    name: 'ISS (ZARYA)',
    satelliteClass: 'stations',
    group: 'stations',
  });
  h.state._trackedNorad = ISS_NORAD;
  h.setTrackedDotState({ pos: issPos, atMs: 1_000_000 });

  // Approach at 1,600 km: sprite is full opacity, stationHandoff advertises 57 px + ownsDots.
  h.vs._updateViewSprites(1000);
  h.vs._updateViewSprites(1400);
  assert.deepEqual(h.vs._stationHandoff(ISS_NORAD), { px: 57, ownsDots: true });
  assert.equal(h.drawn.get(String(ISS_NORAD))?.alpha, 1);

  // Cross 1,500 km -> 3D GLB takes over: ISS dot MUST stay alpha 0 during AND after dissolve,
  // and tracked dot stays transparent (zero red-dot flash).
  glbActive = true;
  h.vs._updateViewSprites(1450);
  assert.equal(
    h.dotAlphas.get(ISS_NORAD),
    0,
    'ISS dot stays suppressed during GLB takeover',
  );
  assert.equal(
    h.getRing()?.fillAlpha,
    0,
    'tracked dot stays transparent during GLB takeover',
  );
  assert.equal(
    h.getRing()?.outlineAlpha,
    0,
    'tracked outline stays transparent during GLB takeover',
  );

  // After dissolve finishes, GLB still owns ISS: dot & tracked dot MUST stay suppressed!
  h.vs._updateViewSprites(1900);
  assert.equal(
    h.drawn.has(String(ISS_NORAD)),
    false,
    'sprite finished dissolving onto GLB',
  );
  assert.equal(
    h.dotAlphas.get(ISS_NORAD),
    0,
    'ISS dot stays suppressed while GLB is active',
  );
  assert.equal(
    h.getRing()?.fillAlpha,
    0,
    'tracked dot never flashes back while GLB is active',
  );

  // Zoom OUT past 1,500 km: before `_updateViewSprites` even runs on the
  // handoff frame, `_cardClearPx` bridges the 1-frame gap so the card never blips.
  glbActive = false;
  assert.equal(
    h.vs._cardClearPx(ISS_NORAD),
    Math.round(STATION_HANDOFF_SPRITE_PX * 0.88),
    'bridges zoom-out card clearance before _updateViewSprites runs',
  );
  h.vs._updateViewSprites(1950);
  assert.equal(
    h.drawn.get(String(ISS_NORAD))?.alpha,
    1,
    'zoom-out frame 1 immediately reseeds ISS sprite at alpha 1',
  );
  assert.equal(h.getRing()?.fillAlpha, 0, 'zoom-out frame 1 keeps fillAlpha 0');
  h.setWorldMs(1_000_016);
  h.vs._updateViewSprites(1966);
  assert.equal(
    h.drawn.get(String(ISS_NORAD))?.alpha,
    1,
    'zoom-out frame 2 (+16 ms) stays at alpha 1 without re-dissolving from 0',
  );
  assert.equal(
    h.getRing()?.fillAlpha,
    0,
    'zoom-out frame 2 (+16 ms) keeps tracked dot fillAlpha 0 (no red disc flash)',
  );
});

test('non-station tracked sprites advertise ring-clearing _cardClearPx and native-64px _followMinRangeM', () => {
  const h = makeHarness({ eye: { x: 6_800_000, y: 0, z: 0 } });
  const pos = { x: 6_800_000 + 500_000, y: 0, z: 0 };
  h.points.set(36508, pos);
  h.catalog.set(36508, {
    name: 'CRYOSAT 2',
    satelliteClass: 'imaging',
    group: 'resource',
  });
  h.catalog.set(50001, {
    name: 'STARLINK-1001',
    satelliteClass: 'starlink',
    group: 'dense',
  });
  h.catalog.set(27843, {
    name: 'MOST',
    satelliteClass: 'probes',
    group: 'science',
  });
  h.catalog.set(ISS_NORAD, {
    name: 'ISS (ZARYA)',
    satelliteClass: 'stations',
    group: 'stations',
  });

  // Track Cryosat 2 and let its sprite dissolve in.
  h.state._trackedNorad = 36508;
  h.setTrackedDotState({ pos, atMs: 1_000_000 });
  h.vs._updateViewSprites(1000);
  h.vs._updateViewSprites(1400);
  const spritePx = h.vs._spritePx(36508);
  assert.equal(
    h.vs._cardClearPx(36508),
    spritePx + 26,
    'non-station card clearance clears outer edge of hollow white ring',
  );

  // Follow zoom floors: undefined for ISS (3D GLB), subject-scaled native 64 px for non-stations.
  assert.equal(h.vs._followMinRangeM(ISS_NORAD), undefined);
  assert.ok(
    h.vs._followMinRangeM(36508) >= 200 && h.vs._followMinRangeM(36508) <= 220,
  );
  assert.ok(
    h.vs._followMinRangeM(50001) >= 500 && h.vs._followMinRangeM(50001) <= 540,
  );
  assert.equal(h.vs._followMinRangeM(27843), 150);
});

test('satellite point spotlight highlight tints & lifts ONLY in spotlight mode, yields to tracked, and restores on clear', () => {
  const viewer = {};
  bindFakeDraw(viewer);
  const state = {
    _viewer: viewer,
    _enabled: true,
    _trackedNorad: null,
    _params: { showPoints: true, showOrbits: false },
    _points: new Map(),
    _orbitPaths: new Map(),
    _catalog: new Map([
      [25544, { name: 'ISS (ZARYA)', group: 'stations' }],
      [48274, { name: 'CSS (TIANHE)', group: 'stations' }],
      [50001, { name: 'STARLINK-1001', group: 'dense' }],
    ]),
    _lastFocusUpdate: 0,
    _activeFocusCount: 0,
    now: () => 10_000,
  };
  const rendering = createRendering({
    state,
    services: { focus: focusDeemphasis },
    parts: {
      controls: {
        _pointStyleFor: (_id, group) =>
          group === 'stations' ? POINT_STYLES.iss : POINT_STYLES.visual,
      },
    },
  });
  try {
    rendering._attach(viewer);
    rendering._addPoint(25544, { x: 6_800_000, y: 0, z: 0 }, POINT_STYLES.iss);
    rendering._addPoint(
      48274,
      { x: 6_800_000, y: 100, z: 0 },
      POINT_STYLES.iss,
    );
    rendering._addPoint(
      50001,
      { x: 6_800_000, y: 200, z: 0 },
      POINT_STYLES.visual,
    );

    // 1. Spotlight mode highlights matched untracked satellite, skips tracked.
    state._trackedNorad = 48274;
    setSpotlight({
      mode: 'spotlight',
      layers: ['satellites'],
      matchIdsByLayer: { satellites: ['25544', '48274'] },
      label: 'Space stations',
    });
    rendering._syncSpotlight();
    const iss = state._points.get(25544);
    const css = state._points.get(48274);
    const starlink = state._points.get(50001);
    assert.deepEqual(iss.color.slice(0, 3), SPOTLIGHT_MATCH_RGBA.slice(0, 3));
    assert.equal(
      iss.pixelSize,
      POINT_STYLES.iss.pixelSize * SPOTLIGHT_MATCH_SCALE_FACTOR,
    );
    assert.deepEqual(css.color.slice(0, 3), POINT_STYLES.iss.color.slice(0, 3));
    assert.equal(css.pixelSize, POINT_STYLES.iss.pixelSize);
    assert.deepEqual(
      starlink.color.slice(0, 3),
      POINT_STYLES.visual.color.slice(0, 3),
    );
    assert.equal(starlink.pixelSize, POINT_STYLES.visual.pixelSize);

    // 2. Isolate mode does NOT apply mint highlight and hides unmatched untracked dots.
    setSpotlight({
      mode: 'isolate',
      layers: ['satellites'],
      matchIdsByLayer: { satellites: ['25544'] },
      label: 'Space stations',
    });
    rendering._syncSpotlight();
    assert.deepEqual(iss.color.slice(0, 3), POINT_STYLES.iss.color.slice(0, 3));
    assert.equal(iss.pixelSize, POINT_STYLES.iss.pixelSize);
    assert.equal(iss.show, true);
    assert.equal(starlink.show, false);

    // 2b. Exclude mode hides matched untracked dots and keeps unmatched dots shown.
    setSpotlight({
      mode: 'exclude',
      layers: ['satellites'],
      matchIdsByLayer: { satellites: ['50001'] },
      label: 'Hide Starlink',
    });
    rendering._syncSpotlight();
    assert.equal(iss.show, true);
    assert.equal(starlink.show, false);

    // 3. Re-highlight then clear cleanly restores base color, pixelSize, and visibility.
    setSpotlight({
      mode: 'spotlight',
      layers: ['satellites'],
      matchIdsByLayer: { satellites: ['25544'] },
      label: 'Space stations',
    });
    rendering._syncSpotlight();
    assert.deepEqual(iss.color.slice(0, 3), SPOTLIGHT_MATCH_RGBA.slice(0, 3));
    assert.equal(starlink.show, true);
    clearSpotlight();
    rendering._syncSpotlight();
    assert.deepEqual(iss.color.slice(0, 3), POINT_STYLES.iss.color.slice(0, 3));
    assert.equal(iss.pixelSize, POINT_STYLES.iss.pixelSize);
    assert.equal(starlink.show, true);

    // 4. Adding a new point while exclude/isolate hides it keeps it hidden immediately.
    setSpotlight({
      mode: 'exclude',
      layers: ['satellites'],
      matchIdsByLayer: { satellites: ['50002'] },
      label: 'Hide new point',
    });
    rendering._addPoint(
      50002,
      { x: 6_800_000, y: 300, z: 0 },
      POINT_STYLES.visual,
    );
    assert.equal(state._points.get(50002).show, false);
  } finally {
    clearSpotlight();
    rendering._detach();
  }
});

test('satellite _syncSpotlight populates lat/lon from ECEF point.pos for regional spotlight predicates', (t) => {
  const viewer = {};
  const eyePos = fromDegrees(56.25, 26.56, 2_000_000);
  const { draw } = bindFakeDraw(viewer, {
    camera: { pose: () => ({ position: eyePos }) },
    query: {
      project: () => ({ x: 640, y: 360 }),
      projectMany: (src, out) => out.fill(500, 0, (src.length / 3) * 2),
    },
  });
  const state = {
    _viewer: viewer,
    _enabled: true,
    _trackedNorad: null,
    _params: { showPoints: true, showOrbits: false },
    _points: new Map(),
    _orbitPaths: new Map(),
    _catalog: new Map([
      [25544, { noradId: 25544, name: 'ISS (ZARYA)', group: 'stations' }],
      [50001, { noradId: 50001, name: 'DISTANT SAT', group: 'visual' }],
    ]),
    _lastFocusUpdate: 0,
    _activeFocusCount: 0,
    now: () => 10_000,
  };
  const rendering = createRendering({
    state,
    services: { focus: focusDeemphasis },
    parts: {
      controls: {
        _pointStyleFor: (_id, group) =>
          group === 'stations' ? POINT_STYLES.iss : POINT_STYLES.visual,
      },
    },
  });
  t.after(() => {
    clearSpotlight();
    rendering._detach();
  });

  rendering._attach(viewer);
  rendering._addPoint(
    25544,
    fromDegrees(56.25, 26.56, 420_000),
    POINT_STYLES.iss,
  );
  rendering._addPoint(
    50001,
    fromDegrees(-120.0, -26.0, 550_000),
    POINT_STYLES.visual,
  );

  const syncHormuz = (mode) => {
    applySpotlight({
      mode,
      layers: ['satellites'],
      label: 'Satellites over Hormuz',
      region: { center: { lat: 26.56, lon: 56.25 }, radiusKm: 500 },
    });
    rendering._syncSpotlight();
  };

  syncHormuz('spotlight');
  assert.equal(getSpotlightLiveCount(), 1);
  const iss = state._points.get(25544);
  const distant = state._points.get(50001);
  assert.deepEqual(iss.color.slice(0, 3), SPOTLIGHT_MATCH_RGBA.slice(0, 3));
  assert.deepEqual(
    distant.color.slice(0, 3),
    POINT_STYLES.visual.color.slice(0, 3),
  );

  rendering._updatePointFocus(200);
  assert.deepEqual(iss.color.slice(0, 3), SPOTLIGHT_MATCH_RGBA.slice(0, 3));

  const pointSet = [...draw.sets.values()].find((s) => s.kind === 'points');
  for (const [mode, issShown, distantShown] of [
    ['isolate', true, false],
    ['exclude', false, true],
  ]) {
    syncHormuz(mode);
    assert.equal(getSpotlightLiveCount(), 1);
    assert.equal(iss.show, issShown);
    assert.equal(distant.show, distantShown);
    assert.equal(pointSet.items.get('25544')?.show, issShown);
    assert.equal(pointSet.items.get('50001')?.show, distantShown);
  }

  syncHormuz('spotlight');
  assert.equal(getSpotlightLiveCount(), 1);
  assert.equal(iss.show, true);
  assert.equal(distant.show, true);
  rendering._movePoint(25544, fromDegrees(-110.0, -30.0, 420_000));
  rendering._updatePointFocus(400);
  assert.equal(getSpotlightLiveCount(), 0);
  assert.deepEqual(iss.color.slice(0, 3), POINT_STYLES.iss.color.slice(0, 3));
});

test('advancing worldMs between pace ticks skips the 11k sprite scan when _lastReckonMs is unchanged', () => {
  const h = makeHarness();
  const t0 = 1_000_000;
  h.state._lastReckonMs = t0;
  h.setWorldMs(t0);
  h.points.set(40001, { x: 7_300_000, y: 0, z: 0 });
  h.catalog.set(40001, {
    name: 'SAT-IDLE',
    satelliteClass: 'imaging',
    group: 'resource',
  });

  h.vs._updateViewSprites(1000);
  h.vs._updateViewSprites(1300); // finish 220 ms dissolve
  const upsertsSteady = h.getUpsertCalls();

  // Spy on catalog iteration: advancing worldMs while _lastReckonMs stays
  // constant (a frame drawn by another layer between 3 Hz pace ticks) must not
  // scan the catalog at all.
  // The scan walks the catalog with forEach.
  let scans = 0;
  const originalForEach = h.catalog.forEach.bind(h.catalog);
  h.catalog.forEach = (...args) => {
    scans += 1;
    return originalForEach(...args);
  };

  h.setWorldMs(t0 + 16);
  h.vs._updateViewSprites(1316);
  h.setWorldMs(t0 + 33);
  h.vs._updateViewSprites(1333);
  assert.equal(scans, 0, 'no catalog scan while _lastReckonMs is unchanged');
  assert.equal(h.getUpsertCalls(), upsertsSteady);

  // Once rendering updates _lastReckonMs, the scan runs immediately.
  h.state._lastReckonMs = t0 + 333;
  h.setWorldMs(t0 + 333);
  h.vs._updateViewSprites(1633);
  assert.equal(scans, 1, 'catalog rescans once _lastReckonMs advances');
});

test('timeline scrubbing while paused reckons and updates view sprites immediately with zero lag', (t) => {
  const t0 = 1_700_000_000_000;
  worldClock.seek(t0);
  worldClock.pause();
  t.after(() => {
    worldClock.setRate(1);
    worldClock.goLive();
  });

  const viewer = {};
  const { draw } = bindFakeDraw(viewer, {
    capabilities: new Set(['viewSheets']),
    canvas: { clientWidth: 1200, clientHeight: 1000 },
    camera: {
      pose: () => ({
        position: { x: 6_800_000, y: 0, z: 0 },
        direction: { x: 1, y: 0, z: 0 },
        up: { x: 0, y: 0, z: 1 },
        fovy: Math.PI / 3,
        aspectRatio: 1.2,
      }),
    },
    frame: { requestRender() {} },
    query: {
      project: () => ({ x: 600, y: 500 }),
      isOccluded: () => false,
    },
  });

  const g0 = gstime(new Date(t0));
  const cosG = Math.cos(g0);
  const sinG = Math.sin(g0);
  // TEME state starting at ECEF (7300 km, 0, 0) moving 7.5 km/s sideways.
  const sample = new Float64Array([
    t0,
    7300 * cosG,
    7300 * sinG,
    0,
    -7.5 * sinG,
    7.5 * cosG,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
  ]);
  const state = {
    _enabled: true,
    _viewer: viewer,
    _params: {
      showPoints: true,
      showOrbits: false,
      catalog: 'core',
      classes: { stations: true, imaging: true },
    },
    _catalog: new Map([
      [
        40001,
        {
          name: 'SAT-SCRUB',
          satelliteClass: 'imaging',
          group: 'resource',
          orbitSample: sample,
        },
      ],
    ]),
    _points: new Map(),
    _orbitPaths: new Map(),
    _catalogRevision: 1,
    _trackedNorad: null,
    _cockpitSubjectNorad: null,
    _trackedFrameCartesian: null,
    _trackedFrameGeo: null,
    _trackedDockedToStation: null,
    _dockedCompanions: new Set(),
    _cockpitHiddenPoints: new Set(),
    _lastPropagation: Infinity,
    _lastReckonMs: NaN,
    _lastFocusUpdate: 0,
    _activeFocusCount: 0,
    now: () => worldClock.now(),
  };

  const parts = {
    controls: {
      _classVisible: () => true,
      _pointStyleFor: () => ({ pixelSize: 6, color: [0.3, 0.85, 1, 1] }),
    },
    catalog: { _propagateDenseChunk() {} },
    tracking: {
      _getTrackedFramePosition: () => null,
      _publishTrackedFocusAt() {},
    },
    stationPanel: { _syncStationPanel() {} },
    labels: { _syncIssOverlay() {} },
    cockpit: { _cockpitHeld: () => false },
    stationModels: [],
  };
  const services = {
    focus: {
      focusNowMs: (ms) => ms,
      getFocusTarget: () => null,
      focusPassIsNeeded: () => false,
    },
    render: {
      holdContinuousRender() {},
      releaseContinuousRender() {},
      governorRequestRender() {},
    },
  };
  parts.rendering = createRendering({ state, services, parts });
  parts.viewSprites = createSatelliteViewSprites({ state, services, parts });
  parts.rendering._attach(viewer);
  parts.rendering._addPoint(
    40001,
    { x: 7_300_000, y: 0, z: 0 },
    POINT_STYLES.visual,
  );
  parts.rendering._startPace();
  t.after(() => parts.rendering._stopPace());

  // First tick settles at t0 while paused.
  parts.rendering._preRenderTick({ frame: 1 });
  assert.equal(state._lastReckonMs, t0);
  const iconSet = [...draw.sets.values()].find(
    (s) => s.kind === 'icons' && !s.disposed,
  );
  const posAtT0 = { ...iconSet.items.get('40001').pos };

  // Scrub the paused timeline forward +30 s immediately (well inside the 333 ms
  // idle pace window where pace.take() would return false).
  worldClock.seek(t0 + 30_000);
  parts.rendering._preRenderTick({ frame: 2 });
  assert.equal(
    state._lastReckonMs,
    t0 + 30_000,
    'paused seek updates _lastReckonMs immediately',
  );
  const posAtT1 = iconSet.items.get('40001').pos;
  const movedM = Math.hypot(
    posAtT1.x - posAtT0.x,
    posAtT1.y - posAtT0.y,
    posAtT1.z - posAtT0.z,
  );
  assert.ok(
    movedM > 100_000,
    `view sprite moved immediately on paused timeline scrub (${movedM.toFixed(0)} m)`,
  );
});

/** The docked companion drawn beside the ISS, and the one tracked on it. */
const BESIDE_ISS = 39_001;
const ON_ISS = 39_002;

/**
 * A busy scene for the catalog scan: every class and range band, dots
 * missing, classes and cockpit-held dots hidden, a station handing over to
 * its model, a docked companion it stands in for, a tracked companion on the
 * station (which hides the station's sprite), another tracked satellite, a
 * cockpit hold and a Spotlight, over frames with a moving eye. Returns every
 * renderer call in order, with the dot alphas and ring after each frame, as
 * JSON. `xyz` offers the rendering's `_pointXYZ`: 'exact', the dot's own
 * numbers; 'nonfinite', a coordinate that is not a number for each dot;
 * 'into', `_pointPositionInto` in its place, copying the dot into the
 * caller's vector.
 */
function scanSceneLog({ xyz = null } = {}) {
  const classes = [
    'imaging',
    'starlink',
    'debris',
    'telecom',
    'probes',
    undefined,
  ];
  let eye = { x: 6_800_000, y: 0, z: 0 };
  let frame = 0;
  const station = {
    norad: ISS_NORAD,
    _visualPosition: () => (frame >= 10 ? { x: 6_900_000, y: 0, z: 0 } : null),
    _standsInFor: (id) => id === BESIDE_ISS || id === ON_ISS,
  };
  const h = makeHarness({
    eye,
    project: (pos) =>
      pos.z < -900_000
        ? null
        : {
            x: 20 + ((Math.abs(pos.y) / 1700) % 1160),
            y: 20 + ((Math.abs(pos.z) / 1900) % 960),
          },
    classVisible: (id) => h.catalog.get(id)?.satelliteClass !== 'telecom',
    stationModels: [station],
    cockpitHeld: () => frame === 4,
  });
  h.state._params.catalog = 'dense';
  h.state._params.classes = {
    stations: true,
    imaging: true,
    debris: true,
    starlink: true,
    probes: true,
  };
  const numbers = new Map();
  if (xyz === 'into')
    h.parts.rendering._pointPositionInto = (id, out) => {
      const pos = h.points.get(id);
      if (!pos) return false;
      out.x = pos.x;
      out.y = pos.y;
      out.z = pos.z;
      return true;
    };
  else if (xyz)
    h.parts.rendering._pointXYZ = (id) => {
      const pos = h.points.get(id);
      if (!pos) return null;
      let out = numbers.get(id);
      if (!out) numbers.set(id, (out = new Float64Array(3)));
      out[0] = pos.x;
      out[1] = pos.y;
      out[2] = pos.z;
      if (xyz === 'nonfinite') out[id % 3] = [NaN, Infinity, -Infinity][id % 3];
      return out;
    };
  h.catalog.set(ISS_NORAD, { name: 'ISS (ZARYA)', satelliteClass: 'stations' });
  h.points.set(ISS_NORAD, { x: 6_900_000, y: 0, z: 0 });
  h.catalog.set(TIANGONG_NORAD, {
    name: 'CSS (TIANHE)',
    satelliteClass: 'stations',
  });
  h.points.set(TIANGONG_NORAD, { x: 6_800_000, y: 3_200_000, z: 0 });
  // Docked, by the model's word: one 400 km off (clear of the station's
  // sprite, on screen and in space), one on the station.
  h.catalog.set(BESIDE_ISS, { name: 'BESIDE', satelliteClass: 'imaging' });
  h.points.set(BESIDE_ISS, { x: 6_900_000, y: 0, z: 400_000 });
  h.catalog.set(ON_ISS, { name: 'ON', satelliteClass: 'imaging' });
  h.points.set(ON_ISS, { x: 6_900_000, y: 0, z: 1_000 });
  for (let i = 0; i < 400; i++) {
    const id = 40_000 + i;
    h.catalog.set(id, {
      name: `SAT-${i}`,
      satelliteClass: classes[i % classes.length],
      group: 'resource',
    });
    if (i % 17 === 0) continue; // no dot
    h.points.set(id, {
      x: 6_800_000 + 30_000 + ((i * 7_919) % 3_400) * 1_000,
      y: ((i * 104_729) % 2_000) * 1_000 - 1_000_000,
      z: ((i * 1_299_709) % 2_000) * 1_000 - 1_000_000,
    });
    if (i % 13 === 0) h.state._cockpitHiddenPoints.add(id);
  }
  const log = [];
  try {
    for (frame = 0; frame < 15; frame++) {
      eye = { x: 6_800_000 + frame * 15_000, y: frame * 40_000, z: 0 };
      h.setEye(eye);
      h.setWorldMs(1_000_000 + frame * 333);
      h.state._trackedNorad =
        frame >= 3 && frame < 6
          ? 40_005
          : frame >= 7 && frame < 9
            ? ON_ISS
            : null;
      if (frame === 6)
        setSpotlight({
          mode: 'exclude',
          layers: ['satellites'],
          matchIdsByLayer: { satellites: ['40155', '40210', '40380'] },
        });
      if (frame === 9) clearSpotlight();
      h.vs._updateViewSprites(10_000 + frame * 120);
      log.push({
        frame,
        calls: h.takeCalls(),
        dotAlphas: [...h.dotAlphas].sort((a, b) => a[0] - b[0]),
        ring: h.getRing(),
      });
    }
  } finally {
    clearSpotlight();
    h.vs._destroy();
  }
  return JSON.stringify(log);
}

test('the catalog scan asks the renderer for the busy scene as before, in the same order', async () => {
  const { createHash } = await import('node:crypto');
  const plain = scanSceneLog();
  const parsed = JSON.parse(plain);
  // The scene exercises the scan: sprites come and go across the frames.
  const upserted = (f) =>
    f.calls.filter(([kind]) => kind === 'upsert').flatMap(([, list]) => list);
  assert.ok(parsed.some((f) => upserted(f).length >= 20));
  assert.ok(parsed.some((f) => f.ring));
  // Recorded from the scan as it was before it walked with forEach and
  // rejected on range first.
  assert.equal(
    createHash('sha256').update(plain).digest('hex'),
    '5738abf928802770d9d074f123f62ee8e6ac1bd6495e1243dab7a485bf2655fc',
  );
});

test('numeric dot positions draw the busy scene as the dots themselves do', () => {
  assert.equal(scanSceneLog({ xyz: 'exact' }), scanSceneLog());
});

test('a numeric position that is not finite is not trusted: the dot is measured', () => {
  assert.equal(scanSceneLog({ xyz: 'nonfinite' }), scanSceneLog());
});

test('dots copied into vectors of the scan draw the busy scene as the dots themselves do', () => {
  assert.equal(scanSceneLog({ xyz: 'into' }), scanSceneLog());
});

test('numeric positions measure exactly the distance the dots do, at the edge of the sprite band', () => {
  const eye = { x: 6_800_000, y: 0, z: 0 };
  // A payload's sprite comes in at this share of its reach.
  const weightAt = (x) =>
    Math.hypot(x - eye.x, 0, 0) < NEARBY_PAYLOAD_MAX_M * 0.94 ? 1 : 0;
  // The farthest representable x whose weight is still drawn: the next
  // double past it is not.
  let near = eye.x + 1_000_000;
  let far = eye.x + NEARBY_PAYLOAD_MAX_M;
  while (true) {
    const mid = (near + far) / 2;
    if (mid === near || mid === far) break;
    if (weightAt(mid) > 0.001) near = mid;
    else far = mid;
  }
  assert.ok(weightAt(near) > 0.001 && !(weightAt(far) > 0.001));
  const drawnAt = (x, numeric) => {
    const h = makeHarness({ eye });
    h.catalog.set(40_001, { name: 'EDGE', satelliteClass: 'imaging' });
    h.points.set(40_001, { x, y: 0, z: 0 });
    if (numeric) h.parts.rendering._pointXYZ = () => [x, 0, 0];
    h.vs._updateViewSprites(1000);
    const drawn = h.drawn.has('40001');
    h.vs._destroy();
    return drawn;
  };
  assert.equal(drawnAt(near, false), true);
  assert.equal(drawnAt(near, true), true);
  assert.equal(drawnAt(far, false), false);
  assert.equal(drawnAt(far, true), false);
});

/**
 * Bytes sampled while the view sprites scan a catalog of `count` satellites,
 * all beyond every sprite range, on each of `frames` frames, after warm
 * frames that optimize the scan as a few seconds in a page do. The heap
 * profiler samples every few bytes and keeps what a collection freed.
 */
async function scanAllocatedBytes(count, frames) {
  const h = makeHarness();
  h.state._params.catalog = 'dense';
  for (let i = 0; i < count; i++) {
    h.catalog.set(50_000 + i, { name: `FAR-${i}`, satelliteClass: 'imaging' });
    h.points.set(50_000 + i, { x: 16_000_000 + i, y: 0, z: 0 });
  }
  let worldMs = 1_000_000;
  let wallMs = 10_000;
  const frame = () => {
    h.setWorldMs((worldMs += 333));
    h.vs._updateViewSprites((wallMs += 16));
  };
  for (let i = 0; i < 300; i++) frame();
  const session = new Session();
  session.connect();
  try {
    await session.post('HeapProfiler.enable');
    await session.post('HeapProfiler.startSampling', {
      samplingInterval: 16,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
    for (let i = 0; i < frames; i++) frame();
    const { profile } = await session.post('HeapProfiler.stopSampling');
    let bytes = 0;
    const visit = (node) => {
      bytes += node.selfSize;
      for (const child of node.children ?? []) visit(child);
    };
    visit(profile.head);
    return bytes;
  } finally {
    session.disconnect();
    h.vs._destroy();
  }
}

allocationTest(
  'the catalog scan allocates nothing for each satellite it passes over',
  async () => {
    const frames = 20;
    const small = await scanAllocatedBytes(1_000, frames);
    const large = await scanAllocatedBytes(10_000, frames);
    if (process.env.SCAN_BYTES)
      console.error(
        `SCAN_BYTES small=${small} large=${large} frames=${frames}`,
      );
    // Nine thousand more satellites a frame: what a frame allocates beside the
    // scan (its signature, sets) is the same at either size.
    assert.ok(
      (large - small) / frames < 512,
      `${small} B for 1,000 satellites, ${large} B for 10,000, over ${frames} frames`,
    );
  },
);

test('the horizon is read once an update, not once a satellite, and hides the same ones', () => {
  const eye = { x: 6_450_000, y: 0, z: 0 };
  const radius = 6_378_137;
  let asked = 0;
  let read = 0;
  // In front of the eye, and below the horizon from it.
  const above = { x: 6_700_000, y: 100_000, z: 0 };
  const below = { x: 6_250_000, y: 400_000, z: 0 };
  const run = (query) => {
    const project = (p) => ({ x: 300 + p.z / 100, y: 500 });
    const h = makeHarness({ eye, project, ...query });
    for (const [id, at] of [
      [44001, above],
      [44002, below],
      [44003, { ...above, z: 50_000 }],
    ]) {
      h.points.set(id, at);
      h.catalog.set(id, {
        name: `SAT ${id}`,
        satelliteClass: 'imaging',
        group: 'resource',
      });
    }
    h.vs._updateViewSprites(0);
    return [...h.drawn.keys()].sort();
  };
  const scaled = eye.x / radius;
  const limb = scaled * scaled - 1;
  const isOccluded = (p) => {
    asked += 1;
    const tx = p.x / radius - scaled;
    const ty = p.y / radius;
    const tz = p.z / radius;
    const dot = -tx * scaled;
    return dot > limb && (dot * dot) / (tx * tx + ty * ty + tz * tz) > limb;
  };
  const byPoint = run({ isOccluded });
  assert.ok(asked >= 3);
  asked = 0;
  const byHorizon = run({
    isOccluded,
    horizonInto(out) {
      read += 1;
      const o = 1 / radius;
      out.set([o, o, o, scaled, 0, 0, limb]);
      return true;
    },
  });
  assert.deepEqual(byHorizon, byPoint);
  assert.equal(byHorizon.length, 2);
  assert.equal(asked, 0);
  assert.equal(read, 1);
});
