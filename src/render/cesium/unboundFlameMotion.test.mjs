// Perimeter thermal markers use GPU hold motion when the unbound viewer's draw port supports it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { drawOf, drawCapabilitiesOf, rendererOf } from '../rendererOf.js';
import { fakeScene } from '../../testSupport/perimeterCesiumScene.mjs';
import './draw.js';

test('perimeter markers on an unbound viewer whose port draws GPU icons use the hold motion', async () => {
  const { createFirePerimetersLayer } =
    await import('../../layers/perimeters/index.js');
  const viewer = { scene: fakeScene() };
  const port = drawOf(viewer);
  assert.equal(rendererOf(viewer), null, 'no renderer bound');
  assert.ok(
    drawCapabilitiesOf(viewer).has('iconTrueSize'),
    'the port draws true-size GPU icons',
  );
  const written = [];
  const icons = port.icons.bind(port);
  port.icons = (spec) => {
    const set = icons(spec);
    const write = set.set.bind(set);
    set.set = (items) => {
      written.push(...items);
      return write(items.map(({ motion, ...rest }) => rest));
    };
    return set;
  };
  const ring = [
    [-120, 38],
    [-119.9, 38],
    [-119.9, 38.1],
    [-120, 38.1],
    [-120, 38],
  ];
  const layer = createFirePerimetersLayer({
    source: {
      getSnapshot: async () => ({
        at: null,
        revision: 'r1',
        fires: [
          {
            id: 'A',
            name: 'A',
            acres: 1000,
            containedPct: 0,
            anchor: { lon: -119.95, lat: 38.05 },
          },
        ],
        pieces: [
          {
            id: 'p1',
            fireId: 'A',
            born: null,
            polygons: [[ring]],
            outline: [ring],
          },
        ],
      }),
    },
  });
  layer.init(viewer);
  layer.enable(viewer);
  await layer.update(viewer);
  const markers = written.filter((item) => /marker/.test(item.id));
  assert.ok(
    markers.length >= 1,
    `a perimeter marker was written (${written.map((i) => i.id)})`,
  );
  assert.deepEqual(
    markers[0].motion,
    { kind: 'hold' },
    'the perimeter marker takes the moving-icon path, as aircraft do',
  );
  layer.destroy();
});
