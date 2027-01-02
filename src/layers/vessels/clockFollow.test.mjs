import test from 'node:test';
import assert from 'node:assert/strict';
import { VesselRecords } from './records.js';
import { createIngestion, createVesselFeed } from './ingestion.js';

// Vessels follow the world clock only while their source declares a
// timeline (src/time/snapshotTimeline.js); these cover the layer's side.

const row = (mmsi, fields = {}) => ({
  mmsi,
  lat: 51.93,
  lon: 4.05,
  name: mmsi,
  last_position_epoch: 1_000,
  ...fields,
});

function store(now = () => 5_000_000) {
  const records = new VesselRecords({ now });
  const events = [];
  const effects = {
    add: (record) => events.push(['add', record.mmsi]),
    beforeUpdate: () => null,
    updated: (record) => events.push(['update', record.mmsi]),
    remove: (record, evicted) => events.push(['remove', record.mmsi, evicted]),
    removed: (mmsi) => events.push(['removed', mmsi]),
    staleSelected: (record) => events.push(['stale', record.mmsi]),
  };
  return {
    records,
    events,
    reconcile: (rows, options = {}) =>
      records.reconcile(rows, options, effects),
  };
}

test('rows at another time stand in for every vessel, selected or not', () => {
  const probe = store();
  probe.reconcile([row('111'), row('222')]);
  const selectedRecord = probe.records.byId.get('222');
  probe.reconcile([row('111', { last_position_epoch: 900 })], {
    complete: false,
    selectedRecord,
    replace: true,
  });
  assert.deepEqual([...probe.records.byId.keys()], ['111']);
  assert.deepEqual(probe.events.slice(-3), [
    ['update', '111'],
    ['remove', '222', true],
    ['removed', '222'],
  ]);
  assert.equal(probe.records.byId.get('111').motion, null);
});

test('an incomplete snapshot keeps the vessels it lacks as long as the play says', () => {
  for (const [keepMissingMs, kept] of [
    [undefined, false],
    [540_000, true],
  ]) {
    let now = 5_000_000;
    const probe = store(() => now);
    probe.reconcile([row('111'), row('222')], { follow: true });
    now += 360_000;
    probe.reconcile([row('111')], {
      complete: false,
      follow: true,
      ...(keepMissingMs && { keepMissingMs }),
    });
    assert.equal(probe.records.byId.has('222'), kept);
    now += 360_000;
    probe.reconcile([row('111')], {
      complete: false,
      follow: true,
      ...(keepMissingMs && { keepMissingMs }),
    });
    assert.equal(probe.records.byId.has('222'), false);
  }
});

test('following the clock, a vessel keeps where its fix moved from', () => {
  const probe = store();
  probe.reconcile([row('111')]);
  probe.reconcile([row('111', { lat: 52, last_position_epoch: 1_010 })], {
    follow: true,
  });
  const record = probe.records.byId.get('111');
  assert.deepEqual(record.motion, {
    fromLat: 51.93,
    fromLon: 4.05,
    fromMs: 1_000_000,
    toLat: 52,
    toLon: 4.05,
    toMs: 1_010_000,
  });
  probe.reconcile([row('111', { lat: 52, last_position_epoch: 1_010 })], {
    follow: true,
  });
  assert.equal(record.motion.toMs, 1_010_000, 'a repeated fix keeps its move');
  const live = store();
  live.reconcile([row('111')]);
  live.reconcile([row('111', { lat: 52, last_position_epoch: 1_010 })]);
  assert.equal(
    Object.hasOwn(live.records.byId.get('111'), 'motion'),
    false,
    'live records are as before',
  );
});

