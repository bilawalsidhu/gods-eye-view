import assert from 'node:assert/strict';
import test from 'node:test';
import { createImageryService } from './services.js';

// Qatar: about 30 × 22 km, inside the 200 km limit of the 10 m product.
const SMALL = { west: 51.3, south: 25.2, east: 51.6, north: 25.4 };
// About 300 km a side: over the limit.
const LARGE = { west: 10, south: 10, east: 13, north: 12.7 };

const feature = (id, datetime, cloud) => ({
  type: 'Feature',
  id,
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [50.9, 25.5],
        [50.9, 24.3],
        [52.1, 24.3],
        [52.1, 25.5],
        [50.9, 25.5],
      ],
    ],
  },
  bbox: [50.9, 24.3, 52.1, 25.5],
  properties: { datetime, 'eo:cloud_cover': cloud, 'proj:epsg': 32639 },
  assets: { visual: { href: `https://example.test/${id}.tif` } },
});

/** CMR answers with no granules; Earth Search with `stac(url, init)`. */
function splitFetch(stac) {
  const requests = [];
  const fetchImpl = async (url, init = {}) => {
    requests.push({ url: String(url), init });
    if (String(url).startsWith('https://cmr.earthdata.nasa.gov/'))
      return new Response(JSON.stringify({ hits: 0, items: [] }));
    return stac(url, init);
  };
  const stacRequests = () =>
    requests.filter(({ url }) => url.includes('earth-search'));
  return { fetchImpl, stacRequests };
}

test('within 200 km the newest Sentinel-2 day is named beside the HLS ranking', async () => {
  const { fetchImpl, stacRequests } = splitFetch(
    async () =>
      new Response(
        JSON.stringify({
          features: [
            feature('S2C_39RWH_20261129_0_L2A', '2026-11-29T07:22:45Z', 12.4),
            feature('S2C_39RWJ_20261129_0_L2A', '2026-11-29T07:22:50Z', 3),
            feature('S2B_39RWH_20261124_0_L2A', '2026-11-24T07:22:45Z', 0),
          ],
          links: [],
        }),
      ),
  );
  const service = createImageryService({ fetchImpl });
  const latest = await service.latest({ box: SMALL });
  assert.deepEqual(latest.tenMetre, {
    day: '2026-11-29',
    cloud: { min: 3, max: 12.4 },
  });
  // The picture is still ranked over HLS and VIIRS only.
  assert.notEqual(latest.candidate?.product, 'S2');
  assert.deepEqual(latest.errors, []);
  const [{ init }] = stacRequests();
  const body = JSON.parse(init.body);
  assert.deepEqual(body.collections, ['sentinel-2-l2a']);
  assert.deepEqual(body.bbox, [51.3, 25.2, 51.6, 25.4]);
});

test('over 200 km no Sentinel-2 search is made', async () => {
  const { fetchImpl, stacRequests } = splitFetch(() => {
    throw new Error('STAC must not be called');
  });
  const latest = await createImageryService({ fetchImpl }).latest({
    box: LARGE,
  });
  assert.equal(latest.tenMetre, undefined);
  assert.equal(stacRequests().length, 0);
});

test('a failed or slow Sentinel-2 search leaves the 10 m line out silently', async () => {
  const failing = splitFetch(async () => new Response('', { status: 503 }));
  const failed = await createImageryService({
    fetchImpl: failing.fetchImpl,
  }).latest({ box: SMALL });
  assert.equal(failed.tenMetre, undefined);
  assert.deepEqual(failed.errors, []);

  let aborted = false;
  const hanging = splitFetch(
    (url, { signal }) =>
      new Promise((resolve, reject) =>
        signal.addEventListener('abort', () => {
          aborted = true;
          reject(signal.reason);
        }),
      ),
  );
  const slow = await createImageryService({
    fetchImpl: hanging.fetchImpl,
    tenMetreTimeoutMs: 20,
  }).latest({ box: SMALL });
  assert.equal(slow.tenMetre, undefined);
  assert.equal(aborted, true, 'the slow search is cancelled');
});

test('no Sentinel-2 day in the window names none', async () => {
  const { fetchImpl } = splitFetch(
    async () => new Response(JSON.stringify({ features: [], links: [] })),
  );
  const latest = await createImageryService({ fetchImpl }).latest({
    box: SMALL,
  });
  assert.equal(latest.tenMetre, undefined);
});
