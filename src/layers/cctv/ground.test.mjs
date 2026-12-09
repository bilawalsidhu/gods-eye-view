import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGround } from './ground.js';
import { fromDegrees } from '../../geo/ellipsoid.js';

function setup(record, resolveEllipsoidalGround = async () => []) {
  const calls = { culling: 0, geometry: [], notify: 0 };
  const state = {
    _viewer: null,
    _recordById: new Map([[record.camera.id, record]]),
  };
  const parts = {
    rendering: {
      refreshHorizonCulling: () => (calls.culling++, true),
      moveCameraIcon() {},
    },
    geometryQueue: { enqueueViewGeometry() {} },
    presentation: { notifyListeners: () => calls.notify++ },
    geometry: {
      // Same choice as geometry.updateRecordGeometry on a globe with a cold floor cell.
      updateRecordGeometry(r) {
        ground.requestExactGround(r);
        calls.geometry.push(
          ground.groundPriorAltFor(r) + r.camera.mountHeightM,
        );
      },
    },
  };
  const ground = createGround({
    state,
    services: {
      ground: { resolveGroundFloorCells: async () => {} },
      terrain: { resolveEllipsoidalGround },
    },
    parts,
  });
  return { ground, calls };
}

test('a late geoid fallback leaves a drawn-terrain height in place', () => {
  const camera = {
    id: 'a',
    lat: 42,
    lon: -118,
    mountHeightM: 8,
    absoluteHeightM: 1880,
  };
  const record = {
    camera,
    position: fromDegrees(camera.lon, camera.lat, 1880),
    frustumGeometry: {},
    frustumPositions: {},
    groundSamples: {},
    groundResolved: {},
    groundPrior: { ellipsoid: 1872, source: 'drawn-terrain', rangeM: 2000 },
  };
  const { ground, calls } = setup(record);
  ground.applyLateGroundPriors(
    [record],
    [{ ellipsoid: 0, source: 'geoid-fallback' }],
  );

  assert.equal(record.groundPrior.source, 'drawn-terrain');
  assert.ok(!calls.geometry.includes(8), 'mount not lowered to the fallback');
});

const shippedCamera = (id, lat, mountGroundM) => ({
  id,
  lat,
  lon: 11,
  mountHeightM: 8,
  basePose: { lat, lon: 11 },
  groundHeights: { mountGroundM },
});

test('only cameras without a shipped ground height are asked for', async () => {
  const asked = [];
  const catalog = [
    shippedCamera('a', 48, 495),
    { id: 'b', lat: 49, lon: 11, basePose: { lat: 49, lon: 11 } },
    // Moved by its calibration since it was sampled.
    { ...shippedCamera('c', 50, 300), lat: 50.001 },
  ];
  const { ground } = setup({ camera: catalog[0] }, async (coords) => {
    asked.push(coords.map(({ lat }) => lat));
    return coords.map(({ lat }) => ({
      ellipsoid: lat * 10,
      source: 'reearth',
    }));
  });
  assert.deepEqual(await ground.resolveGroundPriors(catalog), [
    null,
    { ellipsoid: 490, source: 'reearth' },
    { ellipsoid: 500.01, source: 'reearth' },
  ]);
  assert.deepEqual(asked, [[49, 50.001]]);
  assert.deepEqual(ground.shippedGroundPrior(catalog[0]), {
    ellipsoid: 495,
    source: 'shipped',
  });

  assert.deepEqual(await ground.resolveGroundPriors([catalog[0]]), [null]);
  assert.equal(asked.length, 1, 'nothing to ask for, no request');
});

test('a camera given geometry on a globe takes the exact ground once, and keeps the shipped one when the lookup fails', async () => {
  const camera = shippedCamera('a', 48, 495);
  const record = {
    camera,
    position: fromDegrees(camera.lon, camera.lat, 503),
    frustumGeometry: {},
    frustumPositions: {},
    groundSamples: {},
    groundResolved: {},
    groundPrior: { ellipsoid: 495, source: 'shipped' },
  };
  const answers = [
    { ellipsoid: 47, source: 'geoid-fallback' },
    { ellipsoid: 492, source: 'reearth' },
  ];
  let requests = 0;
  const { ground, calls } = setup(record, async () => [answers[requests++]]);
  const settle = () => new Promise((resolve) => setTimeout(resolve));

  ground.requestExactGround(record);
  ground.requestExactGround(record);
  await settle();
  assert.equal(requests, 1);
  assert.deepEqual(record.groundPrior, { ellipsoid: 495, source: 'shipped' });
  assert.deepEqual(calls.geometry, []);

  ground.requestExactGround(record);
  await settle();
  assert.equal(requests, 2);
  assert.deepEqual(record.groundPrior, answers[1]);
  assert.deepEqual(calls.geometry, [500]);

  ground.requestExactGround(record);
  await settle();
  assert.equal(requests, 2, 'an exact height is not asked for again');
});

test('a camera moved while its ground is asked for never takes the old place’s height', async () => {
  const camera = shippedCamera('a', 48, 495);
  const record = {
    camera,
    position: fromDegrees(camera.lon, camera.lat, 503),
    frustumGeometry: {},
    frustumPositions: {},
    groundSamples: {},
    groundResolved: {},
    groundPrior: { ellipsoid: 495, source: 'shipped' },
  };
  const asked = [];
  const { ground } = setup(record, async (coords) => {
    asked.push(coords[0].lat);
    await null;
    return coords.map(({ lat }) => ({
      ellipsoid: lat * 10,
      source: 'reearth',
    }));
  });
  ground.requestExactGround(record);
  await Promise.resolve();
  camera.lat = 49;
  await new Promise((resolve) => setTimeout(resolve));
  assert.deepEqual(asked, [48, 49]);
  assert.deepEqual(record.groundPrior, { ellipsoid: 490, source: 'reearth' });

  const moving = shippedCamera('b', 50, 300);
  const other = { id: 'c', lat: 51, lon: 11 };
  const batch = ground.resolveGroundPriors([moving, other]);
  moving.lat = 50.5;
  assert.deepEqual(await batch, [null, { ellipsoid: 510, source: 'reearth' }]);
});
