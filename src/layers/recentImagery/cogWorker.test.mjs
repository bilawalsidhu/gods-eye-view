import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';

import {
  createCogHandler,
  createCogOpener,
  createOpenCache,
  readWindow,
  levelsOf,
  tileSlices,
} from './cogWorker.js';
import { exportGeometry, footerLayout } from './cogTiles.js';
import { REFLECTANCE_LUT } from './tone.js';
import { boxFromPin } from './model.js';
import {
  fakeImage,
  fakeTiff,
  serveRanges,
  tileAt,
  tiffEndingAt,
  utmScene,
} from './testDoubles.mjs';
import { fromArrayBuffer } from 'geotiff';
import { turns, until } from '../../testSupport/until.mjs';

const GRANULE = {
  id: 'S2B_39RWJ_20261201_0_L2A',
  product: 'S2',
  epsg: 32639,
  footprints: [
    [
      [51, 25],
      [52, 25],
      [52, 26],
      [51, 25],
    ],
  ],
  assets: { visual: 'https://example.test/TCI.tif' },
};

test('a granule becomes a scene with every level of its GeoTIFF', async () => {
  // A Sentinel-2 10 m COG: overviews are not exactly halves.
  const images = [
    fakeImage({
      width: 10980,
      height: 10980,
      origin: [499980, 2800020, 0],
    }),
    fakeImage({ width: 5490, height: 5490, subfileType: 1 }),
    fakeImage({ width: 2745, height: 2745, subfileType: 1 }),
    fakeImage({ width: 1373, height: 1373, subfileType: 1 }),
  ];
  const scene = await levelsOf(fakeTiff(images));
  assert.equal(scene.epsg, null);
  assert.equal(scene.levels.length, 4);
  assert.deepEqual(
    scene.levels.map((l) => l.width),
    [10980, 5490, 2745, 1373],
  );
  assert.deepEqual(
    scene.levels.map((l) => l.height),
    [10980, 5490, 2745, 1373],
  );
  assert.equal(scene.levels[0].pixelSize, 10);
  assert.equal(scene.levels[1].pixelSize, 20);
  assert.equal(scene.levels[2].pixelSize, 40);
  assert.ok(Math.abs(scene.levels[3].pixelSize - 79.9709) < 1e-4);
  for (const [i, level] of scene.levels.entries()) {
    assert.deepEqual(level.origin, [499980, 2800020]);
    assert.equal(level.image, images[i]);
  }
});

test('a PixelIsPoint GeoTIFF origin moves to the pixel corner', async () => {
  const images = [
    fakeImage({
      width: 100,
      height: 100,
      origin: [500005, 2800015, 0],
      geoKeys: { GTRasterTypeGeoKey: 2 },
    }),
  ];
  const scene = await levelsOf(fakeTiff(images));
  assert.deepEqual(scene.levels[0].origin, [500000, 2800020]);
});

test('mask images are not levels', async () => {
  const images = [
    fakeImage({ width: 100, height: 100 }),
    fakeImage({ width: 100, height: 100, subfileType: 4 }),
    fakeImage({ width: 50, height: 50, subfileType: 1 }),
  ];
  const scene = await levelsOf(fakeTiff(images));
  assert.deepEqual(
    scene.levels.map((l) => l.width),
    [100, 50],
  );
});

test('readWindow reads the native window with no resampling', async () => {
  const image = fakeImage({ width: 100, height: 100 });
  const scene = { levels: [{ image }] };
  const controller = new AbortController();
  const result = await readWindow(scene, {
    overview: 0,
    window: [10, 20, 14, 23],
    width: 4,
    height: 3,
    signal: controller.signal,
  });
  assert.equal(result.width, 4);
  assert.equal(result.height, 3);
  assert.equal(result.bands.length, 3);
  assert.equal(result.bands[2][0], 3);
  const [options] = image.reads;
  assert.deepEqual(options.window, [10, 20, 14, 23]);
  assert.equal(options.interleave, false);
  assert.equal(options.signal, controller.signal);
  assert.equal('width' in options, false);
  assert.equal('height' in options, false);
});

test('the open cache keeps 24 GeoTIFFs by URL, least recent out', async () => {
  // Eight scenes of a day, each a TCI or three bands.
  const opened = [];
  const open = async (url) => {
    opened.push(url);
    return { url };
  };
  const cache = createOpenCache(open);
  for (let i = 0; i < 24; i++) await cache(`u${i}`);
  assert.equal(opened.length, 24);
  assert.equal((await cache('u0')).url, 'u0');
  assert.equal(opened.length, 24, 'a cached URL is not opened again');
  await cache('u24'); // evicts u1, the least recently used
  await cache('u0');
  assert.equal(opened.length, 25);
  await cache('u1');
  assert.equal(opened.length, 26);
});

test('a failed open is not cached', async () => {
  let fail = true;
  let calls = 0;
  const cache = createOpenCache(async () => {
    calls++;
    if (fail) throw new Error('HTTP 503');
    return {};
  });
  await assert.rejects(cache('u'), /HTTP 503/);
  fail = false;
  await cache('u');
  assert.equal(calls, 2);
});

// Qatar, UTM zone 39 N: a 5 km scene of 50 m pixels around a point.
const LON = 51.5;
const LAT = 25.3;

function qatarGranule(url, bands = [10, 20, 30]) {
  const { origin, ring } = utmScene({
    epsg: 32639,
    lon: LON,
    lat: LAT,
    sizeM: 5000,
  });
  const tiff = fakeTiff([
    fakeImage({
      width: 100,
      height: 100,
      resolution: [50, -50, 0],
      origin: [...origin, 0],
      bands,
    }),
  ]);
  return {
    granule: {
      ...GRANULE,

      footprints: [ring],
      assets: { visual: url },
    },
    tiff,
  };
}

function handlerWith(tiffs) {
  const posts = [];
  const encoded = [];
  const opened = [];
  const handler = createCogHandler({
    open: async (url) => {
      opened.push(url);
      if (!tiffs[url]) throw new Error(`no ${url}`);
      return tiffs[url];
    },
    encodePng: async (rgba, width, height) => {
      encoded.push({ rgba, width, height });
      return new ArrayBuffer(8);
    },
    post: (message, transfer) => posts.push({ message, transfer }),
  });
  return { handler, posts, encoded, opened };
}

