import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as Cesium from 'cesium';
import { eciToGeodetic, gstime, propagate, twoline2satrec } from 'satellite.js';
import { createControls } from './controls.js';
import { issModelSpec } from './issModel.js';
import { createOrbits } from './orbits.js';
import {
  ISS_NORAD,
  POINT_STYLES,
  TIANGONG_MODEL_URL,
  TIANGONG_NORAD,
  TRACK_VIEW_FROM_HIGH_SCALE,
  TRACK_VIEW_FROM_IMAGING,
  TRACK_VIEW_FROM_LEO,
} from './policy.js';
import { createRendering } from './rendering.js';
import { createStationModel, stationModelShouldShow } from './stationModel.js';
import { createTracking } from './tracking.js';
import { tiangongIsModule, tiangongModelSpec } from './tiangongModel.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { fakeCameraPort } from '../../testSupport/fakeCameraPort.mjs';

test('Tiangong is CSS (TIANHE) by NORAD number, with Cockpit views and joints', () => {
  const spec = tiangongModelSpec();
  assert.equal(spec.norad, TIANGONG_NORAD);
  assert.equal(typeof spec.cockpitMount, 'function');
  assert.equal(typeof spec.createArticulation().update, 'function');
});

test("the ISS spec keeps the ISS's own rules; its ring has none", () => {
  const spec = issModelSpec({ parts: {} });
  assert.equal(spec.norad, ISS_NORAD);
  assert.equal(spec.key, 'iss');
  assert.equal(typeof spec.cockpitMount, 'function');
  assert.equal(typeof spec.createTelemetry, 'function');
  // Its ring is drawn only while tracked, as for every satellite.
  assert.equal(spec.syncOrbit, null);
});

test("the station's modules are CSS (…) entries; ships are vehicles", () => {
  assert.equal(
    tiangongIsModule(TIANGONG_NORAD, { name: 'CSS (TIANHE)' }),
    true,
  );
  assert.equal(tiangongIsModule(53239, { name: 'CSS (WENTIAN)' }), true);
  assert.equal(tiangongIsModule(54216, { name: 'CSS (MENGTIAN)' }), true);
  assert.equal(tiangongIsModule(60000, { name: 'SHENZHOU-23 (SZ-23)' }), false);
  assert.equal(tiangongIsModule(60001, { name: 'TIANZHOU-10' }), false);
  assert.equal(
    tiangongIsModule(60002, undefined),
    true,
    'unknown: not a vehicle',
  );
});

test("a station model shows on its dot's rules", () => {
  const shown = {
    enabled: true,
    showPoints: true,
    hasStation: true,
    classVisible: true,
    tracked: false,
  };
  assert.equal(stationModelShouldShow(shown), true);
  assert.equal(stationModelShouldShow({ ...shown, hasStation: false }), false);
  assert.equal(
    stationModelShouldShow({ ...shown, classVisible: false, tracked: true }),
    true,
  );
});

