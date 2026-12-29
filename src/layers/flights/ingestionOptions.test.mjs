import test from 'node:test';
import assert from 'node:assert/strict';
import { createFlightFeed, createIngestion } from './ingestion.js';

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const ACCEPTED = { count: 2, ids: new Set(['abc123']) };

/** Ingestion over a source whose answers the test hands out one by one. */
function setup(options = {}) {
  const answers = [];
  const feed = createFlightFeed({
    getSnapshot: () => {
      const answer = deferred();
      answers.push(answer);
      return answer.promise;
    },
  });
  const applied = [];
  const restores = [];
  let following = false;
  const { methods } = createIngestion({
    feed,
    applySnapshot: (snapshot, _viewer, how) => {
      applied.push([snapshot, how]);
      return ACCEPTED;
    },
    setSourceLabel: () => {},
    applyPendingTrackingRestore: () => restores.push(true),
    followsClock: () => following,
    ...options,
  });
  return {
    feed,
    applied,
    restores,
    methods,
    answers,
    follow: (value) => {
      following = value;
    },
  };
}

/** Settle every promise already queued: no timers. */
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const worldSnapshot = (records) => ({
  records,
  source: 'Fixture',
  observedAtMs: 1000,
  coverage: 'worldwide',
  loadedCountArea: null,
});

test('a live poll is applied through applyLive when given, and only a live poll', async () => {
  const calls = [];
  const probe = setup({
    applyLive: async (snapshot, viewer, wanted) => {
      calls.push([snapshot, viewer, wanted()]);
      return ACCEPTED;
    },
  });
  const viewer = {};
  const poll = probe.methods.refill(viewer);
  await settle();
  const snapshot = worldSnapshot([]);
  probe.answers[0].resolve(snapshot);
  assert.equal(await poll, true);
  assert.deepEqual(calls, [[snapshot, viewer, true]]);
  assert.equal(probe.applied.length, 0);
  assert.equal(probe.feed._count, 2);
  assert.equal(probe.feed._lastTrackingRefreshOutcome.status, 'accepted');
  assert.equal(probe.restores.length, 1);

  // A snapshot at a time and the handover keep applySnapshot.
  const timed = probe.methods.loadAt(5000);
  await settle();
  probe.answers[1].resolve(worldSnapshot([]));
  await timed;
  const back = probe.methods.resumeLive(viewer);
  await settle();
  probe.answers[2].resolve(worldSnapshot([]));
  assert.equal(await back, true);
  assert.equal(calls.length, 1);
  const [[, atTime], [, handedOver]] = probe.applied;
  assert.equal(atTime.replace, false);
  assert.equal(atTime.wanted(), true);
  assert.deepEqual(handedOver, { handover: true });
});

test('a snapshot at a time may be applied later, and dropped meanwhile', async () => {
  let finish;
  const asked = [];
  const probe = setup({
    applySnapshot: (_snapshot, _viewer, options) => {
      asked.push(options.wanted);
      return new Promise((resolve) => (finish = resolve));
    },
  });
  const taken = probe.methods.loadAt(5000);
  await settle();
  probe.answers[0].resolve(worldSnapshot([]));
  await settle();
  assert.equal(probe.feed._count, 0, 'not counted before it is applied');
  finish(ACCEPTED);
  await taken;
  assert.equal(probe.feed._count, 2);

  const stop = new AbortController();
  const dropped = probe.methods.loadAt(6000, { signal: stop.signal });
  await settle();
  probe.answers[1].resolve(worldSnapshot([]));
  await settle();
  assert.equal(asked[1](), true);
  stop.abort();
  assert.equal(asked[1](), false);
  finish(null);
  await assert.rejects(dropped, { name: 'AbortError' });
  assert.equal(probe.feed._lastError ?? null, null, 'a drop is no failure');
});

test('countWorldwide counts a snapshot of every aircraft when given', async () => {
  const counted = [];
  const probe = setup({
    countWorldwide: (snapshot) => {
      counted.push(snapshot);
      return 42;
    },
  });
  const poll = probe.methods.refill({});
  await settle();
  const snapshot = worldSnapshot([{ id: 'a' }]);
  probe.answers[0].resolve(snapshot);
  await poll;
  assert.deepEqual(counted, [snapshot]);
  assert.equal(probe.feed._worldwideCount, 42);

  // A regional snapshot has no world count, and is never counted.
  const regional = probe.methods.refill({});
  await settle();
  probe.answers[1].resolve({ ...snapshot, loadedCountArea: undefined });
  await regional;
  assert.equal(counted.length, 1);
  assert.equal(probe.feed._worldwideCount, null);
});

