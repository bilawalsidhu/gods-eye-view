import assert from 'node:assert/strict';
import test from 'node:test';

import { memoryStorage } from '../testSupport/memoryStorage.mjs';

const KEY = 'gevLastLoadedCounts';
let loadNumber = 0;
function reloadCounts() {
  return import(`./contextLists.js?tab=${++loadNumber}`).then(
    (module) => module.lastLoadedCounts,
  );
}

function useStorage(t, storage) {
  const before = globalThis.localStorage;
  globalThis.localStorage = storage;
  t.after(() => {
    globalThis.localStorage = before;
  });
}

test('a clock rollback invalidates future counts and lets a current zero replace them', async (t) => {
  let now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const counts = await reloadCounts();
  counts.set('dams', { count: 12, at: now });
  counts.set('ships', { count: 8, at: now });
  counts.set('fires', { count: 4, at: now });
  now -= 60_000;

  assert.equal(counts.recent('fires'), null);
  assert.ok(counts.forget('dams', now));
  assert.deepEqual(JSON.parse(storage.getItem(KEY)).dams, {
    count: 0,
    at: now,
  });
  counts.set('ships', { count: 3, at: now });
  assert.equal(counts.recent('ships').count, 3);
  assert.equal((await reloadCounts()).get('ships').count, 3);
});

test('a failed storage prune keeps fresh counts and zero markers in memory', async (t) => {
  const now = Date.now();
  const storage = memoryStorage({
    [KEY]: JSON.stringify({
      dams: { count: 12, at: now },
      ships: { count: 0, at: now },
      quakes: { count: 40, at: now - 8 * 24 * 60 * 60_000 },
    }),
  });
  t.mock.method(storage, 'setItem', () => {
    throw new Error('storage full');
  });
  useStorage(t, storage);
  const counts = await reloadCounts();
  assert.deepEqual([...counts.keys()], ['dams']);
  assert.equal(counts.get('dams').count, 12);
  counts.set('ships', { count: 3, at: now - 1 });
  assert.equal(counts.get('ships'), undefined, 'the newer zero is retained');
});

test('kept counts come back after a reload, without ones past a week', async (t) => {
  let now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  const day = 24 * 60 * 60_000;
  const storage = memoryStorage({
    [KEY]: JSON.stringify({
      dams: { count: 12, at: now - day },
      ships: { count: 40, at: now - 8 * day },
      broken: { count: 'x', at: now },
      future: { count: 9, at: now + day },
    }),
  });
  t.mock.method(storage, 'setItem');
  useStorage(t, storage);
  const { lastLoadedCounts, LAST_LOADED_MAX_AGE_MS } = await import(
    `./contextLists.js?reload=${now}`
  );
  assert.deepEqual(
    [...lastLoadedCounts.keys()],
    ['dams'],
    'old and malformed entries are dropped',
  );
  assert.equal(lastLoadedCounts.recent('dams', now).count, 12);
  assert.equal(
    lastLoadedCounts.recent('dams', now - day + LAST_LOADED_MAX_AGE_MS),
    null,
    'it expires while kept',
  );

  // Loading writes the kept list back once, without what it dropped.
  assert.deepEqual(Object.keys(JSON.parse(storage.getItem(KEY))), ['dams']);
  const loadWrites = storage.setItem.mock.callCount();
  lastLoadedCounts.set('dams', { count: 12, at: now - day + 1_000 });
  assert.equal(
    storage.setItem.mock.callCount(),
    loadWrites,
    'the same count within a minute is not written',
  );
  lastLoadedCounts.set('dams', { count: 13, at: now });
  assert.equal(storage.setItem.mock.callCount(), loadWrites + 1);
  assert.deepEqual(JSON.parse(storage.getItem(KEY)).dams, {
    count: 13,
    at: now,
  });
  // A layer that loads a true zero forgets the older count.
  now += 1;
  lastLoadedCounts.forget('dams', now);
  assert.equal(lastLoadedCounts.recent('dams', now), null);
  assert.deepEqual(JSON.parse(storage.getItem(KEY)), {
    dams: { count: 0, at: now },
  });
});

