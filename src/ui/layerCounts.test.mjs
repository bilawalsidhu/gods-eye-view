import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import {
  configureApplicationServices,
  getConfiguredLayerCounts,
  LAYER_COUNTS_TIMEOUT_MS,
} from '../services/application.js';
import {
  createLayerCounts,
  LAYER_COUNTS_REFETCH_MS,
  LAYER_COUNTS_WARM_RETRY_MS,
  selectCountTiles,
  worldwideCountOf,
} from './layerCounts.js';
import { useLayerCountsStore } from './stores/layerCounts.js';

const hidden = { shown: false, nothingOn: true };
const empty = { shown: true, nothingOn: true };
const layersOn = { shown: true, nothingOn: false };
const leave = { shown: false, nothingOn: false };
const satellites = (count, at) => ({
  counts: [{ layerId: 'satellites', count, at }],
});

function harness() {
  const store = useLayerCountsStore(createPinia());
  const live = { shown: false, at: 0 };
  function owner(getCounts) {
    return createLayerCounts({
      getCounts,
      readState: () => store.state,
      writeState: store.publish,
      readShown: () => live.shown,
      now: () => live.at,
    });
  }
  return { store, live, owner };
}

test('one request per eligible entry, with a half-hour cooldown across owners on the same app', async () => {
  const { store, live, owner } = harness();
  let asks = 0;
  const getCounts = () => {
    asks++;
    return satellites(1272, 1);
  };
  const first = owner(getCounts);
  first.update(hidden);
  assert.equal(asks, 0);
  live.shown = true;
  // Layers on still ask: the worldwide summary shows in every view.
  await first.update(layersOn);
  assert.equal(asks, 1);
  await first.update(empty);
  assert.equal(asks, 1);
  assert.equal(store.state.counts.satellites.count, 1272);
  assert.equal(store.state.lastAttemptAt, 0);
  first.stop();

  const second = owner(getCounts);
  live.at = LAYER_COUNTS_REFETCH_MS - 1;
  second.update(empty);
  assert.equal(asks, 1, 'the app keeps the cooldown after replacing controls');
  live.at++;
  second.update(empty);
  assert.equal(
    asks,
    1,
    'a pulse in the same eligible view cannot start a request',
  );
  second.update(leave);
  await second.update(empty);
  assert.equal(asks, 2);
  assert.deepEqual(useLayerCountsStore(createPinia()).state, {
    counts: {},
    settled: {},
    lastAttemptAt: null,
  });
});

test('only positive counts for the allowed layers are retained with their timestamps', async () => {
  const { store, live, owner } = harness();
  const body = {
    counts: [
      { layerId: 'traffic', count: 50, at: 10 },
      { layerId: 'flights', count: 8700, at: 10 },
      { layerId: 'satellites', count: 1272, at: 10 },
      { layerId: 'ais-live-vessels', count: 9, at: null },
      { layerId: 'cctv', count: 0, at: 10 },
    ],
  };
  const counts = owner(() => body);
  live.shown = true;
  await counts.update(empty);
  assert.deepEqual(store.state.counts, {
    flights: { count: 8700, at: 10 },
    satellites: { count: 1272, at: 10 },
    'ais-live-vessels': { count: 9, at: null },
  });
});

test('the returned server clock calibrates the displayed age on the local clock', async () => {
  const { store, live, owner } = harness();
  const fromServer = 6 * 60 * 60_000;
  const observation = fromServer - 60_000;
  const counts = owner(() => ({
    ...satellites(1272, observation),
    now: fromServer,
  }));
  live.shown = true;
  live.at = fromServer - 2 * 60 * 60_000;
  await counts.update(empty);
  const row = store.state.counts.satellites;
  assert.equal(row.count, 1272);
  assert.equal(row.at, live.at - 60_000);

  // A later response with the same row can carry a different clock offset.
  live.at = fromServer + 2 * 60 * 60_000;
  counts.update(leave);
  await counts.update(empty);
  const recalibrated = store.state.counts.satellites;
  assert.equal(recalibrated.at, live.at - 60_000);
});

