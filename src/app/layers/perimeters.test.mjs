import assert from 'node:assert/strict';
import test from 'node:test';
import { createApplicationFirePerimeters } from './perimeters.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';
import { fakeInput } from '../../input/testDoubles.mjs';
import { _connectContextCard } from '../../ui/contextCard.js';

const ring = [
  [-108.1, 35.2],
  [-108.0, 35.2],
  [-108.0, 35.3],
  [-108.1, 35.2],
];
const source = {
  getSnapshot: async () => ({
    at: null,
    fetchedAt: null,
    stale: false,
    revision: 'r',
    note: null,
    fires: [{ id: 'f', name: 'Fixture', anchor: { lon: -108.05, lat: 35.25 } }],
    pieces: [{ fireId: 'f', born: null, polygons: [[ring]], outline: [ring] }],
  }),
};

for (const inciweb of [true, false]) {
  test(`inciweb: ${inciweb} ${inciweb ? 'asks' : 'never asks'} InciWeb`, async (t) => {
    const requested = [];
    t.mock.method(globalThis, 'fetch', async (url) => {
      requested.push(String(url));
      return Response.json([]);
    });
    const viewer = { scene: { pick: () => null } };
    bindFakeDraw(viewer);
    const input = fakeInput(viewer);
    t.after(() => input.destroy());
    const getIndex = t.mock.fn(async () => []);
    const layer = createApplicationFirePerimeters({
      source,
      inciweb,
      ...(inciweb === false && { inciwebSource: { getIndex } }),
      inputFor: () => input.input,
    });
    layer.init(viewer);
    layer.enable(viewer);
    assert.equal(await layer.update(viewer), true);
    await new Promise(setImmediate);
    assert.deepEqual(
      requested.filter((url) => url.includes('inciweb')),
      inciweb ? ['/api/fire-perimeters/inciweb/index'] : [],
    );
    assert.equal(getIndex.mock.callCount(), 0);
    layer.destroy(viewer);
  });
}

test('clicking a drawn perimeter opens the matching Context card', async (t) => {
  const viewer = {};
  const { draw } = bindFakeDraw(viewer);
  let click;
  const select = t.mock.fn(() => true);
  t.after(_connectContextCard({ select }));
  const layer = createApplicationFirePerimeters({
    source,
    inciweb: false,
    overlayHost: { setEntries() {}, setVisible() {}, clearSource() {} },
    inputFor: () => ({
      onClick(handler) {
        click = handler;
        return () => {};
      },
    }),
  });
  t.after(() => layer.destroy());
  layer.init(viewer);
  layer.enable();
  assert.equal(await layer.update(), true);

  const [{ spec, items }] = [...draw.sets.values()].filter(({ spec }) =>
    spec.id.endsWith(':fills'),
  );
  const [{ id, meta }] = [...items.values()];
  const hit = { set: spec.id, id, meta, surface: false };
  click({ topHit: hit, drawHit: hit, gesture: { travelPx: 0 } });
  assert.deepEqual(
    select.mock.calls.map(({ arguments: args }) => args[0]),
    [{ layerId: 'fire-perimeters', id: 'f' }],
  );

  const unrelated = { ...hit, set: 'another-layer:fills' };
  click({ topHit: unrelated, drawHit: unrelated, gesture: { travelPx: 0 } });
  assert.equal(select.mock.callCount(), 1);
});