test('without the options, a live poll is applied and counted in the turn its snapshot lands', async () => {
  const probe = setup();
  const poll = probe.methods.refill({});
  await settle();
  const snapshot = worldSnapshot([
    { id: 'a' },
    { id: 'b', simulated: true },
    { id: 'c' },
  ]);
  probe.answers[0].resolve(snapshot);
  // One turn: the poll resumes, applies and does its bookkeeping, no later.
  await Promise.resolve();
  assert.deepEqual(probe.applied, [[snapshot, undefined]]);
  assert.equal(probe.feed._count, 2);
  assert.equal(probe.restores.length, 1);
  // The world's count: its real records, never a simulated one.
  assert.equal(probe.feed._worldwideCount, 2);
  assert.equal(await poll, true);

  // No records: no world count.
  const bare = probe.methods.refill({});
  await settle();
  probe.answers[1].resolve({ ...snapshot, records: undefined });
  await bare;
  assert.equal(probe.feed._worldwideCount, null);
});

test('a live poll applyLive answers after it was aborted is dropped', async () => {
  const late = deferred();
  let wanted;
  const probe = setup({
    applyLive: (_snapshot, _viewer, isWanted) => {
      wanted = isWanted;
      return late.promise;
    },
  });
  const poll = probe.methods.update({});
  await settle();
  probe.answers[0].resolve(worldSnapshot([]));
  await settle();
  assert.equal(wanted(), true);
  for (const controller of probe.feed._activeUpdateControllers)
    controller.abort();
  assert.equal(wanted(), false);
  late.resolve(null);
  await assert.rejects(poll, { name: 'AbortError' });
  assert.equal(probe.feed._count, 0);
  assert.equal(probe.restores.length, 0);
  assert.equal(probe.feed._activeUpdateControllers.size, 0);
});

test('a live poll applyLive answers after a later poll was applied is superseded', async () => {
  const first = deferred();
  const wanted = [];
  let calls = 0;
  const probe = setup({
    applyLive: (_snapshot, _viewer, isWanted) => {
      wanted.push(isWanted);
      return ++calls === 1 ? first.promise : ACCEPTED;
    },
  });
  const older = probe.methods.refill({});
  const newer = probe.methods.refill({});
  await settle();
  probe.answers[0].resolve(worldSnapshot([]));
  await settle();
  probe.answers[1].resolve(worldSnapshot([]));
  assert.equal(await newer, true);
  assert.equal(probe.restores.length, 1);
  // The older poll is no longer wanted; dropped, it reads as superseded.
  assert.equal(wanted[0](), false);
  first.resolve(null);
  assert.equal(await older, true);
  assert.equal(probe.feed._appliedSeq, 2);
  assert.equal(probe.restores.length, 1);
});

test('a live poll applyLive answers after the clock left the live edge is dropped', async () => {
  const late = deferred();
  let wanted;
  const probe = setup({
    applyLive: (_snapshot, _viewer, isWanted) => {
      wanted = isWanted;
      return late.promise;
    },
  });
  const poll = probe.methods.refill({});
  await settle();
  probe.answers[0].resolve(worldSnapshot([]));
  await settle();
  assert.equal(wanted(), true);
  probe.follow(true);
  assert.equal(wanted(), false);
  late.resolve(null);
  assert.equal(await poll, false);
  assert.equal(probe.feed._count, 0);
  assert.equal(
    probe.feed._lastTrackingRefreshOutcome.status,
    'source-unavailable',
  );
  assert.equal(probe.restores.length, 0);
});

/**
 * Two live polls whose applyLive answers when the test says: each, once
 * released, asks wanted() and applies its snapshot only on a yes.
 */
async function twoPolls() {
  const drawn = [];
  // Each poll's release, by its index (0 older, 1 newer).
  const pending = [];
  const wanteds = [];
  const answers = [];
  const probe = setup({
    applyLive: (snapshot, _viewer, wanted) => {
      const answer = deferred();
      wanteds[snapshot.count - 1] = wanted;
      answers[snapshot.count - 1] = answer;
      pending[snapshot.count - 1] = () => {
        if (!wanted()) return answer.resolve(null);
        drawn.push(snapshot.source);
        answer.resolve({ count: snapshot.count, ids: new Set() });
      };
      return answer.promise;
    },
  });
  const older = probe.methods.refill({});
  const newer = probe.methods.refill({});
  await settle();
  const land = async (index) => {
    probe.answers[index].resolve({
      records: [],
      source: index === 0 ? 'Older' : 'Newer',
      count: index === 0 ? 1 : 2,
      observedAtMs: index === 0 ? 1000 : 2000,
      coverage: 'worldwide',
    });
    await settle();
  };
  probe.wantedOf = (index) => wanteds[index];
  probe.answerOf = (index) => answers[index];
  return { probe, drawn, pending, older, newer, land };
}

function assertNewerStands(probe) {
  assert.equal(probe.feed._count, 2);
  assert.equal(probe.feed._lastUpdate, 2000);
  assert.equal(probe.feed._lastSource, 'Newer');
  assert.equal(probe.feed._appliedSeq, 2);
}