test('the shipped asset is centred on the station, in meters, with its own textures', () => {
  const glb = readFileSync(
    new URL(`../../../public${TIANGONG_MODEL_URL}`, import.meta.url),
  );
  assert.equal(glb.toString('latin1', 0, 4), 'glTF');
  const jsonLength = glb.readUInt32LE(12);
  const gltf = JSON.parse(glb.subarray(20, 20 + jsonLength).toString('utf8'));
  assert.deepEqual(gltf.scenes[0].nodes.length, 1);
  const root = gltf.nodes[gltf.scenes[0].nodes[0]];
  assert.equal(root.name, 'tiangong');
  // The same compression and texture format as the ISS file.
  assert.ok(gltf.extensionsUsed.includes('KHR_draco_mesh_compression'));
  assert.ok(gltf.extensionsUsed.includes('EXT_texture_webp'));
  assert.ok(gltf.textures.length > 0);
  assert.equal(gltf.animations ?? undefined, undefined);
  // Station extents (without the vehicles): 41.9 m across the lab wings,
  // 57.2 m along the flight direction. The root puts their centre at the
  // origin, so minimumPixelSize scales about the orbital position.
  const vehicles = new Set([
    'SHENZHOU_FORWARD',
    'SHENZHOU_NADIR',
    'TIANZHOU_AFT',
  ]);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const visit = (index) => {
    const node = gltf.nodes[index];
    if (vehicles.has(node.name)) return;
    const offset = node.translation ?? [0, 0, 0];
    for (const primitive of gltf.meshes[node.mesh]?.primitives ?? []) {
      const accessor = gltf.accessors[primitive.attributes.POSITION];
      for (let i = 0; i < 3; i++) {
        min[i] = Math.min(min[i], accessor.min[i] + offset[i]);
        max[i] = Math.max(max[i], accessor.max[i] + offset[i]);
      }
    }
    (node.children ?? []).forEach(visit);
  };
  root.children.forEach(visit);
  assert.ok(Math.abs(max[0] - min[0] - 41.9) < 0.1, `X ${max[0] - min[0]}`);
  assert.ok(Math.abs(max[2] - min[2] - 57.2) < 0.1, `Z ${max[2] - min[2]}`);
  for (let i = 0; i < 3; i++)
    assert.ok(
      Math.abs((min[i] + max[i]) / 2 + root.translation[i]) < 0.05,
      `centre ${i}`,
    );
});

