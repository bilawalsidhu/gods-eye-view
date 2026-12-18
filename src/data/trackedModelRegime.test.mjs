

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  trackedModelZoomActive,
  TRACKED_MODEL_ENTER_ALT_M,
  TRACKED_MODEL_EXIT_ALT_M,
  FLEET_MODEL_ALT_CEIL_M,
  TRACKED_MODEL_EXIT_RATIO,
} from './trackedModelRegime.js';
import * as Cesium from 'cesium';
import flightsLayer, {
  _setTrackedFlightRefreshStateForTest,
  _trackedModelRegimeActiveForTest as flightsRegimeActive,
  _updateTrackedModelForTest as flightsDriveTrackedModel,
  _trackedBillboardColorForTest as flightsTrackedBillboardColor,
  _driveFleetModelHandoffForTest as flightsDriveFleetModel,
  _ensureFleetModelForTest as flightsEnsureFleetModel,
} from './flights.js';
import militaryFlightsLayer, {
  _setTrackedMilitaryRefreshStateForTest,
  _trackedModelRegimeActiveForTest as militaryRegimeActive,
  _updateTrackedModelForTest as militaryDriveTrackedModel,
  _trackedBillboardColorForTest as militaryTrackedBillboardColor,
  _driveFleetModelHandoffForTest as militaryDriveFleetModel,
  _ensureFleetModelForTest as militaryEnsureFleetModel,
} from './militaryFlights.js';
import { clearTr3bRegistry, setTr3b } from './tr3bRegistry.js';
import { reportMeshFloorCell, _clearMeshFloorCellsForTest } from './groundFloor.js';

const BAND_WIDTH_M = TRACKED_MODEL_EXIT_ALT_M - TRACKED_MODEL_ENTER_ALT_M;

const INSIDE_BAND_M = TRACKED_MODEL_ENTER_ALT_M + BAND_WIDTH_M / 2;

const FAR_OUTSIDE_M = TRACKED_MODEL_EXIT_ALT_M * 2;

const WELL_INSIDE_M = TRACKED_MODEL_ENTER_ALT_M / 2;

test('the tracked 3D takeover sits at the owner-playtested swap distance', () => {

  assert.equal(TRACKED_MODEL_ENTER_ALT_M, 150_000);
  assert.equal(trackedModelZoomActive(600_000, false), false,
    'the owner explicitly called 2D correct at ~600 km — it must not model there');
  assert.equal(trackedModelZoomActive(140_000, false), true,
    'inside the ruled swap distance the model owns the visual');
});

test('the tracked contact swaps NEARER than the fleet — a recorded inversion, not a bug', () => {

  assert.equal(FLEET_MODEL_ALT_CEIL_M, 800_000,
    'mirror of MODEL_ALT_CEIL_M in both flight layers');
  assert.ok(TRACKED_MODEL_ENTER_ALT_M < FLEET_MODEL_ALT_CEIL_M,
    'the tracked contact deliberately enters 3D closer in than the fleet does');
  assert.equal(trackedModelZoomActive(FLEET_MODEL_ALT_CEIL_M - 1, false), false,
    'just inside the fleet ceiling the tracked contact is still 2D');
});

test('enter and exit thresholds are ASYMMETRIC — the anti-flap band', () => {
  assert.equal(TRACKED_MODEL_EXIT_RATIO, 1.15);
  assert.equal(TRACKED_MODEL_EXIT_ALT_M, 172_500);
  assert.equal(TRACKED_MODEL_EXIT_ALT_M, TRACKED_MODEL_ENTER_ALT_M * TRACKED_MODEL_EXIT_RATIO,
    'the exit ceiling stays derived from enter, so retuning enter carries the band with it');
  assert.ok(TRACKED_MODEL_EXIT_ALT_M > TRACKED_MODEL_ENTER_ALT_M,
    'a single shared threshold is exactly the flapping bug this prevents');
});

test('the regime enters at the enter ceiling and leaves only past the exit ceiling', () => {

  assert.equal(trackedModelZoomActive(TRACKED_MODEL_EXIT_ALT_M + 1, false), false);
  assert.equal(trackedModelZoomActive(TRACKED_MODEL_ENTER_ALT_M + 1, false), false);
  assert.equal(trackedModelZoomActive(TRACKED_MODEL_ENTER_ALT_M, false), false,
    'the ceiling itself is still outside — the regime is strictly below it');
  assert.equal(trackedModelZoomActive(TRACKED_MODEL_ENTER_ALT_M - 1, false), true);

  assert.equal(trackedModelZoomActive(TRACKED_MODEL_ENTER_ALT_M + 1, true), true,
    'crossing back over the ENTER ceiling must not hand back — that is the flap');
  assert.equal(trackedModelZoomActive(TRACKED_MODEL_EXIT_ALT_M - 1, true), true);
  assert.equal(trackedModelZoomActive(TRACKED_MODEL_EXIT_ALT_M, true), false);
  assert.equal(trackedModelZoomActive(TRACKED_MODEL_EXIT_ALT_M + 1, true), false);
});

