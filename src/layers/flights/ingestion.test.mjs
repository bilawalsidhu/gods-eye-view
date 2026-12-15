import test from 'node:test';
import assert from 'node:assert/strict';
import { bindRenderer } from '../../render/rendererOf.js';
import { countReal, createFlightFeed, createIngestion } from './ingestion.js';
import { flightQuery } from './queries.js';
import { ERROR_BACKOFF_INTERVAL } from './recordPolicy.js';

function setup(source, getQuery = () => ({ latitude: 39 })) {
  const feed = {
    _source: source,
    _activeUpdateControllers: new Set(),
    _trackingRefreshEpoch: 0,
    _lastSource: 'Fixture',
    _lastCoverage: 'local',
    _retryAt: 0,
  };
  const accepted = [];
  const labels = [];
  const restores = [];
  const { methods } = createIngestion({
    feed,
    getQuery,
    applySnapshot: (snapshot) => {
      accepted.push(snapshot);
      return { count: 2, ids: new Set(['abc123']) };
    },
    setSourceLabel: (label) => labels.push(label),
    applyPendingTrackingRestore: () => restores.push(true),
  });
  return {
    feed,
    accepted,
    labels,
    restores,
    update: methods.update,
    refill: methods.refill,
  };
}

test('civil acquisition rejects late completion after cancellation without publishing records', async () => {
  let release;
  const probe = setup({
    getSnapshot: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  });
  const request = probe.update(null);
  assert.equal(probe.feed._activeUpdateControllers.size, 1);
  for (const controller of probe.feed._activeUpdateControllers)
    controller.abort();
  release({ records: [] });
  await assert.rejects(request, { name: 'AbortError' });
  assert.equal(probe.accepted.length, 0);
  assert.equal(probe.restores.length, 0);
  assert.equal(probe.feed._activeUpdateControllers.size, 0);
});

test('civil acquisition publishes source time and uses a replaced source on the next request', async () => {
  let calls = 0;
  const probe = setup({
    async getSnapshot(query) {
      assert.equal(query.latitude, 39);
      calls += 1;
      return {
        records: [],
        source: 'First',
        observedAtMs: 1234,
        freshness: 'fresh',
        coverage: 'worldwide',
      };
    },
  });
  await probe.update(null);
  assert.equal(probe.feed._lastUpdate, 1234);
  assert.equal(probe.feed._count, 2);
  assert.deepEqual([...probe.feed._lastTrackingRefreshOutcome.ids], ['abc123']);
  probe.feed._source = {
    async getSnapshot() {
      return {
        records: [],
        source: 'Second',
        observedAtMs: 1250,
        freshness: 'unknown',
      };
    },
  };
  await probe.update(null);
  assert.equal(calls, 1);
  assert.equal(probe.feed._lastUpdate, 1250);
  assert.equal(probe.feed._backoff, true);
  // Old data, or data of unknown time, is no failed refresh.
  assert.equal(probe.feed._lastError, null);
  assert.equal(probe.feed._timeUnknown, false);
  assert.deepEqual(probe.labels, ['First', 'Second']);
  assert.equal(probe.restores.length, 2);
});

test('a snapshot of unknown time keeps the last known time, reads Cached and is no error', async () => {
  const probe = setup({
    async getSnapshot() {
      return {
        records: [],
        source: 'First',
        observedAtMs: 1234,
        coverage: 'worldwide',
      };
    },
  });
  await probe.update(null);
  probe.feed._source = {
    async getSnapshot() {
      return {
        records: [],
        source: 'First',
        observedAtMs: null,
        stale: true,
        freshness: 'unknown',
      };
    },
  };
  await probe.update(null);
  assert.equal(probe.feed._lastUpdate, 1234);
  assert.equal(probe.feed._timeUnknown, true);
  assert.equal(probe.feed._lastError, null);
  assert.equal(probe.feed._backoff, true);
});

test('the feed is asked for the flights around the camera port’s ground point', () => {
  let pose = { lon: -97.04, lat: 32.9, height: 9000 };
  const viewer = {};
  const unbind = bindRenderer(viewer, { camera: { pose: () => pose } });
  try {
    assert.deepEqual(flightQuery(viewer), {
      latitude: 32.9,
      longitude: -97.04,
    });
    pose = { lon: NaN, lat: NaN, height: NaN };
    assert.deepEqual(flightQuery(viewer), {}, 'no ground point: no area');
    pose = { lon: -97.04, lat: NaN, height: 9000 };
    assert.deepEqual(flightQuery(viewer), {}, 'half a ground point: none');
  } finally {
    unbind();
  }
});

test('with no viewer or camera the query names no area', () => {
  assert.deepEqual(flightQuery(null), {});
  assert.deepEqual(flightQuery(undefined), {});
  assert.deepEqual(flightQuery({}), {}, 'a viewer with no camera');
  assert.deepEqual(
    flightQuery({ isDestroyed: () => true, camera: {} }),
    {},
    'a destroyed viewer',
  );
});

