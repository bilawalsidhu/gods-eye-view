// Reproduction: cancelling one tile must not make a neighbour that shares
// its in-flight decodes fail. Place in src/layers/recentImagery/.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCogHandler } from './cogWorker.js';
import { fakeImage, fakeTiff, tileAt, utmScene } from './testDoubles.mjs';
import { turns, until } from '../../testSupport/until.mjs';

const LON = 51.5;
const LAT = 25.3;

test('a tile sharing two decodes of a cancelled tile still draws', async (t) => {
  // The reads' answer and abort delays below run on a controlled clock.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { origin, ring } = utmScene({
    epsg: 32639,
    lon: LON,
    lat: LAT,
    sizeM: 5000,
  });
  const image = fakeImage({
    width: 100,
    height: 100,
    resolution: [50, -50, 0],
    origin: [...origin, 0],
  });
  image.getTileWidth = () => 50;
  image.getTileHeight = () => 100;
  image.getBytesPerPixel = () => 3;
  // Like geotiff 2.1.3: an internal tile's read runs under its caller's
  // signal. On abort, tile 0 rejects at once (a queued range) and tile 1 a
  // little later (an active download); an unaborted read finishes later.
  image.getTileOrStrip = (x, y, sample, decoder, signal) =>
    new Promise((resolve, reject) => {
      signal?.addEventListener('abort', () =>
        setTimeout(
          () => reject(new DOMException('aborted', 'AbortError')),
          x === 0 ? 0 : 30,
        ),
      );
      setTimeout(
        () => resolve({ x, y, sample, data: new ArrayBuffer(10) }),
        60,
      );
    });
  let reads = 0;
  image.readRasters = async ({ window: [x0, y0, x1, y1], signal }) => {
    reads += 1;
    await Promise.all([
      image.getTileOrStrip(0, 0, 0, null, signal),
      image.getTileOrStrip(1, 0, 0, null, signal),
    ]);
    const w = x1 - x0;
    const h = y1 - y0;
    const out = [10, 20, 30].map((v) => new Uint8Array(w * h).fill(v));
    out.width = w;
    out.height = h;
    return out;
  };
  const tiff = fakeTiff([image]);
  const posts = [];
  const handler = createCogHandler({
    open: async () => tiff,
    encodePng: async () => new ArrayBuffer(8),
    post: (message) => posts.push(message),
  });
  const granule = {
    id: 'S2B_39RWJ_20261201_0_L2A',
    product: 'S2',
    epsg: 32639,
    footprints: [ring],
    assets: { visual: 'https://cogs.invalid/a.tif' },
  };
  const tile = tileAt(LON, LAT, 14);
  const first = handler.handle({
    id: 1,
    type: 'tile',
    tile,
    scenes: [granule],
  });
  await until(() => reads === 1);
  const second = handler.handle({
    id: 2,
    type: 'tile',
    tile,
    scenes: [granule],
  });
  // Both tiles' reads have joined the same two decodes.
  await until(() => reads === 2);
  await handler.handle({ id: 1, type: 'cancel' });
  // Tile 0's read rejects at once, tile 1's 30 ms on, the unaborted reads
  // answer at 60 ms; each step's in-process work runs before the next.
  t.mock.timers.tick(0);
  await turns();
  t.mock.timers.tick(30);
  await turns();
  t.mock.timers.tick(30);
  await Promise.all([first, second]);
  const survivor = posts.find((message) => message.id === 2);
  assert.equal(posts.find((message) => message.id === 1)?.cancelled, true);
  assert.equal(survivor.ok, true, `survivor failed: ${survivor.error}`);
  assert.equal(survivor.drawn, true);
});
