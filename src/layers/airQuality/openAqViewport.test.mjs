/**
 * The bundled OpenAQ provider as the layer drives it: it asks per camera
 * view, so navigation, retries and timers follow the view.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { initAirQualityTestLayer } from '../../testSupport/airQualityViewer.mjs';
import { createAirQualitySource } from './providers.js';
import { createAirQualityLayer } from './index.js';

const now = Date.parse('2026-10-20T10:00:00Z');

test('view-driven providers debounce navigation, abort old requests, and separate loading from empty coverage', async () => {
  let moveEnd,
    resolveOld,
    coverage = { partial: false };
  let rect = { west: 0, south: 0, east: 0.1, north: 0.1 };
  const calls = [];
  const definition = createAirQualitySource().definitions.find(
    (p) => p.id === 'openaq',
  );
  const layer = createAirQualityLayer({
    source: {
      definitions: [definition],
      getCoverage: () => coverage,
      getSnapshot: (request) => {
        calls.push(request);
        return new Promise((resolve) => {
          resolveOld = resolve;
        });
      },
    },
    overlayHost: { setEntries() {}, setVisible() {}, clearSource() {} },
  });
  initAirQualityTestLayer(layer, {
    dataSources: { add() {}, remove() {} },
    camera: {
      computeViewRectangle: () => rect,
      moveEnd: {
        addEventListener(fn) {
          moveEnd = fn;
          return () => {};
        },
      },
    },
  });
  layer.enable();
  const initial = layer.update();
  assert.match(layer.getRowControls().summary.status, /Loading/);
  const resolveInitial = resolveOld;
  rect = { ...rect, west: 1, east: 1.1 };
  moveEnd();
  moveEnd();
  moveEnd();
  assert.equal(calls[0].signal.aborted, true);
  await new Promise((resolve) => setTimeout(resolve, 450));
  assert.equal(calls.length, 2);
  assert.notDeepEqual(calls[0].view, calls[1].view);
  resolveInitial([]);
  assert.equal(
    await initial,
    true,
    'supersession must not fail the manager enable transaction',
  );
  assert.match(layer.getRowControls().summary.status, /Loading/);
  coverage = { partial: true };
  resolveOld([]);
  await new Promise((resolve) => setImmediate(resolve));
  // Answered with nothing yet: a count, not Loading.
  assert.equal(layer.getRowControls().summary.status, '0 stations');
  const complete = layer.update();
  coverage = { partial: false };
  resolveOld([]);
  await complete;
  assert.equal(layer.getRowControls().summary.status, '0 stations');
  rect = { ...rect, west: 2, east: 2.1 };
  moveEnd();
  layer.disable();
  await new Promise((resolve) => setTimeout(resolve, 450));
  assert.equal(calls.length, 3, 'disable cancels pending camera refresh');
  layer.destroy();
});
test('viewport rate limits are explicit and do not disable the layer', async () => {
  const definition = createAirQualitySource().definitions.find(
    (p) => p.id === 'openaq',
  );
  const layer = createAirQualityLayer({
    source: {
      definitions: [definition],
      getSnapshot: async () => [],
      getCoverage: () => ({ partial: true, stale: true, failureStatus: 429 }),
    },
    overlayHost: { setEntries() {}, setVisible() {}, clearSource() {} },
  });
  initAirQualityTestLayer(layer, {
    dataSources: { add() {}, remove() {} },
    camera: {
      computeViewRectangle: () => ({
        west: 0,
        south: 0,
        east: 0.1,
        north: 0.1,
      }),
    },
  });
  layer.enable();
  assert.equal(await layer.update(), true);
  // The budget is the network's own line; the status says what the map has.
  const controls = layer.getRowControls();
  assert.equal(controls.summary.status, '0 stations');
  assert.match(
    controls.summary.lines.find((line) => line.id === 'provider-openaq').text,
    /^OpenAQ: request budget reached/,
  );
  layer.destroy();
});

test('unresolved camera waits for a view instead of starting worldwide acquisition', async () => {
  let calls = 0;
  const definition = createAirQualitySource().definitions.find(
    (p) => p.id === 'openaq',
  );
  const layer = createAirQualityLayer({
    source: {
      definitions: [definition],
      getSnapshot: async () => {
        calls++;
        return [];
      },
    },
    overlayHost: { setEntries() {}, setVisible() {}, clearSource() {} },
  });
  initAirQualityTestLayer(layer, { dataSources: { add() {}, remove() {} } });
  layer.enable();
  try {
    assert.equal(await layer.update(), true);
    assert.equal(calls, 0);
    assert.match(layer.getRowControls().summary.status, /Loading/);
  } finally {
    layer.destroy();
  }
});

test('progressive updates and rate-limit errors retry automatically; disable and destroy cancel timers', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  const definition = createAirQualitySource().definitions.find(
    (p) => p.id === 'openaq',
  );
  for (const rateLimited of [false, true]) {
    let calls = 0;
    const layer = createAirQualityLayer({
      source: {
        definitions: [definition],
        getSnapshot: async () => {
          calls++;
          if (rateLimited && calls === 1)
            throw Object.assign(new Error('Provider request budget reached'), {
              code: 'rate_limited',
              retryAt: Date.now() + 2000,
            });
          return [];
        },
        getCoverage: () => ({
          partial: calls === 1,
          retryAt: calls === 1 ? Date.now() + 2000 : null,
        }),
      },
      overlayHost: { setEntries() {}, setVisible() {}, clearSource() {} },
    });
    initAirQualityTestLayer(layer, {
      dataSources: { add() {}, remove() {} },
      camera: {
        computeViewRectangle: () => ({
          west: 0,
          south: 0,
          east: 0.1,
          north: 0.1,
        }),
      },
    });
    layer.enable();
    try {
      assert.equal(await layer.update(), true);
      t.mock.timers.tick(1999);
      assert.equal(calls, 1);
      t.mock.timers.tick(102);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(calls, 2);
      calls = 0;
      await layer.update();
      layer.disable();
      t.mock.timers.tick(3000);
      assert.equal(calls, 1);
      layer.enable();
      calls = 0;
      await layer.update();
    } finally {
      layer.destroy();
    }
    t.mock.timers.tick(3000);
    assert.equal(calls, 1);
  }
});

test('navigation cancels the old view retry and only refreshes the new camera', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  let moveEnd,
    rect = { west: 0, south: 0, east: 0.1, north: 0.1 };
  const calls = [];
  const definition = createAirQualitySource().definitions.find(
    (p) => p.id === 'openaq',
  );
  const layer = createAirQualityLayer({
    source: {
      definitions: [definition],
      getSnapshot: async (request) => {
        calls.push(request.view);
        return [];
      },
      getCoverage: () => ({
        retryAt: calls.length === 1 ? Date.now() + 2000 : null,
      }),
    },
    overlayHost: { setEntries() {}, setVisible() {}, clearSource() {} },
  });
  initAirQualityTestLayer(layer, {
    dataSources: { add() {}, remove() {} },
    camera: {
      computeViewRectangle: () => rect,
      moveEnd: {
        addEventListener(fn) {
          moveEnd = fn;
          return () => {};
        },
      },
    },
  });
  layer.enable();
  try {
    await layer.update();
    rect = { ...rect, west: 1, east: 1.1 };
    moveEnd();
    t.mock.timers.tick(401);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls.length, 2);
    assert.notDeepEqual(calls[0], calls[1]);
    t.mock.timers.tick(3000);
    assert.equal(calls.length, 2);
  } finally {
    layer.destroy();
  }
});

/** A layer on the bundled OpenAQ provider whose snapshots `getSnapshot` answers. */
function viewportLayer(getSnapshot, camera = {}) {
  const definition = createAirQualitySource().definitions.find(
    (p) => p.id === 'openaq',
  );
  const layer = createAirQualityLayer({
    source: { definitions: [definition], getSnapshot },
    overlayHost: { setEntries() {}, setVisible() {}, clearSource() {} },
  });
  initAirQualityTestLayer(layer, {
    dataSources: { add() {}, remove() {} },
    camera: {
      computeViewRectangle: () => ({
        west: 0,
        south: 0,
        east: 0.1,
        north: 0.1,
      }),
      ...camera,
    },
  });
  layer.enable();
  return layer;
}
const unavailable = () =>
  Object.assign(new Error('Air quality provider unavailable'), {
    code: 'unavailable',
  });

