import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  registerRecentImageryExtensions,
  resetRecentImageryExtensionsForTests,
} from './extensions.js';
import { PRODUCTS, creditFor } from './model.js';
import {
  ARCHIVE_SATELLITES,
  ARCHIVE_SATELLITE_IDS,
  archiveSatellite,
  archiveSatelliteByNorad,
} from '../../data/archiveSatellites.js';
import { imageryExtensions } from '../../data/imageryExtensions.js';

afterEach(() => resetRecentImageryExtensionsForTests());

const testProduct = (over = {}) => ({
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
  ...over,
});

const testDisplay = (over = {}) => ({
  id: 'grey',
  label: 'Grey',
  kinds: ['test'],
  products: ['X1'],
  notes: 'Grey notes',
  recipe: { type: 'channels', expr: { grey: 'r' } },
  ...over,
});

test('nothing registered leaves Core four products and six satellites', () => {
  assert.deepEqual(Object.keys(PRODUCTS), ['S2', 'S30', 'L30', 'VIIRS']);
  assert.deepEqual(ARCHIVE_SATELLITE_IDS, [
    'S2A',
    'S2B',
    'S2C',
    'L8',
    'L9',
    'N21',
  ]);
  const ext = imageryExtensions();
  assert.deepEqual(ext.products, {});
  assert.deepEqual(ext.displays, []);
  assert.deepEqual(ext.kinds, []);
});

test('a registered product joins PRODUCTS with optical defaults filled', () => {
  registerRecentImageryExtensions({
    products: { X1: testProduct({ kind: undefined, cloud: undefined }) },
  });
  assert.equal(PRODUCTS.X1.kind, 'optical');
  assert.equal(PRODUCTS.X1.cloud, true);
  assert.ok(Object.isFrozen(PRODUCTS.X1));
  resetRecentImageryExtensionsForTests();
  registerRecentImageryExtensions({ products: { X1: testProduct() } });
  assert.equal(PRODUCTS.X1.kind, 'test');
  assert.equal(PRODUCTS.X1.cloud, false);
  assert.deepEqual(imageryExtensions().kinds, ['test']);
  assert.equal(imageryExtensions().products.X1.linkLetter, 'X');
});

test('a built-in key, a taken letter or a bad display id is refused', () => {
  assert.throws(
    () => registerRecentImageryExtensions({ products: { S2: testProduct() } }),
    /S2/,
  );
  assert.throws(
    () =>
      registerRecentImageryExtensions({
        products: { X1: testProduct({ linkLetter: 'E' }) },
      }),
    /E/,
  );
  assert.throws(
    () =>
      registerRecentImageryExtensions({
        products: { X1: testProduct() },
        displays: [testDisplay({ id: 'Bad id' })],
      }),
    /Bad id/,
  );
  assert.deepEqual(Object.keys(PRODUCTS), ['S2', 'S30', 'L30', 'VIIRS']);
});

test('a display for an unknown product or two defaults in one kind is refused', () => {
  assert.throws(
    () =>
      registerRecentImageryExtensions({
        products: { X1: testProduct() },
        displays: [testDisplay({ products: ['Q9'] })],
      }),
    /Q9/,
  );
  assert.throws(
    () =>
      registerRecentImageryExtensions({
        products: { X1: testProduct() },
        displays: [
          testDisplay({ default: true }),
          testDisplay({ id: 'grey2', default: true }),
        ],
      }),
    /default/,
  );
});

test('registering twice throws', () => {
  registerRecentImageryExtensions({ products: { X1: testProduct() } });
  assert.throws(
    () => registerRecentImageryExtensions({}),
    /already registered/,
  );
});

test('registered satellites are found by platform name and NORAD', () => {
  registerRecentImageryExtensions({
    products: { X1: testProduct() },
    satellites: {
      S1C: { name: 'Sentinel-1C', norad: 1, family: 's1', code: '1c' },
    },
  });
  assert.equal(archiveSatellite('Sentinel-1C'), 'S1C');
  assert.equal(archiveSatelliteByNorad(1), 'S1C');
  assert.ok(ARCHIVE_SATELLITE_IDS.includes('S1C'));
  resetRecentImageryExtensionsForTests();
  assert.equal(archiveSatellite('Sentinel-1C'), null);
  assert.ok(!ARCHIVE_SATELLITE_IDS.includes('S1C'));
});

test('a satellite code that clashes with a built-in is refused', () => {
  assert.throws(
    () =>
      registerRecentImageryExtensions({
        satellites: {
          S1C: { name: 'Sentinel-1C', norad: 1, family: 's1', code: '2a' },
        },
      }),
    /2a/,
  );
});

