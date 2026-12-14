// A frames product: a registered daily mosaic that has a picture every few
// minutes. Its run lists the last hours, one an hour, from the satellite whose
// disc is nearest the box; a step inside the hour asks for that frame's time.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { PRODUCTS } from './model.js';
import {
  registerRecentImageryExtensions,
  resetRecentImageryExtensionsForTests,
} from './extensions.js';

afterEach(() => resetRecentImageryExtensionsForTests());

const frames = (over = {}) => ({
  label: 'GX',
  name: 'Weather test',
  source: 'weather',
  sensor: 'Test imager',
  resolutionM: 1000,
  gibsLayer: 'TEST_GEO_LAYER',
  maxLevel: 7,
  format: 'png',
  cmrCollection: null,
  overview: true,
  satellites: ['GX1'],
  kind: 'weather',
  cloud: false,
  linkLetter: 'W',
  credit: 'Test credit',
  frames: { stepMinutes: 10, hours: 6, latencyMinutes: 30 },
  footprint: { lon: 0, maxDeg: 75 },
  ...over,
});

function register(products) {
  registerRecentImageryExtensions({
    products,
    satellites: {
      GX1: { name: 'Geo-1', norad: 99101, family: 'example', code: 'gx1' },
    },
    kindLabels: { weather: 'Weather' },
  });
}

test('a frames product needs a daily mosaic and a step that divides the hour', () => {
  assert.throws(() => register({ GX: frames({ overview: false }) }), /frames/);
  resetRecentImageryExtensionsForTests();
  assert.throws(
    () =>
      register({
        GX: frames({
          frames: { stepMinutes: 7, hours: 6, latencyMinutes: 30 },
        }),
      }),
    /frames/,
  );
  resetRecentImageryExtensionsForTests();
  assert.throws(
    () => register({ GX: frames({ footprint: { lon: 200, maxDeg: 75 } }) }),
    /footprint/,
  );
  resetRecentImageryExtensionsForTests();
  register({ GX: frames() });
  assert.deepEqual(PRODUCTS.GX.frames, {
    stepMinutes: 10,
    hours: 6,
    latencyMinutes: 30,
  });
  assert.ok(Object.isFrozen(PRODUCTS.GX.frames));
  assert.ok(Object.isFrozen(PRODUCTS.GX.footprint));
});