test('an orbit sitting AT the boundary never flaps', () => {

  let active = trackedModelZoomActive(TRACKED_MODEL_ENTER_ALT_M - BAND_WIDTH_M / 4, false);
  assert.equal(active, true, 'the orbit begins inside the regime');
  let transitions = 0;
  for (let i = 0; i < 40; i++) {
    const wobble = (i % 2 === 0 ? 1 : -1) * (BAND_WIDTH_M / 8);
    const next = trackedModelZoomActive(TRACKED_MODEL_ENTER_ALT_M + wobble, active);
    if (next !== active) transitions++;
    active = next;
  }
  assert.equal(transitions, 0, 'the hysteresis band absorbs boundary wobble entirely');
  assert.equal(active, true);
});

test('a missing camera height reads as infinitely far out, never as "zoomed in"', () => {
  for (const height of [undefined, null, NaN, Infinity]) {
    assert.equal(trackedModelZoomActive(height, false), false);
    assert.equal(trackedModelZoomActive(height, true), false,
      'a torn-down viewer must not latch the model on');
  }
});

const ICAO = 'abc123';

if (typeof globalThis.window === 'undefined') {
  globalThis.window = { dispatchEvent() { return true; }, addEventListener() {}, removeEventListener() {} };
}

function viewerAtHeight(height, { tilesLoaded = true, sampleHeight = () => undefined } = {}) {
  const tileset = { show: true, tilesLoaded };
  return {
    camera: {
      positionCartographic: { height },
      positionWC: Cesium.Cartesian3.fromDegrees(-97.71, 30.21, 5000),
      frustum: { fovy: Cesium.Math.toRadians(60) },
    },
    scene: {
      canvas: { clientHeight: 900 },
      frameState: { frameNumber: 1 },
      primitives: { length: 1, get() { return tileset; } },
      sampleHeight,
    },
    tileset,
    trackedEntity: undefined,
    entities: { remove() {} },
  };
}

function contactBillboard() {
  return {
    position: Cesium.Cartesian3.fromDegrees(-97.71, 30.21, 10_668),
    color: null,
    show: true,
    rotation: 0,
  };
}

function recordingModelCollection() {
  const added = [];
  return { added, add(m) { added.push(m); }, remove() {}, isDestroyed() { return false; } };
}

const LAYERS = [
  {
    name: 'flights',
    layer: flightsLayer,
    regimeActive: flightsRegimeActive,
    driveTrackedModel: flightsDriveTrackedModel,
    driveFleetModel: flightsDriveFleetModel,
    ensureFleetModel: flightsEnsureFleetModel,
    trackedBillboardColor: flightsTrackedBillboardColor,
    bellyM: 6.719,
    seed({ viewer, tracked = true, icao24 = ICAO, modelCollection = null, onGround = false, models = [] }) {
      const billboard = contactBillboard();
      _setTrackedFlightRefreshStateForTest({
        icao24,
        entity: null,
        billboard,
        billboardCollection: { show: true, remove() {} },
        viewer,
        tracked,
        models,
        modelCollection,
        meta: { callsign: 'TEST123 ', altitude: 10_668, klass: 'airliner', onGround },
      });
      return billboard;
    },
  },
  {
    name: 'militaryFlights',
    layer: militaryFlightsLayer,
    regimeActive: militaryRegimeActive,
    driveTrackedModel: militaryDriveTrackedModel,
    driveFleetModel: militaryDriveFleetModel,
    ensureFleetModel: militaryEnsureFleetModel,
    trackedBillboardColor: militaryTrackedBillboardColor,
    bellyM: 5.631 * 0.8,
    seed({ viewer, tracked = true, icao24 = ICAO, modelCollection = null, onGround = false, models = [] }) {
      const billboard = contactBillboard();
      _setTrackedMilitaryRefreshStateForTest({
        icao24,
        entity: null,
        billboard,
        billboardCollection: { show: true, remove() {} },
        viewer,
        tracked,
        models,
        modelCollection,
        meta: { callsign: 'TEST123 ', altitudeFt: 35_000, klass: 'fastjet', onGround },
      });
      return billboard;
    },
  },
];

