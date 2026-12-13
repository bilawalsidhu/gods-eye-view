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

test('buildCoverageVisibleSet early-returns with 0 scans when coverage is off, matches full sort via partial selection, and caches by selection + position revision', async () => {
  const { greatCircleKm } = await import('../../geoDistance.js');
  const state = {
    _records: [],
    _coverageMode: 'off',
    _coverageVisibleCache: null,
    _cameraPositionRevision: 0,
  };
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

  let latReads = 0;
  let seed = 1337;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const records = Array.from({ length: 5000 }, (_, i) => {
    let lat = -60 + rand() * 120;
    let lon = -170 + rand() * 340;
    const camera = {
      id: `cam-${i}`,
      get lat() {
        latReads += 1;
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
  state._records = records;
  const active = records[42];

  // Coverage off: immediate empty Set with 0 coordinate reads.
  latReads = 0;
  const offResult = p.geometry.buildCoverageVisibleSet(active);
  assert.equal(offResult.size, 0);
  assert.equal(latReads, 0, 'coverage-off must not scan catalog coordinates');

  // Coverage on: partial top-14 matches full-catalog sort exactly.
  state._coverageMode = 'on';
  const expected = new Set(
    records
      .map((r) => ({
        id: r.camera.id,
        d:
          r === active
            ? -1
            : greatCircleKm(
                { lat: active.camera.lat, lon: active.camera.lon },
                { lat: r.camera.lat, lon: r.camera.lon },
              ),
      }))
      .sort((a, b) => a.d - b.d)
      .slice(0, 14)
      .map((e) => e.id),
  );
  const actual = p.geometry.buildCoverageVisibleSet(active);
  assert.deepEqual(actual, expected);

  // Repeat call for same active + revision hits cache with only active.camera.lat read (0 neighbor scans).
  latReads = 0;
  const cached = p.geometry.buildCoverageVisibleSet(active);
  assert.deepEqual(cached, expected);
  assert.equal(latReads, 1, 'cache hit scans 0 catalog neighbors');

  // Calibrating a far camera right on top of active bumps _cameraPositionRevision and invalidates cache.
  const far = records.find((r) => !expected.has(r.camera.id));
  p.model.ensureCameraPose(far.camera);
  far.camera.basePose.lat = active.camera.lat;
  far.camera.basePose.lon = active.camera.lon;
  far.camera.calibration.offsetNorthM = 1;
  p.model.ensureCameraPose(far.camera);
  const updated = p.geometry.buildCoverageVisibleSet(active);
  assert.equal(
    updated.has(far.camera.id),
    true,
    'position revision invalidates nearest-14 cache',
  );
});
