// A product an app registers from a keyless WMS server instead of NASA GIBS:
// its tiles, thumbnails and exports are GetMap requests for the day, and a
// thumbnail with no opaque pixel is a day with no data over the box.
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRecentImagerySource } from './source.js';
import { gibsTemplate, overviewCandidates, wvsSnapshotUrl } from './model.js';
import {
  registerRecentImageryExtensions,
  resetRecentImageryExtensionsForTests,
} from './extensions.js';

afterEach(() => resetRecentImageryExtensionsForTests());

const WMS = 'https://wms.example/geoserver/wms';

const daily = (over = {}) => ({
  label: 'W1 TEST',
  name: 'Test WMS',
  source: 'wmstest',
  sensor: 'Test sensor',
  resolutionM: 300,
  wms: { url: WMS, layer: 'test:daily_colour' },
  maxLevel: 9,
  format: 'png',
  cmrCollection: null,
  overview: true,
  kind: 'optical',
  cloud: false,
  linkLetter: 'W',
  credit: 'Test credit',
  ...over,
});

const registerWms = (product = daily()) =>
  registerRecentImageryExtensions({ products: { W1: product } });

const params = (url) => new URL(url).searchParams;

test("a WMS product's tiles are GetMap requests for the day, with the tile's corners", () => {
  registerWms();
  const url = gibsTemplate('W1', '2026-12-13');
  assert.ok(url.startsWith(`${WMS}?`));
  // Cesium fills the corners; the braces must survive.
  assert.match(
    url,
    /BBOX=\{westProjected\},\{southProjected\},\{eastProjected\},\{northProjected\}/,
  );
  const query = params(url.replace(/\{|\}/g, ''));
  assert.equal(query.get('REQUEST'), 'GetMap');
  assert.equal(query.get('LAYERS'), 'test:daily_colour');
  assert.equal(query.get('CRS'), 'EPSG:3857');
  assert.equal(query.get('TIME'), '2026-12-13');
  assert.equal(query.get('TRANSPARENT'), 'true');
  assert.equal(query.get('WIDTH'), '256');
  // A layer recipe asks the same server for another layer.
  assert.equal(
    params(
      gibsTemplate('W1', '2026-12-13', 'test:fire').replace(/\{|\}/g, ''),
    ).get('LAYERS'),
    'test:fire',
  );
});

test("a WMS product's snapshot is a GetMap of the box in degrees, south and west first", () => {
  registerWms();
  const query = params(
    wvsSnapshotUrl({
      product: 'W1',
      day: '2026-12-13',
      box: { west: 55, south: 25, east: 57.5, north: 27 },
      width: 512,
      height: 400,
    }),
  );
  assert.equal(query.get('REQUEST'), 'GetMap');
  assert.equal(query.get('CRS'), 'EPSG:4326');
  assert.equal(query.get('BBOX'), '25,55,27,57.5');
  assert.equal(query.get('TIME'), '2026-12-13');
  assert.equal(query.get('WIDTH'), '512');
  assert.equal(query.get('HEIGHT'), '400');
  assert.equal(query.get('FORMAT'), 'image/png');
});

test('a WMS thumbnail with opaque pixels is a day with data; a clear one is empty', async () => {
  registerWms();
  const answers = [true, false];
  const source = createRecentImagerySource({
    fetchImpl: async () =>
      new Response(new Blob(['png'], { type: 'image/png' }), {
        headers: { 'content-type': 'image/png' },
      }),
    hasPixels: async () => answers.shift(),
  });
  const box = { west: 55, south: 25, east: 57.5, north: 27 };
  const day = { product: 'W1', day: '2026-12-13', granules: [] };
  const present = await source.getThumbnail(day, box);
  assert.equal(present.headers.get('Data-Present'), 'true');
  assert.equal(await (await present.blob()).text(), 'png');
  const empty = await source.getThumbnail(day, box);
  assert.equal(empty.headers.get('Data-Present'), 'false');
});

test('a WMS error answer is not called empty', async () => {
  registerWms();
  const source = createRecentImagerySource({
    fetchImpl: async () => new Response('<ServiceException/>', { status: 400 }),
    hasPixels: async () => false,
  });
  const response = await source.getThumbnail(
    { product: 'W1', day: '2026-12-13', granules: [] },
    { west: 55, south: 25, east: 57.5, north: 27 },
  );
  assert.notEqual(response.headers.get('Data-Present'), 'false');
});

