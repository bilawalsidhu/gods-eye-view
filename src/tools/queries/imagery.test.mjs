import assert from 'node:assert/strict';
import test from 'node:test';
import { composeCatalog, coreTools } from '../index.js';
import { viewFromParams } from '../../view/index.js';

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47]);
const imagery = (latest) => ({
  snapshots: [],
  boxes: [],
  async newestTenMetre() {
    return latest.tenMetre ?? null;
  },
  async latest({ box }) {
    this.boxes.push(box);
    return latest;
  },
  async getSnapshot(request) {
    this.snapshots.push(request);
    return { contentType: 'image/png', bytes: PNG };
  },
});
const austin = { bbox: [-97.9, 30.1, -97.5, 30.5] };

test('the most recent clear image is returned with its date and sensor', async () => {
  const service = imagery({
    candidate: {
      product: 'S30',
      day: '2026-09-28',
      cloud: { min: 2, max: 6 },
      coverage: 'full',
    },
    reason: 'clear',
    certain: true,
    errors: [],
  });
  const catalog = composeCatalog({
    tools: coreTools,
    services: { imagery: service },
  });
  const result = await catalog.call('get_recent_imagery', { area: austin });
  assert.equal(
    result.summary,
    'Most recent image of the requested box: Sentinel-2 (30 m), 2026-09-28, clear, 2–6% cloud.',
  );
  assert.deepEqual(result.images, [
    { mimeType: 'image/png', data: 'iVBORw==' },
  ]);
  assert.deepEqual(service.snapshots[0], {
    product: 'S30',
    day: '2026-09-28',
    box: { west: -97.9, south: 30.1, east: -97.5, north: 30.5 },
    width: 1024,
    height: 1024,
    signal: undefined,
  });
});

test('overview fallback, empty results and invalid areas are reported', async () => {
  const overview = composeCatalog({
    tools: coreTools,
    services: {
      imagery: imagery({
        candidate: { product: 'VIIRS', day: '2026-10-01', cloud: null },
        reason: 'overview',
        errors: [{ product: 'S30' }],
      }),
    },
  });
  const coarse = await overview.call('get_recent_imagery', { area: austin });
  assert.equal(
    coarse.summary,
    'Most recent image of the requested box: VIIRS daily overview (250 m), 2026-10-01, coarse overview.',
  );
  assert.deepEqual(coarse.data.search_errors, ['S30']);
  const none = composeCatalog({
    tools: coreTools,
    services: { imagery: imagery({ candidate: null, reason: null }) },
  });
  assert.equal(
    (await none.call('get_recent_imagery', { area: austin })).summary,
    'No recent satellite image covers the requested box.',
  );
  await assert.rejects(
    none.call('get_recent_imagery', { area: { bbox: [-120, 20, -60, 50] } }),
    /too large for imagery/,
  );
  await assert.rejects(
    none.call('get_recent_imagery', { area: { bbox: [170, 0, -170, 5] } }),
    /too large for imagery/,
  );
  const crossing = imagery({
    candidate: {
      product: 'S30',
      day: '2026-10-01',
      cloud: { min: 1, max: 2 },
      coverage: 'full',
    },
    reason: 'clear',
    errors: [],
  });
  const wrapped = composeCatalog({
    tools: coreTools,
    services: { imagery: crossing },
  });
  await assert.rejects(
    wrapped.call('get_recent_imagery', {
      area: { bbox: [179, 0, -179, 1] },
    }),
    /must not cross the antimeridian/,
  );
  assert.equal(crossing.snapshots.length, 0);
  assert.equal(crossing.boxes.length, 0);
  await assert.rejects(
    none.call('get_recent_imagery', { area: { bbox: [0, 85.5, 1, 86] } }),
    /±85° latitude/,
  );
});

test('get_recent_imagery names the newest S2 day and still returns the HLS picture', async () => {
  const service = imagery({
    candidate: {
      product: 'S30',
      day: '2026-09-28',
      cloud: { min: 2, max: 6 },
      coverage: 'full',
    },
    reason: 'clear',
    certain: true,
    errors: [],
    tenMetre: { day: '2026-09-30', cloud: { min: 1, max: 4.4 } },
  });
  const catalog = composeCatalog({
    tools: coreTools,
    services: { imagery: service },
  });
  const result = await catalog.call('get_recent_imagery', { area: austin });
  assert.equal(
    result.summary,
    'Most recent image of the requested box: Sentinel-2 (30 m), 2026-09-28, clear, 2–6% cloud. Newest 10 m Sentinel-2: 2026-09-30, 1–4% cloud.',
  );
  assert.equal(service.snapshots[0].product, 'S30');
  assert.deepEqual(result.images, [
    { mimeType: 'image/png', data: 'iVBORw==' },
  ]);
  assert.deepEqual(result.data.newest_10m, {
    sensor: 'Sentinel-2 L2A (10 m)',
    day: '2026-09-30',
    cloud_pct: { min: 1, max: 4.4 },
  });
  // Unknown cloud is said so; with no HLS picture the S2 day is still named.
  const none = composeCatalog({
    tools: coreTools,
    services: {
      imagery: imagery({
        candidate: null,
        reason: null,
        tenMetre: { day: '2026-09-30', cloud: null },
      }),
    },
  });
  assert.equal(
    (await none.call('get_recent_imagery', { area: austin })).summary,
    'No recent satellite image covers the requested box. Newest 10 m Sentinel-2: 2026-09-30, cloud cover unknown.',
  );
});

test('the snapshot starts before the 10 m lookup settles', async () => {
  let finish;
  const service = imagery({
    candidate: { product: 'S30', day: '2026-09-28' },
    reason: 'clear',
  });
  service.newestTenMetre = () => new Promise((r) => (finish = r));
  service.getSnapshot = async () => {
    finish({ day: '2026-09-27', cloud: null });
    return { contentType: 'image/png', bytes: PNG };
  };
  const catalog = composeCatalog({
    tools: coreTools,
    services: { imagery: service },
  });
  const result = await catalog.call('get_recent_imagery', { area: austin });
  assert.equal(result.data.newest_10m.day, '2026-09-27');
});

test("the answer's view opens Recent Imagery on the same area and day", async () => {
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      app: { baseUrl: 'http://localhost:4173/' },
      imagery: imagery({
        candidate: { product: 'S30', day: '2026-09-28', cloud: null },
        reason: 'clear',
        errors: [],
      }),
    },
  });
  const { data } = await catalog.call('get_recent_imagery', { area: austin });
  const shown = {
    west: -97.9,
    south: 30.1,
    east: -97.5,
    north: 30.5,
    days: ['S30:2026-09-28'],
  };
  assert.deepEqual(data.view.recent_imagery, shown);
  const linked = (url) =>
    viewFromParams(new URLSearchParams(new URL(url).hash.slice(1)))
      .recent_imagery;
  assert.deepEqual(linked(data.view.url), shown);
  const show = async (args) => {
    const { data: answer } = await catalog.call('show_in_gods_eye_view', {
      view: data.view,
      ...args,
    });
    assert.deepEqual(linked(answer.url), answer.view.recent_imagery);
    return answer.view.recent_imagery;
  };
  // Passed on, the view keeps them; another place or no layer leaves them.
  assert.deepEqual(await show({ style: 'noir' }), shown);
  assert.deepEqual(await show({ camera: { altitude_m: 90000 } }), shown);
  assert.equal(await show({ area: { lat: 1, lon: 2, radius_km: 5 } }), null);
  assert.equal(await show({ camera: { lat: 1, lon: 2 } }), null);
  assert.equal(await show({ layers: ['flights'] }), null);
});