test('a tile request draws the scenes and posts PNG bytes', async () => {
  const { granule, tiff } = qatarGranule('https://example.test/a.tif');
  const { handler, posts, encoded } = handlerWith({
    'https://example.test/a.tif': tiff,
  });
  await handler.handle({
    id: 7,
    type: 'tile',
    tile: tileAt(LON, LAT, 14),
    scenes: [granule],
  });
  assert.equal(posts.length, 1);
  const { message, transfer } = posts[0];
  assert.equal(message.id, 7);
  assert.equal(message.ok, true);
  assert.equal(message.drawn, true);
  assert.ok(message.bytes instanceof ArrayBuffer);
  assert.deepEqual(transfer, [message.bytes]);
  assert.equal(encoded[0].width, 256);
  assert.equal(encoded[0].height, 256);
  // The middle of the tile is inside the scene: its colour came through.
  const o = (128 * 256 + 128) * 4;
  assert.deepEqual([...encoded[0].rgba.subarray(o, o + 4)], [10, 20, 30, 255]);
});

/**
 * A Qatar scene with its TCI and three reflectance band GeoTIFFs, keyed by
 * URL, and its granule (cloud 2%, with a preview).
 */
function brightScene(name, { bands = [3500, 1000, 500], ...band } = {}) {
  const tci = qatarGranule(`https://example.test/${name}/TCI.tif`);
  const { origin } = utmScene({ epsg: 32639, lon: LON, lat: LAT, sizeM: 5000 });
  const tiffs = { [tci.granule.assets.visual]: tci.tiff };
  const assets = { ...tci.granule.assets };
  for (const [i, key] of ['red', 'green', 'blue'].entries()) {
    const url = `https://example.test/${name}/${key}.tif`;
    assets[key] = url;
    if (band.missing === key) continue;
    tiffs[url] = fakeTiff([
      fakeImage({
        width: 100,
        height: 100,
        resolution: [50, -50, 0],
        origin: [...origin, 0],
        bands: [bands[i]],
        uint16: true,
        fail: band.failRead === key ? 'HTTP 500' : undefined,
      }),
    ]);
  }
  assets.thumbnail = `https://example.test/${name}/preview.jpg`;
  return { granule: { ...tci.granule, cloud: 2, assets }, tiffs };
}

/** handlerWith, its previews answering a clipped share (or throwing). */
function toneHandler(tiffs, previewShare, options = {}) {
  const posts = [];
  const encoded = [];
  const opened = [];
  const previews = [];
  const handler = createCogHandler({
    open: async (url) => {
      opened.push(url);
      if (!tiffs[url]) throw new Error(`no ${url}`);
      return tiffs[url];
    },
    previewShare: async (url, signal) => {
      previews.push(url);
      return previewShare(url, signal);
    },
    ...options,
    encodePng: async (rgba, width, height) => {
      encoded.push({ rgba, width, height });
      return new ArrayBuffer(8);
    },
    post: (message, transfer) => posts.push({ message, transfer }),
  });
  const centre = async (scenes) => {
    await handler.handle({
      id: posts.length,
      type: 'tile',
      tile: tileAt(LON, LAT, 14),
      scenes,
    });
    const o = (128 * 256 + 128) * 4;
    return [...encoded.at(-1).rgba.subarray(o, o + 4)];
  };
  return { handler, posts, encoded, opened, previews, centre };
}

const KNEED = [
  REFLECTANCE_LUT[3500],
  REFLECTANCE_LUT[1000],
  REFLECTANCE_LUT[500],
  255,
];

test('a day whose previews clip beyond their cloud is drawn from the bands', async () => {
  const { granule, tiffs } = brightScene('doha');
  const { centre, opened, previews } = toneHandler(tiffs, () => 37.2);
  assert.deepEqual(await centre([granule]), KNEED);
  assert.deepEqual(previews, [granule.assets.thumbnail]);
  assert.ok(!opened.includes(granule.assets.visual), 'the TCI is not read');
  await centre([granule]);
  assert.equal(previews.length, 1, 'a preview is measured once');
});

test('an ordinary day stays on the TCI and never opens a band', async () => {
  const { granule, tiffs } = brightScene('paris');
  const { centre, opened } = toneHandler(tiffs, () => 5);
  assert.deepEqual(await centre([granule]), [10, 20, 30, 255]);
  assert.deepEqual(opened, [granule.assets.visual]);
});

test('a preview that fails to load leaves the day on the TCI', async () => {
  const { granule, tiffs } = brightScene('doha');
  const { centre } = toneHandler(tiffs, () => {
    throw new Error('HTTP 403');
  });
  assert.deepEqual(await centre([granule]), [10, 20, 30, 255]);
});

test('one bright scene puts the whole day on the bands', async () => {
  const desert = brightScene('desert');
  const coast = brightScene('coast', { bands: [800, 800, 800] });
  const { centre } = toneHandler({ ...desert.tiffs, ...coast.tiffs }, (url) =>
    url.includes('desert') ? 60 : 3,
  );
  // The coast is newer and on top: drawn from its bands as well.
  const grey = REFLECTANCE_LUT[800];
  assert.deepEqual(await centre([coast.granule, desert.granule]), [
    grey,
    grey,
    grey,
    255,
  ]);
});

test('a scene with no bands listed is drawn from its TCI on a bright day', async () => {
  const desert = brightScene('desert');
  const { visual, thumbnail } = desert.granule.assets;
  const tciOnly = { ...desert.granule, assets: { visual, thumbnail } };
  const { centre } = toneHandler(desert.tiffs, () => 90);
  assert.deepEqual(await centre([tciOnly]), [10, 20, 30, 255]);
});

test('one qualifying preview starts the bands without waiting for a stalled neighbour', async () => {
  const desert = brightScene('desert');
  const coast = brightScene('coast');
  const stalled = new Promise(() => {});
  const { centre } = toneHandler({ ...desert.tiffs, ...coast.tiffs }, (url) =>
    url.includes('desert') ? 60 : stalled,
  );
  // Drawn before the next turn of the event loop: nothing waits on the stall.
  const late = new Promise((resolve) => setImmediate(resolve, 'late'));
  assert.deepEqual(
    await Promise.race([centre([coast.granule, desert.granule]), late]),
    KNEED,
  );
});

test('a preview that never answers is given up and the day stays on the TCI', async (t) => {
  // The preview deadline runs out only when the test moves the clock.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { granule, tiffs } = brightScene('doha');
  const { centre, previews } = toneHandler(tiffs, () => new Promise(() => {}), {
    previewDeadlineMs: 20,
  });
  let drawn = null;
  const pending = centre([granule]).then((value) => (drawn = value));
  await until(() => previews.length === 1);
  t.mock.timers.tick(19);
  await turns();
  assert.equal(drawn, null, 'still waiting on the preview');
  t.mock.timers.tick(1);
  await pending;
  assert.deepEqual(drawn, [10, 20, 30, 255]);
});

