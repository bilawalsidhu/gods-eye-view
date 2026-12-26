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
import {
  illinoisCameraToSource,
  isIllinoisUnavailableImage,
  loadIllinoisSources,
} from './illinois.js';
import {
  expectFetchRefusals,
  expectUpstreamFailureEmpty,
} from '../../../src/testSupport/cctvPackFixture.mjs';
import { mountCctvProvider } from '../../../src/testSupport/cctvProviderHarness.mjs';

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

/**
 * The 360x240 card Travel Midwest serves for a camera that is offline, as
 * served on 2026-12-13 (7,983 bytes).
 */
const UNAVAILABLE_JPEG = Buffer.from(
  [
    '/9j/4AAQSkZJRgABAgAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcp',
    'LDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIy',
    'MjIyMjIyMjIyMjIyMjL/wAARCADwAWgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAA',
    'AgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6',
    'Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXG',
    'x8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREA',
    'AgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5',
    'OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPE',
    'xcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwDiqKKK9Q80KKKKACiiigAooooAKKKKACii',
    'igAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACii',
    'igAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiitDQtLbWtesdNTd/pEyoxXqF6sfwUE/hQ3bUaV9DqNF+Fmu6z',
    'pkN/5traxTKHjWZm3FT0OADgHtzWh/wpnW/+gjp/5v8A/E17UiLHGqIoVFACqBwAKdXE8RM61QgeJ/8ACmdb/wCgjp/5v/8A',
    'E0f8KZ1v/oI6f+b/APxNe2UUvbzH7GB4i/wa11Y2KX2nswHC7nGf/Ha4C8s7jT72azuojFcQuUkQ9iK+ra8O+L+kfYvE0Ooo',
    'uI76L5j/ANNEwD/47s/WtaNZylaRlVpKKujzyiiiuk5wooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAoooo',
    'AKKKKACiiigAooooAKKKKACiiigAooooAKKKKAJrO0uL+8htLSJpriZgkca9WJr1XTPgwrWqtqmqus7DJjtkG1fbcev5Csn4',
    'OWcU3ii6uXUM9vany8joWYDI98ZH4mvb65q1WSfKjppU01dnmf8AwpfSv+gpe/8AfKf4VveGPh3pPhi+N9DJPc3W0qjzEYjB',
    '64AHU9M//XrrqK53Um1Zs2VOKd0gorE8TeKdO8Laf9pvnJkfIhgT78p9vYdz0H1IB8X1z4meItYkYQXJ0+2J+WK1O1h9X+8T',
    '9MD2pwpSnsKdSMdz6Dor5UfUb6Vy8l5cO5/iaVifzzWrpfjXxFpEitbarcMi4/dTP5iEemGzj8MVq8M+jM1iF1R9LVj+JPDW',
    'n+KNNFlfq4CtvjljOHRvUHp07Hj9K5/wZ8R7PxK62N4i2mp4+VQfkm9dpPQ/7J/M847isGpQeu5smpo8z/4UvpX/AEFL3/vl',
    'P8KZL8FtOMZEOr3SP2LxqwH4DH867/WtasvD+lyahqEhSBMD5RlmJ6AD1qt4c8Uab4pspLnTnk/dttkjlXa6Htkcjn1Bq/aV',
    'LXuR7Onex8/+JvC+oeFdRFrfKrJIC0MyfckHfHuO47fQgnEr3f4uW0UvgzznQGSG4RkbuM5B/Q/yrwiuulNzjdnNUjyysgoo',
    'orQzCiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKAPTfgv/yG9S/6',
    '9h/6EK9nrxj4L/8AIb1L/r2H/oQr2euGv8Z20fgCoL68h06wuL25bbBBG0jn0AGTU9cP8Wb1rTwRJEpx9quI4SR6cv8A+yVn',
    'Fc0ki5OybPGPEWvXXiPWZ9Ru2OXOI485EaDoo+n6nJ710vgr4cXPiWJb++le000nClQPMm9dueAPc5+lcnoun/2trlhp+SBc',
    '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',
    'z0lFfXOazvy220379zLrF1Ug3gA7IAfzNbEjrFGzucKoyTXOzymed5D/ABGu3Lqbc3PojyuIq8Y0I0erd/kiOiiivZPjQooo',
    'oAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooo',
    'oAKtWt9JbfL95P7p/pVWipnCM1yyV0a0a9ShNTpuzNtNUtmHzFkPuuf5USapbqPlLOfYY/nWJRXH/Z1G99T1/wDWHGcttPW2',
    'v52/AsXV5JdH5vlQdFFV6KK7IQjBcsVZHj1a0603Oo7thRRRVGYUUUUAFFFFABRRRQAUUUUAFFFFABRRRQAUUUUAFFFFABRR',
    'RQAUUUUAFFFFABRRRQAUUUUAFFFFABRRRQAUUUUAFFFFABRRRQAUUUUAFFFFABRRRQAUUUUAFFFFABRRRQAUUUUAFFFFABRR',
    'RQAUUUUAFFFFABRRRQAUUUUAFFFFAHeNbaL4S8NaRe3ejpq1/qkRmDzyFYok4IUAdTgjPfOee1Vbt/DPiDw5e3lva2+i6tZ7',
    'SsIuPkulPUKrfxDB4A9OueJbbxHrvhKyt9G1vSrS90+WMXENteKsnyMTgqQSBznggke1WTZ+GPGOj6lPpWmyaRq1jbtdGJZN',
    '8UqL1AzwPyXkjrzWO2r+8230X3HHWuiapfLA1rp11Ms5KxNHESHI64Pt39KTUtG1LR5Vj1GxntWcZXzUIDeuD0NdlPqd5p/w',
    'd0tLO4kgNxeyxyPG21imXJXI5wSBn1xjpUEt3PqXwfaS9med7XVhHE8jElV8sHGT2+Y/5FVzv8bE8q/A5rTvDetavD51hpl1',
    'PDnHmJGdpPoD0NVbjTb61vhY3FpPFdlgoheMhyT0wO+e3rXe6jZai1hpa+IfElnoMcNqqwWUCyNIqDo7RqfvHp17euas+KvL',
    'k1DwFcJdPeFxGv2uRCrzAPHhiDzzknnnml7R3HyKxw8PhPxDcJK8WjXzLESr4hbII6gDufYVmR2881yLaKGR52bYIlQli3pj',
    'rn2rsPHniHVh47vDFezwCzlCQLG5AQADkDpyeTnrn0rf1fVrDw98S7LVruBkW/0xJJ2hHzRSOGUso9cKPzJ5p88rbbi5I3OB',
    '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',
  ].join(''),
  'base64',
);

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

