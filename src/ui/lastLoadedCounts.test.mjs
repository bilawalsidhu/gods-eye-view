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
  counts.set('dams', { count: 12, at: now, seenAt: now });
  counts.set('ships', { count: 8, at: now, seenAt: now });
  counts.set('fires', { count: 4, at: now, seenAt: now });
  now -= 60_000;

  assert.equal(counts.recent('fires'), null);
  counts.forget('dams', now, Date.now());
  assert.deepEqual(JSON.parse(storage.getItem(KEY)).dams, {
    count: 0,
    at: now,
    seenAt: now,
  });
  counts.set('ships', { count: 3, at: now, seenAt: now });
  assert.equal(counts.recent('ships').count, 3);
  assert.equal((await reloadCounts()).get('ships').count, 3);
});

test('a failed storage prune keeps fresh counts and zero markers in memory', async (t) => {
  const now = Date.now();
  const storage = memoryStorage({
    [KEY]: JSON.stringify({
      dams: { count: 12, at: now, seenAt: now },
      ships: { count: 0, at: now, seenAt: now },
      quakes: {
        count: 40,
        at: now - 8 * 24 * 60 * 60_000,
        seenAt: now - 8 * 24 * 60 * 60_000,
      },
    }),
  });
  t.mock.method(storage, 'setItem', () => {
    throw new Error('storage full');
  });
  useStorage(t, storage);
  const counts = await reloadCounts();
  assert.equal(counts.get('dams').count, 12);
  assert.equal(counts.get('ships'), undefined);
  assert.equal(counts.get('quakes'), undefined);
  counts.set('ships', { count: 3, at: now - 1, seenAt: now - 1 });
  assert.equal(counts.get('ships'), undefined, 'the newer zero is retained');
});

test('kept counts come back after a reload, without ones past a week', async (t) => {
  let now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  const day = 24 * 60 * 60_000;
  const storage = memoryStorage({
    [KEY]: JSON.stringify({
      dams: { count: 12, at: now - day, seenAt: now - day },
      ships: { count: 40, at: now - 8 * day, seenAt: now - 8 * day },
      broken: { count: 'x', at: now, seenAt: now },
      future: { count: 9, at: now + day, seenAt: now + day },
    }),
  });
  t.mock.method(storage, 'setItem');
  useStorage(t, storage);
  const { lastLoadedCounts, LAST_LOADED_MAX_AGE_MS } = await import(
    `./contextLists.js?reload=${now}`
  );
  assert.equal(
    lastLoadedCounts.get('ships'),
    undefined,
    'old entries are dropped',
  );
  assert.equal(
    lastLoadedCounts.get('broken'),
    undefined,
    'malformed entries are dropped',
  );
  assert.equal(lastLoadedCounts.recent('dams', now).count, 12);
  assert.equal(
    lastLoadedCounts.recent('dams', now - day + LAST_LOADED_MAX_AGE_MS),
    null,
    'it expires while kept',
  );

  assert.deepEqual(
    Object.keys(JSON.parse(storage.getItem(KEY))),
    ['dams'],
    'loading prunes what expired',
  );
  const loadWrites = storage.setItem.mock.callCount();
  lastLoadedCounts.set('dams', {
    count: 12,
    at: now - day + 1_000,
    seenAt: now - day + 1_000,
  });
  assert.equal(
    storage.setItem.mock.callCount(),
    loadWrites,
    'the same count within a minute is not written',
  );
  lastLoadedCounts.set('dams', { count: 13, at: now, seenAt: now });
  assert.equal(storage.setItem.mock.callCount(), loadWrites + 1);
  const dams = JSON.parse(storage.getItem(KEY)).dams;
  assert.deepEqual([dams.count, dams.at], [13, now]);
  // A layer that loads a true zero forgets the older count.
  now += 1;
  lastLoadedCounts.forget('dams', now, Date.now());
  assert.equal(lastLoadedCounts.recent('dams', now), null);
  const saved = JSON.parse(storage.getItem(KEY));
  assert.deepEqual(Object.keys(saved), ['dams']);
  assert.equal(saved.dams.count, 0);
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
  const entry = { count: 1, at: Date.now(), seenAt: Date.now() };
  const storage = memoryStorage({
    [KEY]: JSON.stringify({ 'osm-places': entry, dams: entry }),
  });
  useStorage(t, storage);
  const { lastLoadedCounts } = await import('./contextLists.js?local-only');
  assert.equal(lastLoadedCounts.get('osm-places'), undefined);
  assert.equal(lastLoadedCounts.get('dams').count, 1);
  lastLoadedCounts.set('local-adsb', entry);
  assert.equal(lastLoadedCounts.get('local-adsb'), undefined);
  assert.equal(JSON.parse(storage.getItem(KEY))['local-adsb'], undefined);
});

