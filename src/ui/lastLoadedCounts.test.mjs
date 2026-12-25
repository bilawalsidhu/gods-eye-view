import assert from 'node:assert/strict';
import test from 'node:test';

import { LayerLifecycle } from '../data/lifecycle.js';
import { memoryStorage } from '../testSupport/memoryStorage.mjs';
import { selectCountTiles } from './layerCounts.js';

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

test('a clock rollback after removing Starlink lets the next core poll win', async (t) => {
  let now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  useStorage(t, memoryStorage());
  const { lastLoadedCounts, recordLoadedCounts } =
    await import('./contextLists.js?rollback');
  const id = 'satellites';
  const record = (count, core = now, loaded = now, completed = now) => {
    const stats = {
      count,
      lastUpdate: core,
      countLoadedAt: loaded,
      countCompletedAt: completed,
    };
    recordLoadedCounts([{ id, enabled: true, stats }], () => true);
  };
  const coreAt = now;
  record(1300);
  now += 2000;
  record(3200, coreAt);
  now += 1000;
  const removedAt = now;
  record(1300, coreAt, coreAt);
  const removed = lastLoadedCounts.recent(id);
  assert.equal(removed.completedAt, removedAt);
  now -= 2000;
  record(1420);
  assert.equal(lastLoadedCounts.recent(id).count, 1420);
  record(1300, coreAt, coreAt, removedAt);
  record(0, removedAt, removedAt, removedAt);
  lastLoadedCounts.receive({ [id]: removed }, {});
  assert.equal(lastLoadedCounts.recent(id).count, 1420);
  assert.equal((await reloadCounts()).recent(id).count, 1420);
});

