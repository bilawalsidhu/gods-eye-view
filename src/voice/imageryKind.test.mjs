// A voice imagery search is an optical one: with a registered kind on
// screen it switches to optical first and pins no day of that kind.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { findImagery } from './imageryActions.js';
import { createRecentImageryLayer } from '../layers/recentImagery/index.js';
import {
  registerRecentImageryExtensions,
  resetRecentImageryExtensionsForTests,
} from '../layers/recentImagery/extensions.js';
import {
  candidate,
  fakeCatalog,
  fakeController,
  fakeRenderer,
  fakeThumbnails,
  settle,
} from '../layers/recentImagery/testDoubles.mjs';
import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';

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

test('a voice HLS search with a registered kind on screen searches optical', async () => {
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
  const requests = [];
  const answer = async () => {
    for (const search of catalog.searches.splice(0)) {
      requests.push(search.request);
      search.resolve({
        candidates: search.request.products?.includes('X1')
          ? TEST_DAYS
          : OPTICAL,
        errors: [],
        s2Cutoff: null,
      });
    }
    await settle();
  };
  await answer();
  layer.setKind('test');
  await answer();
  requests.length = 0;
  const pending = findImagery(
    {
      dataManager: {
        layers: new Map([['recent-imagery', { module: layer }]]),
        isEnabled: () => true,
      },
      viewer,
      getArea: () => null,
      enableLayer: async () => ({ ok: true }),
      now: () => Date.parse('2026-09-21T15:00:00Z'),
    },
    { source: 'hls', center: { lat: 29, lon: -88 } },
  );
  for (let i = 0; i < 20; i++) {
    await answer();
    await new Promise((r) => setTimeout(r, 20));
  }
  const result = await pending;
  assert.equal(result.ok, true);
  assert.equal(layer.getSnapshot().kind, 'optical');
  assert.ok(requests.length > 0);
  assert.ok(requests.every((r) => !r.products?.includes('X1')));
  assert.equal(layer.getSnapshot().pins?.a?.key?.startsWith('X1'), false);
});
