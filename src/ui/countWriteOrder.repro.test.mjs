import assert from 'node:assert/strict';
import test from 'node:test';
import { memoryStorage } from '../testSupport/memoryStorage.mjs';

const KEY = 'gevLastLoadedCounts';
let n = 0;
const load = () => import(`./contextLists.js?repro=${++n}`);

test('an older positive written after a newer confirmed zero does not come back on reload', async (t) => {
  const before = globalThis.localStorage;
  t.after(() => {
    globalThis.localStorage = before;
  });
  const T = Date.now();
  const storage = memoryStorage({
    [KEY]: JSON.stringify({ quakes: { count: 5, at: T - 120_000 } }),
  });
  globalThis.localStorage = storage;
  const a = await load();
  const b = await load();
  const rows = (count, at) => [
    { id: 'quakes', enabled: true, stats: { count, lastUpdate: at } },
  ];
  // Tab A confirms a zero at T.
  a.recordLoadedCounts(rows(0, T), () => true);
  assert.deepEqual(JSON.parse(storage.getItem(KEY)).quakes, {
    count: 0,
    at: T,
  });
  // Tab B, holding its T-1 min snapshot, reports a different positive (filter change, no refetch).
  b.recordLoadedCounts(rows(7, T - 60_000), () => true);
  // Tab A sees the same zero again.
  a.recordLoadedCounts(rows(0, T), () => true);
  const c = await load();
  assert.equal(
    c.lastLoadedCounts.recent('quakes'),
    null,
    'stale positive older than the confirmed zero was restored',
  );
  a.recordLoadedCounts(rows(6, T - 30_000), () => true);
  assert.equal(a.lastLoadedCounts.recent('quakes'), null);
});

test('an older positive in another tab does not overwrite a newer positive on reload', async (t) => {
  const before = globalThis.localStorage;
  t.after(() => {
    globalThis.localStorage = before;
  });
  globalThis.localStorage = memoryStorage();
  const at = Date.now();
  const a = await load();
  const b = await load();
  a.lastLoadedCounts.set('quakes', { count: 9, at });
  b.lastLoadedCounts.set('quakes', { count: 4, at: at - 60_000 });
  const c = await load();
  assert.deepEqual(c.lastLoadedCounts.get('quakes'), { count: 9, at });
});

test('a stored zero read at start-up refuses an older positive', async (t) => {
  const before = globalThis.localStorage;
  t.after(() => {
    globalThis.localStorage = before;
  });
  const at = Date.now();
  globalThis.localStorage = memoryStorage({
    [KEY]: JSON.stringify({ quakes: { count: 0, at } }),
  });
  const { lastLoadedCounts } = await load();
  lastLoadedCounts.set('quakes', { count: 4, at: at - 60_000 });
  assert.equal(lastLoadedCounts.recent('quakes'), null);
});

test('an older count in the same tab does not replace a newer one', async (t) => {
  const before = globalThis.localStorage;
  t.after(() => {
    globalThis.localStorage = before;
  });
  globalThis.localStorage = memoryStorage();
  const at = Date.now();
  const { lastLoadedCounts } = await load();
  lastLoadedCounts.set('quakes', { count: 9, at });
  lastLoadedCounts.set('quakes', { count: 4, at: at - 60_000 });
  assert.deepEqual(lastLoadedCounts.get('quakes'), { count: 9, at });
});

test('the same zero forgotten twice is not written again', async (t) => {
  const before = globalThis.localStorage;
  t.after(() => {
    globalThis.localStorage = before;
  });
  const storage = memoryStorage();
  globalThis.localStorage = storage;
  const at = Date.now();
  const { lastLoadedCounts } = await load();
  assert.equal(lastLoadedCounts.forget('quakes', at), true);
  // Another tab drops the stored zero.
  storage.values.delete(KEY);
  assert.equal(lastLoadedCounts.forget('quakes', at), false);
  assert.equal(storage.getItem(KEY), null);
});
