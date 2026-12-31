import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createDefaultLayerState,
  decodeLayerStateParams,
  encodeLayerStateParams,
} from './layerState.js';
import {
  registerRecentImageryExtensions,
  resetRecentImageryExtensionsForTests,
} from '../layers/recentImagery/extensions.js';

afterEach(() => resetRecentImageryExtensionsForTests());

function encode(options) {
  const state = createDefaultLayerState();
  state.enabledLayerIds = ['recent-imagery'];
  state.options['recent-imagery'] = {
    ...state.options['recent-imagery'],
    ...options,
  };
  const params = new URLSearchParams([['v', '2']]);
  encodeLayerStateParams(params, state);
  return params.toString();
}

const decode = (lo) =>
  decodeLayerStateParams(
    new URLSearchParams([
      ['v', '2'],
      ['l', '1'],
      ['lo', lo],
    ]),
  ).options['recent-imagery'];

function registerTest() {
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
    satellites: {
      X1A: { name: 'Test-1A', norad: 99001, family: 'test', code: 'x1' },
    },
    displays: [
      {
        id: 'grey',
        label: 'Grey',
        kinds: ['test'],
        products: ['X1'],
        notes: 'Grey notes',
        recipe: { type: 'channels', expr: { grey: 'r' } },
      },
    ],
  });
}

const OPEN_STATE = {
  west: -9781235,
  south: -3020000,
  east: -9770000,
  north: 3040000,
  a: 'S2:2026-12-04',
  b: 'S30:2026-11-30',
  mode: 2,
  split: 37,
  maxCloud: '20',
  satellite: 'S2B',
};

test('with nothing registered, recent-imagery links encode exactly as before', () => {
  // The string main produced for OPEN_STATE before kinds and presets existed.
  assert.match(
    encode(OPEN_STATE),
    /[=_]1\.w\.-9781235_1\.s\.-3020000_1\.e\.-9770000_1\.n\.3040000_1\.a\.E20261204_1\.b\.S20261130_1\.m\.2_1\.p\.37_1\.c\.20_1\.k\.2b(_k\.|&|$)/,
  );
  const defaults = createDefaultLayerState().options['recent-imagery'];
  assert.equal(defaults.kind, 'optical');
  assert.equal(defaults.show, '');
});

test('a registered letter round-trips a pin', () => {
  registerTest();
  const encoded = encode({ a: 'X1:2026-12-10' });
  assert.match(decodeURIComponent(encoded), /1\.a\.X20261210/);
  assert.equal(decode('1.a.X20261210').a, 'X1:2026-12-10');
});

test('unknown imagery letter, kind and preset fall back', () => {
  const options = decode('1.a.R20261210_1.o.radar_1.h.vv');
  assert.equal(options.a, null);
  assert.equal(options.kind, 'optical');
  assert.equal(options.show, '');
});

test('a registered kind, preset and satellite round-trip', () => {
  registerTest();
  const encoded = decodeURIComponent(
    encode({ kind: 'test', show: 'grey', satellite: 'X1A' }),
  );
  assert.match(encoded, /1\.o\.test/);
  assert.match(encoded, /1\.h\.grey/);
  assert.match(encoded, /1\.k\.x1/);
  const options = decode('1.o.test_1.h.grey_1.k.x1');
  assert.equal(options.kind, 'test');
  assert.equal(options.show, 'grey');
  assert.equal(options.satellite, 'X1A');
});

test('an hour pin round-trips and a bad hour is dropped', () => {
  registerTest();
  const encoded = encode({ a: 'X1:2026-12-10T14' });
  assert.match(decodeURIComponent(encoded), /1\.a\.X20261210T14/);
  assert.equal(decode('1.a.X20261210T14').a, 'X1:2026-12-10T14');
  assert.equal(decode('1.a.X20261210T24').a, null);
  assert.equal(decode('1.a.X20261210').a, 'X1:2026-12-10');
});
