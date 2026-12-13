import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acquireInfraredMosaic,
  acquireWeatherImage,
  processInfraredImage,
  MAX_MOSAIC_BYTES,
} from './infraredImage.js';

function canvas() {
  const output = {};
  output.getContext = () => ({
    drawImage: (image) => {
      output.image = image;
    },
    getImageData: () => {
      const data = new Uint8ClampedArray([194, 0, 0, 200]);
      Object.defineProperty(data, 'set', {
        value: () => {
          throw new Error('the canvas pixels were overwritten from a copy');
        },
      });
      return { data };
    },
    putImageData: (pixels) => {
      output.pixels = pixels.data;
    },
  });
  return output;
}

test('zero strength draws an infrared frame without reading its pixels', async () => {
  const createCanvas = () => ({
    getContext: () => ({
      drawImage() {},
      getImageData: () => assert.fail('the frame was read back on the page'),
      putImageData: () => assert.fail('the frame was rewritten on the page'),
    }),
  });
  const size = { width: 4096, height: 2048 };
  const { texture } = await acquireWeatherImage(
    'clouds-regional',
    '2026-09-15T20:00:00.000Z',
    {
      signal: new AbortController().signal,
      mode: 0,
      size,
      maxBytes: 1024,
      createCanvas,
      fetchImpl: async () => new Response(new Uint8Array([1])),
      decodeImage: async () => ({ ...size, close() {} }),
    },
  );
  assert.equal(texture.width, 4096);
});

test('decoded pixels are processed once on a same-sized canvas', () => {
  const image = { width: 1, height: 1 };
  const output = processInfraredImage(image, 100, canvas);
  assert.equal(output.width, 1);
  assert.equal(output.height, 1);
  assert.equal(output.image, image);
  assert.deepEqual([...output.pixels], [194, 0, 0, 98]);
  assert.deepEqual(
    [...processInfraredImage(image, 50, canvas).pixels],
    [194, 0, 0, 149],
    'half-strength filter retains a midpoint haze',
  );
  assert.equal(
    processInfraredImage(image, 0, canvas).pixels,
    undefined,
    'no key: the pixels are never read back',
  );
});

test('mosaic fetch is capped at 4 MiB, forwards cancellation, and releases decoded images', async () => {
  const controller = new AbortController();
  let closes = 0,
    fetches = 0,
    clock = 10,
    fetched = false;
  const options = {
    signal: controller.signal,
    mode: 100,
    createCanvas: canvas,
    now: () => clock,
    onFetched: () => {
      fetched = true;
    },
    fetchImpl: async (url, { signal }) => {
      fetches++;
      assert.match(url, /^\/api\/weather\/image\?product=clouds&time=/);
      assert.equal(signal, controller.signal);
      return new Response(new Uint8Array([1, 2, 3]));
    },
    decodeImage: async (blob) => {
      assert.equal(fetched, true);
      assert.equal(blob.size, 3);
      assert.equal(blob.type, 'image/png');
      clock = 25;
      return {
        width: 2048,
        height: 1024,
        close() {
          closes++;
        },
      };
    },
  };
  const result = await acquireInfraredMosaic(
    '2026-09-15T20:00:00.000Z',
    options,
  );
  assert.equal(fetches, 1);
  assert.equal(closes, 1);
  assert.equal(result.decodeMs, 15);
  assert.equal(result.texture.width, 2048);
  for (const response of [
    new Response('', {
      headers: { 'content-length': String(MAX_MOSAIC_BYTES + 1) },
    }),
    new Response(new Uint8Array(MAX_MOSAIC_BYTES + 1)),
  ]) {
    await assert.rejects(
      acquireInfraredMosaic('2026-09-15', {
        ...options,
        fetchImpl: async () => response,
        decodeImage: () => assert.fail('oversized image must not decode'),
      }),
      { code: 'RESPONSE_TOO_LARGE' },
    );
  }
  await assert.rejects(
    acquireInfraredMosaic('2026-09-15', {
      ...options,
      decodeImage: async () => {
        controller.abort();
        return {
          width: 2048,
          height: 1024,
          close() {
            closes++;
          },
        };
      },
    }),
    { name: 'AbortError' },
  );
  assert.equal(closes, 2);
});

const pixels = (width, height) => ({
  width,
  height,
  closes: 0,
  close() {
    this.closes++;
  },
});

test('a frame source supplies the image: nothing is fetched or decoded and the pixels are released', async () => {
  const controller = new AbortController();
  const requests = [];
  const bitmap = pixels(2048, 1024);
  let clock = 5,
    fetched = false;
  const result = await acquireInfraredMosaic('2026-09-15T20:00:00.000Z', {
    signal: controller.signal,
    mode: 100,
    createCanvas: canvas,
    now: () => clock,
    onFetched: () => {
      fetched = true;
    },
    fetchImpl: () => assert.fail('a supplied frame is not fetched'),
    decodeImage: () => assert.fail('a supplied frame is not decoded'),
    frameSource: {
      getImage: async (request) => {
        requests.push(request);
        clock = 12;
        return bitmap;
      },
    },
  });
  assert.deepEqual(requests, [
    {
      product: 'clouds',
      time: '2026-09-15T20:00:00.000Z',
      size: { width: 2048, height: 1024 },
      bbox: null,
      signal: controller.signal,
    },
  ]);
  assert.equal(fetched, true);
  assert.equal(result.decodeMs, 7);
  assert.equal(result.texture.width, 2048);
  assert.equal(result.texture.height, 1024);
  assert.equal(result.texture.image, bitmap);
  assert.deepEqual(
    [...result.texture.pixels],
    [194, 0, 0, 98],
    'infrared frames get the display transfer',
  );
  assert.equal(bitmap.closes, 1);
});

