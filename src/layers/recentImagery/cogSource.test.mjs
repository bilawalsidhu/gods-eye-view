// Range reads, shared block and decode caches, and the production TIFF opener.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRangeSource,
  createRangeLimiter,
  createByteCache,
} from './cogSource.js';
import { cacheDecodedTiles, createCogOpener } from './cogWorker.js';
import { withRetry } from './retryFetch.js';
import { tiffEndingAt, serveRanges } from './testDoubles.mjs';
import { until } from '../../testSupport/until.mjs';

const W = 16;
const H = 16;
const RGB = [10, 20, 30];

async function readFirstPixel(url) {
  const open = createCogOpener();
  const tiff = await open(url);
  const image = await tiff.getImage(0);
  const bands = await image.readRasters({
    window: [0, 0, W, H],
    interleave: false,
    signal: new AbortController().signal,
  });
  return [bands[0][0], bands[1][0], bands[2][0]];
}

test('a strip ending exactly at 65,536 bytes reads like one ending a byte later', async (t) => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = serveRanges({
    'https://cogs.invalid/aligned.tif': tiffEndingAt(65536),
    'https://cogs.invalid/control.tif': tiffEndingAt(65537),
  });
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  assert.deepEqual(
    await readFirstPixel('https://cogs.invalid/control.tif'),
    RGB,
  );
  assert.deepEqual(
    await readFirstPixel('https://cogs.invalid/aligned.tif'),
    RGB,
  );
});

test('a decoded tile is reused and decoded once', async () => {
  let calls = 0;
  const image = {
    getTileWidth: () => 2,
    getTileHeight: () => 2,
    getBytesPerPixel: () => 3,
    async getTileOrStrip(x, y, sample) {
      calls++;
      if (calls === 2) throw Error('decode failed');
      return { x, y, sample, data: new ArrayBuffer(12) };
    },
  };
  cacheDecodedTiles(image, 'image', createByteCache(48));
  await Promise.all([
    image.getTileOrStrip(0, 0, 0),
    image.getTileOrStrip(0, 0, 0),
  ]);
  await image.getTileOrStrip(0, 0, 0);
  assert.equal(calls, 1);
  await assert.rejects(image.getTileOrStrip(1, 0, 0), /decode failed/);
  await image.getTileOrStrip(1, 0, 0);
  assert.equal(calls, 3);
});

const WORK_WIDTH = 1024;
const STRIP_ROWS = 600; // one strip ≈ 1.84 MB, like a full-res TCI internal tile
const STRIPS = 10;

