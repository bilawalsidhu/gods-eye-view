import test from 'node:test';
import assert from 'node:assert/strict';
import { splitFetch, manualTimers, response, settle } from './testDoubles.mjs';
import { createRecentImagerySource, dataPresent } from './source.js';
import { gibsTemplate } from './model.js';
import { CMR_PAGE_SIZE } from './catalog.js';

test('imagery source routes catalog, thumbnails and tiles through supplied adapters', async () => {
  const controller = new AbortController();
  const query = {
    box: { west: 0, east: 1, south: 0, north: 1 },
    signal: controller.signal,
  };
  const candidate = { product: 'S30', day: '2026-10-01' };
  const calls = [];
  const fetchImpl = async (...args) => {
    calls.push(args);
    return String(args[0]).startsWith('https://cmr.earthdata.nasa.gov/')
      ? response({ json: { hits: 0, items: [] } })
      : new Response('image');
  };
  const source = createRecentImagerySource({
    fetchImpl,
    thumbnailUrl: ({ product, day, width }) =>
      `https://imagery.example/${product}/${day}/${width}`,
  });
  const found = await source.search({
    s2: false,
    ...query,
    now: '2026-10-01T12:00:00Z',
    days: 1,
  });
  assert.deepEqual(found.errors, []);
  assert.equal(calls.length, 2, 'one CMR search per HLS product');
  calls.length = 0;
  assert.equal(
    await (
      await source.getThumbnail(candidate, query.box, {
        signal: controller.signal,
      })
    ).text(),
    'image',
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'https://imagery.example/S30/2026-10-01/256');
  // The fetch gets a private signal chained to the caller's.
  const halfSignal = calls[0][1].signal;
  assert.notEqual(halfSignal, controller.signal);
  assert.equal(halfSignal.aborted, false);
  controller.abort();
  assert.equal(halfSignal.aborted, true);
  assert.equal(
    source.getTileTemplate(candidate.product, candidate.day),
    gibsTemplate('S30', '2026-10-01'),
  );
  assert.equal(source.credit, 'NASA GIBS');
});

test('cancelled thumbnail acquisition does not return stale responses or retry', async () => {
  const controller = new AbortController();
  const box = { west: 0, south: 0, east: 1, north: 1 };
  let calls = 0;
  const source = createRecentImagerySource({
    thumbnailUrl: () => 'https://imagery.example/thumbnail',
    fetchImpl: async () => {
      calls++;
      controller.abort();
      return new Response('image');
    },
  });
  await assert.rejects(
    source.getThumbnail({}, box, { signal: controller.signal }),
    { name: 'AbortError' },
  );
  await assert.rejects(
    source.getThumbnail({}, box, { signal: controller.signal }),
    { name: 'AbortError' },
  );
  assert.equal(calls, 1);
});

test('a dateline thumbnail is requested as two non-crossing halves, never as a crossing BBOX', async () => {
  const requested = [];
  const source = createRecentImagerySource({
    thumbnailUrl: ({ box }) => {
      requested.push(box);
      return 'https://imagery.example/thumbnail';
    },
    fetchImpl: async () => new Response('image'),
  });
  const candidate = { product: 'S30', day: '2026-10-01' };
  await source.getThumbnail(candidate, {
    west: 179.9,
    south: 0,
    east: -179,
    north: 1,
  });
  assert.deepEqual(requested, [
    { west: -180, south: 0, east: -179, north: 1 },
    { west: 179.9, south: 0, east: 180, north: 1 },
  ]);
  requested.length = 0;
  await source.getThumbnail(candidate, {
    west: 179,
    south: 0,
    east: -179.9,
    north: 1,
  });
  assert.deepEqual(requested[0], { west: 179, south: 0, east: 180, north: 1 });
  assert.equal(requested.length, 2);
  assert.ok(requested.every((box) => box.west <= box.east));
});

const NARROW_WEST = { west: 179.9, south: 0, east: -179, north: 1 };
// VIIRS is a JPEG without alpha. S30 (candidate) is a PNG.
const JPEG_CANDIDATE = { product: 'VIIRS', day: '2026-10-01' };
const WIDE_BOX = { west: -180, south: 0, east: -179, north: 1 };
const NARROW_BOX = { west: 179.9, south: 0, east: 180, north: 1 };

const dated = (present, body = 'image') =>
  new Response(body, { headers: { 'Data-Present': present } });
