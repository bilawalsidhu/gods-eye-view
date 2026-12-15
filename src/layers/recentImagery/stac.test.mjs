import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStacItem, searchStac } from './stac.js';

const COG =
  'https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/39/R/WH/2026/11';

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
    visual: {
      'proj:transform': [10, 0, 300000, 0, -10, 5900040],
      'proj:shape': [10980, 10980],
      href: `${COG}/${id}/TCI.tif`,
    },
    thumbnail: { href: `${COG}/${id}/preview.jpg` },
  },
});

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status });

const collect = () => ({ granules: [], cutoffs: [], open: null });
const QATAR = { west: 51.3, south: 25.2, east: 51.6, north: 25.4 };
const SEARCH = 'https://earth-search.aws.element84.com/v1/search';

/** A GET search URL's query, shaped like the JSON body of a POST search. */
function queryOf(url) {
  const params = new URL(url).searchParams;
  const fields = params.get('fields')?.split(',') ?? [];
  return {
    collections: params.get('collections')?.split(','),
    bbox: params.get('bbox')?.split(',').map(Number),
    datetime: params.get('datetime'),
    limit: Number(params.get('limit')),
    sortby: params.get('sortby'),
    fields: {
      include: fields.filter((f) => !f.startsWith('-')),
      exclude: fields.filter((f) => f.startsWith('-')).map((f) => f.slice(1)),
    },
    ...Object.fromEntries(
      ['next', 'token']
        .filter((key) => params.has(key))
        .map((key) => [key, params.get(key)]),
    ),
  };
}

/** A next link as Earth Search sends it for a GET search. */
const nextLink = (cursor, extra = '') => ({
  rel: 'next',
  method: 'GET',
  href: `${SEARCH}?collections=sentinel-2-l2a${extra}&next=${cursor}`,
});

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
  assert.deepEqual(granule.grid, {
    transform: [10, 0, 300000, 0, -10, 5900040],
    shape: [10980, 10980],
  });
});

/** The item with its reflectance bands, as Earth Search lists them since 2022. */
function withBands(raw = item()) {
  raw.properties['earthsearch:boa_offset_applied'] = true;
  for (const [name, file] of [
    ['red', 'B04'],
    ['green', 'B03'],
    ['blue', 'B02'],
  ])
    raw.assets[name] = { href: `${COG}/${raw.id}/${file}.tif` };
  return raw;
}

test('the reflectance bands are kept when their offset is already removed', () => {
  const { assets } = parseStacItem(withBands(), 'S2');
  assert.ok(assets.red.endsWith('/B04.tif'));
  assert.ok(assets.green.endsWith('/B03.tif'));
  assert.ok(assets.blue.endsWith('/B02.tif'));
});

test('an extra band a preset reads is kept on its own, with the offset removed', () => {
  const raw = withBands();
  raw.assets.swir16 = { href: `${COG}/${raw.id}/B11.tif` };
  raw.assets.nir08 = { href: 'https://elsewhere.example/B8A.tif' };
  const { assets } = parseStacItem(raw, 'S2');
  assert.ok(assets.swir16.endsWith('/B11.tif'));
  assert.equal(assets.nir08, undefined, 'another origin is dropped');
  assert.ok(assets.red, 'true colour bands stay');
  raw.properties['earthsearch:boa_offset_applied'] = false;
  assert.equal(parseStacItem(raw, 'S2').assets.swir16, undefined);
});

test('the bands are dropped when the offset flag is not true', () => {
  for (const flag of [false, undefined, 'true']) {
    const raw = withBands();
    raw.properties['earthsearch:boa_offset_applied'] = flag;
    const { assets } = parseStacItem(raw, 'S2');
    assert.deepEqual(Object.keys(assets).sort(), ['thumbnail', 'visual']);
  }
});

test('one unusable band drops all three, and the TCI stays', () => {
  const raw = withBands();
  raw.assets.green.href = 'https://elsewhere.example/B03.tif';
  const granule = parseStacItem(raw, 'S2');
  assert.deepEqual(Object.keys(granule.assets).sort(), ['thumbnail', 'visual']);
  const missing = withBands();
  delete missing.assets.blue;
  assert.equal(parseStacItem(missing, 'S2').assets.red, undefined);
});

