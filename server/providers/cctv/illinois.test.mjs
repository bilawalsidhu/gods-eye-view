import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCctvCatalog } from './catalog.js';
import {
  CCTV_FRAME_MAX_BODY_BYTES,
  DEFAULT_ILLINOIS_MAX_SOURCES,
  ILLINOIS_CAMERAS_URL,
  ILLINOIS_MAX_CATALOG_BYTES,
} from './constants.js';
import { fetchCctvImageFromUpstream, fetchWithinHost } from './media.js';
import { isLikelyIllinoisCoordinate } from './normalize.js';
import { illinoisCameraToSource, loadIllinoisSources } from './illinois.js';
import {
  expectFetchRefusals,
  expectUpstreamFailureEmpty,
} from '../../../src/testSupport/cctvPackFixture.mjs';

/** Set (or, for `undefined`, delete) environment variables for one test. */
function withEnv(t, env) {
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

/** Any other JPEG: the SOI marker, a JFIF header and the EOI marker. */
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);

/** Rows of the live layer on 2026-12-13, with the fields the loader asks for. */
const IDOT = {
  OBJECTID: 799,
  CameraLocation: 'I-74 at I-474 East Tower',
  CameraDirection: 'E',
  x: -89.5192,
  y: 40.63436,
  SnapShot:
    'https://cctv.travelmidwest.com/snapshots/IL-IDOTD4_4_Tazewell_NWB_I-74_4063436_-8951920_1_E.jpg',
};
const TOLLWAY = {
  OBJECTID: 5,
  CameraLocation: 'I-90 at Riverside Drive',
  CameraDirection: 'E',
  x: -88.96399688720703,
  y: 42.31809997558594,
  SnapShot:
    'https://cctv.travelmidwest.com/snapshots/IL-ISTHA_2_Winnebago_NB_I-90_4231810_-8896400_1_E.jpg',
};
const DUPAGE = {
  OBJECTID: 2,
  CameraLocation: '22nd / Meyers',
  CameraDirection: 'N',
  x: -87.9919,
  y: 41.84599,
  SnapShot:
    'https://cctv.travelmidwest.com/snapshots/IL-DUPAGECOUNTY_1_DuPage_NB_Meyers_4184599_-8799190_1_N.jpg',
};
const KANE = {
  OBJECTID: 3399,
  CameraLocation: 'Orchard Rd at Rochester Dr',
  CameraDirection: 'NONE',
  x: -88.375262,
  y: 41.740227,
  SnapShot:
    'https://cctv.travelmidwest.com/snapshots/IL-KANECOUNTY_1_Kane_NB_Orchard_4174023_-8837526_1_NONE.jpg',
};
/** Views on other agencies' hosts, which the pack leaves out. */
const LAKE_COUNTY = {
  OBJECTID: 2036,
  CameraLocation: 'Lewis at 33rd',
  CameraDirection: 'E',
  x: -87.85478973388672,
  y: 42.435508728027344,
  SnapShot:
    'https://www.lakecountypassage.com/snapshots/Lewis_@_33rd_cctv_East_Leg.jpg',
};
const IOWA_HOSTED = {
  OBJECTID: 3703,
  CameraLocation: 'D5 - US 34 @ Mellinger Ave - IL (05)',
  CameraDirection: 'NONE',
  x: -91.087051,
  y: 40.809998,
  SnapShot: 'https://atmsqf.iowadot.gov/snapshots/Public/Rural/D5TV05.jpg',
};

/** One page of the ArcGIS query, as the layer answers it. */
const page = (rows, { more = false } = {}) => ({
  objectIdFieldName: 'OBJECTID',
  fields: [],
  features: rows.map((attributes) => ({ attributes })),
  ...(more ? { exceededTransferLimit: true } : {}),
});

const jsonResponse = (body) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });

/** The first page the loader asks for. */
const FIRST_PAGE_URL = `${ILLINOIS_CAMERAS_URL}?where=1%3D1&outFields=OBJECTID%2CCameraLocation%2CCameraDirection%2Cx%2Cy%2CSnapShot&returnGeometry=false&orderByFields=OBJECTID&resultOffset=0&resultRecordCount=1000&f=json`;