function halvesSource(answers, options = {}) {
  const requested = [];
  const source = createRecentImagerySource({
    ...options,
    thumbnailUrl: ({ box }) =>
      `https://imagery.example/${box.west}/${box.east}`,
    fetchImpl: async (url) => {
      requested.push(url);
      const answer = answers[url.split('imagery.example/')[1]];
      if (answer instanceof Error) throw answer;
      return answer.clone ? answer : answer();
    },
  });
  return { source, requested };
}
const candidate = { product: 'S30', day: '2026-10-01' };

test('a crossing box probes both halves and is present when only the narrow half has data', async () => {
  const { source, requested } = halvesSource({
    '-180/-179': dated('false'),
    '179.9/180': dated('true', 'narrow'),
  });
  const response = await source.getThumbnail(candidate, NARROW_WEST);
  assert.equal(requested.length, 2);
  assert.equal(response.headers.get('Data-Present'), 'true');
  assert.equal(await response.text(), 'narrow');
  assert.deepEqual(response.presentBoxes, [NARROW_BOX]);
  assert.deepEqual(response.emptyBoxes, [WIDE_BOX]);
});

test('a crossing box with data only on the wider half is present and shows the wider side', async () => {
  const { source } = halvesSource({
    '-180/-179': dated('true', 'wide'),
    '179.9/180': dated('false'),
  });
  const response = await source.getThumbnail(candidate, NARROW_WEST);
  assert.equal(await response.text(), 'wide');
});

test('a crossing box is empty only when both halves are confirmed empty', async () => {
  const { source } = halvesSource({
    '-180/-179': dated('false'),
    '179.9/180': dated('false'),
  });
  const response = await source.getThumbnail(candidate, NARROW_WEST);
  assert.equal(response.headers.get('Data-Present'), 'false');
  assert.deepEqual(response.presentBoxes, []);
  assert.deepEqual(response.emptyBoxes, [WIDE_BOX, NARROW_BOX]);
});

test('a crossing box is not called empty when the other half failed', async () => {
  const { source } = halvesSource({
    '-180/-179': dated('false'),
    '179.9/180': () => new Response('x', { status: 503 }),
  });
  const response = await source.getThumbnail(candidate, NARROW_WEST);
  assert.equal(response.ok, false);
});

test('a crossing box with both halves present shows the wider half and keeps both presentBoxes', async () => {
  const { source } = halvesSource({
    '-180/-179': dated('true', 'wide'),
    '179.9/180': dated('true', 'narrow'),
  });
  const response = await source.getThumbnail(candidate, NARROW_WEST);
  assert.equal(await response.text(), 'wide');
  assert.deepEqual(response.presentBoxes, [WIDE_BOX, NARROW_BOX]);
});

test('a rejected half does not hide data on the other half, and never reads as empty', async () => {
  const { source } = halvesSource({
    '-180/-179': new Error('network'),
    '179.9/180': dated('true', 'narrow'),
  });
  const response = await source.getThumbnail(candidate, NARROW_WEST);
  assert.equal(await response.text(), 'narrow');
  const failing = halvesSource({
    '-180/-179': new Error('network'),
    '179.9/180': dated('false'),
  });
  await assert.rejects(
    failing.source.getThumbnail(candidate, NARROW_WEST),
    /network/,
  );
});

for (const [label, answer] of [
  ['rejected', new Error('network')],
  ['answered without a presence', () => dated('unknown', 'maybe')],
]) {
  for (const product of [JPEG_CANDIDATE, candidate]) {
    test(`a ${product.product} half that ${label} is neither present nor empty`, async () => {
      const { source } = halvesSource(
        { '-180/-179': answer, '179.9/180': () => dated('true', 'narrow') },
        { halfDeadlineMs: 20 },
      );
      const response = await source.getThumbnail(product, NARROW_WEST);
      assert.equal(response.headers.get('Data-Present'), 'true');
      assert.deepEqual(response.presentBoxes, [NARROW_BOX]);
      assert.deepEqual(response.emptyBoxes, []);
    });
  }
}