test('the never-kept layers are the local-only ones', async (t) => {
  const { APPLICATION_LAYER_METADATA } =
    await import('../app/constructCatalog.js');
  useStorage(t, memoryStorage());
  const lastLoadedCounts = await reloadCounts();
  const entry = { count: 1, at: Date.now(), seenAt: Date.now() };
  const neverKept = APPLICATION_LAYER_METADATA.filter(({ id }) => {
    lastLoadedCounts.set(id, entry);
    return lastLoadedCounts.get(id) === undefined;
  });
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
    lastLoadedCounts.set('quakes', { count: 12, at: now, seenAt: now });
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
  a.set('earthquakes', { count: 12, at: now, seenAt: now });
  b.set('fires', { count: 42, at: now, seenAt: now });
  const c = await reloadCounts();
  assert.ok(c.get('earthquakes') && c.get('fires'));
});

test('a stale tab does not restore a count another tab cleared', async (t) => {
  const now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage({
    [KEY]: JSON.stringify({
      dams: { count: 5, at: now - 1000, seenAt: now - 1000 },
    }),
  });
  useStorage(t, storage);
  const a = await reloadCounts();
  const b = await reloadCounts();
  a.forget('dams', now, Date.now());
  b.set('fires', { count: 42, at: now, seenAt: now });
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
  a.set('dams', { count: 12, at: now, seenAt: now });
  a.set('ships', { count: 24, at: now + 2000, seenAt: now + 2000 });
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

test('an older positive written after a newer confirmed zero does not come back on reload', async (t) => {
  const T = Date.now();
  const storage = memoryStorage({
    [KEY]: JSON.stringify({
      quakes: { count: 5, at: T - 120_000, seenAt: T - 120_000 },
    }),
  });
  useStorage(t, storage);
  const a = await import(`./contextLists.js?tab=${++loadNumber}`);
  const b = await import(`./contextLists.js?tab=${++loadNumber}`);
  const rows = (count, at) => [
    { id: 'quakes', enabled: true, stats: { count, lastUpdate: at } },
  ];
  // Tab A confirms a zero at T.
  a.recordLoadedCounts(rows(0, T), () => true);
  const zero = JSON.parse(storage.getItem(KEY)).quakes;
  assert.deepEqual([zero.count, zero.at], [0, T]);
  // Tab B, holding its T-1 min snapshot, reports a different positive (filter change, no refetch).
  b.recordLoadedCounts(rows(7, T - 60_000), () => true);
  // Tab A sees the same zero again.
  a.recordLoadedCounts(rows(0, T), () => true);
  const c = await reloadCounts();
  assert.equal(
    c.recent('quakes'),
    null,
    'stale positive older than the confirmed zero was restored',
  );
  a.recordLoadedCounts(rows(6, T - 30_000), () => true);
  assert.equal(a.lastLoadedCounts.recent('quakes'), null);
});

test('an older positive in another tab does not overwrite a newer positive on reload', async (t) => {
  useStorage(t, memoryStorage());
  const at = Date.now();
  const a = await reloadCounts();
  const b = await reloadCounts();
  a.set('quakes', { count: 9, at, seenAt: at });
  b.set('quakes', { count: 4, at: at - 60_000, seenAt: at - 60_000 });
  const c = await reloadCounts();
  assert.deepEqual(c.get('quakes'), { count: 9, at, seenAt: at });
});

test('a stored zero read at start-up refuses an older positive', async (t) => {
  const at = Date.now();
  useStorage(
    t,
    memoryStorage({
      [KEY]: JSON.stringify({ quakes: { count: 0, at, seenAt: at } }),
    }),
  );
  const lastLoadedCounts = await reloadCounts();
  lastLoadedCounts.set('quakes', {
    count: 4,
    at: at - 60_000,
    seenAt: at - 60_000,
  });
  assert.equal(lastLoadedCounts.recent('quakes'), null);
});

test('an older count in the same tab does not replace a newer one', async (t) => {
  useStorage(t, memoryStorage());
  const at = Date.now();
  const lastLoadedCounts = await reloadCounts();
  lastLoadedCounts.set('quakes', { count: 9, at, seenAt: at });
  lastLoadedCounts.set('quakes', {
    count: 4,
    at: at - 60_000,
    seenAt: at - 60_000,
  });
  assert.deepEqual(lastLoadedCounts.get('quakes'), {
    count: 9,
    at,
    seenAt: at,
  });
});

test('the same zero forgotten twice is not written again', async (t) => {
  const storage = memoryStorage();
  useStorage(t, storage);
  const at = Date.now();
  const lastLoadedCounts = await reloadCounts();
  lastLoadedCounts.forget('quakes', at, Date.now());
  assert.equal(JSON.parse(storage.getItem(KEY)).quakes.count, 0);
  // Another tab drops the stored zero.
  storage.values.delete(KEY);
  lastLoadedCounts.forget('quakes', at, Date.now());
  assert.equal(storage.getItem(KEY), null);
});

const DAY = 24 * 60 * 60_000;

test('a count loaded now from an eight-day-old edition is kept for a week from the load', async (t) => {
  useStorage(t, memoryStorage());
  const { recordLoadedCounts, lastLoadedCounts } = await import(
    `./contextLists.js?tab=${++loadNumber}`
  );
  const now = Date.now();
  recordLoadedCounts(
    [
      {
        id: 's2-ghostmaps',
        enabled: true,
        stats: { count: 240, lastUpdate: now - 8 * DAY },
      },
    ],
    () => true,
  );
  assert.ok(lastLoadedCounts.recent('s2-ghostmaps', now));
});

test('a five-day-old edition is still kept three days after loading', async (t) => {
  useStorage(t, memoryStorage());
  const { recordLoadedCounts, lastLoadedCounts } = await import(
    `./contextLists.js?tab=${++loadNumber}`
  );
  const now = Date.now();
  recordLoadedCounts(
    [
      {
        id: 'earthquakes',
        enabled: true,
        stats: { count: 12, lastUpdate: now - 5 * DAY },
      },
    ],
    () => true,
  );
  assert.ok(lastLoadedCounts.recent('earthquakes', now + 3 * DAY));
});

test('a count kept from an old edition survives a reload', async (t) => {
  useStorage(t, memoryStorage());
  const { recordLoadedCounts } = await import(
    `./contextLists.js?tab=${++loadNumber}`
  );
  recordLoadedCounts(
    [
      {
        id: 's2-ghostmaps',
        enabled: true,
        stats: { count: 240, lastUpdate: Date.now() - 8 * DAY },
      },
    ],
    () => true,
  );
  const reloaded = await reloadCounts();
  assert.equal(reloaded.get('s2-ghostmaps')?.count, 240);
});

test('a completed empty Street Level read forgets the kept count', async (t) => {
  useStorage(t, memoryStorage());
  const { recordLoadedCounts, lastLoadedCounts } = await import(
    `./contextLists.js?tab=${++loadNumber}`
  );
  const now = Date.now();
  const row = (count, loadedAt) => ({
    id: 'street-level',
    enabled: true,
    stats: { count, loading: false, error: null, countNoun: null, loadedAt },
  });
  recordLoadedCounts([row(120, now - 5000)], () => true);
  assert.ok(lastLoadedCounts.recent('street-level', now + 1000));
  recordLoadedCounts([row(0, now - 1000)], () => true);
  assert.equal(lastLoadedCounts.recent('street-level', now + 2000), null);
});

test('a partial empty read keeps the kept count', async (t) => {
  useStorage(t, memoryStorage());
  const { recordLoadedCounts, lastLoadedCounts } = await import(
    `./contextLists.js?tab=${++loadNumber}`
  );
  const now = Date.now();
  const row = (count, lastUpdate, partial) => ({
    id: 'alpr-cameras',
    enabled: true,
    stats: { count, loading: false, error: null, lastUpdate, partial },
  });
  recordLoadedCounts([row(42, now - 5000, false)], () => true);
  recordLoadedCounts([row(0, now - 1000, true)], () => true);
  assert.equal(lastLoadedCounts.recent('alpr-cameras', now + 1000)?.count, 42);
});

test('a Street Level zero with no newer read keeps the count', async (t) => {
  useStorage(t, memoryStorage());
  const { recordLoadedCounts, lastLoadedCounts } = await import(
    `./contextLists.js?tab=${++loadNumber}`
  );
  const now = Date.now();
  const row = (count) => ({
    id: 'street-level',
    enabled: true,
    stats: { count, loading: false, error: null, loadedAt: now - 5000 },
  });
  recordLoadedCounts([row(120)], () => true);
  recordLoadedCounts([row(0)], () => true);
  assert.equal(lastLoadedCounts.recent('street-level', now + 1000)?.count, 120);
});