test('a complete response withdraws omitted and zero counts', async () => {
  const { store, live, owner } = harness();
  let response = {
    counts: [
      { layerId: 'local-firms', count: 42, at: 1 },
      { layerId: 'flights', count: 900, at: 1 },
      { layerId: 'cctv', count: 5, at: 1 },
    ],
  };
  const counts = owner(() => response);
  live.shown = true;
  await counts.update(empty);
  assert.equal(store.state.counts['local-firms'].count, 42);

  live.at += LAYER_COUNTS_REFETCH_MS;
  response = {
    counts: [
      { layerId: 'flights', count: 950, at: 2 },
      { layerId: 'cctv', count: 0, at: 2 },
    ],
  };
  counts.update(leave);
  await counts.update(empty);
  assert.deepEqual(store.state.counts, {
    flights: { count: 950, at: 2 },
  });
});

test('a later satellite snapshot can have more IDs and an older contributing timestamp', async () => {
  const { store, live, owner } = harness();
  const hour = 60 * 60_000;
  let response = satellites(2, 4 * hour);
  const counts = owner(() => response);
  live.shown = true;
  live.at = 5 * hour;
  await counts.update(empty);
  assert.equal(store.state.counts.satellites.count, 2);

  // Restoring an older CelesTrak group adds an ID and lowers the source timestamp.
  response = satellites(3, 2 * hour);
  live.at += LAYER_COUNTS_REFETCH_MS;
  counts.update(leave);
  await counts.update(empty);
  assert.deepEqual(store.state.counts.satellites, {
    count: 3,
    at: 2 * hour,
  });

  const dated = store.state.counts;
  response = satellites(4, null);
  live.at += LAYER_COUNTS_REFETCH_MS;
  counts.update(leave);
  await counts.update(empty);
  assert.equal(
    store.state.counts,
    dated,
    'an undated row does not replace a dated one',
  );
});

test('a malformed response does not retire cached counts', async () => {
  const { store, live, owner } = harness();
  let response = satellites(1272, 1);
  const counts = owner(() => response);
  live.shown = true;
  await counts.update(empty);
  const before = store.state.counts;

  response = { counts: [null] };
  live.at += LAYER_COUNTS_REFETCH_MS;
  counts.update(leave);
  await counts.update(empty);
  assert.equal(store.state.counts, before);
});

test('a failed request keeps the known counts and its cooldown', async () => {
  const { store, live, owner } = harness();
  let asks = 0;
  const counts = owner(async () => {
    if (++asks === 1) return satellites(900, 1);
    throw new TypeError('offline');
  });
  live.shown = true;
  await counts.update(empty);
  const saved = store.state.counts;
  live.at += LAYER_COUNTS_REFETCH_MS;
  counts.update(leave);
  await counts.update(empty);
  counts.update(hidden);
  counts.update(empty);
  assert.equal(asks, 2);
  assert.equal(store.state.lastAttemptAt, live.at);
  assert.equal(store.state.counts, saved);
});

test('hide releases the old request immediately; a late answer cannot touch the replacement', async () => {
  const { store, live, owner } = harness();
  const asks = [];
  const counts = owner(
    ({ signal }) => new Promise((resolve) => asks.push({ signal, resolve })),
  );
  live.shown = true;
  const first = counts.update(empty);
  live.shown = false;
  counts.update(hidden);
  assert.ok(asks[0].signal.aborted);
  assert.equal(store.state.lastAttemptAt, null);
  live.shown = true;
  live.at++;
  const second = counts.update(empty);
  counts.update(layersOn);
  assert.equal(asks.length, 2);
  asks[0].resolve(satellites(1272, 100));
  await first;
  assert.deepEqual(store.state, { counts: {}, settled: {}, lastAttemptAt: 1 });
  assert.equal(asks[1].signal.aborted, false);
  asks[1].resolve(satellites(1300, 50));
  await second;
  assert.equal(store.state.counts.satellites.count, 1300);
});