test('synchronous abort inside an abort-ignoring fetch settles immediately', async () => {
  // The half deadlines never run out, so only the abort can settle it.
  const timers = manualTimers();
  const controller = new AbortController();
  const source = createRecentImagerySource({
    thumbnailUrl: () => 'https://example.invalid/',
    halfDeadlineMs: 10000,
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
    fetchImpl: () => {
      controller.abort();
      return new Promise(() => {});
    },
  });
  // Settled before the next turn of the event loop: no clock involved.
  const outcome = await Promise.race([
    source
      .getThumbnail(JPEG_CANDIDATE, NARROW_WEST, { signal: controller.signal })
      .then(
        () => 'resolved',
        (error) => error.name,
      ),
    new Promise((resolve) => setImmediate(() => resolve('stalled'))),
  ]);
  assert.equal(outcome, 'AbortError');
});

test("the caller's cancellation rejects at once and stops every half", async () => {
  const aborted = [];
  const source = createRecentImagerySource({
    thumbnailUrl: ({ box }) => String(box.west),
    fetchImpl: (url, { signal }) => {
      signal.addEventListener('abort', () => aborted.push(url), { once: true });
      return new Promise(() => {});
    },
  });
  const controller = new AbortController();
  const result = source.getThumbnail(JPEG_CANDIDATE, NARROW_WEST, {
    signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(result, { name: 'AbortError' });
  assert.deepEqual(aborted, ['-180', '179.9']);
});

test('a successful probe leaves no deadline timer behind', async () => {
  const timers = manualTimers();
  const { source } = halvesSource(
    { '-180/-179': dated('true'), '179.9/180': dated('false') },
    timers,
  );
  await source.getThumbnail(JPEG_CANDIDATE, NARROW_WEST);
  assert.equal(timers.armed(), 0);
  assert.equal(timers.cleared.length, 2);
});

const STAC_BOX = { west: 51.3, south: 25.2, east: 51.6, north: 25.4 };

function cmrDay(url) {
  const items = String(url).includes('C2021957295')
    ? [
        {
          meta: { 'concept-id': 'scene' },
          umm: {
            TemporalExtent: {
              RangeDateTime: { BeginningDateTime: '2026-11-30T12:00:00Z' },
            },
          },
        },
      ]
    : [];
  return { hits: items.length, items };
}

test('a failing STAC search leaves HLS listed with its own error', async () => {
  const answers = [
    () => new Response('', { status: 503 }),
    () => new Response('', { status: 429 }),
    () => new Response('{', { status: 200 }),
    () =>
      new Response(JSON.stringify({ features: [], links: [] }), {
        status: 200,
      }),
  ];
  for (const [index, answer] of answers.entries()) {
    const { fetchImpl } = splitFetch(answer, cmrDay);
    const source = createRecentImagerySource({
      fetchImpl,
      stacFetchImpl: fetchImpl,
    });
    const result = await source.search({
      box: STAC_BOX,
      days: 3,
      now: '2026-12-01T12:00:00Z',
    });
    assert.ok(
      result.candidates.some((c) => c.product === 'VIIRS'),
      'VIIRS candidates are still listed',
    );
    assert.ok(result.candidates.some((c) => c.key === 'S30:2026-11-30'));
    if (index < 3)
      assert.equal(
        result.errors.filter((e) => e.product === 'S2').length,
        1,
        `run ${index} reports the S2 error`,
      );
    else assert.deepEqual(result.errors, []);
  }
});

test('S2 granules become candidates with coverage', async () => {
  const feature = {
    type: 'Feature',
    id: 'S2C_39RWH_20261129_0_L2A',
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
    properties: {
      datetime: '2026-11-29T07:22:45Z',
      'eo:cloud_cover': 10,
      'proj:epsg': 32639,
    },
    assets: {
      visual: {
        href: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/39/R/WH/2026/11/S2C_39RWH_20261129_0_L2A/TCI.tif',
      },
    },
  };
  const { fetchImpl } = splitFetch(
    () => new Response(JSON.stringify({ features: [feature], links: [] })),
  );
  const result = await createRecentImagerySource({
    fetchImpl,
    stacFetchImpl: fetchImpl,
  }).search({
    box: STAC_BOX,
    days: 5,
    now: '2026-12-01T12:00:00Z',
  });
  const s2 = result.candidates.filter((c) => c.product === 'S2');
  assert.equal(s2.length, 1);
  assert.equal(s2[0].day, '2026-11-29');
  assert.equal(s2[0].coverage, 'full');
});

test('search passes maxRecords to the NASA catalogs, so one page per collection is read', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    return new Response(
      JSON.stringify({
        hits: 10 * CMR_PAGE_SIZE,
        items: Array(CMR_PAGE_SIZE).fill({}),
      }),
      { headers: { 'CMR-Search-After': 'next' } },
    );
  };
  const source = createRecentImagerySource({ fetchImpl });
  const query = {
    box: { west: 0, east: 1, south: 0, north: 1 },
    now: '2026-10-01T12:00:00Z',
    days: 1,
    s2: false,
  };
  const found = await source.search({ ...query, maxRecords: CMR_PAGE_SIZE });
  assert.equal(urls.length, 2, 'one CMR page per HLS collection');
  assert.equal(found.truncated, true);
  urls.length = 0;
  await source.search({ ...query, maxRecords: 2 * CMR_PAGE_SIZE });
  assert.equal(
    urls.length,
    4,
    'the cap, not a fixed page count, ends the walk',
  );
});

