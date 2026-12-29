// A frames product: a registered daily mosaic that has a picture every few
// minutes. Its run lists the last hours, one an hour, from the satellite whose
// disc is nearest the box; a step inside the hour asks for that frame's time.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PRODUCTS,
  exportName,
  frameCandidates,
  framesInView,
  gibsTemplate,
  mergeCandidates,
  overviewCandidates,
  parseCandidateKey,
  timeOf,
  wvsSnapshotUrl,
} from './model.js';
import { createRecentImagerySource } from './source.js';
import {
  registerRecentImageryExtensions,
  resetRecentImageryExtensionsForTests,
} from './extensions.js';

afterEach(() => resetRecentImageryExtensionsForTests());

const frames = (over = {}) => ({
  label: 'GX',
  name: 'Weather test',
  source: 'weather',
  sensor: 'Test imager',
  resolutionM: 1000,
  gibsLayer: 'TEST_GEO_LAYER',
  maxLevel: 7,
  format: 'png',
  cmrCollection: null,
  overview: true,
  satellites: ['GX1'],
  kind: 'weather',
  cloud: false,
  linkLetter: 'W',
  credit: 'Test credit',
  frames: { stepMinutes: 10, hours: 6, latencyMinutes: 30 },
  footprint: { lon: 0, maxDeg: 75 },
  ...over,
});

function register(products) {
  registerRecentImageryExtensions({
    products,
    satellites: {
      GX1: { name: 'Geo-1', norad: 99101, family: 'example', code: 'gx1' },
    },
    kindLabels: { weather: 'Weather' },
  });
}

test('a frames product needs a daily mosaic and a step that divides the hour', () => {
  assert.throws(() => register({ GX: frames({ overview: false }) }), /frames/);
  resetRecentImageryExtensionsForTests();
  assert.throws(
    () =>
      register({
        GX: frames({
          frames: { stepMinutes: 7, hours: 6, latencyMinutes: 30 },
        }),
      }),
    /frames/,
  );
  resetRecentImageryExtensionsForTests();
  assert.throws(
    () => register({ GX: frames({ footprint: { lon: 200, maxDeg: 75 } }) }),
    /footprint/,
  );
  resetRecentImageryExtensionsForTests();
  register({ GX: frames() });
  assert.deepEqual(PRODUCTS.GX.frames, {
    stepMinutes: 10,
    hours: 6,
    latencyMinutes: 30,
  });
  assert.ok(Object.isFrozen(PRODUCTS.GX.frames));
  assert.ok(Object.isFrozen(PRODUCTS.GX.footprint));
});

const GEO2 = {
  GX1: { name: 'Geo-1', norad: 99101, family: 'example', code: 'gx1' },
};
function registerTwo() {
  registerRecentImageryExtensions({
    products: {
      GX: frames(),
      GY: frames({
        label: 'GY',
        linkLetter: 'Y',
        footprint: { lon: 45.5, maxDeg: 75 },
        frames: { stepMinutes: 15, hours: 6, latencyMinutes: 30 },
      }),
    },
    satellites: GEO2,
    kindLabels: { weather: 'Weather' },
  });
}

test('six hours end at the hour before the latency, newest first', () => {
  register({ GX: frames() });
  const list = frameCandidates('GX', '2026-12-14T18:25:00Z');
  assert.deepEqual(
    list.map((c) => c.key),
    ['T17', 'T16', 'T15', 'T14', 'T13', 'T12'].map((h) => `GX:2026-12-14${h}`),
  );
  assert.equal(list[0].hour, 17);
  assert.equal(list[0].day, '2026-12-14');
  assert.equal(list[0].stepMinutes, 10);
  assert.deepEqual(list[0].satellites, ['GX1']);
  assert.deepEqual(overviewCandidates('GX', '2026-12-14T18:25:00Z', 30), list);
});

test('a window across midnight keeps each hour on its own date', () => {
  register({
    GX: frames({ frames: { stepMinutes: 10, hours: 6, latencyMinutes: 60 } }),
  });
  assert.deepEqual(
    frameCandidates('GX', '2026-12-15T02:10:00Z').map((c) => c.key),
    [
      'GX:2026-12-15T01',
      'GX:2026-12-15T00',
      'GX:2026-12-14T23',
      'GX:2026-12-14T22',
      'GX:2026-12-14T21',
      'GX:2026-12-14T20',
    ],
  );
});

test('an hour key round-trips and a day key still parses as before', () => {
  register({ GX: frames() });
  assert.deepEqual(parseCandidateKey('GX:2026-12-14T07'), {
    product: 'GX',
    day: '2026-12-14',
    hour: 7,
  });
  assert.deepEqual(parseCandidateKey('GX:2026-12-14'), {
    product: 'GX',
    day: '2026-12-14',
  });
  assert.equal(parseCandidateKey('GX:2026-12-14T24'), null);
  assert.equal(parseCandidateKey('GX:2026-12-14T7'), null);
});