test('40 neighbouring tile reads over 10 internal blocks download about the working set once', async (t) => {
  const unique = WORK_WIDTH * STRIP_ROWS * STRIPS * 3;
  const bytes = tiffEndingAt(4096 + unique, undefined, {
    width: WORK_WIDTH,
    stripRows: STRIP_ROWS,
    strips: STRIPS,
  });
  const url = 'https://cogs.invalid/scene.tif';
  let served = 0;
  const fetchImpl = serveRanges(
    { [url]: bytes },
    {
      async onRange(length) {
        served += length;
        // A download takes a turn of the event loop, so reads overlap.
        await new Promise((resolve) => setImmediate(resolve));
      },
    },
  );
  const tiff = await createCogOpener({ fetchImpl })(url);
  const reads = Array.from(
    { length: 40 },
    (_, k) => (k % STRIPS) * STRIP_ROWS + 100,
  );
  let next = 0;
  let failures = 0;
  const lane = async () => {
    while (next < reads.length) {
      const row = reads[next++];
      const image = await tiff.getImage(0);
      try {
        await image.readRasters({
          window: [100, row, 161, row + 61],
          interleave: false,
          signal: new AbortController().signal,
        });
      } catch {
        failures += 1;
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, lane));
  t.diagnostic(
    `served ${(served / 1e6).toFixed(1)} MB, unique ${(unique / 1e6).toFixed(1)} MB, failed reads ${failures}`,
  );
  assert.equal(failures, 0);
  assert.ok(
    served <= unique * 1.5,
    `served ${served} > 1.5 × unique ${unique}`,
  );
});

const rangeReader = (fetchImpl, options) =>
  createRangeSource('file', {
    fetchImpl,
    blocks: createByteCache(8),
    limiter: createRangeLimiter(),
    blockSize: 4,
    ...options,
  });
const slice = [{ offset: 0, length: 4 }];
const answer = () =>
  new Response(Uint8Array.of(1, 2, 3, 4), {
    status: 206,
    headers: { 'Content-Range': 'bytes 0-3/4' },
  });
test('one download is shared by concurrent reads of the same block', async () => {
  let calls = 0;
  const source = rangeReader(() => {
    calls++;
    return answer();
  });
  const [a, b] = await Promise.all([source.fetch(slice), source.fetch(slice)]);
  assert.deepEqual(a, b);
  assert.equal(calls, 1);
});
test('a full 206 with a hidden Content-Range leaves the file size unknown', async () => {
  let calls = 0;
  const source = rangeReader(() => {
    calls++;
    return new Response(Uint8Array.of(1, 2, 3, 4), { status: 206 });
  });
  const [part] = await source.fetch([{ offset: 1, length: 3 }]);
  assert.deepEqual([...new Uint8Array(part)], [2, 3, 4]);
  await source.fetch([{ offset: 4, length: 4 }]);
  assert.equal(calls, 2);
});

test('a short 206 with a hidden Content-Range discovers EOF and zero-fills', async () => {
  const bodies = [
    [1, 2, 3, 4],
    [5, 6],
  ];
  let calls = 0;
  const source = rangeReader(() => {
    calls++;
    return new Response(Uint8Array.from(bodies.shift()), { status: 206 });
  });
  await source.fetch(slice);
  const [part] = await source.fetch([{ offset: 4, length: 4 }]);
  assert.deepEqual([...new Uint8Array(part)], [5, 6, 0, 0]);
  await source.fetch(slice);
  const [tail] = await source.fetch([{ offset: 6, length: 4 }]);
  assert.deepEqual([...new Uint8Array(tail)], [0, 0, 0, 0]);
  assert.equal(calls, 2);
});

test('an empty 206 with a hidden Content-Range is refused', async () => {
  await assert.rejects(
    rangeReader(() => new Response(null, { status: 206 })).fetch(slice),
    /range/i,
  );
});

test('a 200 answer to a range request is refused', async () => {
  await assert.rejects(
    rangeReader(() => new Response('data')).fetch(slice),
    /ignored the byte range/,
  );
});
test('a Content-Range that does not match the request is refused', async () => {
  await assert.rejects(
    rangeReader(
      () =>
        new Response('abc', {
          status: 206,
          headers: { 'Content-Range': 'bytes 1-3/4' },
        }),
    ).fetch(slice),
    /Content-Range/,
  );
});
test('a body longer than the range is cancelled', async () => {
  let cancelled = false;
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(new Uint8Array(5));
    },
    cancel() {
      cancelled = true;
    },
  });
  await assert.rejects(
    rangeReader(
      () =>
        new Response(stream, {
          status: 206,
          headers: { 'Content-Range': 'bytes 0-3/4' },
        }),
    ).fetch(slice),
    /length/,
  );
  assert.ok(cancelled);
});
test('a read needing more than 32 ranges is refused', async () => {
  const source = rangeReader(() => assert.fail('unexpected fetch'));
  await assert.rejects(
    source.fetch(
      Array.from({ length: 33 }, (_, i) => ({ offset: i * 8, length: 1 })),
    ),
    /too large/,
  );
});
test('a download shared by two reads survives the abort of the read that started it', async () => {
  let started;
  const ready = new Promise((r) => (started = r));
  const controller = new AbortController();
  let calls = 0;
  const source = rangeReader((url, { signal }) => {
    calls++;
    started();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(answer()), 10);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(signal.reason);
        },
        { once: true },
      );
    });
  });
  const first = source.fetch(slice, controller.signal);
  await ready;
  const second = source.fetch(slice);
  controller.abort();
  await assert.rejects(first, { name: 'AbortError' });
  assert.deepEqual([...new Uint8Array((await second)[0])], [1, 2, 3, 4]);
  assert.equal(calls, 1);
});

