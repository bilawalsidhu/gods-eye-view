import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canShow,
  defaultDisplay,
  displayFor,
  displayForDay,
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
    {
      id: 'true',
      label: 'True colour',
      kinds: ['optical'],
      products: ['S2', 'S30', 'L30'],
      notes: NOTES,
      recipe: { type: 'tile' },
    },
    {
      id: 'grey',
      label: 'Grey',
      kinds: ['test'],
      products: ['X1'],
      notes: NOTES,
      recipe: { type: 'channels', expr: { grey: 'r' } },
    },
    {
      id: 'vh',
      label: 'VH',
      kinds: ['test'],
      products: ['X1'],
      notes: NOTES,
      default: true,
      recipe: { type: 'channels', expr: { grey: 'g' } },
    },
  ]);
  assert.deepEqual(
    displaysFor('optical').map((d) => d.id),
    ['true'],
  );
  assert.deepEqual(
    displaysFor('test').map((d) => d.id),
    ['grey', 'vh'],
  );
  assert.equal(displayFor('vh').label, 'VH');
  assert.equal(displayFor('nope'), null);
});

test('a display shows only on its own products', () => {
  register([
    {
      id: 'true',
      label: 'True colour',
      kinds: ['optical'],
      products: ['S2', 'S30'],
      notes: NOTES,
      recipe: { type: 'tile' },
    },
  ]);
  assert.equal(canShow(displayFor('true'), 'S2'), true);
  assert.equal(canShow(displayFor('true'), 'L30'), false);
  assert.equal(canShow(null, 'S2'), false);
});

test('the default display: the marked one, else the first tile, else the first', () => {
  register([
    {
      id: 'grey',
      label: 'Grey',
      kinds: ['test'],
      products: ['X1'],
      notes: NOTES,
      recipe: { type: 'channels', expr: { grey: 'r' } },
    },
    {
      id: 'nasa',
      label: 'NASA',
      kinds: ['test'],
      products: ['X1'],
      notes: NOTES,
      recipe: { type: 'tile' },
    },
    {
      id: 'ir',
      label: 'Infrared',
      kinds: ['optical'],
      products: ['S2'],
      notes: NOTES,
      recipe: { type: 'bands', op: 'rgb', bands: ['nir', 'red', 'green'] },
    },
    {
      id: 'ndvi',
      label: 'NDVI',
      kinds: ['optical'],
      products: ['S2'],
      notes: NOTES,
      recipe: {
        type: 'bands',
        op: 'nd',
        bands: ['nir', 'red'],
        ramp: [
          [-1, '#000000'],
          [1, '#00ff00'],
        ],
      },
    },
  ]);
  assert.equal(defaultDisplay('test').id, 'nasa');
  assert.equal(defaultDisplay('optical').id, 'ir');
});

function registerTwo(displays) {
  const product = (letter, name, source) => ({
    label: `${letter}1 TEST`,
    name,
    source,
    sensor: 'Test sensor',
    resolutionM: 30,
    gibsLayer: 'TEST_LAYER',
    maxLevel: 12,
    format: 'png',
    cmrCollection: 'C1-TEST',
    kind: 'test',
    cloud: false,
    linkLetter: letter,
    credit: 'Test credit',
  });
  registerRecentImageryExtensions({
    products: {
      X1: product('X', 'Test one', 'xone'),
      Y1: product('Y', 'Test two', 'ytwo'),
    },
    displays,
  });
}

const TWO = [
  {
    id: 'true',
    label: 'True colour',
    kinds: ['optical'],
    products: ['S2'],
    notes: NOTES,
    recipe: { type: 'tile' },
  },
  {
    id: 'vv',
    label: 'VV',
    kinds: ['test'],
    products: ['X1'],
    notes: NOTES,
    default: true,
    recipe: { type: 'channels', expr: { grey: 'r' } },
  },
  {
    id: 'vh',
    label: 'VH',
    kinds: ['test'],
    products: ['X1'],
    notes: NOTES,
    recipe: { type: 'channels', expr: { grey: 'g' } },
  },
  {
    id: 'ycol',
    label: 'Y colour',
    kinds: ['test'],
    products: ['Y1'],
    notes: NOTES,
    recipe: { type: 'tile' },
  },
  {
    id: 'yalt',
    label: 'Y other',
    kinds: ['test'],
    products: ['Y1'],
    notes: NOTES,
    recipe: { type: 'tile' },
  },
];

test('a day that can make the pick shows the pick', () => {
  registerTwo(TWO);
  assert.equal(displayForDay(displayFor('vh'), 'X1').id, 'vh');
});

test("a day that cannot make the pick shows the first of its kind's presets it can", () => {
  registerTwo(TWO);
  assert.equal(displayForDay(displayFor('vh'), 'Y1').id, 'ycol');
  // A marked default the day can make comes first.
  assert.equal(displayForDay(displayFor('ycol'), 'X1').id, 'vv');
  // The pick itself is untouched.
  assert.equal(displayFor('vh').id, 'vh');
});

test('no pick: the first preset the day can make; none it can: null', () => {
  registerTwo(TWO);
  assert.equal(displayForDay(null, 'Y1').id, 'ycol');
  assert.equal(displayForDay(displayFor('vv'), 'S30'), null);
  assert.equal(displayForDay(displayFor('vv'), null), null);
});

test('with no default the day can make, a plain tile comes before the first preset', () => {
  registerTwo([
    {
      id: 'vv',
      label: 'VV',
      kinds: ['test'],
      products: ['X1'],
      notes: NOTES,
      default: true,
      recipe: { type: 'channels', expr: { grey: 'r' } },
    },
    {
      id: 'ygrey',
      label: 'Y grey',
      kinds: ['test'],
      products: ['Y1'],
      notes: NOTES,
      recipe: { type: 'channels', expr: { grey: 'r' } },
    },
    {
      id: 'ycol',
      label: 'Y colour',
      kinds: ['test'],
      products: ['Y1'],
      notes: NOTES,
      recipe: { type: 'tile' },
    },
  ]);
  assert.equal(displayForDay(displayFor('vv'), 'Y1').id, 'ycol');
});