test('a cancelled tile does not wait for the previews of its day', async () => {
  const { granule, tiffs } = brightScene('doha');
  const { handler, posts } = toneHandler(tiffs, () => new Promise(() => {}));
  const tile = handler.handle({
    id: 7,
    type: 'tile',
    tile: tileAt(LON, LAT, 14),
    scenes: [granule],
  });
  await handler.handle({ id: 7, type: 'cancel' });
  // Settled before the next turn of the event loop: no preview is waited on.
  const late = new Promise((resolve) => setImmediate(resolve, 'late'));
  assert.notEqual(await Promise.race([tile, late]), 'late');
  assert.equal(posts.find((p) => p.message.id === 7)?.message.ok, false);
});

test('every tile of a day keeps the tone it started with after a preview fails once', async () => {
  const { granule, tiffs } = brightScene('doha');
  let calls = 0;
  const { centre } = toneHandler(tiffs, () => {
    calls += 1;
    if (calls === 1) throw new Error('HTTP 503');
    return 37.2;
  });
  const first = await centre([granule]);
  assert.deepEqual(await centre([granule]), first);
});

test('a band that fails to open or read falls back to the TCI', async () => {
  for (const band of [{ missing: 'green' }, { failRead: 'blue' }]) {
    const { granule, tiffs } = brightScene('doha', band);
    const { centre, posts } = toneHandler(tiffs, () => 37.2);
    assert.deepEqual(await centre([granule]), [10, 20, 30, 255], band);
    assert.equal(posts.at(-1).message.ok, true);
  }
});

/**
 * A Qatar scene with its TCI, a 10 m-grid NIR band (100 px of 50 m) and a
 * 20 m-grid SWIR band (50 px of 100 m), keyed by URL, and its granule.
 */
function bandScene(name, { nir = 3000, swir16 = 1000 } = {}) {
  const tci = qatarGranule(`https://example.test/${name}/TCI.tif`);
  const { origin } = utmScene({ epsg: 32639, lon: LON, lat: LAT, sizeM: 5000 });
  const tiffs = { [tci.granule.assets.visual]: tci.tiff };
  const assets = { ...tci.granule.assets };
  for (const [key, value, width, pixel] of [
    ['nir', nir, 100, 50],
    ['swir16', swir16, 50, 100],
  ]) {
    const url = `https://example.test/${name}/${key}.tif`;
    assets[key] = url;
    tiffs[url] = fakeTiff([
      fakeImage({
        width,
        height: width,
        resolution: [pixel, -pixel, 0],
        origin: [...origin, 0],
        bands: [value],
        uint16: true,
      }),
    ]);
  }
  return { granule: { ...tci.granule, assets }, tiffs };
}

const NDBI = Object.freeze({
  bands: ['swir16', 'nir'],
  op: 'nd',
  ramp: [
    [-1, '#000000'],
    [1, '#ffffff'],
  ],
});

test('a tile request without display draws as before', async () => {
  const { granule, tiffs } = bandScene('doha');
  const { centre, opened } = toneHandler(tiffs, () => 5);
  assert.deepEqual(await centre([granule]), [10, 20, 30, 255]);
  assert.deepEqual(opened, [granule.assets.visual], 'no band is opened');
});

test('a bands display draws the day from its bands, a 20 m band among them', async () => {
  const { granule, tiffs } = bandScene('doha');
  const { handler, encoded, opened, previews } = toneHandler(tiffs, () => 90);
  await handler.handle({
    id: 1,
    type: 'tile',
    tile: tileAt(LON, LAT, 14),
    scenes: [granule],
    display: NDBI,
  });
  const o = (128 * 256 + 128) * 4;
  // (1000 − 3000) / 4000 = −0.5: a quarter of the way from black to white.
  assert.deepEqual([...encoded[0].rgba.subarray(o, o + 4)], [64, 64, 64, 255]);
  assert.ok(!opened.includes(granule.assets.visual), 'the TCI is not read');
  assert.deepEqual(previews, [], 'the bright-day test is skipped');
});

test('a scene without the display’s bands draws its TCI', async () => {
  const { granule, tiffs } = bandScene('doha');
  const tciOnly = { ...granule, assets: { visual: granule.assets.visual } };
  const { handler, encoded } = toneHandler(tiffs, () => 5);
  await handler.handle({
    id: 1,
    type: 'tile',
    tile: tileAt(LON, LAT, 14),
    scenes: [tciOnly],
    display: NDBI,
  });
  const o = (128 * 256 + 128) * 4;
  assert.deepEqual([...encoded[0].rgba.subarray(o, o + 4)], [10, 20, 30, 255]);
});

test('a display naming a band the worker does not read is ignored', async () => {
  const { granule, tiffs } = bandScene('doha');
  const { handler, encoded, opened } = toneHandler(tiffs, () => 5);
  await handler.handle({
    id: 1,
    type: 'tile',
    tile: tileAt(LON, LAT, 14),
    scenes: [granule],
    display: { ...NDBI, bands: ['swir16', 'rededge1'] },
  });
  const o = (128 * 256 + 128) * 4;
  assert.deepEqual([...encoded[0].rgba.subarray(o, o + 4)], [10, 20, 30, 255]);
  assert.deepEqual(opened, [granule.assets.visual]);
});

test('levelsOf takes a 16-bit band only when asked for one', async () => {
  const band = () =>
    fakeTiff([fakeImage({ width: 100, height: 100, uint16: true })]);
  await assert.rejects(levelsOf(band()), /Unsupported COG samples/);
  const { levels } = await levelsOf(band(), undefined, { band: true });
  assert.equal(levels.length, 1);
  await assert.rejects(
    levelsOf(fakeTiff([fakeImage({ width: 100, height: 100 })]), undefined, {
      band: true,
    }),
    /Unsupported COG samples/,
  );
});

test('a tile with nothing drawn posts no bytes', async () => {
  const { granule, tiff } = qatarGranule('https://example.test/a.tif');
  const { handler, posts, encoded } = handlerWith({
    'https://example.test/a.tif': tiff,
  });
  await handler.handle({
    id: 1,
    type: 'tile',
    tile: tileAt(10, 50, 14),
    scenes: [granule],
  });
  assert.deepEqual(posts[0].message, {
    id: 1,
    ok: true,
    bytes: null,
    drawn: false,
  });
  assert.equal(encoded.length, 0);
});

