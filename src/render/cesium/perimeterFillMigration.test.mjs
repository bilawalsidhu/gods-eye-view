// A revised fire whose old fill set empties keeps a ready, shown fill while
// its replacement builds in another set.
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test from 'node:test';
import './draw.js';

Cesium.ContextLimits._minimumAliasedLineWidth = 1;
Cesium.ContextLimits._maximumAliasedLineWidth = 10;

function fakeScene() {
  const added = [];
  return {
    added,
    postRender: new Cesium.Event(),
    preRender: new Cesium.Event(),
    camera: { positionWC: new Cesium.Cartesian3(2e7, 0, 0) },
    frameState: { mode: Cesium.SceneMode.SCENE3D },
    updateHeight: () => () => {},
    getHeight: () => undefined,
    primitives: {
      add: (p) => (added.push(p), p),
      remove: (p) => {
        const at = added.indexOf(p);
        if (at >= 0) added.splice(at, 1);
        return at >= 0;
      },
      length: 0,
    },
    requestRender() {},
    isDestroyed: () => false,
  };
}
const all = (host, out = []) => {
  out.push(host);
  if (host instanceof Cesium.PrimitiveCollection)
    for (let i = 0; i < host.length; i++) all(host.get(i), out);
  return out;
};
const circle = (lon, lat, r, n) => {
  const ring = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    ring.push([lon + r * Math.cos(a), lat + r * Math.sin(a)]);
  }
  ring.push(ring[0]);
  return ring;
};
const sq = (lon, lat) => [
  [lon, lat],
  [lon + 0.01, lat],
  [lon + 0.01, lat + 0.01],
  [lon, lat + 0.01],
  [lon, lat],
];

test('a revised fire keeps a ready fill while its new fill set builds', async () => {
  const { createFirePerimetersLayer } =
    await import('../../layers/perimeters/index.js');
  const scene = fakeScene();
  const viewer = { scene };
  const fires = [
    { id: 'A', containedPct: 0, anchor: { lon: -120, lat: 38 } },
    { id: 'B', containedPct: 0, anchor: { lon: -118, lat: 38 } },
  ];
  const a1 = circle(-120, 38, 0.05, 6499);
  const a2 = circle(-120, 38, 0.06, 6499);
  const b = sq(-118, 38);
  let pieces = [
    { id: 'v1/0', fireId: 'A', born: null, polygons: [[a1]], outline: [a1] },
    { id: 'v1/0', fireId: 'B', born: null, polygons: [[b]], outline: [b] },
  ];
  const layer = createFirePerimetersLayer({
    source: {
      getSnapshot: async () => ({ at: null, revision: null, fires, pieces }),
    },
  });
  layer.init(viewer);
  layer.enable(viewer);
  const frame = () => {
    scene.preRender.raiseEvent();
    scene.postRender.raiseEvent();
  };
  const grounds = () =>
    scene.added
      .flatMap((h) => all(h))
      .filter((p) => p instanceof Cesium.GroundPrimitive);
  const readyAll = () => {
    for (const g of grounds())
      if (!g.ready) Object.defineProperty(g, 'ready', { value: true });
  };
  const visibleFires = () => {
    const out = new Set();
    for (const g of grounds())
      if (g.ready && g.show)
        for (const inst of g.geometryInstances ?? [])
          out.add(inst.id.meta?.fireId ?? String(inst.id.id).split(':')[1]);
    return [...out].sort();
  };
  assert.equal(await layer.update(viewer), true);
  readyAll();
  frame();
  frame();
  assert.deepEqual(visibleFires(), ['A', 'B'], 'both filled at first');
  // WFIGS edits A: a new version, a new piece id; B unchanged.
  pieces = [
    { id: 'v2/0', fireId: 'A', born: null, polygons: [[a2]], outline: [a2] },
    pieces[1],
  ];
  assert.equal(await layer.update(viewer), true);
  frame();
  const during = visibleFires();
  frame();
  readyAll();
  frame();
  frame();
  const after = visibleFires();
  assert.deepEqual(after, ['A', 'B'], 'both filled once ready');
  assert.deepEqual(
    during,
    ['A', 'B'],
    'A keeps a ready fill while the new one builds',
  );
  layer.destroy();
});
