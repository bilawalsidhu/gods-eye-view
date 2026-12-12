// When revised pieces switch fill sets, either set can finish rebuilding
// first and both areas stay filled.
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test from 'node:test';
import {
  fakeScene,
  all,
  circle,
} from '../../testSupport/perimeterCesiumScene.mjs';
import './draw.js';

test('a fire revised in reversed order keeps both areas filled', async () => {
  const { createFirePerimetersLayer } =
    await import('../../layers/perimeters/index.js');
  const scene = fakeScene();
  const viewer = { scene };
  const fires = [{ id: 'A', containedPct: 0, anchor: { lon: -120, lat: 38 } }];
  const west = circle(-120, 38, 0.05, 6499);
  const east = circle(-119.7, 38, 0.05, 40);
  const P = (id, ring) => ({
    id,
    fireId: 'A',
    born: null,
    polygons: [[ring]],
    outline: [ring],
  });
  let pieces = [P('v1/0', west), P('v1/1', east)];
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
  const mk = (g) => {
    if (!g.ready) Object.defineProperty(g, 'ready', { value: true });
  };
  const where = (g) =>
    (g.geometryInstances ?? []).map((inst) => {
      const pos = inst.geometry._polygonHierarchy?.positions ?? [];
      let lon = 0;
      for (const p of pos)
        lon += Cesium.Cartographic.fromCartesian(p).longitude;
      return Cesium.Math.toDegrees(lon / pos.length) < -119.85
        ? 'west'
        : 'east';
    });
  const covered = () =>
    [
      ...new Set(
        grounds()
          .filter((g) => g.ready && g.show)
          .flatMap(where),
      ),
    ].sort();
  assert.equal(await layer.update(viewer), true);
  grounds().forEach(mk);
  frame();
  frame();
  assert.deepEqual(covered(), ['east', 'west']);
  const west2 = circle(-120, 38, 0.051, 6499);
  const east2 = circle(-119.7, 38, 0.051, 40);
  pieces = [P('v2/1', east2), P('v2/0', west2)];
  assert.equal(await layer.update(viewer), true);
  frame();
  const pending = grounds().filter((g) => !g.ready);
  const eastReceiver = pending.find((g) =>
    g.geometryInstances.some((inst) => inst.id.id.includes('v2%2F1')),
  );
  assert.ok(
    eastReceiver,
    'the set receiving the revised east piece is building',
  );
  mk(eastReceiver);
  frame();
  frame();
  const during = covered();
  for (let i = 0; i < 3; i++) {
    grounds().forEach(mk);
    frame();
    frame();
  }
  assert.deepEqual(during, ['east', 'west'], 'both areas stay filled');
  assert.deepEqual(covered(), ['east', 'west'], 'both areas filled once ready');
  layer.destroy();
});
