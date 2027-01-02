import test from 'node:test';
import assert from 'node:assert/strict';
import { createIngestion, createVesselFeed } from './ingestion.js';

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Settle every promise already queued: no timers. */
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const RECORD = {
  id: '111',
  latitude: 51.93,
  longitude: 4.05,
  observedAtMs: 1700000000000,
};

/** Ingestion over a source whose answers the test hands out one by one. */
function setup(options = {}) {
  const feed = createVesselFeed();
  feed.enabled = true;
  feed.sessionId = 1;
  const answers = [];
  const events = [];
  const applied = [];
  let count = 0;
  let following = false;
  const ingestion = createIngestion({
    feed,
    readSource: () => ({
      getSnapshot: () => {
        const answer = deferred();
        answers.push(answer);
        return answer.promise;
      },
    }),
    readViewer: () => ({}),
    getRowLimit: () => 500,
    readCount: () => count,
    now: () => 9999,
    setSourceLabel: () => {},
    applyRows: (_, rows, how) => {
      events.push('applyRows');
      applied.push([rows, how]);
      count = rows.length;
    },
    classifySnapshot: (payload) => {
      events.push('classify');
      return {
        acceptedRows: payload.rows,
        acceptedRowCount: payload.rows.length,
        rawRowCount: payload.rows.length,
        transportStatus: 'live',
        error: payload.rows.length ? null : 'No accepted positions',
      };
    },
    isDefinitiveTransportFailure: () => false,
    isGraceEligibleTransport: () => false,
    markUnavailable: (error) => {
      feed.error = error;
    },
    settleFirstConnect: (phase) => {
      feed.firstConnectPhase = phase;
    },
    followsClock: () => following,
    ...options,
  });
  return {
    feed,
    answers,
    events,
    applied,
    ...ingestion,
    follow: (value) => {
      following = value;
    },
  };
}

test('displayRows turns a snapshot into the rows when given', async () => {
  const seen = [];
  const rows = [{ id: 'row', lat: 1, lon: 2 }];
  const probe = setup({
    displayRows: (snapshot) => {
      seen.push(snapshot);
      return rows;
    },
  });
  const poll = probe.methods.update();
  await settle();
  const snapshot = { records: [RECORD], source: 'Fixture' };
  probe.answers[0].resolve(snapshot);
  await poll;
  assert.deepEqual(seen, [snapshot]);
  assert.equal(probe.applied[0][0], rows);
});

test('without the options, a timed snapshot calls applying once it is classified, and is applied in the turn it lands', async () => {
  const probe = setup();
  const poll = probe.loadAt(1700000000000, {
    replace: true,
    applying: () => probe.events.push('applying'),
  });
  await settle();
  probe.answers[0].resolve({ records: [RECORD], source: 'Fixture' });
  // One turn: the load resumes and applies, no later.
  await Promise.resolve();
  assert.deepEqual(probe.events, ['classify', 'applying', 'applyRows']);
  const [[rows, how]] = probe.applied;
  // One row per record, in the layer's units.
  assert.equal(rows[0].id, '111');
  assert.equal(rows[0].last_position_epoch, 1700000000);
  assert.deepEqual(how, { complete: true, replace: true });
  assert.equal(await poll, true);
});

