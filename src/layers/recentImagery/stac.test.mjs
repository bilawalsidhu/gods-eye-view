import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStacItem, searchStac } from './stac.js';

const COG =
  'https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/39/R/WH/2026/11/S2C_39RWH_20261129_0_L2A';

/** A trimmed Earth Search item for a Sentinel-2 L2A scene over Qatar. */
const item = (id = 'S2C_39RWH_20261129_0_L2A') => ({
  type: 'Feature',
  id,
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [50.99981122606755, 25.316724955958655],
        [50.99981272287181, 24.325105437739523],
        [52.08198215215077, 24.321249389775826],
        [52.09062776677172, 25.312690405949034],
        [50.99981122606755, 25.316724955958655],
      ],
    ],
  },
  bbox: [50.999811, 24.321249, 52.090628, 25.316725],
  properties: {
    datetime: '2026-11-29T07:22:45.521000Z',
    'eo:cloud_cover': 25.167385,
    'proj:epsg': 32639,
  },
  assets: {
    visual: { href: `${COG}/TCI.tif` },
    thumbnail: { href: `${COG}/preview.jpg` },
  },
});

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status });

const QATAR = { west: 51.3, south: 25.2, east: 51.6, north: 25.4 };

test('an Earth Search item becomes a granule', () => {
  const granule = parseStacItem(item(), 'S2');
  assert.equal(granule.id, 'S2C_39RWH_20261129_0_L2A');
  assert.equal(granule.product, 'S2');
  assert.equal(granule.timeStart, '2026-11-29T07:22:45.521000Z');
  assert.equal(granule.timeEnd, granule.timeStart);
  assert.equal(granule.epsg, 32639);
  assert.equal(granule.cloud, 25.167385);
  assert.ok(granule.assets.visual.endsWith('/TCI.tif'));
  assert.ok(granule.assets.thumbnail.endsWith('/preview.jpg'));
  assert.ok(granule.footprint.length >= 4);
  assert.deepEqual(
    granule.footprint[0],
    [50.99981122606755, 25.316724955958655],
  );
  assert.deepEqual(granule.bbox, [50.999811, 24.321249, 52.090628, 25.316725]);
});

test('proj:code is read when proj:epsg is absent, and cloud may be null', () => {
  const raw = item();
  delete raw.properties['proj:epsg'];
  delete raw.properties['eo:cloud_cover'];
  raw.properties['proj:code'] = 'EPSG:32639';
  const granule = parseStacItem(raw, 'S2');
  assert.equal(granule.epsg, 32639);
  assert.equal(granule.cloud, null);
});

test('an item without time, geometry or EPSG is dropped', () => {
  const noTime = item();
  delete noTime.properties.datetime;
  const noGeometry = item();
  noGeometry.geometry = null;
  const noEpsg = item();
  delete noEpsg.properties['proj:epsg'];
  for (const raw of [noTime, noGeometry, noEpsg, null, {}])
    assert.equal(parseStacItem(raw, 'S2'), null);
});

test('a dateline box is searched as two halves', async () => {
  const bodies = [];
  const fetchImpl = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return json({ features: [], links: [] });
  };
  await searchStac({
    product: 'S2',
    box: { west: 179.5, south: 10, east: -179.5, north: 11 },
    startIso: '2026-11-01T00:00:00Z',
    endIso: '2026-12-01T00:00:00Z',
    fetchImpl,
  });
  assert.equal(bodies.length, 2);
  for (const body of bodies) {
    assert.ok(body.bbox[0] <= body.bbox[2]);
    assert.deepEqual(body.collections, ['sentinel-2-l2a']);
    assert.equal(body.datetime, '2026-11-01T00:00:00Z/2026-12-01T00:00:00Z');
    assert.equal(body.limit, 100);
  }
});

test('paging follows next links up to the cap and reports truncation', async () => {
  const requests = [];
  let page = 0;
  const fetchImpl = async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    page += 1;
    const features = Array.from({ length: 100 }, (_, i) =>
      item(`S2_${page}_${i}`),
    );
    return json({
      features,
      links: [
        {
          rel: 'next',
          method: 'POST',
          href: 'https://earth-search.aws.element84.com/v1/search',
          body: { collections: ['sentinel-2-l2a'], next: `p${page}` },
        },
      ],
    });
  };
  const result = await searchStac({
    product: 'S2',
    box: QATAR,
    startIso: '2026-11-01T00:00:00Z',
    endIso: '2026-12-01T00:00:00Z',
    fetchImpl,
    maxItems: 200,
  });
  assert.equal(result.granules.length, 200);
  assert.equal(result.truncated, true);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.next, 'p1');
});