test('a completion that observes a coalesced hide admits one replacement on the next visible sample', async () => {
  const { store, live, owner } = harness();
  const asks = [];
  const counts = owner(
    ({ signal }) => new Promise((resolve) => asks.push({ signal, resolve })),
  );
  live.shown = true;
  const first = counts.update(empty);
  live.shown = false;
  asks[0].resolve(satellites(1272, 100));
  await first;
  assert.ok(asks[0].signal.aborted);
  assert.deepEqual(store.state, {
    counts: {},
    settled: {},
    lastAttemptAt: null,
  });
  assert.equal(asks.length, 1, 'the callback never starts a new ask');
  live.shown = true;
  const retry = counts.update(empty);
  counts.update(empty);
  assert.equal(asks.length, 2);
  asks[1].resolve(satellites(1300, 50));
  await retry;
  assert.equal(store.state.counts.satellites.count, 1300);
});

test('the configured deadline releases a noncooperating request and preserves its cooldown', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store, live, owner } = harness();
  const asks = [];
  t.after(
    configureApplicationServices({
      layerCounts: {
        getCounts: ({ signal }) =>
          new Promise((resolve) => asks.push({ signal, resolve })),
      },
    }),
  );
  const counts = owner(getConfiguredLayerCounts);
  live.shown = true;
  const first = counts.update(empty);
  assert.equal(asks.length, 1);
  t.mock.timers.tick(LAYER_COUNTS_TIMEOUT_MS - 1);
  assert.equal(asks[0].signal.aborted, false);
  t.mock.timers.tick(1);
  await first;
  assert.equal(asks[0].signal.reason.name, 'TimeoutError');
  assert.deepEqual(store.state, { counts: {}, settled: {}, lastAttemptAt: 0 });
  counts.update(leave);
  counts.update(empty);
  assert.equal(asks.length, 1);

  live.at += LAYER_COUNTS_REFETCH_MS;
  counts.update(leave);
  const retry = counts.update(empty);
  assert.equal(asks.length, 2, 'the timed-out attempt is no longer active');
  asks[1].resolve(satellites(1300, 50));
  await retry;
  asks[0].resolve(satellites(1272, 100));
  await Promise.resolve();
  assert.equal(store.state.counts.satellites.count, 1300);
});

test('stopping during count reservation prevents the adapter from starting', () => {
  let snapshot = { counts: {}, lastAttemptAt: null };
  let asks = 0;
  const counts = createLayerCounts({
    getCounts: () => {
      asks++;
    },
    readState: () => snapshot,
    writeState(next) {
      snapshot = next;
      if (next.lastAttemptAt !== null) counts.stop();
    },
    readShown: () => true,
  });
  counts.update(empty);
  assert.equal(asks, 0);
  assert.equal(snapshot.lastAttemptAt, null);
});

test('stop aborts in-flight work without changing server totals or touching the next owner', async () => {
  const { store, live, owner } = harness();
  let resolve;
  let signal;
  const first = owner((request) => {
    signal = request.signal;
    return new Promise((finish) => {
      resolve = finish;
    });
  });
  live.shown = true;
  store.publish({
    ...store.state,
    counts: { satellites: { count: 900, at: 1 } },
  });
  const request = first.update(empty);
  first.stop();
  assert.ok(signal.aborted);
  assert.equal(store.state.lastAttemptAt, null);
  assert.equal(store.state.counts.satellites.count, 900);

  live.at++;
  const second = owner(() => satellites(1300, 50));
  await second.update(empty);
  resolve(satellites(1272, 100));
  await request;
  first.update(empty);
  assert.deepEqual(store.state.counts, {
    satellites: { count: 1300, at: 50 },
  });
  assert.equal(store.state.lastAttemptAt, 1);
});

function timedHarness() {
  const { store, live } = harness();
  const timers = [];
  function owner(getCounts) {
    return createLayerCounts({
      getCounts,
      readState: () => store.state,
      writeState: store.publish,
      readShown: () => live.shown,
      now: () => live.at,
      setTimer: (fn, ms) => {
        const timer = { fn, ms, cleared: false };
        timers.push(timer);
        return timer;
      },
      clearTimer: (timer) => {
        timer.cleared = true;
      },
    });
  }
  return { store, live, owner, timers };
}

