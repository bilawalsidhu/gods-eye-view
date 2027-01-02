import test from 'node:test';
import assert from 'node:assert/strict';
import { createIngestion, createVesselFeed } from './ingestion.js';
import { KNOT_MPS } from '../../data/units.js';
function setup(source, readArea) {
  const feed = createVesselFeed();
  feed.enabled = true;
  feed.sessionId = 1;
  const applied = [];
  const labels = [];
  const redraws = [];
  let count = 0;
  const ingestion = createIngestion({
    feed,
    readSource: () => source,
    readArea,
    readViewer: () => ({}),
    invalidatePanel: () => redraws.push(feed.transportStatus),
    getRowLimit: () => 500,
    readCount: () => count,
    now: () => 9999,
    setSourceLabel: (value) => labels.push(value),
    applyRows: (_, rows) => {
      applied.push(rows);
      count = rows.length;
    },
    classifySnapshot: (payload) => ({
      acceptedRows: payload.rows,
      acceptedRowCount: payload.rows.length,
      rawRowCount: payload.rows.length,
      transportStatus: payload.status,
      lastMessageAt: payload.lastMessageAt,
      error: payload.rows.length ? null : 'No accepted positions',
    }),
    isDefinitiveTransportFailure: () => false,
    isGraceEligibleTransport: () => false,
    markUnavailable: (error) => {
      feed.error = error;
    },
    settleFirstConnect: (phase) => {
      feed.firstConnectPhase = phase;
    },
  });
  return { feed, applied, labels, redraws, ...ingestion };
}

test('an old vessel request cannot publish or clear the loading state of a newer enable session', async () => {
  let release;
  const probe = setup({
    getSnapshot: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  });
  const request = probe.methods.update();
  const old = probe.feed.abort;
  probe.feed.sessionId++;
  probe.feed.abort = new AbortController();
  probe.feed.loading = true;
  release({ records: [], source: 'Old session' });
  await request;
  assert.equal(probe.applied.length, 0);
  assert.equal(probe.labels.length, 0);
  assert.equal(probe.feed.loading, true);
  assert.notEqual(probe.feed.abort, old);
});

test('vessel ingestion converts source units once and retains warm records on a zero-row snapshot', async () => {
  let snapshot = {
    records: [
      {
        id: '111',
        reference: '111',
        latitude: 51.93,
        longitude: 4.05,
        speedMps: 5.14444,
        courseDeg: 90,
        headingDeg: 100,
        observedAtMs: 1700000000000,
      },
    ],
    source: 'Fixture',
    observedAtMs: null,
    freshness: 'unknown',
    complete: false,
    transportStatus: 'live',
  };
  // Worldwide coverage.
  const loaded = null;
  let area = { lat: 51.93, lon: 4.05, radiusKm: 250 };
  const records = snapshot.records;
  snapshot.loadedCountArea = loaded;
  const probe = setup(
    {
      async getSnapshot(query) {
        assert.equal(query.maxRows, 500);
        return snapshot;
      },
    },
    () => area,
  );
  await probe.methods.update();
  const record = probe.applied[0][0];
  assert.equal(record.speed, 5.14444 / KNOT_MPS);
  assert.equal(record.last_position_epoch, 1700000000);
  assert.equal(probe.feed.lastUpdate, null);
  assert.equal(probe.feed.stale, true);
  assert.equal(probe.feed.count, 1);
  assert.deepEqual(probe.feed.loadedCountArea, loaded);
  area = { lat: 1.29, lon: 103.85, radiusKm: 250 };
  snapshot = { ...snapshot, records: [] };
  await probe.methods.update();
  assert.equal(probe.applied.length, 1);
  assert.equal(probe.feed.count, 1);
  assert.equal(probe.feed.stale, true);
  assert.equal(probe.feed.error, 'No accepted positions');
  assert.deepEqual(probe.feed.loadedCountArea, loaded);
  assert.equal(probe.feed.loading, false);
  assert.equal(probe.feed.abort, null);

  await probe.loadAt(1700000000000, { replace: true });
  assert.equal(probe.feed.count, 0);
  assert.equal(probe.feed.loadedCountArea, undefined);

  snapshot = { ...snapshot, records };
  delete snapshot.loadedCountArea;
  await probe.methods.update();
  assert.equal(probe.applied.length, 3);
  assert.equal(probe.feed.loadedCountArea, undefined);
});

