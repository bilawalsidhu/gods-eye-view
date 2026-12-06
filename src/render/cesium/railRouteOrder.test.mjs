import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test from 'node:test';
import { createCesiumDraw } from './draw.js';
import { TRAIL_DRAW_ORDER } from '../../data/spriteOrder.js';

Cesium.ContextLimits._minimumAliasedLineWidth = 1;
Cesium.ContextLimits._maximumAliasedLineWidth = 10;

function setup() {
  const scene = {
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
  const { port: draw } = createCesiumDraw({
    scene,
    report: (e) => {
      throw e;
    },
  });
  const order = () => {
    const out = [];
    for (let i = 0; i < scene.primitives.length; i++)
      out.push(scene.primitives.get(i).drawSetId ?? 'other');
    return out;
  };
  return { draw, order };
}
const fill = (id) => ({
  id,
  geometry: {
    kind: 'rectangle',
    rect: { west: 0, south: 0, east: 1, north: 1 },
  },
  fill: '#ff0000',
  height: 'clampGround',
});
// As rail/routeDisplay.js draws a route: draped, unpicked, at TRAIL_DRAW_ORDER.
const route = {
  id: 'r',
  positions: [
    { lon: 0, lat: 0 },
    { lon: 1, lat: 1 },
  ],
  widthPx: 2,
  mode: 'draped',
  style: { kind: 'solid', color: '#ffffff' },
};

test('a draped rail route stays over clamped fills at the default order, as on main', () => {
  const { draw, order } = setup();
  const zone = draw.shapes({ id: 'zone', clampTo: 'both' });
  zone.set([fill('z')]);
  const rail = draw.lines({
    id: 'rail',
    pickable: false,
    drawOrder: TRAIL_DRAW_ORDER,
  });
  rail.set([route]);
  assert.deepEqual(
    order(),
    ['zone', 'rail'],
    'route over a zone (Fire Perimeters off)',
  );
  const fire = draw.shapes({ id: 'fire', clampTo: 'both' });
  fire.set([fill('f')]);
  assert.deepEqual(
    order(),
    ['zone', 'fire', 'rail'],
    'route over both fills (main: zone,fire,rail)',
  );
});