function ingestion(source) {
  const feed = createVesselFeed();
  feed.enabled = true;
  feed.sessionId = 1;
  const applied = [];
  const state = { follows: false, reloads: 0, radiusKm: 50 };
  const methods = createIngestion({
    feed,
    readSource: () => source,
    readViewer: () => ({}),
    readArea: () =>
      'area' in state
        ? state.area
        : { lat: 1, lon: 2, radiusKm: state.radiusKm },
    getRowLimit: () => 500,
    readCount: () => applied.at(-1)?.rows.length ?? 0,
    now: () => 9999,
    setSourceLabel: () => {},
    applyRows: (_viewer, rows, options) => applied.push({ rows, options }),
    classifySnapshot: (payload) => ({
      acceptedRows: payload.rows,
      acceptedRowCount: payload.rows.length,
      rawRowCount: payload.rows.length,
      transportStatus: payload.status,
      lastMessageAt: payload.lastMessageAt,
      error: null,
    }),
    isDefinitiveTransportFailure: () => false,
    isGraceEligibleTransport: () => false,
    markUnavailable: () => {},
    settleFirstConnect: () => {},
    followsClock: () => state.follows,
    reloadAtClock: () => {
      state.reloads += 1;
    },
  });
  return { feed, applied, state, ...methods };
}

test('vessel polls carry no time; a snapshot at a time carries it and replaces', async () => {
  const queries = [];
  const probe = ingestion({
    async getSnapshot(query) {
      queries.push(query);
      return {
        records: [{ id: '111', latitude: 1, longitude: 2, observedAtMs: 5 }],
        observedAtMs: 5,
        freshness: 'current',
        complete: true,
        transportStatus: 'live',
      };
    },
  });
  await probe.methods.update();
  assert.equal(Object.hasOwn(queries[0], 'atMs'), false);
  assert.deepEqual(probe.applied[0].options, { complete: true });
  probe.state.follows = true;
  await probe.methods.update();
  assert.equal(queries.length, 1, 'no poll while following');
  assert.equal(await probe.loadAt(5_000, { replace: true }), true);
  assert.equal(queries[1].atMs, 5_000);
  assert.deepEqual(probe.applied[1].options, { complete: true, replace: true });
  assert.equal(probe.feed.lastUpdate, 5);
  // Following the clock, a moved view reloads the time shown.
  probe.state.radiusKm = 2_000;
  await probe.refreshIfMoved({});
  assert.equal(probe.state.reloads, 1);
  assert.equal(queries.length, 2);
});

test('an empty vessel snapshot at another time shows no vessels', async () => {
  const probe = ingestion({
    async getSnapshot() {
      return { records: [], observedAtMs: 5, freshness: 'current' };
    },
  });
  probe.state.follows = true;
  await probe.loadAt(5_000, { replace: true });
  assert.deepEqual(probe.applied, [
    { rows: [], options: { complete: true, replace: true } },
  ]);
});

test('a vessel snapshot at a time the source drops for a newer one is no failure', async () => {
  const probe = ingestion({
    async getSnapshot() {
      throw new DOMException('Superseded', 'AbortError');
    },
  });
  probe.state.follows = true;
  await assert.rejects(probe.loadAt(5_000, { replace: true }), {
    name: 'AbortError',
  });
  assert.equal(probe.feed.error, null);
  assert.equal(probe.feed.loading, false);
  assert.deepEqual(probe.applied, []);
});

test('back at live, the live poll goes out at once even while a snapshot at a time was still loading', async () => {
  const queries = [];
  const probe = ingestion({
    getSnapshot(query, { signal }) {
      queries.push(query);
      if (query.atMs === undefined)
        return Promise.resolve({
          records: [{ id: '111', latitude: 1, longitude: 2, observedAtMs: 5 }],
          observedAtMs: 5,
          freshness: 'current',
          complete: true,
          transportStatus: 'live',
        });
      // A snapshot at a time answers only when dropped.
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        }),
      );
    },
  });
  probe.state.follows = true;
  const timeline = new AbortController();
  const atTime = probe.loadAt(5_000, {
    signal: timeline.signal,
    replace: true,
  });
  // The clock goes back to live: the timeline drops what loads and resumes
  // the live poll in the same turn.
  probe.state.follows = false;
  timeline.abort();
  const live = probe.loadLivePositions({});
  await assert.rejects(atTime, { name: 'AbortError' });
  await live;
  assert.equal(queries.length, 2);
  assert.equal(Object.hasOwn(queries[1], 'atMs'), false);
  assert.equal(probe.applied.at(-1).rows.length, 1);
});

