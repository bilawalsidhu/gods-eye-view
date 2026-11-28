// Self-check of the blob cache: node --test src/render/webgpu/blobCache.test.mjs
import assert from 'node:assert/strict';
import { createBlobCache } from './blobCache.js';

const loads = [];
const load = (url, signal) =>
  new Promise((resolve, reject) => {
    const job = { url, signal, resolve: () => resolve(`blob:${url}`) };
    signal.addEventListener('abort', () => reject(new Error('aborted')));
    loads.push(job);
  });
const cache = createBlobCache({ load, max: 2 });

// Two callers of one URL share one request.
const a = cache.get('a');
const a2 = cache.get('a');
assert.equal(loads.length, 1);
loads[0].resolve();
assert.deepEqual(await Promise.all([a, a2]), ['blob:a', 'blob:a']);

// A finished URL is a hit, no new request.
assert.equal(await cache.get('a'), 'blob:a');
assert.equal(loads.length, 1);

// The shared request survives one caller aborting, and is aborted when all do.
const c1 = new AbortController();
const c2 = new AbortController();
const b1 = cache.get('b', c1.signal);
const b2 = cache.get('b', c2.signal);
c1.abort();
await assert.rejects(b1);
assert.equal(
  loads[1].signal.aborted,
  false,
  'still wanted by the second caller',
);
c2.abort();
await assert.rejects(b2);
assert.equal(loads[1].signal.aborted, true, 'aborted once nobody wants it');

// After that abort a new caller starts a fresh request.
const b3 = cache.get('b');
assert.equal(loads.length, 3);
loads[2].resolve();
assert.equal(await b3, 'blob:b');

// LRU: max 2 entries; 'a' was used last before 'b', so adding 'c' evicts 'a'.
const c = cache.get('c');
loads[3].resolve();
await c;
assert.equal(cache.size, 2);
cache.get('a');
assert.equal(loads.length, 5, "'a' was evicted and is fetched again");
console.log('ok: shared in-flight, hits, abort refcount, LRU', cache.stats);