for (const fixture of LAYERS) {
  test(`${fixture.name}: production fleet loader admits a HIDDEN primitive and fails back to 2D`, async () => {
    clearTr3bRegistry();
    fixture.layer.stopTracking();
    fixture.layer.setParams({ models3d: true });

    const realFrom = Cesium.Model.fromGltfAsync;
    const viewer = viewerAtHeight(30_000, { tilesLoaded: false });
    const position = Cesium.Cartesian3.fromDegrees(-97.71, 30.21, 10_668);
    const loadedCollection = recordingModelCollection();
    const loadingModel = {
      modelMatrix: Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY),
      ready: false,
      show: true,
      scale: 1,
      destroy() {},
    };

    try {
      const loadingIcao = fixture.name === 'flights' ? 'a0f201' : 'b0f201';
      Cesium.Model.fromGltfAsync = () => Promise.resolve(loadingModel);
      const billboard = fixture.seed({
        viewer,
        tracked: false,
        icao24: loadingIcao,
        onGround: true,
        modelCollection: loadedCollection,
      });
      const admitted = await fixture.ensureFleetModel(loadingIcao);
      assert.equal(admitted, loadingModel, 'the production fleet loader admits the resolved primitive');
      assert.equal(loadedCollection.added.length, 1, 'the production loader adds it once');
      assert.equal(loadingModel.ready, false);

      assert.equal(loadingModel.show, false, 'admission hides the primitive until it is placed');
      assert.equal(loadingModel.scale, 1, 'and never touches its scale to do it');
      assert.equal(billboard.show, true, 'the 2D billboard owns the cold loading state');

      const nearby = fixture.layer.getNearby(billboard.position, 1_000, 50)
        .find((object) => object.icao24 === loadingIcao);
      assert.ok(nearby, 'fleet proximity retains the billboard-owned loading contact');
      assert.ok(Cesium.Cartesian3.equalsEpsilon(nearby.position, billboard.position, 0, 1e-6),
        'fleet proximity stays at the billboard rather than the unplaced model');

      fixture.driveFleetModel({ icao24: loadingIcao, position, course: 92 });
      assert.equal(loadingModel.show, false);
      assert.equal(loadingModel.scale, 1);
      assert.equal(billboard.show, true, 'cold terrain preserves the same visible 2D owner');

      const failedIcao = fixture.name === 'flights' ? 'a0f202' : 'b0f202';
      const failedCollection = recordingModelCollection();
      Cesium.Model.fromGltfAsync = () => Promise.reject(new Error('simulated fleet GLB failure'));
      const failedBillboard = fixture.seed({
        viewer,
        tracked: false,
        icao24: failedIcao,
        onGround: true,
        modelCollection: failedCollection,
      });
      const failedModel = await fixture.ensureFleetModel(failedIcao);
      assert.equal(failedModel, null, 'a rejected fleet GLB is never admitted');
      assert.equal(failedCollection.added.length, 0);
      assert.equal(failedBillboard.show, true,
        'fleet load rejection leaves the 2D owner visible');
      assert.ok(fixture.layer.getNearby(failedBillboard.position, 1_000, 50)
        .some((object) => object.icao24 === failedIcao),
      'fleet load rejection leaves the contact in the billboard proximity cohort');
    } finally {
      Cesium.Model.fromGltfAsync = realFrom;
      fixture.layer.setParams({ models3d: false });
      fixture.layer.stopTracking();
    }
  });

  test(`${fixture.name}: grounded fleet handoff waits through terrain load and keeps one visual owner`, () => {
    clearTr3bRegistry();
    fixture.layer.stopTracking();

    const realNow = Date.now;
    let now = 4_000_000;
    Date.now = () => now;
    let sampleCalls = 0;
    const sampledHeight = 187.5;
    const viewer = viewerAtHeight(30_000, {
      tilesLoaded: false,
      sampleHeight: () => { sampleCalls++; return sampledHeight; },
    });
    const icao24 = fixture.name === 'flights' ? 'a0f101' : 'b0f101';
    const model = {
      modelMatrix: Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY),
      ready: true,
      show: true,
    };
    const position = Cesium.Cartesian3.fromDegrees(-97.71, 30.21, 10_668);

    try {
      const billboard = fixture.seed({
        viewer,
        tracked: false,
        icao24,
        onGround: true,
        models: [[icao24, model]],
      });
      billboard.show = false;

      let ownsVisual = fixture.driveFleetModel({ icao24, position, course: 92 });
      assert.equal(ownsVisual, false, 'cold terrain cannot transfer ownership to 3D');
      assert.equal(model.show, false, 'the ready primitive is hidden until ground resolves');
      assert.equal(billboard.show, true, 'the 2D contact returns in the same handoff turn');
      assert.ok(model.show || billboard.show, 'the contact never has both visuals hidden');
      assert.equal(sampleCalls, 0, 'cold tiles do not force sampleHeight');

      now += 1000;
      viewer.tileset.tilesLoaded = true;
      ownsVisual = fixture.driveFleetModel({ icao24, position, course: 92 });
      assert.equal(ownsVisual, false, 'the miss backoff remains in force before two seconds');
      assert.equal(sampleCalls, 0, 'backoff prevents an early synchronous sample');
      assert.ok(model.show || billboard.show, 'backoff still leaves a visible owner');

      now += 1500;
      ownsVisual = fixture.driveFleetModel({ icao24, position, course: 92 });
      assert.equal(ownsVisual, true, 'the model takes over after a valid terrain sample');
      assert.equal(sampleCalls, 1, 'the settled terrain is sampled exactly once');
      assert.equal(model.show, true);
      assert.equal(billboard.show, false);
      assert.ok(model.show || billboard.show, 'successful handoff keeps a visible owner');
      const placed = Cesium.Matrix4.getTranslation(model.modelMatrix, new Cesium.Cartesian3());
      const placedHeight = Cesium.Cartographic.fromCartesian(placed).height;
      assert.ok(Math.abs(placedHeight - (sampledHeight + fixture.bellyM)) < 0.001,
        `placement uses the exact ${fixture.bellyM} m asset-measured belly offset`);

      viewer.tileset.tilesLoaded = false;
      const datumShifted = Cesium.Cartesian3.fromDegrees(-97.71, 30.21, -500);
      ownsVisual = fixture.driveFleetModel({ icao24, position: datumShifted, course: 92 });
      assert.equal(ownsVisual, true,
        'a poll-time vertical datum change does not invalidate a stationary snap');
      assert.equal(sampleCalls, 1, 'the height-normalized cache does not resample vertically');
      assert.ok(model.show || billboard.show, 'datum transition keeps a visible owner');

      const taxied = Cesium.Cartesian3.fromDegrees(-97.709, 30.21, -500);
      ownsVisual = fixture.driveFleetModel({ icao24, position: taxied, course: 92 });
      assert.equal(ownsVisual, true,
        'a taxi-invalidated snap is HELD through the resample outage, not dropped');
      assert.equal(model.show, true, 'no 3D→2D pop while the resample is backing off');
      assert.equal(billboard.show, false);
      assert.equal(sampleCalls, 1, 'and the hold costs no extra synchronous sample');
      const held = Cesium.Matrix4.getTranslation(model.modelMatrix, new Cesium.Cartesian3());
      assert.ok(Math.abs(Cesium.Cartographic.fromCartesian(held).height
        - (sampledHeight + fixture.bellyM)) < 0.001,
      'the hold places the model on the last MEASURED floor, not on the feed altitude');

      const farTaxied = Cesium.Cartesian3.fromDegrees(-97.707, 30.21, -500);
      ownsVisual = fixture.driveFleetModel({ icao24, position: farTaxied, course: 92 });
      assert.equal(ownsVisual, false,
        'past HELD_SNAP_MAX_DRIFT_M the hold is released and the model is withheld');
      assert.equal(model.show, false);
      assert.equal(billboard.show, true);
      assert.ok(model.show || billboard.show, 'release returns atomically to 2D');

      const failedIcao = fixture.name === 'flights' ? 'a0f102' : 'b0f102';
      const failedBillboard = fixture.seed({
        viewer,
        tracked: false,
        icao24: failedIcao,
        onGround: true,
        models: [],
      });
      failedBillboard.show = false;
      ownsVisual = fixture.driveFleetModel({
        icao24: failedIcao,
        position,
        course: 92,
      });
      assert.equal(ownsVisual, false, 'a missing/failed model never claims ownership');
      assert.equal(failedBillboard.show, true, 'load failure keeps the billboard visible');
    } finally {
      Date.now = realNow;
      fixture.layer.stopTracking();
    }
  });

  test(`${fixture.name}: a held snap is dropped when measured ground contradicts it`, () => {

    clearTr3bRegistry();
    fixture.layer.stopTracking();
    fixture.layer.setParams({ models3d: false });
    _clearMeshFloorCellsForTest();

    const realNow = Date.now;
    let now = 5_000_000;
    Date.now = () => now;
    let sampleCalls = 0;
    let sampled = 120;
    const viewer = viewerAtHeight(30_000, {
      tilesLoaded: true,
      sampleHeight: () => { sampleCalls++; return sampled; },
    });
    const icao24 = fixture.name === 'flights' ? 'a0f103' : 'b0f103';
    const model = {
      modelMatrix: Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY),
      ready: true,
      show: true,
    };

    const placedHeightM = () => Cesium.Cartographic.fromCartesian(
      Cesium.Matrix4.getTranslation(model.modelMatrix, new Cesium.Cartesian3()),
    ).height;

    const LAT = 30.21;
    const A_LON = -97.71;

    const B_LON = -97.7079;
    const B_GROUND_M = 150;

    try {
      const billboard = fixture.seed({
        viewer,
        tracked: false,
        icao24,
        onGround: true,
        models: [[icao24, model]],
      });
      billboard.show = false;

      const atA = Cesium.Cartesian3.fromDegrees(A_LON, LAT, 0);
      const atB = Cesium.Cartesian3.fromDegrees(B_LON, LAT, 0);
      const taxiM = Cesium.Cartesian3.distance(
        Cesium.Ellipsoid.WGS84.scaleToGeodeticSurface(atA, new Cesium.Cartesian3()),
        Cesium.Ellipsoid.WGS84.scaleToGeodeticSurface(atB, new Cesium.Cartesian3()),
      );
      assert.ok(taxiM > 50 && taxiM < 250,
        `the repro must sit INSIDE the drift bound to be a repro (taxi ${taxiM.toFixed(1)} m)`);

      let ownsVisual = fixture.driveFleetModel({ icao24, position: atA, course: 92 });
      assert.equal(ownsVisual, true, 'a measured snap at A hands the visual to the model');
      assert.equal(sampleCalls, 1);
      assert.ok(Math.abs(placedHeightM() - (sampled + fixture.bellyM)) < 0.001,
        'the model stands on the measured 120 m at A');

      reportMeshFloorCell(LAT, B_LON, B_GROUND_M);

      viewer.tileset.tilesLoaded = false;
      now += 60_000;
      ownsVisual = fixture.driveFleetModel({ icao24, position: atB, course: 92 });
      assert.equal(sampleCalls, 1, 'the missing resample fires no new sample');
      assert.equal(ownsVisual, false,
        'a held measurement contradicted by measured ground must not place the model');
      assert.equal(model.show, false, 'nothing is drawn 30 m under the apron');
      assert.equal(billboard.show, true, 'the floored 2D billboard is the honest fallback');
      assert.ok(model.show || billboard.show, 'the release is atomic — never both hidden');

      for (let i = 0; i < 5; i++) {
        now += 60_000;
        assert.equal(fixture.driveFleetModel({ icao24, position: atB, course: 92 }), false,
          'repeated misses must not resurrect the dropped hold');
        assert.equal(model.show, false);
      }

      sampled = B_GROUND_M;
      viewer.tileset.tilesLoaded = true;
      now += 60_000;
      ownsVisual = fixture.driveFleetModel({ icao24, position: atB, course: 92 });
      assert.equal(ownsVisual, true, 'a fresh sample at B restores the model');
      assert.equal(sampleCalls, 2);
      assert.ok(Math.abs(placedHeightM() - (B_GROUND_M + fixture.bellyM)) < 0.001,
        "the restored model stands on B's 150 m, not on the stale 120 m");

      const C_LON = -97.7064;
      const atC = Cesium.Cartesian3.fromDegrees(C_LON, LAT, 0);
      const rollM = Cesium.Cartesian3.distance(
        Cesium.Ellipsoid.WGS84.scaleToGeodeticSurface(atB, new Cesium.Cartesian3()),
        Cesium.Ellipsoid.WGS84.scaleToGeodeticSurface(atC, new Cesium.Cartesian3()),
      );
      assert.ok(rollM > 50 && rollM < 250,
        `the downhill leg must also sit inside the bound (roll ${rollM.toFixed(1)} m)`);
      reportMeshFloorCell(LAT, C_LON, B_GROUND_M - 50);
      viewer.tileset.tilesLoaded = false;
      now += 60_000;
      ownsVisual = fixture.driveFleetModel({ icao24, position: atC, course: 92 });
      assert.equal(ownsVisual, true,
        'a cell reading BELOW the hold is the floor chain under-reading, not burial — the hold stands');
      assert.equal(model.show, true, 'the contact keeps its model through a downhill taxi');
      assert.ok(Math.abs(placedHeightM() - (B_GROUND_M + fixture.bellyM)) < 0.001,
        'and it keeps standing on the measurement it actually has');
    } finally {
      Date.now = realNow;
      fixture.layer.stopTracking();
      _clearMeshFloorCellsForTest();
    }
  });

  test(`${fixture.name}: grounded tracked model waits for a valid terrain snap with no visual gap`, async () => {
    clearTr3bRegistry();
    fixture.layer.stopTracking();
    fixture.layer.setParams({ models3d: false });

    const realFrom = Cesium.Model.fromGltfAsync;
    const realNow = Date.now;
    let now = 3_000_000;
    Date.now = () => now;
    let sampleCalls = 0;
    let sampledHeight = undefined;
    const viewer = viewerAtHeight(30_000, {
      tilesLoaded: false,
      sampleHeight: () => { sampleCalls++; return sampledHeight; },
    });
    const collection = recordingModelCollection();
    const model = {
      modelMatrix: Cesium.Matrix4.clone(Cesium.Matrix4.IDENTITY),
      ready: false,
      show: true,
      scale: 1,
      destroy() {},
    };
    Cesium.Model.fromGltfAsync = () => Promise.resolve(model);

    try {
      const billboard = fixture.seed({
        viewer,
        modelCollection: collection,
        onGround: true,
        icao24: fixture.name === 'flights' ? 'a0f001' : 'b0f001',
      });

      fixture.driveTrackedModel();
      await Promise.resolve(); await Promise.resolve();
      assert.equal(collection.added.length, 1, 'the loaded primitive enters the scene once');
      assert.equal(model.ready, false, 'the production loader is still awaiting GPU readiness');
      assert.equal(model.show, false, 'the loading primitive is admitted hidden, not zero-scaled');
      assert.equal(model.scale, 1, 'its scale is left to the pixel-cap driver');
      assert.equal(fixture.trackedBillboardColor().alpha, 1,
        'the tracked billboard remains opaque while the model lacks safe placement');
      assert.equal(sampleCalls, 0, 'cold tiles do not force a synchronous sample');
      const loadingDetection = fixture.layer.getDetectableObjects({ maxCount: 50 })
        .find((object) => object.sourceId === (fixture.name === 'flights' ? 'a0f001' : 'b0f001'));
      assert.ok(loadingDetection, 'the tracked billboard remains detectable while its model loads');
      assert.ok(Cesium.Cartesian3.equalsEpsilon(
        loadingDetection.position,
        billboard.position,
        0,
        1e-6,
      ), 'a hidden tracked model cannot steal the detection anchor');
      billboard.show = false;
      const loadingNearby = fixture.layer.getNearby(billboard.position, 1_000, 50)
        .find((object) => object.icao24 === (fixture.name === 'flights' ? 'a0f001' : 'b0f001'));
      assert.ok(loadingNearby, 'the tracked contact remains in proximity while its model loads');
      assert.ok(Cesium.Cartesian3.equalsEpsilon(
        loadingNearby.position,
        billboard.position,
        0,
        1e-6,
      ), 'a hidden tracked model cannot steal the proximity position');

      now += 1000;
      viewer.tileset.tilesLoaded = true;
      sampledHeight = 187.5;
      fixture.driveTrackedModel();
      assert.equal(sampleCalls, 0, 'the tracked path honors the same retry backoff before sampling');
      assert.equal(model.show, false, 'retry backoff keeps the unplaced primitive hidden');
      assert.equal(fixture.trackedBillboardColor().alpha, 1,
        'retry backoff leaves the tracked billboard opaque');

      now += 1500;
      fixture.driveTrackedModel();
      assert.equal(sampleCalls, 1, 'the first settled turn samples once');
      assert.equal(model.show, false, 'terrain alone does not reveal an unready model');
      assert.equal(fixture.trackedBillboardColor().alpha, 1,
        'the billboard retains ownership until GPU readiness too');

      model.ready = true;
      fixture.driveTrackedModel();
      assert.equal(model.show, true, 'the model appears only after its snapped matrix is written');
      assert.equal(fixture.trackedBillboardColor().alpha, 0,
        'the billboard becomes transparent only when the model actually owns the visual');
      const placed = Cesium.Matrix4.getTranslation(model.modelMatrix, new Cesium.Cartesian3());
      const placedHeight = Cesium.Cartographic.fromCartesian(placed).height;
      assert.ok(Math.abs(placedHeight - (sampledHeight + fixture.bellyM)) < 0.001,
        `tracked placement uses the exact ${fixture.bellyM} m asset-measured belly offset`);

      viewer.tileset.tilesLoaded = false;
      sampledHeight = undefined;
      billboard.position = Cesium.Cartesian3.fromDegrees(-97.71, 30.21, -500);
      fixture.driveTrackedModel();
      assert.equal(model.show, true,
        'a successful cached snap survives a poll-time vertical datum change');
      assert.equal(sampleCalls, 1,
        'a stationary vertical-only change does not consume another terrain sample');

      billboard.position = Cesium.Cartesian3.fromDegrees(-97.709, 30.21, -500);
      fixture.driveTrackedModel();
      assert.equal(model.show, true,
        'a taxi-invalidated tracked snap is HELD through the resample outage');
      assert.equal(fixture.trackedBillboardColor().alpha, 0,
        'the model still owns the visual, so the billboard stays transparent');
      assert.equal(sampleCalls, 1, 'the hold costs no extra synchronous sample');

      billboard.position = Cesium.Cartesian3.fromDegrees(-97.707, 30.21, -500);
      fixture.driveTrackedModel();
      assert.equal(model.show, false,
        'past HELD_SNAP_MAX_DRIFT_M the hold is released and the model is withheld');
      assert.equal(fixture.trackedBillboardColor().alpha, 1,
        'there is no invisible-owner gap while the replacement snap is unavailable');
    } finally {
      Cesium.Model.fromGltfAsync = realFrom;
      Date.now = realNow;
      fixture.layer.stopTracking();
    }
  });

  test(`${fixture.name}: the tracked contact goes 3D with the fleet 3D toggle OFF`, () => {
    clearTr3bRegistry();
    fixture.layer.setParams({ models3d: false });
    assert.equal(fixture.layer.getParams().models3d, false, 'the fleet toggle really is off');

    fixture.seed({ viewer: viewerAtHeight(INSIDE_BAND_M) });
    assert.equal(fixture.regimeActive(), false);

    fixture.seed({ viewer: viewerAtHeight(WELL_INSIDE_M) });
    assert.equal(fixture.regimeActive(), true,
      'zoom-driven 2D↔3D is DEFAULT for the tracked contact');
    assert.equal(fixture.layer.getParams().models3d, false,
      'and it never arms the fleet toggle as a side effect');
  });

  test(`${fixture.name}: the tracked regime is hysteretic across a live zoom in/out`, () => {
    clearTr3bRegistry();
    fixture.layer.setParams({ models3d: false });
    const viewer = viewerAtHeight(FAR_OUTSIDE_M);
    fixture.seed({ viewer });
    assert.equal(fixture.regimeActive(), false, 'starts far out, in 2D');

    viewer.camera.positionCartographic.height = TRACKED_MODEL_ENTER_ALT_M - 1;
    assert.equal(fixture.regimeActive(), true, '3D at the enter ceiling');

    viewer.camera.positionCartographic.height = INSIDE_BAND_M;
    assert.equal(fixture.regimeActive(), true, 'the exit band holds the model');

    viewer.camera.positionCartographic.height = TRACKED_MODEL_EXIT_ALT_M + 1;
    assert.equal(fixture.regimeActive(), false, 'past the exit ceiling, 2D returns');

    viewer.camera.positionCartographic.height = TRACKED_MODEL_ENTER_ALT_M - 1;
    assert.equal(fixture.regimeActive(), true);
    viewer.camera.positionCartographic.height = TRACKED_MODEL_EXIT_ALT_M + 1;
    assert.equal(fixture.regimeActive(), false);
  });

  test(`${fixture.name}: deselect + re-track the SAME contact re-enters at the ENTER ceiling`, () => {

    clearTr3bRegistry();
    fixture.layer.setParams({ models3d: false });

    const viewer = viewerAtHeight(TRACKED_MODEL_ENTER_ALT_M - 1);
    fixture.seed({ viewer });
    assert.equal(fixture.regimeActive(), true);

    viewer.camera.positionCartographic.height = INSIDE_BAND_M;
    assert.equal(fixture.regimeActive(), true, 'the ORIGINAL selection still holds in the band');

    fixture.layer.stopTracking();
    fixture.seed({ viewer });
    assert.equal(fixture.regimeActive(), false,
      'a re-tracked contact must pass the ENTER ceiling again, not inherit the exit band');

    viewer.camera.positionCartographic.height = TRACKED_MODEL_ENTER_ALT_M - 1;
    assert.equal(fixture.regimeActive(), true);
    fixture.layer.stopTracking();
  });

  test(`${fixture.name}: a converted TR-3B never takes the model, at any zoom`, () => {
    clearTr3bRegistry();
    fixture.layer.setParams({ models3d: false });
    const viewer = viewerAtHeight(1);
    fixture.seed({ viewer });
    assert.equal(fixture.regimeActive(), true, 'control: an unconverted contact does model');

    setTr3b(ICAO, true);
    fixture.seed({ viewer });
    assert.equal(fixture.regimeActive(), false,
      'there is no TR-3B GLB — the triangle billboard stays the visual all the way in');

    setTr3b(ICAO, false);
    fixture.seed({ viewer });
    assert.equal(fixture.regimeActive(), true, 'un-converting restores the handoff');
    clearTr3bRegistry();
  });

  test(`${fixture.name}: deselecting drops the regime even zoomed all the way in`, () => {
    clearTr3bRegistry();
    fixture.layer.setParams({ models3d: false });
    const viewer = viewerAtHeight(1);
    fixture.seed({ viewer });
    assert.equal(fixture.regimeActive(), true);

    fixture.seed({ viewer, tracked: false });
    assert.equal(fixture.regimeActive(), false,
      'with no selection there is no tracked model to own the visual');
  });

  test(`${fixture.name}: turning the fleet toggle ON does not disturb the tracked regime`, () => {
    clearTr3bRegistry();
    const viewer = viewerAtHeight(WELL_INSIDE_M);
    fixture.seed({ viewer });
    fixture.layer.setParams({ models3d: true });
    assert.equal(fixture.regimeActive(), true);
    fixture.layer.setParams({ models3d: false });
    assert.equal(fixture.regimeActive(), true,
      'the fleet toggle owns the FLEET; the selected contact is independent of it');
  });
}

