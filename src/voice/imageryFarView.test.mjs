// find_imagery with Recent Imagery off and the camera far out: the real layer,
// layer manager, workflow and runs together. The workflow switches the layer
// off when it comes on with no area, so the search has to bring its own.
//
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { LayerLifecycle } from '../data/lifecycle.js';
import { createRecentImageryLayer } from '../layers/recentImagery/index.js';
import {
  candidate,
  fakeCatalog,
  fakeRenderer,
  fakeSiteCloud,
  fakeThumbnails,
} from '../layers/recentImagery/testDoubles.mjs';
import {
  RECENT_IMAGERY_WORKFLOW,
  installRecentImageryWorkflow,
} from '../app/recentImageryWorkflow.js';
import { composeCatalog } from '../tools/catalog.js';
import { createWorkflowRegistry } from '../workflows/registry.js';
import { createRuns } from '../workflows/runs.js';
import { findImagery } from './imageryActions.js';

const LAYER = 'recent-imagery';
const KYIV = { west: 30.24, south: 50.21, east: 30.83, north: 50.59 };
const FAR_VIEW = { west: -20, south: 20, east: 80, north: 70 };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(t, { view = FAR_VIEW } = {}) {
  const catalog = fakeCatalog();
  const layer = createRecentImageryLayer({
    catalog,
    renderer: fakeRenderer(),
    thumbnails: fakeThumbnails(),
    siteCloud: fakeSiteCloud(),
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => new Date('2026-09-23T12:00:00Z'),
  });
  layer.viewBox = () => view;
  const viewer = { camera: {} };
  const manager = new LayerLifecycle(viewer);
  manager.register(layer);
  const registry = createWorkflowRegistry();
  const runs = createRuns({ registry, catalog: composeCatalog({ tools: [] }) });
  const remove = installRecentImageryWorkflow({
    workflows: { registry, runs },
    dataManager: manager,
    layer,
  });
  t.after(async () => {
    remove();
    await manager.destroyLayer(LAYER);
  });
  const requests = [];
  manager.subscribeVisibilityRequests((change) =>
    requests.push([change.enabled, change.origin]),
  );
  return {
    catalog,
    layer,
    manager,
    runs,
    requests,
    deps: {
      dataManager: manager,
      viewer,
      getArea: () => ({
        areaId: 'osm:kyiv',
        name: 'Kyiv',
        bbox: [KYIV.west, KYIV.south, KYIV.east, KYIV.north],
      }),
      enableLayer: async (on) => ({
        ok: await manager.setEnabled(LAYER, on, { origin: 'voice' }),
      }),
      now: () => Date.parse('2026-09-23T12:00:00Z'),
    },
  };
}

test('a named area is searched from a far view with the layer off', async (t) => {
  const { catalog, layer, manager, runs, requests, deps } = setup(t);
  const pending = findImagery(deps, { areaId: 'osm:kyiv' });
  for (let i = 0; i < 20 && !catalog.searches.length; i++) await tick();
  if (catalog.searches.length)
    catalog.resolveLast([candidate('S30', '2026-09-18', 3)]);
  const result = await pending;
  assert.equal(result.ok, true, `${result.code}: ${result.error}`);
  assert.equal(result.shown.date, '2026-09-18');
  assert.deepEqual(layer.getSnapshot().box, KYIV);
  assert.equal(manager.isEnabled(LAYER), true);
  assert.deepEqual(requests, [[true, 'voice']], 'nothing switched it off');
  assert.ok(runs.liveRun(RECENT_IMAGERY_WORKFLOW), 'the imagery has its run');
});

test('a spot under the pointer is searched from a far view with the layer off', async (t) => {
  const { catalog, layer, requests, deps } = setup(t);
  const pending = findImagery(deps, { center: { lat: 50.45, lon: 30.52 } });
  for (let i = 0; i < 20 && !catalog.searches.length; i++) await tick();
  if (catalog.searches.length)
    catalog.resolveLast([candidate('S30', '2026-09-18', 3)]);
  const result = await pending;
  assert.equal(result.ok, true, `${result.code}: ${result.error}`);
  const { box } = layer.getSnapshot();
  assert.ok(box.west < 30.52 && box.east > 30.52, 'the box is on the spot');
  assert.deepEqual(requests, [[true, 'voice']]);
});

test('a view too wide to search says its size and leaves the layer off', async (t) => {
  const { catalog, manager, runs, requests, deps } = setup(t);
  const result = await findImagery(deps, {});
  await tick();
  assert.equal(result.code, 'BOX_REFUSED');
  assert.match(result.error, /limit 1,000 km/);
  assert.match(result.error, /Zoom in or pick a smaller area/);
  assert.equal(manager.isEnabled(LAYER), false);
  assert.deepEqual(requests, []);
  assert.deepEqual(runs.list(), []);
  assert.equal(catalog.searches.length, 0);
});

test('the person turning the layer off still stops the search', async (t) => {
  const { catalog, layer, manager, deps } = setup(t);
  const pending = findImagery(deps, { areaId: 'osm:kyiv' });
  for (let i = 0; i < 20 && !catalog.searches.length; i++) await tick();
  assert.equal(catalog.searches.length, 1);
  await manager.setEnabled(LAYER, false, { origin: 'user' });
  const result = await pending;
  assert.equal(result.code, 'DISPLACED');
  assert.equal(manager.isEnabled(LAYER), false);
  assert.equal(layer.getSnapshot().pins.a.key, null);
});
