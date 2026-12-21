import assert from 'node:assert/strict';
import test from 'node:test';
import { bindRenderer } from '../render/rendererOf.js';
import { fromDegreesInto } from '../geo/ellipsoid.js';
import { applicationServices } from '../services/application.js';
import { createAnnotationResolver } from './resolver.js';

const { pickWorldFromScreen, pickWorldFromScreenAsync } =
  createAnnotationResolver({ featureSource: applicationServices.features });

const at = (lon, lat, height = 0) => {
  const out = { x: 0, y: 0, z: 0 };
  fromDegreesInto(lon, lat, height, out);
  return out;
};

// Per canvas pixel: what each stage of the cascade answers there.
const STAGES = new Map([
  // A depth hit.
  ['0,0', { position: at(1, 2, 30), ellipsoid: at(1, 2), globe: null }],
  // A degenerate depth pick falls to the ellipsoid.
  [
    '200,0',
    { position: { x: NaN, y: 0, z: 0 }, ellipsoid: at(3, 4), globe: null },
  ],
  // Sky: no depth, no ellipsoid, the globe along the ray.
  ['200,100', { position: null, ellipsoid: null, globe: at(5, 6, 900) }],
  // Nothing at all.
  ['100,50', { position: null, ellipsoid: null, globe: null }],
  // A centre-of-the-earth depth pick and no ellipsoid: the globe.
  [
    '0,100',
    { position: { x: 1, y: 1, z: 1 }, ellipsoid: null, globe: at(7, 8) },
  ],
]);
const POINTS = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0.5, 0.5],
  [0, 1],
];

function bindFakeQuery(t, { pickPositionsAsync } = {}) {
  const viewer = {};
  const asked = [];
  const stage = (x, y) => STAGES.get(`${x},${y}`);
  const query = {
    pickPosition: (x, y) => stage(x, y).position,
    pickEllipsoid: (x, y) => stage(x, y).ellipsoid,
    pickRay: (x, y) => ({ x, y }),
    pickGlobe: (ray) => stage(ray.x, ray.y).globe,
    pickPositionsAsync:
      pickPositionsAsync ??
      ((points) => {
        asked.push(points);
        return Promise.resolve(points.map(({ x, y }) => ({ ...stage(x, y) })));
      }),
  };
  const unbind = bindRenderer(viewer, {
    query,
    canvas: { clientWidth: 200, clientHeight: 100 },
  });
  t.after(unbind);
  return { viewer, asked };
}

test('the asynchronous pick answers each point as the synchronous cascade does', async (t) => {
  const { viewer, asked } = bindFakeQuery(t);
  const hits = await pickWorldFromScreenAsync(viewer, POINTS);
  assert.deepEqual(asked, [
    [
      { x: 0, y: 0 },
      { x: 200, y: 0 },
      { x: 200, y: 100 },
      { x: 100, y: 50 },
      { x: 0, y: 100 },
    ],
  ]);
  assert.deepEqual(
    hits,
    POINTS.map(([x, y]) => pickWorldFromScreen(viewer, x, y)),
  );
  assert.equal(hits[3], null);
  assert.ok(Math.abs(hits[0].height - 30) < 1e-6);
});

test('without asynchronous picks the caller picks synchronously; a failed read answers synchronously', async (t) => {
  const none = bindFakeQuery(t, { pickPositionsAsync: () => null });
  assert.equal(pickWorldFromScreenAsync(none.viewer, POINTS), null);
  assert.equal(pickWorldFromScreenAsync({}, POINTS), null);
  const failing = bindFakeQuery(t, {
    pickPositionsAsync: () => Promise.reject(new Error('lost')),
  });
  assert.deepEqual(
    await pickWorldFromScreenAsync(failing.viewer, POINTS),
    POINTS.map(([x, y]) => pickWorldFromScreen(failing.viewer, x, y)),
  );
  const disposed = bindFakeQuery(t, {
    pickPositionsAsync: () => Promise.resolve(null),
  });
  assert.equal(await pickWorldFromScreenAsync(disposed.viewer, POINTS), null);
});