test('back at live, only the first live vessel rows applied take over; a poll that fails or brings none says so', async () => {
  let answer = 'rows';
  const probe = ingestion({
    async getSnapshot() {
      if (answer === 'fail') throw new Error('down');
      return {
        records:
          answer === 'rows'
            ? [{ id: '111', latitude: 1, longitude: 2, observedAtMs: 5 }]
            : [],
        observedAtMs: 5,
        freshness: 'current',
        complete: true,
        transportStatus: 'live',
      };
    },
  });
  assert.equal(await probe.resumeLive({}), true);
  await probe.methods.update();
  assert.deepEqual(
    probe.applied.map(({ options }) => options),
    [{ complete: true, handover: true }, { complete: true }],
  );
  answer = 'none';
  assert.equal(await probe.resumeLive({}), false);
  answer = 'fail';
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(await probe.resumeLive({}), false);
  } finally {
    console.warn = warn;
  }
});

test('back at live while a live poll is already out, that poll takes over and its answer is awaited', async () => {
  let answer;
  const probe = ingestion({
    getSnapshot: () =>
      new Promise((resolve) => {
        answer = () =>
          resolve({
            records: [
              { id: '111', latitude: 1, longitude: 2, observedAtMs: 5 },
            ],
            observedAtMs: 5,
            freshness: 'current',
            complete: true,
            transportStatus: 'live',
          });
      }),
  });
  const poll = probe.methods.update();
  const resumed = probe.resumeLive({});
  answer();
  assert.equal(await resumed, true);
  await poll;
  assert.deepEqual(
    probe.applied.map(({ options }) => options),
    [{ complete: true, handover: true }],
  );
});

test('a vessel request gives up after its timeout', async (t) => {
  const timeout = new AbortController();
  const delays = [];
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    delays.push(ms);
    return timeout.signal;
  });
  const probe = ingestion({
    getSnapshot: (_query, { signal }) =>
      new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason)),
      ),
  });
  const resumed = probe.resumeLive({});
  await Promise.resolve();
  assert.deepEqual(delays, [30_000]);
  timeout.abort(new DOMException('timed out', 'TimeoutError'));
  assert.equal(await resumed, false);
  assert.equal(probe.feed.loading, false);
});

test('without AbortSignal.any a vessel request still gives up after its timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const any = AbortSignal.any;
  AbortSignal.any = undefined;
  try {
    let asked = 0;
    let request;
    const probe = ingestion({
      getSnapshot: (_query, { signal }) => {
        asked += 1;
        request = signal;
        return new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason)),
        );
      },
    });
    const resumed = probe.resumeLive({});
    await Promise.resolve();
    t.mock.timers.tick(29_999);
    assert.equal(request.aborted, false);
    t.mock.timers.tick(1);
    assert.equal(request.aborted, true);
    assert.equal(await resumed, false);
    assert.equal(probe.feed.loading, false);
    assert.equal(asked, 1, 'the poll reached the source');
  } finally {
    AbortSignal.any = any;
  }
});