test('a scene far from the tile is not opened', async () => {
  const { granule } = qatarGranule('https://example.test/missing.tif');
  const { handler, posts } = handlerWith({});
  await handler.handle({
    id: 2,
    type: 'tile',
    tile: tileAt(10, 50, 14),
    scenes: [granule],
  });
  assert.equal(posts[0].message.ok, true);
});

test('every scene failing answers with the error', async () => {
  const { granule } = qatarGranule('https://example.test/missing.tif');
  const { handler, posts } = handlerWith({});
  await handler.handle({
    id: 3,
    type: 'tile',
    tile: tileAt(LON, LAT, 14),
    scenes: [granule],
  });
  assert.equal(posts[0].message.ok, false);
  assert.match(posts[0].message.error, /missing\.tif/);
  assert.equal(posts[0].message.cancelled, undefined);
});

test('a scene that fails to open is skipped and the next one paints', async () => {
  const broken = qatarGranule('https://example.test/missing.tif').granule;
  const { granule, tiff } = qatarGranule('https://example.test/a.tif');
  const { handler, posts, encoded } = handlerWith({
    'https://example.test/a.tif': tiff,
  });
  await handler.handle({
    id: 10,
    type: 'tile',
    tile: tileAt(LON, LAT, 14),
    scenes: [broken, granule],
  });
  const { message } = posts[0];
  assert.equal(message.ok, true);
  assert.equal(message.drawn, true);
  const o = (128 * 256 + 128) * 4;
  assert.deepEqual([...encoded[0].rgba.subarray(o, o + 4)], [10, 20, 30, 255]);
});

test('a scene whose read fails is skipped and the next one paints', async () => {
  const first = qatarGranule('https://example.test/a.tif');
  const second = qatarGranule('https://example.test/b.tif');
  (await first.tiff.getImage(0)).readRasters = async () => {
    throw new Error('HTTP 500');
  };
  const { handler, posts } = handlerWith({
    'https://example.test/a.tif': first.tiff,
    'https://example.test/b.tif': second.tiff,
  });
  await handler.handle({
    id: 11,
    type: 'tile',
    tile: tileAt(LON, LAT, 14),
    scenes: [first.granule, second.granule],
  });
  assert.equal(posts[0].message.ok, true);
  assert.equal(posts[0].message.drawn, true);
});

test('a failed scene with nothing else drawn answers the error', async () => {
  // The only scene with data fails; the other meets the tile but is empty.
  const failing = qatarGranule('https://example.test/a.tif');
  (await failing.tiff.getImage(0)).readRasters = async () => {
    throw new Error('HTTP 500');
  };
  const empty = qatarGranule('https://example.test/b.tif', [0, 0, 0]);
  const { handler, posts } = handlerWith({
    'https://example.test/a.tif': failing.tiff,
    'https://example.test/b.tif': empty.tiff,
  });
  await handler.handle({
    id: 13,
    type: 'tile',
    tile: tileAt(LON, LAT, 14),
    scenes: [failing.granule, empty.granule],
  });
  assert.equal(posts[0].message.ok, false);
  assert.match(posts[0].message.error, /HTTP 500/);
});

test('scenes are opened only when the tile still needs them', async () => {
  const newest = qatarGranule('https://example.test/a.tif');
  const older = qatarGranule('https://example.test/missing.tif');
  const { handler, posts, opened } = handlerWith({
    'https://example.test/a.tif': newest.tiff,
  });
  await handler.handle({
    id: 14,
    type: 'tile',
    tile: tileAt(LON, LAT, 14),
    scenes: [newest.granule, older.granule],
  });
  assert.deepEqual(opened, ['https://example.test/a.tif']);
  assert.equal(posts[0].message.ok, true);
  assert.equal(posts[0].message.drawn, true);
});

test('cancel aborts a running request', async () => {
  const { granule, tiff } = qatarGranule('https://example.test/a.tif');
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const image = await tiff.getImage(0);
  const read = image.readRasters.bind(image);
  let reading = false;
  image.readRasters = async (options) => {
    reading = true;
    await gate;
    return read(options);
  };
  const { handler, posts } = handlerWith({
    'https://example.test/a.tif': tiff,
  });
  const running = handler.handle({
    id: 9,
    type: 'tile',
    tile: tileAt(LON, LAT, 14),
    scenes: [granule],
  });
  await until(() => reading);
  await handler.handle({ id: 9, type: 'cancel' });
  release();
  await running;
  assert.deepEqual(
    posts.map((p) => p.message),
    [{ id: 9, ok: false, cancelled: true }],
  );
  assert.ok(image.reads[0].signal.aborted);
});

/** A minimal PNG: signature, IHDR and IEND. */
function tinyPng() {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0])),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return new Uint8Array(png).buffer;
}

/** An export handler over fake GeoTIFFs with a canvas that records its calls. */
function exportHandler(tiffs) {
  const posts = [];
  const canvases = [];
  const handler = createCogHandler({
    open: async (url) => {
      if (!tiffs[url]) throw new Error(`no ${url}`);
      return tiffs[url];
    },
    exportCanvas: ({ width, canvasWidth, canvasHeight, footer: layout }) => {
      const canvas = {
        width: canvasWidth,
        height: canvasHeight,
        bands: [],
        footer: null,
      };
      canvases.push(canvas);
      return {
        putBand(rgba, top, rows) {
          canvas.bands.push({ length: rgba.length, top, rows });
          if (top === 0) {
            const o = ((rows >> 1) * width + (width >> 1)) * 4;
            canvas.firstCentre = [...rgba.subarray(o, o + 4)];
          }
        },
        drawFooter(lines) {
          canvas.footer = { layout, lines };
        },
        encode: async () => tinyPng(),
      };
    },
    post: (message, transfer) => posts.push({ message, transfer }),
  });
  return { handler, posts, canvases };
}

const CREDIT = 'Contains modified Copernicus Sentinel data 2026 · Earth Search';

test('the export canvas centres a narrow raster band above its credit', async (t) => {
  const { granule, tiff } = qatarGranule('https://example.test/a.tif');
  const box = boxFromPin(LON, LAT, 0.1);
  const geometry = exportGeometry(box);
  const bands = [];
  const posts = [];
  const context = {
    fillRect() {},
    fillText() {},
    putImageData(image, x, y) {
      bands.push([image.width, x, y]);
    },
  };
  class Canvas {
    getContext() {
      return context;
    }
    async convertToBlob() {
      return new Blob([tinyPng()]);
    }
  }
  class Pixels {
    constructor(_rgba, width) {
      this.width = width;
    }
  }
  for (const [name, value] of Object.entries({
    OffscreenCanvas: Canvas,
    ImageData: Pixels,
  })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() =>
      descriptor
        ? Object.defineProperty(globalThis, name, descriptor)
        : delete globalThis[name],
    );
  }
  const handler = createCogHandler({
    open: async () => tiff,
    post: (reply) => posts.push(reply),
  });
  await handler.handle({
    id: 1,
    type: 'export',
    box,
    scenes: [granule],
    credit: CREDIT,
  });
  assert.equal(posts[0].ok, true, posts[0].error);
  assert.ok(geometry.left > 0);
  assert.deepEqual(bands, [[geometry.width, geometry.left, 0]]);
});