test('the cloud-mask file is kept under the visual checks', () => {
  const raw = item('S2B_39RWH_20261129_0_L2A');
  raw.assets.scl = { href: `${COG}/${raw.id}/SCL.tif` };
  assert.ok(parseStacItem(raw, 'S2').assets.scl.endsWith('/SCL.tif'));
  const elsewhere = item('S2B_39RWH_20261129_0_L2A');
  elsewhere.assets.scl = { href: 'https://elsewhere.example/SCL.tif' };
  assert.equal(parseStacItem(elsewhere, 'S2').assets.scl, undefined);
  const otherFolder = item('S2B_39RWH_20261129_0_L2A');
  otherFolder.assets.scl = { href: `${COG}/S2A_OTHER/SCL.tif` };
  assert.equal(parseStacItem(otherFolder, 'S2').assets.scl, undefined);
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
  const fetchImpl = async (url) => {
    bodies.push(queryOf(url));
    return json({ features: [], links: [] });
  };
  await searchStac({
    collected: collect(),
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
  const fetchImpl = async (url) => {
    requests.push({ url, body: queryOf(url) });
    page += 1;
    const features = Array.from({ length: 100 }, (_, i) =>
      item(`S2_${page}_${i}`),
    );
    return json({ features, links: [nextLink(`p${page}`)] });
  };
  const collected = collect();
  await searchStac({
    collected,
    product: 'S2',
    box: QATAR,
    startIso: '2026-11-01T00:00:00Z',
    endIso: '2026-12-01T00:00:00Z',
    fetchImpl,
    maxItems: 200,
  });
  assert.equal(collected.granules.length, 200);
  assert.ok(collected.cutoffs.length > 0);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.next, 'p1');
});

test('the last page without a next link is not truncated', async () => {
  const fetchImpl = async () => json({ features: [item()], links: [] });
  const collected = collect();
  await searchStac({
    collected,
    product: 'S2',
    box: QATAR,
    startIso: '2026-11-01',
    endIso: '2026-12-01',
    fetchImpl,
  });
  assert.equal(collected.granules.length, 1);
  assert.deepEqual(collected.cutoffs, []);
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
        collected: collect(),
        product: 'S2',
        box: QATAR,
        startIso: '2026-11-01',
        endIso: '2026-12-01',
        signal: controller.signal,
        fetchImpl: async (url, init) => {
          seen = init.signal;
          return make();
        },
      }),
    );
  assert.equal(seen, controller.signal);
});

test('each dateline half has a share of the cap', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return json({
      features: Array.from({ length: 100 }, (_, i) => ({
        ...item('S2_' + calls + '_' + i),
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [179.8, 10],
              [-179.8, 10],
              [-179.8, 11],
              [179.8, 11],
            ],
          ],
        },
      })),
      links: [],
    });
  };
  const collected = collect();
  await searchStac({
    collected,
    product: 'S2',
    box: { west: 179.5, south: 10, east: -179.5, north: 11 },
    startIso: '2026-11-01',
    endIso: '2026-12-01',
    fetchImpl,
    maxItems: 100,
  });
  assert.equal(calls, 2);
  assert.equal(collected.granules.length, 100);
  assert.ok(collected.cutoffs.length > 0);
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
  const fetchImpl = async (url) => {
    bodies.push(queryOf(url));
    return json({
      features: [item(`S2_${bodies.length}`)],
      links: bodies.length === 1 ? [nextLink('p1')] : [],
    });
  };
  const collected = collect();
  await searchStac({
    collected,
    product: 'S2',
    box: QATAR,
    startIso: '2026-11-01',
    endIso: '2026-12-01',
    fetchImpl,
  });
  assert.equal(collected.granules.length, 2);
  for (const body of bodies) {
    assert.deepEqual(body.fields.include, [
      'id',
      'geometry',
      'collection',
      'properties.datetime',
      'properties.eo:cloud_cover',
      'properties.platform',
      'properties.proj:epsg',
      'properties.proj:code',
      'assets.visual.href',
      'assets.visual.proj:transform',
      'assets.visual.proj:shape',
      'assets.visual.proj:epsg',
      'assets.visual.proj:code',
      'assets.thumbnail.href',
      'properties.earthsearch:boa_offset_applied',
      'assets.red.href',
      'assets.green.href',
      'assets.blue.href',
      'assets.scl.href',
    ]);
    // Earth Search keeps every asset an include names none of, so the
    // others are excluded by name.
    assert.ok(body.fields.exclude.includes('links'));
    assert.ok(body.fields.exclude.includes('assets.visual-jp2'));
    assert.ok(body.fields.exclude.includes('assets.nir'));
    assert.ok(
      !body.fields.exclude.some((f) =>
        /^assets\.(visual|thumbnail|red|green|blue|scl)$/.test(f),
      ),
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
      links: [{ rel: 'next', href: `${SEARCH}?next=p${calls}` }],
    });
  };
  const collected = collect();
  await searchStac({
    collected,
    product: 'S2',
    box: QATAR,
    startIso: '2026-11-01',
    endIso: '2026-12-01',
    fetchImpl,
  });
  assert.equal(calls, 10);
  assert.equal(collected.granules.length, 10);
  assert.ok(collected.cutoffs.length > 0);
});