test('a zero read no later than the kept count keeps it; a newer loaded zero forgets it', async () => {
  const { lastLoadedCounts, recordLoadedCounts } =
    await import('./contextLists.js?zero');
  const now = Date.now() - 10;
  const record = (stats) =>
    recordLoadedCounts([{ id: 'alpr', enabled: true, stats }], () => true);
  record({ count: 50, lastUpdate: now });
  record({ count: 0, lastUpdate: now, status: 'zoom-in' });
  assert.equal(lastLoadedCounts.get('alpr').count, 50);
  record({ count: 2, countNoun: 'Cities', lastUpdate: now + 5 });
  assert.equal(lastLoadedCounts.get('alpr').count, 50);
  record({ count: 0, lastUpdate: now + 10 });
  assert.equal(lastLoadedCounts.recent('alpr', now + 10), null);
});

test('local-only layers are never kept', async (t) => {
  const entry = { count: 1, at: Date.now() };
  const storage = memoryStorage({
    [KEY]: JSON.stringify({ 'osm-places': entry, dams: entry }),
  });
  useStorage(t, storage);
  const { lastLoadedCounts } = await import('./contextLists.js?local-only');
  assert.deepEqual([...lastLoadedCounts.keys()], ['dams']);
  lastLoadedCounts.set('local-adsb', entry);
  assert.equal(lastLoadedCounts.get('local-adsb'), undefined);
  assert.deepEqual(Object.keys(JSON.parse(storage.getItem(KEY))), ['dams']);
});

test('the never-kept layers are the local-only ones', async (t) => {
  const { APPLICATION_LAYER_METADATA } =
    await import('../app/constructCatalog.js');
  useStorage(t, memoryStorage());
  const lastLoadedCounts = await reloadCounts();
  const entry = { count: 1, at: Date.now() };
  const neverKept = APPLICATION_LAYER_METADATA.filter(
    ({ id }) => !lastLoadedCounts.set(id, entry).has(id),
  );
  assert.ok(neverKept.length > 0);
  assert.ok(
    neverKept.every((row) => row.disposition === 'local-only'),
    'only local-only layers are refused',
  );
  assert.equal(
    neverKept.length,
    APPLICATION_LAYER_METADATA.filter((row) => row.disposition === 'local-only')
      .length,
    'every local-only layer is refused',
  );
});

test('an unchanged count polled every 30 s keeps advancing its saved timestamp', async (t) => {
  let now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const lastLoadedCounts = await reloadCounts();
  const start = now;
  for (let s = 0; s <= 120; s += 30) {
    now = start + s * 1000;
    lastLoadedCounts.set('quakes', { count: 12, at: now });
  }
  const reloaded = await reloadCounts();
  assert.ok(
    now - reloaded.get('quakes').at <= 60_000,
    `restored timestamp is ${(now - reloaded.get('quakes').at) / 1000}s older than the last poll`,
  );
});

test('two tabs saving different layers both survive a reload', async (t) => {
  const now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const a = await reloadCounts();
  const b = await reloadCounts();
  a.set('earthquakes', { count: 12, at: now });
  b.set('fires', { count: 42, at: now });
  const c = await reloadCounts();
  assert.deepEqual([...c.keys()].sort(), ['earthquakes', 'fires']);
});

test('a stale tab does not restore a count another tab cleared', async (t) => {
  const now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage({
    [KEY]: JSON.stringify({ dams: { count: 5, at: now - 1000 } }),
  });
  useStorage(t, storage);
  const a = await reloadCounts();
  const b = await reloadCounts();
  a.forget('dams', now);
  b.set('fires', { count: 42, at: now });
  const c = await reloadCounts();
  assert.equal(
    c.get('dams'),
    undefined,
    'confirmed zero was undone by the stale tab',
  );
});

test('a later confirmed zero in another tab clears only an older saved count', async (t) => {
  useStorage(t, memoryStorage());
  const now = Date.now() - 2000;
  const a = await reloadCounts();
  const b = await import(`./contextLists.js?tab=${++loadNumber}`);
  a.set('dams', { count: 12, at: now });
  a.set('ships', { count: 24, at: now + 2000 });
  b.recordLoadedCounts(
    ['dams', 'ships'].map((id) => ({
      id,
      enabled: true,
      stats: { count: 0, lastUpdate: now + 1000 },
    })),
    () => true,
  );
  const reloaded = await reloadCounts();
  assert.equal(reloaded.get('dams'), undefined);
  assert.equal(reloaded.get('ships')?.count, 24);
});
