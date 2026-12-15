// A registered daily mosaic: a product marked `overview` with no catalog of
// its own lists one day a UTC date, the way Core's daily overview does, under
// the satellites it names, and the newest of them can be the day to start on.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRecentImagerySource } from './source.js';
import { rankLatest } from './model.js';
import {
  registerRecentImageryExtensions,
  resetRecentImageryExtensionsForTests,
} from './extensions.js';

afterEach(() => resetRecentImageryExtensionsForTests());

const BOX = { west: 51.3, south: 25.2, east: 51.6, north: 25.4 };
const NOW = new Date('2026-12-14T15:00:00Z');

const nightly = (over = {}) => ({
  label: 'N20 DNB',
  name: 'Night lights',
  source: 'night',
  sensor: 'Test night sensor',
  resolutionM: 750,
  gibsLayer: 'TEST_NIGHT_LAYER',
  maxLevel: 8,
  format: 'png',
  cmrCollection: null,
  overview: true,
  satellites: ['NX20'],
  kind: 'night',
  cloud: false,
  linkLetter: 'G',
  credit: 'Test credit',
  ...over,
});

function registerNightly(product = nightly()) {
  registerRecentImageryExtensions({
    products: { NL: product },
    satellites: {
      NX20: { name: 'Test-20', norad: 99020, family: 'example', code: 'nx' },
    },
    kindLabels: { night: 'Night' },
  });
}

test('a registered daily mosaic lists one day a date under its satellites, asking no catalog', async () => {
  registerNightly();
  let requests = 0;
  const source = createRecentImagerySource({
    fetchImpl: async () => {
      requests++;
      return Response.json({ items: [], hits: 0 });
    },
  });
  const result = await source.search({
    box: BOX,
    days: 3,
    now: NOW,
    products: ['NL'],
  });
  assert.equal(requests, 0, 'no catalog request');
  assert.deepEqual(
    result.candidates.map((c) => c.key),
    ['NL:2026-12-14', 'NL:2026-12-13', 'NL:2026-12-12'],
  );
  const [today] = result.candidates;
  assert.equal(today.product, 'NL');
  assert.deepEqual(today.satellites, ['NX20']);
  assert.equal(today.availability, 'unknown');
  assert.equal(today.coverage, 'full');
  assert.deepEqual(result.errors, []);
});

test("Core's own daily overview is not listed for a registered kind", async () => {
  registerNightly();
  const source = createRecentImagerySource({
    fetchImpl: async () => Response.json({ items: [], hits: 0 }),
  });
  const result = await source.search({
    box: BOX,
    days: 2,
    now: NOW,
    products: ['NL'],
  });
  assert.ok(result.candidates.every((c) => c.product === 'NL'));
});

test('the newest daily-mosaic day not known empty is the day to start on', () => {
  registerNightly();
  const day = (date, availability) => ({
    key: `NL:${date}`,
    product: 'NL',
    day: date,
    granules: [],
    satellites: ['NX20'],
    cloud: null,
    timeRange: null,
    availability,
    coverage: 'full',
  });
  const ranked = rankLatest([
    day('2026-12-14', 'empty'),
    day('2026-12-13', 'present'),
    day('2026-12-12', 'present'),
  ]);
  assert.equal(ranked.candidate?.key, 'NL:2026-12-13');
  assert.equal(ranked.reason, 'overview');
});

test("a daily mosaic's satellites must be a list of names", () => {
  assert.throws(
    () => registerNightly(nightly({ satellites: 'NX20' })),
    /satellites must be a list/,
  );
  assert.throws(
    () => registerNightly(nightly({ satellites: [''] })),
    /satellites must be a list/,
  );
});

test("a daily mosaic's satellites must be Core's own or registered with it", () => {
  assert.throws(
    () => registerNightly(nightly({ satellites: ['NX99'] })),
    /unknown satellite NX99/,
  );
  resetRecentImageryExtensionsForTests();
  // Core's own NOAA-21 needs no registration.
  assert.doesNotThrow(() => registerNightly(nightly({ satellites: ['N21'] })));
});