test('an export draws the box in bands above a footer and posts a PNG with its credit', async () => {
  const { granule, tiff } = qatarGranule('https://example.test/a.tif');
  const { handler, posts, canvases } = exportHandler({
    'https://example.test/a.tif': tiff,
  });
  // A 2 km box inside the 5 km scene: 200 px a side at 10 m.
  const box = boxFromPin(LON, LAT, 2);
  const geometry = exportGeometry(box);
  await handler.handle({
    id: 11,
    type: 'export',
    box,
    scenes: [granule],
    credit: CREDIT,
    scale: '10 m per pixel',
  });
  assert.equal(posts.length, 1);
  const { message, transfer } = posts[0];
  assert.equal(message.ok, true, message.error);
  assert.equal(message.drawn, true);
  assert.deepEqual(transfer, [message.bytes]);
  const [canvas] = canvases;
  const layout = geometry.footer;
  assert.equal(canvas.width, geometry.canvasWidth);
  assert.equal(canvas.height, geometry.height + layout.height);
  assert.deepEqual(
    canvas.bands.map(({ top, rows }) => [top, rows]),
    [[0, geometry.height]],
  );
  assert.deepEqual(canvas.firstCentre, [10, 20, 30, 255]);
  assert.deepEqual(canvas.footer, {
    layout,
    lines: [CREDIT, '10 m per pixel'],
  });
  // The credit is in the file's metadata too.
  const bytes = Buffer.from(message.bytes);
  const at = bytes.indexOf('tEXt', 0, 'latin1');
  assert.ok(at > 0, 'a tEXt chunk');
  assert.equal(
    bytes.toString('latin1', at + 4, at + 4 + 10 + CREDIT.length),
    `Copyright\0${CREDIT}`,
  );
});

test('a large export is drawn in bands of at most a million pixels, empty bands left out', async () => {
  const { granule, tiff } = qatarGranule('https://example.test/a.tif');
  const { handler, posts, canvases } = exportHandler({
    'https://example.test/a.tif': tiff,
  });
  const box = boxFromPin(LON, LAT, 60);
  await handler.handle({
    id: 12,
    type: 'export',
    box,
    scenes: [granule],
    credit: CREDIT,
    scale: 'x',
  });
  const { message } = posts[0];
  assert.equal(message.ok, true, message.error);
  const [canvas] = canvases;
  const { width, height } = exportGeometry(box);
  assert.ok(
    Math.max(width, height) <= 4096 && canvas.width * canvas.height <= 16777216,
  );
  // The 5 km scene sits in the middle of the 60 km box: the bands it
  // touches are put on the canvas, one after another; the rest stay
  // transparent.
  assert.equal(canvas.height > height, true, 'the footer is below');
  assert.ok(canvas.bands.length >= 2, `${canvas.bands.length} bands`);
  const rows = Math.floor((1 << 20) / width);
  let next = canvas.bands[0].top;
  assert.ok(next > 0 && next % rows === 0);
  for (const band of canvas.bands) {
    assert.equal(band.top, next);
    assert.equal(band.rows, Math.min(rows, height - band.top));
    assert.ok(band.length / 4 <= 1 << 20, `${band.length / 4} px`);
    next += band.rows;
  }
  assert.ok(next < height);
});

test('an export with nothing in the box posts no bytes', async () => {
  const { granule, tiff } = qatarGranule('https://example.test/a.tif');
  const { handler, posts } = exportHandler({
    'https://example.test/a.tif': tiff,
  });
  await handler.handle({
    id: 13,
    type: 'export',
    box: boxFromPin(10, 50, 2),
    scenes: [granule],
    credit: CREDIT,
  });
  assert.deepEqual(posts[0].message, {
    id: 13,
    ok: true,
    bytes: null,
    drawn: false,
  });
});

test('an export of a box without area or across 180° is refused', async () => {
  const { handler, posts } = exportHandler({});
  await handler.handle({ id: 14, type: 'export', box: {}, scenes: [] });
  await handler.handle({
    id: 15,
    type: 'export',
    box: { west: 179.9, south: -17, east: -179.9, north: -16.9 },
    scenes: [],
  });
  assert.deepEqual(
    posts.map((p) => [p.message.id, p.message.ok]),
    [
      [14, false],
      [15, false],
    ],
  );
  assert.match(posts[1].message.error, /dateline/);
});

const PREVIEW_BOX = { west: 10, south: 20, east: 12, north: 22 };
const previewScene = (id, timeStart) => ({
  id,
  timeStart,
  epsg: 32633,
  grid: { transform: [10, 0, 300000, 0, -10, 2500000], shape: [10980, 10980] },
  assets: { thumbnail: `https://example.test/${id}.jpg` },
});

function previewHandler({ failing = [] } = {}) {
  const posts = [];
  const drawn = [];
  const fetched = [];
  const handler = createCogHandler({
    loadPreview: async (url, signal) => {
      fetched.push({ url, signal });
      if (failing.includes(url)) throw new Error('HTTP 404');
      return { url };
    },
    drawPreviews: async (placed, size) => {
      drawn.push({ placed, size });
      return new ArrayBuffer(8);
    },
    post: (message, transfer) => posts.push({ message, transfer }),
  });
  return { handler, posts, drawn, fetched };
}

test('a preview thumbnail draws each scene preview by its grid and posts PNG bytes', async () => {
  const { handler, posts, drawn, fetched } = previewHandler();
  await handler.handle({
    id: 4,
    type: 'thumbnail',
    box: PREVIEW_BOX,
    size: 256,
    scenes: [
      previewScene('b', '2026-12-01T10:00:00Z'),
      previewScene('a', '2026-12-01T09:00:00Z'),
    ],
  });
  assert.equal(posts[0].message.ok, true);
  assert.equal(posts[0].message.drawn, true);
  assert.ok(posts[0].message.bytes instanceof ArrayBuffer);
  assert.equal(drawn[0].size, 256);
  assert.deepEqual(
    drawn[0].placed.map((p) => [
      p.image.url,
      p.pieces.length > 0 &&
        p.pieces.every((q) => q.transform.length === 6 && q.rect.length === 4),
    ]),
    [
      ['https://example.test/a.jpg', true],
      ['https://example.test/b.jpg', true],
    ],
  );
  assert.ok(fetched.every((f) => f.signal instanceof AbortSignal));
});