test('an IDOT-hosted view maps to a source facing the stated way', () => {
  const source = illinoisCameraToSource(IDOT);
  assert.equal(
    source.id,
    'il-gateway-IL-IDOTD4_4_Tazewell_NWB_I-74_4063436_-8951920_1_E',
  );
  assert.equal(source.name, 'I-74 at I-474 East Tower (E)');
  assert.equal(source.city, 'Illinois');
  assert.equal(source.cityId, 'illinois');
  assert.equal(source.provider, 'Illinois DOT (Gateway Traveler Information)');
  assert.equal(source.lat, 40.63436);
  assert.equal(source.lon, -89.5192);
  assert.equal(source.feedType, 'image');
  assert.equal(source.sourceKind, 'illinois-gateway');
  assert.match(source.license, /CC BY-SA 2\.0/);
  assert.equal(source.url, IDOT.SnapShot);
  assert.equal(source.snapshotUrl, source.url);
  assert.equal(source.headingDeg, 90);
  assert.equal(source.headingConfidence, 'high');
  assert.equal(source.code, 'I-74 AT I-474 EAST TOWER (E)');
  assert.equal(illinoisCameraToSource(DUPAGE).headingDeg, 0);
  assert.equal(
    illinoisCameraToSource({ ...IDOT, CameraDirection: 'NW' }).headingDeg,
    315,
  );
});

test('the views of one camera stay apart, and an unstated facing is a low-confidence pose', () => {
  const views = ['N', 'E', 'S', 'W'].map((facing) =>
    illinoisCameraToSource({
      ...DUPAGE,
      CameraDirection: facing,
      SnapShot: DUPAGE.SnapShot.replace(/_N\.jpg$/, `_${facing}.jpg`),
    }),
  );
  assert.equal(new Set(views.map((view) => view.id)).size, 4);
  assert.deepEqual(
    views.map((view) => view.headingDeg),
    [0, 90, 180, 270],
  );
  const kane = illinoisCameraToSource(KANE);
  assert.equal(kane.name, 'Orchard Rd at Rochester Dr');
  assert.equal(kane.headingConfidence, 'low');
  assert.equal(kane.headingDeg % 22.5, 0);
  assert.equal(
    kane.headingDeg,
    illinoisCameraToSource({ ...KANE, CameraLocation: 'Renamed' }).headingDeg,
  );
});

test('only plain JPEGs directly inside the IDOT snapshot directory are kept', () => {
  assert.equal(illinoisCameraToSource(LAKE_COUNTY), null);
  assert.equal(illinoisCameraToSource(IOWA_HOSTED), null);
  for (const SnapShot of [
    '',
    undefined,
    'not a url',
    'http://cctv.travelmidwest.com/snapshots/a.jpg',
    'https://cctv.travelmidwest.com/other/a.jpg',
    'https://cctv.travelmidwest.com/snapshots/../a.jpg',
    'https://cctv.travelmidwest.com/snapshots/sub/a.jpg',
    'https://cctv.travelmidwest.com/snapshots/sub%2fa.jpg',
    'https://cctv.travelmidwest.com/snapshots/a.jpg?x=1',
    'https://cctv.travelmidwest.com/snapshots/a.jpg#x',
    'https://cctv.travelmidwest.com/snapshots/a.png',
    'https://cctv.travelmidwest.com/snapshots/.jpg',
    'https://cctv.travelmidwest.com:8443/snapshots/a.jpg',
    'https://user@cctv.travelmidwest.com/snapshots/a.jpg',
    'https://cctv.travelmidwest.com.evil.example/snapshots/a.jpg',
  ]) {
    assert.equal(
      illinoisCameraToSource({ ...IDOT, SnapShot }),
      null,
      String(SnapShot),
    );
  }
  assert.ok(illinoisCameraToSource(TOLLWAY));
});

test('rows with an unusable point or place are dropped', () => {
  for (const over of [
    { x: undefined },
    { y: null },
    { x: '-89.5', y: '40.6' },
    { x: 0, y: 0 },
    { x: 40.63436, y: -89.5192 }, // latitude and longitude swapped
    { x: -93.6, y: 41.6 }, // Des Moines
    { x: -86.16, y: 39.77 }, // Indianapolis
  ]) {
    assert.equal(
      illinoisCameraToSource({ ...IDOT, ...over }),
      null,
      JSON.stringify(over),
    );
  }
  assert.equal(illinoisCameraToSource(null), null);
  assert.equal(illinoisCameraToSource({}), null);
  assert.equal(isLikelyIllinoisCoordinate(41.8781, -87.6298), true);
  assert.equal(isLikelyIllinoisCoordinate(37.0, -89.17), true); // Cairo
  assert.equal(isLikelyIllinoisCoordinate(43.07, -89.4), false); // Madison
  assert.equal(
    illinoisCameraToSource({ ...IDOT, CameraLocation: '  ' }).name,
    'Illinois camera (E)',
  );
});