test('only the exact Travel Midwest offline card is recognised', () => {
  assert.equal(UNAVAILABLE_JPEG.length, 7983);
  assert.equal(
    isIllinoisUnavailableImage({ ok: true, body: UNAVAILABLE_JPEG }),
    true,
  );
  assert.equal(isIllinoisUnavailableImage({ ok: true, body: JPEG }), false);
  assert.equal(
    isIllinoisUnavailableImage({
      ok: true,
      body: Buffer.concat([UNAVAILABLE_JPEG, Buffer.from([0])]),
    }),
    false,
  );
  assert.equal(isIllinoisUnavailableImage(null), false);
  assert.equal(
    isIllinoisUnavailableImage({ ok: false, body: UNAVAILABLE_JPEG }),
    false,
  );
});

test('the frame route serves a live frame and reports the offline card as unavailable', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const live = illinoisCameraToSource(IDOT);
  const offline = illinoisCameraToSource(DUPAGE);
  const requested = [];
  const app = mountCctvProvider(t, {
    cameras: [live, offline],
    fetch: async (url) => {
      requested.push(String(url));
      const body = String(url) === offline.url ? UNAVAILABLE_JPEG : JPEG;
      return new Response(body, { headers: { 'content-type': 'image/jpeg' } });
    },
  });

  const frame = await app.call(`/frame/${live.id}`);
  assert.equal(frame.headers['Content-Type'], 'image/jpeg');
  assert.equal(frame.headers['X-CCTV-Source'], 'upstream-image');
  assert.equal((await app.health(live.id)).status, 'ok');
  assert.ok(requested.includes(live.url), 'the registered URL is fetched');

  const card = await app.call(`/frame/${offline.id}`);
  assert.equal(card.headers['Content-Type'], 'image/svg+xml');
  assert.equal(card.headers['X-CCTV-Source'], 'provider-maintenance');
  assert.match(card.body, /CAMERA UNAVAILABLE/);
  const health = await app.health(offline.id);
  assert.equal(health.status, 'degraded');
  assert.equal(health.message, 'Provider reports the camera unavailable');

  // The docked camera plays only a current frame, never the offline card.
  const docked = await app.call(`/frame/${offline.id}?liveOnly=1`);
  assert.equal(docked.statusCode, 503);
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
    CCTV_MONTE_HERMOSO_ENABLED: '0',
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
