import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalGeoJsonLayer as createLayer } from './localGeojsonCore.js';
import { localGeoJsonServices } from '../app/localGeojsonServices.js';
import { bindFakeGroundRenderer } from '../testSupport/fakeGroundRenderer.mjs';

/**
 * A pan at 8 km over a 30 x 30 grid of halls, 16 ms frames, while ground
 * sampling runs. Returns when (ms into the pan) the fill set was rebuilt:
 * each `set` on it. With `buildMs`, the renderer's sets say when they are
 * drawn, and a rebuild is drawn that long after it starts.
 */
async function panRebuilds(t, { buildMs = null } = {}) {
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
  if (buildMs !== null) fake.capabilities.add('setDrawn');
  const host = { setVisible() {}, setEntries() {}, clearSource() {} };
  const layer = createLayer(
    {
      id: 'local-datacenters',
      url: '/x.geojsonl',
      name: 'DC',
      color: '#0ff',
      footprintMinPx: 6,
      overlayHost: host,
      projectToWindow: () => ({ x: 700, y: 450 }),
      inputFor: () => ({
        onClick: () => () => {},
        suspendCamera: () => () => {},
      }),
    },
    { ...localGeoJsonServices, overlayHost: host },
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
  // Descend to 8 km at the grid's SW corner and pan north-east.
  let lon = lon0 + 0.02,
    lat = lat0 + 0.02;
  fake.setEye(lon, lat, 8_000);
  fake.moveEnd.raise();
  nowMs += 500;
  const fills = () => fake.set('fills');
  let replaced = fills().replaced;
  /** When the rebuild under way is drawn, or null. */
  let drawnAtMs = null;
  const rebuilds = [];
  for (let f = 0; f < 120; f++) {
    const ms = f * 16;
    if (drawnAtMs !== null && ms >= drawnAtMs) {
      drawnAtMs = null;
      fake.draw.drawn(fills().spec.id);
    }
    fake.preRender.raise();
    const now = fills().replaced;
    assert.ok(
      now - replaced <= 1,
      `frame ${f} rebuilt the set ${now - replaced} times`,
    );
    if (now > replaced) {
      rebuilds.push(ms);
      if (buildMs !== null) drawnAtMs = ms + buildMs;
    }
    replaced = now;
    lon += 0.0015;
    lat += 0.0015; // ~170 m a frame
    fake.setEye(lon, lat, 8_000);
    nowMs += 16;
  }
  return rebuilds;
}

const gaps = (rebuilds) => rebuilds.slice(1).map((ms, i) => ms - rebuilds[i]);

test('the footprint set is rebuilt at most once per 450 ms while ground sampling continues', async (t) => {
  const rebuilds = await panRebuilds(t);
  assert.ok(
    rebuilds.length >= 3,
    `continued panning rebuilds the set: ${rebuilds}`,
  );
  assert.ok(
    gaps(rebuilds).every((gap) => gap >= 450),
    `rebuilds closer than 450 ms: ${gaps(rebuilds)}`,
  );
});

test('a rebuild slower than 450 ms is drawn before the next one starts', async (t) => {
  const rebuilds = await panRebuilds(t, { buildMs: 700 });
  assert.ok(
    rebuilds.length >= 2,
    `continued panning rebuilds the set: ${rebuilds}`,
  );
  assert.ok(
    gaps(rebuilds).every((gap) => gap >= 700),
    `a rebuild replaced one still building: ${gaps(rebuilds)}`,
  );
});