const QUERY = {
  product: 'S2',
  box: { west: 51.42, south: 25.22, east: 51.62, north: 25.38 },
  startIso: '2026-11-04T00:00:00Z',
  endIso: '2026-12-03T00:00:00Z',
};
const NEXT = nextLink('2026-11-04T07:22:32.305000Z');

test('a page holding every match ends the search after one request', async () => {
  let posts = 0;
  const fetchImpl = async () => {
    posts += 1;
    return posts === 1
      ? json({
          features: Array.from({ length: 12 }, (_, i) => item(`S2-${i}`)),
          numberMatched: 12,
          numberReturned: 12,
          context: { matched: 12, returned: 12, limit: 100 },
          links: [NEXT],
        })
      : json({ features: [], numberReturned: 0 });
  };
  const collected = collect();
  await searchStac({ ...QUERY, fetchImpl, collected });
  assert.equal(collected.granules.length, 12);
  assert.equal(posts, 1, 'no second request for an empty page');
});

test('a full page with outstanding matches still fetches the next page (control)', async () => {
  let posts = 0;
  const fetchImpl = async () => {
    posts += 1;
    return posts === 1
      ? json({
          features: Array.from({ length: 100 }, (_, i) => item(`S2-${i}`)),
          numberMatched: 101,
          context: { matched: 101, returned: 100, limit: 100 },
          links: [NEXT],
        })
      : json({ features: [item('S2-last')], numberMatched: 101 });
  };
  const collected = collect();
  await searchStac({ ...QUERY, fetchImpl, collected });
  assert.equal(posts, 2);
  assert.equal(collected.granules.length, 101);
});

test('pagination stays on the configured endpoint and preserves the query', async () => {
  for (const [href, count, method] of [
    ['https://example.invalid/search', 1],
    ['/v1/collections', 1],
    ['/v1/search', 1, 'POST'],
    ['/v1/search', 2],
  ]) {
    const calls = [];
    const collected = collect();
    await searchStac({
      collected,
      ...QUERY,
      fetchImpl: async (url) => {
        calls.push({ url, body: queryOf(url) });
        return calls.length === 1
          ? json({
              features: [item('a')],
              links: [
                {
                  rel: 'next',
                  ...(method && { method }),
                  href: `${href}?next=page-two&collections=other&bbox=0,0,1,1`,
                },
              ],
            })
          : json({ features: [] });
      },
    });
    assert.equal(calls.length, count);
    assert.equal(collected.cutoffs.length > 0, count === 1);
    if (count === 2) {
      assert.equal(
        new URL(calls[1].url).origin + new URL(calls[1].url).pathname,
        SEARCH,
      );
      assert.deepEqual(calls[1].body, { ...calls[0].body, next: 'page-two' });
    }
  }
});

