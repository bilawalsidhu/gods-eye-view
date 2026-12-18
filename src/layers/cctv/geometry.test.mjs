// src/layers/cctv/geometry.test.mjs
// The frustum's view axis and the monitor plane's orientation are computed
// with the shared geo helpers; they must give what the renderer's own transforms
// gave, bit for bit, so frustums, probes and planes land where they did.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { createGeometry } from './geometry.js';
import { createModel } from './model.js';

function parts() {
  const p = {};
  const context = {
    state: {},
    services: { ground: {}, mesh: {}, focus: {} },
    parts: p,
  };
  p.model = createModel(context);
  p.geometry = createGeometry(context);
  return p;
}

/** The renderer's own frame, as the layer computed it before. */
function cesiumFrame(camera, atPos) {
  const h = Cesium.Math.toRadians(camera.headingDeg);
  const p = Cesium.Math.toRadians(camera.pitchDeg);
  const enu = Cesium.Transforms.eastNorthUpToFixedFrame(atPos);
  const rot = Cesium.Matrix4.getMatrix3(enu, new Cesium.Matrix3());
  const dirEnu = new Cesium.Cartesian3(
    Math.sin(h) * Math.cos(p),
    Math.cos(h) * Math.cos(p),
    Math.sin(p),
  );
  const upEnu = new Cesium.Cartesian3(
    -Math.sin(p) * Math.sin(h),
    -Math.sin(p) * Math.cos(h),
    Math.cos(p),
  );
  const dir = Cesium.Matrix3.multiplyByVector(
    rot,
    dirEnu,
    new Cesium.Cartesian3(),
  );
  const up = Cesium.Matrix3.multiplyByVector(
    rot,
    upEnu,
    new Cesium.Cartesian3(),
  );
  const right = Cesium.Cartesian3.cross(dir, up, new Cesium.Cartesian3());
  const normal = Cesium.Cartesian3.negate(dir, new Cesium.Cartesian3());
  const orientation = Cesium.Quaternion.fromRotationMatrix(
    new Cesium.Matrix3(
      right.x,
      up.x,
      normal.x,
      right.y,
      up.y,
      normal.y,
      right.z,
      up.z,
      normal.z,
    ),
  );
  return { dir, up, orientation };
}

const xyz = (v) => [v.x, v.y, v.z];

test('the frustum axis and plane orientation match the renderer transforms exactly', () => {
  const { geometry, model } = parts();
  let seed = 7;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let i = 0; i < 500; i++) {
    const camera = {
      headingDeg: random() * 360,
      pitchDeg: -89 + random() * 120,
    };
    const atPos = Cesium.Cartesian3.fromDegrees(
      -180 + random() * 360,
      -89 + random() * 178,
      random() * 3000,
    );
    const expected = cesiumFrame(camera, atPos);
    const frame = geometry.frustumFrameEcef(camera, atPos);
    assert.deepEqual(xyz(frame.dir), xyz(expected.dir));
    assert.deepEqual(xyz(frame.up), xyz(expected.up));
    const q = model.planeOrientationFor(camera, atPos);
    const e = expected.orientation;
    assert.deepEqual([q.x, q.y, q.z, q.w], [e.x, e.y, e.z, e.w]);
  }
});