test('a move that settles while a live AIS request is in flight issues one follow-up for the final harbor area', async () => {
  const queries = [];
  const resolvers = [];
  const probe = ingestion({
    getSnapshot(query) {
      queries.push(query);
      return new Promise((resolve) => resolvers.push(resolve));
    },
  });
  // Start at globe scale (null area -> global query).
  probe.state.area = null;
  const first = probe.loadLivePositions({});
  await Promise.resolve();
  assert.equal(queries.length, 1);
  assert.equal(queries[0].area, undefined);

  // Multiple intermediate descent moves settle at Helsinki harbor (10 km).
  probe.state.area = { lat: 60.1, lon: 24.9, radiusKm: 150 };
  await probe.refreshIfMoved({});
  probe.state.area = { lat: 60.1699, lon: 24.9384, radiusKm: 10 };
  await probe.refreshIfMoved({});
  assert.equal(queries.length, 1, 'in-flight request holds ownership');

  // Complete the global request -> exactly one follow-up fires for Helsinki.
  resolvers.shift()({
    records: [
      {
        id: 'v1',
        mmsi: '111',
        latitude: 60.17,
        longitude: 24.94,
        name: 'FERRY',
      },
    ],
    freshness: 'fresh',
    complete: true,
    rawRowCount: 1,
  });
  await first;
  await Promise.resolve();
  assert.equal(queries.length, 2);
  assert.deepEqual(queries[1].area, {
    lat: 60.1699,
    lon: 24.9384,
    radiusKm: 10,
  });
  assert.equal(
    probe.applied.length,
    1,
    'existing vessels remain visible during read',
  );

  resolvers.shift()({
    records: [
      {
        id: 'v2',
        mmsi: '222',
        latitude: 60.16,
        longitude: 24.95,
        name: 'PILOT',
      },
    ],
    freshness: 'fresh',
    complete: true,
    rawRowCount: 1,
  });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(probe.feed.loading, false);
  assert.equal(queries.length, 2, 'no extra request once settled at harbor');
});

test('disable, session replacement, or historical time cancels any queued AIS move refresh', async () => {
  for (const mode of ['disable', 'session', 'historical']) {
    const queries = [];
    const resolvers = [];
    const probe = ingestion({
      getSnapshot(query) {
        queries.push(query);
        return new Promise((resolve) => resolvers.push(resolve));
      },
    });
    probe.state.area = null;
    const first = probe.loadLivePositions({});
    await Promise.resolve();
    probe.state.area = { lat: 60.1699, lon: 24.9384, radiusKm: 10 };
    await probe.refreshIfMoved({});
    if (mode === 'disable') probe.feed.enabled = false;
    if (mode === 'session') probe.feed.sessionId += 1;
    if (mode === 'historical') probe.state.follows = true;
    resolvers.shift()({
      records: [],
      freshness: 'fresh',
      complete: true,
      rawRowCount: 0,
    });
    await first;
    await Promise.resolve();
    assert.equal(
      queries.length,
      1,
      `${mode} must cancel pending harbor refresh`,
    );
  }
});

test('stale AIS session settlement does not clear a replacement session queued harbor refresh', async () => {
  const queries = [];
  const resolvers = [];
  const probe = ingestion({
    getSnapshot(query) {
      queries.push(query);
      return new Promise((resolve) => resolvers.push(resolve));
    },
  });
  probe.state.area = null;
  // Session A starts a global request that stays in flight.
  const sessionAReq = probe.loadLivePositions({});
  await Promise.resolve();
  assert.equal(queries.length, 1);

  // Session B replaces Session A and starts its own global request.
  probe.feed.sessionId += 1;
  probe.feed.loading = false;
  probe.feed.abort = null;
  const sessionBReq = probe.loadLivePositions({});
  await Promise.resolve();
  assert.equal(queries.length, 2);

  // Camera settles into harbor during Session B's global request.
  probe.state.area = { lat: 60.1699, lon: 24.9384, radiusKm: 10 };
  await probe.refreshIfMoved({});

  // Stale Session A resolves first and must NOT clear Session B's pending move.
  resolvers.shift()({
    records: [],
    freshness: 'fresh',
    complete: true,
    rawRowCount: 0,
  });
  await sessionAReq;
  await Promise.resolve();
  assert.equal(queries.length, 2, 'stale Session A must not trigger or cancel');

  // Session B completes and immediately issues its queued harbor follow-up.
  resolvers.shift()({
    records: [],
    freshness: 'fresh',
    complete: true,
    rawRowCount: 0,
  });
  await sessionBReq;
  await Promise.resolve();
  assert.equal(
    queries.length,
    3,
    'Session B must execute its queued harbor refresh',
  );
  assert.equal(queries[2].area?.radiusKm, 10);
});

