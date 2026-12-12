import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecentImageryRenderer } from './rendering.js';
import { BOX } from './testDoubles.mjs';

test('a same-day S2 refresh with a new scene list reaches the live tile callback', async () => {
  const sent = [];
  const cog = {
    tile: async (req) => {
      sent.push(req.scenes.map((s) => s.id));
      return { bytes: null, drawn: false };
    },
  };
  const renderer = createRecentImageryRenderer({
    cog,
    tileTemplate: () => 'x',
    creditFor: () => 'c',
  });
  const layers = [];
  const globe = {
    imagery: {
      add: (spec) => {
        const layer = { spec, remove() {} };
        layers.push(layer);
        return layer;
      },
      list: () => layers,
    },
  };
  renderer.rebind({ kind: 'globe', globe });
  const day = (ids) => ({
    key: 'S2:2026-11-20',
    product: 'S2',
    day: '2026-11-20',
    granules: ids.map((id) => ({ id })),
  });
  renderer.showSlot('a', day(['A']), BOX, {});
  renderer.showSlot('a', day(['A', 'B']), BOX, {});
  await layers.at(-1).spec.fetchTile({ tile: { x: 0, y: 0, level: 10 } });
  assert.deepEqual(sent.at(-1), ['A', 'B']);
});