test('timeOf gives a frame its instant and a day candidate its day', () => {
  register({ GX: frames() });
  const [hour] = frameCandidates('GX', '2026-12-14T18:25:00Z');
  assert.equal(timeOf(hour), '2026-12-14T17:00:00Z');
  assert.equal(timeOf(hour, 20), '2026-12-14T17:20:00Z');
  assert.equal(timeOf(hour, 75), '2026-12-14T17:59:00Z');
  assert.equal(
    timeOf({ key: 'S2:2026-12-14', day: '2026-12-14' }, 20),
    '2026-12-14',
  );
});

test('of two discs holding the box, only the nearer one is listed', () => {
  registerTwo();
  const hormuz = { west: 55.5, south: 25.5, east: 56.5, north: 26.5 };
  const italy = { west: 9.5, south: 39.5, east: 10.5, north: 40.5 };
  const pacific = { west: -150.5, south: 29.5, east: -149.5, north: 30.5 };
  assert.deepEqual(framesInView(['S2', 'GX', 'GY'], hormuz), ['S2', 'GY']);
  assert.deepEqual(framesInView(['GX', 'GY'], italy), ['GX']);
  assert.deepEqual(framesInView(['S2', 'GX', 'GY'], pacific), ['S2']);
});

test('merging puts the newer hour of a date first', () => {
  register({ GX: frames() });
  const list = frameCandidates('GX', '2026-12-14T18:25:00Z');
  const merged = mergeCandidates([[list[2]], [list[0], list[1]]]);
  assert.deepEqual(
    merged.map((c) => c.hour),
    [17, 16, 15],
  );
});

test('a search lists only the nearer disc, asking no catalog', async () => {
  registerTwo();
  let requests = 0;
  const source = createRecentImagerySource({
    fetchImpl: async () => {
      requests++;
      return Response.json({ items: [], hits: 0 });
    },
  });
  const result = await source.search({
    box: { west: 55.5, south: 25.5, east: 56.5, north: 26.5 },
    now: new Date('2026-12-14T18:25:00Z'),
    products: ['GX', 'GY'],
  });
  assert.equal(requests, 0);
  assert.deepEqual(
    [...new Set(result.candidates.map((c) => c.product))],
    ['GY'],
  );
  assert.equal(result.candidates.length, 6);
});

test("an hour's thumbnail asks for the hour's first frame", async () => {
  register({ GX: frames() });
  const urls = [];
  const source = createRecentImagerySource({
    fetchImpl: async (url) => {
      urls.push(String(url));
      return new Response(new Blob([new Uint8Array(8)]), {
        headers: { 'Content-Type': 'image/png', 'Data-Present': 'true' },
      });
    },
  });
  const [hour] = frameCandidates('GX', '2026-12-14T18:25:00Z');
  await source.getThumbnail(
    { ...hour, minute: 40 },
    {
      west: 9.5,
      south: 39.5,
      east: 10.5,
      north: 40.5,
    },
  );
  assert.match(urls[0], /TIME=2026-12-14T17:00:00Z/);
  await source.getThumbnail(
    { ...hour, probeMinute: 50 },
    { west: 9.5, south: 39.5, east: 10.5, north: 40.5 },
  );
  assert.match(urls[1], /TIME=2026-12-14T17:50:00Z/, 'its last, when asked');
});

test('a frames tile and export ask for the open step', () => {
  register({ GX: frames() });
  const [hour] = frameCandidates('GX', '2026-12-14T18:25:00Z');
  assert.match(
    gibsTemplate('GX', timeOf(hour, 20)),
    /\/TEST_GEO_LAYER\/default\/2026-12-14T17:20:00Z\//,
  );
  assert.match(
    wvsSnapshotUrl({
      product: 'GX',
      day: timeOf(hour, 20),
      box: { west: 9.5, south: 39.5, east: 10.5, north: 40.5 },
      width: 64,
      height: 64,
    }),
    /TIME=2026-12-14T17:20:00Z/,
  );
  assert.equal(exportName(hour), 'recent-imagery-GX-2026-12-14T1700.png');
  assert.equal(
    exportName({ ...hour, minute: 20 }),
    'recent-imagery-GX-2026-12-14T1720.png',
  );
  assert.equal(
    exportName({ key: 'S30:2026-09-18', product: 'S30', day: '2026-09-18' }),
    'recent-imagery-S30-2026-09-18.png',
  );
});