test('a warming tile gets a follow-up every 8 s while shown, until the answer names none', async () => {
  const { store, live, owner, timers } = timedHarness();
  const bodies = [
    {
      counts: [{ layerId: 'satellites', count: 9, at: 1 }],
      warming: ['cctv', 'satellites', 'unknown'],
    },
    ...Array(2).fill({
      counts: [{ layerId: 'cctv', count: 4, at: 2 }],
      warming: ['flights'],
    }),
    { counts: [{ layerId: 'cctv', count: 4, at: 2 }], warming: [] },
  ];
  let asks = 0;
  const counts = owner(() => bodies[asks++]);
  live.shown = true;
  await counts.update(empty);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, LAYER_COUNTS_WARM_RETRY_MS);
  for (let index = 0; index < 3; index++) {
    assert.equal(timers[index].ms, LAYER_COUNTS_WARM_RETRY_MS);
    live.at += LAYER_COUNTS_WARM_RETRY_MS;
    await timers[index].fn();
  }
  assert.equal(asks, 4);
  assert.equal(store.state.counts.cctv.count, 4);
  assert.equal(timers.length, 3);
  live.at += LAYER_COUNTS_REFETCH_MS - 1;
  await counts.update(hidden);
  await counts.update(empty);
  assert.equal(asks, 4, 'the half-hour rule holds after the follow-up');
});

test('no follow-up when no tile is warming, and hiding cancels a pending one', async () => {
  const { live, owner, timers } = timedHarness();
  let asks = 0;
  const counts = owner(() => {
    asks++;
    return {
      counts: [{ layerId: 'cctv', count: 3, at: 1 }],
      warming: ['unknown'],
    };
  });
  live.shown = true;
  await counts.update(empty);
  assert.equal(timers.length, 0);

  const other = timedHarness();
  let otherAsks = 0;
  const warming = other.owner(() => {
    otherAsks++;
    return { counts: [], warming: ['flights'] };
  });
  other.live.shown = true;
  await warming.update(empty);
  assert.equal(other.timers.length, 1);
  other.live.shown = false;
  warming.update(hidden);
  assert.equal(other.timers[0].cleared, true);
  await other.timers[0].fn();
  assert.equal(otherAsks, 1);
  other.live.shown = true;
  await warming.update(empty);
  assert.equal(otherAsks, 1);
  assert.equal(other.timers.at(-1).ms, LAYER_COUNTS_WARM_RETRY_MS);
  other.live.at += LAYER_COUNTS_WARM_RETRY_MS;
  await other.timers.at(-1).fn();
  assert.equal(otherAsks, 2);
});