test('the activation probe clamps the range once its ray answers, unless the camera moved on', async () => {
  const { createRendering } = await import('./rendering.js');
  const p = {};
  const state = { _activeCameraId: 'cam', _viewer: {} };
  const context = {
    state,
    services: { ground: {}, mesh: {}, focus: {} },
    parts: p,
  };
  const written = [];
  const footprints = [];
  let restyles = 0;
  let notices = 0;
  let hitAtM = 80;
  p.model = createModel(context);
  p.geometry = createGeometry(context);
  p.rendering = {
    ...createRendering(context),
    canPickFromRay: () => true,
    refreshCoverageStyles: () => (restyles += 1),
    // The first surface `hitAtM` metres along the axis.
    obstructionHit: async (origin, direction) => ({
      x: origin.x + direction.x * hitAtM,
      y: origin.y + direction.y * hitAtM,
      z: origin.z + direction.z * hitAtM,
    }),
  };
  p.calibration = { normalizeCalibration: () => ({ rangeScale: 1 }) };
  p.ground = {
    groundAltFor: () => 100,
    resolveFootprintGround: async (r) =>
      footprints.push(p.geometry.footprintPose(r)),
  };
  p.presentation = { notifyListeners: () => (notices += 1) };
  p.drawSets = { writeLines: (lines) => written.push(lines) };
  p.projection = { updatePlanePlacement() {} };
  const record = {
    camera: {
      id: 'cam',
      lon: -97.74,
      lat: 30.27,
      headingDeg: 90,
      pitchDeg: -10,
      fovDeg: 60,
      rangeM: 200,
      mountHeightM: 8,
    },
    coverageEntities: [],
  };
  state._recordById = new Map([['cam', record]]);
  p.geometry.applyFrustumGeometry(record, 100);
  assert.equal(record.frustumGeometry.rangeM, 200, 'unclamped at first');

  const landed = p.geometry.runActivationObstructionProbe(record);
  assert.equal(record.probeClampRangeM, null, 'the answer is still to come');
  await landed;
  const clamp = p.geometry.activationProbeClampRange(200, 80);
  assert.ok(Math.abs(record.probeClampRangeM - clamp) < 1e-6);
  assert.ok(
    Math.abs(record.frustumGeometry.rangeM - clamp) < 1e-6,
    'the geometry is rewritten at the clamp, from the ground it had',
  );
  assert.equal(record.frustumGeometry.mount.alt, 108);
  assert.deepEqual(
    footprints,
    [p.geometry.footprintPose(record)],
    "the clamped plane's footprint ground is asked for",
  );
  assert.ok(
    Math.abs(footprints[0].rangeM - clamp) < 1e-6,
    'at the clamped pose',
  );
  assert.deepEqual([restyles, notices], [1, 1]);

  // A probe whose camera is deactivated before it answers lands nothing.
  hitAtM = 50;
  const stale = p.geometry.runActivationObstructionProbe(record);
  p.geometry.clearProbeClampOnDeactivation(record, () => {});
  await stale;
  assert.equal(record.probeClampRangeM, null);

  // Nor does one whose record a re-init replaced for the same camera.
  const replaced = p.geometry.runActivationObstructionProbe(record);
  state._recordById = new Map([['cam', { ...record }]]);
  await replaced;
  assert.equal(record.probeClampRangeM, null);
});

/** The coverage cohort as the whole-catalog sort chose it. */
function sortedCohort(records, active, greatCircleKm, limit, radiusKm) {
  const ranked = records.map((record) => ({
    record,
    distKm:
      record === active
        ? -1
        : greatCircleKm(
            { lat: active.camera.lat, lon: active.camera.lon },
            { lat: record.camera.lat, lon: record.camera.lon },
          ),
  }));
  ranked.sort((a, b) => a.distKm - b.distKm);
  const primary = ranked.filter(
    (entry) => entry.distKm <= radiusKm || entry.distKm === -1,
  );
  return new Set(
    (primary.length >= limit ? primary : ranked)
      .slice(0, limit)
      .map((entry) => entry.record.camera.id),
  );
}

test("the coverage cohort is the whole-catalog sort's, kept until the camera or a position changes", async () => {
  const { greatCircleKm } = await import('../../geoDistance.js');
  const { COVERAGE_NEIGHBOR_LIMIT, COVERAGE_NEIGHBOR_RADIUS_KM } =
    await import('./policy.js');
  const state = { _records: [], _coverageVisibleCache: null };
  const p = {};
  const context = {
    state,
    services: { ground: {}, mesh: {}, focus: {} },
    parts: p,
  };
  p.calibration = {
    normalizeCalibration: (v) => ({
      offsetNorthM: 0,
      offsetEastM: 0,
      headingDeg: 0,
      pitchDeg: 0,
      fovDeg: 0,
      rangeScale: 1,
      heightM: 0,
      ...v,
    }),
  };
  p.model = createModel(context);
  p.geometry = createGeometry(context);

  let reads = 0;
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  // A dense city (ties included) inside a sparse world.
  const records = Array.from({ length: 4000 }, (_, i) => {
    const city = i % 3 === 0;
    let lat = city
      ? 30.27 + Math.round(rand() * 40) / 2000
      : -60 + rand() * 120;
    let lon = city
      ? -97.74 + Math.round(rand() * 40) / 2000
      : -170 + rand() * 340;
    const camera = {
      id: `cam-${i}`,
      get lat() {
        reads += 1;
        return lat;
      },
      set lat(v) {
        lat = v;
      },
      get lon() {
        return lon;
      },
      set lon(v) {
        lon = v;
      },
      headingDeg: 0,
      pitchDeg: -10,
      fovDeg: 60,
      rangeM: 300,
      mountHeightM: 10,
    };
    return { camera };
  });
  for (const record of records) p.model.ensureCameraPose(record.camera);
  state._records = records;
  const cohort = (active) =>
    sortedCohort(
      records,
      active,
      greatCircleKm,
      COVERAGE_NEIGHBOR_LIMIT,
      COVERAGE_NEIGHBOR_RADIUS_KM,
    );

  // In a city (within the radius) and out in the sparse world (beyond it).
  for (const active of [records[0], records[3], records[1], records[2]])
    assert.deepEqual(
      p.geometry.buildCoverageVisibleSet(active),
      cohort(active),
    );
  // An active camera the catalog does not hold ranks every record.
  const outside = { camera: { ...records[6].camera, id: 'outside' } };
  assert.deepEqual(
    p.geometry.buildCoverageVisibleSet(outside),
    cohort(outside),
  );

  const active = records[42];
  const expected = cohort(active);
  assert.deepEqual(p.geometry.buildCoverageVisibleSet(active), expected);
  reads = 0;
  assert.deepEqual(p.geometry.buildCoverageVisibleSet(active), expected);
  assert.equal(reads, 1, 'asked again, no other camera is read');

  // Calibrating a far camera onto the active one moves it into the cohort.
  const far = records.find((r) => !expected.has(r.camera.id));
  far.camera.basePose.lat = active.camera.lat;
  far.camera.basePose.lon = active.camera.lon;
  far.camera.calibration = { offsetNorthM: 1 };
  p.model.ensureCameraPose(far.camera);
  const moved = p.geometry.buildCoverageVisibleSet(active);
  assert.equal(moved.has(far.camera.id), true);
  assert.deepEqual(moved, cohort(active));
});

