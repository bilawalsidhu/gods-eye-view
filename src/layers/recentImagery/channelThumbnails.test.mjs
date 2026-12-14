// A kind whose default preset is a channel recipe (radar's grey VV) gets
// thumbnails in that look; other days keep the snapshot as served.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRecentImagerySource } from './source.js';
import {
  registerRecentImageryExtensions,
  resetRecentImageryExtensionsForTests,
} from './extensions.js';

afterEach(() => resetRecentImageryExtensionsForTests());

const BOX = { west: 4, south: 51.9, east: 4.3, north: 52 };

function setup() {
  registerRecentImageryExtensions({
    products: {
      X1: {
        label: 'X1 TEST',
        name: 'Test one',
        source: 'xone',
        sensor: 'Test sensor',
        resolutionM: 30,
        gibsLayer: 'TEST_LAYER',
        maxLevel: 12,
        format: 'png',
        cmrCollection: 'C1-TEST',
        kind: 'test',
        cloud: false,
        linkLetter: 'X',
        credit: 'Test credit',
      },
    },
    displays: [
      {
        id: 'grey',
        label: 'Grey',
        kinds: ['test'],
        products: ['X1'],
        notes: 'Grey notes.',
        recipe: { type: 'channels', expr: { grey: 'r' } },
      },
    ],
  });
  const recoloured = [];
  const source = createRecentImagerySource({
    cog: null,
    thumbnailUrl: () => 'https://imagery.example/thumbnail',
    fetchImpl: async () =>
      new Response('colour', { headers: { 'Data-Present': 'true' } }),
    recolour: async (blob, expr) => {
      recoloured.push([await blob.text(), expr]);
      return new Blob(['grey']);
    },
  });
  return { source, recoloured };
}

test("a kind whose default preset is a channel recipe gets thumbnails in that look", async () => {
  const { source, recoloured } = setup();
  const response = await source.getThumbnail({ product: 'X1', day: '2026-12-10' }, BOX);
  assert.deepEqual(recoloured, [['colour', { grey: 'r' }]]);
  assert.equal(await response.text(), 'grey');
  assert.equal(response.headers.get('Data-Present'), 'true');
  assert.deepEqual(response.presentBoxes, [BOX]);
});

test('an optical day keeps its snapshot as served', async () => {
  const { source, recoloured } = setup();
  const response = await source.getThumbnail({ product: 'S30', day: '2026-12-10' }, BOX);
  assert.deepEqual(recoloured, []);
  assert.equal(await response.text(), 'colour');
});

test('a failed recolour keeps the served snapshot', async () => {
  const { source } = setup();
  const failing = createRecentImagerySource({
    cog: null,
    thumbnailUrl: () => 'https://imagery.example/thumbnail',
    fetchImpl: async () =>
      new Response('colour', { headers: { 'Data-Present': 'true' } }),
    recolour: async () => {
      throw new Error('no OffscreenCanvas');
    },
  });
  void source;
  const response = await failing.getThumbnail({ product: 'X1', day: '2026-12-10' }, BOX);
  assert.equal(await response.text(), 'colour');
  assert.deepEqual(response.presentBoxes, [BOX]);
});
