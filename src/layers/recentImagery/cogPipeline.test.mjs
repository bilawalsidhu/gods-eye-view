/**
 * Sentinel-2 tiles end to end: the renderer's `fetchTile` → the real COG
 * client → the worker's real handler, run in process over fake GeoTIFFs.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createCogClient } from './cogClient.js';
import { createCogHandler } from './cogWorker.js';
import { createRecentImageryRenderer } from './rendering.js';
import { creditFor, gibsTemplate } from './model.js';
import { lonLatToUtm, utmFromEpsg, utmToLonLat } from './utm.js';
import { fakeGlobePort } from '../../testSupport/fakeGlobePort.mjs';

const TILE_SIZE = 256;
const later = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * A one-level GeoTIFF of one colour; reads wait for `gate` when given.
 * @param {{ width: number, pixelSize: number, origin: number[],
 *   colour: number[], gate?: Promise<void> }} options
 */
function fakeTiff({ width, pixelSize, origin, colour, gate }) {
  const image = {
    getWidth: () => width,
    fileDirectory: { ImageLength: width },
    getResolution: () => [pixelSize, -pixelSize, 0],
    getOrigin: () => [...origin, 0],
    getGeoKeys: () => ({ GTRasterTypeGeoKey: 1 }),
    async readRasters({ window, signal }) {
      await gate;
      signal?.throwIfAborted();
      const w = window[2] - window[0];
      const h = window[3] - window[1];
      const out = colour.map((v) => new Uint8Array(w * h).fill(v));
      out.width = w;
      out.height = h;
      return out;
    },
  };
  return { getImageCount: async () => 1, getImage: async () => image };
}

/**
 * A square UTM scene of `sizeM` metres centred on a point, as a STAC granule
 * (footprint from its corners) and its GeoTIFF.
 */
function scene({ id, epsg, lon, lat, sizeM, pixelSize, colour, gate }) {
  const utm = utmFromEpsg(epsg);
  const [cx, cy] = lonLatToUtm(lon, lat, utm);
  const origin = [cx - sizeM / 2, cy + sizeM / 2];
  const ring = [
    [0, 0],
    [sizeM, 0],
    [sizeM, sizeM],
    [0, sizeM],
    [0, 0],
  ].map(([dx, dy]) => utmToLonLat(origin[0] + dx, origin[1] - dy, utm));
  const url = `https://example.test/${id}/TCI.tif`;
  return {
    granule: {
      id,
      product: 'S2',
      epsg,
      footprint: ring,
      footprints: [ring],
      assets: { visual: url },
    },
    url,
    tiff: fakeTiff({
      width: sizeM / pixelSize,
      pixelSize,
      origin,
      colour,
      gate,
    }),
  };
}

/**
 * `createWorker` for the COG client: a worker in this process around the
 * real handler. Messages are cloned and answered on later turns, as across
 * a thread; PNG encoding is the raw RGBA, so a test can read pixels back.
 */
function inProcessWorker(scenes) {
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
      open: async (url) => {
        const tiff = tiffs.get(url);
        if (!tiff) throw new Error(`no ${url}`);
        return tiff;
      },
      encodePng: async (rgba) => rgba.slice().buffer,
      post: (message) =>
        setTimeout(() => worker.onmessage?.({ data: message }), 0),
    });
    return worker;
  };
}

/** The renderer on a fake globe, its COG client on an in-process worker. */
function pipeline(scenes) {
  const cog = createCogClient({ createWorker: inProcessWorker(scenes) });
  const renderer = createRecentImageryRenderer({
    tileTemplate: gibsTemplate,
    creditFor,
    cog,
  });
  const globe = fakeGlobePort();
  renderer.rebind({ collection: {}, kind: 'globe', globe });
  return { renderer, globe, cog };
}

/** The renderer contract's tile (`{ x, y, level }`) holding a point. */
function tileAt(lon, lat, level) {
  const n = 2 ** level;
  const rad = (lat * Math.PI) / 180;
  return {
    x: Math.floor(((lon + 180) / 360) * n),
    y: Math.floor(
      ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n,
    ),
    level,
  };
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
    const answer = await fetchTile(globe.layers[0], tileAt(51.5, 25.3, 14));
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
      centre(await fetchTile(west, tileAt(179.9, -17.75, 14))),
      red,
    );
    assert.deepEqual(
      centre(await fetchTile(east, tileAt(-179.97, -17.75, 14))),
      red,
      'the zone 60 scene draws east of 180°',
    );
    assert.deepEqual(
      centre(await fetchTile(east, tileAt(-179.7, -17.75, 14))),
      [0, 0, 200, 255],
    );
  } finally {
    cog.destroy();
  }
});

test("a day's tile answered after the next day is shown never reaches that day's layer", async () => {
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
  const { renderer, globe, cog } = pipeline([first, second]);
  try {
    const tile = tileAt(51.5, 25.3, 14);
    renderer.showSlot('a', day('2026-12-01', [first]), QATAR);
    const dayOne = globe.layers[0];
    let dayOneAnswer = null;
    const pending = fetchTile(dayOne, tile).then((answer) => {
      dayOneAnswer = answer;
      return answer;
    });
    await later();
    renderer.showSlot('a', day('2026-12-02', [second]), QATAR);
    assert.equal(dayOne.removed, true);
    const dayTwo = globe.layers[0];
    assert.notEqual(dayTwo, dayOne);
    const dayTwoAnswer = await fetchTile(dayTwo, tile);
    assert.equal(dayOneAnswer, null, 'day one is still being read');
    assert.deepEqual(centre(dayTwoAnswer), [100, 1, 1, 255]);
    release();
    // Day one's late answer goes to day one's own request only.
    assert.deepEqual(centre(await pending), [1, 100, 1, 255]);
    assert.deepEqual(centre(await fetchTile(dayTwo, tile)), [100, 1, 1, 255]);
  } finally {
    cog.destroy();
  }
});
