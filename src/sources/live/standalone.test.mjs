import test from 'node:test';
import assert from 'node:assert/strict';
import { createVesselSource, fetchCommonsVesselPhoto } from './standalone.js';

const answering = (status, payload) => async () =>
  Response.json(payload, { status });

test('a vessels server with no AISStream key refuses as key-required, a down feed as unavailable', async () => {
  const keyless = createVesselSource({
    fetchImpl: answering(503, { status: 'missing-key' }),
  });
  await assert.rejects(keyless.getSnapshot(), {
    code: 'key-required',
    message: 'AISSTREAM_API_KEY not set',
  });
  const down = createVesselSource({
    fetchImpl: answering(503, { status: 'error' }),
  });
  await assert.rejects(down.getSnapshot(), {
    code: 'unavailable',
    message: 'feed down',
  });
});

const WIKIDATA = 'https://www.wikidata.org/w/api.php';
const COMMONS = 'https://commons.wikimedia.org/w/api.php';
const licensed = (title) => ({
  title,
  imageinfo: [
    {
      thumburl: `https://upload.wikimedia.org/thumb/${encodeURIComponent(title)}?utm_source=commons.wikimedia.org`,
      thumbwidth: 800,
      thumbheight: 600,
      descriptionurl: `https://commons.wikimedia.org/wiki/${encodeURIComponent(title)}`,
      extmetadata: {
        Artist: { value: '<b>Photographer</b>' },
        LicenseShortName: { value: 'CC BY 4.0' },
      },
    },
  ],
});

/**
 * A fetch answering Wikidata searches from `found` (`P458=<imo>` or
 * `P587=<mmsi>` → Q-id or list of Q-ids), Wikidata items from `items`
 * (Q-id → claims), Commons category listings from `categories` (title → members)
 * and image info for every file in `files` (title → page, or a licensed page
 * when true). `status` answers a service ('wikidata' or 'commons') with that
 * HTTP status instead. Records each request.
 */
function wikimedia({
  found = {},
  items = {},
  categories = {},
  files = {},
  status = {},
}) {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, init });
    const parsed = new URL(url);
    const base = parsed.origin + parsed.pathname;
    const params = parsed.searchParams;
    const answer = (code, payload) => answering(code, payload)();
    if (base === WIKIDATA) {
      if (status.wikidata) return answer(status.wikidata, {});
      if (params.get('list') === 'search') {
        const statement = params
          .get('srsearch')
          .replace(/^haswbstatement:/, '');
        const search = [found[statement]].flat().filter(Boolean);
        return answer(200, {
          query: { search: search.map((title) => ({ title })) },
        });
      }
      if (params.get('action') === 'wbgetentities') {
        const id = params.get('ids');
        const claim = (value) => [{ mainsnak: { datavalue: { value } } }];
        const item = items[id] || {};
        return answer(200, {
          entities: {
            [id]: {
              claims: Object.fromEntries(
                Object.entries(item).map(([key, value]) => [key, claim(value)]),
              ),
            },
          },
        });
      }
    }
    if (base === COMMONS && status.commons) return answer(status.commons, {});
    if (base === COMMONS && params.get('list') === 'categorymembers') {
      const members = categories[params.get('cmtitle')] || [];
      return answer(200, {
        query: {
          categorymembers: members.map((title) => ({
            ns: title.startsWith('Category:') ? 14 : 6,
            title,
          })),
        },
      });
    }
    if (base === COMMONS && params.get('prop') === 'imageinfo') {
      const titles = params.get('titles').split('|');
      return answer(200, {
        query: {
          pages: titles.map((title) =>
            files[title] === true
              ? licensed(title)
              : files[title] || { title, missing: true },
          ),
        },
      });
    }
    throw new Error(`unexpected request ${url}`);
  };
  return { fetchImpl, requests };
}

/** Each request in a few words: the search, item, category or files asked. */
const asked = (requests) =>
  requests.map(({ url }) => {
    const params = new URL(url).searchParams;
    return (
      params.get('srsearch') ||
      params.get('ids') ||
      params.get('cmtitle') ||
      params.get('titles')
    );
  });

