import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalGeoJsonLayer as createLayer } from './localGeojsonCore.js';
import { localGeoJsonServices } from '../app/localGeojsonServices.js';
import { bindFakeGroundRenderer } from '../testSupport/fakeGroundRenderer.mjs';

test('the footprint set is rebuilt at most once per 450 ms while ground sampling continues', async (t) => {
  let nowMs = 1_000_000;
  const original = performance.now;
  performance.now = () => nowMs;
  t.after(() => {
    performance.now = original;
  });
  const lon0 = -77.5,
    lat0 = 39.0,
    N = 30,
    step = 0.004;
  const lines = [];
  for (let i = 0; i < N * N; i++) {
    const lon = lon0 + (i % N) * step,
      lat = lat0 + Math.floor(i / N) * step;
    lines.push(
      JSON.stringify({
        type: 'Feature',
        id: `dc-${i}`,
        properties: { tags: {} },
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [lon, lat],
              [lon + 0.001, lat],
              [lon + 0.001, lat + 0.001],
              [lon, lat],
            ],
          ],
        },
      }),
    );
  }
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    text: async () => lines.join('\n'),
  });
  globalThis.window = { dispatchEvent() {} };
  const viewer = {};
  const fake = bindFakeGroundRenderer(viewer, {
    sampleHeight: true,
    surface: () => 100,
    eye: { lon: lon0, lat: lat0, height: 5_000_000 },
    canvas: { width: 1440, height: 900 },
  });
  const layer = createLayer(
    {
      id: 'local-datacenters',
      url: '/x.geojsonl',
      name: 'DC',
      color: '#0ff',
      footprintMaxHeightM: 30_000,
      overlayHost: { setVisible() {}, setEntries() {}, clearSource() {} },
      projectToWindow: () => ({ x: 700, y: 450 }),
      inputFor: () => ({
        onClick: () => () => {},
        suspendCamera: () => () => {},
      }),
    },
    {
      ...localGeoJsonServices,
      overlayHost: { setVisible() {}, setEntries() {}, clearSource() {} },
    },
  );
  try {
    await layer.enable(viewer);
  } finally {
    globalThis.fetch = originalFetch;
  }
  t.after(() => {
    layer.destroy(viewer);
    fake.unbind();
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  });
  fake.preRender.raise();
  // Descend to 8 km at the grid's SW corner and pan north-east, 16 ms frames.
  let lon = lon0 + 0.02,
    lat = lat0 + 0.02;
  fake.setEye(lon, lat, 8_000);
  fake.moveEnd.raise();
  nowMs += 500;
  const keys = () => [...fake.set('fills').items.keys()].sort().join(',');
  let last = keys();
  const changes = [];
  for (let f = 0; f < 60; f++) {
    fake.preRender.raise();
    const k = keys();
    if (k !== last)
      changes.push({ f, ms: f * 16, n: fake.set('fills').items.size });
    last = k;
    lon += 0.0015;
    lat += 0.0015; // ~170 m a frame
    fake.setEye(lon, lat, 8_000);
    nowMs += 16;
  }
  const within = changes.filter(
    (c, i) => i > 0 && c.ms - changes[i - 1].ms < 450,
  );
  assert.equal(within.length, 0, 'rebuilds closer than 450 ms');
  assert.ok(
    changes.length >= 2,
    'continued panning updates the set after the first plan',
  );
});