test('an older live poll that fails after a newer one applied leaves the feed healthy', async (t) => {
  const pending = [];
  const source = {
    label: 'Fixture',
    getSnapshot: () =>
      new Promise((resolve, reject) => pending.push({ resolve, reject })),
  };
  const feed = createFlightFeed(source);
  const accepted = [];
  const { methods } = createIngestion({
    feed,
    getQuery: () => ({}),
    applySnapshot: (snapshot) => {
      accepted.push(snapshot);
      return { count: 3, ids: new Set() };
    },
    setSourceLabel: () => {},
    applyPendingTrackingRestore: () => {},
  });
  const warn = t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'log', () => {});
  const older = methods.update(null);
  const newer = methods.update(null);
  pending[1].resolve({ records: [], observedAtMs: 2000, freshness: 'fresh' });
  await newer;
  const failure = Object.assign(new Error('upstream 503'), {
    status: 503,
    retryAfterMs: 60_000,
  });
  pending[0].reject(failure);
  await older;
  assert.equal(accepted.length, 1);
  assert.equal(feed._count, 3);
  assert.equal(feed._lastUpdate, 2000);
  assert.equal(feed._backoff, false);
  assert.equal(feed._retryAt, 0);
  assert.equal(feed._lastError, null);
  assert.equal(feed._lastStatus, 200);
  assert.equal(warn.mock.callCount(), 0);
  assert.equal(feed._activeUpdateControllers.size, 0);
});

test('a refill says whether a poll drew the layer, not just that none was made', async (t) => {
  const now = Date.UTC(2026, 10, 30, 17, 30);
  t.mock.timers.enable({ apis: ['Date'], now });
  let fail = false;
  const probe = setup({
    getSnapshot: async () => {
      if (fail) throw new Error('down');
      return { records: [], observedAtMs: Date.now() };
    },
  });
  assert.equal(await probe.refill(null), true);
  fail = true;
  assert.equal(await probe.refill(null), false, 'the poll failed');
  // Backing off after the failure: no poll is made, and none drew the layer.
  fail = false;
  assert.equal(probe.feed._retryAt, now + ERROR_BACKOFF_INTERVAL);
  const accepted = probe.accepted.length;
  assert.equal(await probe.refill(null), false);
  assert.equal(probe.accepted.length, accepted, 'nothing was polled');
});

test('regional flight coverage belongs to the applied request, then clears for a worldwide snapshot', async () => {
  let coordinate = { latitude: 30.2672, longitude: -97.7431 };
  let resolveRegional;
  const probe = setup(
    {
      getSnapshot: () =>
        new Promise((resolve) => {
          resolveRegional = resolve;
        }),
    },
    () => coordinate,
  );
  const pending = probe.update();
  coordinate = { latitude: 47, longitude: 2 };
  resolveRegional({
    records: [],
    source: 'adsb.lol',
    observedAtMs: 1234,
    freshness: 'fresh',
    coverage: '250nm regional fallback',
  });
  await pending;
  assert.deepEqual(probe.feed._loadedCountArea, {
    lat: 30.25,
    lon: -97.75,
    radiusKm: 463,
  });

  probe.feed._source = {
    getSnapshot: async () => ({
      records: [],
      source: 'OpenSky',
      observedAtMs: 1235,
      freshness: 'fresh',
      coverage: 'worldwide upstream snapshot',
    }),
  };
  await probe.update();
  assert.equal(probe.feed._loadedCountArea, undefined);

  // A snapshot of every aircraft says so: its area is null, worldwide.
  probe.feed._source = {
    getSnapshot: async () => ({
      records: [],
      source: 'OpenSky',
      observedAtMs: 1236,
      freshness: 'fresh',
      coverage: 'worldwide upstream snapshot',
      loadedCountArea: null,
    }),
  };
  await probe.update();
  assert.equal(probe.feed._loadedCountArea, null);
  assert.equal(probe.feed._worldwideCount, 0);
});

test('a worldwide count leaves out simulated records', () => {
  assert.equal(
    countReal([{ id: 'a' }, { id: 'santa', simulated: true }, { id: 'b' }]),
    2,
  );
});

test('a source reason reaches the row as its error, by either option name', async () => {
  for (const name of ['snapshotError', 'staleError']) {
    const feed = {
      _source: {
        async getSnapshot() {
          return { records: [], observedAtMs: 1000, reason: 'Refreshing' };
        },
      },
      _activeUpdateControllers: new Set(),
      _trackingRefreshEpoch: 0,
      _retryAt: 0,
    };
    const { methods } = createIngestion({
      feed,
      getQuery: () => ({}),
      applySnapshot: () => ({ count: 0, ids: new Set() }),
      setSourceLabel: () => {},
      applyPendingTrackingRestore: () => {},
      [name]: (snapshot) => snapshot.reason,
    });
    await methods.update(null);
    assert.equal(feed._lastError, 'Refreshing', name);
  }
});