test('over 200 km no STAC request is made', async () => {
  const { fetchImpl, stacRequests } = splitFetch(() => {
    throw new Error('STAC must not be called');
  });
  const result = await createRecentImagerySource({
    fetchImpl,
    stacFetchImpl: fetchImpl,
  }).search({
    box: { west: 10, south: 10, east: 13, north: 12 },
    days: 3,
    now: '2026-12-01T12:00:00Z',
  });
  assert.ok(stacRequests().length === 0);
  assert.ok(!result.candidates.some((c) => c.product === 'S2'));
  assert.deepEqual(result.errors, []);
});

const s2Candidate = (box, rings) => ({
  product: 'S2',
  day: '2026-11-29',
  granules: rings.map((ring, i) => ({
    id: `scene-${i}`,
    product: 'S2',
    timeStart: '2026-11-29T07:22:45Z',
    footprints: [ring],
    bbox: [10, 20, 12, 22],
    assets: { thumbnail: `https://example.test/${i}.jpg` },
  })),
});
const square = (w, s, e, n) => [
  [w, s],
  [e, s],
  [e, n],
  [w, n],
  [w, s],
];

function fakeCog(answer) {
  const calls = [];
  return {
    calls,
    thumbnail: async (req, signal) => {
      calls.push({ req, signal });
      return answer;
    },
  };
}

test("an S2 thumbnail comes from the scenes' previews", async () => {
  const box = { west: 10, south: 20, east: 10.5, north: 20.5 };
  const bytes = new Uint8Array([137, 80, 78, 71]).buffer;
  const cog = fakeCog({ bytes, drawn: true });
  const controller = new AbortController();
  const candidate = s2Candidate(box, [square(9, 19, 13, 23)]);
  const answer = await createRecentImagerySource({ cog }).getThumbnail(
    candidate,
    box,
    { size: 128, signal: controller.signal },
  );
  assert.equal(cog.calls.length, 1);
  assert.deepEqual(cog.calls[0].req, {
    box,
    scenes: candidate.granules,
    size: 128,
  });
  assert.equal(cog.calls[0].signal, controller.signal);
  assert.equal(answer.ok, true);
  assert.equal(dataPresent(answer), 'true');
  assert.deepEqual(
    new Uint8Array(await (await answer.blob()).arrayBuffer()),
    new Uint8Array(bytes),
  );
});

test('S2 presence halves follow the footprints', async () => {
  const box = { west: 179, south: -18, east: -177, north: -17 };
  // The scene covers only the western half (179..180).
  const candidate = s2Candidate(box, [square(178, -19, 180, -16)]);
  const cog = fakeCog({ bytes: new ArrayBuffer(4), drawn: true });
  const answer = await createRecentImagerySource({ cog }).getThumbnail(
    candidate,
    box,
  );
  assert.deepEqual(answer.presentBoxes, [
    { west: 179, south: -18, east: 180, north: -17 },
  ]);
  assert.deepEqual(answer.emptyBoxes, [
    { west: -180, south: -18, east: -177, north: -17 },
  ]);
});

test('an S2 day no footprint reaches is empty and asks no worker', async () => {
  const box = { west: 10, south: 20, east: 10.5, north: 20.5 };
  const cog = fakeCog({ bytes: null, drawn: false });
  const answer = await createRecentImagerySource({ cog }).getThumbnail(
    s2Candidate(box, [square(30, 30, 31, 31)]),
    box,
  );
  assert.equal(dataPresent(answer), 'false');
  assert.equal(cog.calls.length, 0);
  assert.deepEqual(answer.presentBoxes, []);
});

