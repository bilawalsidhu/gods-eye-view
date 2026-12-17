import test from 'node:test';
import assert from 'node:assert/strict';
import { createIngestion, createMilitaryFeed } from './ingestion.js';

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

function setup(source) {
  const feed = createMilitaryFeed(source);
  const accepted = [];
  const labels = [];
  const restores = [];
  const { methods } = createIngestion({
    feed,
    applySnapshot: (snapshot) => {
      accepted.push(snapshot);
      return { count: 1, ids: new Set(['aaa001']) };
    },
    setSourceLabel: (label) => labels.push(label),
    applyPendingTrackingRestore: () => restores.push(true),
  });
  return { feed, accepted, labels, restores, update: methods.update };
}

test('military acquisition cancels late replies without publishing or restoring tracking', async () => {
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

test('military acquisition keeps the degraded source reason and respects retry admission', async () => {
  let calls = 0;
  const probe = setup({
    async getSnapshot() {
      calls++;
      return {
        records: [],
        source: 'Fixture',
        observedAtMs: 1234,
        freshness: 'stale',
        stale: true,
        reason: 'Upstream refreshing',
      };
    },
  });
  await probe.update(null);
  assert.equal(probe.feed._lastUpdate, 1234);
  assert.equal(probe.feed._lastError, 'Upstream refreshing');
  assert.equal(probe.feed._backoff, true);
  assert.deepEqual(probe.labels, ['Fixture']);
  probe.feed._retryAt = Date.now() + 60000;
  await probe.update(null);
  assert.equal(calls, 1);
  assert.equal(probe.restores.length, 1);
  assert.equal(
    probe.feed._lastTrackingRefreshOutcome.status,
    'source-unavailable',
  );
});

test('an older military live poll never applies over a newer one', async () => {
  const A = deferred();
  const B = deferred();
  const polls = [A, B];
  const probe = setup({ getSnapshot: () => polls.shift().promise });
  const a = probe.update(null);
  const b = probe.update(null);
  B.resolve({ tag: 'B', observedAtMs: 2000, records: [], source: 'Fixture' });
  await b;
  A.resolve({ tag: 'A', observedAtMs: 1000, records: [], source: 'Fixture' });
  await a;
  assert.notEqual(probe.accepted.at(-1).tag, 'A');
  assert.equal(probe.feed._lastUpdate, 2000);
});

test("an older military poll's failure does not mark newer data as failed", async () => {
  const A = deferred();
  const B = deferred();
  const polls = [A, B];
  const probe = setup({ getSnapshot: () => polls.shift().promise });
  const a = probe.update(null);
  const b = probe.update(null);
  B.resolve({ tag: 'B', observedAtMs: 2000, records: [], source: 'Fixture' });
  await b;
  A.reject(new Error('boom'));
  await a;
  assert.equal(probe.feed._lastError, null);
  assert.equal(probe.feed._backoff, false);
  assert.equal(probe.feed._lastUpdate, 2000);
});

test('military takes the aircraft ingestion options: applyLive, countWorldwide and its own snapshotError', async () => {
  const feed = createMilitaryFeed({
    async getSnapshot() {
      return {
        records: [{ id: 'a' }],
        source: 'Fixture',
        observedAtMs: 1234,
        loadedCountArea: null,
        reason: 'Upstream refreshing',
      };
    },
  });
  const live = [];
  const errorsAsked = [];
  const { methods } = createIngestion({
    feed,
    applySnapshot: () => assert.fail('a live poll goes through applyLive'),
    applyLive: async (snapshot, _viewer, wanted) => {
      live.push([snapshot.source, wanted()]);
      return { count: 1, ids: new Set(['a']) };
    },
    countWorldwide: () => 7,
    snapshotError: (snapshot) => {
      errorsAsked.push(snapshot.reason);
      return null;
    },
    setSourceLabel: () => {},
    applyPendingTrackingRestore: () => {},
  });
  await methods.update(null);
  assert.deepEqual(live, [['Fixture', true]]);
  assert.equal(feed._count, 1);
  assert.equal(feed._worldwideCount, 7);
  assert.deepEqual(errorsAsked, ['Upstream refreshing']);
  assert.equal(feed._lastError, null);
});
