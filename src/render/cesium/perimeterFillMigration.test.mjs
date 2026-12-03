// A revised fire whose old fill set empties keeps a ready, shown fill while
// its replacement builds in another set.
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test from 'node:test';
import {
  fakeScene,
  all,
  circle,
  square,
} from '../../testSupport/perimeterCesiumScene.mjs';
import './draw.js';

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
  const b = square(-118, 38);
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
