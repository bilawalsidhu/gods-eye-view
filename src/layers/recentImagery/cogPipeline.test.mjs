/**
 * Sentinel-2 tiles end to end: the renderer's `fetchTile` → the real COG
 * client → the worker's real handler, run in process over fake GeoTIFFs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createCogClient } from './cogClient.js';
import { createCogHandler, createCogOpener } from './cogWorker.js';
import { createRecentImageryRenderer } from './rendering.js';
import { creditFor, gibsTemplate } from './model.js';
import {
  encodePng,
  decodePng,
  fakeImage,
  fakeTiff,
  utmScene,
  tileAt,
  settle,
  tiffEndingAt,
  serveRanges,
} from './testDoubles.mjs';
import { tileToBBox } from '../../data/tomtomTiles.js';
import { fakeGlobePort } from '../../testSupport/fakeGlobePort.mjs';

const TILE_SIZE = 256;
/**
 * A square UTM scene of `sizeM` metres centred on a point, as a STAC granule
 * (footprint from its corners) and its GeoTIFF.
 */
function scene({ id, epsg, lon, lat, sizeM, pixelSize, colour, gate }) {
  const { origin, ring } = utmScene({ epsg, lon, lat, sizeM });
  const url = `https://example.test/${id}/TCI.tif`;
  return {
    granule: {
      id,
      product: 'S2',
      epsg,
      footprints: [ring],
      assets: { visual: url },
    },
    url,
    tiff: fakeTiff([
      fakeImage({
        height: sizeM / pixelSize,
        width: sizeM / pixelSize,
        resolution: [pixelSize, -pixelSize, 0],
        origin,
        bands: colour,
        gate,
      }),
    ]),
  };
}

/**
 * `createWorker` for the COG client: a worker in this process around the
 * real handler. Messages are cloned and answered on later turns, as across
 * a thread. Tests can supply an encoder or read the raw RGBA directly.
 */
function inProcessWorker(
  scenes,
  open,
  encodePng = async (rgba) => rgba.slice().buffer,
) {
  const tiffs = new Map(scenes.map(({ url, tiff }) => [url, tiff]));
  return () => {
    const worker = {
      onmessage: null,
      onerror: null,
      postMessage(message) {
        const copy = structuredClone(message);
        setTimeout(() => void handler.handle(copy), 0);
      },
      terminate() {},
    };
    const handler = createCogHandler({
      open:
        open ??
        (async (url) => {
          const tiff = tiffs.get(url);
          if (!tiff) throw new Error(`no ${url}`);
          return tiff;
        }),
      encodePng,
      post: (message) =>
        setTimeout(() => worker.onmessage?.({ data: message }), 0),
    });
    return worker;
  };
}

/** The renderer on a fake globe, its COG client on an in-process worker. */
function pipeline(scenes, { maxTileRequests, open, encodePng } = {}) {
  const cog = createCogClient({
    createWorker: inProcessWorker(scenes, open, encodePng),
  });
  const renderer = createRecentImageryRenderer({
    maxTileRequests,
    tileTemplate: gibsTemplate,
    creditFor,
    cog,
  });
  const globe = fakeGlobePort();
  renderer.rebind({ collection: {}, kind: 'globe', globe });
  return { renderer, globe, cog };
}

/** The renderer contract's tile (`{ x, y, level }`) holding a point. */
function globeTile(lon, lat, level) {
  const { x, y } = tileAt(lon, lat, level);
  return { x, y, level };
}

/** The centre pixel of a tile answer's RGBA bytes. */
function centre(answer) {
  assert.ok(answer.bytes instanceof ArrayBuffer, 'the tile has bytes');
  assert.equal(answer.contentType, 'image/png');
  const o = ((TILE_SIZE / 2) * TILE_SIZE + TILE_SIZE / 2) * 4;
  return [...new Uint8Array(answer.bytes, o, 4)];
}

const fetchTile = (layer, tile, signal = new AbortController().signal) =>
  layer.spec.fetchTile({ tile, url: layer.spec.url, signal });

const day = (key, scenes) => ({
  key: `S2:${key}`,
  product: 'S2',
  day: key,
  granules: scenes.map((s) => s.granule),
});

// Qatar, UTM zone 39 N.
const QATAR = { west: 51.45, south: 25.25, east: 51.55, north: 25.35 };

test('a Sentinel-2 tile asked for by the renderer is drawn by the worker', async () => {
  const doha = scene({
    id: 'doha',
    epsg: 32639,
    lon: 51.5,
    lat: 25.3,
    sizeM: 5000,
    pixelSize: 50,
    colour: [10, 20, 30],
  });
  const { renderer, globe, cog } = pipeline([doha]);
  try {
    assert.equal(
      renderer.showSlot('a', day('2026-12-01', [doha]), QATAR),
      true,
    );
    const answer = await fetchTile(globe.layers[0], globeTile(51.5, 25.3, 14));
    assert.deepEqual(centre(answer), [10, 20, 30, 255]);
  } finally {
    cog.destroy();
  }
});

