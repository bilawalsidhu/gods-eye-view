// A kind or product an app registered, through the layer: an optical
// product is searched with Core's, an older pin is looked up in its own
// catalog, a failed catalog reads as unavailable, Clear reaches every kind,
// and Context's clear-day lookup stays optical.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRecentImageryLayer } from './index.js';
import { overviewCandidates, productKeys } from './model.js';
import { createRecentImagerySource } from './source.js';
import {
  registerRecentImageryExtensions,
  resetRecentImageryExtensionsForTests,
} from './extensions.js';
import {
  candidate,
  fakeCatalog,
  fakeController,
  fakeRenderer,
  fakeThumbnails,
  manualTimers,
  response,
  settle,
} from './testDoubles.mjs';
import { bindFakeCesiumCamera } from '../../testSupport/fakeCameraPort.mjs';

afterEach(() => resetRecentImageryExtensionsForTests());

const QBOX = { west: -9780000, south: 3020000, east: -9770000, north: 3030000 };
const NOW = new Date('2026-09-21T15:00:00Z');

const x1 = (over = {}) => ({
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

function registerTest(extra = {}) {
  registerRecentImageryExtensions({
    products: { X1: x1() },
    satellites: {
      X1A: { name: 'Test-1A', norad: 99001, family: 'example', code: 'x1' },
    },
    kindLabels: { test: 'Test kind' },
    ...extra,
  });
}

const xday = (day, sats = ['X1A']) => ({
  ...candidate('X1', day),
  cloud: null,
  satellites: sats,
});

function build({ catalog = fakeCatalog(), register } = {}) {
  const timers = manualTimers();
  const renderer = fakeRenderer();
  const layer = createRecentImageryLayer({
    catalog,
    renderer,
    thumbnails: fakeThumbnails(),
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => NOW,
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
  });
  register?.();
  layer.setParams({ detail: '30m' });
  const viewer = { camera: {} };
  bindFakeCesiumCamera(viewer, {});
  layer.init(viewer, { panel: { invalidate() {} } });
  layer.attachMapStackController(fakeController());
  layer.attachDataManager({ adoptLayerParams: () => true });
  return { layer, catalog, renderer };
}

async function enabled(opts) {
  const f = build(opts);
  f.layer.enable();
  f.layer.setParams(QBOX);
  return f;
}

test('a registered optical product is searched by the optical run', async () => {
  registerRecentImageryExtensions({
    products: { X1: x1({ kind: undefined }) },
  });
  assert.ok(productKeys('optical').includes('X1'));
  // Layer -> request.
  const { catalog } = await enabled();
  const { request } = catalog.searches.at(-1);
  // Real source: which CMR collections does that request reach?
  const urls = [];
  const source = createRecentImagerySource({
    fetchImpl: async (url) => {
      urls.push(String(url));
      return response({ json: { hits: 0, items: [] } });
    },
  });
  await source.search({
    ...request,
    signal: undefined,
    box: { west: -97.9, south: 30.1, east: -97.7, north: 30.3 },
    s2: false,
    now: '2026-09-21T12:00:00Z',
    days: 1,
  });
  assert.ok(
    urls.some((u) => u.includes('C1-TEST')),
    `C1-TEST never requested; requests: ${urls.map((u) => u.match(/collection_concept_id=([^&]+)/)?.[1]).join(',')}`,
  );
});

test('an older registered pin is looked up in its own collection', async () => {
  registerTest();
  const { layer, catalog } = await enabled();
  catalog.searches
    .splice(0)
    .forEach((s) => s.resolve({ candidates: [], errors: [] }));
  await settle();
  layer.setParams({ kind: 'test', a: 'X1:2026-07-01' });
  catalog.searches
    .splice(0)
    .forEach((s) => s.resolve({ candidates: [], errors: [] }));
  await settle();
  const pinSearch = catalog.searches.find((s) => s.request.days === 1);
  assert.ok(pinSearch, 'a one-day search was made');
  assert.deepEqual(pinSearch.request.products, ['X1']);
  pinSearch.resolve({ candidates: [xday('2026-07-01')], errors: [] });
  await settle();
  assert.equal(layer.getParams().a, 'X1:2026-07-01');
});

test('an older pin of a WMS day with a time of day is looked up as of its publication', async () => {
  registerTest({
    products: {
      X1: x1({
        gibsLayer: undefined,
        cmrCollection: null,
        overview: true,
        wms: {
          url: 'https://wms.example/wms',
          layer: 'test:daily',
          time: '23:00',
          latencyMinutes: 300,
        },
      }),
    },
  });
  const { layer, catalog } = await enabled();
  catalog.searches
    .splice(0)
    .forEach((s) => s.resolve({ candidates: [], errors: [] }));
  await settle();
  layer.setParams({ kind: 'test', a: 'X1:2026-07-01' });
  catalog.searches
    .splice(0)
    .forEach((s) => s.resolve({ candidates: [], errors: [] }));
  await settle();
  const pinSearch = catalog.searches.find((s) => s.request.days === 1);
  assert.ok(pinSearch, 'a one-day search was made');
  // The one day that search lists is the pinned one, not the day before.
  assert.deepEqual(
    overviewCandidates('X1', pinSearch.request.now, 1).map((c) => c.key),
    ['X1:2026-07-01'],
  );
});

test("a failed lookup in the pin's own catalog keeps the pin", async () => {
  registerTest();
  const { layer, catalog } = await enabled();
  catalog.searches
    .splice(0)
    .forEach((s) => s.resolve({ candidates: [], errors: [] }));
  await settle();
  layer.setParams({ kind: 'test', a: 'X1:2026-07-01' });
  catalog.searches
    .splice(0)
    .forEach((s) => s.resolve({ candidates: [], errors: [] }));
  await settle();
  const pinSearch = catalog.searches.find((s) => s.request.days === 1);
  pinSearch.resolve({
    candidates: [],
    errors: [{ product: 'X1', message: 'down' }],
  });
  await settle();
  assert.equal(layer.getParams().a, 'X1:2026-07-01');
});

test('a registered kind whose only catalog failed is reported unavailable', async () => {
  registerTest();
  const { layer, catalog } = await enabled();
  catalog.searches
    .splice(0)
    .forEach((s) => s.resolve({ candidates: [], errors: [] }));
  await settle();
  layer.setParams({ kind: 'test' });
  catalog.searches.splice(0).forEach((s) =>
    s.resolve({
      candidates: [],
      errors: [{ product: 'X1', message: 'HTTP 503' }],
    }),
  );
  await settle();
  const snap = layer.getSnapshot();
  const stats = layer.getStats();
  assert.ok(
    snap.notes.some((n) => /X1 TEST/.test(n)),
    'error is in notes',
  );
  assert.equal(stats.status, 'unavailable');
  assert.ok(snap.error);
});

test('Clear forgets pins kept for kinds off screen', async () => {
  registerTest();
  const { layer, catalog } = await enabled();
  catalog.searches.splice(0).forEach((s) =>
    s.resolve({
      candidates: [
        candidate('S30', '2026-09-20'),
        candidate('L30', '2026-09-19'),
      ],
      errors: [],
    }),
  );
  await settle();
  layer.setParams({
    a: 'S30:2026-09-20',
    b: 'L30:2026-09-19',
    mode: 2,
    split: 37,
  });
  layer.setParams({ kind: 'test' });
  catalog.searches
    .splice(0)
    .forEach((s) => s.resolve({ candidates: [], errors: [] }));
  await settle();
  layer.clear();
  assert.equal(layer.getSnapshot().notice, 'Box and images cleared');
  assert.equal(layer.getKindStashes().optical.a, null);
  layer.setParams(QBOX);
  layer.setParams({ kind: 'optical' });
  assert.deepEqual(
    { a: layer.getParams().a, b: layer.getParams().b },
    { a: null, b: null },
  );
});

test("Context's clear-day lookup ignores a registered kind's satellite filter", async () => {
  registerTest();
  const { layer, catalog } = await enabled();
  catalog.searches
    .splice(0)
    .forEach((s) => s.resolve({ candidates: [], errors: [] }));
  await settle();
  layer.setParams({ kind: 'test', satellite: 'X1A' });
  catalog.searches
    .splice(0)
    .forEach((s) =>
      s.resolve({ candidates: [xday('2026-09-20')], errors: [] }),
    );
  await settle();
  assert.equal(layer.getParams().satellite, 'X1A');
  layer.disable();
  const box = { west: -97.9, south: 30.1, east: -97.7, north: 30.3 };
  const reading = layer.readClearDays(box);
  const s = catalog.searches.at(-1);
  s.resolve({
    candidates: [{ ...candidate('L30', '2026-09-19', 2), satellites: ['L9'] }],
    truncated: false,
    errors: [],
  });
  const answer = await reading;
  assert.deepEqual(layer.clearDayIn(answer, box), {
    day: '2026-09-19',
    resolutionM: 30,
  });
});

test('the value at a point leaves out the cloud word for a product without one', async () => {
  registerTest();
  const { layer, catalog } = await enabled();
  layer.setParams({ kind: 'test' });
  const day = xday('2026-09-20');
  day.granules[0].cloud = null;
  day.granules[0].footprint = [
    [-97.8, 30.2],
    [-97.7, 30.2],
    [-97.7, 30.3],
    [-97.8, 30.3],
  ];
  catalog.searches
    .splice(0)
    .forEach((s) => s.resolve({ candidates: [day], errors: [] }));
  await settle();
  const reading = layer.getValueAt(30.25, -97.75);
  assert.equal(reading?.value, 'Sep 20, 2026');
  assert.equal(reading.detail.replace(/\s/gu, ' '), 'Test one · 30 m');
  layer.destroy();
});

// A capped read lists only the newest days: an in-window pin it left out is
// looked up on its own day before it may go.
async function cappedWithPin(pinDay) {
  registerTest();
  const f = await enabled();
  f.catalog.searches
    .splice(0)
    .forEach((s) => s.resolve({ candidates: [], errors: [] }));
  await settle();
  f.layer.setParams({ kind: 'test', a: `X1:${pinDay}` });
  f.catalog.searches.splice(0).forEach((s) =>
    s.resolve({
      candidates: [xday('2026-09-20'), xday('2026-09-18')],
      truncated: true,
      truncatedProducts: ['X1'],
      errors: [],
    }),
  );
  await settle();
  return f;
}

test('an in-window pin a capped read left out is looked up, and kept when found', async () => {
  const { layer, catalog } = await cappedWithPin('2026-09-08');
  assert.equal(layer.getParams().a, 'X1:2026-09-08', 'the pin waits');
  const pinSearch = catalog.searches.find((s) => s.request.days === 1);
  assert.ok(pinSearch, 'a one-day search was made');
  assert.deepEqual(pinSearch.request.products, ['X1']);
  pinSearch.resolve({ candidates: [xday('2026-09-08')], errors: [] });
  await settle();
  assert.equal(layer.getParams().a, 'X1:2026-09-08');
  assert.ok(
    layer.getSnapshot().candidates.some((c) => c.key === 'X1:2026-09-08'),
    'the day joins the list',
  );
});

test('an in-window pin a capped read left out stays when its lookup fails', async () => {
  const { layer, catalog } = await cappedWithPin('2026-09-08');
  const pinSearch = catalog.searches.find((s) => s.request.days === 1);
  pinSearch.resolve({
    candidates: [],
    errors: [{ product: 'X1', message: 'down' }],
  });
  await settle();
  assert.equal(layer.getParams().a, 'X1:2026-09-08');
});

test('an in-window pin a whole read left out goes', async () => {
  registerTest();
  const { layer, catalog } = await enabled();
  catalog.searches
    .splice(0)
    .forEach((s) => s.resolve({ candidates: [], errors: [] }));
  await settle();
  layer.setParams({ kind: 'test', a: 'X1:2026-09-08' });
  catalog.searches.splice(0).forEach((s) =>
    s.resolve({
      candidates: [xday('2026-09-20')],
      truncated: false,
      truncatedProducts: [],
      errors: [],
    }),
  );
  await settle();
  assert.equal(layer.getParams().a, null);
  assert.equal(
    catalog.searches.filter((s) => s.request.days === 1).length,
    0,
    'no lookup',
  );
});

test('a capped read of a product without a cloud figure names no cloud', async () => {
  const { layer } = await cappedWithPin('2026-09-20');
  const notes = layer.getSnapshot().notes;
  assert.ok(
    notes.includes('Catalog truncated · days before Sep 18 may be missing'),
    notes.join(' | '),
  );
  assert.ok(!notes.some((note) => /clear|cloud|newer/i.test(note)));
});