test('the last page without a next link is not truncated', async () => {
  const fetchImpl = async () => json({ features: [item()], links: [] });
  const result = await searchStac({
    product: 'S2',
    box: QATAR,
    startIso: 'a',
    endIso: 'b',
    fetchImpl,
  });
  assert.equal(result.granules.length, 1);
  assert.equal(result.truncated, false);
});

test('a failed or unparsable answer throws, and the signal reaches fetch', async () => {
  const controller = new AbortController();
  let seen;
  for (const make of [
    () => new Response('', { status: 503 }),
    () => new Response('{', { status: 200 }),
  ])
    await assert.rejects(
      searchStac({
        product: 'S2',
        box: QATAR,
        startIso: 'a',
        endIso: 'b',
        signal: controller.signal,
        fetchImpl: async (url, init) => {
          seen = init.signal;
          return make();
        },
      }),
    );
  assert.equal(seen, controller.signal);
});

test('a first half that fills the cap reports truncation without searching the second', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return json({
      features: Array.from({ length: 100 }, (_, i) => item(`S2_${i}`)),
      links: [],
    });
  };
  const result = await searchStac({
    product: 'S2',
    box: { west: 179.5, south: 10, east: -179.5, north: 11 },
    startIso: 'a',
    endIso: 'b',
    fetchImpl,
    maxItems: 100,
  });
  assert.equal(calls, 1);
  assert.equal(result.granules.length, 100);
  assert.equal(result.truncated, true);
});

test('every part of an antimeridian MultiPolygon is a footprint', () => {
  const raw = item();
  const east = [
    [179, 10],
    [180, 10],
    [180, 11],
    [179, 11],
    [179, 10],
  ];
  const west = [
    [-180, 10],
    [-179, 10],
    [-179, 11],
    [-180, 11],
    [-180, 10],
  ];
  raw.geometry = { type: 'MultiPolygon', coordinates: [[east], [west]] };
  const granule = parseStacItem(raw, 'S2');
  assert.deepEqual(granule.footprints, [east, west]);
  assert.deepEqual(granule.footprint, east);
});

test('a search asks only for the fields a granule reads, on every page', async () => {
  const bodies = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    return json({
      features: [item(`S2_${bodies.length}`)],
      links:
        bodies.length === 1
          ? [{ rel: 'next', method: 'POST', body: { ...body, next: 'p1' } }]
          : [],
    });
  };
  const result = await searchStac({
    product: 'S2',
    box: QATAR,
    startIso: 'a',
    endIso: 'b',
    fetchImpl,
  });
  assert.equal(result.granules.length, 2);
  for (const body of bodies) {
    assert.deepEqual(body.fields.include, [
      'id',
      'geometry',
      'bbox',
      'properties.datetime',
      'properties.eo:cloud_cover',
      'properties.proj:epsg',
      'properties.proj:code',
      'assets.visual.href',
      'assets.thumbnail.href',
    ]);
    // Earth Search keeps every asset an include names none of, so the
    // others are excluded by name.
    assert.ok(body.fields.exclude.includes('links'));
    assert.ok(body.fields.exclude.includes('assets.visual-jp2'));
    assert.ok(body.fields.exclude.includes('assets.red'));
    assert.ok(
      !body.fields.exclude.some((f) => /^assets\.(visual|thumbnail)$/.test(f)),
    );
  }
});

test('paging stops after 10 pages and reports truncation', async () => {
  let calls = 0;
  // A server that always has a next page and never fills the cap.
  const fetchImpl = async () => {
    calls += 1;
    return json({
      features: [item(`S2_${calls}`)],
      links: [{ rel: 'next', body: { next: `p${calls}` }, merge: true }],
    });
  };
  const result = await searchStac({
    product: 'S2',
    box: QATAR,
    startIso: 'a',
    endIso: 'b',
    fetchImpl,
  });
  assert.equal(calls, 10);
  assert.equal(result.granules.length, 10);
  assert.equal(result.truncated, true);
});
