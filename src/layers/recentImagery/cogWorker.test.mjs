import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { crc32 } from 'node:zlib';
import { pathToFileURL } from 'node:url';

import {
  COG_OPEN_LIMIT,
  createCogHandler,
  createCogOpener,
  createOpenCache,
  readWindow,
  sceneFromGranule,
  splitAntimeridian,
} from './cogWorker.js';
import { exportGeometry, footerLayout } from './cogTiles.js';
import { boxFromPin } from './model.js';
import { lonLatToUtm, utmFromEpsg, utmToLonLat } from './utm.js';

/** A fake GeoTIFF image: only what the worker asks of one. */
function fakeImage({
  width,
  height,
  resolution = [10, -10, 0],
  origin = [0, 0, 0],
  geoKeys = { GTRasterTypeGeoKey: 1 },
  subfileType,
  bands,
}) {
  const reads = [];
  return {
    reads,
    fileDirectory:
      subfileType === undefined
        ? { ImageLength: height }
        : { ImageLength: height, NewSubfileType: subfileType },
    getWidth: () => width,
    getResolution: () => resolution,
    getOrigin: () => origin,
    getGeoKeys: () => geoKeys,
    async readRasters(options) {
      reads.push(options);
      options.signal?.throwIfAborted();
      const [x0, y0, x1, y1] = options.window;
      const w = x1 - x0;
      const h = y1 - y0;
      const out = (bands ?? [1, 2, 3]).map((v) =>
        new Uint8Array(w * h).fill(v),
      );
      out.width = w;
      out.height = h;
      return out;
    },
  };
}

/** A fake GeoTIFF over a list of images, the first the full resolution. */
function fakeTiff(images) {
  return {
    getImageCount: async () => images.length,
    getImage: async (i = 0) => images[i],
  };
}

const GRANULE = {
  id: 'S2B_39RWJ_20261201_0_L2A',
  product: 'S2',
  epsg: 32639,
  footprint: [
    [51, 25],
    [52, 25],
    [52, 26],
    [51, 25],
  ],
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
    fakeImage({ width: 5490, height: 5490 }),
    fakeImage({ width: 2745, height: 2745 }),
    fakeImage({ width: 1373, height: 1373 }),
  ];
  const scene = await sceneFromGranule(GRANULE, fakeTiff(images));
  assert.equal(scene.epsg, 32639);
  assert.deepEqual(scene.footprints, GRANULE.footprints);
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
  const scene = await sceneFromGranule(GRANULE, fakeTiff(images));
  assert.deepEqual(scene.levels[0].origin, [500000, 2800020]);
});

test('mask images are not levels', async () => {
  const images = [
    fakeImage({ width: 100, height: 100 }),
    fakeImage({ width: 100, height: 100, subfileType: 4 }),
    fakeImage({ width: 50, height: 50, subfileType: 1 }),
  ];
  const scene = await sceneFromGranule(GRANULE, fakeTiff(images));
  assert.deepEqual(
    scene.levels.map((l) => l.width),
    [100, 50],
  );
});

test('a ring across 180° is split into one ring on each side', () => {
  const ring = [
    [179, -17],
    [-179, -17],
    [-179, -18],
    [179, -18],
    [179, -17],
  ];
  const parts = splitAntimeridian(ring);
  assert.equal(parts.length, 2);
  const [west, east] = parts[0][0][0] > 0 ? parts : [parts[1], parts[0]];
  for (const [lon] of west) assert.ok(lon >= 179 && lon <= 180, `${lon}`);
  for (const [lon] of east) assert.ok(lon >= -180 && lon <= -179, `${lon}`);
  // Both halves keep the full latitude range and stay closed.
  for (const part of parts) {
    const lats = part.map(([, lat]) => lat);
    assert.equal(Math.min(...lats), -18);
    assert.equal(Math.max(...lats), -17);
    assert.deepEqual(part[0], part.at(-1));
  }
  assert.ok(west.some(([lon]) => lon === 180));
  assert.ok(east.some(([lon]) => lon === -180));
});

test('a ring that does not cross 180° is kept as it is', () => {
  const ring = GRANULE.footprints[0];
  assert.deepEqual(splitAntimeridian(ring), [ring]);
  // A long ring that does not jump is not split either.
  const wide = [
    [-170, 0],
    [0, 0],
    [170, 0],
    [170, 1],
    [0, 1],
    [-170, 1],
  ];
  assert.deepEqual(splitAntimeridian(wide), [wide]);
});