/**
 * A file of `size` bytes (byte i is i % 251) served by range, recording each
 * request. Each answer waits for `hold` when given, else a turn of the event
 * loop.
 */
function recordingServer(size, { exposeRange = true, hold = null } = {}) {
  const file = new Uint8Array(size);
  for (let i = 0; i < size; i++) file[i] = i % 251;
  const requests = [];
  let active = 0;
  const server = {
    file,
    requests,
    peak: 0,
    async fetchImpl(url, init) {
      const [, a, b] = /bytes=(\d+)-(\d+)/.exec(init.headers.Range);
      const start = Number(a);
      const end = Math.min(Number(b), size - 1);
      requests.push({ start, length: Number(b) - start + 1 });
      server.peak = Math.max(server.peak, ++active);
      try {
        await (hold ?? new Promise((resolve) => setImmediate(resolve)));
        init.signal?.throwIfAborted();
        return new Response(file.slice(start, end + 1), {
          status: 206,
          headers: exposeRange
            ? { 'Content-Range': `bytes ${start}-${end}/${size}` }
            : {},
        });
      } finally {
        active--;
      }
    },
  };
  return server;
}

const KIB = 1024;
const cogReader = (server, options) =>
  createRangeSource('cog', {
    fetchImpl: server.fetchImpl,
    blocks: createByteCache(32 * 1024 * KIB),
    limiter: createRangeLimiter(),
    ...options,
  });

test('a 2 MiB internal tile is fetched as four parallel 512 KiB parts', async () => {
  const server = recordingServer(4096 * KIB);
  const source = cogReader(server);
  const offset = 64 * KIB + 100;
  const [part] = await source.fetch([{ offset, length: 2048 * KIB - 200 }]);
  assert.deepEqual(
    server.requests.map((r) => r.length),
    [512 * KIB, 512 * KIB, 512 * KIB, 512 * KIB],
  );
  assert.equal(server.peak, 4);
  assert.deepEqual(
    new Uint8Array(part),
    server.file.subarray(offset, offset + 2048 * KIB - 200),
  );
});

test('a run is split into even parts of at most 512 KiB', async () => {
  const server = recordingServer(4096 * KIB);
  // 28 blocks (1.75 MiB) → 4 × 7 blocks, not 8 + 8 + 8 + 4.
  await cogReader(server).fetch([{ offset: 0, length: 1792 * KIB }]);
  assert.deepEqual(
    server.requests.map((r) => r.length / KIB),
    [448, 448, 448, 448],
  );
  const small = recordingServer(4096 * KIB);
  await cogReader(small).fetch([{ offset: 0, length: 300 * KIB }]);
  assert.equal(
    small.requests.length,
    1,
    'a run of 512 KiB or less is one range',
  );
});

test('parts of one download are shared by a concurrent read of the same bytes', async () => {
  const server = recordingServer(2048 * KIB);
  const source = cogReader(server);
  const slice = [{ offset: 0, length: 1024 * KIB }];
  const [a, b] = await Promise.all([source.fetch(slice), source.fetch(slice)]);
  assert.equal(server.requests.length, 2);
  assert.deepEqual(new Uint8Array(a), new Uint8Array(b));
});

test('a 416 answer is refused', async () => {
  const source = rangeReader(() => new Response(null, { status: 416 }));
  await assert.rejects(source.fetch(slice), /Content-Range/);
});

test('parts shared with a live read keep running when the read that started them aborts', async () => {
  let release;
  const hold = new Promise((resolve) => (release = resolve));
  const server = recordingServer(4096 * KIB, { hold });
  const source = cogReader(server);
  const slice = [{ offset: 0, length: 2048 * KIB }];
  const controller = new AbortController();
  const first = source.fetch(slice, controller.signal);
  const second = source.fetch(slice);
  // All four parts are downloading when the first read aborts.
  await until(() => server.requests.length === 4);
  controller.abort();
  release();
  await assert.rejects(first, { name: 'AbortError' });
  const [bytes] = await second;
  assert.deepEqual(new Uint8Array(bytes), server.file.subarray(0, 2048 * KIB));
  assert.equal(server.requests.length, 4);
});

