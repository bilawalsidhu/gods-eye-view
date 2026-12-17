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

function capStorage(t, storage) {
  const used = () =>
    [...storage.values].reduce(
      (total, [key, value]) => total + key.length + value.length,
      0,
    );
  const quota = used();
  const save = storage.setItem.bind(storage);
  return t.mock.method(storage, 'setItem', (key, value) => {
    const existing = storage.getItem(key);
    const extra =
      value.length + (existing === null ? key.length : -existing.length);
    if (used() + extra > quota) throw new Error('storage full');
    save(key, value);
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
  storage.removeItem = (key) => storage.values.delete(key);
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
  now += 1000;
  legacyWrite(storage, id, { count: 610, at: now, seenAt: now });
  assert.equal(tile(await reloadCounts()).count, 1300);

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

for (const journaled of [false, true]) {
  const source = journaled ? 'journaled' : 'shared';
  test(`a delayed complete load cannot outlive a newer ${source} legacy clear`, async (t) => {
    const start = Date.UTC(2026, 11, 1);
    let now = start;
    t.mock.method(Date, 'now', () => now);
    const storage = memoryStorage();
    useStorage(t, storage);
    const id = 'satellites';
    const original = { count: 3200, at: start, seenAt: start, complete: true };
    (await reloadCounts()).set(id, original);
    const delayed = await reloadCounts();
    now += 5_000;
    const zero = { count: 0, at: start + 1_000, seenAt: now };
    legacyWrite(storage, id, zero);
    const partial = { count: 600, at: start + 1_300, seenAt: now };
    if (journaled) {
      await reloadCounts();
      legacyWrite(storage, id, partial);
    }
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
      [journaled ? partial : null, journaled ? partial : zero, original, null],
    );
  });
}

for (const clear of [false, true]) {
  const scenario = clear
    ? 'a clear and a pruned map'
    : 'a newer load and a legacy partial';
  test(`a rejected Satellites write respects ${scenario}`, async (t) => {
    const now = Date.now();
    const storage = memoryStorage();
    useStorage(t, storage);
    const id = 'satellites';
    const delayed = await reloadCounts();
    const peer = await reloadCounts();
    const winner = {
      count: 1300,
      at: now - 1_000,
      seenAt: now - 1_000,
      complete: true,
    };
    if (clear) {
      peer.forget(id, winner.at, now);
      storage.removeItem(KEY);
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

for (const tab of ['writer', 'peer', 'reopened']) {
  test(`a verified clear still blocks delayed loads after a legacy partial in the ${tab} tab`, async (t) => {
    const now = Date.now();
    const storage = memoryStorage();
    useStorage(t, storage);
    const id = 'satellites';
    const writer = await reloadCounts();
    const peer = await reloadCounts();
    writer.forget(id, now - 2_000, now);
    const zero = JSON.parse(storage.getItem(KEY));
    peer.receive(JSON.parse(storage.getItem(`${KEY}.v2`)), {}, `${KEY}.v2`);
    peer.receive(zero, {});
    const partial = { count: 600, at: now - 1_000, seenAt: now };
    legacyWrite(storage, id, partial);
    writer.receive({ [id]: partial }, zero);
    peer.receive({ [id]: partial }, zero);
    const counts = { writer, peer, reopened: await reloadCounts() }[tab];
    assert.deepEqual(counts.recent(id), partial);
    const older = {
      count: 3100,
      at: now - 3_000,
      seenAt: now - 3_000,
      complete: true,
    };
    counts.receive({ [id]: older }, {});
    const afterEvent = counts.recent(id);
    counts.set(id, older);
    assert.deepEqual([afterEvent, counts.recent(id)], [partial, partial]);
  });
}

async function satelliteRecorder() {
  const { lastLoadedCounts, recordLoadedCounts } = await import(
    `./contextLists.js?tab=${++loadNumber}`
  );
  return {
    counts: lastLoadedCounts,
    record(count, at, loadedAt = at, completedAt = loadedAt) {
      const stats = {
        count,
        lastUpdate: at,
        countLoadedAt: loadedAt,
        countCompletedAt: completedAt,
      };
      recordLoadedCounts(
        [{ id: 'satellites', enabled: true, stats }],
        () => true,
      );
    },
  };
}

test('a visible legacy partial allows a newer confirmed clear to block a delayed load', async (t) => {
  const start = Date.UTC(2026, 11, 1);
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const first = await satelliteRecorder();
  first.record(3200, start);
  now = start + 1_000;
  first.record(0, now);
  now = start + 1_300;
  const partial = { count: 600, at: now, seenAt: now };
  legacyWrite(storage, id, partial);
  const reopened = await satelliteRecorder();
  assert.deepEqual(reopened.counts.recent(id), partial);

  reopened.record(0, start + 1_200);
  reopened.record(3100, start + 1_100);
  assert.deepEqual(
    [reopened.counts.recent(id), (await reloadCounts()).recent(id)],
    [partial, partial],
  );
  assert.deepEqual(JSON.parse(storage.getItem(`${KEY}.v2`))[id], {
    count: 0,
    at: start + 1_200,
    seenAt: now,
  });

  now = start + 1_400;
  reopened.record(3300, now);
  assert.equal((await reloadCounts()).recent(id).count, 3300);
});

test('a clear retired during the write preserves a load waiting for storage space', async (t) => {
  const start = Date.UTC(2026, 11, 1);
  const loaded = start + 2_000;
  let now = loaded;
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const local = await satelliteRecorder();
  const cap = capStorage(t, storage);
  local.record(3200, loaded);
  cap.mock.restore();
  const original = local.counts.recent(id);
  assert.equal(original.count, 3200);
  assert.equal(storage.getItem(`${KEY}.v2`), null);

  now = start + 5_000;
  const zero = { count: 0, at: start + 3_000, seenAt: now };
  legacyWrite(storage, id, zero);
  // Stepping the clock back places the clear's seenAt in the future, retiring it during writeLastLoaded.
  now = start + 4_000;
  local.record(0, zero.at);
  const immediate = local.counts.recent(id);
  local.counts.receive({ [id]: zero }, {});
  const afterEvent = local.counts.recent(id);
  assert.equal(storage.getItem(`${KEY}.v2`), null);

  local.record(3200, loaded);
  assert.deepEqual(
    [
      immediate,
      afterEvent,
      local.counts.recent(id),
      (await reloadCounts()).recent(id),
    ],
    [original, original, original, original],
  );
});

test('a clear retired during the write preserves an unsaved retry load over an older complete load', async (t) => {
  const start = Date.UTC(2026, 11, 1);
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const local = await satelliteRecorder();
  local.record(1300, start);

  now = start + 2_000;
  const cap = t.mock.method(storage, 'setItem', () => {
    throw new Error('storage full');
  });
  local.record(3200, start, now, now);
  cap.mock.restore();
  const original = local.counts.recent(id);
  assert.equal(original.count, 3200);
  assert.equal(JSON.parse(storage.getItem(`${KEY}.v2`))[id].count, 1300);

  now = start + 5_000;
  const zero = { count: 0, at: start + 3_000, seenAt: now };
  legacyWrite(storage, id, zero);
  now = start + 4_000;
  local.record(0, zero.at);
  const immediate = local.counts.recent(id);
  local.counts.receive({ [id]: zero }, {});
  const afterEvent = local.counts.recent(id);

  local.record(3200, start, start + 2_000, start + 2_000);
  assert.deepEqual(
    [
      immediate,
      afterEvent,
      local.counts.recent(id),
      (await reloadCounts()).recent(id),
    ],
    [original, original, original, original],
  );
});

test('a clear retired during the write preserves an unsaved retry load over a journaled clear and fresh legacy partial', async (t) => {
  const start = Date.UTC(2026, 11, 1);
  const loaded = start + 2_000;
  let now = loaded;
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const local = await satelliteRecorder();
  const cap = capStorage(t, storage);
  local.record(3200, loaded);
  cap.mock.restore();
  const original = local.counts.recent(id);
  assert.equal(original.count, 3200);
  assert.equal(storage.getItem(`${KEY}.v2`), null);

  now = start + 5_000;
  const zero = { count: 0, at: start + 3_000, seenAt: now };
  legacyWrite(storage, id, zero);
  await reloadCounts();

  now = start + 4_000;
  legacyWrite(storage, id, { count: 600, at: start + 3_500, seenAt: now });
  local.record(0, zero.at);
  const immediate = local.counts.recent(id);
  local.counts.receive({ [id]: zero }, {});
  const afterEvent = local.counts.recent(id);

  local.record(3200, loaded);
  assert.deepEqual(
    [
      immediate,
      afterEvent,
      local.counts.recent(id),
      (await reloadCounts()).recent(id),
    ],
    [original, original, original, original],
  );
});

test('a delayed clear behind a newer journaled clear preserves the load for rollback', async (t) => {
  const start = Date.UTC(2026, 11, 1);
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const first = await satelliteRecorder();
  first.record(3200, start);
  const original = first.counts.recent(id);
  const delayed = await satelliteRecorder();
  now = start + 5_000;
  legacyWrite(storage, id, { count: 0, at: start + 1_200, seenAt: now });
  assert.equal((await reloadCounts()).recent(id), null);
  const partial = { count: 600, at: start + 1_300, seenAt: now };
  legacyWrite(storage, id, partial);

  now = start + 6_000;
  delayed.record(0, start + 1_000);
  assert.deepEqual(delayed.counts.recent(id), partial);
  const verified = JSON.parse(storage.getItem(`${KEY}.v2`))[id];
  assert.deepEqual((await reloadCounts()).recent(id), partial);
  now = start + 4_500;
  assert.deepEqual(
    [verified, (await reloadCounts()).recent(id)],
    [original, original],
  );
});

test('refreshing a clear drops the superseded load even behind a newer partial', async (t) => {
  const start = Date.UTC(2026, 11, 1);
  const now = start + 3_000;
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const local = await satelliteRecorder();
  local.record(0, start + 1_000);
  local.record(3200, start + 1_500);
  const peer = await satelliteRecorder();
  peer.record(0, start + 2_000);
  const partial = { count: 600, at: start + 2_500, seenAt: now };
  legacyWrite(storage, id, partial);

  local.record(0, start + 900);
  assert.deepEqual(local.counts.recent(id), partial);
  local.record(3100, start + 1_900);
  assert.deepEqual(local.counts.recent(id), partial);
});

test('an expired clear behind a partial allows a fresh observation at the same core time', async (t) => {
  const at = Date.UTC(2026, 11, 1);
  let now = at;
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const local = await satelliteRecorder();
  local.record(0, at);
  now += 7 * DAY;
  const partial = { count: 600, at: at + 300, seenAt: now };
  legacyWrite(storage, id, partial);
  local.counts.receive({ [id]: partial }, {});

  local.record(0, at);
  assert.equal(JSON.parse(storage.getItem(`${KEY}.v2`))[id].seenAt, at);
  local.record(0, at, now);
  local.record(3100, at - 500, now, at - 500);
  assert.deepEqual(
    [local.counts.recent(id), (await reloadCounts()).recent(id)],
    [partial, partial],
  );
  assert.deepEqual(JSON.parse(storage.getItem(`${KEY}.v2`))[id], {
    count: 0,
    at,
    seenAt: now,
  });
});

test('receiving a legacy zero retires only earlier verified Satellites loads', async (t) => {
  let now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const entry = (count) => ({ count, at: now, seenAt: now });
  const counts = await reloadCounts();
  counts.set(id, { ...entry(3200), complete: true });
  const delayed = await reloadCounts();
  now += 1000;
  const zero = entry(0);
  legacyWrite(storage, id, zero);
  counts.receive({ [id]: zero }, {});
  assert.equal(counts.recent(id), null);
  now += 1000;
  legacyWrite(storage, id, entry(610));
  assert.equal((await reloadCounts()).recent(id)?.complete, undefined);

  const newer = { ...entry(3100), complete: true };
  (await reloadCounts()).set(id, newer);
  // A delayed callback from the older load must leave the newer write intact.
  delayed.receive({ [id]: zero }, {});
  assert.deepEqual((await reloadCounts()).recent(id), newer);
});

test('a legacy zero cannot erase a verified load written while recording the clear', async (t) => {
  let now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const entry = (count) => ({ count, at: now, seenAt: now });
  const counts = await reloadCounts();
  const peer = await reloadCounts();
  counts.set(id, { ...entry(3200), complete: true });
  now += 1000;
  const zero = entry(0);
  legacyWrite(storage, id, zero);
  let newer;
  const save = storage.setItem.bind(storage);
  t.mock.method(storage, 'setItem', (key, value) => {
    if (!newer && key.startsWith(`${KEY}.v2`)) {
      now += 1000;
      newer = { ...entry(3100), complete: true };
      peer.set(id, newer);
    }
    save(key, value);
  });
  counts.receive({ [id]: zero }, {});
  assert.ok(newer);
  now += 1000;
  legacyWrite(storage, id, entry(610));
  assert.deepEqual((await reloadCounts()).recent(id), newer);
});

test('a reopened Satellites tile receives an accepted legacy clear from a peer', async (t) => {
  let now = Date.UTC(2026, 11, 1);
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const entry = (count) => ({ count, at: now, seenAt: now });
  const opener = await reloadCounts();
  opener.set(id, { ...entry(3200), complete: true });
  now += 1000;
  const zero = entry(0);
  legacyWrite(storage, id, zero);
  now += 1000;
  legacyWrite(storage, id, entry(610));
  const peer = await reloadCounts();
  assert.equal(peer.recent(id).count, 3200);
  const listener = globalThis.addEventListener;
  let receive;
  globalThis.addEventListener = (name, fn) => {
    if (name === 'storage') receive = fn;
  };
  let reopened;
  try {
    reopened = await reloadCounts();
  } finally {
    if (listener) globalThis.addEventListener = listener;
    else delete globalThis.addEventListener;
  }
  const prior = new Map(storage.values);
  opener.receive({ [id]: zero }, {});
  for (const [key, value] of storage.values)
    if (value !== prior.get(key))
      receive({ key, oldValue: prior.get(key), newValue: value });
  assert.equal(reopened.recent(id), null);
});

test('a legacy clear does not return after the clock catches up to it', async (t) => {
  const start = Date.UTC(2026, 11, 1);
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const atNow = (count) => ({ count, at: now, seenAt: now });
  const counts = await reloadCounts();
  counts.set(id, { ...atNow(3200), completedAt: now, complete: true });
  const peer = await reloadCounts();
  const events = [];
  const save = storage.setItem.bind(storage);
  const remove = storage.removeItem.bind(storage);
  t.mock.method(storage, 'setItem', (key, value) => {
    events.push([key, value, storage.getItem(key)]);
    save(key, value);
  });
  t.mock.method(storage, 'removeItem', (key) => {
    events.push([key, null, storage.getItem(key)]);
    remove(key);
  });
  now = start + 60_000;
  const zero = atNow(0);
  legacyWrite(storage, id, zero);
  counts.receive({ [id]: zero }, {});
  assert.equal(counts.recent(id), null);

  now = start + 30_000;
  const corrected = { ...atNow(1420), completedAt: now, complete: true };
  counts.set(id, corrected);
  assert.deepEqual(counts.recent(id), corrected);

  now = start + 61_000;
  assert.deepEqual((await reloadCounts()).recent(id), corrected);

  // Deliver the queued creation and removal events in their original order.
  for (const [key, saved, previous] of [...events])
    peer.receive(JSON.parse(saved ?? '{}'), JSON.parse(previous ?? '{}'), key);
  assert.deepEqual(peer.recent(id), corrected);
  assert.deepEqual((await reloadCounts()).recent(id), corrected);
});

test('a tab that first receives a legacy clear during rollback retires it', async (t) => {
  const start = Date.UTC(2026, 11, 1);
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const atNow = (count) => ({ count, at: now, seenAt: now });
  const counts = await reloadCounts();
  const peer = await reloadCounts();
  counts.set(id, { ...atNow(3200), completedAt: now, complete: true });
  now = start + 60_000;
  const zero = atNow(0);
  legacyWrite(storage, id, zero);
  counts.receive({ [id]: zero }, {});
  const markerKey = [...storage.values.keys()].find((key) =>
    key.startsWith(`${KEY}.v2.zero:`),
  );
  assert.ok(markerKey);
  now = start + 30_000;
  peer.receive({ [id]: zero }, {});
  peer.receive(zero, {}, markerKey);
  const corrected = { ...atNow(1420), completedAt: now, complete: true };
  peer.set(id, corrected);
  assert.deepEqual(peer.recent(id), corrected);

  now = start + 61_000;
  assert.deepEqual((await reloadCounts()).recent(id), corrected);
});

test('startup during rollback retires a shared legacy clear without a new poll', async (t) => {
  const start = Date.UTC(2026, 11, 1);
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const atNow = (count) => ({ count, at: now, seenAt: now });
  const counts = await reloadCounts();
  const original = { ...atNow(3200), completedAt: now, complete: true };
  counts.set(id, original);
  now = start + 60_000;
  const zero = atNow(0);
  legacyWrite(storage, id, zero);
  counts.receive({ [id]: zero }, {});

  now = start + 30_000;
  assert.deepEqual((await reloadCounts()).recent(id), original);
  now = start + 61_000;
  assert.deepEqual((await reloadCounts()).recent(id), original);

  now = zero.seenAt + 7 * DAY;
  assert.equal((await reloadCounts()).recent(id), null);
  now = start + 61_000;
  assert.deepEqual((await reloadCounts()).recent(id), original);
});

test('a tab with a partial count restores its verified load when a peer retires a clear', async (t) => {
  const start = Date.UTC(2026, 11, 1);
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const atNow = (count) => ({ count, at: now, seenAt: now });
  const counts = await reloadCounts();
  const original = { ...atNow(3200), completedAt: now, complete: true };
  counts.set(id, original);
  now = start + 60_000;
  const zero = atNow(0);
  legacyWrite(storage, id, zero);
  counts.receive({ [id]: zero }, {});
  assert.equal(counts.recent(id), null);
  now = start + 70_000;
  const partial = atNow(610);
  legacyWrite(storage, id, partial);
  counts.receive({ [id]: partial }, { [id]: zero });
  assert.deepEqual(counts.recent(id), partial);
  const before = new Map(storage.values);

  now = start + 30_000;
  assert.deepEqual((await reloadCounts()).recent(id), original);
  for (const [key, value] of storage.values)
    if (!before.has(key)) counts.receive(JSON.parse(value), {}, key);
  for (const [key, value] of before)
    if (!storage.values.has(key)) counts.receive({}, JSON.parse(value), key);
  assert.deepEqual(counts.recent(id), original);
});

for (const writeOtherLayer of [false, true]) {
  const scenario = writeOtherLayer
    ? 'an unrelated count write'
    : 'an off-layer read';
  test(`${scenario} retires a future clear in an open tab`, async (t) => {
    const start = Date.UTC(2026, 11, 1);
    let now = start;
    t.mock.method(Date, 'now', () => now);
    const storage = memoryStorage();
    useStorage(t, storage);
    const id = 'satellites';
    const atNow = (count) => ({ count, at: now, seenAt: now });
    const counts = await reloadCounts();
    const original = { ...atNow(3200), completedAt: now, complete: true };
    counts.set(id, original);
    now = start + 60_000;
    const zero = atNow(0);
    legacyWrite(storage, id, zero);
    counts.receive({ [id]: zero }, {});
    assert.equal(counts.recent(id), null);

    now = start + 30_000;
    if (writeOtherLayer) {
      counts.set('flights', atNow(19));
      now = start + 61_000;
    }
    assert.deepEqual(counts.recent(id), original);
    now = start + 61_000;
    assert.deepEqual((await reloadCounts()).recent(id), original);
  });
}

test('re-observing a retired legacy snapshot does not clear a corrected load', async (t) => {
  const start = Date.UTC(2026, 11, 1);
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const atNow = (count) => ({ count, at: now, seenAt: now });
  const { lastLoadedCounts: counts, recordLoadedCounts } = await import(
    `./contextLists.js?tab=${++loadNumber}`
  );
  counts.set(id, { ...atNow(3200), completedAt: now, complete: true });
  now = start + 60_000;
  const zero = atNow(0);
  legacyWrite(storage, id, zero);
  counts.receive({ [id]: zero }, {});

  now = start + 30_000;
  const corrected = { ...atNow(1420), completedAt: now, complete: true };
  counts.set(id, corrected);
  const observedAgain = { ...zero, seenAt: now };
  legacyWrite(storage, id, observedAgain);
  assert.deepEqual(JSON.parse(storage.getItem(KEY))[id], observedAgain);
  counts.receive({ [id]: observedAgain }, {});
  assert.deepEqual(counts.recent(id), corrected);
  now = start + 61_000;
  assert.deepEqual((await reloadCounts()).recent(id), corrected);
  recordLoadedCounts(
    [
      {
        id,
        enabled: true,
        stats: {
          count: 0,
          lastUpdate: zero.at,
          countLoadedAt: zero.at,
          countCompletedAt: zero.at,
        },
      },
    ],
    () => true,
  );
  assert.deepEqual(counts.recent(id), corrected);
  assert.deepEqual((await reloadCounts()).recent(id), corrected);

  const newZero = atNow(0);
  legacyWrite(storage, id, newZero);
  counts.receive({ [id]: newZero }, {});
  assert.equal(counts.recent(id), null);
  assert.equal((await reloadCounts()).recent(id), null);
});

for (const [origin, scenario] of [
  [
    'read',
    'a storage quota still lets an obsolete clear give way to its retirement',
  ],
  [
    'startup',
    'startup at quota retires a later clear saved while no updated tab was open',
  ],
  [
    'event',
    'a delayed storage event at quota retires a later unjournaled clear',
  ],
]) {
  test(scenario, async (t) => {
    const start = Date.UTC(2026, 11, 1);
    let now = start;
    t.mock.method(Date, 'now', () => now);
    const storage = memoryStorage();
    useStorage(t, storage);
    const id = 'satellites';
    const atNow = (count) => ({ count, at: now, seenAt: now });
    const counts = await reloadCounts();
    const original = { ...atNow(3200), completedAt: now, complete: true };
    counts.set(id, original);
    now = start + 60_000;
    const zero = atNow(0);
    legacyWrite(storage, id, zero);
    counts.receive({ [id]: zero }, {});
    assert.equal(counts.recent(id), null);
    let later;
    if (origin !== 'read') {
      now = start + 70_000;
      later = atNow(0);
      legacyWrite(storage, id, later);
    }

    capStorage(t, storage);
    const shared = storage.getItem(KEY);
    const verified = storage.getItem(`${KEY}.v2`);
    now = start + 30_000;
    if (origin === 'event') counts.receive({ [id]: later }, { [id]: zero });
    else {
      const observer = origin === 'startup' ? await reloadCounts() : counts;
      assert.deepEqual(observer.recent(id), original);
    }
    assert.equal(storage.getItem(KEY), shared);
    assert.equal(storage.getItem(`${KEY}.v2`), verified);

    now = start + 71_000;
    assert.deepEqual((await reloadCounts()).recent(id), original);
  });
}

for (const [origin, scenario] of [
  ['shared', 'startup retires a future observation in the shared count'],
  ['journal', 'startup retires a future observation in the journal'],
  [
    'event',
    'a delayed event retires the clear immediately before a valid local zero',
  ],
  [
    'local',
    'a delayed event retires a clear originally written by the same tab',
  ],
]) {
  test(`${scenario} without rejecting the next valid zero`, async (t) => {
    const start = Date.UTC(2026, 11, 1);
    let now = start;
    t.mock.method(Date, 'now', () => now);
    const storage = memoryStorage();
    useStorage(t, storage);
    const id = 'satellites';
    const recorder = await import(`./contextLists.js?tab=${++loadNumber}`);
    const counts = recorder.lastLoadedCounts;
    counts.set(id, {
      count: 3200,
      at: now,
      seenAt: now,
      completedAt: now,
      complete: true,
    });
    const at = start + 60_000;
    const seen = start + (origin === 'journal' ? 120_000 : 60_000);
    now = seen;
    const zero = { count: 0, at, seenAt: seen };
    if (origin === 'local') counts.forget(id, at, seen);
    else {
      legacyWrite(storage, id, zero);
      counts.receive({ [id]: zero }, {});
    }
    // A legacy startup discarded its copy during a clock correction.
    storage.removeItem(KEY);
    now = start + (origin === 'journal' ? 90_000 : 120_000);
    const later = { ...zero, seenAt: now };
    legacyWrite(storage, id, later);
    now = start + 90_000;
    const live = origin === 'event' || origin === 'local';
    if (live) {
      counts.receive({}, { [id]: zero });
      counts.receive({ [id]: later }, {});
    }
    const { lastLoadedCounts, recordLoadedCounts } = live
      ? recorder
      : await import(`./contextLists.js?tab=${++loadNumber}`);
    const valid = start + 55_000;
    recordLoadedCounts(
      [
        {
          id,
          enabled: true,
          stats: {
            count: 0,
            lastUpdate: valid,
            countLoadedAt: valid,
            countCompletedAt: valid,
          },
        },
      ],
      () => true,
    );
    assert.equal(lastLoadedCounts.recent(id), null);
    const peer = await reloadCounts();
    peer.set(id, {
      count: 1420,
      at: start + 50_000,
      seenAt: now,
      completedAt: start + 50_000,
      complete: true,
    });
    assert.equal((await reloadCounts()).recent(id), null);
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

for (const phase of [
  'reconciliation',
  'the storage write',
  'a write at quota',
]) {
  test(`a clear retired during ${phase} cannot replace the verified load`, async (t) => {
    const retiredLocalClear = phase === 'reconciliation';
    const start = Date.UTC(2026, 11, 1);
    let now = start + 60_000;
    t.mock.method(Date, 'now', () => now);
    const storage = memoryStorage();
    useStorage(t, storage);
    const id = 'satellites';
    const { lastLoadedCounts, recordLoadedCounts } = await import(
      `./contextLists.js?tab=${++loadNumber}`
    );
    if (retiredLocalClear) lastLoadedCounts.forget(id, now, now);
    now = start + 50_000;
    const original = {
      count: 3200,
      at: now,
      seenAt: now,
      completedAt: now,
      complete: true,
    };
    const writer = retiredLocalClear ? await reloadCounts() : lastLoadedCounts;
    writer.set(id, original);

    const zeroAt = start + 55_000;
    now = start + 120_000;
    legacyWrite(storage, id, { count: 0, at: zeroAt, seenAt: now });
    if (phase === 'a write at quota') capStorage(t, storage);
    const verified = storage.getItem(`${KEY}.v2`);
    now = start + 90_000;
    recordLoadedCounts(
      [
        {
          id,
          enabled: true,
          stats: {
            count: 0,
            lastUpdate: zeroAt,
            countLoadedAt: zeroAt,
            countCompletedAt: zeroAt,
          },
        },
      ],
      () => true,
    );
    assert.equal(storage.getItem(`${KEY}.v2`), verified);
    assert.deepEqual(lastLoadedCounts.recent(id), original);
    assert.deepEqual((await reloadCounts()).recent(id), original);
  });
}

test('a tab applies its matching peer clear without waiting for the storage event', async (t) => {
  const start = Date.UTC(2026, 11, 1);
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const first = await reloadCounts();
  first.set(id, {
    count: 3200,
    at: now,
    seenAt: now,
    completedAt: now,
    complete: true,
  });
  const peer = await reloadCounts();
  const zeroAt = start + 1_000;
  now = start + 5_000;
  peer.forget(id, zeroAt, now);
  const originalShared = storage.getItem(KEY);
  const originalVerified = storage.getItem(`${KEY}.v2`);

  now = start + 6_000;
  first.forget(id, zeroAt, now);
  assert.equal(first.recent(id), null);
  assert.equal(storage.getItem(KEY), originalShared);
  assert.equal(storage.getItem(`${KEY}.v2`), originalVerified);
  assert.equal((await reloadCounts()).recent(id), null);
});

for (const sharedOnly of [true, false]) {
  const storageCase = sharedOnly
    ? 'only the shared clear exists'
    : 'the shared copy fails at quota';
  test(`matching clear keeps its original age when ${storageCase}`, async (t) => {
    const start = Date.UTC(2026, 11, 1);
    let now = start;
    t.mock.method(Date, 'now', () => now);
    const storage = memoryStorage();
    useStorage(t, storage);
    const id = 'satellites';
    const counts = await reloadCounts();
    counts.set(id, {
      count: 3200,
      at: now,
      seenAt: now,
      completedAt: now,
      complete: true,
    });
    const peer = await reloadCounts();
    const at = start + 1_000;
    const seenAt = start + 5_000;
    now = seenAt;
    if (sharedOnly) legacyWrite(storage, id, { count: 0, at, seenAt });
    else {
      peer.forget(id, at, seenAt);
      storage.removeItem(KEY);
    }
    const limited = sharedOnly ? null : capStorage(t, storage);
    now = start + 6_000;
    counts.forget(id, at, now);
    limited?.mock.restore();
    assert.equal(JSON.parse(storage.getItem(`${KEY}.v2`))[id].seenAt, seenAt);

    now = start + 5_500;
    const older = {
      count: 3100,
      at: start + 500,
      seenAt: now,
      completedAt: start + 500,
      complete: true,
    };
    counts.receive({ [id]: older }, {});
    assert.equal(counts.recent(id), null);
    assert.equal((await reloadCounts()).recent(id), null);
  });
}

test('a genuine local clear survives a queued event for a future observation of the cached clear', async (t) => {
  const start = Date.UTC(2026, 11, 1);
  let now = start + 50_000;
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const counts = await reloadCounts();
  counts.set(id, {
    count: 3200,
    at: now,
    seenAt: now,
    completedAt: now,
    complete: true,
  });
  now = start + 60_000;
  const cached = { count: 0, at: now, seenAt: now };
  legacyWrite(storage, id, cached);
  counts.receive({ [id]: cached }, {});
  storage.removeItem(KEY);
  now = start + 120_000;
  const delayed = { ...cached, seenAt: now };
  legacyWrite(storage, id, delayed);
  now = start + 90_000;
  const valid = start + 55_000;
  counts.forget(id, valid, now);
  counts.receive({ [id]: delayed }, {});
  assert.equal(JSON.parse(storage.getItem(`${KEY}.v2`))[id].at, valid);
  assert.equal(counts.recent(id), null);
  assert.equal((await reloadCounts()).recent(id), null);
});

for (const withPartial of [false, true]) {
  const scenario = withPartial
    ? 'a newer legacy partial'
    : 'an empty shared map';
  test(`a repeated clear retains its journaled age with ${scenario}`, async (t) => {
    const start = Date.UTC(2026, 11, 1);
    let now = start;
    t.mock.method(Date, 'now', () => now);
    const storage = memoryStorage();
    useStorage(t, storage);
    const id = 'satellites';
    const counts = await reloadCounts();
    counts.set(id, {
      count: 3200,
      at: now,
      seenAt: now,
      completedAt: now,
      complete: true,
    });
    const peer = await reloadCounts();
    const at = start + 1_000;
    const seenAt = start + 5_000;
    now = seenAt;
    const zero = { count: 0, at, seenAt };
    legacyWrite(storage, id, zero);
    peer.receive({ [id]: zero }, {});

    if (withPartial) {
      now = start + 5_300;
      legacyWrite(storage, id, { count: 600, at: start + 1_300, seenAt: now });
    } else storage.removeItem(KEY);
    now = start + 6_000;
    counts.forget(id, at, now);
    assert.equal(counts.recent(id), null);

    now = start + 5_500;
    counts.recent(id);
    const reopened = await reloadCounts();
    const older = start + 500;
    reopened.set(id, {
      count: 3100,
      at: older,
      seenAt: now,
      completedAt: older,
      complete: true,
    });
    const saved = (await reloadCounts()).recent(id);
    assert.equal(saved?.count ?? null, withPartial ? 600 : null);
  });
}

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
    const load = { count: 700, at, seenAt: Date.now(), complete: true };
    counts.set('satellites', load);
    assert.deepEqual(counts.get('satellites'), load);
    assert.deepEqual((await reloadCounts()).get('satellites'), load);
  }
});

test('a newer stored clear retired during the journal scan does not veto its replacement', async (t) => {
  const start = Date.UTC(2026, 11, 1);
  let now = start;
  t.mock.method(Date, 'now', () => now);
  const storage = memoryStorage();
  useStorage(t, storage);
  const id = 'satellites';
  const counts = await reloadCounts();
  counts.set(id, {
    count: 3200,
    at: now,
    seenAt: now,
    completedAt: now,
    complete: true,
  });
  const firstObserver = await reloadCounts();
  const writer = await reloadCounts();
  const secondObserver = await reloadCounts();
  now = start + 5_000;
  const earlier = { count: 0, at: start + 1_000, seenAt: now };
  legacyWrite(storage, id, earlier);
  firstObserver.receive({ [id]: earlier }, {});
  storage.removeItem(KEY);
  now = start + 6_000;
  const later = start + 2_000;
  writer.forget(id, later, now);
  storage.removeItem(KEY);
  now = start + 10_000;
  const futureObservation = { count: 0, at: later, seenAt: now };
  legacyWrite(storage, id, futureObservation);
  secondObserver.receive({ [id]: futureObservation }, {});
  storage.removeItem(KEY);

  now = start + 8_000;
  counts.forget(id, earlier.at, now);
  assert.equal(counts.recent(id), null);
  assert.deepEqual(
    JSON.parse(
      storage.getItem(`${KEY}.v2.zero:${earlier.at}:${earlier.seenAt}`),
    ),
    earlier,
  );
  assert.equal((await reloadCounts()).recent(id), null);
});

for (const clear of [false, true]) {
  const kind = clear ? 'clear' : 'complete load';
  for (const phase of ['during the journal scan', 'after the map snapshot']) {
    test(`a repeated clear leaves a newer peer ${kind} saved ${phase} intact`, async (t) => {
      const start = Date.UTC(2026, 11, 1);
      let now = start;
      t.mock.method(Date, 'now', () => now);
      const storage = memoryStorage();
      useStorage(t, storage);
      const id = 'satellites';
      const counts = await reloadCounts();
      counts.set(id, {
        count: 3200,
        at: now,
        seenAt: now,
        completedAt: now,
        complete: true,
      });
      const observer = await reloadCounts();
      const writer = await reloadCounts();
      now = start + 5_000;
      const earlier = { count: 0, at: start + 1_000, seenAt: now };
      legacyWrite(storage, id, earlier);
      observer.receive({ [id]: earlier }, {});
      storage.removeItem(KEY);
      const journalKey = [...storage.values.keys()].find((key) =>
        key.startsWith(`${KEY}.v2.zero:`),
      );
      assert.ok(journalKey);
      now = start + 6_000;
      const later = start + 2_000;
      const read = storage.getItem.bind(storage);
      let wrote = false;
      let scanned = false;
      t.mock.method(storage, 'getItem', (key) => {
        const value = read(key);
        if (key === journalKey) scanned = true;
        const interleaved =
          phase === 'during the journal scan'
            ? key === journalKey
            : scanned && key === `${KEY}.v2`;
        if (!wrote && interleaved) {
          wrote = true;
          if (clear) writer.forget(id, later, now);
          else
            writer.set(id, {
              count: 3100,
              at: later,
              seenAt: now,
              completedAt: later,
              complete: true,
            });
          assert.equal(JSON.parse(read(`${KEY}.v2`))[id].at, later);
        }
        return value;
      });

      counts.forget(id, earlier.at, now);
      assert.ok(wrote);
      assert.equal(JSON.parse(read(`${KEY}.v2`))[id].at, later);
      assert.equal(JSON.parse(read(KEY))[id].at, later);
      assert.equal(
        (await reloadCounts()).recent(id)?.count ?? null,
        clear ? null : 3100,
      );
    });
  }
}

for (const replace of [false, true]) {
  const action = replace ? 'saving a corrected count' : 'replaying the clear';
  for (const phase of [
    'before the scan',
    'during the scan',
    'between map reads',
  ]) {
    const delayed = phase !== 'before the scan';
    const timing = delayed ? ` with a delayed legacy write ${phase}` : '';
    test(`retiring a legacy observation at quota survives reload after ${action}${timing}`, async (t) => {
      const start = Date.UTC(2026, 11, 1);
      let now = start;
      t.mock.method(Date, 'now', () => now);
      const storage = memoryStorage();
      useStorage(t, storage);
      const id = 'satellites';
      const counts = await reloadCounts();
      counts.set(id, {
        count: 3200,
        at: now,
        seenAt: now,
        completedAt: now,
        complete: true,
      });
      const observer = await reloadCounts();
      now = start + 5_000;
      const at = start + 2_000;
      const earlier = { count: 0, at, seenAt: now };
      legacyWrite(storage, id, earlier);
      observer.receive({ [id]: earlier }, {});
      legacyWrite(storage, id, null);
      now = start + 10_000;
      const future = { count: 0, at, seenAt: now };
      if (!delayed) legacyWrite(storage, id, future);
      const sharedGrowth = delayed
        ? JSON.stringify({ [id]: future }).length - storage.getItem(KEY).length
        : 0;
      const reserve = 'quota-reserve';
      const headroom = sharedGrowth + (replace ? 48 : 0);
      if (headroom)
        storage.setItem(reserve, ' '.repeat(headroom - reserve.length));
      capStorage(t, storage);
      storage.removeItem(reserve);

      let legacySaved = !delayed;
      if (delayed) {
        const read = storage.getItem.bind(storage);
        const earlierKey = `${KEY}.v2.zero:${at}:${earlier.seenAt}`;
        let scanned = false;
        t.mock.method(storage, 'getItem', (key) => {
          const value = read(key);
          if (key === earlierKey) scanned = true;
          const deliver =
            phase === 'during the scan'
              ? key === earlierKey
              : scanned && key === KEY;
          if (!legacySaved && deliver) {
            legacySaved = true;
            legacyWrite(storage, id, future);
            assert.equal(JSON.parse(read(KEY))[id].seenAt, future.seenAt);
          }
          return value;
        });
      }
      now = start + 8_000;
      if (replace) {
        const correctedAt = start + 1_500;
        counts.set(id, {
          count: 3100,
          at: correctedAt,
          seenAt: now,
          completedAt: correctedAt,
          complete: true,
        });
      } else counts.forget(id, at, now);
      const expected = replace ? 3100 : 3200;
      assert.ok(legacySaved);
      assert.equal(counts.recent(id)?.count, expected);
      now = start + 11_000;
      assert.equal((await reloadCounts()).recent(id)?.count, expected);
    });
  }
}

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
