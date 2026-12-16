import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  registerRecentImageryExtensions,
  resetRecentImageryExtensionsForTests,
} from './extensions.js';
import { parseCmrUmm, searchCmr } from './catalog.js';
import { READOUT_WORDS } from './display.js';
import {
  formatCandidateReadout,
  groupGranulesByDay,
  kindOf,
  mergeCandidates,
  parseCandidateKey,
  productKeys,
  rankLatest,
  withinMaxCloud,
} from './model.js';
import { createRecentImagerySource } from './source.js';
import { BOX, response } from './testDoubles.mjs';

beforeEach(() =>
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
        satelliteOf: (umm) => (/_X1A_/.test(umm.GranuleUR) ? 'X1A' : null),
      },
    },
    satellites: {
      X1A: { name: 'Test-1A', norad: 99001, family: 'test', code: 'x1' },
    },
  }),
);
afterEach(() => resetRecentImageryExtensionsForTests());

const xItem = (begin, ur = `TEST_${begin}_X1A_v1`) => ({
  meta: { 'concept-id': `G-${begin}` },
  umm: {
    GranuleUR: ur,
    TemporalExtent: {
      RangeDateTime: { BeginningDateTime: begin, EndingDateTime: begin },
    },
    SpatialExtent: {
      HorizontalSpatialDomain: {
        Geometry: {
          BoundingRectangles: [
            {
              WestBoundingCoordinate: -180,
              SouthBoundingCoordinate: -80,
              EastBoundingCoordinate: 180,
              NorthBoundingCoordinate: 80,
            },
          ],
        },
      },
    },
  },
});

const xDays = (...begins) =>
  groupGranulesByDay(
    parseCmrUmm({ items: begins.map((b) => xItem(b)) }, 'X1').granules,
  );

test('the product table lists Core products first, then registered ones, by kind', () => {
  assert.deepEqual(productKeys(), ['S2', 'S30', 'L30', 'VIIRS', 'X1']);
  assert.deepEqual(productKeys('optical'), ['S2', 'S30', 'L30', 'VIIRS']);
  assert.deepEqual(productKeys('test'), ['X1']);
  assert.equal(kindOf('X1'), 'test');
  assert.equal(kindOf('S2'), 'optical');
});

test('parseCandidateKey reads a registered product key', () => {
  assert.deepEqual(parseCandidateKey('X1:2026-12-10'), {
    product: 'X1',
    day: '2026-12-10',
  });
  assert.equal(parseCandidateKey('Q9:2026-12-10'), null);
});

test('searchCmr searches only the products asked for', async () => {
  const urls = [];
  const result = await searchCmr({
    products: ['X1'],
    box: BOX,
    now: new Date('2026-12-11T12:00:00Z'),
    fetchImpl: async (url) => {
      urls.push(url);
      return response({
        json: { hits: 1, items: [xItem('2026-12-10T06:00:12Z')] },
      });
    },
  });
  assert.equal(urls.length, 1);
  assert.match(urls[0], /collection_concept_id=C1-TEST/);
  assert.deepEqual(
    result.candidates.map((c) => c.key),
    ['X1:2026-12-10'],
  );
});

test('CMR granules name their satellite through the product', () => {
  const { granules } = parseCmrUmm(
    { items: [xItem('2026-12-10T06:00:12Z')] },
    'X1',
  );
  assert.equal(granules[0].satellite, 'X1A');
});

test('a day without a cloud figure stays listed under Max cloud 10 and is never clear', () => {
  const [day] = xDays('2026-12-10T06:00:12Z');
  assert.equal(withinMaxCloud(day, 10), true);
  const ranked = rankLatest([day]);
  assert.equal(ranked.candidate?.key, 'X1:2026-12-10');
  assert.equal(ranked.reason, 'latest');
});

test('merge order puts registered products after Core ones on the same day', () => {
  const [x] = xDays('2026-12-10T06:00:12Z');
  const s30 = { ...x, key: 'S30:2026-12-10', product: 'S30' };
  assert.deepEqual(
    mergeCandidates([[x, s30]]).map((c) => c.product),
    ['S30', 'X1'],
  );
});

test('source.search with products searches only those products', async () => {
  const urls = [];
  const source = createRecentImagerySource({
    cog: null,
    fetchImpl: async (url) => {
      urls.push(url);
      return response({
        json: { hits: 1, items: [xItem('2026-12-10T06:00:12Z')] },
      });
    },
    stacFetchImpl: async () => {
      throw new Error('no STAC search expected');
    },
  });
  const result = await source.search({
    box: BOX,
    now: new Date('2026-12-11T12:00:00Z'),
    products: ['X1'],
    s2: false,
  });
  assert.equal(urls.length, 1);
  assert.match(urls[0], /C1-TEST/);
  assert.deepEqual(
    result.candidates.map((c) => c.key),
    ['X1:2026-12-10'],
  );
});

test('a day whose product has no cloud figure reads without a cloud word', () => {
  const [day] = xDays('2026-12-10T17:32:35Z');
  const line = formatCandidateReadout(
    day,
    new Date('2026-12-11T12:00:00Z'),
    READOUT_WORDS,
  );
  assert.equal(
    line.replace(/\s/gu, ' '),
    'Dec 10, 2026 17:32Z · yesterday · Test sensor · 30 m',
  );
});
