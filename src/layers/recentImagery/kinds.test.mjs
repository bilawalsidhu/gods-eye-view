// Imagery kinds: optical, plus a synthetic second kind an app registers.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRecentImageryLayer } from './index.js';
import { creditFor } from './model.js';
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
  settle,
} from './testDoubles.mjs';
import { bindFakeCesiumCamera } from '../../testSupport/fakeCameraPort.mjs';

afterEach(() => resetRecentImageryExtensionsForTests());

const QBOX = { west: -9780000, south: 3020000, east: -9770000, north: 3030000 };
const OPTICAL = [
  candidate('S30', '2026-09-20'),
  candidate('L30', '2026-09-19', 10),
];
const TEST_DAYS = [
  { ...candidate('X1', '2026-09-20'), cloud: null },
  { ...candidate('X1', '2026-09-18'), cloud: null },
];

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
    kindLabels: { test: 'Test kind' },
  });
}

async function fixture() {
  const catalog = fakeCatalog();
  const timers = manualTimers();
  const layer = createRecentImageryLayer({
    catalog,
    renderer: fakeRenderer(),
    thumbnails: fakeThumbnails(),
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => new Date('2026-09-21T15:00:00Z'),
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
  });
  layer.setParams({ detail: '30m' });
  const viewer = { camera: {} };
  bindFakeCesiumCamera(viewer, {});
  layer.init(viewer, { panel: { invalidate() {} } });
  layer.attachMapStackController(fakeController());
  layer.attachDataManager({ adoptLayerParams: () => true });
  layer.enable();
  layer.setParams(QBOX);
  /** Answer every open search: test-kind searches get TEST_DAYS. */
  const answer = async () => {
    for (const search of catalog.searches.splice(0)) {
      const days = search.request.products?.includes('X1')
        ? TEST_DAYS
        : OPTICAL;
      search.resolve({ candidates: days, errors: [], s2Cutoff: null });
    }
    await settle();
  };
  await answer();
  return { layer, catalog, answer, snap: () => layer.getSnapshot() };
}

test('nothing registered: no kinds in the snapshot and searches unchanged', async () => {
  const catalog = fakeCatalog();
  const layer = createRecentImageryLayer({
    catalog,
    renderer: fakeRenderer(),
    thumbnails: fakeThumbnails(),
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => new Date('2026-09-21T15:00:00Z'),
  });
  layer.setParams({ detail: '30m' });
  const viewer = { camera: {} };
  bindFakeCesiumCamera(viewer, {});
  layer.init(viewer, { panel: { invalidate() {} } });
  layer.attachMapStackController(fakeController());
  layer.attachDataManager({ adoptLayerParams: () => true });
  layer.enable();
  layer.setParams(QBOX);
  const { request } = catalog.searches.at(-1);
  assert.equal('products' in request, false);
  assert.equal(request.nasa, true);
  assert.deepEqual(layer.getSnapshot().kinds, []);
  assert.equal(layer.getSnapshot().kind, 'optical');
  assert.equal(layer.getParams().kind, 'optical');
  assert.equal(layer.getParams().show, '');
  catalog.searches.at(-1).resolve({ candidates: OPTICAL, errors: [] });
  await settle();
  layer.destroy?.();
});

test('switching kind searches only that kind\'s products and keeps the other side\'s pins', async () => {
  registerTest();
  const { layer, catalog, answer, snap } = await fixture();
  assert.deepEqual(snap().kinds, [
    { id: 'optical', label: 'Optical' },
    { id: 'test', label: 'Test kind' },
  ]);
  layer.setParams({ a: 'S30:2026-09-20', mode: 2, satellite: 'L9' });
  assert.equal(layer.getParams().a, 'S30:2026-09-20');

  layer.setParams({ kind: 'test' });
  const { request } = catalog.searches.at(-1);
  assert.deepEqual(request.products, ['X1']);
  assert.equal(request.s2, false);
  assert.equal(request.nasa, true);
  assert.equal(layer.getParams().kind, 'test');
  assert.equal(layer.getParams().a, null);
  assert.equal(layer.getParams().mode, 0);
  assert.equal(layer.getParams().satellite, 'any');
  await answer();
  assert.deepEqual(
    snap().candidates.map((c) => c.key),
    ['X1:2026-09-20', 'X1:2026-09-18'],
  );
  layer.setParams({ a: 'X1:2026-09-18' });

  layer.setParams({ kind: 'optical' });
  assert.equal('products' in catalog.searches.at(-1).request, false);
  assert.equal(layer.getParams().a, 'S30:2026-09-20');
  assert.equal(layer.getParams().mode, 2);
  assert.equal(layer.getParams().satellite, 'L9');
  await answer();
  assert.ok(snap().candidates.every((c) => c.product !== 'X1'));

  layer.setParams({ kind: 'test' });
  assert.equal(layer.getParams().a, 'X1:2026-09-18');
});

test('a run restores both kinds', async () => {
  registerTest();
  const { layer } = await fixture();
  layer.setParams({ kind: 'test', a: 'X1:2026-09-20' });
  layer.restoreKindStashes({
    optical: { a: 'S30:2026-09-20', b: null, mode: 1, split: 50, satellite: 'any', show: '' },
  });
  assert.deepEqual(layer.getKindStashes(), {
    optical: { a: 'S30:2026-09-20', b: null, mode: 1, split: 50, satellite: 'any', show: '' },
  });
  assert.equal(layer.getParams().a, 'X1:2026-09-20');
  layer.setParams({ kind: 'optical' });
  assert.equal(layer.getParams().a, 'S30:2026-09-20');
  assert.equal(layer.getParams().mode, 1);
  assert.deepEqual(layer.getKindStashes().test.a, 'X1:2026-09-20');
});

test('an unregistered kind is ignored', async () => {
  const { layer, catalog } = await fixture();
  const searches = catalog.searches.length;
  layer.setParams({ kind: 'radar', a: 'S30:2026-09-20' });
  assert.equal(layer.getParams().kind, 'optical');
  assert.equal(layer.getParams().a, 'S30:2026-09-20');
  assert.equal(catalog.searches.length, searches);
});

test('a registered product\'s day carries its own map credit', () => {
  registerTest();
  assert.equal(creditFor({ product: 'X1', day: '2026-09-20' }), 'Test credit');
  assert.equal(creditFor({ product: 'S30', day: '2026-09-20' }), 'NASA GIBS');
});
