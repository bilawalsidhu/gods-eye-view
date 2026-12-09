// The perimeter thermal markers stack under the flights sprite set (pick
// and paint order), whichever is drawn first.
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test from 'node:test';
import { drawOf } from '../rendererOf.js';
import './draw.js';
import { spriteDrawOrder } from '../../data/spriteOrder.js';

function scene() {
  return {
    postRender: new Cesium.Event(),
    preRender: new Cesium.Event(),
    camera: { positionWC: new Cesium.Cartesian3(2e7, 0, 0) },
    frameState: { mode: Cesium.SceneMode.SCENE3D },
    updateHeight: () => () => {},
    getHeight: () => undefined,
    primitives: new Cesium.PrimitiveCollection(),
    requestRender() {},
    isDestroyed: () => false,
  };
}

for (const flightsFirst of [true, false])
  test(`perimeter markers stay under flights (flights drawn ${flightsFirst ? 'first' : 'last'})`, async () => {
    const { createFirePerimetersLayer } =
      await import('../../layers/perimeters/index.js');
    const s = scene();
    const viewer = { scene: s };
    const draw = drawOf(viewer);
    const flights = draw.icons({
      id: 'flights',
      drawOrder: spriteDrawOrder('flights'),
    });
    const plane = [
      {
        id: 'p',
        pos: { lon: -120, lat: 38 },
        image: {
          svg: '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>',
        },
        size: [16, 16],
        disableDepthTest: Infinity,
      },
    ];
    if (flightsFirst) flights.set(plane);
    const layer = createFirePerimetersLayer({
      source: {
        getSnapshot: async () => ({
          at: null,
          revision: 'r',
          fires: [{ id: 'a', acres: 1e6, anchor: { lon: -120, lat: 38 } }],
          pieces: [],
        }),
      },
    });
    layer.init(viewer);
    layer.enable(viewer);
    assert.equal(await layer.update(viewer), true);
    if (!flightsFirst) flights.set(plane);
    const order = [];
    for (let i = 0; i < s.primitives.length; i++)
      order.push(s.primitives.get(i).drawSetId ?? 'other');
    const f = order.indexOf('flights');
    const m = order.findIndex((id) => String(id).endsWith(':markers'));
    // Sprite sets: an earlier host draws (and picks) on top.
    assert.ok(f < m, 'flights over the perimeter markers');
    layer.destroy();
    flights.dispose();
  });