test('the loader pages the layer with redirects refused and keeps the nearest views', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  withEnv(t, { CCTV_ILLINOIS_MAX_SOURCES: '8' });
  // Ten Peoria views, like the dense downtown cluster in the live layer.
  const far = Array.from({ length: 10 }, (_, i) => ({
    ...IDOT,
    OBJECTID: 1000 + i,
    SnapShot: IDOT.SnapShot.replace('_E.jpg', `_${i}.jpg`),
  }));
  // Chicago-area DuPage comes last but leads: the cap keeps the views nearest
  // Chicago, not the densest cluster. A view the layer repeats keeps its last
  // row.
  const pages = [
    page([...far.slice(0, 6), LAKE_COUNTY], { more: true }),
    page([...far.slice(6), { ...DUPAGE, CameraLocation: 'Old' }, DUPAGE]),
  ];
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    seen.push([String(url), init.redirect]);
    return jsonResponse(pages[seen.length - 1]);
  });
  const sources = await loadIllinoisSources();
  assert.deepEqual(
    seen.map(([url, redirect]) => [
      new URL(url).searchParams.get('resultOffset'),
      redirect,
    ]),
    [
      ['0', 'manual'],
      ['7', 'manual'],
    ],
  );
  assert.equal(seen[0][0], FIRST_PAGE_URL);
  assert.equal(sources.length, 8);
  assert.equal(sources[0].name, '22nd / Meyers (N)');
  assert.equal(sources.available, 11);
});

test('the default cap is DEFAULT_ILLINOIS_MAX_SOURCES and the env cap is clamped to 8..2500', async (t) => {
  t.mock.method(console, 'log', () => {});
  withEnv(t, { CCTV_ILLINOIS_MAX_SOURCES: undefined });
  const rows = Array.from({ length: 2600 }, (_, i) => ({
    ...IDOT,
    OBJECTID: i + 1,
    SnapShot: IDOT.SnapShot.replace('_E.jpg', `_${i}.jpg`),
  }));
  t.mock.method(globalThis, 'fetch', async (url) => {
    const offset = Number(new URL(url).searchParams.get('resultOffset'));
    const slice = rows.slice(offset, offset + 1000);
    return jsonResponse(page(slice, { more: offset + 1000 < rows.length }));
  });
  assert.equal(
    (await loadIllinoisSources()).length,
    DEFAULT_ILLINOIS_MAX_SOURCES,
  );
  for (const [value, expected] of [
    ['0', 8],
    ['3', 8],
    ['9000', 2500],
    ['abc', DEFAULT_ILLINOIS_MAX_SOURCES],
  ]) {
    process.env.CCTV_ILLINOIS_MAX_SOURCES = value;
    assert.equal((await loadIllinoisSources()).length, expected, value);
  }
});

test('a failed later page keeps the rows already read, and a page ceiling stops a looping layer', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    return calls === 1
      ? jsonResponse(page([IDOT], { more: true }))
      : new Response('busy', { status: 503 });
  });
  assert.deepEqual(
    (await loadIllinoisSources()).map((source) => source.url),
    [IDOT.SnapShot],
  );

  t.mock.restoreAll();
  t.mock.method(console, 'log', () => {});
  const warned = [];
  t.mock.method(console, 'warn', (message) => warned.push(String(message)));
  calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls += 1;
    return jsonResponse(page([IDOT], { more: true }));
  });
  assert.equal((await loadIllinoisSources()).length, 1);
  assert.equal(calls, 10);
  assert.ok(warned.some((message) => /page ceiling/.test(message)));
});