test('Tiangong suppresses docked Shenzhou/Wentian companion dots at 20 Mm globe range and omits untracked ones from detectable objects', (t) => {
  const CSS_TLE = twoline2satrec(
    '1 48274U 21035A   24001.50000000  .00016717  00000-0  30370-3 0  9993',
    '2 48274  41.4740 247.4627 0006703 130.5360 325.0288 15.59377579432323',
  );
  const STRANGER_TLE = twoline2satrec(
    '1 32711U 08014A   24001.50000000  .00000015  00000-0  10000-3 0  9990',
    '2 32711  97.5000 110.0000 0002000  90.0000 180.0000 14.80000000123456',
  );
  const AT_MS = Date.UTC(2024, 0, 1, 12, 30, 0);
  const date = new Date(AT_MS);
  const geo = eciToGeodetic(propagate(CSS_TLE, date).position, gstime(date));
  const c = Cesium.Cartesian3.fromRadians(
    geo.longitude,
    geo.latitude,
    geo.height * 1000,
  );
  const stationPos = { x: c.x, y: c.y, z: c.z };
  const strangerPos = { ...stationPos, x: stationPos.x + 500_000 };
  const camera = fakeCameraPort({
    pose: { position: { ...stationPos, z: stationPos.z + 20_000_000 } },
  });
  const viewer = { canvas: { clientHeight: 1000 } };
  const { draw, unbind } = bindFakeDraw(viewer, { camera: camera.port });
  const WENTIAN = 53239;
  const SHENZHOU = 60000;
  const STRANGER = 32711;
  const state = {
    now: () => AT_MS,
    _enabled: true,
    _params: {
      showPoints: true,
      showOrbits: false,
      classes: { stations: true, probes: true },
    },
    _points: new Map(),
    _orbitPaths: new Map(),
    _catalog: new Map([
      [
        TIANGONG_NORAD,
        {
          satrec: CSS_TLE,
          group: 'stations',
          satelliteClass: 'stations',
          name: 'CSS (TIANHE)',
        },
      ],
      [
        WENTIAN,
        {
          satrec: CSS_TLE,
          group: 'stations',
          satelliteClass: 'stations',
          name: 'CSS (WENTIAN)',
        },
      ],
      [
        SHENZHOU,
        {
          satrec: CSS_TLE,
          group: 'stations',
          satelliteClass: 'stations',
          name: 'SHENZHOU-20',
        },
      ],
      [
        STRANGER,
        {
          satrec: STRANGER_TLE,
          group: 'visual',
          satelliteClass: 'probes',
          name: 'STRANGER',
        },
      ],
    ]),
    _viewer: viewer,
    _trackedNorad: null,
    _trackedFrameGeo: null,
    _trackedFrameNumber: -1,
    _dockedCompanions: new Set(),
    _cockpitHiddenPath: null,
    _detectionObjects: new Map(),
    _denseIds: [],
  };
  const parts = {
    cockpit: { _cockpitHeld: () => false },
  };
  parts.orbits = createOrbits({ state, services: {}, parts });
  parts.rendering = createRendering({
    state,
    services: { focus: {} },
    parts,
  });
  parts.stationModels = [
    createStationModel(
      {
        ...tiangongModelSpec(),
        maxDistanceM: 1_000_000,
      },
      { state, services: {}, parts },
    ),
  ];
  parts.controls = createControls({
    state,
    services: { layerState: { isExplicitLayerStateOrigin: () => false } },
    parts,
    source: {},
  });
  t.after(() => {
    parts.stationModels[0]._destroyStationModel();
    parts.rendering._detach();
    unbind();
  });

  parts.rendering._attach(viewer);
  parts.rendering._addPoint(TIANGONG_NORAD, stationPos, POINT_STYLES.iss);
  parts.rendering._addPoint(WENTIAN, stationPos, POINT_STYLES.iss);
  parts.rendering._addPoint(SHENZHOU, stationPos, POINT_STYLES.iss);
  parts.rendering._addPoint(STRANGER, strangerPos, POINT_STYLES.visual);

  parts.stationModels[0]._updateStationModel(AT_MS);
  parts.rendering._flushPoints();

  const pointsKey = [...draw.sets.keys()].find((id) => id.endsWith(':points'));
  const pts = draw.set(pointsKey).items;
  assert.deepEqual(
    pts.get(String(WENTIAN)).displayRange,
    [0, 0],
    'docked Wentian module suppressed at 20 Mm globe range',
  );
  assert.deepEqual(
    pts.get(String(SHENZHOU)).displayRange,
    [0, 0],
    'docked Shenzhou spacecraft suppressed at 20 Mm globe range',
  );
  assert.equal(pts.get(String(STRANGER)).displayRange, undefined);

  const detectableIds = () =>
    parts.controls.methods
      .getDetectableObjects()
      .map((entry) => entry.sourceId)
      .sort((a, b) => a - b);

  assert.deepEqual(
    detectableIds(),
    [STRANGER, TIANGONG_NORAD],
    'untracked suppressed docked companions are omitted from detectable objects',
  );

  // Tracking a docked companion keeps it detectable while remaining companions stay suppressed.
  state._trackedNorad = SHENZHOU;
  assert.deepEqual(
    detectableIds(),
    [STRANGER, TIANGONG_NORAD, SHENZHOU],
    'a tracked docked companion remains detectable at globe range',
  );

  // Even when the station GLB is visible up close (_visualPosition non-null),
  // a tracked docked companion outside Cockpit remains detectable while the
  // station GLB itself and untracked companions stay omitted.
  const origModels = parts.stationModels;
  parts.stationModels = [
    {
      norad: TIANGONG_NORAD,
      _visualPosition: () => stationPos,
      _standsInFor: (id) => id === WENTIAN || id === SHENZHOU,
      _suppressesCompanion: (id) => id === WENTIAN || id === SHENZHOU,
    },
  ];
  assert.deepEqual(
    detectableIds(),
    [STRANGER, SHENZHOU],
    'tracked docked companion stays detectable when station GLB is visible up close',
  );

  // Non-array array-like stationModels (e.g. { length: 1 }) must not throw.
  parts.stationModels = { length: 1 };
  assert.doesNotThrow(() => detectableIds());
  parts.stationModels = origModels;
});