test('a small box’s thumbnail is drawn from the scene’s file, not its 320 m preview', async () => {
  const { granule, tiff } = qatarGranule('https://example.test/a.tif');
  granule.assets.thumbnail = 'https://example.test/a.jpg';
  const previews = [];
  const encoded = [];
  const posts = [];
  const handler = createCogHandler({
    open: async (url) => {
      if (url !== granule.assets.visual) throw new Error(`no ${url}`);
      return tiff;
    },
    encodePng: async (rgba, width, height) => {
      encoded.push({ rgba, width, height });
      return new ArrayBuffer(8);
    },
    loadPreview: async (url) => {
      previews.push(url);
      return { url };
    },
    drawPreviews: async () => new ArrayBuffer(8),
    post: (message, transfer) => posts.push({ message, transfer }),
  });
  // A 2 km box: the preview would give it about six pixels a side.
  await handler.handle({
    id: 5,
    type: 'thumbnail',
    box: boxFromPin(LON, LAT, 2),
    size: 256,
    scenes: [granule],
  });
  assert.equal(posts[0].message.ok, true, posts[0].message.error);
  assert.equal(posts[0].message.drawn, true);
  assert.deepEqual(previews, [], 'no preview drawn');
  assert.equal(encoded.length, 1);
  assert.equal(encoded[0].width, 256);
  assert.equal(encoded[0].height, 256);
  const o = (128 * 256 + 128) * 4;
  assert.deepEqual([...encoded[0].rgba.subarray(o, o + 4)], [10, 20, 30, 255]);
});

test('a scene whose preview fails is skipped; all failing is an error', async () => {
  const one = previewHandler({ failing: ['https://example.test/a.jpg'] });
  await one.handler.handle({
    id: 1,
    type: 'thumbnail',
    box: PREVIEW_BOX,
    size: 64,
    scenes: [
      previewScene('a', '2026-12-01T09:00:00Z'),
      previewScene('b', '2026-12-01T10:00:00Z'),
    ],
  });
  assert.equal(one.posts[0].message.ok, true);
  assert.deepEqual(
    one.drawn[0].placed.map((p) => p.image.url),
    ['https://example.test/b.jpg'],
  );
  const all = previewHandler({ failing: ['https://example.test/a.jpg'] });
  await all.handler.handle({
    id: 2,
    type: 'thumbnail',
    box: PREVIEW_BOX,
    size: 64,
    scenes: [previewScene('a', '2026-12-01T09:00:00Z')],
  });
  assert.deepEqual(all.posts[0].message, {
    id: 2,
    ok: false,
    error: 'HTTP 404',
  });
});

test('at most 4 previews load at once, and every image is closed after drawing', async () => {
  const posts = [];
  let active = 0;
  let peak = 0;
  const closed = [];
  const handler = createCogHandler({
    loadPreview: async (url) => {
      active += 1;
      peak = Math.max(peak, active);
      // Held for a turn of the event loop, so the loads overlap.
      await new Promise((resolve) => setImmediate(resolve));
      active -= 1;
      return { url, close: () => closed.push(url) };
    },
    drawPreviews: async () => new ArrayBuffer(8),
    post: (message) => posts.push(message),
  });
  const scenes = Array.from({ length: 10 }, (_, i) =>
    previewScene(`s${i}`, `2026-12-01T0${i}:00:00Z`),
  );
  await handler.handle({
    id: 1,
    type: 'thumbnail',
    box: PREVIEW_BOX,
    size: 64,
    scenes,
  });
  assert.equal(posts[0].ok, true);
  assert.equal(peak, 4);
  assert.equal(closed.length, 10);
});

test('images are closed when drawing fails or the request is cancelled', async () => {
  const closed = [];
  const posts = [];
  const handler = createCogHandler({
    loadPreview: async (url) => ({ url, close: () => closed.push(url) }),
    drawPreviews: async () => {
      throw new Error('canvas lost');
    },
    post: (message) => posts.push(message),
  });
  await handler.handle({
    id: 1,
    type: 'thumbnail',
    box: PREVIEW_BOX,
    size: 64,
    scenes: [previewScene('a', '2026-12-01T09:00:00Z')],
  });
  assert.equal(posts[0].error, 'canvas lost');
  assert.deepEqual(closed, ['https://example.test/a.jpg']);

  const closed2 = [];
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  let loading = false;
  const cancelled = createCogHandler({
    loadPreview: async (url) => {
      loading = true;
      await gate;
      return { url, close: () => closed2.push(url) };
    },
    drawPreviews: async () => new ArrayBuffer(8),
    post: () => {},
  });
  const running = cancelled.handle({
    id: 2,
    type: 'thumbnail',
    box: PREVIEW_BOX,
    size: 64,
    scenes: [previewScene('b', '2026-12-01T09:00:00Z')],
  });
  await until(() => loading);
  await cancelled.handle({ id: 2, type: 'cancel' });
  release();
  await running;
  assert.deepEqual(closed2, ['https://example.test/b.jpg']);
});

function partialExport(fixture) {
  const posts = [];
  let opaqueRows = 0;
  const handler = createCogHandler({
    open: async () => fixture.tiff,
    exportCanvas: ({ width }) => ({
      putBand(rgba, top, rows) {
        for (let r = 0; r < rows; r++) {
          let any = false;
          for (let x = 0; x < width && !any; x++)
            any = rgba[(r * width + x) * 4 + 3] > 0;
          if (any) opaqueRows += 1;
        }
      },
      drawFooter() {},
      encode: async () =>
        new Uint8Array([
          137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0,
          1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0, 0, 0, 0,
        ]).buffer,
    }),
    post: (message) => posts.push(message),
  });
  return { handler, posts, rows: () => opaqueRows };
}