test('a failed view without retryAt is asked again after 5 s, then 10 s, until it answers', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  let calls = 0;
  const layer = viewportLayer(async () => {
    calls++;
    if (calls <= 2) throw unavailable();
    return [];
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  try {
    // The update failed; its retry is due all the same.
    assert.equal(await layer.update(), false);
    assert.equal(calls, 1);
    t.mock.timers.tick(4999);
    assert.equal(calls, 1);
    t.mock.timers.tick(102);
    await settle();
    assert.equal(calls, 2);
    // The second failure in a row waits twice as long.
    t.mock.timers.tick(9999);
    assert.equal(calls, 2);
    t.mock.timers.tick(102);
    await settle();
    assert.equal(calls, 3);
    // Answered: no retry left.
    t.mock.timers.tick(120_000);
    await settle();
    assert.equal(calls, 3);
    assert.equal(layer.getRowControls().summary.status, '0 stations');
  } finally {
    layer.destroy();
  }
});

/** A layer on `getSnapshot` whose camera stops when `stop()` is called. */
function stoppingLayer(getSnapshot) {
  let moveEnd;
  const layer = viewportLayer(getSnapshot, {
    moveEnd: {
      addEventListener(fn) {
        moveEnd = fn;
        return () => {};
      },
    },
  });
  return { layer, stop: () => moveEnd() };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
const failure = (code, extra = {}) =>
  Object.assign(new Error('Air quality provider unavailable'), {
    code,
    ...extra,
  });

test('an unmoved camera stop does not ask a failed view again before its retry', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  let calls = 0;
  const { layer, stop } = stoppingLayer(async () => {
    calls++;
    if (calls === 1) throw unavailable();
    return [];
  });
  try {
    await layer.update();
    assert.equal(calls, 1);
    // Stops within the 5 s backoff ask nothing.
    for (let i = 0; i < 4; i++) {
      stop();
      t.mock.timers.tick(1000);
      await settle();
    }
    assert.equal(calls, 1);
    // The backoff asks again, and the view answers.
    t.mock.timers.tick(1200);
    await settle();
    assert.equal(calls, 2);
    // Answered and unmoved: a stop asks nothing.
    stop();
    t.mock.timers.tick(401);
    await settle();
    assert.equal(calls, 2);
  } finally {
    layer.destroy();
  }
});

test("a 503's retryAt holds the view: the update is a wait, and stops do not ask early", async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  const asked = [];
  const { layer, stop } = stoppingLayer(async () => {
    asked.push(Date.now());
    if (asked.length === 1)
      throw failure('unavailable', { retryAt: Date.now() + 60_000 });
    return [];
  });
  try {
    assert.equal(await layer.update(), true);
    // A stop every 10 s for the minute asks nothing.
    for (let i = 0; i < 5; i++) {
      t.mock.timers.tick(10_000);
      stop();
      t.mock.timers.tick(401);
      await settle();
    }
    assert.equal(asked.length, 1);
    t.mock.timers.tick(60_000 - 5 * 10_401 + 101);
    await settle();
    assert.equal(asked.length, 2);
    assert.ok(asked[1] - now >= 60_000 && asked[1] - now < 60_500);
  } finally {
    layer.destroy();
  }
});