async function driveFrames(fixture, count, clock) {
  for (let i = 0; i < count; i++) {
    fixture.driveTrackedModel();
    await Promise.resolve(); await Promise.resolve();
    clock.advance(2000);
  }
}

for (const fixture of LAYERS) {
  test(`${fixture.name}: a rejecting GLB loader is bounded, not a per-frame retry loop`, async () => {
    clearTr3bRegistry();
    fixture.layer.setParams({ models3d: false });

    const realFrom = Cesium.Model.fromGltfAsync;
    const realNow = Date.now;
    let now = 1_000_000;
    const clock = { advance(ms) { now += ms; } };
    Date.now = () => now;
    let attempts = 0;
    const requested = [];
    Cesium.Model.fromGltfAsync = ({ url }) => {
      attempts++; requested.push(url);
      return Promise.reject(new Error('simulated missing GLB'));
    };

    const realWarn = console.warn;
    const warnings = [];
    console.warn = (...args) => { warnings.push(args.join(' ')); };

    try {
      const collection = recordingModelCollection();
      const viewer = viewerAtHeight(30_000);
      const billboard = fixture.seed({ viewer, modelCollection: collection });
      assert.equal(fixture.regimeActive(), true, 'the regime is open, so the driver will try to load');

      await driveFrames(fixture, 12, clock);
      const settled = attempts;
      assert.ok(settled > 0, 'it must actually try');
      assert.ok(settled <= 3,
        `a failing asset must give up within 3 attempts per selection, got ${settled}`);

      await driveFrames(fixture, 25, clock);
      assert.equal(attempts, settled,
        'once latched, further frames must not re-ask for the same failed asset');

      assert.equal(collection.added.length, 0, 'a failed load never puts a model up');
      assert.equal(fixture.trackedBillboardColor().alpha, 1,
        'a rejected tracked model leaves the tracked billboard opaque');
      assert.equal(billboard.show, true,
        'a rejected model never creates a frame with both visual representations hidden');

      assert.equal(warnings.length, 1, 'the give-up is announced once, not per frame');
      assert.ok(warnings[0].includes(requested[0]), `the warning names the asset: ${warnings[0]}`);

      fixture.layer.stopTracking();
      fixture.seed({ viewer, icao24: 'def456', modelCollection: collection });
      await driveFrames(fixture, 3, clock);
      assert.ok(attempts > settled, 'selecting another contact restores the retry budget');
    } finally {
      Cesium.Model.fromGltfAsync = realFrom;
      Date.now = realNow;
      console.warn = realWarn;
      fixture.layer.stopTracking();
    }
  });

  test(`${fixture.name}: the failure latch clears on a same-icao re-track too`, async () => {
    clearTr3bRegistry();
    fixture.layer.setParams({ models3d: false });

    const realFrom = Cesium.Model.fromGltfAsync;
    const realNow = Date.now;
    const realWarn = console.warn;
    let now = 2_000_000;
    const clock = { advance(ms) { now += ms; } };
    Date.now = () => now;
    let attempts = 0;
    Cesium.Model.fromGltfAsync = () => { attempts++; return Promise.reject(new Error('simulated missing GLB')); };
    console.warn = () => {};

    try {
      const collection = recordingModelCollection();
      const viewer = viewerAtHeight(30_000);
      fixture.seed({ viewer, modelCollection: collection });
      await driveFrames(fixture, 12, clock);
      const latched = attempts;
      await driveFrames(fixture, 10, clock);
      assert.equal(attempts, latched, 'latched for this selection');

      fixture.layer.stopTracking();
      fixture.seed({ viewer, modelCollection: collection });
      await driveFrames(fixture, 3, clock);
      assert.ok(attempts > latched,
        're-tracking the same contact is a new selection and gets its retries back');
    } finally {
      Cesium.Model.fromGltfAsync = realFrom;
      Date.now = realNow;
      console.warn = realWarn;
      fixture.layer.stopTracking();
    }
  });
}