test('getDetectableObjects omits unrelated background satellites while a GNSS constellation highlight is active', (t) => {
  const AT_MS = Date.UTC(2024, 0, 1, 12, 30, 0);
  const pos = { x: 20_000_000, y: 0, z: 0 };
  const viewer = { canvas: { clientHeight: 1000 } };
  const { unbind } = bindFakeDraw(viewer, {
    camera: fakeCameraPort({
      pose: { position: { x: 40_000_000, y: 0, z: 0 } },
    }).port,
  });
  const state = {
    now: () => AT_MS,
    _enabled: true,
    _params: {
      showPoints: true,
      showOrbits: false,
      classes: { stations: true, imaging: true, telecom: true, probes: true },
    },
    _points: new Map(),
    _orbitPaths: new Map(),
    _catalog: new Map([
      [
        36287,
        {
          group: 'beidou',
          constellation: 'beidou',
          satelliteClass: 'telecom',
          name: 'BEIDOU-2 G1',
        },
      ],
      [
        43001,
        {
          group: 'beidou',
          constellation: 'beidou',
          satelliteClass: 'telecom',
          name: 'BEIDOU-3 M1',
        },
      ],
      [
        44804,
        {
          group: 'geo',
          constellation: null,
          satelliteClass: 'telecom',
          name: 'JCSAT-17',
        },
      ],
      [
        36585,
        {
          group: 'gps-ops',
          constellation: 'gps',
          satelliteClass: 'telecom',
          name: 'GPS BIIF-1',
        },
      ],
      [
        53355,
        {
          group: 'military',
          constellation: null,
          satelliteClass: 'probes',
          name: 'SBIRS GEO-6',
        },
      ],
    ]),
    _viewer: viewer,
    _trackedNorad: 36287,
    _constellationHighlight: 'beidou',
    _dockedCompanions: new Set(),
    _detectionObjects: new Map(),
    _denseIds: [],
  };
  const parts = {
    cockpit: { _cockpitHeld: () => false },
    stationModels: [],
  };
  parts.rendering = createRendering({
    state,
    services: { focus: {} },
    parts,
  });
  parts.controls = createControls({
    state,
    services: { layerState: { isExplicitLayerStateOrigin: () => false } },
    parts,
    source: {},
  });
  t.after(() => {
    parts.rendering._detach();
    unbind();
  });
  parts.rendering._attach(viewer);
  for (const id of state._catalog.keys()) {
    parts.rendering._addPoint(id, pos, POINT_STYLES.visual);
  }

  // While BeiDou highlight is active, ONLY BeiDou satellites emit detection
  // labels/brackets — unrelated JCSAT-17 / GPS / SBIRS are omitted cleanly.
  const active = parts.controls.methods.getDetectableObjects({ maxCount: 2 });
  assert.deepEqual(
    active.map((o) => o.sourceId).sort((a, b) => a - b),
    [36287, 43001],
  );
  assert.equal(
    active.find((o) => o.sourceId === 43001)?.salience,
    2,
    'highlighted GNSS siblings carry elevated salience',
  );

  // Clearing constellation highlight restores normal whole-sky detection labels.
  state._constellationHighlight = null;
  state._trackedNorad = null;
  const restored = parts.controls.methods.getDetectableObjects();
  assert.deepEqual(
    restored.map((o) => o.sourceId).sort((a, b) => a - b),
    [36287, 36585, 43001, 44804, 53355],
  );
});