test('kind labels are kept for the switch', () => {
  registerRecentImageryExtensions({
    products: { X1: testProduct() },
    kindLabels: { optical: 'Optical', test: 'Test' },
  });
  assert.deepEqual(imageryExtensions().kindLabels, {
    optical: 'Optical',
    test: 'Test',
  });
});

test('a display may carry a hint, a group heading and a swatch colour', () => {
  registerRecentImageryExtensions({
    products: { X1: testProduct() },
    displays: [
      testDisplay({
        hint: 'radar grey',
        group: 'Colour views',
        swatch: '#8899aa',
        unavailableHint: 'needs radar',
      }),
    ],
  });
  const [display] = imageryExtensions().displays;
  assert.equal(display.unavailableHint, 'needs radar');
  assert.equal(display.hint, 'radar grey');
  assert.equal(display.group, 'Colour views');
  assert.equal(display.swatch, '#8899aa');
});

test('a bad hint, group or swatch is refused', () => {
  for (const [over, pattern] of [
    [{ hint: 4 }, /hint/],
    [{ group: '' }, /group/],
    [{ swatch: 'green' }, /swatch/],
    [{ unavailableHint: '' }, /unavailableHint/],
  ])
    assert.throws(
      () =>
        registerRecentImageryExtensions({
          products: { X1: testProduct() },
          displays: [testDisplay(over)],
        }),
      pattern,
    );
});

const KEY = {
  rows: [
    { swatch: '#e6e6e6', sees: 'Bright', means: 'Rough: ships, buildings' },
    { swatch: '#1c1c1c', sees: 'Dark', means: 'Smooth: calm water' },
  ],
  caveat: 'Sees through cloud.',
};
const RAMP_RECIPE = {
  type: 'bands',
  op: 'nd',
  bands: ['nir', 'red'],
  ramp: [
    [-1, '#2b6cb0'],
    [1, '#1a9641'],
  ],
};
const registerDisplay = (over) => {
  registerRecentImageryExtensions({
    products: { X1: testProduct() },
    displays: [testDisplay(over)],
  });
  return imageryExtensions().displays[0];
};

test('a display may carry a colour key, with or without notes', () => {
  const both = registerDisplay({ key: KEY });
  assert.deepEqual(both.key, KEY);
  assert.equal(both.notes, 'Grey notes');
  assert.ok(Object.isFrozen(both.key));
  assert.ok(Object.isFrozen(both.key.rows));
  assert.ok(Object.isFrozen(both.key.rows[0]));
  resetRecentImageryExtensionsForTests();

  const alone = registerDisplay({ key: KEY, notes: undefined });
  assert.deepEqual(alone.key, KEY);
  resetRecentImageryExtensionsForTests();

  const noCaveat = registerDisplay({ key: { rows: KEY.rows } });
  assert.deepEqual(noCaveat.key, { rows: KEY.rows });
  resetRecentImageryExtensionsForTests();

  assert.equal('key' in registerDisplay({}), false, 'notes alone still work');
});

test("a ramp preset's key has words only: its colour bar shows the colours", () => {
  const optical = {
    kinds: ['optical'],
    products: ['S2'],
    recipe: RAMP_RECIPE,
  };
  const rows = [{ sees: 'Green', means: 'Plants' }];
  assert.deepEqual(registerDisplay({ ...optical, key: { rows } }).key, {
    rows,
  });
  resetRecentImageryExtensionsForTests();
  assert.throws(
    () => registerDisplay({ ...optical, key: { rows: KEY.rows } }),
    /display grey key row 1 swatch/,
  );
});

test('a bad colour key is refused, and so is a display with neither', () => {
  const row = KEY.rows[0];
  for (const [over, pattern] of [
    [{ notes: undefined }, /display grey needs notes or a key/],
    [{ key: null, notes: undefined }, /needs notes or a key/],
    [{ key: KEY, notes: '' }, /notes must be text/],
    [{ key: 'Bright is rough' }, /key needs 1-3 rows/],
    [{ key: {} }, /key needs 1-3 rows/],
    [{ key: { rows: [] } }, /key needs 1-3 rows/],
    [{ key: { rows: [row, row, row, row] } }, /key needs 1-3 rows/],
    [{ key: { rows: [null] } }, /key row 1/],
    [{ key: { rows: [{ ...row, swatch: 'white' }] } }, /key row 1 swatch/],
    [{ key: { rows: [{ ...row, swatch: undefined }] } }, /key row 1 swatch/],
    [{ key: { rows: [row, { ...row, sees: '' }] } }, /key row 2 needs sees/],
    [{ key: { rows: [{ ...row, means: 4 }] } }, /key row 1 needs means/],
    [{ key: { ...KEY, caveat: '' } }, /key caveat must be text/],
  ])
    assert.throws(() => registerDisplay(over), pattern);
});