test('a dateline box draws zone 60 and zone 1 scenes on both sides of 180°', async () => {
  const box = { west: 179.6, south: -17.9, east: -179.6, north: -17.6 };
  // Zone 60 S reaches past 180°; zone 1 S lies east of it.
  const zone60 = scene({
    id: 'zone60',
    epsg: 32760,
    lon: 179.95,
    lat: -17.75,
    sizeM: 30000,
    pixelSize: 100,
    colour: [200, 0, 0],
  });
  const zone1 = scene({
    id: 'zone1',
    epsg: 32701,
    lon: -179.75,
    lat: -17.75,
    sizeM: 30000,
    pixelSize: 100,
    colour: [0, 0, 200],
  });
  const { renderer, globe, cog } = pipeline([zone60, zone1]);
  try {
    assert.equal(
      renderer.showSlot('a', day('2026-12-01', [zone60, zone1]), box),
      true,
    );
    assert.equal(globe.layers.length, 2, 'one layer per side of 180°');
    const west = globe.layers.find((l) => l.spec.rectangle.west > 0);
    const east = globe.layers.find((l) => l.spec.rectangle.west < 0);
    const red = [200, 0, 0, 255];
    assert.deepEqual(
      centre(await fetchTile(west, globeTile(179.9, -17.75, 14))),
      red,
    );
    assert.deepEqual(
      centre(await fetchTile(east, globeTile(-179.97, -17.75, 14))),
      red,
      'the zone 60 scene draws east of 180°',
    );
    assert.deepEqual(
      centre(await fetchTile(east, globeTile(-179.7, -17.75, 14))),
      [0, 0, 200, 255],
    );
  } finally {
    cog.destroy();
  }
});

test("a replaced day's pending tile is cancelled and frees its slot", async () => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const first = scene({
    id: 'first',
    epsg: 32639,
    lon: 51.5,
    lat: 25.3,
    sizeM: 5000,
    pixelSize: 50,
    colour: [1, 100, 1],
    gate,
  });
  const second = scene({
    id: 'second',
    epsg: 32639,
    lon: 51.5,
    lat: 25.3,
    sizeM: 5000,
    pixelSize: 50,
    colour: [100, 1, 1],
  });
  const { renderer, globe, cog } = pipeline([first, second], {
    maxTileRequests: 1,
  });
  try {
    const tile = globeTile(51.5, 25.3, 14);
    renderer.showSlot('a', day('2026-12-01', [first]), QATAR);
    const dayOne = globe.layers[0];
    const pending = dayOne.request(tile, (signal) =>
      fetchTile(dayOne, tile, signal),
    );
    await settle();
    renderer.showSlot('a', day('2026-12-02', [second]), QATAR);
    assert.equal(dayOne.removed, true);
    const dayTwo = globe.layers[0];
    assert.notEqual(dayTwo, dayOne);
    assert.deepEqual(await pending, { missing: true });
    const admitted = dayTwo.request(tile, () => fetchTile(dayTwo, tile));
    assert.notEqual(admitted, undefined);
    assert.deepEqual(centre(await admitted), [100, 1, 1, 255]);
    release();
  } finally {
    cog.destroy();
  }
});

test('a byte-backed GeoTIFF is drawn through the production opener', async () => {
  const params = {
    id: 'strip',
    epsg: 32639,
    lon: 51.5,
    lat: 25.3,
    sizeM: 4800,
    pixelSize: 300,
    colour: [10, 20, 30],
  };
  const sample = scene(params);
  const bytes = tiffEndingAt(65536, utmScene(params).origin);
  const open = createCogOpener({
    // The browser can read the 206 body even when CORS hides Content-Range.
    fetchImpl: serveRanges({ [sample.url]: bytes }, { exposeRange: false }),
  });
  const { renderer, globe, cog } = pipeline([sample], { open, encodePng });
  try {
    renderer.showSlot('a', day('2026-12-01', [sample]), QATAR);
    // Node has no OffscreenCanvas. Encode the worker's RGBA as a PNG and read it back.
    const tile = globeTile(params.lon, params.lat, 12);
    const answer = await fetchTile(globe.layers[0], tile);
    assert.equal(answer.contentType, 'image/png');
    const { width, height, rgba } = decodePng(answer.bytes);
    assert.equal(width, 256);
    assert.equal(height, 256);
    const { west, east, north, south } = tileToBBox(tile.level, tile.x, tile.y);
    const col = Math.floor(((params.lon - west) / (east - west)) * width);
    const row = Math.floor(((north - params.lat) / (north - south)) * height);
    const offset = (row * width + col) * 4;
    assert.deepEqual([...rgba.subarray(offset, offset + 4)], [10, 20, 30, 255]);
    const cornerX = col < width / 2 ? width - 1 : 0;
    const cornerY = row < height / 2 ? height - 1 : 0;
    assert.equal(rgba[(cornerY * width + cornerX) * 4 + 3], 0);
  } finally {
    cog.destroy();
  }
});