test('a stalled S2 search ends at its 10 s deadline; HLS and VIIRS list as usual', async () => {
  const timers = manualTimers();
  let stacSignal = null;
  // Earth Search never answers and ignores the abort.
  const { fetchImpl } = splitFetch((url, init) => {
    stacSignal = init.signal;
    return new Promise(() => {});
  }, cmrDay);
  const source = createRecentImagerySource({
    fetchImpl,
    stacFetchImpl: fetchImpl,
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
  });
  const early = [];
  const pending = source.search({
    onEarly: (result) => early.push(result),
    box: STAC_BOX,
    days: 3,
    now: '2026-12-01T12:00:00Z',
  });
  await settle();
  assert.deepEqual(
    [...timers.pending.values()].map(({ ms }) => ms),
    [10_000],
  );
  assert.equal(early.length, 1);
  assert.ok(early[0].candidates.some((c) => c.product === 'VIIRS'));
  timers.flush();
  const result = await pending;
  assert.ok(result.candidates.some((c) => c.key === 'S30:2026-11-30'));
  assert.ok(result.candidates.some((c) => c.product === 'VIIRS'));
  assert.ok(!result.candidates.some((c) => c.product === 'S2'));
  assert.deepEqual(result.errors, [
    { product: 'S2', message: 'Sentinel-2 search timed out' },
  ]);
  assert.equal(result.truncated, false);
  assert.equal(stacSignal.aborted, true, 'the stalled request is cancelled');
});

test('an S2 search in time leaves no deadline timer behind', async () => {
  const timers = manualTimers();
  const { fetchImpl } = splitFetch(
    () => new Response(JSON.stringify({ features: [], links: [] })),
  );
  const source = createRecentImagerySource({
    fetchImpl,
    stacFetchImpl: fetchImpl,
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
  });
  const result = await source.search({
    box: STAC_BOX,
    days: 3,
    now: '2026-12-01T12:00:00Z',
  });
  assert.deepEqual(result.errors, []);
  assert.equal(timers.armed(), 0);
  assert.equal(timers.cleared.length, 1);
});

test('with the S2 chip off no STAC request is made', async () => {
  const { fetchImpl, stacRequests } = splitFetch(() => {
    throw new Error('STAC must not be called');
  });
  const result = await createRecentImagerySource({
    fetchImpl,
    stacFetchImpl: fetchImpl,
  }).search({
    box: STAC_BOX,
    days: 3,
    now: '2026-12-01T12:00:00Z',
    s2: false,
  });
  assert.ok(stacRequests().length === 0);
  assert.ok(result.candidates.some((c) => c.product === 'VIIRS'));
  assert.deepEqual(result.errors, []);
});

test('a truncated S2 search stops at 400 items, drops its oldest day and leaves the catalog untruncated', async () => {
  let pages = 0;
  // Every page is 100 scenes of one day, newest first, and has a next link.
  const { fetchImpl } = splitFetch(() => {
    pages += 1;
    const day = `2026-11-${String(30 - pages).padStart(2, '0')}`;
    const features = Array.from({ length: 100 }, (_, i) => ({
      type: 'Feature',
      id: `S2_${day}_${i}`,
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [51.3, 25.2],
            [51.6, 25.2],
            [51.6, 25.4],
            [51.3, 25.2],
          ],
        ],
      },
      properties: { datetime: `${day}T07:22:45Z`, 'proj:epsg': 32639 },
      assets: {
        visual: {
          href: `https://sentinel-cogs.s3.us-west-2.amazonaws.com/S2_${day}_${i}/TCI.tif`,
        },
      },
    }));
    return new Response(
      JSON.stringify({
        features,
        links: [
          {
            rel: 'next',
            href: `https://earth-search.aws.element84.com/v1/search?next=p${pages}`,
          },
        ],
      }),
    );
  });
  const result = await createRecentImagerySource({
    fetchImpl,
    stacFetchImpl: fetchImpl,
  }).search({
    box: STAC_BOX,
    days: 30,
    now: '2026-12-01T12:00:00Z',
  });
  assert.equal(pages, 4, 'the cap is 400 items');
  assert.equal(result.s2Cutoff, '2026-11-26');
  assert.deepEqual(
    result.candidates.filter((c) => c.product === 'S2').map((c) => c.day),
    ['2026-11-29', '2026-11-28', '2026-11-27'],
    'the oldest kept day may be cut, so it goes',
  );
  assert.equal(result.truncated, false, 'HLS is not truncated');
  assert.deepEqual(result.errors, []);
});

