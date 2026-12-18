import test from 'node:test';
import assert from 'node:assert/strict';
import { createCogHandler, createOpenCache } from './cogWorker.js';
import { boxFromPin } from './model.js';
import { crc32 } from 'node:zlib';
import { fakeImage, fakeTiff, utmScene } from './testDoubles.mjs';

function tinyPng() {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0])),
      chunk('IEND', Buffer.alloc(0)),
    ]),
  ).buffer;
}
const LON = 51.5;
const LAT = 25.3;

function scene(url) {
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
      bands: [10, 20, 30],
    }),
  ]);
  return {
    granule: {
      id: 'S2B_X',
      product: 'S2',
      epsg: 32639,
      footprint: ring,
      footprints: [ring],
      assets: { visual: url },
    },
    tiff,
  };
}

function run(failFirst) {
  const url = 'https://example.test/a.tif';
  const { granule, tiff } = scene(url);
  let calls = 0;
  const open = createOpenCache(async () => {
    calls++;
    if (failFirst && calls === 1) throw new Error('HTTP 503');
    return tiff;
  });
  const posts = [];
  let bands = 0;
  let encodes = 0;
  const handler = createCogHandler({
    open,
    exportCanvas: () => ({
      putBand() {
        bands++;
      },
      drawFooter() {},
      encode: async () => {
        encodes++;
        return tinyPng();
      },
    }),
    post: (m) => posts.push(m),
  });
  return {
    handler,
    posts,
    granule,
    opens: () => calls,
    bands: () => bands,
    encodes: () => encodes,
  };
}

test('a failed planning open does not reject an export that painted every band', async () => {
  const box = boxFromPin(LON, LAT, 2);
  const clean = run(false);
  await clean.handler.handle({
    id: 1,
    type: 'export',
    box,
    scenes: [clean.granule],
    credit: 'c',
    scale: 's',
  });
  const flaky = run(true);
  await flaky.handler.handle({
    id: 2,
    type: 'export',
    box,
    scenes: [flaky.granule],
    credit: 'c',
    scale: 's',
  });
  assert.equal(clean.posts[0].ok, true);
  assert.equal(flaky.bands(), clean.bands(), 'flaky painted every band');
  assert.equal(
    flaky.posts[0].ok,
    true,
    'export should succeed after paint-time open recovered: ' +
      flaky.posts[0].error,
  );
});