test('an unwritable store keeps fresh counts and zeros in memory', async (t) => {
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
  counts.set('dams', { count: 13, at: now, seenAt: now });
  assert.equal(counts.get('dams').count, 13);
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

  const loadWrites = storage.setItem.mock.callCount();
  assert.equal(loadWrites, 0, 'loading does not rewrite shared storage');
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
  const afterWrite = JSON.parse(storage.getItem(KEY));
  assert.deepEqual(Object.keys(afterWrite), ['dams']);
  const { dams } = afterWrite;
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

test('only a complete Satellites load replaces the kept count', async (t) => {
  let now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  useStorage(t, memoryStorage());
  const { lastLoadedCounts, recordLoadedCounts } =
    await import('./contextLists.js?satellites');
  const record = (stats) =>
    recordLoadedCounts(
      [{ id: 'satellites', enabled: true, stats }],
      () => true,
    );

  const coreAt = now;
  record({ count: 1300, lastUpdate: coreAt });
  now += 1000;
  record({ count: 3200, lastUpdate: coreAt });
  const denseAt = now;
  assert.deepEqual(lastLoadedCounts.get('satellites'), {
    count: 3200,
    at: coreAt,
    seenAt: denseAt,
    complete: true,
    completedAt: coreAt,
  });

  now += 1000;
  record({ count: 900, lastUpdate: now, degraded: true });
  now += 1000;
  record({ count: 700, lastUpdate: now, stale: true, dataAt: null });
  assert.deepEqual(lastLoadedCounts.get('satellites'), {
    count: 3200,
    at: coreAt,
    seenAt: denseAt,
    complete: true,
    completedAt: coreAt,
  });

  now += 1000;
  record({ count: 0, lastUpdate: now, countPending: true });
  assert.equal(lastLoadedCounts.get('satellites')?.count, 3200);
  now += 1000;
  // The layer turns off before Starlink finishes, leaving only the core read.
  record({ count: 1300, lastUpdate: now, countPending: true });
  assert.equal(lastLoadedCounts.get('satellites')?.count, 3200);
});

test('only a new core snapshot supersedes another tab’s dense Satellites load', async (t) => {
  let now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const tabA = await import('./contextLists.js?core');
  const tabB = await import('./contextLists.js?dense');
  const record = (tab, count, lastUpdate = now) =>
    tab.recordLoadedCounts(
      [{ id: 'satellites', enabled: true, stats: { count, lastUpdate } }],
      () => true,
    );
  const firstAt = now;
  record(tabA, 1300);
  const first = JSON.parse(storage.getItem(KEY));
  now += 10_000;
  record(tabB, 3200);
  const dense = JSON.parse(storage.getItem(KEY));
  tabA.lastLoadedCounts.receive(dense, first);
  now += 1000;
  record(tabA, 1300, firstAt);
  assert.deepEqual(
    tabA.lastLoadedCounts.recent('satellites'),
    dense.satellites,
  );
  assert.deepEqual(JSON.parse(storage.getItem(KEY)), dense);
  now += 10_000;
  const coreAt = now;
  record(tabA, 1300);
  assert.equal((await reloadCounts()).recent('satellites').count, 1300);
  now += 65_000;
  record(tabA, 1300, coreAt);
  const saved = (await reloadCounts()).recent('satellites');
  assert.equal(saved.count, 1300);
  assert.equal(saved.seenAt, coreAt);
});

test('equal-time Satellites loads follow storage even when events arrive late', async (t) => {
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const at = Date.now();
  const core = { count: 1300, at, seenAt: at, completedAt: at, complete: true };
  const peer = await reloadCounts();
  peer.set(id, core);
  const writer = await reloadCounts();
  const dense = { ...core, count: 3400 };
  writer.set(id, dense);
  const saved = JSON.parse(storage.getItem(KEY));
  peer.receive(saved, { [id]: core });
  assert.deepEqual(peer.recent(id), dense);
  peer.receive({ [id]: core }, {});
  peer.set(id, core);
  assert.deepEqual(peer.recent(id), dense);
  assert.deepEqual((await reloadCounts()).recent(id), dense);
  writer.drop(id);
  peer.receive(JSON.parse(storage.getItem(KEY)), saved);
  assert.equal(peer.recent(id), null);
});

test('unrelated and delayed tab writes cannot undo a dense load or its retry', async (t) => {
  let now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const { recordLoadedCounts, lastLoadedCounts } =
    await import('./contextLists.js?retry');
  const lastUpdate = now;
  const record = (count) =>
    recordLoadedCounts(
      [{ id: 'satellites', enabled: true, stats: { count, lastUpdate } }],
      () => true,
    );
  record(1300);
  const core = JSON.parse(storage.getItem(KEY));
  const other = await reloadCounts();
  const write = t.mock.method(storage, 'setItem', () => {
    throw new Error('storage full');
  });
  now += 1000;
  const denseAt = now;
  record(3200);
  assert.equal((await reloadCounts()).get('satellites').count, 1300);
  write.mock.restore();
  other.set('flights', { count: 42, at: now, seenAt: now });
  lastLoadedCounts.receive(JSON.parse(storage.getItem(KEY)), core);
  assert.equal(lastLoadedCounts.recent('satellites').count, 3200);
  now += 90_000;
  record(3200);
  const saved = (await reloadCounts()).get('satellites');
  assert.equal(saved.count, 3200);
  assert.equal(saved.seenAt, denseAt);
  lastLoadedCounts.receive(core, {});
  assert.deepEqual(lastLoadedCounts.recent('satellites'), saved);
});

test('an unsuccessful Satellites refresh after a week cannot revive an expired load', async (t) => {
  let now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  useStorage(t, memoryStorage());
  const { lastLoadedCounts, recordLoadedCounts } =
    await import('./contextLists.js?suspended');
  const manager = new LayerLifecycle({ scene: {} });
  let stats = {};
  let fail = false;
  manager.register({
    id: 'satellites',
    name: 'Satellites',
    updateInterval: 0,
    init() {},
    enable() {},
    update() {
      if (fail) return false;
      stats = { count: 3200, lastUpdate: now };
    },
    getStats: () => stats,
    disable() {},
    destroy() {},
  });
  t.after(() => manager.destroyAll());
  manager.subscribe(() => recordLoadedCounts(manager.getAll(), () => true));
  await manager.setEnabled('satellites', true);
  const loadedAt = now;
  assert.equal(lastLoadedCounts.recent('satellites')?.seenAt, loadedAt);

  now += 8 * 24 * 60 * 60_000;
  assert.equal(lastLoadedCounts.recent('satellites'), null);
  fail = true;
  assert.equal(await manager.refreshLayer('satellites'), false);
  assert.equal(lastLoadedCounts.get('satellites').seenAt, loadedAt);
  assert.equal(lastLoadedCounts.recent('satellites'), null);
  assert.equal((await reloadCounts()).recent('satellites'), null);

  fail = false;
  assert.equal(await manager.refreshLayer('satellites'), true);
  assert.equal(lastLoadedCounts.recent('satellites')?.seenAt, now);
});

test('a legacy Satellites count from a partial load is only a fallback', async (t) => {
  const now = Date.now();
  const at = now - 24 * 60 * 60_000;
  useStorage(
    t,
    memoryStorage({
      // The old recorder saved this shape even when a core group failed.
      [KEY]: JSON.stringify({ satellites: { count: 610, at, seenAt: at } }),
    }),
  );
  const counts = await reloadCounts();
  const tile = (worldwide) =>
    selectCountTiles([{ id: 'satellites', enabled: false }], {
      worldwide,
      recent: (id, time) => counts.recent(id, time),
      now,
      toneOf: () => 'nominal',
      kindOf: () => 'items',
    })[0];
  const summary = tile({ satellites: { count: 1300, at: now } });
  assert.equal(summary.count, 1300);
  assert.equal(summary.at, now);
  assert.equal(summary.worldwide, true);
  const fallback = tile({});
  assert.equal(fallback.count, 610);
  assert.equal(fallback.worldwide, false);
});

// The previous release's recorder: a newer read replaces the shared entry,
// and nothing replaces a removal mark.
function legacyWrite(storage, id, value) {
  const saved = JSON.parse(storage.getItem(KEY) || '{}');
  const kept = saved[id];
  if (value) {
    if (!value.removed && kept?.removed) return;
    if (
      !value.removed &&
      Number.isFinite(kept?.at) &&
      (value.at === kept.at
        ? !(value.count > 0 && kept.count > 0)
        : value.at < kept.at)
    )
      return;
    saved[id] = value;
  } else delete saved[id];
  storage.setItem(KEY, JSON.stringify(saved));
}

test('a previous release cannot erase a verified Satellites count while no updated tab is open', async (t) => {
  let now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const tile = (counts) =>
    selectCountTiles([{ id, enabled: false }], {
      worldwide: { satellites: { count: 1300, at: now } },
      recent: (layer, time) => counts.recent(layer, time),
      now,
      toneOf: () => 'nominal',
      kindOf: () => 'items',
    })[0];
  const load = (count) => ({
    count,
    at: now,
    seenAt: now,
    completedAt: now,
    complete: true,
  });
  const dense = load(3200);
  (await reloadCounts()).set(id, dense);
  // The updated tab closes; an older tab keeps saving degraded reads.
  now += 5 * 60_000;
  legacyWrite(storage, id, { count: 610, at: now, seenAt: now });
  assert.equal(JSON.parse(storage.getItem(KEY))[id].count, 610);
  const reopened = await reloadCounts();
  assert.deepEqual(reopened.recent(id), dense);
  const shown = tile(reopened);
  assert.equal(shown.count, 3200);
  assert.equal(shown.worldwide, false);

  // A newer confirmed zero from the older tab still clears it.
  now += 1000;
  legacyWrite(storage, id, { count: 0, at: now, seenAt: now });
  const cleared = await reloadCounts();
  assert.equal(cleared.recent(id), null);
  assert.equal(tile(cleared).count, 1300);

  // So does its removal mark, and lifting the mark brings nothing back.
  now += 1000;
  cleared.set(id, load(3100));
  assert.equal((await reloadCounts()).recent(id).count, 3100);
  now += 1000;
  legacyWrite(storage, id, { removed: true, seenAt: now });
  const removed = await reloadCounts();
  assert.equal(removed.recent(id), null);
  removed.set(id, load(3000));
  assert.equal((await reloadCounts()).recent(id), null);
  legacyWrite(storage, id, null);
  assert.equal((await reloadCounts()).recent(id), null);
});

test('a delayed complete load cannot outlive a newer shared legacy clear', async (t) => {
  const start = Date.UTC(2026, 11, 1);
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const original = {
    count: 3200,
    at: start,
    seenAt: start,
    completedAt: start,
    complete: true,
  };
  (await reloadCounts()).set(id, original);
  const delayed = await reloadCounts();
  now += 5_000;
  const zero = { count: 0, at: start + 1_000, seenAt: now };
  legacyWrite(storage, id, zero);
  now += 1_000;
  const at = start + 500;
  delayed.set(id, {
    count: 3100,
    at,
    seenAt: now,
    completedAt: at,
    complete: true,
  });
  const current = delayed.recent(id);
  const shared = JSON.parse(storage.getItem(KEY))[id];
  const verified = JSON.parse(storage.getItem(`${KEY}.v2`))[id];
  now = zero.seenAt + 7 * DAY;
  assert.deepEqual(
    [current, shared, verified, (await reloadCounts()).recent(id)],
    [null, zero, original, null],
  );
});

for (const clear of [false, true]) {
  const scenario = clear
    ? 'a clear and a pruned map'
    : 'a newer load and a legacy partial';
  test(`a rejected Satellites write respects ${scenario}`, async (t) => {
    const now = Date.now();
    const storage = memoryStorage();
    useStorage(t, storage);
    const id = 'satellites';
    let delayed = await reloadCounts();
    const peer = await reloadCounts();
    const winner = {
      count: 1300,
      at: now - 1_000,
      seenAt: now - 1_000,
      complete: true,
    };
    if (clear) {
      legacyWrite(storage, id, { count: 0, at: winner.at, seenAt: now });
      delayed = await reloadCounts();
    } else {
      peer.set(id, winner);
      legacyWrite(storage, id, { count: 610, at: now - 500, seenAt: now });
    }
    const before = new Map(storage.values);
    delayed.set(id, {
      count: 3200,
      at: now - 2_000,
      seenAt: now - 2_000,
      complete: true,
    });
    assert.deepEqual(
      [storage.values, delayed.recent(id)],
      [before, clear ? null : winner],
    );
    if (!clear) {
      // The winning load can still repair the shared copy.
      peer.receive(JSON.parse(storage.getItem(KEY)), {});
      assert.deepEqual(JSON.parse(storage.getItem(KEY))[id], winner);
    }
  });
}

test('a reload at expiry does not discard a peer’s new complete Satellites load', async (t) => {
  let now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const load = (count) => ({
    count,
    at: now,
    seenAt: now,
    completedAt: now,
    complete: true,
  });
  const writer = await reloadCounts();
  writer.set(id, load(3200));
  now += 7 * DAY;
  const newer = load(3100);
  const read = storage.getItem.bind(storage);
  let loaded = false;
  t.mock.method(storage, 'getItem', (key) => {
    const value = read(key);
    if (key === `${KEY}.v2` && !loaded) {
      loaded = true;
      writer.set(id, newer);
    }
    return value;
  });

  await reloadCounts();
  assert.ok(loaded);
  assert.deepEqual(writer.recent(id), newer);
  assert.deepEqual((await reloadCounts()).recent(id), newer);
});

test('receive rejects an unverified legacy Satellites partial over a confirmed zero', async (t) => {
  const now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  legacyWrite(storage, id, { count: 0, at: now - 2_000, seenAt: now - 2_000 });
  const counts = await reloadCounts();
  const partial = { count: 610, at: now - 1_000, seenAt: now };
  legacyWrite(storage, id, partial);
  counts.receive(JSON.parse(storage.getItem(KEY)), {});
  assert.equal(counts.recent(id), null);
});

test('receive mirrors a legacy confirmed Satellites zero into verified storage so partials cannot resurrect an older load', async (t) => {
  const now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const load = {
    count: 3200,
    at: now - 3_000,
    seenAt: now - 3_000,
    completedAt: now - 3_000,
    complete: true,
  };
  const zero = { count: 0, at: now - 2_000, seenAt: now - 2_000 };
  const partial = { count: 610, at: now - 1_000, seenAt: now - 1_000 };

  // Path (a): Tab A holds the complete load, receives a legacy zero, then rejects a later partial.
  const tabA = await reloadCounts();
  tabA.set(id, load);
  legacyWrite(storage, id, zero);
  tabA.receive(JSON.parse(storage.getItem(KEY)), {});
  assert.equal(tabA.recent(id), null);
  legacyWrite(storage, id, partial);
  tabA.receive(JSON.parse(storage.getItem(KEY)), {});
  assert.equal(tabA.recent(id), null);
  assert.equal((await reloadCounts()).recent(id), null);

  // Path (b): Fresh tab opens after the legacy zero while verified storage still has the older load.
  storage.values.clear();
  storage.setItem(`${KEY}.v2`, JSON.stringify({ [id]: load }));
  legacyWrite(storage, id, zero);
  const freshTab = await reloadCounts();
  assert.equal(freshTab.recent(id), null);
  legacyWrite(storage, id, partial);
  freshTab.receive(JSON.parse(storage.getItem(KEY)), {});
  assert.equal(freshTab.recent(id), null);
  assert.equal((await reloadCounts()).recent(id), null);
});

test('readLastLoaded still reads verified Satellites counts when the shared map is corrupt JSON', async (t) => {
  const now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const load = {
    count: 3200,
    at: now - 1_000,
    seenAt: now,
    completedAt: now - 1_000,
    complete: true,
  };
  storage.setItem(KEY, '{corrupt');
  storage.setItem(`${KEY}.v2`, JSON.stringify({ satellites: load }));
  const counts = await reloadCounts();
  assert.deepEqual(counts.recent('satellites'), load);
});

test('forget ignores non-finite seen timestamps without writing a malformed entry', async (t) => {
  const now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const counts = await reloadCounts();
  counts.set('dams', { count: 12, at: now - 1_000, seenAt: now - 1_000 });
  counts.forget('dams', now, NaN);
  counts.forget('dams', now, undefined);
  assert.equal(counts.recent('dams').count, 12);
  assert.equal(JSON.parse(storage.getItem(KEY)).dams.count, 12);
});

test('a complete Satellites load replaces a saved legacy count or zero with the same timestamp', async (t) => {
  const at = Date.now() - 1000;
  const storage = memoryStorage();
  useStorage(t, storage);
  for (const count of [0, 700]) {
    storage.values.clear();
    storage.setItem(
      KEY,
      JSON.stringify({ satellites: { count, at, seenAt: at } }),
    );
    const counts = await reloadCounts();
    const load = {
      count: 700,
      at,
      seenAt: Date.now(),
      completedAt: at,
      complete: true,
    };
    counts.set('satellites', load);
    assert.deepEqual(counts.get('satellites'), load);
    assert.deepEqual((await reloadCounts()).get('satellites'), load);
  }
});

test('equal-time complete Satellites writes keep the verified entry over a stale shared copy', async (t) => {
  const now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const dense = {
    count: 3400,
    at: now,
    seenAt: now,
    completedAt: now,
    complete: true,
  };
  const core = {
    count: 1300,
    at: now,
    seenAt: now,
    completedAt: now,
    complete: true,
  };
  const tabC = await reloadCounts();
  tabC.set(id, dense);
  // Split write: v2 updated to 1300@now while shared still holds 3400@now.
  storage.setItem(`${KEY}.v2`, JSON.stringify({ [id]: core }));
  assert.equal((await reloadCounts()).recent(id)?.count, 1300);

  // Receiving v2 updates tab C; a delayed shared event for 3400@now cannot revert it.
  tabC.receive(
    JSON.parse(storage.getItem(`${KEY}.v2`)),
    { [id]: dense },
    `${KEY}.v2`,
  );
  assert.equal(tabC.recent(id)?.count, 1300);
  tabC.receive(JSON.parse(storage.getItem(KEY)), {}, KEY);
  assert.equal(tabC.recent(id)?.count, 1300);
});

test('non-plain JSON in a storage event is ignored safely', async (t) => {
  const now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  let onStorage;
  const hadAdd = Object.getOwnPropertyDescriptor(
    globalThis,
    'addEventListener',
  );
  Object.defineProperty(globalThis, 'addEventListener', {
    configurable: true,
    value: (type, listener) => {
      if (type === 'storage') onStorage = listener;
    },
  });
  t.after(() => {
    if (hadAdd) Object.defineProperty(globalThis, 'addEventListener', hadAdd);
    else delete globalThis.addEventListener;
  });
  const counts = await reloadCounts();
  assert.equal(typeof onStorage, 'function');
  counts.set('dams', { count: 12, at: now, seenAt: now });
  for (const newValue of ['[]', '42', '"str"', 'null', '{bad']) {
    onStorage({ key: KEY, newValue, oldValue: '{}' });
    onStorage({ key: `${KEY}.v2`, newValue, oldValue: '[]' });
  }
  assert.equal(counts.recent('dams')?.count, 12);
});

test('startup reload ignores expired and malformed entries for other layers without rewriting storage until the next write', async (t) => {
  const now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  const raw = JSON.stringify({
    dams: { count: 12, at: now, seenAt: now },
    expired: { count: 9, at: now - 8 * DAY, seenAt: now - 8 * DAY },
    malformed: { count: 'bad', at: now, seenAt: now },
    'local-adsb': { count: 5, at: now, seenAt: now },
  });
  const storage = memoryStorage({ [KEY]: raw });
  useStorage(t, storage);
  const counts = await reloadCounts();
  assert.equal(counts.recent('dams')?.count, 12);
  assert.equal(counts.recent('expired'), null);
  assert.equal(counts.recent('malformed'), null);
  assert.equal(counts.recent('local-adsb'), null);
  assert.equal(storage.getItem(KEY), raw, 'reload does not rewrite storage');

  counts.set('ships', { count: 7, at: now, seenAt: now });
  assert.deepEqual(Object.keys(JSON.parse(storage.getItem(KEY))).sort(), [
    'dams',
    'ships',
  ]);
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