test('a failed read at the time is told in the stats: the time shown at once, one ahead once play runs past the positions applied', async () => {
  const { observation, setupVesselLayer } =
    await import('./vesselLayerFixture.mjs');
  const { layer } = await setupVesselLayer([observation('244100001')]);
  const vesselState = layer.testing.vesselState;
  const { ingestion } = layer.testing.parts;
  const source = vesselState._source;
  const { getSnapshot } = source;
  const { timeline } = vesselState;
  let reaches = true;
  // Following the clock away from live.
  vesselState.timeline = {
    ...timeline,
    active: () => true,
    reachesAt: () => reaches,
  };
  try {
    const at = 1_000_000;
    assert.notEqual(await ingestion.loadAt(at, { replace: true }), false);
    assert.equal(layer.getStats().timedReadFailed, undefined);
    source.getSnapshot = async () => {
      throw new Error('No snapshot');
    };
    // A read ahead fails while the positions applied reach the time shown.
    assert.equal(
      await ingestion.loadAt(at + 60_000, { replace: false }),
      false,
    );
    assert.equal(layer.getStats().timedReadFailed, undefined);
    // Play ran past them: what the layer holds is not of the time shown.
    reaches = false;
    assert.equal(layer.getStats().timedReadFailed, true);
    assert.equal(layer.getStats().status, 'unavailable');
    // A read of the time shown starts afresh, and fails: told at once.
    reaches = true;
    assert.equal(
      await ingestion.loadAt(at + 120_000, { replace: true }),
      false,
    );
    assert.equal(layer.getStats().timedReadFailed, true);
    // One that applies clears it.
    source.getSnapshot = getSnapshot;
    assert.notEqual(
      await ingestion.loadAt(at + 180_000, { replace: true }),
      false,
    );
    assert.equal(layer.getStats().timedReadFailed, undefined);
    // Back at live, never.
    reaches = false;
    source.getSnapshot = async () => {
      throw new Error('No snapshot');
    };
    await ingestion.loadAt(at + 240_000, { replace: true });
    vesselState.timeline = { ...vesselState.timeline, active: () => false };
    assert.equal(layer.getStats().timedReadFailed, undefined);
  } finally {
    source.getSnapshot = getSnapshot;
    vesselState.timeline = timeline;
  }
});

test('an incomplete snapshot of a play keeps the vessels it lacks for as long as the timeline says', async () => {
  const { observation, setupVesselLayer } =
    await import('./vesselLayerFixture.mjs');
  for (const [keepMissingMs, kept] of [
    [Infinity, 2],
    [0, 1],
  ]) {
    const { layer } = await setupVesselLayer([
      observation('244100001'),
      observation('244100002'),
    ]);
    const { vesselState, parts } = layer.testing;
    const { timeline } = vesselState;
    const { getSnapshot } = vesselState._source;
    vesselState.timeline = {
      ...timeline,
      active: () => true,
      keepMissingMs: () => keepMissingMs,
    };
    vesselState._source.getSnapshot = async (...args) => {
      const whole = await getSnapshot(...args);
      return {
        ...whole,
        records: whole.records.slice(0, 1),
        complete: false,
      };
    };
    try {
      assert.notEqual(
        await parts.ingestion.loadAt(1_000_000, { replace: false }),
        false,
      );
      assert.equal(vesselState.state.records.byId.size, kept);
    } finally {
      vesselState._source.getSnapshot = getSnapshot;
      vesselState.timeline = timeline;
    }
  }
});