test('a product needs exactly one of gibsLayer and an https WMS', () => {
  assert.throws(
    () => registerWms(daily({ gibsLayer: 'ALSO_GIBS' })),
    /gibsLayer or wms/,
  );
  resetRecentImageryExtensionsForTests();
  assert.throws(
    () =>
      registerWms(
        daily({ wms: { url: 'http://wms.example/wms', layer: 'x' } }),
      ),
    /wms/,
  );
  resetRecentImageryExtensionsForTests();
  assert.throws(
    () => registerWms(daily({ wms: { url: WMS, layer: '' } })),
    /wms/,
  );
});

test('a dateline half whose WMS picture stalls after its headers does not hold the day at checking', async () => {
  registerWms();
  let calls = 0;
  const source = createRecentImagerySource({
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1)
        // Headers arrive, the body never ends.
        return new Response(
          new ReadableStream({ pull: () => new Promise(() => {}) }),
          {
            headers: { 'content-type': 'image/png' },
          },
        );
      return new Response(new Blob(['png'], { type: 'image/png' }), {
        headers: { 'content-type': 'image/png' },
      });
    },
    hasPixels: async () => true,
    halfDeadlineMs: 50,
  });
  const settled = source.getThumbnail(
    { product: 'W1', day: '2026-12-13', granules: [] },
    { west: 178, south: -18, east: -178, north: -16 },
  );
  const late = new Promise((resolve) =>
    setTimeout(() => resolve('pending'), 1000).unref(),
  );
  const response = await Promise.race([settled, late]);
  assert.notEqual(response, 'pending');
  assert.equal(calls, 2);
  assert.equal(response.headers.get('Data-Present'), 'true');
});

// A server whose day mosaic fills in orbit by orbit and snaps a time to the
// nearest one: a bare date lands on the day before, so the product names the
// instant of the day that holds the whole day, and how long the server takes
// to publish it.
const settled = (over = {}) =>
  daily({
    wms: { url: WMS, layer: 'test:daily_colour', time: '23:00', ...over },
  });

test('a WMS product with a time of day asks for that instant of each day', () => {
  registerWms(settled());
  const tile = params(gibsTemplate('W1', '2026-12-13').replace(/\{|\}/g, ''));
  assert.equal(tile.get('TIME'), '2026-12-13T23:00:00Z');
  const snapshot = params(
    wvsSnapshotUrl({
      product: 'W1',
      day: '2026-12-13',
      box: { west: 55, south: 25, east: 57.5, north: 27 },
      width: 512,
      height: 400,
    }),
  );
  assert.equal(snapshot.get('TIME'), '2026-12-13T23:00:00Z');
});

test('a WMS day with a time of day is listed once that instant and the delay have passed', () => {
  registerWms(settled({ latencyMinutes: 300 }));
  const days = (now) =>
    overviewCandidates('W1', now, 3).map((candidate) => candidate.day);
  // 23:00 on the 15th plus five hours is 04:00 on the 16th.
  assert.deepEqual(days('2026-12-16T03:59:00Z'), [
    '2026-12-14',
    '2026-12-13',
    '2026-12-12',
  ]);
  assert.deepEqual(days('2026-12-16T04:00:00Z'), [
    '2026-12-15',
    '2026-12-14',
    '2026-12-13',
  ]);
  // Without a delay a day waits only for its own instant.
  resetRecentImageryExtensionsForTests();
  registerWms(settled());
  assert.deepEqual(days('2026-12-16T22:59:00Z'), [
    '2026-12-15',
    '2026-12-14',
    '2026-12-13',
  ]);
  assert.deepEqual(days('2026-12-16T23:00:00Z'), [
    '2026-12-16',
    '2026-12-15',
    '2026-12-14',
  ]);
});

test('a WMS product without a time of day still lists today and sends the bare date', () => {
  registerWms();
  assert.equal(
    overviewCandidates('W1', '2026-12-16T00:01:00Z', 1)[0].day,
    '2026-12-16',
  );
});

test('a WMS time of day is HH:MM in UTC with a delay of at most a day, and not on frames', () => {
  for (const bad of [
    { time: '23' },
    { time: '24:00' },
    { time: '23:60' },
    { time: 2300 },
    { latencyMinutes: -1 },
    { latencyMinutes: 1441 },
    { latencyMinutes: 1.5 },
  ]) {
    resetRecentImageryExtensionsForTests();
    assert.throws(() => registerWms(settled(bad)), /wms/, JSON.stringify(bad));
  }
  resetRecentImageryExtensionsForTests();
  assert.throws(
    () =>
      registerWms(daily({ wms: { url: WMS, layer: 'x', latencyMinutes: 60 } })),
    /wms/,
  );
  resetRecentImageryExtensionsForTests();
  assert.throws(
    () =>
      registerWms({
        ...settled(),
        frames: { stepMinutes: 10, hours: 3, latencyMinutes: 30 },
      }),
    /wms/,
  );
});