test('the overlap count skips a camera by latitude only when it cannot overlap', () => {
  const state = { _records: [], _neighborCountCache: null };
  const p = {};
  p.geometry = createGeometry({
    state,
    services: { ground: {}, mesh: {}, focus: {} },
    parts: p,
  });
  // km per degree of latitude on the mean sphere `greatCircleKm` uses.
  const KM_PER_DEG = (6371.0088 * Math.PI) / 180;
  const target = { camera: { id: 't', lat: 10, lon: 20, rangeM: 500 } };
  // Two 500 m ranges overlap within 0.92 km: due north, just inside and
  // just beyond.
  const north = (id, km) => ({
    camera: { id, lat: 10 + km / KM_PER_DEG, lon: 20, rangeM: 500 },
  });
  // Cameras a degree or more away in latitude: their longitude, which the
  // distance reads, must never be read.
  let farReads = 0;
  const far = Array.from({ length: 50 }, (_, i) => {
    const lat = 11 + i * 0.01;
    return {
      camera: {
        id: `far-${i}`,
        lat,
        get lon() {
          farReads += 1;
          return 20;
        },
        rangeM: 500,
      },
    };
  });
  state._records = [
    target,
    north('inside', 0.9199),
    north('beyond', 0.9201),
    ...far,
  ];
  assert.equal(
    p.geometry.coverageNeighborCount(target),
    1,
    'the camera just inside is counted, the one just beyond is not',
  );
  assert.equal(farReads, 0, 'cameras far in latitude are skipped unmeasured');
});

test('the coverage cohort ranks the catalog keeping no list longer than its limit', async () => {
  const { COVERAGE_NEIGHBOR_LIMIT } = await import('./policy.js');
  const state = { _records: [], _coverageVisibleCache: null };
  const p = {};
  p.geometry = createGeometry({
    state,
    services: { ground: {}, mesh: {}, focus: {} },
    parts: p,
  });
  let seed = 7;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  state._records = Array.from({ length: 2000 }, (_, i) => ({
    camera: {
      id: `cam-${i}`,
      lat: 30 + rand() * 0.2,
      lon: -97 + rand() * 0.2,
    },
  }));
  // Every array the ranking makes or grows, through Array's own methods.
  const methods = [
    'push',
    'unshift',
    'splice',
    'concat',
    'map',
    'filter',
    'flatMap',
    'slice',
    'sort',
    'toSorted',
  ];
  const originals = methods.map((name) => Array.prototype[name]);
  let longest = 0;
  methods.forEach((name, i) => {
    const original = originals[i];
    Array.prototype[name] = function (...args) {
      const out = original.apply(this, args);
      longest = Math.max(
        longest,
        this.length,
        Array.isArray(out) ? out.length : 0,
      );
      return out;
    };
  });
  let cohort;
  try {
    cohort = p.geometry.buildCoverageVisibleSet(state._records[0]);
  } finally {
    methods.forEach((name, i) => {
      Array.prototype[name] = originals[i];
    });
  }
  assert.equal(cohort.size, COVERAGE_NEIGHBOR_LIMIT);
  assert.ok(
    longest <= COVERAGE_NEIGHBOR_LIMIT,
    `a list of ${longest} for a cohort of ${COVERAGE_NEIGHBOR_LIMIT}`,
  );
});