test('both layers gate the tracked-model load and record its failures', async () => {
  const { readFile } = await import('node:fs/promises');
  for (const name of ['flights.js', 'militaryFlights.js']) {
    const source = await readFile(new URL(`./${name}`, import.meta.url), 'utf8');
    assert.match(source, /!_trackedModel && !_trackedModelLoading && _trackedModelLoadAllowed\(\)/,
      `${name}: the driver asks permission before starting another tracked-model load`);
    assert.match(source, /_noteTrackedModelLoadFailure\(trackedSpec\.url, err\)/,
      `${name}: a rejected load is recorded against this selection, not silently retried`);

    assert.match(source, /_releaseTrackedModel\(\);\n  _resetTrackedSelectionState\(\);/,
      `${name}: deselect clears the per-selection latches in the production path`);
    assert.match(source, /_trackedIcao = icao24;\n  _resetTrackedSelectionState\(\);/,
      `${name}: selecting a contact starts from a clean per-selection state`);
  }
});

test('the tracked regime never consults the fleet models3d toggle', async () => {
  const { readFile } = await import('node:fs/promises');
  for (const name of ['flights.js', 'militaryFlights.js']) {
    const source = await readFile(new URL(`./${name}`, import.meta.url), 'utf8');
    const regime = /function _trackedModelRegimeActive\(\) \{[\s\S]*?\n\}/.exec(source)?.[0];
    assert.ok(regime, `${name}: _trackedModelRegimeActive is defined`);
    assert.doesNotMatch(regime, /_models3dEnabled|_modelRegimeActive\(\)/,
      `${name}: the tracked contact's handoff is default-on, not gated on the fleet toggle`);
    assert.match(regime, /trackedModelZoomActive\(/,
      `${name}: the tracked contact uses the shared hysteretic zoom policy`);

    const fleet = /function _modelRegimeActive\(\) \{[\s\S]*?\n\}/.exec(source)?.[0];
    assert.match(fleet, /if \(!_models3dEnabled\) return false;/,
      `${name}: the fleet regime still obeys the DISPLAY-rail 3D toggle`);
  }
});