function clockHarness(getCounts) {
  let state = { counts: {}, lastAttemptAt: null };
  const live = { shown: true, at: 0 };
  const timers = [];
  const calls = [];
  const owner = createLayerCounts({
    getCounts: () => {
      calls.push(live.at);
      return getCounts(calls.length - 1);
    },
    readState: () => state,
    writeState: (next) => {
      state = next;
    },
    readShown: () => live.shown,
    now: () => live.at,
    setTimer: (fn, ms) => {
      const timer = { fn, due: live.at + ms };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => {
      timer.cleared = true;
    },
  });
  async function advanceTo(at) {
    for (;;) {
      const next = timers
        .filter((timer) => !timer.cleared && !timer.fired && timer.due <= at)
        .sort((a, b) => a.due - b.due)[0];
      if (!next) break;
      live.at = next.due;
      next.fired = true;
      await next.fn();
    }
    live.at = at;
  }
  async function toggle() {
    live.shown = false;
    await owner.update({ shown: false });
    live.shown = true;
    await owner.update({ shown: true });
  }
  return { owner, live, calls, state: () => state, advanceTo, toggle };
}

test('a partial satellite count the server is still warming gets a follow-up', async () => {
  const sat = (count) => ({ layerId: 'satellites', count, at: 1 });
  const cctv = { layerId: 'cctv', count: 7, at: 1 };
  const bodies = [
    { counts: [sat(3), cctv], warming: ['satellites'] },
    { counts: [sat(19), cctv], warming: [] },
  ];
  const r = clockHarness((i) => bodies[i]);
  await r.owner.update({ shown: true });
  assert.equal(
    r.state().counts.satellites.count,
    3,
    'the partial count shows at once',
  );
  await r.advanceTo(60_000);
  assert.deepEqual(r.calls, [0, 8000]);
  assert.equal(r.state().counts.satellites.count, 19);
  assert.equal(r.state().counts.cctv.count, 7);
});

test('a failed warm-up follow-up (503, timeout or 429) does not end the follow-ups', async () => {
  const r = clockHarness((i) => {
    if (i === 0) return { counts: [], warming: ['cctv'] };
    if (i === 1) throw new Error('Layer counts unavailable (503)');
    return { counts: [{ layerId: 'cctv', count: 7, at: 1 }], warming: [] };
  });
  await r.owner.update({ shown: true });
  await r.advanceTo(120_000);
  assert.ok(r.calls.length >= 3, `calls at ${r.calls}`);
  assert.equal(r.state().counts.cctv?.count, 7);
});

test('reopening Inspect an hour into a warm-up asks again', async () => {
  const r = clockHarness((i) =>
    i < 4
      ? { counts: [], warming: ['cctv'] }
      : { counts: [{ layerId: 'cctv', count: 7, at: 1 }], warming: [] },
  );
  await r.owner.update({ shown: true });
  await r.advanceTo(25_000);
  r.live.shown = false;
  await r.owner.update({ shown: false });
  await r.advanceTo(25_000 + 2 * LAYER_COUNTS_REFETCH_MS);
  r.live.shown = true;
  const reopenAt = r.live.at;
  await r.owner.update({ shown: true }); // the server is warming again
  await r.advanceTo(reopenAt + 60_000);
  assert.equal(
    r.state().counts.cctv?.count,
    7,
    `asks at ${r.calls.map((c) => c - reopenAt)}`,
  );
});

test('hiding and reopening Inspect quickly keeps asking every 8 s', async () => {
  // The CCTV catalog is ready from 12 s on.
  let r;
  r = clockHarness(() =>
    r.live.at >= 12_000
      ? { counts: [{ layerId: 'cctv', count: 7, at: 1 }], warming: [] }
      : { counts: [], warming: ['cctv'] },
  );
  await r.owner.update({ shown: true });
  for (const at of [1000, 2000, 3000]) {
    await r.advanceTo(at);
    await r.toggle();
  }
  await r.advanceTo(120_000);
  assert.equal(r.state().counts.cctv?.count, 7, `asks at ${r.calls}`);
});

test('reopening Inspect during a failure back-off keeps the back-off', async () => {
  let r;
  r = clockHarness((i) => {
    if (i === 0) return { counts: [], warming: ['cctv'] };
    if (r.live.at < 68_000) throw new Error('Layer counts unavailable (429)');
    return { counts: [{ layerId: 'cctv', count: 7, at: 1 }], warming: [] };
  });
  await r.owner.update({ shown: true });
  for (const at of [16_000, 24_000, 32_000]) {
    await r.advanceTo(at);
    await r.toggle();
  }
  await r.advanceTo(200_000);
  assert.deepEqual(r.calls, [0, 8000, 24_000, 56_000, 120_000]);
  assert.equal(r.state().counts.cctv?.count, 7);
});

test('a tile ready while Inspect was hidden shows once it reopens', async () => {
  const r = clockHarness(() =>
    r.live.at >= 6000
      ? { counts: [{ layerId: 'cctv', count: 7, at: 1 }], warming: [] }
      : { counts: [], warming: ['cctv'] },
  );
  await r.owner.update({ shown: true });
  await r.advanceTo(3000);
  r.live.shown = false;
  await r.owner.update({ shown: false });
  await r.advanceTo(10_000);
  r.live.shown = true;
  await r.owner.update({ shown: true });
  await r.advanceTo(60_000);
  assert.equal(r.state().counts.cctv.count, 7);
});

test('first run with a layer on and no counts yet still fills the row to four', () => {
  const rows = [
    { id: 'rocket-launches', enabled: true, name: 'Space Missions' },
    { id: 'satellites', enabled: true, name: 'Satellites' },
    ...['flights', 'cctv', 'ais-live-vessels', 'local-firms'].map((id) => ({
      id,
      enabled: false,
      name: id,
    })),
  ];
  const tiles = selectCountTiles(rows, {
    worldwide: {},
    recent: () => null,
    now: Date.now(),
    toneOf: () => 'nominal',
    kindOf: () => 'items',
  });
  assert.equal(tiles.length, 4);
  assert.ok(
    tiles.every((tile) => !tile.pending || !tile.row.enabled),
    'no placeholder for a layer that is on',
  );
});

test('a capped layer that is on shows the worldwide total and says how many it shows', () => {
  const now = 2000;
  const tile = (stats, worldwide) =>
    selectCountTiles(
      [
        {
          id: 'ais-live-vessels',
          enabled: true,
          stats: { lastUpdate: now, ...stats },
        },
      ],
      {
        worldwide: { 'ais-live-vessels': { count: worldwide, at: now } },
        recent: () => null,
        now,
        toneOf: () => 'nominal',
        kindOf: () => 'items',
      },
    ).find(({ id }) => id === 'ais-live-vessels');
  const stats = {
    count: 12000,
    capped: true,
    totalCount: 215047,
    totalCountWorldwide: true,
  };
  const capped = tile(stats, 200000);
  assert.equal(capped.count, 215047);
  assert.equal(capped.worldwide, true);
  assert.equal(capped.shown, 12000);
  const live = {
    ...stats,
    totalCount: 14500,
    totalCountAt: now - 1000,
    lastUpdate: now + 1,
  };
  const refill = tile(live, 11900);
  assert.equal(refill.count, 14500);
  assert.equal(refill.at, live.totalCountAt);
  assert.equal(refill.shown, 12000);
  const failed = tile({ ...live, error: 'timeout' }, 13000);
  assert.equal(failed.count, 13000);
  assert.equal(failed.shown, null);
  assert.equal(
    tile({ ...live, totalCountWorldwide: false }, 11900).count,
    11900,
  );
  for (const clock of [{ atMs: 0 }, { appliedAtMs: 1 }]) {
    const replay = tile({ ...live, ...clock, count: 10, totalCount: 20 }, 500);
    assert.equal(replay.count, 500);
    assert.equal(replay.shown, null);
  }
  assert.equal(tile({ ...stats, loading: true }, 200000).shown, 12000);
  assert.equal(
    tile({ ...stats, count: 100, totalCount: 300 }, 200000).shown,
    100,
  );
  assert.equal(tile({ count: 12000 }, 215047).shown, null);
  assert.equal(tile({ ...stats, totalCount: 12000 }, 200000).shown, null);
});

test('a capped snapshot without its own total keeps the summary unpaired', () => {
  const now = Date.now();
  const id = 'ais-live-vessels';
  // A source confirms the shared feed, but the summary comes from another poll.
  const stats = { count: 12000, capped: true, totalCountWorldwide: true };
  const [tile] = selectCountTiles([{ id, enabled: true, stats }], {
    worldwide: { [id]: { count: 17000, at: now - 360_000 } },
    recent: () => null,
    now,
    toneOf: () => 'nominal',
    kindOf: () => 'items',
  });
  assert.equal(tile.count, 17000);
  assert.equal(tile.at, now - 360_000);
  assert.equal(tile.worldwide, true);
  assert.equal(tile.shown, null);
});

test('a capped worldwide snapshot without totalCountAt falls back to lastUpdate', () => {
  const now = 5_000;
  const id = 'ais-live-vessels';
  const tile = (stats) =>
    selectCountTiles([{ id, enabled: true, stats }], {
      worldwide: {},
      recent: () => null,
      now,
      toneOf: () => 'nominal',
      kindOf: () => 'items',
    }).find((row) => row.id === id);
  const base = {
    count: 100,
    capped: true,
    totalCount: 500,
    totalCountWorldwide: true,
  };
  assert.equal(tile({ ...base, lastUpdate: 4_200 }).at, 4_200);
  assert.equal(tile(base).at, null);
});

for (const enabled of [true, false]) {
  test(`${enabled ? 'enabled' : 'disabled'} tiles keep row order when counts refresh`, () => {
    const ids = ['earthquakes', 'ais-live-vessels'];
    for (const newer of ids) {
      const at = (id) => (id === newer ? 2000 : 1000);
      const rows = ids.map((id) => ({
        id,
        enabled,
        stats: { count: 7, lastUpdate: at(id) },
      }));
      const tiles = selectCountTiles(
        [...rows, { id: 'flights', enabled: false }],
        {
          worldwide: {},
          recent: (id) =>
            ids.includes(id) ? { count: 7, at: at(id), seenAt: 2000 } : null,
          now: 2000,
          toneOf: () => 'nominal',
          kindOf: () => 'items',
          autoRank: (id) => (id === 'flights' ? 1 : 0),
        },
      );
      assert.deepEqual(
        tiles.map(({ id }) => id),
        enabled ? [...ids, 'flights'] : ['flights', ...ids],
      );
    }
  });
}

test('tiles held by Smart Layers follow manual tiles in arrival order', () => {
  const ids = ['flights', 'earthquakes', 'ais-live-vessels', 'satellites'];
  const rows = ids.map((id) => ({ id, enabled: true, stats: { count: 1 } }));
  const tiles = selectCountTiles(rows, {
    worldwide: {},
    recent: () => null,
    now: 2000,
    toneOf: () => 'nominal',
    kindOf: () => 'items',
    autoRank: (id) => ({ earthquakes: 1, flights: 2 })[id] ?? 0,
  });
  assert.deepEqual(
    tiles.map(({ id }) => id),
    ['satellites', 'ais-live-vessels', 'earthquakes', 'flights'],
  );
});

test('an off Satellites layer shows its kept load over the summary; Flights keep the summary', () => {
  const load = { count: 3200, at: 7000, seenAt: 9000, complete: true };
  const tile = (id, recent = () => load) =>
    selectCountTiles([{ id, enabled: false }], {
      worldwide: { [id]: { count: 1303, at: 8000 } },
      recent,
      now: 10_000,
      toneOf: () => 'fallback',
      kindOf: () => 'items',
    }).find((row) => row.id === id);
  const shown = ({ count, at, worldwide }) => ({ count, at, worldwide });

  assert.deepEqual(shown(tile('satellites')), {
    count: 3200,
    at: 7000,
    worldwide: false,
  });
  assert.deepEqual(shown(tile('satellites', () => null)), {
    count: 1303,
    at: 8000,
    worldwide: true,
  });
  assert.equal(tile('flights').count, 1303);
});

test('a layer the server answered with zero keeps its placeholder without pending', async () => {
  const { store, live, owner } = harness();
  const counts = owner(() => ({
    counts: [
      { layerId: 'flights', count: 900, at: 1 },
      { layerId: 'cctv', count: 0, at: 1 },
    ],
    warming: ['satellites'],
  }));
  live.shown = true;
  await counts.update(empty);
  counts.stop();
  const rows = ['flights', 'satellites', 'cctv', 'ais-live-vessels'].map(
    (id) => ({ id, enabled: false, name: id }),
  );
  const tiles = selectCountTiles(rows, {
    worldwide: store.state.counts,
    recent: () => null,
    now: 2,
    toneOf: () => 'nominal',
    kindOf: () => 'items',
    settled: store.state.settled,
  });
  const pending = Object.fromEntries(
    tiles.filter((tile) => tile.count === null).map((t) => [t.id, t.pending]),
  );
  assert.deepEqual(pending, {
    satellites: true,
    cctv: false,
    'ais-live-vessels': false,
  });
});

test('a layer on whose snapshot covers the world counts with each poll, not the half-hourly summary', () => {
  const summary = { flights: { count: 10_813, at: 1000 } };
  const tile = (row, tone) =>
    selectCountTiles([row], {
      worldwide: summary,
      recent: () => null,
      now: 600_000,
      toneOf: () => tone,
      kindOf: () => 'items',
    }).find(({ id }) => id === 'flights');
  // A poll whose snapshot covers the world (loadedCountArea null).
  // Drawn: 10,950 (a category hidden); in the snapshot: 11,227.
  const polled = {
    count: 10_950,
    worldwideCount: 11_227,
    lastUpdate: 590_000,
    loadedCountArea: null,
  };
  // On, from a worldwide feed: the poll's count and time, still worldwide.
  const on = tile({ id: 'flights', enabled: true, stats: polled }, 'nominal');
  assert.equal(on.count, 11_227);
  assert.equal(on.at, 590_000);
  assert.equal(on.worldwide, true);
  // Off: the summary.
  const off = tile({ id: 'flights', enabled: false, stats: polled }, 'nominal');
  assert.equal(off.count, 10_813);
  // On, before its first poll: the summary.
  const first = tile(
    { id: 'flights', enabled: true, stats: { count: 0, lastUpdate: null } },
    'loading',
  );
  assert.equal(first.count, 10_813);

  // The globe view's layer list reads the same count.
  const counts = { state: { counts: summary } };
  assert.deepEqual(worldwideCountOf(counts, 'flights', 'nominal', polled), {
    count: 11_227,
    at: 590_000,
  });
  assert.deepEqual(
    worldwideCountOf(counts, 'flights', 'nominal'),
    summary.flights,
  );
  // A regional fallback counts what it loaded, never as the world's.
  assert.equal(worldwideCountOf(counts, 'flights', 'fallback', polled), null);
  // A summary newer than the layer's last poll (its feed failing since).
  assert.deepEqual(
    worldwideCountOf(
      { state: { counts: { flights: { count: 10_900, at: 595_000 } } } },
      'flights',
      'stale',
      polled,
    ),
    { count: 10_900, at: 595_000 },
  );
  // Following the world clock to another time: the summary.
  assert.deepEqual(
    worldwideCountOf(counts, 'flights', 'nominal', { ...polled, atMs: 5 }),
    summary.flights,
  );
  // A snapshot of unknown time keeps its last known time for its age, but
  // its count is of no known time: a dated summary, even an older one, wins.
  const undated = { ...polled, dataAt: null };
  assert.deepEqual(
    worldwideCountOf(
      { state: { counts: { flights: { count: 10_700, at: 100_000 } } } },
      'flights',
      'stale',
      undated,
    ),
    { count: 10_700, at: 100_000 },
  );
  assert.deepEqual(
    worldwideCountOf({ state: { counts: {} } }, 'flights', 'stale', undated),
    { count: 11_227, at: null },
  );
  // A snapshot that does not say it covers the world: the summary.
  assert.deepEqual(
    worldwideCountOf(counts, 'flights', 'nominal', {
      count: 11_227,
      lastUpdate: 590_000,
    }),
    summary.flights,
  );
  // A layer that reports no world count (only what it draws) keeps its summary.
  assert.equal(
    worldwideCountOf(
      { state: { counts: { 'ais-live-vessels': { count: 5, at: 1 } } } },
      'ais-live-vessels',
      'nominal',
      { count: 9, lastUpdate: 2, loadedCountArea: null },
    ).count,
    5,
  );
});

test('an enabling layer uses its live count or worldwide summary as an On tile', () => {
  const tiles = selectCountTiles(
    [
      { id: 'flights', enabled: false, lifecycleState: 'enabling' },
      {
        id: 'satellites',
        enabled: false,
        lifecycleState: 'enabling',
        stats: { count: 12, lastUpdate: 2000 },
      },
    ],
    {
      worldwide: { flights: { count: 30, at: 1000 } },
      recent: () => null,
      now: 2000,
      toneOf: () => 'loading',
      kindOf: () => 'items',
    },
  );
  assert.deepEqual(
    tiles.map(({ id, on, count }) => [id, on, count]),
    [
      ['flights', true, 30],
      ['satellites', true, 12],
    ],
  );
});

test('a layer that is on keeps its tile at zero, unless its feed is in trouble', () => {
  const tilesAt = (tone) =>
    selectCountTiles(
      [{ id: 'bikeshare', enabled: true, stats: { count: 0 } }],
      {
        worldwide: {},
        recent: () => null,
        now: 2000,
        toneOf: () => tone,
        kindOf: () => 'items',
      },
    ).map(({ id, count }) => [id, count]);
  assert.deepEqual(tilesAt('nominal'), [['bikeshare', 0]]);
  assert.deepEqual(tilesAt('loading'), [['bikeshare', 0]]);
  assert.deepEqual(tilesAt('unavailable'), []);
});