test('the loader fails soft on HTTP errors, bad payloads and network errors', async (t) => {
  t.mock.method(console, 'log', () => {});
  await expectUpstreamFailureEmpty(t, loadIllinoisSources);
  for (const payload of [
    '<html>maintenance</html>',
    '{"error":{"code":400,"message":"Invalid query"}}',
    JSON.stringify(page([])),
    JSON.stringify(page([LAKE_COUNTY, IOWA_HOSTED])),
  ]) {
    t.mock.restoreAll();
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'warn', () => {});
    t.mock.method(
      globalThis,
      'fetch',
      async () =>
        new Response(payload, {
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    assert.deepEqual(await loadIllinoisSources(), [], payload);
  }
});

test('the catalog fetch refuses redirects and oversized bodies', (t) =>
  expectFetchRefusals(t, {
    load: loadIllinoisSources,
    url: FIRST_PAGE_URL,
    maxBytes: ILLINOIS_MAX_CATALOG_BYTES,
    contentType: 'application/json',
    body: JSON.stringify(page([IDOT])),
  }));

test('a redirect on the frame host stays inside snapshots/', async () => {
  const frame = IDOT.SnapShot;
  const redirectTo = (location) => async (url) =>
    url === frame
      ? new Response(null, { status: 302, headers: { location } })
      : new Response('frame', { headers: { 'content-type': 'image/jpeg' } });
  for (const location of [
    'https://evil.example/snapshots/a.jpg',
    '/other/a.jpg',
    '/snapshots/../other/a.jpg',
    'http://cctv.travelmidwest.com/snapshots/a.jpg',
  ])
    assert.equal(
      await fetchWithinHost(frame, {}, redirectTo(location)),
      null,
      location,
    );
  const followed = await fetchWithinHost(
    frame,
    {},
    redirectTo('/snapshots/IL-IDOTD4_moved.jpg'),
  );
  assert.equal(await followed.text(), 'frame');
});

test('a frame is the JPEG the snapshot host serves, and a page or an oversized body is not', async () => {
  const ok = await fetchCctvImageFromUpstream(IDOT.SnapShot, {
    fetchImpl: async () =>
      new Response(JPEG, { headers: { 'content-type': 'image/jpeg' } }),
  });
  assert.equal(ok.contentType, 'image/jpeg');
  assert.deepEqual(ok.body, JPEG);
  assert.equal(
    await fetchCctvImageFromUpstream(IDOT.SnapShot, {
      fetchImpl: async () =>
        new Response('<html></html>', {
          headers: { 'content-type': 'text/html; charset=UTF-8' },
        }),
    }),
    null,
  );
  assert.equal(
    await fetchCctvImageFromUpstream(IDOT.SnapShot, {
      fetchImpl: async () =>
        new Response(JPEG, {
          headers: {
            'content-type': 'image/jpeg',
            'content-length': String(CCTV_FRAME_MAX_BODY_BYTES + 1),
          },
        }),
    }),
    null,
  );
});

test('CCTV catalog merges Illinois views and CCTV_ILLINOIS_ENABLED=0 skips the request', async (t) => {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const sourceRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'gev-cctv-catalog-illinois-'),
  );
  t.after(() => fs.rmSync(sourceRoot, { recursive: true, force: true }));
  withEnv(t, {
    CCTV_SOURCES_FILE: undefined,
    CCTV_SOURCES_JSON: undefined,
    CCTV_FORCE_AUSTIN: undefined,
    CCTV_PREFER_AUSTIN: undefined,
    CCTV_MAX_SOURCES: undefined,
    CCTV_CALTRANS_DISTRICTS: undefined,
    CCTV_TFL_ENABLED: undefined,
    CCTV_ILLINOIS_ENABLED: undefined,
    CCTV_ILLINOIS_MAX_SOURCES: undefined,
  });
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requested.push([String(url), init.redirect]);
    if (!String(url).startsWith(ILLINOIS_CAMERAS_URL)) {
      return new Response('unavailable', { status: 503 });
    }
    return jsonResponse(page([IDOT]));
  });

  const sources = await createCctvCatalog({ sourceRoot })();
  assert.deepEqual(
    sources.map((source) => source.id),
    [illinoisCameraToSource(IDOT).id],
  );

  process.env.CCTV_ILLINOIS_ENABLED = '0';
  requested.length = 0;
  assert.deepEqual(await createCctvCatalog({ sourceRoot })(), []);
  assert.ok(requested.length > 0, 'the other live packs still load');
  assert.equal(
    requested.some(([url]) => url.startsWith(ILLINOIS_CAMERAS_URL)),
    false,
  );
});