test('a retryAt already past waits for the backoff, so a skewed clock cannot drive a storm', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  let calls = 0;
  const layer = viewportLayer(async () => {
    calls++;
    // A server whose clock runs 90 s behind says "in 60 s".
    throw failure('unavailable', { retryAt: Date.now() - 30_000 });
  });
  try {
    await layer.update();
    for (let i = 0; i < 300; i++) {
      t.mock.timers.tick(100);
      await settle();
    }
    // 0, 5.1 and 15.2 s: three requests in 30 s, not one a second.
    assert.equal(calls, 3);
  } finally {
    layer.destroy();
  }
});

test('a refused key or a spent budget is not asked again at an unmoved stop', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  for (const error of [
    failure('access_denied'),
    failure('key_rejected'),
    failure('rate_limited', { retryAt: now + 60_000 }),
  ]) {
    let calls = 0;
    const { layer, stop } = stoppingLayer(async () => {
      calls++;
      throw error;
    });
    try {
      await layer.update();
      for (let i = 0; i < 3; i++) {
        stop();
        t.mock.timers.tick(401);
        await settle();
      }
      assert.equal(calls, 1, error.code);
    } finally {
      layer.destroy();
    }
  }
});

test('rate-limited answers do not count toward the backoff, and an answer resets it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  // Four "busy" 429s of 2 s, then failures, an answer and a failure again.
  const script = ['busy', 'busy', 'busy', 'busy', 'fail', 'fail', 'ok', 'fail'];
  const asked = [];
  const layer = viewportLayer(async () => {
    const step = script[asked.length];
    asked.push(Date.now() - now);
    if (step === 'busy')
      throw failure('rate_limited', { retryAt: Date.now() + 2000 });
    if (step === 'fail') throw unavailable();
    return [];
  });
  try {
    await layer.update();
    for (let i = 0; i < 400; i++) {
      t.mock.timers.tick(100);
      await settle();
      if (asked.length === 7) break;
    }
    assert.equal(asked.length, 7);
    // After the 429s the first failure waits 5 s, the next 10 s.
    const gaps = asked.slice(1).map((at, i) => at - asked[i]);
    assert.deepEqual(
      gaps.map((gap) => Math.round(gap / 1000)),
      [2, 2, 2, 2, 5, 10],
    );
    // Answered; the next failure (an update) waits 5 s again.
    await layer.update();
    const failedAt = Date.now();
    for (let i = 0; i < 60 && asked.length < 9; i++) {
      t.mock.timers.tick(100);
      await settle();
    }
    assert.equal(asked.length, 9);
    assert.equal(Math.round((now + asked[8] - failedAt) / 1000), 5);
  } finally {
    layer.destroy();
  }
});

test('a request in flight for over a minute is not joined: it is aborted and asked again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  const calls = [];
  // A host provider with no deadline of its own: it never settles.
  const layer = viewportLayer((request) => {
    calls.push(request);
    return new Promise(() => {});
  });
  try {
    void layer.update();
    t.mock.timers.tick(30_000);
    void layer.update();
    assert.equal(calls.length, 1, 'joined while young');
    t.mock.timers.tick(30_000);
    void layer.update();
    assert.equal(calls.length, 2);
    assert.equal(calls[0].signal.aborted, true);
    assert.equal(calls[1].signal.aborted, false);
  } finally {
    layer.destroy();
  }
});

test('a periodic update lets the same view in flight finish', async () => {
  const calls = [];
  let answer;
  const layer = viewportLayer((request) => {
    calls.push(request);
    return new Promise((resolve) => {
      answer = resolve;
    });
  });
  try {
    const first = layer.update();
    const second = layer.update();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].signal.aborted, false);
    answer([]);
    assert.equal(await first, true);
    assert.equal(await second, true);
    // Once it has answered, the next update asks again.
    const third = layer.update();
    assert.equal(calls.length, 2);
    answer([]);
    assert.equal(await third, true);
  } finally {
    layer.destroy();
  }
});
