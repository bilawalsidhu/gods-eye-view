import assert from 'node:assert/strict';
import test from 'node:test';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { fakeCameraPort } from '../../testSupport/fakeCameraPort.mjs';
import { createEarthquakesLayer } from './index.js';

const quake = (id, lon, lat) => ({
  stableId: id,
  usgsId: id,
  lon,
  lat,
  depthKm: 10,
  mag: 5,
  place: id,
  time: Date.UTC(2026, 10, 13, 15, 37),
});

/** A layer whose ground reads are counted, under a camera with `rect` in view. */
async function harness(rows, rect) {
  const sampled = [];
  const viewer = {};
  const camera = fakeCameraPort({
    pose: { height: 200_000 },
    viewRectangle: rect,
  });
  bindFakeDraw(viewer, { camera: camera.port });
  const layer = createEarthquakesLayer({
    source: { getSnapshot: async () => rows },
    overlayHost: {
      setEntries() {},
      setVisible() {},
      clearSource() {},
      hitTest: () => null,
    },
    groundHeight: (_viewer, lon, lat) => {
      sampled.push([lon, lat]);
      return 12;
    },
  });
  layer.init(viewer);
  layer.enable(viewer);
  await layer.update(viewer);
  return { layer, sampled, camera };
}

test('ground heights are read only under quakes in view', async () => {
  const alaska = quake('alaska', -153.3, 60);
  const tonga = quake('tonga', -173, -17);
  const h = await harness([tonga, alaska], {
    west: -160,
    south: 55,
    east: -145,
    north: 65,
  });
  h.layer.getDetectableObjects();
  assert.deepEqual(h.sampled, [[-153.3, 60]]);
  // Once read, a quake's height is kept: nothing is read again.
  h.layer.getDetectableObjects();
  assert.equal(h.sampled.length, 1);
});

test('a view across the antimeridian reads the quakes on both sides of it', async () => {
  const h = await harness(
    [
      quake('east', 179.7, 51),
      quake('west', -179.8, 52),
      quake('greenwich', 0, 51),
    ],
    { west: 170, south: 40, east: -170, north: 60 },
  );
  h.layer.getDetectableObjects();
  assert.deepEqual(h.sampled.map(([lon]) => lon).sort(), [-179.8, 179.7]);
});

test('a still camera is asked for its view once, however long a quake stays out of it', async () => {
  const h = await harness([quake('tonga', -173, -17)], {
    west: -160,
    south: 55,
    east: -145,
    north: 65,
  });
  let asked = 0;
  const viewRectangle = h.camera.port.viewRectangle;
  h.camera.port.viewRectangle = () => {
    asked += 1;
    return viewRectangle();
  };
  for (let i = 0; i < 5; i++) h.layer.getDetectableObjects();
  assert.equal(asked, 1);
  assert.deepEqual(h.sampled, []);
});

test('with no globe in view, no ground is read', async () => {
  const h = await harness([quake('alaska', -153.3, 60)], null);
  h.layer.getDetectableObjects();
  assert.deepEqual(h.sampled, []);
  // Turned to it later, it is read then.
  h.camera.setPose({ lon: -153, lat: 60 });
  h.camera.setViewRectangle({ west: -160, south: 55, east: -145, north: 65 });
  h.layer.getDetectableObjects();
  assert.deepEqual(h.sampled, [[-153.3, 60]]);
});