test('an export whose reads fail for part of the scene is not an ordinary success', async () => {
  const box = boxFromPin(LON, LAT, 60);
  const good = qatarGranule('https://example.test/a.tif');
  const g = partialExport(good);
  await g.handler.handle({
    id: 1,
    type: 'export',
    box,
    scenes: [good.granule],
    credit: 'c',
    scale: 's',
  });
  const bad = qatarGranule('https://example.test/a.tif');
  const image = await bad.tiff.getImage(0);
  const read = image.readRasters.bind(image);
  let failed = 0;
  image.readRasters = (options) => {
    if (options.window[3] > 75) {
      failed++;
      throw Error('range request failed');
    }
    return read(options);
  };
  const b = partialExport(bad);
  await b.handler.handle({
    id: 2,
    type: 'export',
    box,
    scenes: [bad.granule],
    credit: 'c',
    scale: 's',
  });

  assert.ok(failed > 0);
  assert.equal(b.posts[0].ok, false);
  assert.match(b.posts[0].error, /range request failed/);
  assert.ok(g.rows() > b.rows(), 'the control draws more rows');
});

test('tileSlices lists the internal tiles under a window as geotiff reads them', async () => {
  const offsets = Array.from({ length: 36 }, (_, i) => 1000 + i * 10);
  const counts = Array.from({ length: 36 }, (_, i) => 5 + i);
  const image = (planar) => ({
    fileDirectory: {
      ImageLength: 700,
      TileOffsets: offsets,
      TileByteCounts: counts,
      PlanarConfiguration: planar,
      SamplesPerPixel: 3,
    },
    getWidth: () => 1000,
    getTileWidth: () => 256,
    getTileHeight: () => 256,
  });
  // 4 tiles across, 3 down: the window meets tiles 1, 2, 5 and 6.
  const chunky = tileSlices(image(1), [300, 100, 600, 300]);
  assert.deepEqual(
    chunky.map(({ x, y, sample, offset, length }) => [
      x,
      y,
      sample,
      offset,
      length,
    ]),
    [
      [1, 0, 0, 1010, 6],
      [2, 0, 0, 1020, 7],
      [1, 1, 0, 1050, 10],
      [2, 1, 0, 1060, 11],
    ],
  );
  // Planar: each sample has its own 12 tiles.
  const planar = tileSlices(image(2), [300, 100, 600, 300]);
  assert.equal(planar.length, 12);
  assert.deepEqual(
    planar.filter((t) => t.sample === 2).map((t) => t.offset),
    [1250, 1260, 1290, 1300],
  );
  // A strip TIFF read by geotiff: rows 5..8 are strips 1 and 2.
  const tiff = await fromArrayBuffer(
    tiffEndingAt(8192, undefined, { width: 16, stripRows: 4, strips: 4 })
      .buffer,
  );
  const strips = await tiff.getImage(0);
  assert.deepEqual(
    tileSlices(strips, [0, 5, 16, 9]).map(({ offset, length }) => [
      offset,
      length,
    ]),
    [1, 2].map((i) => [
      strips.fileDirectory.StripOffsets[i],
      strips.fileDirectory.StripByteCounts[i],
    ]),
  );
});

test('an export prefetches the strips geotiff then reads, before its first read', async () => {
  const { origin, ring } = utmScene({
    epsg: 32639,
    lon: LON,
    lat: LAT,
    sizeM: 19200,
  });
  const url = GRANULE.assets.visual;
  const file = tiffEndingAt(131072, origin, {
    width: 64,
    stripRows: 8,
    strips: 8,
  });
  const open = createCogOpener({ fetchImpl: serveRanges({ [url]: file }) });
  const tiff = await open(url);
  const image = await tiff.getImage(0);
  const events = [];
  for (const method of ['prefetch', 'fetch']) {
    const original = image.source[method].bind(image.source);
    image.source[method] = (slices, signal) => {
      events.push({ method, slices });
      return original(slices, signal);
    };
  }
  const posts = [];
  const handler = createCogHandler({
    open,
    exportCanvas: () => ({
      putBand() {},
      drawFooter() {},
      encode: async () => tinyPng(),
    }),
    post: (message) => posts.push(message),
  });
  await handler.handle({
    id: 21,
    type: 'export',
    box: boxFromPin(LON, LAT, 12),
    scenes: [{ ...GRANULE, footprints: [ring] }],
    credit: CREDIT,
  });
  assert.equal(posts[0].ok, true, posts[0].error);
  assert.equal(events[0].method, 'prefetch');
  const prefetched = new Set(events[0].slices.map(({ offset }) => offset));
  const reads = events
    .filter(({ method }) => method === 'fetch')
    .flatMap(({ slices }) => slices)
    .filter(({ length }) =>
      image.fileDirectory.StripByteCounts.includes(length),
    );
  assert.ok(reads.length > 0);
  for (const { offset } of reads)
    assert.ok(prefetched.has(offset), String(offset));
});

test('a bright export prefetches the tiles of all three bands and draws them', async () => {
  const { granule, tiffs } = brightScene('doha');
  const prefetched = [];
  for (const name of ['red', 'green', 'blue']) {
    const image = await tiffs[granule.assets[name]].getImage(0);
    // One 100 px internal tile per band file.
    Object.assign(image.fileDirectory, {
      TileOffsets: [4096],
      TileByteCounts: [512],
    });
    image.getTileWidth = () => 100;
    image.getTileHeight = () => 100;
    image.source = {
      prefetch: async (slices) => prefetched.push([name, slices.length]),
    };
  }
  const posts = [];
  const bands = [];
  const handler = createCogHandler({
    open: async (url) => {
      if (!tiffs[url]) throw new Error(`no ${url}`);
      return tiffs[url];
    },
    previewShare: async () => 37.2,
    exportCanvas: () => ({
      putBand: (rgba) => bands.push(rgba),
      drawFooter() {},
      encode: async () => tinyPng(),
    }),
    post: (message) => posts.push(message),
  });
  await handler.handle({
    id: 22,
    type: 'export',
    box: boxFromPin(LON, LAT, 2),
    scenes: [granule],
    credit: CREDIT,
  });
  assert.equal(posts[0].ok, true, posts[0].error);
  assert.deepEqual(prefetched.map(([name]) => name).sort(), [
    'blue',
    'green',
    'red',
  ]);
  const [rgba] = bands;
  const o = Math.floor(rgba.length / 8) * 4;
  assert.deepEqual([...rgba.subarray(o, o + 4)], KNEED);
});

test('levelsOf takes an 8-bit class raster only when asked for one', async () => {
  const scl = () =>
    fakeTiff([fakeImage({ width: 100, height: 100, classAt: () => 4 })]);
  await assert.rejects(levelsOf(scl()), /Unsupported COG samples/);
  const { levels } = await levelsOf(scl(), undefined, { classes: true });
  assert.equal(levels.length, 1);
  await assert.rejects(
    levelsOf(fakeTiff([fakeImage({ width: 100, height: 100 })]), undefined, {
      classes: true,
    }),
    /Unsupported COG samples/,
  );
});