test('a vessel photo is the image of the Wikidata item with its IMO, before the MMSI', async () => {
  const { fetchImpl, requests } = wikimedia({
    found: { 'P458=9811000': 'Q1', 'P587=353136000': 'Q2' },
    items: { Q1: { P18: 'By IMO.jpg' }, Q2: { P18: 'By MMSI.jpg' } },
    files: { 'File:By IMO.jpg': true, 'File:By MMSI.jpg': true },
  });
  const photo = await fetchCommonsVesselPhoto(fetchImpl, {
    imo: '9811000',
    mmsi: '353136000',
  });
  assert.equal(photo.found, true);
  assert.match(photo.src, /By%20IMO\.jpg$/, 'its query string dropped');
  assert.equal(photo.photographer, 'Photographer');
  assert.equal(photo.licence, 'CC BY 4.0');
  assert.deepEqual(asked(requests), [
    'haswbstatement:P458=9811000',
    'Q1',
    'File:By IMO.jpg',
  ]);
  for (const { init } of requests) {
    assert.equal(init.credentials, 'omit');
    assert.equal(
      init.headers['Api-User-Agent'],
      'GodsEyeView (https://github.com/bilawalsidhu/gods-eye-view)',
    );
    assert.ok(init.signal, 'every request can time out');
  }
});

test('without an item for its IMO, the item with its MMSI gives the image', async () => {
  const { fetchImpl, requests } = wikimedia({
    found: { 'P587=353136000': 'Q2' },
    items: { Q2: { P18: 'By MMSI.png' } },
    files: { 'File:By MMSI.png': true },
  });
  const photo = await fetchCommonsVesselPhoto(fetchImpl, {
    imo: '9811000',
    mmsi: '353136000',
  });
  assert.match(photo.src, /By%20MMSI\.png$/, "an item's PNG image is taken");
  assert.deepEqual(asked(requests), [
    'haswbstatement:P458=9811000',
    'haswbstatement:P587=353136000',
    'Q2',
    'File:By MMSI.png',
  ]);
});

test("when the IMO item's image is no photo, the MMSI item's image and category are tried", async () => {
  const { fetchImpl, requests } = wikimedia({
    found: { 'P458=9811000': 'Q1', 'P587=353136000': 'Q2' },
    items: {
      Q1: { P18: 'Deck plan.svg' },
      Q2: {
        P18: 'Unlicensed.jpg',
        P373: 'Ever Given (ship, 2018)',
        P458: '9811000',
      },
    },
    categories: { 'Category:Ever Given (ship, 2018)': ['File:Hull.jpg'] },
    files: {
      'File:Unlicensed.jpg': { title: 'File:Unlicensed.jpg' },
      'File:Hull.jpg': true,
    },
  });
  const photo = await fetchCommonsVesselPhoto(fetchImpl, {
    imo: '9811000',
    mmsi: '353136000',
  });
  assert.match(photo.src, /Hull\.jpg$/);
  assert.deepEqual(asked(requests), [
    'haswbstatement:P458=9811000',
    'Q1',
    'haswbstatement:P587=353136000',
    'Q2',
    'File:Unlicensed.jpg',
    'Category:IMO 9811000',
    'Category:Ever Given (ship, 2018)',
    'File:Hull.jpg',
  ]);
});

test('an item found by the MMSI that names another IMO is another hull: no photo from it', async () => {
  const { fetchImpl, requests } = wikimedia({
    found: { 'P587=353136000': 'Q2' },
    items: {
      Q2: {
        P18: 'Former holder.jpg',
        P373: 'Former holder',
        P458: '9000001',
      },
    },
    files: { 'File:Former holder.jpg': true },
  });
  assert.deepEqual(
    await fetchCommonsVesselPhoto(fetchImpl, {
      imo: '9811000',
      mmsi: '353136000',
    }),
    { found: false },
  );
  assert.deepEqual(asked(requests), [
    'haswbstatement:P458=9811000',
    'haswbstatement:P587=353136000',
    'Q2',
    'Category:IMO 9811000',
  ]);
});

test('an MMSI search that finds the same item as the IMO is not read twice', async () => {
  const { fetchImpl, requests } = wikimedia({
    found: { 'P458=9811000': 'Q1', 'P587=353136000': 'Q1' },
    items: { Q1: {} },
  });
  assert.deepEqual(
    await fetchCommonsVesselPhoto(fetchImpl, {
      imo: '9811000',
      mmsi: '353136000',
    }),
    { found: false },
  );
  assert.deepEqual(asked(requests), [
    'haswbstatement:P458=9811000',
    'Q1',
    'haswbstatement:P587=353136000',
    'Category:IMO 9811000',
  ]);
});

test('an answer that is not JSON is a failure, so the vessel is asked again later', async () => {
  const truncated = async () => new Response('{"query":{"sea');
  await assert.rejects(fetchCommonsVesselPhoto(truncated, { imo: '9811000' }), {
    code: 'unavailable',
  });
  const empty = async () => Response.json(null);
  await assert.rejects(fetchCommonsVesselPhoto(empty, { imo: '9811000' }), {
    code: 'unavailable',
  });
});