test('a download every read has left is aborted, and the next read starts it again', async () => {
  let release;
  const hold = new Promise((resolve) => (release = resolve));
  const server = recordingServer(4096 * KIB, { hold });
  const source = cogReader(server);
  const slices = [{ offset: 0, length: 2048 * KIB }];
  const controller = new AbortController();
  const first = source.fetch(slices, controller.signal);
  // All four parts are downloading when the only read aborts.
  await until(() => server.requests.length === 4);
  controller.abort();
  release();
  await assert.rejects(first, { name: 'AbortError' });
  const [bytes] = await source.fetch(slices);
  assert.deepEqual(new Uint8Array(bytes), server.file.subarray(0, 2048 * KIB));
  assert.equal(server.requests.length, 8);
});

test('the limiter runs six at once, and a read holding four yields to the next read', async () => {
  const limit = createRangeLimiter();
  const started = [];
  let active = 0;
  let peak = 0;
  const releases = [];
  const op = (name) => () =>
    new Promise((resolve) => {
      started.push(name);
      peak = Math.max(peak, ++active);
      releases.push(() => {
        active--;
        resolve();
      });
    });
  const tile = {};
  const other = {};
  const all = [
    ...Array.from({ length: 8 }, (_, i) => limit(op(`a${i}`), undefined, tile)),
  ];
  await Promise.resolve();
  // The first read fills every free slot.
  assert.deepEqual(started, ['a0', 'a1', 'a2', 'a3', 'a4', 'a5']);
  all.push(
    limit(op('b0'), undefined, other),
    limit(op('b1'), undefined, other),
  );
  releases.shift()();
  await until(() => started.length === 7);
  // Five of the first read still run, so the second read goes next.
  assert.equal(started.at(-1), 'b0');
  releases.shift()();
  await until(() => started.length === 8);
  assert.equal(started.at(-1), 'b1');
  // The first read is never starved: its parts run as slots free.
  while (releases.length) {
    releases.shift()();
    await until(() => releases.length > 0 || started.length === 10);
  }
  await Promise.all(all);
  assert.deepEqual(started.slice(-2), ['a6', 'a7']);
  assert.equal(peak, 6);
});

test('prefetch fills the block cache, and a later read fetches nothing more', async () => {
  const server = recordingServer(8192 * KIB);
  const source = cogReader(server);
  const slices = [
    { offset: 0, length: 1024 * KIB },
    { offset: 4096 * KIB, length: 1024 * KIB },
  ];
  await source.prefetch(slices);
  assert.equal(server.requests.length, 4, 'two 1 MiB runs as 512 KiB parts');
  assert.equal(
    server.requests.reduce((sum, r) => sum + r.length, 0),
    2048 * KIB,
  );
  const [a, b] = await source.fetch(slices);
  assert.equal(server.requests.length, 4);
  assert.deepEqual(
    new Uint8Array(b),
    server.file.subarray(4096 * KIB, 5120 * KIB),
  );
  assert.equal(a.byteLength, 1024 * KIB);
  await source.prefetch(slices);
  assert.equal(server.requests.length, 4);
});

test('a failed prefetch rejects nothing, and the read that needs the bytes fetches them', async () => {
  let fail = true;
  const server = recordingServer(1024 * KIB);
  const source = cogReader({
    fetchImpl: async (url, init) => {
      if (fail) throw new TypeError('network down');
      return server.fetchImpl(url, init);
    },
  });
  await source.prefetch([{ offset: 0, length: 512 * KIB }]);
  fail = false;
  const [bytes] = await source.fetch([{ offset: 0, length: 512 * KIB }]);
  assert.equal(bytes.byteLength, 512 * KIB);
});

function droppedBody() {
  return new ReadableStream({
    start(controller) {
      controller.error(new TypeError('connection lost'));
    },
  });
}