test('without the options, a timed snapshot whose records cannot be read never calls applying', async () => {
  const probe = setup();
  const warn = console.warn;
  console.warn = () => {};
  try {
    const poll = probe.loadAt(1700000000000, {
      replace: true,
      applying: () => probe.events.push('applying'),
    });
    await settle();
    probe.answers[0].resolve({ records: [null], source: 'Fixture' });
    assert.equal(await poll, false);
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(probe.events, []);
  assert.deepEqual(probe.applied, []);
  assert.equal(probe.feed.loading, false);
  assert.equal(typeof probe.feed.error, 'string');
});

test('without the options, a timed snapshot that cannot be classified never calls applying', async () => {
  const probe = setup({
    classifySnapshot: () => {
      probe.events.push('classify');
      throw new TypeError('Unreadable row');
    },
  });
  const warn = console.warn;
  console.warn = () => {};
  try {
    const poll = probe.loadAt(1700000000000, {
      replace: true,
      applying: () => probe.events.push('applying'),
    });
    await settle();
    probe.answers[0].resolve({ records: [RECORD], source: 'Fixture' });
    assert.equal(await poll, false);
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(probe.events, ['classify']);
  assert.deepEqual(probe.applied, []);
  assert.equal(probe.feed.loading, false);
  assert.equal(probe.feed.error, 'Unreadable row');
});

test('prepareRows works out the accepted rows, and applyRows gets what it resolves', async () => {
  const asked = [];
  const ready = deferred();
  const prepared = { worked: 'out' };
  const probe = setup({
    prepareRows: (rows, how, { signal }) => {
      probe.events.push('prepare');
      asked.push([rows, how, signal instanceof AbortSignal]);
      return ready.promise;
    },
  });
  const poll = probe.loadAt(1700000000000, {
    replace: true,
    applying: () => probe.events.push('applying'),
  });
  await settle();
  probe.answers[0].resolve({ records: [RECORD], source: 'Fixture' });
  await settle();
  assert.deepEqual(probe.events, ['classify', 'prepare']);
  assert.equal(asked[0][0][0].id, '111');
  assert.deepEqual(asked[0][1], {
    complete: true,
    replace: true,
    handover: false,
  });
  assert.equal(asked[0][2], true);
  ready.resolve(prepared);
  assert.equal(await poll, true);
  // Classified once, before; applying just before the rows replace the drawn ones.
  assert.deepEqual(probe.events, [
    'classify',
    'prepare',
    'applying',
    'applyRows',
  ]);
  assert.deepEqual(probe.applied[0][1], {
    complete: true,
    replace: true,
    prepared,
  });
});

test('prepareRows is not asked for a snapshot with no accepted rows', async () => {
  let asked = 0;
  const probe = setup({
    prepareRows: async () => {
      asked++;
      return {};
    },
  });
  const poll = probe.methods.update();
  await settle();
  probe.answers[0].resolve({ records: [], source: 'Fixture' });
  await poll;
  assert.equal(asked, 0);
  assert.deepEqual(probe.events, ['classify']);
  assert.equal(probe.feed.error, 'No accepted positions');
});

test('a poll whose prepareRows answers after it was aborted is dropped', async () => {
  const ready = deferred();
  const probe = setup({ prepareRows: () => ready.promise });
  const poll = probe.methods.update();
  await settle();
  probe.answers[0].resolve({ records: [RECORD], source: 'Fixture' });
  await settle();
  probe.feed.abort.abort();
  ready.resolve({});
  await poll;
  assert.equal(probe.applied.length, 0);
  assert.equal(probe.feed.loaded, false);
  assert.equal(probe.feed.loading, false);
});

test('a poll aborted while prepareRows never answers settles at once', async () => {
  const probe = setup({ prepareRows: () => new Promise(() => {}) });
  let settled = false;
  const poll = probe.methods.update().then(() => {
    settled = true;
  });
  await settle();
  probe.answers[0].resolve({ records: [RECORD], source: 'Fixture' });
  await settle();
  assert.equal(settled, false);
  probe.feed.abort.abort();
  await settle();
  assert.equal(settled, true);
  await poll;
  assert.equal(probe.applied.length, 0);
  assert.equal(probe.feed.loading, false);
  assert.equal(probe.feed.abort, null);
});

test('a poll whose prepareRows answers after the layer started again is dropped', async () => {
  const ready = deferred();
  const probe = setup({ prepareRows: () => ready.promise });
  const poll = probe.methods.update();
  await settle();
  probe.answers[0].resolve({ records: [RECORD], source: 'Fixture' });
  await settle();
  // Turned off and on again: a newer session owns the feed.
  const newer = new AbortController();
  probe.feed.sessionId++;
  probe.feed.abort = newer;
  ready.resolve({});
  await poll;
  assert.equal(probe.applied.length, 0);
  assert.equal(probe.feed.loaded, false);
  assert.equal(probe.feed.loading, true);
  assert.equal(probe.feed.abort, newer);
});

test('a live poll whose prepareRows answers after the clock left the live edge is dropped', async () => {
  const ready = deferred();
  const probe = setup({ prepareRows: () => ready.promise });
  const poll = probe.methods.update();
  await settle();
  probe.answers[0].resolve({ records: [RECORD], source: 'Fixture' });
  await settle();
  probe.follow(true);
  ready.resolve({});
  await poll;
  assert.equal(probe.applied.length, 0);
  assert.equal(probe.feed.loaded, false);
});

test('a live poll back at live while prepareRows works takes over', async () => {
  const ready = deferred();
  const asked = [];
  const probe = setup({
    prepareRows: (_rows, how) => {
      asked.push(how.handover);
      return ready.promise;
    },
  });
  const poll = probe.methods.update();
  await settle();
  probe.answers[0].resolve({ records: [RECORD], source: 'Fixture' });
  await settle();
  // Back at live: the poll already out answers, and takes over.
  const back = probe.resumeLive();
  await settle();
  assert.equal(probe.answers.length, 1);
  ready.resolve({});
  assert.equal(await back, true);
  await poll;
  assert.deepEqual(asked, [false]);
  assert.equal(probe.applied.length, 1);
  assert.equal(probe.applied[0][1].handover, true);
});

test('rows applied over several frames settle the feed once they are; dropped, they change nothing more', async () => {
  for (const outcome of [true, false]) {
    const done = deferred();
    const probe = setup({ applyRows: () => done.promise });
    probe.follow(true);
    let answer = null;
    const load = probe.loadAt(1700000000000).then((value) => {
      answer = value;
    });
    await settle();
    probe.answers[0].resolve({ records: [RECORD], source: 'Fixture' });
    await settle();
    assert.equal(answer, null, 'not before its rows are applied');
    assert.equal(probe.feed.lastUpdate, createVesselFeed().lastUpdate);
    done.resolve(outcome);
    await load;
    assert.equal(answer, outcome);
    assert.equal(probe.feed.loading, false);
    assert.equal(
      probe.feed.lastUpdate !== createVesselFeed().lastUpdate,
      outcome,
    );
  }
});

test('rows still being applied when another time is asked for answer nothing', async () => {
  const done = deferred();
  const probe = setup({ applyRows: () => done.promise });
  probe.follow(true);
  const first = probe.loadAt(1700000000000);
  await settle();
  probe.answers[0].resolve({ records: [RECORD], source: 'Fixture' });
  await settle();
  const second = probe.loadAt(1700000060000, { replace: true });
  done.resolve(true);
  assert.equal(await first, false);
  assert.equal(probe.feed.loading, true, 'the later load is still out');
  probe.answers[1].resolve({ records: [RECORD], source: 'Fixture' });
  assert.equal(await second, true);
});