test('a search is a GET with its query in the URL, so no CORS preflight is sent', async () => {
  const calls = [];
  await searchStac({
    collected: collect(),
    ...QUERY,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return json({ features: [item()], links: [] });
    },
  });
  assert.equal(calls.length, 1);
  const [{ url, init }] = calls;
  // A preflight is sent for any method but GET, HEAD and POST, and for a
  // POST with a JSON body or any header outside the CORS-safelisted ones.
  assert.equal(init.method ?? 'GET', 'GET');
  assert.equal(init.body, undefined);
  assert.equal(init.headers, undefined);
  assert.equal(init.redirect, 'error');
  const target = new URL(url);
  assert.equal(target.origin + target.pathname, SEARCH);
  const params = target.searchParams;
  assert.deepEqual([...new Set(params.keys())].sort(), [
    'bbox',
    'collections',
    'datetime',
    'fields',
    'limit',
    'sortby',
  ]);
  assert.equal(params.get('collections'), 'sentinel-2-l2a');
  assert.equal(params.get('bbox'), '51.42,25.22,51.62,25.38');
  assert.equal(
    params.get('datetime'),
    '2026-11-04T00:00:00Z/2026-12-03T00:00:00Z',
  );
  assert.equal(params.get('limit'), '100');
  assert.equal(params.get('sortby'), '-properties.datetime');
  const fields = params.get('fields').split(',');
  assert.ok(fields.includes('assets.visual.href'));
  assert.ok(fields.includes('-links'));
  assert.ok(fields.includes('-assets.visual-jp2'));
  assert.ok(url.length < 2048, `URL of ${url.length} characters`);
});

test('a search stops at its footprint vertex budget and reports a cutoff', async () => {
  const ring = Array.from({ length: 999 }, (_, i) => {
    const angle = (2 * Math.PI * i) / 999;
    return [51.45 + 0.5 * Math.cos(angle), 25.3 + 0.5 * Math.sin(angle)];
  });
  ring.push(ring[0]);
  const features = Array.from({ length: 120 }, (_, i) => {
    const raw = item('S2-v' + i);
    raw.geometry.coordinates = [ring];
    raw.properties.datetime =
      i < 60 ? '2026-11-29T07:22:45Z' : '2026-11-28T07:22:45Z';
    return raw;
  });
  let calls = 0;
  const collected = collect();
  await searchStac({
    ...QUERY,
    box: QATAR,
    collected,
    fetchImpl: async () => {
      calls++;
      return json({ features, links: [nextLink('p1')] });
    },
  });
  assert.equal(calls, 1);
  assert.equal(collected.granules.length, 100);
  assert.deepEqual(collected.cutoffs, ['2026-11-28']);
});

test('an asset href with credentials is refused', () => {
  const visual = item();
  visual.assets.visual.href = visual.assets.visual.href.replace(
    'https://',
    'https://user:secret@',
  );
  assert.equal(parseStacItem(visual, 'S2'), null);
  const preview = item();
  preview.assets.thumbnail.href = preview.assets.thumbnail.href.replace(
    'https://',
    'https://user:secret@',
  );
  assert.equal(parseStacItem(preview, 'S2').assets.thumbnail, undefined);
});

test('an asset binds only to the item named by its folder', () => {
  for (const id of ['2026', '39', 'sentinel-s2-l2a-cogs', 'TCI.tif'])
    assert.equal(parseStacItem({ ...item(), id }, 'S2'), null);
  assert.ok(parseStacItem(item(), 'S2'));
});

test('a granule keeps the satellite that took it, as Earth Search names it', () => {
  const raw = item();
  raw.properties.platform = 'sentinel-2c';
  assert.equal(parseStacItem(raw, 'S2').satellite, 'S2C');
  raw.properties.platform = 'sentinel-1a';
  assert.equal(parseStacItem(raw, 'S2').satellite, null);
  delete raw.properties.platform;
  assert.equal(parseStacItem(raw, 'S2').satellite, null);
});
