// Reading the same snapshot again during a fill hand-off keeps both areas
// covered until the receiving set is drawn.
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test from 'node:test';
import {
  fakeScene,
  all,
  circle,
} from '../../testSupport/perimeterCesiumScene.mjs';
import './draw.js';

for (const [name, next] of [
  ['the west piece gone, the east one revised', (w, e) => [e]],
  ['two pieces merged into one', (w, e) => [circle(-119.85, 38, 0.2, 200)]],
])
  test(`a fire in two fill sets keeps both areas filled: ${name}`, async () => {
    const { createFirePerimetersLayer } =
      await import('../../layers/perimeters/index.js');
    const scene = fakeScene();
    const viewer = { scene };
    const fires = [
      { id: 'A', containedPct: 0, anchor: { lon: -120, lat: 38 } },
    ];
    const west = circle(-120, 38, 0.05, 6499);
    const east = circle(-119.7, 38, 0.05, 40);
    let pieces = [
      {
        id: 'v1/0',
        fireId: 'A',
        born: null,
        polygons: [[west]],
        outline: [west],
      },
      {
        id: 'v1/1',
        fireId: 'A',
        born: null,
        polygons: [[east]],
        outline: [east],
      },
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
    // Which areas a ready, shown fill covers: by the centre of each ring.
    const covered = () => {
      const out = new Set();
      for (const g of grounds())
        if (g.ready && g.show)
          for (const inst of g.geometryInstances ?? []) {
            const pos = inst.geometry._polygonHierarchy?.positions ?? [];
            let lon = 0;
            for (const p of pos)
              lon += Cesium.Cartographic.fromCartesian(p).longitude;
            lon = Cesium.Math.toDegrees(lon / pos.length);
            if (lon < -119.9) out.add('west');
            else if (lon > -119.8) out.add('east');
            else {
              out.add('west');
              out.add('east');
            }
          }
      return [...out].sort();
    };
    assert.equal(await layer.update(viewer), true);
    readyAll();
    frame();
    frame();
    const sets = new Set(
      grounds()
        .filter((g) => g.ready && g.show)
        .map((g) => g),
    );
    assert.ok(sets.size >= 2, `two fill hosts at first (${sets.size})`);
    assert.deepEqual(covered(), ['east', 'west'], 'both areas filled at first');
    const ring = next(west, east)[0];
    pieces = [
      {
        id: 'v2/0',
        fireId: 'A',
        born: null,
        polygons: [[ring]],
        outline: [ring],
      },
    ];
    assert.equal(await layer.update(viewer), true);
    frame();
    const during = covered();
    // The same snapshot read again before the receiving set is ready.
    assert.equal(await layer.update(viewer), true);
    frame();
    const again = covered();
    frame();
    readyAll();
    frame();
    frame();
    const after = covered();
    assert.deepEqual(
      again,
      during,
      `an identical read keeps the hand-off (again: ${again})`,
    );
    assert.ok(after.includes('east'), 'east filled once ready');
    assert.ok(
      during.includes('east'),
      `the east area keeps a ready fill while the new one builds (during: ${during})`,
    );
    layer.destroy();
  });