test('reads overlapping a dropped prefetch share a download of just the blocks they need', async () => {
  const server = recordingServer(16);
  const ranges = [];
  const source = rangeReader((url, init) => {
    ranges.push(init.headers.Range);
    if (ranges.length > 1) return server.fetchImpl(url, init);
    // The headers have arrived, so fetch's HTTP retries are already over.
    return new Response(droppedBody(), { status: 206 });
  });
  const ahead = source.prefetch([{ offset: 0, length: 16 }]);
  const read = () => source.fetch([{ offset: 3, length: 4 }]);
  const [[a], [b]] = await Promise.all([read(), read()]);
  await ahead;
  assert.deepEqual(new Uint8Array(a), server.file.subarray(3, 7));
  assert.deepEqual(a, b);
  assert.deepEqual(ranges, ['bytes=0-15', 'bytes=0-7']);
});

test('a failed demand read after a dropped prefetch is final', async () => {
  let calls = 0;
  const source = rangeReader(() => {
    throw new TypeError(`failure ${++calls}`);
  });
  const ahead = source.prefetch(slice);
  await assert.rejects(source.fetch(slice), /failure 2/);
  await ahead;
  assert.equal(calls, 2);
});

test('recovering a dropped prefetch shares the original 32-range limit', async () => {
  const server = recordingServer(264);
  let calls = 0;
  const source = rangeReader((url, init) => {
    if (++calls === 1) throw new TypeError('connection lost');
    return server.fetchImpl(url, init);
  });
  const ahead = source.prefetch(slice);
  // The first block is loading. The other 32 disjoint blocks use the budget.
  const slices = Array.from({ length: 33 }, (_, i) => ({
    offset: i * 8,
    length: 1,
  }));
  await assert.rejects(source.fetch(slices), /too large/);
  await ahead;
  assert.equal(calls, 33);
});

test('an aborted reader leaves the prefetch without starting another request', async () => {
  let calls = 0;
  const source = rangeReader(() => {
    calls++;
    throw new TypeError('connection lost');
  });
  const controller = new AbortController();
  const ahead = source.prefetch(slice);
  const read = source.fetch(slice, controller.signal);
  controller.abort(new TypeError('reader left'));
  await assert.rejects(read, /reader left/);
  await ahead;
  assert.equal(calls, 1);
});

test('a dropped error body does not override Retry-After on a throttled prefetch', async () => {
  let calls = 0;
  const source = rangeReader(
    withRetry(async () => {
      calls++;
      return new Response(droppedBody(), {
        status: 429,
        headers: { 'Retry-After': '60' },
      });
    }),
  );
  const ahead = source.prefetch(slice);
  await assert.rejects(source.fetch(slice), /Content-Range/);
  await ahead;
  assert.equal(calls, 1);
});

test('an urgent read starts ahead of reads already queued', async () => {
  const limit = createRangeLimiter();
  const started = [];
  const releases = [];
  const op = (name) => () =>
    new Promise((resolve) => {
      started.push(name);
      releases.push(resolve);
    });
  // Six reads of six files fill every slot; another file's read waits.
  const all = Array.from({ length: 6 }, (_, i) =>
    limit(op(`a${i}`), undefined, {}),
  );
  await Promise.resolve();
  all.push(limit(op('tile'), undefined, {}));
  all.push(limit(op('mask'), undefined, {}, { urgent: true }));
  releases.shift()();
  await until(() => started.length === 7);
  assert.equal(started.at(-1), 'mask');
  while (releases.length) {
    releases.shift()();
    await until(() => releases.length > 0 || started.length === 8);
  }
  await Promise.all(all);
});

test('a range source marked urgent asks the limiter to go first', async () => {
  const calls = [];
  const limiter = (operation, signal, lane, options) => {
    calls.push(options);
    return operation();
  };
  const read = rangeReader(async () => answer(), { limiter, urgent: true });
  await read.fetch(slice);
  assert.deepEqual(calls, [{ urgent: true }]);
});

test('a COG range the bucket turns away with 503 Slow Down is read again', async (t) => {
  const realFetch = globalThis.fetch;
  const serve = serveRanges({
    'https://cogs.invalid/busy.tif': tiffEndingAt(65537),
  });
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    calls += 1;
    if (calls === 1)
      return new Response('SlowDown', {
        status: 503,
        headers: { 'Retry-After': '0' },
      });
    return serve(url, init);
  };
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  assert.deepEqual(await readFirstPixel('https://cogs.invalid/busy.tif'), RGB);
  assert.ok(calls >= 2);
});
