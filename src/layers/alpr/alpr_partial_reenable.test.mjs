import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { bindFakeCesiumCamera } from '../../testSupport/fakeCameraPort.mjs';
import { fakeScenePorts } from '../../testSupport/fakeCesiumScene.mjs';
import { createApplicationAlpr } from '../../app/layers/alprCameras.js';
import { defaultSurface } from '../../data/surfaceServices.js';
import { normalizeAlprNode } from './records.js';
import { recordLoadedCounts, lastLoadedCounts } from '../../ui/contextLists.js';
import { until } from '../../testSupport/until.mjs';

const node = (id, lat, lon = -97.7431) => ({
  type: 'node',
  id,
  lat,
  lon,
  tags: {
    man_made: 'surveillance',
    'surveillance:type': 'ALPR',
    manufacturer: 'Flock Safety',
  },
});

test('re-enabling over a reused partial empty read keeps the saved ALPR count', async (t) => {
  const originals = {
    document: globalThis.document,
    window: globalThis.window,
    fetch: globalThis.fetch,
    now: Date.now,
  };
  globalThis.document = { addEventListener() {}, removeEventListener() {} };
  globalThis.window = new EventTarget();
  let now = originals.now();
  Date.now = () => now;
  globalThis.fetch = (url) =>
    String(url).includes('/api/terrain/heights')
      ? Promise.resolve(Response.json({ results: [] }))
      : Promise.reject(new Error('unexpected fetch ' + url));
  let box = { south: 30.26, west: -97.75, north: 30.28, east: -97.73 };
  const viewer = {
    creditDisplay: { addStaticCredit() {}, removeStaticCredit() {} },
    camera: {
      moveEnd: new Cesium.Event(),
      computeViewRectangle: () =>
        Cesium.Rectangle.fromDegrees(box.west, box.south, box.east, box.north),
    },
    scene: {
      canvas: { addEventListener() {}, removeEventListener() {} },
      globe: { ellipsoid: Cesium.Ellipsoid.WGS84 },
      postRender: new Cesium.Event(),
      pick: () => undefined,
    },
    trackedEntityChanged: new Cesium.Event(),
    entities: {},
  };
  const records = Array.from({ length: 50 }, (_, i) =>
    node(100 + i, 30.265 + i * 0.0002),
  ).map(normalizeAlprNode);
  let fetches = 0;
  let pending = null;
  const answers = [
    { records, stale: false, saturated: false },
    // One tile failed (502, no Retry-After): partial, no wait.
    { records: [], stale: false, saturated: true, partial: true },
  ];
  const source = {
    label: 'Test',
    fetch: () => {
      const a = answers[fetches++];
      return a ? Promise.resolve(a) : new Promise((r) => (pending = r));
    },
    coverage: async () => {
      throw new Error('coverage down');
    },
    detailZoom: () => null,
    destroy() {},
  };
  const layer = createApplicationAlpr({ surface: defaultSurface, source });
  const ports = fakeScenePorts(viewer);
  bindFakeCesiumCamera(viewer, ports);
  layer.init(viewer);
  layer.enable();
  t.after(() => {
    layer.destroy(viewer);
    Date.now = originals.now;
    for (const name of ['window', 'document', 'fetch']) {
      if (originals[name] === undefined) delete globalThis[name];
      else globalThis[name] = originals[name];
    }
    lastLoadedCounts.clear();
  });
  const record = () =>
    recordLoadedCounts(
      [{ id: 'alpr-cameras', enabled: true, stats: layer.getStats() }],
      () => true,
    );

  await layer.update();
  record();
  assert.equal(lastLoadedCounts.get('alpr-cameras')?.count, 50);

  now += 1000;
  box = { south: 31.26, west: -96.75, north: 31.28, east: -96.73 };
  await layer.update();
  record();
  assert.equal(layer.getStats().partial, true);
  assert.equal(
    lastLoadedCounts.get('alpr-cameras')?.count,
    50,
    'partial empty keeps',
  );

  layer.disable();
  now += 1000;
  layer.enable();
  const u = layer.update();
  // The re-enabled read is in flight, held until `pending` answers it.
  await until(() => pending);
  const s = layer.getStats();
  console.log('re-enabled', {
    fetches,
    count: s.count,
    status: s.status,
    partial: s.partial,
    loading: s.loading,
  });
  record();
  assert.equal(
    lastLoadedCounts.get('alpr-cameras')?.count,
    50,
    're-enable must not erase the count',
  );
  pending?.({ records: [], stale: false, saturated: false });
  await u;
});