test('two live polls applied in the same turn, newest first: the older is never applied over it', async () => {
  const { probe, drawn, pending, older, newer, land } = await twoPolls();
  await land(0);
  await land(1);
  pending[1]();
  pending[0]();
  assert.equal(await newer, true);
  assert.equal(await older, true);
  assert.deepEqual(drawn, ['Newer']);
  assertNewerStands(probe);
});

test('two live polls applied in the same turn, oldest first: the newer one stands', async () => {
  const { probe, drawn, pending, older, newer, land } = await twoPolls();
  await land(0);
  await land(1);
  pending[0]();
  pending[1]();
  assert.equal(await older, true);
  assert.equal(await newer, true);
  assert.deepEqual(drawn, ['Older', 'Newer']);
  assertNewerStands(probe);
  // Both applied, in order: each published, the newer one last.
  assert.equal(probe.restores.length, 2);
});

test('live polls that land and apply interleaved: the newer one stands', async () => {
  const { probe, drawn, pending, older, newer, land } = await twoPolls();
  // The newer snapshot lands first, the older one after it.
  await land(1);
  await land(0);
  // The older snapshot landing never replaces the newer one's status.
  assert.equal(probe.feed._lastSource, 'Newer');
  pending[1]();
  await settle();
  assertNewerStands(probe);
  pending[0]();
  assert.equal(await newer, true);
  assert.equal(await older, true);
  assert.deepEqual(drawn, ['Newer']);
  assertNewerStands(probe);
});

test('a newer poll told it is wanted that then drops its apply holds no place: an older poll applies', async () => {
  const { probe, drawn, pending, older, newer, land } = await twoPolls();
  await land(0);
  await land(1);
  // The newer apply is told yes, then gives up (as when its work went stale).
  assert.equal(probe.wantedOf(1)(), true);
  probe.answerOf(1).resolve(null);
  assert.equal(await newer, false);
  pending[0]();
  assert.equal(await older, true);
  assert.deepEqual(drawn, ['Older']);
  assert.equal(probe.feed._count, 1);
  // The newer snapshot's status stands: an older poll never replaces it.
  assert.equal(probe.feed._lastSource, 'Newer');
  assert.equal(probe.feed._appliedSeq, 1);
});

test('a newer poll told it is wanted whose apply throws holds no place: an older poll applies', async () => {
  const { probe, drawn, pending, older, newer, land } = await twoPolls();
  await land(0);
  await land(1);
  assert.equal(probe.wantedOf(1)(), true);
  probe.answerOf(1).reject(new Error('apply failed'));
  assert.equal(await newer, false);
  pending[0]();
  assert.equal(await older, true);
  assert.deepEqual(drawn, ['Older']);
  assert.equal(probe.feed._count, 1);
  // The newer poll's failure stands: an older poll never replaces it.
  assert.equal(probe.feed._lastError, 'Live data unavailable');
  assert.equal(probe.feed._appliedSeq, 1);
});

test("an older poll's failure never replaces the status of a newer poll that applies", async () => {
  const { probe, drawn, pending, older, newer, land } = await twoPolls();
  await land(1);
  // The older request fails while the newer one is being applied.
  probe.answers[0].reject(
    Object.assign(new Error('down'), { source: 'Older failure' }),
  );
  assert.equal(await older, false);
  // Not even while the newer one is being applied.
  assert.equal(probe.feed._lastSource, 'Newer');
  assert.equal(probe.feed._lastError, null);
  assert.equal(probe.feed._retryAt, 0);
  pending[1]();
  assert.equal(await newer, true);
  assert.deepEqual(drawn, ['Newer']);
  assertNewerStands(probe);
  assert.equal(probe.feed._lastError, null);
  assert.equal(probe.feed._backoff, false);
  assert.equal(probe.feed._retryAt, 0);
});

test('two live polls applied oldest first but answered newest first: the newer one stands', async () => {
  const { probe, pending, older, newer, land } = await twoPolls();
  await land(0);
  await land(1);
  // The older poll is applied, but its answer comes after the newer one's.
  assert.equal(probe.wantedOf(0)(), true);
  pending[1]();
  assert.equal(await newer, true);
  assertNewerStands(probe);
  probe.answerOf(0).resolve({ count: 1, ids: new Set() });
  assert.equal(await older, true);
  assertNewerStands(probe);
  assert.equal(probe.restores.length, 1);
});