const DAYS = ['2026-11-28', '2026-11-26', '2026-11-24'];
const item = (id, day) => ({
  type: 'Feature',
  id,
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [50.99, 25.32],
        [50.99, 24.32],
        [52.09, 24.32],
        [52.09, 25.32],
        [50.99, 25.32],
      ],
    ],
  },
  bbox: [50.99, 24.32, 52.09, 25.32],
  properties: {
    datetime: `${day}T07:22:45Z`,
    'eo:cloud_cover': 5,
    'proj:epsg': 32639,
  },
  assets: {
    visual: {
      href: `https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/39/R/WH/2026/11/${id}/TCI.tif`,
    },
    thumbnail: {
      href: `https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/39/R/WH/2026/11/${id}/preview.jpg`,
    },
  },
});
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status });

for (const timeout of [false, true])
  test(
    'complete S2 days survive ' + (timeout ? 'a timeout' : 'a failed page two'),
    async () => {
      const timers = manualTimers();
      let stacCalls = 0;
      const fetchImpl = async (url) => {
        if (!String(url).includes('earth-search'))
          return json({ feed: { entry: [] } }); // CMR: nothing
        stacCalls += 1;
        if (stacCalls === 1)
          return json({
            // 40 + 40 scenes on the two newest days, then 20 of the third day.
            features: Array.from({ length: 100 }, (_, i) =>
              item(`S2-${i}`, DAYS[Math.min(2, Math.floor(i / 40))]),
            ),
            links: [
              {
                rel: 'next',
                href: 'https://earth-search.aws.element84.com/v1/search?next=cursor',
              },
            ],
          });
        if (timeout) return new Promise(() => {});
        return json({ message: 'unavailable' }, 503);
      };
      const source = createRecentImagerySource({
        fetchImpl,
        stacFetchImpl: fetchImpl,
        ...timers,
        cog: {},
      });
      const pending = source.search({
        box: { west: 51.3, south: 25.2, east: 51.6, north: 25.4 },
        now: new Date('2026-11-29T12:00:00Z'),
      });
      await settle();
      if (timeout) timers.flush();
      const out = await pending;
      if (timeout)
        assert.equal(
          out.errors.find((e) => e.product === 'S2').message,
          'Sentinel-2 search timed out',
        );
      const s2Days = out.candidates
        .filter((c) => c.product === 'S2')
        .map((c) => c.day);
      assert.ok(s2Days.includes('2026-11-28'), `kept days: ${s2Days}`);
      assert.ok(s2Days.includes('2026-11-26'), `kept days: ${s2Days}`);
      assert.ok(!s2Days.includes('2026-11-24'), 'the possibly cut day goes');
      assert.ok(
        out.errors.some((e) => e.product === 'S2'),
        'the failure is still reported',
      );
    },
  );

test('a Sentinel-2 search opens a connection to the COG bucket while it runs', async () => {
  const events = [];
  const { fetchImpl } = splitFetch((url) => {
    events.push('stac');
    return new Response(JSON.stringify({ features: [], links: [] }));
  });
  const source = createRecentImagerySource({
    fetchImpl,
    stacFetchImpl: fetchImpl,
    cog: null,
    preconnect: (origin) => events.push(origin),
  });
  const query = {
    box: STAC_BOX,
    days: 2,
    now: '2026-12-01T12:00:00Z',
  };
  await source.search(query);
  assert.deepEqual(events, [
    'https://sentinel-cogs.s3.us-west-2.amazonaws.com',
    'stac',
  ]);
  events.length = 0;
  await source.search({ ...query, s2: false });
  assert.deepEqual(events, [], 'no Sentinel-2, no connection');
});