test('a capped snapshot keeps its cap and total until a snapshot replaces it', async () => {
  const record = {
    id: '111',
    reference: '111',
    latitude: 51.93,
    longitude: 4.05,
    observedAtMs: 1700000000000,
  };
  let snapshot = {
    records: [record],
    source: 'Fixture',
    observedAtMs: null,
    freshness: 'unknown',
    complete: true,
    transportStatus: 'live',
    capped: true,
    totalCount: 215047,
  };
  let shouldFail = false;
  const probe = setup(
    {
      getSnapshot: async () => {
        if (shouldFail) throw new Error('network down');
        return snapshot;
      },
    },
    () => null,
  );
  await probe.methods.update();
  assert.deepEqual(probe.feed.countCap, { totalCount: 215047 });
  // An unconfirmed empty snapshot clears the stale cap instead of retaining it.
  snapshot = { ...snapshot, records: [] };
  await probe.methods.update();
  assert.equal(probe.feed.countCap, null);
  // Restore capped snapshot, then verify a failed refresh clears the stale cap too.
  snapshot = {
    ...snapshot,
    records: [record],
    capped: true,
    totalCount: 215047,
  };
  await probe.methods.update();
  assert.deepEqual(probe.feed.countCap, { totalCount: 215047 });
  shouldFail = true;
  await probe.methods.update();
  assert.equal(probe.feed.countCap, null);
  shouldFail = false;
  snapshot = { ...snapshot, records: [record], capped: false };
  delete snapshot.totalCount;
  await probe.methods.update();
  assert.equal(probe.feed.countCap, null);
});

test('vessels are asked for by the area in view, and again only when the view moves away', async () => {
  const asked = [];
  let area = { lat: 37.8, lon: -122.4, radiusKm: 40 };
  const feed = createVesselFeed();
  feed.enabled = true;
  feed.sessionId = 1;
  const ingestion = createIngestion({
    feed,
    readSource: () => ({
      getSnapshot: async (query) => {
        asked.push(query);
        return { records: [], source: 'Feed' };
      },
    }),
    readViewer: () => ({}),
    readArea: () => area,
    getRowLimit: () => 500,
    readCount: () => 0,
    now: () => 0,
    setSourceLabel: () => {},
    applyRows: () => {},
    classifySnapshot: () => ({
      acceptedRows: [],
      acceptedRowCount: 0,
      rawRowCount: 0,
    }),
    isDefinitiveTransportFailure: () => false,
    isGraceEligibleTransport: () => false,
    markUnavailable: () => {},
    settleFirstConnect: () => {},
  });
  await ingestion.methods.update();
  assert.deepEqual(asked, [{ maxRows: 500, area }]);
  await ingestion.refreshIfMoved();
  assert.equal(asked.length, 1);
  area = { ...area, lat: 38.2 };
  await ingestion.refreshIfMoved();
  assert.deepEqual(asked.at(-1), { maxRows: 500, area });
  area = null;
  await ingestion.refreshIfMoved();
  assert.deepEqual(asked.at(-1), { maxRows: 500 });
});

test('the layer row is drawn again when a closer view starts or stops being needed', async () => {
  const answer = {
    records: [{ id: '111', reference: '111', latitude: 51.9, longitude: 4 }],
    source: 'Fixture',
    freshness: 'current',
  };
  let transportStatus = 'zoom-in';
  let area = null;
  const probe = setup(
    { getSnapshot: async () => ({ ...answer, transportStatus }) },
    () => area,
  );
  await probe.methods.update();
  assert.deepEqual(probe.redraws, ['zoom-in']);
  transportStatus = 'live';
  area = { lat: 51.9, lon: 4, radiusKm: 140 };
  await probe.refreshIfMoved({});
  assert.deepEqual(probe.redraws, ['zoom-in', 'live']);
  await probe.methods.update();
  assert.equal(probe.redraws.length, 2, 'nothing changed');
});

test('a source refusing for want of a key leaves the feed waiting for its key', async () => {
  const keyless = Object.assign(new Error('AISSTREAM_API_KEY not set'), {
    code: 'key-required',
  });
  const probe = setup({
    getSnapshot: async () => {
      throw keyless;
    },
  });
  await probe.methods.update();
  assert.equal(probe.feed.transportStatus, 'missing-key');
  assert.equal(probe.feed.error, 'AISSTREAM_API_KEY not set');
  const down = setup({
    getSnapshot: async () => {
      throw new Error('feed down');
    },
  });
  await down.methods.update();
  assert.notEqual(down.feed.transportStatus, 'missing-key');
});

test('a source failing for another reason after a missing key is an outage, not a key to add', async () => {
  let fail = Object.assign(new Error('AISSTREAM_API_KEY not set'), {
    code: 'key-required',
  });
  const probe = setup({
    getSnapshot: async () => {
      throw fail;
    },
  });
  await probe.methods.update();
  assert.equal(probe.feed.transportStatus, 'missing-key');
  fail = new Error('feed down');
  await probe.methods.update();
  assert.equal(probe.feed.transportStatus, null);
  assert.equal(probe.feed.error, 'feed down');
});
