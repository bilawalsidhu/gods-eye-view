import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canShow,
  defaultDisplay,
  displayFor,
  displaysFor,
} from './displays.js';
import {
  registerRecentImageryExtensions,
  resetRecentImageryExtensionsForTests,
} from './extensions.js';

afterEach(() => resetRecentImageryExtensionsForTests());

const NOTES = 'What this view shows.';

function register(displays) {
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
    displays,
  });
}

test('nothing registered: no displays for any kind', () => {
  assert.deepEqual(displaysFor('optical'), []);
  assert.equal(displayFor('true'), null);
  assert.equal(defaultDisplay('optical'), null);
});

test('displays are listed per kind, in registration order', () => {
  register([
    { id: 'true', label: 'True colour', kinds: ['optical'], products: ['S2', 'S30', 'L30'], notes: NOTES, recipe: { type: 'tile' } },
    { id: 'grey', label: 'Grey', kinds: ['test'], products: ['X1'], notes: NOTES, recipe: { type: 'channels', expr: { grey: 'r' } } },
    { id: 'vh', label: 'VH', kinds: ['test'], products: ['X1'], notes: NOTES, default: true, recipe: { type: 'channels', expr: { grey: 'g' } } },
  ]);
  assert.deepEqual(displaysFor('optical').map((d) => d.id), ['true']);
  assert.deepEqual(displaysFor('test').map((d) => d.id), ['grey', 'vh']);
  assert.equal(displayFor('vh').label, 'VH');
  assert.equal(displayFor('nope'), null);
});

test('a display shows only on its own products', () => {
  register([
    { id: 'true', label: 'True colour', kinds: ['optical'], products: ['S2', 'S30'], notes: NOTES, recipe: { type: 'tile' } },
  ]);
  assert.equal(canShow(displayFor('true'), 'S2'), true);
  assert.equal(canShow(displayFor('true'), 'L30'), false);
  assert.equal(canShow(null, 'S2'), false);
});

test('the default display: the marked one, else the first tile, else the first', () => {
  register([
    { id: 'grey', label: 'Grey', kinds: ['test'], products: ['X1'], notes: NOTES, recipe: { type: 'channels', expr: { grey: 'r' } } },
    { id: 'nasa', label: 'NASA', kinds: ['test'], products: ['X1'], notes: NOTES, recipe: { type: 'tile' } },
    { id: 'ir', label: 'Infrared', kinds: ['optical'], products: ['S2'], notes: NOTES, recipe: { type: 'bands', op: 'rgb', bands: ['nir', 'red', 'green'] } },
    { id: 'ndvi', label: 'NDVI', kinds: ['optical'], products: ['S2'], notes: NOTES, recipe: { type: 'bands', op: 'nd', bands: ['nir', 'red'], ramp: [[-1, '#000000'], [1, '#00ff00']] } },
  ]);
  assert.equal(defaultDisplay('test').id, 'nasa');
  assert.equal(defaultDisplay('optical').id, 'ir');
});