test('supplied detail windows carry their bbox; ImageData is put, radar keeps its pixels', async (t) => {
  const had = Object.hasOwn(globalThis, 'ImageData');
  const previous = globalThis.ImageData;
  globalThis.ImageData = class ImageData {
    width = 4096;
    height = 2048;
    data = new Uint8ClampedArray([1, 2, 3, 4]);
  };
  t.after(() => {
    if (had) globalThis.ImageData = previous;
    else delete globalThis.ImageData;
  });
  const data = new globalThis.ImageData();
  const bbox = { west: -102, south: 34, east: -96, north: 37 };
  let request;
  const { texture } = await acquireWeatherImage('radar', 't', {
    signal: new AbortController().signal,
    size: { width: 4096, height: 2048 },
    bbox,
    createCanvas: canvas,
    fetchImpl: () => assert.fail('no fetch'),
    frameSource: {
      getImage: async (value) => {
        request = value;
        return data;
      },
    },
  });
  assert.equal(request.bbox, bbox);
  assert.equal(
    texture.pixels,
    data.data,
    'ImageData is put as it is; radar has no transfer',
  );
  assert.equal(texture.image, undefined, 'ImageData is not drawn as an image');
  assert.equal(texture.width, 4096);
});

test('a supplied frame of the wrong size is refused and still released', async () => {
  const wrong = pixels(1024, 512);
  await assert.rejects(
    acquireInfraredMosaic('t', {
      signal: new AbortController().signal,
      mode: 100,
      createCanvas: canvas,
      frameSource: { getImage: async () => wrong },
    }),
    /Invalid weather image dimensions/,
  );
  assert.equal(wrong.closes, 1);
  await assert.rejects(
    acquireInfraredMosaic('t', {
      signal: new AbortController().signal,
      mode: 100,
      createCanvas: canvas,
      frameSource: { getImage: async () => undefined },
    }),
    /Invalid weather image dimensions/,
  );
});

test('cancellation reaches the frame source, and a frame that arrives after it is released', async () => {
  const controller = new AbortController();
  const late = pixels(2048, 1024);
  let seen;
  const pending = acquireInfraredMosaic('t', {
    signal: controller.signal,
    mode: 100,
    createCanvas: () => assert.fail('a cancelled frame is not drawn'),
    frameSource: {
      getImage: async ({ signal }) => {
        seen = signal;
        await flushMicrotasks();
        return late;
      },
    },
  });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(seen, controller.signal);
  assert.equal(late.closes, 1);
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    acquireInfraredMosaic('t', {
      signal: aborted.signal,
      frameSource: { getImage: () => assert.fail('already cancelled') },
    }),
    { name: 'AbortError' },
  );
});

async function flushMicrotasks() {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

test('a supplied frame from another origin is refused before it reaches the renderer', async () => {
  const createCanvas = () => {
    let readable = true;
    return {
      getContext: () => ({
        drawImage: (image) => {
          if (image.tainted) readable = false;
        },
        getImageData: () => {
          if (!readable) throw new DOMException('tainted', 'SecurityError');
          return { data: new Uint8ClampedArray(4) };
        },
        putImageData() {},
      }),
    };
  };
  for (const product of ['radar', 'clouds-regional']) {
    const tainted = pixels(4096, 2048);
    tainted.tainted = true;
    await assert.rejects(
      acquireWeatherImage(product, 't', {
        signal: new AbortController().signal,
        mode: 0,
        size: { width: 4096, height: 2048 },
        createCanvas,
        frameSource: { getImage: async () => tainted },
      }),
      { name: 'SecurityError' },
    );
    assert.equal(tainted.closes, 1, 'and still released');
  }
});

test('supplied ImageData for infrared clouds transfers alpha in place with zero getImageData readback', async (t) => {
  const had = Object.hasOwn(globalThis, 'ImageData');
  const previous = globalThis.ImageData;
  globalThis.ImageData = class ImageData {
    width = 2048;
    height = 1024;
    data = new Uint8ClampedArray([194, 0, 0, 200]);
  };
  t.after(() => {
    if (had) globalThis.ImageData = previous;
    else delete globalThis.ImageData;
  });

  const data = new globalThis.ImageData();
  let getImageDataCalls = 0;
  let putPixels = null;
  const createCanvas = () => ({
    getContext: () => ({
      drawImage: () => assert.fail('ImageData must not drawImage'),
      getImageData: () => {
        getImageDataCalls += 1;
        return assert.fail('ImageData must not trigger getImageData readback');
      },
      putImageData: (pixels) => {
        putPixels = pixels.data;
      },
    }),
  });

  const { texture } = await acquireInfraredMosaic('2026-09-15T20:00:00.000Z', {
    signal: new AbortController().signal,
    mode: 100,
    createCanvas,
    fetchImpl: () => assert.fail('no fetch'),
    decodeImage: () => assert.fail('no decode'),
    frameSource: { getImage: async () => data },
  });
  assert.equal(texture.width, 2048);
  assert.equal(getImageDataCalls, 0);
  assert.deepEqual(
    [...putPixels],
    [194, 0, 0, 98],
    'alpha transfer matches non-ImageData RGBA output bit-for-bit',
  );
});