/**
 * A 5 km SCL raster of 50 m pixels around Qatar's test point, in quarters:
 * cloud (8) north-west, vegetation (4) north-east and south-west, snow (11)
 * south-east.
 */
function sclScene(url, { getTileOrStrip } = {}) {
  const { origin } = utmScene({ epsg: 32639, lon: LON, lat: LAT, sizeM: 5000 });
  const image = fakeImage({
    width: 100,
    height: 100,
    resolution: [50, -50, 0],
    origin: [...origin, 0],
    classAt: (col, row) => (col < 50 ? (row < 50 ? 8 : 4) : row < 50 ? 4 : 11),
  });
  if (getTileOrStrip) image.getTileOrStrip = getTileOrStrip;
  return {
    image,
    tiff: fakeTiff([image]),
    granule: { ...GRANULE, assets: { ...GRANULE.assets, scl: url } },
  };
}

function cloudHandler(tiffs) {
  const posts = [];
  const opened = [];
  const handler = createCogHandler({
    open: async (url) => {
      opened.push(url);
      if (!tiffs[url]) throw new Error(`no ${url}`);
      return tiffs[url];
    },
    post: (message) => posts.push(message),
  });
  return { handler, posts, opened };
}

const SITE = boxFromPin(LON, LAT, 2);

test('a cloud request counts the mask over the box', async () => {
  const url = 'https://example.test/a/SCL.tif';
  const { tiff, granule } = sclScene(url);
  const { handler, posts } = cloudHandler({ [url]: tiff });
  await handler.handle({ id: 1, type: 'cloud', box: SITE, scenes: [granule] });
  const message = posts.at(-1);
  assert.equal(message.ok, true, message.error);
  assert.equal(message.id, 1);
  assert.ok(
    Math.abs(message.result.cloudPct - 25) < 2,
    message.result.cloudPct,
  );
  assert.ok(Math.abs(message.result.snowPct - 25) < 2, message.result.snowPct);
  assert.ok(message.result.validPx > 0);
});

test('a cloud request returns the mask its figure counts', async () => {
  const url = 'https://example.test/m/SCL.tif';
  const { tiff, granule } = sclScene(url);
  const { handler, posts } = cloudHandler({ [url]: tiff });
  await handler.handle({ id: 1, type: 'cloud', box: SITE, scenes: [granule] });
  const { result } = posts.at(-1);
  const { cols, rows, cloud } = result.mask;
  assert.equal(cloud.length, cols * rows);
  // Cloud fills the north-west quarter: the first cell, never the last.
  assert.equal(cloud[0], 1);
  assert.equal(cloud[cols * rows - 1], 0);
  assert.equal(cloud[cols - 1], 0, 'north-east is vegetation');
  const cells = cloud.reduce((sum, value) => sum + value, 0);
  assert.equal(result.cloudPct, (cells / result.validPx) * 100);
});

test('a cloud request is cached by scene and box', async () => {
  const url = 'https://example.test/b/SCL.tif';
  const { tiff, granule, image } = sclScene(url);
  const { handler, posts } = cloudHandler({ [url]: tiff });
  await handler.handle({ id: 1, type: 'cloud', box: SITE, scenes: [granule] });
  await handler.handle({ id: 2, type: 'cloud', box: SITE, scenes: [granule] });
  assert.equal(image.reads.length, 1);
  assert.deepEqual(posts[1].result, posts[0].result);
});

test('a cloud request stops once every point of the box is decided', async () => {
  const first = sclScene('https://example.test/d/SCL.tif');
  const second = sclScene('https://example.test/e/SCL.tif');
  second.granule.id = 'second';
  const { handler, posts, opened } = cloudHandler({
    [first.granule.assets.scl]: first.tiff,
    [second.granule.assets.scl]: second.tiff,
  });
  await handler.handle({
    id: 1,
    type: 'cloud',
    box: SITE,
    scenes: [first.granule, second.granule],
  });
  assert.equal(posts.at(-1).ok, true, posts.at(-1).error);
  assert.deepEqual(opened, [first.granule.assets.scl]);
  assert.equal(second.image.reads.length, 0);
});

test('a cloud request fails when no scene has a mask', async () => {
  const { handler, posts } = cloudHandler({});
  await handler.handle({ id: 3, type: 'cloud', box: SITE, scenes: [GRANULE] });
  assert.equal(posts.at(-1).ok, false);
  assert.match(posts.at(-1).error, /No cloud mask/);
});

test('a cloud request fails when every mask fails to open', async () => {
  const url = 'https://example.test/missing/SCL.tif';
  const { granule } = sclScene(url);
  const { handler, posts } = cloudHandler({});
  await handler.handle({ id: 4, type: 'cloud', box: SITE, scenes: [granule] });
  assert.equal(posts.at(-1).ok, false);
});

test('cloud-mask blocks never enter the decoded-tile cache', async () => {
  const url = 'https://example.test/c/SCL.tif';
  const own = async () => ({ data: new Uint8Array(1) });
  const { tiff, granule, image } = sclScene(url, { getTileOrStrip: own });
  const { handler } = cloudHandler({ [url]: tiff });
  await handler.handle({ id: 1, type: 'cloud', box: SITE, scenes: [granule] });
  assert.equal(image.getTileOrStrip, own);
});

test('an export with a bands display draws the box from its bands', async () => {
  const { granule, tiffs } = bandScene('doha');
  const { handler, posts, canvases } = exportHandler(tiffs);
  await handler.handle({
    id: 1,
    type: 'export',
    box: boxFromPin(LON, LAT, 2),
    scenes: [granule],
    credit: CREDIT,
    display: NDBI,
  });
  assert.equal(posts[0].message.ok, true, posts[0].message.error);
  // (1000 − 3000) / 4000 = −0.5: a quarter of the way from black to white,
  // as the map's tiles draw it, not the TCI's [10, 20, 30].
  assert.deepEqual(canvases[0].firstCentre, [64, 64, 64, 255]);
});

test('a bands export whose band cannot be read fails, not true colour', async () => {
  const { granule, tiffs } = bandScene('doha');
  delete tiffs[granule.assets.nir];
  const { handler, posts } = exportHandler(tiffs);
  await handler.handle({
    id: 1,
    type: 'export',
    box: boxFromPin(LON, LAT, 2),
    scenes: [granule],
    credit: CREDIT,
    display: NDBI,
  });
  // The map's tile would fall back to the TCI; the export must not download
  // a different picture from the preset's.
  assert.equal(posts[0].message.ok, false);
});