test('LEO imaging satellites use wider downward follow framing (~2.2 Mm) while stations and MEO/GEO keep their own framing', () => {
  const captured = new Map();
  const state = {
    now: () => Date.UTC(2026, 4, 1, 12, 0, 0),
    _enabled: true,
    _params: { showOrbits: false, showPoints: true },
    _catalog: new Map([
      [
        40115,
        {
          name: 'WORLDVIEW-3 (WV-3)',
          group: 'earth-obs',
          satelliteClass: 'imaging',
          satrec: { kind: 'wv3' },
        },
      ],
      [
        25544,
        {
          name: 'ISS (ZARYA)',
          group: 'stations',
          satelliteClass: 'stations',
          satrec: { kind: 'iss' },
        },
      ],
      [
        43001,
        {
          name: 'BEIDOU-3 M1',
          group: 'beidou',
          constellation: 'beidou',
          satelliteClass: 'telecom',
          satrec: { kind: 'beidou' },
        },
      ],
    ]),
    _points: new Map([
      [40115, {}],
      [25544, {}],
      [43001, {}],
    ]),
    _orbitPaths: new Map(),
    _viewer: null,
    _trackedNorad: null,
    _dockedCompanions: new Set(),
  };
  const altitudes = { wv3: 617_000, iss: 420_000, beidou: 21_500_000 };
  const parts = {
    orbits: {
      propagatePosition: (satrec) => ({
        latitude: 30,
        longitude: -97,
        altitude: altitudes[satrec.kind],
      }),
    },
    labels: {
      _syncIssOverlay() {},
      _dockedCompanionNames: () => [],
    },
    controls: {
      _pointStyleFor: () => ({ color: [1, 1, 1, 1] }),
      satelliteVisualsVisible: () => false,
      _classVisible: () => true,
    },
    rendering: {
      _hidePoint() {},
      _restorePoint() {},
      _showOrbitPath() {},
      _hideOrbitPath() {},
      _setOrbitPathShown() {},
      _setPointShown() {},
      _setConstellationHighlight() {},
      _removeTrackedEntity() {},
      _pointPosition: () => ({ x: 6_378_000, y: 0, z: 0 }),
      _drawnFrameNumber: () => 1,
      _addTrackedEntity: ({ viewFrom }) => {
        captured.set(state._trackedNorad, viewFrom);
        return { id: `sat:${state._trackedNorad}` };
      },
    },
    stationModels: [],
    cockpit: { _syncCockpitSubjectVisuals() {} },
  };
  const tracking = createTracking({
    state,
    services: {
      focus: { clearFocusTarget() {} },
      context: {
        clearTrackedSubjectContext() {},
        getContextStore: () => null,
        refreshTrackedSubjectContext() {},
        selectTrackedSubjectContext() {},
      },
      readout: { refreshTrackedReadout() {} },
    },
    parts,
    source: {},
  });

  tracking._trackSatellite(40115, { follow: false, center: false });
  tracking._trackSatellite(25544, { follow: false, center: false });
  tracking._trackSatellite(43001, { follow: false, center: false });

  const wv3View = captured.get(40115);
  assert.deepEqual(wv3View, TRACK_VIEW_FROM_IMAGING);
  const wv3RangeM = Math.hypot(wv3View.x, wv3View.y, wv3View.z);
  assert.ok(
    wv3RangeM >= 2_100_000 && wv3RangeM <= 2_350_000,
    `expected ~2.2 Mm imaging range, got ${Math.round(wv3RangeM)} m`,
  );
  // Verify the nadir ground footprint at 617 km projects cleanly above the
  // bottom dock (y < 75% even at a 45° vertical FOV).
  const horiz = Math.hypot(wv3View.x, wv3View.y);
  const elev = Math.atan2(wv3View.z, horiz);
  const nadirTan =
    (617_000 * Math.cos(elev)) / (wv3RangeM + 617_000 * Math.sin(elev));
  const yPct45Fov = 50 + (nadirTan / Math.tan((22.5 * Math.PI) / 180)) * 50;
  assert.ok(
    yPct45Fov < 75,
    `expected nadir footprint above bottom dock (y < 75%), got ${yPct45Fov.toFixed(1)}%`,
  );

  assert.deepEqual(captured.get(25544), TRACK_VIEW_FROM_LEO);
  assert.deepEqual(captured.get(43001), {
    x: TRACK_VIEW_FROM_LEO.x * TRACK_VIEW_FROM_HIGH_SCALE,
    y: TRACK_VIEW_FROM_LEO.y * TRACK_VIEW_FROM_HIGH_SCALE,
    z: TRACK_VIEW_FROM_LEO.z * TRACK_VIEW_FROM_HIGH_SCALE,
  });
});