test('a capped search without preconnect reads one Earth Search page and opens no file connection', async () => {
  const events = [];
  let pages = 0;
  const { fetchImpl } = splitFetch(() => {
    pages += 1;
    const day = `2026-11-${String(30 - pages).padStart(2, '0')}`;
    const features = Array.from({ length: 100 }, (_, i) => ({
      type: 'Feature',
      id: `S2_${day}_${i}`,
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [51.3, 25.2],
            [51.6, 25.2],
            [51.6, 25.4],
            [51.3, 25.2],
          ],
        ],
      },
      properties: { datetime: `${day}T07:22:45Z`, 'proj:epsg': 32639 },
      assets: {
        visual: {
          href: `https://sentinel-cogs.s3.us-west-2.amazonaws.com/S2_${day}_${i}/TCI.tif`,
        },
      },
    }));
    return new Response(
      JSON.stringify({
        features,
        links: [
          {
            rel: 'next',
            href: `https://earth-search.aws.element84.com/v1/search?next=p${pages}`,
          },
        ],
      }),
    );
  });
  const source = createRecentImagerySource({
    fetchImpl,
    stacFetchImpl: fetchImpl,
    cog: null,
    preconnect: (origin) => events.push(origin),
  });
  const result = await source.search({
    box: STAC_BOX,
    days: 30,
    now: '2026-12-01T12:00:00Z',
    preconnect: false,
    s2MaxItems: 100,
  });
  assert.equal(pages, 1, 'one page of 100 scenes');
  assert.equal(result.s2Cutoff, '2026-11-29');
  assert.deepEqual(events, [], 'no connection to the file host');
});

test('a Sentinel-2-only search skips CMR and waits for its own answer', async () => {
  let cmrRequests = 0;
  let stacRequests = 0;
  let early = 0;
  const source = createRecentImagerySource({
    fetchImpl: async () => {
      cmrRequests++;
      return Response.json({ items: [], hits: 0 });
    },
    stacFetchImpl: async () => {
      stacRequests++;
      return Response.json({ features: [], links: [] });
    },
  });
  const result = await source.search({
    box: STAC_BOX,
    nasa: false,
    onEarly: () => early++,
  });
  assert.equal(stacRequests, 1);
  assert.equal(cmrRequests, 0);
  assert.equal(early, 0);
  assert.deepEqual(result.candidates, []);
  assert.deepEqual(result.errors, []);
});

test("measureCloud sends the day's scenes and the box to the worker", async () => {
  const box = { west: 10, south: 20, east: 10.05, north: 20.05 };
  const result = { cloudPct: 12, snowPct: 0, validPx: 2500 };
  const calls = [];
  const cog = {
    cloud: async (req, signal) => {
      calls.push({ req, signal });
      return { bytes: null, drawn: false, result };
    },
  };
  const controller = new AbortController();
  const candidate = s2Candidate(box, [square(9, 19, 13, 23)]);
  const answer = await createRecentImagerySource({ cog }).measureCloud(
    candidate,
    box,
    { signal: controller.signal },
  );
  assert.deepEqual(answer, result);
  assert.deepEqual(calls[0].req, { box, scenes: candidate.granules });
  assert.equal(calls[0].signal, controller.signal);
});

test('measureCloud refuses a day that is not 10 m', async () => {
  const cog = {
    cloud: async () => assert.fail('no worker request for an HLS day'),
  };
  await assert.rejects(
    createRecentImagerySource({ cog }).measureCloud(
      { key: 'S30|2026-12-01', product: 'S30', granules: [] },
      { west: 10, south: 20, east: 10.05, north: 20.05 },
    ),
    /10 m/,
  );
});

test('the real fetches wait out a busy NASA or Earth Search answer and ask again', async (t) => {
  const seen = { stac: 0, cmr: 0 };
  const busy = new Set();
  t.mock.method(globalThis, 'fetch', async (url) => {
    const href = String(url);
    const host = href.startsWith('https://cmr.') ? 'cmr' : 'stac';
    seen[host] += 1;
    // The first call to each URL is turned away with "busy, try now".
    if (!busy.has(href)) {
      busy.add(href);
      return new Response('', {
        status: host === 'cmr' ? 503 : 429,
        headers: { 'Retry-After': '0' },
      });
    }
    return host === 'cmr'
      ? new Response(JSON.stringify(cmrDay(href)))
      : new Response(JSON.stringify({ features: [], links: [] }));
  });
  const source = createRecentImagerySource({ cog: null });
  const result = await source.search({
    box: STAC_BOX,
    days: 3,
    now: '2026-12-01T12:00:00Z',
  });
  assert.deepEqual(result.errors, []);
  assert.ok(result.candidates.some((c) => c.key === 'S30:2026-11-30'));
  assert.ok(seen.stac >= 2, 'Earth Search was asked again');
  assert.ok(seen.cmr >= 2, 'CMR was asked again');
  assert.equal(seen.stac % 2, 0, 'each Earth Search URL twice');
  assert.equal(seen.cmr % 2, 0, 'each CMR URL twice');
});
