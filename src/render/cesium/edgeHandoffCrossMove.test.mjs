// A group receiving a new fire keeps a departing fire's edge and halo
// until the departing fire is drawn in its new group.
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

test('a fire moved out of a group that takes another moved fire keeps its edge', async () => {
  const { createFirePerimetersLayer } =
    await import('../../layers/perimeters/index.js');
  const scene = fakeScene();
  const viewer = { scene };
  const fires = [
    { id: 'X', containedPct: 0, anchor: { lon: -116, lat: 38 } },
    { id: 'S', containedPct: 0, anchor: { lon: -118, lat: 38 } },
    { id: 'Y', containedPct: 0, anchor: { lon: -114, lat: 38 } },
    { id: 'A', containedPct: 0, anchor: { lon: -120, lat: 38 } },
  ];
  const x1 = circle(-116, 38, 0.06, 3499);
  const x2 = circle(-116, 38, 0.07, 5999);
  const y = circle(-114, 38, 0.06, 3499);
  const a1 = square(-120, 38);
  const a2 = circle(-120, 38, 0.06, 6499);
  const s1 = square(-118, 38);
  const s2 = square(-118.001, 38);
  const P = (id, fireId, ring) => ({
    id,
    fireId,
    born: null,
    polygons: [[ring]],
    outline: [ring],
  });
  let pieces = [
    P('v1', 'X', x1),
    P('v1', 'S', s1),
    P('v1', 'Y', y),
    P('v1', 'A', a1),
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
  const lines = () =>
    scene.added
      .flatMap((h) => all(h))
      .filter((p) => p instanceof Cesium.GroundPolylinePrimitive);
  const firesOf = (g) =>
    new Set(
      (g.geometryInstances ?? []).map(
        (inst) => inst.id.meta?.fireId ?? String(inst.id.id).split(':')[1],
      ),
    );
  const makeReady = (g) => {
    if (!g.ready) Object.defineProperty(g, 'ready', { value: true });
  };
  const settle = () => {
    for (let i = 0; i < 3; i++) {
      lines().forEach(makeReady);
      frame();
      frame();
    }
  };
  const edgesOf = (fire) =>
    lines().filter((g) => g.ready && g.show && firesOf(g).has(fire)).length;
  assert.equal(await layer.update(viewer), true);
  settle();
  // X's piece re-keyed, same ring: it moves to the end of the drawn order.
  pieces = [
    P('v1', 'S', s1),
    P('v1', 'Y', y),
    P('v1', 'A', a1),
    P('v1b', 'X', x1),
  ];
  assert.equal(await layer.update(viewer), true);
  settle();
  assert.equal(edgesOf('A'), 2);
  // S changes and its group (X grown) goes past its room: S moves into A's
  // group; A grows past its group's room and moves to a group of its own.
  pieces = [
    P('v2', 'S', s2),
    P('v1', 'Y', y),
    P('v2', 'A', a2),
    P('v2', 'X', x2),
  ];
  assert.equal(await layer.update(viewer), true);
  frame();
  const pending = lines().filter((g) => !g.ready);
  // Draw the group that received S while A's new group still builds.
  for (const g of pending) if (firesOf(g).has('S')) makeReady(g);
  frame();
  frame();
  const during = edgesOf('A');
  settle();
  const after = edgesOf('A');
  assert.equal(after, 2);
  assert.equal(
    during,
    2,
    'A keeps a ready edge and halo while its new group builds',
  );
  layer.destroy();
});