test('an oversized Wikimedia answer fails instead of becoming a final miss', async () => {
  const oversized = async () =>
    Response.json({ query: { search: [] }, padding: ' '.repeat(512 * 1024) });
  await assert.rejects(
    fetchCommonsVesselPhoto(oversized, { mmsi: '353136000' }),
    {
      code: 'unavailable',
    },
  );
});

test('aborting a Wikimedia lookup stops it before the next request', async () => {
  const controller = new AbortController();
  let calls = 0;
  const lookup = fetchCommonsVesselPhoto(
    async () => {
      calls += 1;
      controller.abort();
      return Response.json({ query: { search: [{ title: 'Q2' }] } });
    },
    { imo: '9811000', mmsi: '353136000' },
    controller.signal,
  );
  await assert.rejects(lookup, { name: 'AbortError' });
  assert.equal(calls, 1);
});

test('a vessel known only by its MMSI is searched by its MMSI alone', async () => {
  const { fetchImpl, requests } = wikimedia({
    found: { 'P587=353136000': 'Q2' },
    items: { Q2: { P18: 'By MMSI.jpg', P458: '9811000' } },
    files: { 'File:By MMSI.jpg': true },
  });
  const photo = await fetchCommonsVesselPhoto(fetchImpl, { mmsi: '353136000' });
  assert.match(photo.src, /By%20MMSI\.jpg$/);
  assert.equal(photo.confirmedImo, '9811000');
  assert.equal(asked(requests)[0], 'haswbstatement:P587=353136000');
});

test('a shared MMSI is ambiguous even when only one ship has a photo', async () => {
  const { fetchImpl, requests } = wikimedia({
    found: { 'P587=353136000': ['Q1', 'Q2'] },
    items: { Q2: { P18: 'Former holder.jpg' } },
    files: { 'File:Former holder.jpg': true },
  });
  assert.deepEqual(
    await fetchCommonsVesselPhoto(fetchImpl, { mmsi: '353136000' }),
    {
      found: false,
    },
  );
  assert.deepEqual(asked(requests), ['haswbstatement:P587=353136000']);
});

test('a reassigned MMSI cannot supply the former hull’s photo or Commons category', async () => {
  const { fetchImpl, requests } = wikimedia({
    found: { 'P587=353136000': 'Q2' },
    items: {
      Q2: { P458: '9000001', P18: 'Former hull.jpg', P373: 'Former hull' },
    },
    categories: { 'Category:Former hull': ['File:Former hull.jpg'] },
    files: { 'File:Former hull.jpg': true },
  });
  assert.deepEqual(
    await fetchCommonsVesselPhoto(fetchImpl, {
      imo: '9811000',
      mmsi: '353136000',
    }),
    { found: false },
  );
  assert.deepEqual(asked(requests), [
    'haswbstatement:P458=9811000',
    'haswbstatement:P587=353136000',
    'Q2',
    'Category:IMO 9811000',
  ]);
});

test('an imageless IMO match cannot be replaced by an unrelated MMSI item', async () => {
  const { fetchImpl } = wikimedia({
    found: { 'P458=9811000': 'Q1', 'P587=353136000': 'Q2' },
    items: { Q2: { P18: 'Other hull.jpg' } },
    files: { 'File:Other hull.jpg': true },
  });
  assert.deepEqual(
    await fetchCommonsVesselPhoto(fetchImpl, {
      imo: '9811000',
      mmsi: '353136000',
    }),
    { found: false },
  );
});

test('without an item image, a JPEG of the IMO category is taken, else of its first subcategory', async () => {
  const { fetchImpl, requests } = wikimedia({
    categories: {
      'Category:IMO 9241061': [
        'Category:Queen Mary 2 (ship, 2003)',
        'Category:Zeta',
        'File:En_mary_titanic_ar.png',
      ],
      'Category:Queen Mary 2 (ship, 2003)': [
        'File:Z.jpg',
        'File:A.jpeg',
        'File:Deck plan.svg',
      ],
    },
    files: { 'File:A.jpeg': true, 'File:Z.jpg': true },
  });
  const photo = await fetchCommonsVesselPhoto(fetchImpl, { imo: '9241061' });
  assert.match(photo.src, /File%3AA\.jpeg$/, 'the first photo by title');
  assert.deepEqual(asked(requests), [
    'haswbstatement:P458=9241061',
    'Category:IMO 9241061',
    'Category:Queen Mary 2 (ship, 2003)',
    'File:A.jpeg|File:Z.jpg',
  ]);
});