test('an older poll told no while a newer one held its place is not asked again when that one drops', async () => {
  const { probe, drawn, pending, older, newer, land } = await twoPolls();
  await land(0);
  await land(1);
  assert.equal(probe.wantedOf(1)(), true);
  // The older apply asks once, while the newer one holds its place.
  pending[0]();
  assert.equal(await older, false);
  probe.answerOf(1).resolve(null);
  assert.equal(await newer, false);
  // That cycle draws nothing; the next poll does.
  assert.deepEqual(drawn, []);
  assert.equal(probe.feed._count, 0);
  assert.equal(probe.feed._appliedSeq, 0);
});

test("a newer request's failure and retry time stand when an older poll applies after it", async () => {
  const { probe, drawn, pending, older, newer, land } = await twoPolls();
  await land(0);
  const before = Date.now();
  probe.answers[1].reject(
    Object.assign(new Error('busy'), { retryAfterMs: 5000 }),
  );
  assert.equal(await newer, false);
  const retryAt = probe.feed._retryAt;
  assert.ok(retryAt >= before + 5000);
  pending[0]();
  assert.equal(await older, true);
  assert.deepEqual(drawn, ['Older']);
  assert.equal(probe.feed._count, 1);
  assert.equal(probe.feed._lastError, 'Live data unavailable');
  assert.equal(probe.feed._backoff, true);
  assert.equal(probe.feed._retryAt, retryAt);
});

test('an older snapshot landing after a newer request failed leaves that failure and its retry time', async () => {
  const { probe, drawn, pending, older, newer } = await twoPolls();
  const before = Date.now();
  probe.answers[1].reject(
    Object.assign(new Error('busy'), { retryAfterMs: 5000 }),
  );
  assert.equal(await newer, false);
  const retryAt = probe.feed._retryAt;
  assert.ok(retryAt >= before + 5000);
  // The older snapshot lands after the failure, and then applies.
  probe.answers[0].resolve({
    records: [],
    source: 'Older',
    count: 1,
    observedAtMs: 1000,
    coverage: 'worldwide',
  });
  await settle();
  const failed = () => {
    assert.equal(probe.feed._lastError, 'Live data unavailable');
    assert.equal(probe.feed._backoff, true);
    assert.equal(probe.feed._retryAt, retryAt);
    assert.notEqual(probe.feed._lastSource, 'Older');
  };
  failed();
  pending[0]();
  assert.equal(await older, true);
  assert.deepEqual(drawn, ['Older']);
  assert.equal(probe.feed._count, 1);
  failed();
});

for (const newerApplies of [true, false]) {
  test(`an older request failing while a newer poll is being applied never shows (the newer one ${newerApplies ? 'applies' : 'drops'})`, async () => {
    const { probe, drawn, pending, older, newer, land } = await twoPolls();
    // The newer snapshot landed and its apply is pending.
    await land(1);
    probe.answers[0].reject(new Error('down'));
    assert.equal(await older, false);
    const newerStatus = () => {
      assert.equal(probe.feed._lastSource, 'Newer');
      assert.equal(probe.feed._lastError, null);
      assert.equal(probe.feed._backoff, false);
      assert.equal(probe.feed._retryAt, 0);
    };
    newerStatus();
    if (newerApplies) pending[1]();
    else probe.answerOf(1).resolve(null);
    assert.equal(await newer, newerApplies);
    assert.deepEqual(drawn, newerApplies ? ['Newer'] : []);
    newerStatus();
  });
}

test('the exception only: a snapshot at a time writes its status whatever poll showed one, and a live poll applied after it writes its own', async () => {
  const live = deferred();
  const probe = setup({ applyLive: () => live.promise });
  const poll = probe.methods.refill({});
  await settle();
  probe.answers[0].resolve({ ...worldSnapshot([]), source: 'Live' });
  await settle();
  assert.equal(probe.feed._lastSource, 'Live');
  const timed = probe.methods.loadAt(5000);
  await settle();
  probe.answers[1].resolve({ ...worldSnapshot([]), source: 'At a time' });
  await timed;
  assert.equal(probe.feed._lastSource, 'At a time');
  live.resolve(ACCEPTED);
  assert.equal(await poll, true);
  assert.equal(probe.feed._lastSource, 'Live');
});

test("a live poll's tracking outcome names its own snapshot's source and coverage, not the status shown", async () => {
  const { probe, pending, older, newer } = await twoPolls();
  probe.answers[1].reject(
    Object.assign(new Error('busy'), { source: 'Newer failure' }),
  );
  assert.equal(await newer, false);
  probe.answers[0].resolve({
    records: [],
    source: 'Older',
    count: 1,
    observedAtMs: 1000,
    coverage: 'worldwide',
  });
  await settle();
  pending[0]();
  assert.equal(await older, true);
  // The newer failure is still the status shown.
  assert.equal(probe.feed._lastSource, 'Newer failure');
  const outcome = probe.feed._lastTrackingRefreshOutcome;
  assert.equal(outcome.status, 'accepted');
  assert.equal(outcome.source, 'Older');
  assert.equal(outcome.coverage, 'worldwide');
});