test('a registered satellite keeps its short name for day cards', () => {
  registerRecentImageryExtensions({
    products: { X1: testProduct() },
    satellites: {
      S1C: {
        name: 'Sentinel-1C',
        short: 'S-1C',
        norad: 1,
        family: 's1',
        code: '1c',
      },
    },
  });
  assert.equal(ARCHIVE_SATELLITES.S1C.short, 'S-1C');
});

test('a registered satellite keeps its mission, which heads it in the satellite dropdown', () => {
  assert.throws(
    () =>
      registerRecentImageryExtensions({
        products: { X1: testProduct() },
        satellites: {
          MT3: { name: 'M', mission: 3, norad: 3, family: 'm', code: 'm3' },
        },
      }),
    /satellite MT3 mission must be text/,
  );
  registerRecentImageryExtensions({
    products: { X1: testProduct() },
    satellites: {
      MT2: {
        name: 'Meteosat-12',
        mission: 'Meteosat',
        norad: 2,
        family: 'meteosat',
        code: 'm2',
      },
    },
  });
  assert.equal(ARCHIVE_SATELLITES.MT2.mission, 'Meteosat');
});

test('Core’s satellites name their missions', () => {
  assert.equal(ARCHIVE_SATELLITES.S2B.mission, 'Sentinel-2');
  assert.equal(ARCHIVE_SATELLITES.L9.mission, 'Landsat');
});

test("a registered credit's {year} is its day's year, as Sentinel-2 credits carry", () => {
  registerRecentImageryExtensions({
    products: {
      X1: testProduct({
        credit: 'Contains modified Copernicus Sentinel data {year} · Test',
      }),
      X2: testProduct({ linkLetter: 'Y', credit: 'Plain credit' }),
    },
  });
  assert.equal(
    creditFor({ product: 'X1', day: '2026-12-10' }),
    'Contains modified Copernicus Sentinel data 2026 · Test',
  );
  assert.equal(
    creditFor({ product: 'X1', day: '2027-01-02' }),
    'Contains modified Copernicus Sentinel data 2027 · Test',
  );
  assert.equal(creditFor({ product: 'X2', day: '2026-12-10' }), 'Plain credit');
  // The Sentinel-2 rule it follows.
  assert.equal(
    creditFor({ product: 'S2', day: '2026-12-10' }),
    'Contains modified Copernicus Sentinel data 2026 · Earth Search',
  );
});

test('a credit with a placeholder other than {year} is refused', () => {
  assert.throws(
    () =>
      registerRecentImageryExtensions({
        products: { X1: testProduct({ credit: 'Data {date} · Test' }) },
      }),
    /credit/,
  );
});

test('a layer display may name a layer per product, and must name one for each', () => {
  const layerDisplay = (gibsLayer) =>
    testDisplay({ recipe: { type: 'layer', gibsLayer } });
  registerRecentImageryExtensions({
    products: { X1: testProduct() },
    displays: [layerDisplay({ X1: 'X1_OTHER' })],
  });
  assert.deepEqual(imageryExtensions().displays[0].recipe.gibsLayer, {
    X1: 'X1_OTHER',
  });
  resetRecentImageryExtensionsForTests();
  for (const gibsLayer of [{}, { X1: '' }, { X2: 'X2_OTHER' }])
    assert.throws(
      () =>
        registerRecentImageryExtensions({
          products: { X1: testProduct() },
          displays: [layerDisplay(gibsLayer)],
        }),
      /gibsLayer/,
    );
});

test('a layer display may name its own tile grid level, one or one per product', () => {
  const layerDisplay = (maxLevel) =>
    testDisplay({
      recipe: { type: 'layer', gibsLayer: { X1: 'X1_OTHER' }, maxLevel },
    });
  registerRecentImageryExtensions({
    products: { X1: testProduct() },
    displays: [layerDisplay({ X1: 6 })],
  });
  assert.deepEqual(imageryExtensions().displays[0].recipe.maxLevel, { X1: 6 });
  resetRecentImageryExtensionsForTests();
  registerRecentImageryExtensions({
    products: { X1: testProduct() },
    displays: [layerDisplay(6)],
  });
  resetRecentImageryExtensionsForTests();
  for (const maxLevel of [-1, 23, 6.5, '6', { X2: 6 }, { X1: 30 }])
    assert.throws(
      () =>
        registerRecentImageryExtensions({
          products: { X1: testProduct() },
          displays: [layerDisplay(maxLevel)],
        }),
      /maxLevel/,
    );
});