test("without an IMO category photo, the item's Commons category is read", async () => {
  const { fetchImpl, requests } = wikimedia({
    found: { 'P458=9811000': 'Q1' },
    items: { Q1: { P373: 'Ever Given (ship, 2018)' } },
    categories: { 'Category:Ever Given (ship, 2018)': ['File:Hull.jpg'] },
    files: { 'File:Hull.jpg': true },
  });
  const photo = await fetchCommonsVesselPhoto(fetchImpl, {
    imo: '9811000',
    mmsi: '353136000',
  });
  assert.match(photo.src, /Hull\.jpg$/);
  assert.deepEqual(asked(requests), [
    'haswbstatement:P458=9811000',
    'Q1',
    'haswbstatement:P587=353136000',
    'Category:IMO 9811000',
    'Category:Ever Given (ship, 2018)',
    'File:Hull.jpg',
  ]);
});

test('a file without a licence or off Commons is skipped; none left is no photo', async () => {
  const unlicensed = licensed('File:No licence.jpg');
  unlicensed.imageinfo = [
    { ...unlicensed.imageinfo[0], extmetadata: { Artist: { value: 'x' } } },
  ];
  const offsite = licensed('File:Offsite.jpg');
  offsite.imageinfo = [
    { ...offsite.imageinfo[0], thumburl: 'https://example.com/a.jpg' },
  ];
  const { fetchImpl } = wikimedia({
    found: { 'P458=9811000': 'Q1' },
    items: { Q1: { P18: 'No licence.jpg' } },
    categories: { 'Category:IMO 9811000': ['File:Offsite.jpg'] },
    files: {
      'File:No licence.jpg': unlicensed,
      'File:Offsite.jpg': offsite,
    },
  });
  assert.deepEqual(
    await fetchCommonsVesselPhoto(fetchImpl, { imo: '9811000' }),
    { found: false },
  );
});

test('a vessel with neither a valid IMO nor MMSI is refused without a request', async () => {
  const { fetchImpl, requests } = wikimedia({});
  await assert.rejects(
    fetchCommonsVesselPhoto(fetchImpl, { imo: '12', mmsi: '../x' }),
    { code: 'unsupported' },
  );
  assert.equal(requests.length, 0);
});

test('a refusal (403 or 429) ends the lookup at once as a failure, never a miss', async () => {
  for (const code of [403, 429]) {
    const refused = wikimedia({ status: { wikidata: code } });
    await assert.rejects(
      fetchCommonsVesselPhoto(refused.fetchImpl, {
        imo: '9811000',
        mmsi: '353136000',
      }),
      { status: code },
    );
    assert.equal(refused.requests.length, 1, 'nothing more is asked');
    const commons = wikimedia({ status: { commons: code } });
    await assert.rejects(
      fetchCommonsVesselPhoto(commons.fetchImpl, { imo: '9811000' }),
      { status: code },
    );
  }
});

test('another failed step does not stop the others; with no photo, the failure is thrown', async () => {
  const found = wikimedia({
    status: { wikidata: 503 },
    categories: { 'Category:IMO 9811000': ['File:A.jpg'] },
    files: { 'File:A.jpg': true },
  });
  const photo = await fetchCommonsVesselPhoto(found.fetchImpl, {
    imo: '9811000',
    mmsi: '353136000',
  });
  assert.equal(photo.found, true);
  assert.deepEqual(asked(found.requests), [
    'haswbstatement:P458=9811000',
    'haswbstatement:P587=353136000',
    'Category:IMO 9811000',
    'File:A.jpg',
  ]);
  const none = wikimedia({ status: { wikidata: 503 } });
  await assert.rejects(
    fetchCommonsVesselPhoto(none.fetchImpl, { imo: '9811000' }),
    { status: 503 },
  );
});

test('the vessel source looks a photo up by the IMO and MMSI it is asked for', async () => {
  const { fetchImpl, requests } = wikimedia({
    found: { 'P587=353136000': 'Q2' },
    items: { Q2: { P18: 'By MMSI.jpg' } },
    files: { 'File:By MMSI.jpg': true },
  });
  const source = createVesselSource({ fetchImpl });
  const photo = await source.getEnrichment({
    kind: 'photo',
    id: '353136000',
    mmsi: '353136000',
    imo: '9811000',
    vesselId: 'v1',
  });
  assert.equal(photo.found, true);
  assert.deepEqual(asked(requests).slice(0, 2), [
    'haswbstatement:P458=9811000',
    'haswbstatement:P587=353136000',
  ]);
  await assert.rejects(source.getEnrichment({ kind: 'photo', id: '' }), {
    code: 'unsupported',
  });
});