test('a granule with a ring across 180° gets split footprints', async () => {
  const granule = {
    ...GRANULE,
    footprints: [
      [
        [179.5, -17],
        [-179.5, -17],
        [-179.5, -18],
        [179.5, -18],
      ],
    ],
  };
  const scene = await sceneFromGranule(
    granule,
    fakeTiff([fakeImage({ width: 10, height: 10 })]),
  );
  assert.equal(scene.footprints.length, 2);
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

test('readWindow drops a read whose size is not the window', async () => {
  const image = fakeImage({ width: 100, height: 100 });
  image.readRasters = async () => {
    const out = [new Uint8Array(4), new Uint8Array(4), new Uint8Array(4)];
    out.width = 2;
    out.height = 2;
    return out;
  };
  const result = await readWindow(
    { levels: [{ image }] },
    { overview: 0, window: [0, 0, 4, 3] },
  );
  assert.equal(result, null);
});

test('the open cache keeps 8 GeoTIFFs by URL, least recent out', async () => {
  assert.equal(COG_OPEN_LIMIT, 8);
  const opened = [];
  const open = async (url) => {
    opened.push(url);
    return { url };
  };
  const cache = createOpenCache(open);
  for (let i = 0; i < 8; i++) await cache(`u${i}`);
  assert.equal(opened.length, 8);
  assert.equal((await cache('u0')).url, 'u0');
  assert.equal(opened.length, 8, 'a cached URL is not opened again');
  await cache('u8'); // evicts u1, the least recently used
  await cache('u0');
  assert.equal(opened.length, 9);
  await cache('u1');
  assert.equal(opened.length, 10);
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

function tileAt(lon, lat, z) {
  const n = 2 ** z;
  const rad = (lat * Math.PI) / 180;
  return {
    x: Math.floor(((lon + 180) / 360) * n),
    y: Math.floor(
      ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n,
    ),
    z,
  };
}

function qatarGranule(url, bands = [10, 20, 30]) {
  const utm = utmFromEpsg(32639);
  const [cx, cy] = lonLatToUtm(LON, LAT, utm);
  const origin = [cx - 2500, cy + 2500];
  const ring = [
    [0, 0],
    [100, 0],
    [100, 100],
    [0, 100],
    [0, 0],
  ].map(([c, r]) => utmToLonLat(origin[0] + c * 50, origin[1] - r * 50, utm));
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
      footprint: ring,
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
    render: 'tci',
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

test('geotiff block caches of every open file stay within 48 MB', async () => {
  const calls = [];
  const open = createCogOpener(async (url, options) => {
    calls.push({ url, options });
    return {};
  });
  await open('https://example.test/a.tif');
  const [{ url, options }] = calls;
  assert.equal(url, 'https://example.test/a.tif');
  const { blockSize, cacheSize } = options;
  assert.ok(blockSize > 0 && cacheSize > 0);
  // geotiff's BlockedSource keeps its blocks in a QuickLRU, which holds a
  // current and a previous generation: measure what it really retains.
  const geotiffRequire = createRequire(
    createRequire(import.meta.url).resolve('geotiff'),
  );
  const { default: QuickLRU } = await import(
    pathToFileURL(geotiffRequire.resolve('quick-lru')).href
  );
  const lru = new QuickLRU({ maxSize: cacheSize });
  let peak = 0;
  for (let i = 0; i < 1000; i++) {
    lru.set(i, i);
    if (i % 3 === 0) lru.get(i - 2);
    peak = Math.max(peak, lru.cache.size + lru.oldCache.size);
  }
  assert.ok(peak <= 2 * cacheSize - 1, `peak ${peak}`);
  assert.ok(peak >= cacheSize, `peak ${peak}`);
  assert.ok(
    COG_OPEN_LIMIT * blockSize * (2 * cacheSize - 1) <= 48_000_000,
    `${COG_OPEN_LIMIT} × ${blockSize} × (2 × ${cacheSize} − 1)`,
  );
});

test('a failed read is tried once more before the scene is skipped', async () => {
  const { granule, tiff } = qatarGranule('https://example.test/a.tif');
  const image = await tiff.getImage(0);
  const read = image.readRasters.bind(image);
  let attempts = 0;
  image.readRasters = async (options) => {
    attempts++;
    if (attempts === 1) throw new AggregateError([], 'Request failed');
    return read(options);
  };
  const { handler, posts, encoded } = handlerWith({
    'https://example.test/a.tif': tiff,
  });
  await handler.handle({
    id: 12,
    type: 'tile',
    tile: tileAt(LON, LAT, 14),
    scenes: [granule],
  });
  assert.equal(attempts, 2);
  assert.equal(posts[0].message.ok, true);
  assert.equal(posts[0].message.drawn, true);
  const o = (128 * 256 + 128) * 4;
  assert.deepEqual([...encoded[0].rgba.subarray(o, o + 4)], [10, 20, 30, 255]);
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
  image.readRasters = async (options) => {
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
  await new Promise((resolve) => setTimeout(resolve, 0));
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
    exportCanvas: (width, height) => {
      const canvas = { width, height, bands: [], footer: null };
      canvases.push(canvas);
      return {
        putBand(rgba, top, rows) {
          canvas.bands.push({ length: rgba.length, top, rows });
          if (top === 0) {
            const o = ((rows >> 1) * width + (width >> 1)) * 4;
            canvas.firstCentre = [...rgba.subarray(o, o + 4)];
          }
        },
        drawFooter(layout, lines) {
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
    maxSide: 4096,
    render: 'tci',
    credit: CREDIT,
    scale: '10 m per pixel',
  });
  assert.equal(posts.length, 1);
  const { message, transfer } = posts[0];
  assert.equal(message.ok, true, message.error);
  assert.equal(message.drawn, true);
  assert.equal(message.metresPerPixel, 10);
  assert.deepEqual(transfer, [message.bytes]);
  const [canvas] = canvases;
  const layout = footerLayout(geometry.width, geometry.height);
  assert.equal(canvas.width, geometry.width);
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
    maxSide: 4096,
    credit: CREDIT,
    scale: 'x',
  });
  const { message } = posts[0];
  assert.equal(message.ok, true, message.error);
  assert.ok(message.metresPerPixel > 10);
  const [canvas] = canvases;
  const { width, height } = exportGeometry(box);
  assert.equal(Math.max(width, height), 4096);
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
    metresPerPixel: 10,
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
  bbox: [10, 20, 12, 22],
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

test('a preview thumbnail draws each scene preview by its bbox and posts PNG bytes', async () => {
  const { handler, posts, drawn, fetched } = previewHandler();
  await handler.handle({
    id: 4,
    type: 'thumbnail',
    kind: 'preview',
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
    drawn[0].placed.map((p) => [p.image.url, p.width]),
    [
      ['https://example.test/a.jpg', 256],
      ['https://example.test/b.jpg', 256],
    ],
  );
  assert.ok(fetched.every((f) => f.signal instanceof AbortSignal));
});

test('a scene whose preview fails is skipped; all failing is an error', async () => {
  const one = previewHandler({ failing: ['https://example.test/a.jpg'] });
  await one.handler.handle({
    id: 1,
    type: 'thumbnail',
    kind: 'preview',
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
    kind: 'preview',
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
      await new Promise((resolve) => setTimeout(resolve, 2));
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
    kind: 'preview',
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
    kind: 'preview',
    box: PREVIEW_BOX,
    size: 64,
    scenes: [previewScene('a', '2026-12-01T09:00:00Z')],
  });
  assert.equal(posts[0].error, 'canvas lost');
  assert.deepEqual(closed, ['https://example.test/a.jpg']);

  const closed2 = [];
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const cancelled = createCogHandler({
    loadPreview: async (url) => {
      await gate;
      return { url, close: () => closed2.push(url) };
    },
    drawPreviews: async () => new ArrayBuffer(8),
    post: () => {},
  });
  const running = cancelled.handle({
    id: 2,
    type: 'thumbnail',
    kind: 'preview',
    box: PREVIEW_BOX,
    size: 64,
    scenes: [previewScene('b', '2026-12-01T09:00:00Z')],
  });
  await new Promise((resolve) => setTimeout(resolve, 1));
  await cancelled.handle({ id: 2, type: 'cancel' });
  release();
  await running;
  assert.deepEqual(closed2, ['https://example.test/b.jpg']);
});
