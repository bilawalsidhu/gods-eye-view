// src/ui/cockpitChartTiles.test.mjs — the bridge radar chart's tile cache:
// what it asks for and when, what a late or failed tile does, and the
// water decoder and fetchers it is built on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PbfWriter } from 'pbf';
import { chartTiles } from '../cockpitChart.js';
import { decodeOpenFreeMapWater } from '../sources/openFreeMap.js';
import {
  CHART_RETRY_MAX_MS,
  CHART_RETRY_MS,
  createChartTiles,
} from './cockpitChartTiles.js';
import { createChartTileSources } from './cockpitChartSources.js';

const SHIP = Object.freeze({ latitude: 41.11, longitude: 29.059 });
const key = ({ z, x, y }) => `${z}/${x}/${y}`;

/** A loader whose requests the test answers by hand. */
function manualLoader() {
  const requests = [];
  const load = (z, x, y, signal) =>
    new Promise((resolve, reject) => {
      requests.push({
        key: `${z}/${x}/${y}`,
        z,
        x,
        y,
        signal,
        resolve,
        reject,
      });
    });
  return { requests, load };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

function cache(options = {}) {
  const water = manualLoader();
  const seamark = manualLoader();
  let changes = 0;
  const tiles = createChartTiles({
    fetchWater: water.load,
    loadSeamark: seamark.load,
    onChange: () => {
      changes += 1;
    },
    ...options,
  });
  return { tiles, water, seamark, changes: () => changes };
}

test('want asks for each missing tile once', async () => {
  const { tiles, water, seamark } = cache();
  const view = { ...SHIP, rangeNm: 3, seaMarks: false };
  const wanted = tiles.want(view);
  const expected = chartTiles(view).map(key);
  assert.deepEqual(wanted.water.map(key), expected);
  assert.deepEqual(
    water.requests.map((request) => request.key),
    expected,
  );
  tiles.want(view);
  assert.equal(water.requests.length, expected.length, 'not asked again');
  water.requests[0].resolve([[0, 0, 1, 0, 1, 1]]);
  await settle();
  tiles.want(view);
  assert.equal(water.requests.length, expected.length, 'a landed tile stays');
  assert.equal(seamark.requests.length, 0, 'no sea marks while they are off');
});

test('a landed tile is kept and reported', async () => {
  const { tiles, water, changes } = cache();
  tiles.want({ ...SHIP, rangeNm: 3, seaMarks: false });
  const [first] = water.requests;
  assert.equal(tiles.water(first.z, first.x, first.y), null);
  const rings = [[0, 0, 1, 0, 1, 1]];
  first.resolve(rings);
  await settle();
  assert.equal(tiles.water(first.z, first.x, first.y) === rings, true);
  assert.equal(changes(), 1);
});

test('after clear nothing is kept and nothing more is asked for', async () => {
  const { tiles, water } = cache();
  tiles.want({ ...SHIP, rangeNm: 3, seaMarks: false });
  const [first, second] = water.requests;
  first.resolve([[0, 0, 1, 0, 1, 1]]);
  await settle();
  tiles.clear();
  assert.equal(tiles.water(first.z, first.x, first.y), null);
  assert.equal(second.signal.aborted, true, 'in-flight requests are cancelled');
  second.resolve([[0, 0, 1, 0, 1, 1]]);
  await settle();
  assert.equal(
    tiles.water(second.z, second.x, second.y),
    null,
    'a request answered after clear is dropped',
  );
  const count = water.requests.length;
  await settle();
  assert.equal(water.requests.length, count, 'nothing asked until want');
  tiles.want({ ...SHIP, rangeNm: 3, seaMarks: false });
  assert.ok(water.requests.length > count, 'want asks again');
});

test('a tile for the last range is kept but not reported for this one', async () => {
  const { tiles, water, changes } = cache();
  tiles.want({ ...SHIP, rangeNm: 3, seaMarks: false });
  const old = water.requests[0];
  tiles.want({ ...SHIP, rangeNm: 6, seaMarks: false });
  assert.notEqual(water.requests.at(-1).z, old.z, 'the new range asks anew');
  old.resolve([[0, 0, 1, 0, 1, 1]]);
  await settle();
  assert.notEqual(tiles.water(old.z, old.x, old.y), null, 'stored');
  assert.equal(changes(), 0, 'not reported for the current range');
});

test('a failed tile is asked again after a wait that doubles, or at a new range', async () => {
  let clock = 0;
  const { tiles, water, changes } = cache({ now: () => clock });
  const at3 = { ...SHIP, rangeNm: 3, seaMarks: false };
  tiles.want(at3);
  const failed = water.requests[0];
  const count = () =>
    water.requests.filter((request) => request.key === failed.key).length;
  const failLast = async () => {
    water.requests.filter((request) => request.key === failed.key).at(-1)
      .reject(new Error('HTTP 503'));
    await settle();
  };
  await failLast();
  tiles.want(at3);
  assert.equal(count(), 1, 'not asked again at once');
  assert.equal(changes(), 0, 'a failure changes nothing drawn');
  clock = CHART_RETRY_MS - 1;
  tiles.want(at3);
  assert.equal(count(), 1);
  clock = CHART_RETRY_MS;
  tiles.want(at3);
  assert.equal(count(), 2, 'asked again after the wait, at the same range');
  await failLast();
  clock += CHART_RETRY_MS;
  tiles.want(at3);
  assert.equal(count(), 2, 'the second wait is twice as long');
  clock += CHART_RETRY_MS;
  tiles.want(at3);
  assert.equal(count(), 3);
  for (let i = 0; i < 6; i++) {
    await failLast();
    clock += CHART_RETRY_MAX_MS;
    tiles.want(at3);
  }
  assert.equal(count(), 9, 'the wait stops growing at its longest');
  await failLast();
  tiles.want({ ...SHIP, rangeNm: 6, seaMarks: false });
  tiles.want(at3);
  assert.equal(count(), 10, 'a range change asks again at once');
  water.requests.at(-1).resolve([[0, 0, 1, 0, 1, 1]]);
  await settle();
  assert.notEqual(tiles.water(failed.z, failed.x, failed.y), null);
});

test('a failed TileJSON marks the water down until a water tile lands', async () => {
  let clock = 0;
  const { tiles, water, changes } = cache({ now: () => clock });
  const view = { ...SHIP, rangeNm: 3, seaMarks: false };
  assert.equal(tiles.want(view).waterDown, false);
  const down = Object.assign(new Error('Chart water unavailable'), {
    sourceDown: true,
  });
  for (const request of water.requests) request.reject(down);
  await settle();
  assert.equal(tiles.want(view).waterDown, true);
  assert.equal(changes(), 1, 'reported once, so the chart is painted again');
  clock = CHART_RETRY_MS;
  tiles.want(view);
  water.requests.at(-1).resolve([[0, 0, 1, 0, 1, 1]]);
  await settle();
  assert.equal(tiles.want(view).waterDown, false, 'back with the first tile');
  assert.equal(changes(), 2);
  // One tile failing on its own says nothing about the source.
  water.requests.at(-2).reject(new Error('HTTP 404'));
  await settle();
  assert.equal(tiles.want(view).waterDown, false);
});

test('at 41°, 60°, 70° and 78° the tiles of both kinds fit the cache', async () => {
  for (const latitude of [41, 60, 70, 78]) {
    const { tiles, water, seamark } = cache();
    for (const rangeNm of [1, 3, 6, 12, 24]) {
      const view = { latitude, longitude: 18.9, rangeNm, seaMarks: true };
      const wanted = tiles.want(view);
      assert.ok(
        wanted.water.length + wanted.seaMarks.length <= 64,
        `${latitude}° at ${rangeNm} NM: ${wanted.water.length} + ${wanted.seaMarks.length}`,
      );
      for (const request of [...water.requests, ...seamark.requests])
        request.resolve([[0, 0, 1, 0, 1, 1]]);
      await settle();
      for (const tile of wanted.water)
        assert.notEqual(tiles.water(tile.z, tile.x, tile.y), null);
      for (const tile of wanted.seaMarks)
        assert.notEqual(tiles.seamark(tile.z, tile.x, tile.y), null);
    }
  }
});

test('sea-mark tiles are asked for only while Sea Marks is on', async () => {
  const { tiles, seamark, changes } = cache();
  const view = { ...SHIP, rangeNm: 3 };
  assert.deepEqual(tiles.want({ ...view, seaMarks: false }).seaMarks, []);
  assert.equal(seamark.requests.length, 0);
  const wanted = tiles.want({ ...view, seaMarks: true });
  assert.equal(wanted.seaMarks.length, wanted.water.length);
  assert.equal(seamark.requests.length, wanted.water.length);
  const image = { width: 256, height: 256 };
  const [first] = seamark.requests;
  first.resolve(image);
  await settle();
  assert.equal(tiles.seamark(first.z, first.x, first.y) === image, true);
  assert.equal(changes(), 1);
  // Turned off while the rest are in flight: they land unreported.
  tiles.want({ ...view, seaMarks: false });
  seamark.requests[1].resolve(image);
  await settle();
  assert.equal(changes(), 1);
});

test('the cache keeps at most maxTiles, evicting the oldest', async () => {
  const { tiles, water } = cache({ maxTiles: 4 });
  tiles.want({ ...SHIP, rangeNm: 3, seaMarks: false });
  const first = water.requests.slice(0, 4);
  for (const request of first) request.resolve([[0, 0, 1, 0, 1, 1]]);
  await settle();
  // Moved off: the old tiles are no longer wanted.
  tiles.want({ latitude: 0, longitude: 0, rangeNm: 3, seaMarks: false });
  const fresh = water.requests.at(-1);
  fresh.resolve([[0, 0, 1, 0, 1, 1]]);
  await settle();
  assert.equal(tiles.water(first[0].z, first[0].x, first[0].y), null);
  assert.notEqual(tiles.water(fresh.z, fresh.x, fresh.y), null);
  assert.notEqual(tiles.water(first[3].z, first[3].x, first[3].y), null);
});

test('without a position nothing is asked for', () => {
  const { tiles, water } = cache();
  tiles.want({ latitude: NaN, longitude: 10, rangeNm: 3, seaMarks: true });
  assert.equal(water.requests.length, 0);
});

/** Zig-zag encode a geometry parameter. */
const zigzag = (n) => (n << 1) ^ (n >> 31);

/**
 * A ring's MoveTo, LineTo and ClosePath commands. The cursor carries on
 * from the feature's last ring, as the format has it.
 */
function ringCommands(points, cursor) {
  const out = [];
  points.forEach(([x, y], index) => {
    if (index === 0) out.push(9);
    else if (index === 1) out.push(2 | ((points.length - 1) << 3));
    out.push(zigzag(x - cursor.x), zigzag(y - cursor.y));
    cursor.x = x;
    cursor.y = y;
  });
  out.push(15);
  return out;
}

/** A one-layer vector tile: a water square with a square hole, and a line. */
function waterTile() {
  const tile = new PbfWriter();
  const layer = new PbfWriter();
  layer.writeVarintField(15, 2);
  layer.writeStringField(1, 'water');
  const polygon = new PbfWriter();
  const cursor = { x: 0, y: 0 };
  polygon.writeVarintField(3, 3);
  polygon.writePackedVarint(4, [
    ...ringCommands(
      [
        [0, 0],
        [4096, 0],
        [4096, 4096],
        [0, 4096],
      ],
      cursor,
    ),
    ...ringCommands(
      [
        [1024, 1024],
        [1024, 2048],
        [2048, 2048],
        [2048, 1024],
      ],
      cursor,
    ),
  ]);
  layer.writeBytesField(2, polygon.finish());
  const line = new PbfWriter();
  line.writeVarintField(3, 2);
  line.writePackedVarint(4, [9, 0, 0, 2 | (1 << 3), zigzag(100), zigzag(100)]);
  layer.writeBytesField(2, line.finish());
  layer.writeVarintField(5, 4096);
  tile.writeBytesField(3, layer.finish());
  return tile.finish();
}

test('water polygons decode to rings of tile fractions, holes included', () => {
  const rings = decodeOpenFreeMapWater(waterTile(), 13, 4757, 3061);
  assert.equal(rings.length, 2, 'the outer ring and the hole; no line');
  assert.deepEqual(rings[0].slice(0, 8), [0, 0, 1, 0, 1, 1, 0, 1]);
  assert.deepEqual(rings[1].slice(0, 4), [0.25, 0.25, 0.25, 0.5]);
});

test('water rings are thinned to under a pixel, their winding kept', () => {
  // A square whose top edge has 200 points within a hair of the line.
  const tile = new PbfWriter();
  const layer = new PbfWriter();
  layer.writeVarintField(15, 2);
  layer.writeStringField(1, 'water');
  const top = Array.from({ length: 200 }, (_, i) => [
    i * 20,
    i % 2, // 1/4096 of a tile off the line, far under the tolerance
  ]);
  const polygon = new PbfWriter();
  polygon.writeVarintField(3, 3);
  polygon.writePackedVarint(
    4,
    ringCommands([...top, [4096, 0], [4096, 4096], [0, 4096]], {
      x: 0,
      y: 0,
    }),
  );
  layer.writeBytesField(2, polygon.finish());
  layer.writeVarintField(5, 4096);
  tile.writeBytesField(3, layer.finish());
  const [ring] = decodeOpenFreeMapWater(tile.finish(), 13, 4757, 3061);
  assert.ok(ring.length <= 12, `${ring.length / 2} points left`);
  let area = 0;
  for (let i = 0; i + 3 < ring.length; i += 2)
    area += ring[i] * ring[i + 3] - ring[i + 2] * ring[i + 1];
  assert.ok(area > 0.9, 'still the clockwise square');
});

test('the fetchers read water through the OpenFreeMap TileJSON and sea marks from OpenSeaMap', async () => {
  const urls = [];
  const { fetchWater, loadSeamark } = createChartTileSources({
    fetchImpl: async (url) => {
      urls.push(String(url));
      if (String(url).endsWith('/planet'))
        return Response.json({
          tiles: ['https://tiles.openfreemap.org/planet/v1/{z}/{x}/{y}.pbf'],
        });
      if (String(url).endsWith('.pbf')) return new Response(waterTile());
      return new Response(new Uint8Array([137, 80, 78, 71]));
    },
    decodeImage: async (blob) => ({ decoded: blob.size }),
  });
  assert.deepEqual(urls, [], 'no request before a tile is asked for');
  const rings = await fetchWater(13, 4757, 3061);
  assert.equal(rings.length, 2);
  assert.deepEqual(urls, [
    'https://tiles.openfreemap.org/planet',
    'https://tiles.openfreemap.org/planet/v1/13/4757/3061.pbf',
  ]);
  const image = await loadSeamark(13, 4757, 3061);
  assert.equal(
    urls.at(-1),
    'https://tiles.openseamap.org/seamark/13/4757/3061.png',
  );
  assert.equal(image.decoded, 4);
});

test('a water tile that fails with the TileJSON says the source is down', async () => {
  const { fetchWater } = createChartTileSources({
    fetchImpl: async () => new Response('busy', { status: 503 }),
  });
  await assert.rejects(fetchWater(13, 4757, 3061), (error) => {
    assert.equal(error.sourceDown, true);
    return true;
  });
});
