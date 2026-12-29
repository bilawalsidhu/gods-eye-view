import { reachPolygons } from '../data/reachArea.js';
import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';
import { createStandalonePlaceSearch } from '../standalone/placeSearch.js';
// Voice-annotation resilience contract tests — pure logic, no network, no browser.
//
// Locks two resilience rules:
//   1. A TRANSIENT (undefined) deferred-outline resolution is retried with backoff
//      (the /api/overpass proxy caches the late completion, so a retry is nearly
//      free) instead of silently leaving the mark a point forever. A DEFINITIVE
//      miss (null) is never retried — honest point beats hammering Overpass.
//   2. targetKey normalization strips trailing locality qualifiers so "California"
//      and "California, United States" dedupe while their outlines are pending
//      (identity is GEOMETRY once resolved; targetKey is only the pending stand-in).
//
// Run with: npm test   (node --test)
import { test } from 'node:test';
import * as Cesium from 'cesium';
import assert from 'node:assert/strict';
import {
  createAnnotationEngine,
  resolveOutlineWithRetry,
  normalizeTargetKey,
} from './annotationEngine.js';
import { resolveAnnotationTarget } from './annotationResolver.js';
import {
  getRenderGovernorDiagnostics,
  installRenderGovernor,
  _resetRenderGovernorForTest,
} from '../renderGovernor.js';
import { framePortFor } from '../testSupport/fakeFramePort.mjs';

// A resolver that replays a scripted sequence of outcomes (undefined = transient,
// null = definitive miss, object = footprint) and counts its invocations.
function scriptedResolver(outcomes) {
  const calls = { count: 0 };
  const resolve = async () => {
    const i = Math.min(calls.count, outcomes.length - 1);
    calls.count += 1;
    const out = outcomes[i];
    if (out instanceof Error) throw out;
    return out;
  };
  return { resolve, calls };
}

// Instant fake wait that records the requested backoff delays.
function fakeWait() {
  const delays = [];
  const waitFn = async (ms) => {
    delays.push(ms);
  };
  return { waitFn, delays };
}

const FP = {
  ring: [
    [0, 0],
    [0, 1],
    [1, 1],
    [0, 0],
  ],
  footprintKind: 'area',
};

function installAnimationFrameStubs(t) {
  const originalRequestAnimationFrame = globalThis.requestAnimationFrame;
  const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    if (originalRequestAnimationFrame === undefined)
      delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = originalRequestAnimationFrame;
    if (originalCancelAnimationFrame === undefined)
      delete globalThis.cancelAnimationFrame;
    else globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
  });
}

function fakeRenderer() {
  const calls = { add: 0, update: 0, remove: 0 };
  return {
    calls,
    renderer: {
      add() {
        calls.add += 1;
      },
      update() {
        calls.update += 1;
      },
      remove() {
        calls.remove += 1;
      },
      sync() {},
    },
  };
}

async function flushMicrotasks(rounds = 20) {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

function httpFailure(status, retryAfter = null) {
  return {
    ok: false,
    status,
    headers: {
      get: (name) => (name.toLowerCase() === 'retry-after' ? retryAfter : null),
    },
  };
}

test('retry: first-try footprint returns immediately, no retry, no waiting', async () => {
  const { resolve, calls } = scriptedResolver([FP]);
  const { waitFn, delays } = fakeWait();
  const fp = await resolveOutlineWithRetry(resolve, {
    delaysMs: [8000, 25000],
    waitFn,
  });
  assert.equal(fp, FP);
  assert.equal(calls.count, 1);
  assert.deepEqual(delays, []);
});

test('retry: a DEFINITIVE miss (null) is never retried — the honest point stands', async () => {
  const { resolve, calls } = scriptedResolver([null, FP]);
  const { waitFn, delays } = fakeWait();
  const fp = await resolveOutlineWithRetry(resolve, {
    delaysMs: [8000, 25000],
    waitFn,
  });
  assert.equal(fp, null);
  assert.equal(calls.count, 1);
  assert.deepEqual(delays, []);
});

test('retry: a TRANSIENT miss (undefined) re-runs after the first backoff and can succeed', async () => {
  const { resolve, calls } = scriptedResolver([undefined, FP]);
  const { waitFn, delays } = fakeWait();
  const fp = await resolveOutlineWithRetry(resolve, {
    delaysMs: [8000, 25000],
    waitFn,
  });
  assert.equal(fp, FP);
  assert.equal(calls.count, 2);
  assert.deepEqual(delays, [8000]); // waited once, succeeded on attempt 2
});

test('retry: a transient retry can still conclude with a definitive miss (no third run)', async () => {
  const { resolve, calls } = scriptedResolver([undefined, null]);
  const { waitFn, delays } = fakeWait();
  const fp = await resolveOutlineWithRetry(resolve, {
    delaysMs: [8000, 25000],
    waitFn,
  });
  assert.equal(fp, null);
  assert.equal(calls.count, 2);
  assert.deepEqual(delays, [8000]);
});

test('retry: persistent transients exhaust the backoff schedule and give up as transient', async () => {
  const { resolve, calls } = scriptedResolver([
    undefined,
    undefined,
    undefined,
    FP,
  ]);
  const { waitFn, delays } = fakeWait();
  const fp = await resolveOutlineWithRetry(resolve, {
    delaysMs: [8000, 25000],
    waitFn,
  });
  assert.equal(fp, undefined); // never found within budget — mark honestly stays a point
  assert.equal(calls.count, 3); // initial + one per backoff entry
  assert.deepEqual(delays, [8000, 25000]);
});

test('retry: a stale board (clear/supersede during backoff) stops retrying immediately', async () => {
  const { resolve, calls } = scriptedResolver([undefined, FP]);
  const { waitFn, delays } = fakeWait();
  let stale = false;
  const fp = await resolveOutlineWithRetry(resolve, {
    delaysMs: [8000, 25000],
    waitFn: async (ms) => {
      await waitFn(ms);
      stale = true;
    }, // goes stale mid-wait
    isStale: () => stale,
  });
  assert.equal(fp, undefined);
  assert.equal(calls.count, 1); // never re-ran against a superseded board
  assert.deepEqual(delays, [8000]);
});

test('retry: a thrown resolver is a definitive miss (no retry), matching the old catch→point path', async () => {
  const { resolve, calls } = scriptedResolver([new Error('boom'), FP]);
  const { waitFn, delays } = fakeWait();
  const fp = await resolveOutlineWithRetry(resolve, {
    delaysMs: [8000, 25000],
    waitFn,
  });
  assert.equal(fp, null);
  assert.equal(calls.count, 1);
  assert.deepEqual(delays, []);
});

test('outline queue: an 8-spec batch keeps at most two FIFO upgrades in flight', async (t) => {
  installAnimationFrameStubs(t);
  const { renderer, calls } = fakeRenderer();
  const started = [];
  const releases = new Map();
  let inFlight = 0;
  let maxInFlight = 0;
  const resolveTarget = async ({ target }) => {
    const index = Number(target.slice('queue-'.length));
    return {
      lon: index,
      lat: index,
      height: 0,
      label: target,
      source: 'fake',
      ring: null,
      resolveOutline: () =>
        new Promise((resolve) => {
          started.push(target);
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          releases.set(target, () => {
            inFlight -= 1;
            resolve({
              ring: [
                [index, index],
                [index + 0.1, index],
                [index, index + 0.1],
                [index, index],
              ],
              footprintKind: 'area',
              lat: index,
              lon: index,
              height: 0,
            });
          });
        }),
    };
  };
  const engine = createAnnotationEngine({
    viewer: {},
    renderer,
    resolveTarget,
  });
  let completed = 0;
  const allCompleted = new Promise((resolve) =>
    engine.onOutlineEvent(() => {
      completed += 1;
      if (completed === 8) resolve();
    }),
  );

  const result = await engine.annotate(
    Array.from({ length: 8 }, (_, i) => ({
      type: 'area',
      target: `queue-${i}`,
      footprint: true,
    })),
  );

  assert.equal(result.drawn, 8);
  assert.equal(
    calls.add,
    8,
    'all point renders land before queued outlines finish',
  );
  assert.deepEqual(started, ['queue-0', 'queue-1']);
  for (let next = 2; next < 8; next += 1) {
    releases.get(`queue-${next - 2}`)();
    await flushMicrotasks();
    assert.equal(
      started[next],
      `queue-${next}`,
      'queued upgrades start in ask order',
    );
  }
  releases.get('queue-6')();
  releases.get('queue-7')();
  await allCompleted;

  assert.equal(maxInFlight, 2);
  assert.equal(calls.update, 8);
});

test('outline queue: clear drops queued-but-unstarted upgrades without a later fetch', async (t) => {
  let engine;
  // Destroy while the browser/timer stubs are still installed.
  t.after(() => engine?.destroy());
  installAnimationFrameStubs(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => t.mock.timers.reset());
  const { renderer } = fakeRenderer();
  renderer.destroy = () => {};
  let fetchesStarted = 0;
  const releases = [];
  const resolveTarget = async ({ target, signal }) => ({
    lon: Number(target.slice('clear-'.length)),
    lat: 10,
    height: 0,
    label: target,
    source: 'fake',
    ring: null,
    resolveOutline: () =>
      new Promise((resolve) => {
        fetchesStarted += 1;
        const finish = () => resolve(undefined);
        releases.push(finish);
        if (signal.aborted) finish();
        else signal.addEventListener('abort', finish, { once: true });
      }),
  });
  engine = createAnnotationEngine({
    viewer: {},
    renderer,
    resolveTarget,
  });

  await engine.annotate(
    Array.from({ length: 8 }, (_, i) => ({
      type: 'area',
      target: `clear-${i}`,
      footprint: true,
    })),
  );
  assert.equal(fetchesStarted, 2);

  // Both workers enter their real backoff while the remaining six stay queued.
  releases[0]();
  releases[1]();
  await flushMicrotasks();

  engine.clear();
  await flushMicrotasks();
  assert.equal(engine.count(), 0);
  assert.equal(
    fetchesStarted,
    2,
    'the six queued upgrades were dropped on clear',
  );

  await engine.annotate(
    [8, 9].map((i) => ({
      type: 'area',
      target: `clear-${i}`,
      footprint: true,
    })),
  );
  await flushMicrotasks();
  assert.equal(
    fetchesStarted,
    4,
    'cleared backoff timers release both workers without advancing time',
  );
});

test('retry: HTTP 429 Retry-After 5s gets one ladder-spaced retry; a second 429 stops', async (t) => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  globalThis.window = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  };
  const requestTimes = [];
  globalThis.fetch = async (url) => {
    // The one-time capability probe is not an outline request.
    if (String(url).endsWith('/status')) return httpFailure(404);
    requestTimes.push(Date.now());
    return httpFailure(429, '5');
  };
  t.after(() => {
    t.mock.timers.reset();
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
    globalThis.fetch = originalFetch;
  });

  const resolved = await resolveAnnotationTarget({
    viewer: {},
    target: 'PT2 rate-limit fixture',
    latitude: 12.345,
    longitude: 67.89,
    footprint: true,
    deferFootprint: true,
    entityKind: 'district',
  });
  let settled = false;
  const waits = [];
  const pending = resolveOutlineWithRetry(resolved.resolveOutline, {
    waitFn: (ms) => {
      waits.push(ms);
      return new Promise((resolve) => setTimeout(resolve, ms));
    },
  }).finally(() => {
    settled = true;
  });
  while (waits.length === 0) await flushMicrotasks();
  assert.equal(requestTimes.length, 1);
  assert.deepEqual(
    waits,
    [8000],
    'the 8s ladder floor is longer than Retry-After: 5',
  );

  t.mock.timers.tick(7999);
  await flushMicrotasks();
  assert.equal(requestTimes.length, 1);
  t.mock.timers.tick(1);
  await flushMicrotasks();
  // Mutation hygiene: if 429 is accidentally collapsed into ordinary transient,
  // drain its forbidden second ladder timer before making the named assertions.
  if (waits.length > 1) {
    t.mock.timers.tick(waits[1]);
    await flushMicrotasks();
  }

  assert.equal(requestTimes.length, 2);
  assert.ok(
    requestTimes[1] - requestTimes[0] >= 5000,
    'Retry-After is a hard minimum',
  );
  assert.equal(
    settled,
    true,
    'a second 429 must not schedule the 25s ladder replay',
  );
  assert.equal(await pending, undefined);
});

test('retry: a plain HTTP 500 still exhausts the existing 8s/25s transient ladder', async (t) => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100_000 });
  globalThis.window = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  };
  const requestTimes = [];
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/status'))
      return Response.json({ configured: true });
    requestTimes.push(Date.now());
    return httpFailure(500);
  };
  t.after(() => {
    t.mock.timers.reset();
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
    globalThis.fetch = originalFetch;
  });

  const resolved = await resolveAnnotationTarget({
    viewer: {},
    target: 'PT2 transient fixture',
    latitude: -12.345,
    longitude: -67.89,
    footprint: true,
    deferFootprint: true,
    entityKind: 'district',
  });
  let settled = false;
  const waits = [];
  const pending = resolveOutlineWithRetry(resolved.resolveOutline, {
    waitFn: (ms) => {
      waits.push(ms);
      return new Promise((resolve) => setTimeout(resolve, ms));
    },
  }).finally(() => {
    settled = true;
  });
  while (waits.length === 0) await flushMicrotasks();
  assert.equal(requestTimes.length, 1);
  assert.deepEqual(waits, [8000]);

  t.mock.timers.tick(8000);
  await flushMicrotasks();
  assert.equal(requestTimes.length, 2);
  assert.equal(settled, false);
  assert.deepEqual(waits, [8000, 25_000]);
  t.mock.timers.tick(24_999);
  await flushMicrotasks();
  assert.equal(requestTimes.length, 2);
  t.mock.timers.tick(1);
  await flushMicrotasks();

  assert.equal(requestTimes.length, 3);
  assert.deepEqual(
    requestTimes.map((at) => at - requestTimes[0]),
    [0, 8000, 33_000],
  );
  assert.equal(settled, true);
  assert.equal(await pending, undefined);
});

test('targetKey: trailing locality qualifiers are stripped so state names dedupe', () => {
  assert.equal(normalizeTargetKey('California'), 'california');
  assert.equal(normalizeTargetKey('California, United States'), 'california');
  assert.equal(
    normalizeTargetKey('California'),
    normalizeTargetKey('California, United States'),
  );
});

test('targetKey: lowercases, trims, and keeps comma-free names intact', () => {
  assert.equal(
    normalizeTargetKey('  Texas State Capitol  '),
    'texas state capitol',
  );
  assert.equal(normalizeTargetKey('Lady Bird Lake'), 'lady bird lake');
});

test('targetKey: multi-qualifier names keep only the leading place name', () => {
  assert.equal(normalizeTargetKey('Sixth Street, Austin, TX'), 'sixth street');
});

test('targetKey: empty / absent targets stay null (coord and pixel specs never pending-collapse)', () => {
  assert.equal(normalizeTargetKey(''), null);
  assert.equal(normalizeTargetKey('   '), null);
  assert.equal(normalizeTargetKey(null), null);
  assert.equal(normalizeTargetKey(undefined), null);
});

test(
  'outline upgrade updates the rendered element in place without remove/add',
  async (t) => {
    const originalRequestAnimationFrame = globalThis.requestAnimationFrame;
    const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;
    const originalWindow = globalThis.window;
    const originalFetch = globalThis.fetch;
    globalThis.requestAnimationFrame = () => 1;
    globalThis.cancelAnimationFrame = () => {};
    globalThis.window = {
      __GOOGLE_MAPS_API_KEY__: 'unit-test-key',
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    };
    let overpassCall = 0;
    globalThis.fetch = async (url) => {
      if (String(url).startsWith('/api/google/geocode')) {
        return {
          json: async () => ({
            status: 'OK',
            results: [
              {
                formatted_address: 'FB-3 Engine Texas Fixture',
                types: ['administrative_area_level_1', 'political'],
                address_components: [
                  {
                    long_name: 'FB-3 Engine Texas Fixture',
                    types: ['administrative_area_level_1', 'political'],
                  },
                ],
                geometry: { location: { lat: 31, lng: -99 } },
              },
            ],
          }),
        };
      }
      assert.equal(String(url), '/api/overpass');
      overpassCall += 1;
      if (overpassCall === 1) {
        return {
          ok: true,
          json: async () => ({
            elements: [
              {
                type: 'area',
                id: 54321,
                tags: { name: 'FB-3 Engine Texas Fixture', admin_level: '4' },
              },
            ],
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          elements: [
            {
              type: 'relation',
              geometry: [
                { lon: -106, lat: 25 },
                { lon: -93, lat: 25 },
                { lon: -93, lat: 36 },
                { lon: -106, lat: 36 },
                { lon: -106, lat: 25 },
              ],
            },
          ],
        }),
      };
    };
    t.after(() => {
      if (originalRequestAnimationFrame === undefined)
        delete globalThis.requestAnimationFrame;
      else globalThis.requestAnimationFrame = originalRequestAnimationFrame;
      if (originalCancelAnimationFrame === undefined)
        delete globalThis.cancelAnimationFrame;
      else globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
      if (originalWindow === undefined) delete globalThis.window;
      else globalThis.window = originalWindow;
      globalThis.fetch = originalFetch;
    });

    const calls = { add: 0, update: 0, remove: 0 };
    const elements = new Map();
    let originalElement = null;
    const renderer = {
      add(anno) {
        calls.add += 1;
        originalElement = { id: anno.id };
        elements.set(anno.id, originalElement);
      },
      update(anno) {
        calls.update += 1;
        assert.equal(elements.get(anno.id), originalElement);
      },
      remove() {
        calls.remove += 1;
      },
      sync() {},
    };
    const viewer = {};
    const engine = createAnnotationEngine({
      viewer,
      renderer,
      placeSearch: createStandalonePlaceSearch({
        resolveApiKey: () => 'unit-test-key',
      }),
    });
    const upgraded = new Promise((resolve) => engine.onOutlineEvent(resolve));

    const result = await engine.annotate([
      {
        type: 'area',
        target: 'FB-3 Engine Texas Fixture',
        label: 'Texas',
        footprint: true,
      },
    ]);
    await upgraded;

    assert.equal(result.drawn, 1);
    assert.deepEqual(calls, { add: 1, update: 1, remove: 0 });
    assert.equal(
      elements.get(result.ids[0]),
      originalElement,
      'rendered element identity survives',
    );
    assert.deepEqual(engine.list()[0].anchor, {
      lon: -100.8,
      lat: 29.4,
      height: 0,
    });
    assert.equal(
      engine.list()[0].ring.length,
      5,
      'the existing data-level centroid/ring snap remains',
    );
  },
);

// ── Renderer-throw rollback: no phantom mark, no permanent governor hold ──────
//
// The engine holds continuous render for exactly as long as a mark is live
// (annotations.size > 0). A renderer/WebGL throw that leaves an entry in the
// map therefore leaks a hold that NOTHING releases short of an explicit clear —
// the idle governor is defeated for the rest of the session. Both the fresh and
// the duplicate-replacement paths must roll back.

function throwingRendererHarness() {
  const calls = { add: 0, remove: 0 };
  let failNextAdd = false;
  return {
    calls,
    failAddOnce() {
      failNextAdd = true;
    },
    renderer: {
      add() {
        calls.add += 1;
        if (failNextAdd) {
          failNextAdd = false;
          throw new Error('WebGL context lost');
        }
      },
      update() {},
      remove() {
        calls.remove += 1;
      },
      sync() {},
    },
  };
}

const FIXED_POINT = { lon: -97.7431, lat: 30.2672, height: 0 };

// Building installation is a renderer-owned async interval after location resolution.
function controlledBuildingRenderer() {
  const { renderer, calls } = fakeRenderer();
  const pending = [];
  const live = new Set();
  const enqueue = (anno, options = {}) =>
    new Promise((resolve, reject) => {
      let settled = false;
      const finish = (status = 'installed', error) => {
        if (settled) return;
        settled = true;
        options.signal?.removeEventListener('abort', abort);
        if (status === 'installed' && (options.isCurrent?.() ?? true))
          live.add(anno.id);
        if (error) reject(error);
        else
          resolve({
            status,
            timing: { workMs: 1, maxSliceMs: 1, lastSliceMs: 1 },
          });
      };
      const abort = () => finish('cancelled');
      options.signal?.addEventListener('abort', abort, { once: true });
      pending.push({ anno, options, finish });
    });
  renderer.add = (anno, options) => {
    calls.add += 1;
    if (anno.footprintKind === 'building' && anno.ring)
      return enqueue(anno, options);
    live.add(anno.id);
  };
  renderer.update = (anno, options) => {
    calls.update += 1;
    if (anno.footprintKind === 'building' && anno.ring)
      return enqueue(anno, options);
  };
  renderer.remove = (anno) => {
    calls.remove += 1;
    live.delete(anno.id);
    pending
      .filter((item) => item.anno === anno)
      .forEach((item) => item.finish('cancelled'));
  };
  renderer.destroy = () => pending.forEach((item) => item.finish('cancelled'));
  return { renderer, calls, pending, live };
}
const BUILDING_FP = {
  ...FIXED_POINT,
  ring: [
    [-97.744, 30.267],
    [-97.743, 30.267],
    [-97.743, 30.268],
    [-97.744, 30.267],
  ],
  footprintKind: 'building',
  buildingHeight: 20,
};

test('fresh async building batch reserves slots together and releases failed/cleared installs', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  const h = controlledBuildingRenderer();
  const engine = createAnnotationEngine({
    viewer: {},
    renderer: h.renderer,
    resolveTarget: async ({ target }) => ({
      ...BUILDING_FP,
      lon: target === 'second' ? -97.7 : BUILDING_FP.lon,
    }),
  });
  const result = engine.annotate([
    { type: 'area', target: 'first', label: 'First' },
    { type: 'area', target: 'second', label: 'Second' },
  ]);
  await flushMicrotasks();
  assert.equal(
    h.pending.length,
    2,
    'both installs enqueue without serial awaits',
  );
  assert.equal(engine.count(), 2, 'pending marks reserve the cap');
  h.pending[0].finish('failed', new Error('async WebGL failure'));
  h.pending[1].finish('timeout');
  const completed = await result;
  assert.equal(completed.drawn, 1);
  assert.equal(completed.failed, 1);
  assert.equal(engine.count(), 1);
  assert.equal(engine.list()[0].outlineUnavailable, true);
  assert.equal(engine.list()[0].ring, null);
  assert.equal(engine.list()[0].pendingOutline, false);
  engine.clear();
  assert.equal(engine.count(), 0);
  assert.ok(!getRenderGovernorDiagnostics().holds.includes('annotations'));

  const cancelled = engine.annotate([{ type: 'area', target: 'third' }]);
  await flushMicrotasks();
  const task = h.pending.at(-1);
  engine.clear();
  assert.equal(task.options.signal.aborted, true);
  task.finish();
  assert.equal((await cancelled).aborted, true);
  assert.equal(engine.count(), 0);
  assert.equal(h.live.size, 0);
});

test('outline workers retain completion ownership and clear cancels resolved-but-uninstalled geometry', async (t) => {
  installAnimationFrameStubs(t);
  const h = controlledBuildingRenderer();
  const started = [];
  const engine = createAnnotationEngine({
    viewer: {},
    renderer: h.renderer,
    resolveTarget: async ({ target }) => ({
      ...FIXED_POINT,
      lon: -97 + Number(target),
      resolveOutline: async () => {
        started.push(target);
        return { ...BUILDING_FP, lon: -97 + Number(target) };
      },
    }),
  });
  const events = [];
  engine.onOutlineEvent((event) => events.push(event));
  const result = await engine.annotate(
    ['0', '1', '2'].map((target) => ({ type: 'area', target })),
  );
  assert.equal(result.drawn, 3);
  await flushMicrotasks();
  assert.equal(h.pending.length, 2);
  assert.deepEqual(started, ['0', '1']);
  assert.equal(events.length, 0, 'resolver finish is not installation finish');
  assert.ok(engine.list().every((anno) => anno.pendingOutline));
  h.pending[0].finish();
  await flushMicrotasks();
  assert.equal(events.length, 1);
  assert.equal(events[0].status, 'resolved');
  assert.deepEqual(started, ['0', '1', '2']);
  engine.clear();
  await flushMicrotasks();
  h.pending.forEach((task) => {
    assert.equal(task.options.signal.aborted, true);
    task.finish();
  });
  await flushMicrotasks();
  assert.equal(events.length, 1, 'no late outcome on cleared marks');
  assert.equal(engine.count(), 0);
  assert.equal(h.live.size, 0);
});

test('building recaption timeout retains old route and a newer replacement owns the swap', async (t) => {
  installAnimationFrameStubs(t);
  const h = controlledBuildingRenderer();
  const engine = createAnnotationEngine({
    viewer: {},
    renderer: h.renderer,
    resolveTarget: async () => ({ ...BUILDING_FP }),
  });
  const initial = engine.annotate([
    { type: 'area', target: 'Capitol', label: 'Old' },
  ]);
  await flushMicrotasks();
  h.pending[0].finish();
  await initial;
  const old = engine.list()[0];
  const refresh = (label) =>
    engine.annotate([{ type: 'area', target: 'Capitol', label }]);
  const timed = refresh('Timed');
  await flushMicrotasks();
  assert.equal(engine.list()[0], old);
  assert.ok(h.live.has(old.id));
  h.pending.at(-1).finish('timeout');
  assert.equal((await timed).failed, 1);
  assert.equal(engine.list()[0], old);
  assert.equal(old.label, 'Old');
  assert.ok(h.live.has(old.id));

  const losing = refresh('Losing');
  await flushMicrotasks();
  const loser = h.pending.at(-1);
  const winning = refresh('Winning');
  await flushMicrotasks();
  const winner = h.pending.at(-1);
  assert.notEqual(loser.anno, winner.anno);
  assert.equal(loser.options.isCurrent(), false);
  winner.finish();
  loser.finish();
  assert.equal((await losing).failed, 1);
  assert.equal((await winning).drawn, 1);
  assert.equal(engine.list()[0].label, 'Winning');
  assert.equal(h.live.size, 1);
  assert.ok(!h.live.has(old.id));

  const late = refresh('After clear');
  await flushMicrotasks();
  const lateTask = h.pending.at(-1);
  engine.clear();
  lateTask.finish();
  assert.equal((await late).aborted, true);
  assert.equal(engine.count(), 0);
  assert.equal(h.live.size, 0);
});

test('replacement cleanup failure still removes the old route and retains failed cleanup ownership', async (t) => {
  installAnimationFrameStubs(t);
  const h = controlledBuildingRenderer();
  const engine = createAnnotationEngine({
    viewer: {},
    renderer: h.renderer,
    resolveTarget: async () => ({ ...BUILDING_FP }),
  });
  const initial = engine.annotate([
    { type: 'area', target: 'Capitol', label: 'Old' },
  ]);
  await flushMicrotasks();
  h.pending[0].finish();
  await initial;
  const old = engine.list()[0];
  const refresh = engine.annotate([
    { type: 'area', target: 'Capitol', label: 'New' },
  ]);
  await flushMicrotasks();
  const replacementTask = h.pending.at(-1);
  const replacement = replacementTask.anno;
  const originalRemove = h.renderer.remove;
  const removals = [];
  let fail = true;
  h.renderer.remove = (anno) => {
    removals.push(anno);
    if (anno === replacement && fail)
      throw new Error('replacement cleanup failed');
    originalRemove(anno);
  };
  assert.throws(() => engine.clear(), /replacement cleanup failed/);
  assert.ok(
    removals.includes(old),
    'old removal is attempted even when replacement removal throws',
  );
  assert.equal(
    replacementTask.options.isCurrent(),
    false,
    'cleanup failure cannot retain install authority',
  );
  assert.equal(engine.list()[0], old, 'failed cleanup remains reachable');
  await flushMicrotasks();
  fail = false;
  const attempts = removals.filter((anno) => anno === replacement).length;
  engine.clear();
  assert.ok(
    removals.filter((anno) => anno === replacement).length > attempts,
    'the failed replacement route is retried on the next clear',
  );
  await refresh;
  assert.equal(engine.count(), 0);
  assert.equal(h.live.size, 0);
  replacementTask.finish();
  await flushMicrotasks();
  assert.equal(h.live.size, 0, 'a revoked install cannot commit after cleanup');
});

test('identical refresh revokes an older building replacement even if cancellation cleanup fails', async (t) => {
  installAnimationFrameStubs(t);
  const h = controlledBuildingRenderer();
  const engine = createAnnotationEngine({
    viewer: {},
    renderer: h.renderer,
    resolveTarget: async () => ({ ...BUILDING_FP }),
  });
  const initial = engine.annotate([
    { type: 'area', target: 'Capitol', label: 'Old' },
  ]);
  await flushMicrotasks();
  h.pending[0].finish();
  await initial;
  const old = engine.list()[0];
  const pending = engine.annotate([
    { type: 'area', target: 'Capitol', label: 'New' },
  ]);
  await flushMicrotasks();
  const task = h.pending.at(-1);
  const remove = h.renderer.remove;
  let fail = true;
  h.renderer.remove = (anno) => {
    if (anno === task.anno && fail) throw new Error('cancel cleanup failed');
    remove(anno);
  };
  const identical = await engine.annotate([
    { type: 'area', target: 'Capitol', label: 'Old' },
  ]);
  assert.equal(identical.results[0].id, old.id);
  assert.equal(identical.results[0].cleanupPending, true);
  assert.equal(
    task.options.isCurrent(),
    false,
    'newest identical ask revokes install authority immediately',
  );
  task.finish();
  assert.equal((await pending).failed, 1);
  assert.equal(engine.list()[0], old);
  assert.equal(old.label, 'Old');
  fail = false;
  engine.clear();
  assert.equal(engine.count(), 0);
});

test('successful replacement survives failed old-route retirement and keeps cleanup addressable', async (t) => {
  installAnimationFrameStubs(t);
  const h = controlledBuildingRenderer();
  const engine = createAnnotationEngine({
    viewer: {},
    renderer: h.renderer,
    resolveTarget: async () => ({ ...BUILDING_FP }),
  });
  const initial = engine.annotate([
    { type: 'area', target: 'Capitol', label: 'Old' },
  ]);
  await flushMicrotasks();
  h.pending[0].finish();
  await initial;
  const old = engine.list()[0];
  const remove = h.renderer.remove;
  const removals = [];
  let fail = true;
  h.renderer.remove = (anno) => {
    removals.push(anno);
    if (anno === old && fail) throw new Error('retirement failed');
    remove(anno);
  };
  const refresh = engine.annotate([
    { type: 'area', target: 'Capitol', label: 'New' },
  ]);
  await flushMicrotasks();
  h.pending.at(-1).finish();
  const completed = await refresh;
  const current = engine.list()[0];
  assert.equal(completed.drawn, 1);
  assert.equal(completed.results[0].cleanupPending, true);
  assert.equal(current.label, 'New');
  assert.ok(
    h.live.has(current.id),
    'valid installed replacement is not rolled back by old teardown failure',
  );
  assert.equal(
    h.pending.filter((task) => task.options.isCurrent()).length,
    0,
    'no install is left pending',
  );
  fail = false;
  const attempts = removals.filter((anno) => anno === old).length;
  engine.clear();
  assert.ok(
    removals.filter((anno) => anno === old).length > attempts,
    'the old route that failed to retire is retried on clear',
  );
  assert.equal(engine.count(), 0);
  assert.equal(h.live.size, 0);
});

test('pending fresh predecessor failure cannot erase a newer building intent', async (t) => {
  installAnimationFrameStubs(t);
  const frames = [];
  globalThis.requestAnimationFrame = (callback) => {
    frames.push(callback);
    return frames.length;
  };
  const h = controlledBuildingRenderer();
  const engine = createAnnotationEngine({
    viewer: {},
    renderer: h.renderer,
    resolveTarget: async () => ({ ...BUILDING_FP }),
  });
  const first = engine.annotate([
    { type: 'area', target: 'Capitol', label: 'First' },
  ]);
  await flushMicrotasks();
  const predecessor = h.pending[0];
  assert.ok(
    frames.length > 0,
    'fresh pending point starts its existing fade tick before batch settlement',
  );
  const remove = h.renderer.remove;
  h.renderer.remove = (anno) => {
    if (anno !== predecessor.anno) remove(anno);
  };
  const second = engine.annotate([
    { type: 'area', target: 'Capitol', label: 'Second' },
  ]);
  await flushMicrotasks();
  const successor = h.pending.at(-1);
  assert.notEqual(successor.anno, predecessor.anno);
  predecessor.finish('failed', new Error('late old install failure'));
  await flushMicrotasks();
  assert.equal(engine.list()[0], successor.anno);
  assert.equal(successor.options.isCurrent(), true);
  successor.finish();
  assert.equal((await first).failed, 1);
  assert.equal((await second).drawn, 1);
  assert.equal(engine.list()[0].label, 'Second');
  engine.clear();
});

test('duplicate pending building results reflect final failure rather than a dead id', async (t) => {
  installAnimationFrameStubs(t);
  const h = controlledBuildingRenderer();
  const engine = createAnnotationEngine({
    viewer: {},
    renderer: h.renderer,
    resolveTarget: async () => ({ ...BUILDING_FP }),
  });
  const spec = { type: 'area', target: 'Capitol', label: 'Same' };
  const batch = engine.annotate([spec, spec]);
  await flushMicrotasks();
  assert.equal(h.pending.length, 1);
  h.pending[0].finish('failed', new Error('failed shared install'));
  const result = await batch;
  assert.equal(result.drawn, 0);
  assert.equal(result.failed, 2);
  assert.deepEqual(result.ids, []);
  assert.equal(engine.count(), 0);
});

test('separate duplicate callers observe the original building install outcome', async (t) => {
  installAnimationFrameStubs(t);
  for (const outcome of ['installed', 'failed', 'timeout', 'clear']) {
    const h = controlledBuildingRenderer();
    const engine = createAnnotationEngine({
      viewer: {},
      renderer: h.renderer,
      resolveTarget: async () => ({ ...BUILDING_FP }),
    });
    const spec = { type: 'area', target: 'Capitol', label: 'Same' };
    const first = engine.annotate([spec]);
    await flushMicrotasks();
    let reported = false;
    const second = engine.annotate([spec]).then((result) => {
      reported = true;
      return result;
    });
    await flushMicrotasks();
    assert.equal(h.pending.length, 1);
    assert.equal(
      reported,
      false,
      'the observer cannot report before owner settlement',
    );
    assert.equal(h.pending[0].options.signal.aborted, false);
    assert.equal(h.pending[0].options.isCurrent(), true);
    if (outcome === 'clear') engine.clear();
    else
      h.pending[0].finish(
        outcome,
        outcome === 'failed' ? new Error('owner install failed') : undefined,
      );
    const results = await Promise.all([first, second]);
    if (outcome === 'failed' || outcome === 'clear') {
      for (const result of results) {
        assert.equal(result.drawn, 0);
        assert.deepEqual(result.ids, []);
      }
      assert.equal(engine.count(), 0);
    } else {
      assert.equal(results[0].drawn, 1);
      assert.equal(results[1].drawn, 1);
      assert.deepEqual(results[1].ids, results[0].ids);
      assert.equal(results[1].results[0].duplicate, true);
      if (outcome === 'timeout') {
        for (const result of results)
          assert.equal(result.results[0].outlineUnavailable, true);
        assert.equal(engine.list()[0].ring, null);
      }
    }
    engine.clear();
  }
});

test('a duplicate joins the physical deferred install but not another outline lookup', async (t) => {
  installAnimationFrameStubs(t);
  const h = controlledBuildingRenderer();
  let lookups = 0;
  const engine = createAnnotationEngine({
    viewer: {},
    renderer: h.renderer,
    resolveTarget: async () => ({
      ...FIXED_POINT,
      resolveOutline: async () => {
        lookups++;
        return { ...BUILDING_FP };
      },
    }),
  });
  const spec = { type: 'area', target: 'Capitol', label: 'Same' };
  const initial = await engine.annotate([spec]);
  await flushMicrotasks();
  assert.equal(initial.drawn, 1, 'the progressive point already exists');
  assert.equal(h.pending.length, 1);
  let reported = false;
  const duplicate = engine.annotate([spec]).then((result) => {
    reported = true;
    return result;
  });
  await flushMicrotasks();
  assert.equal(reported, false);
  assert.equal(h.pending.length, 1);
  assert.equal(lookups, 1);
  h.pending[0].finish('failed', new Error('deferred owner install failed'));
  const result = await duplicate;
  assert.equal(result.drawn, 1, 'the owner restored an honest point');
  assert.deepEqual(result.ids, initial.ids);
  assert.equal(result.results[0].outlineUnavailable, true);
  assert.equal(engine.list()[0].ring, null);
  assert.equal(lookups, 1);
  assert.equal(h.pending.length, 1);
  engine.clear();
});

test('duplicate-replacement: a renderer throw leaves no phantom mark and no leaked hold', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());

  const { renderer, failAddOnce } = throwingRendererHarness();
  const engine = createAnnotationEngine({
    viewer: {},
    renderer,
    resolveTarget: async () => ({ ...FIXED_POINT }),
  });

  const first = await engine.annotate([
    { type: 'point', target: 'Texas Capitol', label: 'Capitol' },
  ]);
  assert.equal(first.drawn, 1);
  assert.equal(engine.list().length, 1);
  assert.equal(engine.hasVisibleMarks(), true);
  assert.ok(
    !getRenderGovernorDiagnostics().holds.includes('annotations'),
    'a static point mark must not hold continuous render',
  );

  // Same place, same caption, NEW colour → the duplicate-REPLACEMENT branch,
  // which deletes the dup and inserts the replacement before touching the
  // renderer. (A bare point dedupes on LABEL — two different captions at one
  // spot are deliberately two marks — so a recolour is the way into this
  // branch for a point; see findDuplicate.)
  failAddOnce();
  const second = await engine.annotate([
    {
      type: 'point',
      target: 'Texas Capitol',
      label: 'Capitol',
      color: 'amber',
    },
  ]);

  assert.equal(
    second.drawn,
    0,
    'the failed swap is reported as a failure, not a draw',
  );
  assert.equal(second.failed, 1);
  assert.equal(
    engine.list().length,
    0,
    'no phantom annotation survives the failed swap',
  );
  assert.equal(engine.hasVisibleMarks(), false);
  assert.ok(
    !getRenderGovernorDiagnostics().holds.includes('annotations'),
    'the annotations hold must stay clear — a leak defeats the idle governor permanently',
  );
});

test('fresh path: a renderer throw is rolled back the same way', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());

  const { renderer, failAddOnce } = throwingRendererHarness();
  const engine = createAnnotationEngine({
    viewer: {},
    renderer,
    resolveTarget: async () => ({ ...FIXED_POINT }),
  });

  failAddOnce();
  const result = await engine.annotate([
    { type: 'point', target: 'Texas Capitol', label: 'Capitol' },
  ]);

  assert.equal(result.drawn, 0);
  assert.equal(
    engine.list().length,
    0,
    'no phantom annotation from a failed first add',
  );
  assert.ok(
    !getRenderGovernorDiagnostics().holds.includes('annotations'),
    'a never-rendered mark must not hold continuous render',
  );
});

// ── Rollback must also unwind PARTIAL renderer state (review round 2) ──────────
//
// The harness above throws on the FIRST statement of add(), so a rollback that
// only deletes the engine's map entry looked complete. The real renderers build
// a mark in stages — the hybrid adds world geometry before it records the route;
// the screen renderer inserts its SVG group before its last projection pass — so
// a throw part-way leaves live content the map rollback cannot reach. The next
// annotate of the same geometry then stacks a fresh mark over that orphan.

/** A renderer that puts the mark on the board BEFORE the step that fails. */
function partialStateRendererHarness() {
  const live = new Map(); // stands in for world entities / SVG groups
  let failNextAdd = false;
  return {
    live,
    failAddOnce() {
      failNextAdd = true;
    },
    renderer: {
      add(anno) {
        live.set(anno.id, anno); // partial renderer state exists NOW
        if (failNextAdd) {
          failNextAdd = false;
          throw new Error('WebGL context lost');
        }
      },
      update() {},
      remove(anno) {
        live.delete(anno.id);
      },
      sync() {},
    },
  };
}

test('fresh path: a throw AFTER partial renderer state leaves nothing on the board', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());

  const { renderer, failAddOnce, live } = partialStateRendererHarness();
  const engine = createAnnotationEngine({
    viewer: {},
    renderer,
    resolveTarget: async () => ({ ...FIXED_POINT }),
  });

  failAddOnce();
  const failed = await engine.annotate([
    { type: 'point', target: 'Texas Capitol', label: 'Capitol' },
  ]);
  assert.equal(failed.drawn, 0);
  assert.equal(engine.list().length, 0, 'no phantom annotation');
  assert.equal(
    live.size,
    0,
    'the rollback must release what the renderer had already created',
  );
  assert.ok(
    !getRenderGovernorDiagnostics().holds.includes('annotations'),
    'a never-rendered mark must not hold continuous render',
  );

  // The real cost of an orphan: re-annotating the same place stacks a second
  // mark on top of the one nothing owns.
  const retry = await engine.annotate([
    { type: 'point', target: 'Texas Capitol', label: 'Capitol' },
  ]);
  assert.equal(retry.drawn, 1);
  assert.equal(
    live.size,
    1,
    'a re-annotate must draw ONE mark, not stack over an orphan',
  );
});

test('duplicate-replacement: a throw AFTER partial renderer state leaves nothing on the board', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());

  const { renderer, failAddOnce, live } = partialStateRendererHarness();
  const engine = createAnnotationEngine({
    viewer: {},
    renderer,
    resolveTarget: async () => ({ ...FIXED_POINT }),
  });

  const first = await engine.annotate([
    { type: 'point', target: 'Texas Capitol', label: 'Capitol' },
  ]);
  assert.equal(first.drawn, 1);
  assert.equal(live.size, 1);

  // Recolour → the duplicate-REPLACEMENT swap: remove(dup) lands, add(anno)
  // creates its state and then throws.
  failAddOnce();
  const swap = await engine.annotate([
    {
      type: 'point',
      target: 'Texas Capitol',
      label: 'Capitol',
      color: 'amber',
    },
  ]);
  assert.equal(swap.drawn, 0);
  assert.equal(
    engine.list().length,
    0,
    'no phantom annotation survives the failed swap',
  );
  assert.equal(live.size, 0, 'and no half-swapped mark survives on the board');
  assert.ok(
    !getRenderGovernorDiagnostics().holds.includes('annotations'),
    'the annotations hold must be released',
  );

  const retry = await engine.annotate([
    {
      type: 'point',
      target: 'Texas Capitol',
      label: 'Capitol',
      color: 'amber',
    },
  ]);
  assert.equal(retry.drawn, 1);
  assert.equal(
    live.size,
    1,
    'the recoloured mark redraws once, with no orphan underneath',
  );
});

test('destroy releases the renderer and prevents subsequent annotation work', async (t) => {
  installAnimationFrameStubs(t);
  const { renderer, calls } = fakeRenderer();
  let destroyed = 0;
  renderer.destroy = () => {
    destroyed++;
  };
  const engine = createAnnotationEngine({ viewer: {}, renderer });
  const drawn = await engine.annotate([
    { type: 'pin', longitude: -97.74, latitude: 30.27 },
  ]);
  assert.equal(drawn.drawn, 1);
  engine.destroy();
  const additions = calls.add;
  const result = await engine.annotate([
    { type: 'pin', target: 'Must not resolve' },
  ]);
  assert.equal(result.error, 'destroyed');
  assert.equal(calls.add, additions);
  assert.equal(engine.count(), 0);
  engine.destroy();
  assert.equal(destroyed, 1);
  assert.ok(!getRenderGovernorDiagnostics().holds.includes('annotations'));
});

test('a late annotation resolver cannot redraw after destruction', async (t) => {
  installAnimationFrameStubs(t);
  const { renderer, calls } = fakeRenderer();
  renderer.destroy = () => {};
  let release;
  let signal;
  const engine = createAnnotationEngine({
    viewer: {},
    renderer,
    resolveTarget: (options) => {
      signal = options.signal;
      return new Promise((resolve) => {
        release = resolve;
      });
    },
  });
  const pending = engine.annotate([{ type: 'pin', target: 'Pending place' }]);
  engine.destroy();
  assert.equal(signal.aborted, true);
  release({ lon: -97.74, lat: 30.27 });
  await pending;
  assert.equal(calls.add, 0);
  assert.equal(engine.count(), 0);
});

test('caller cancellation prevents a late annotation and camera mutation', async (t) => {
  installAnimationFrameStubs(t);
  const { renderer, calls } = fakeRenderer();
  let release;
  let resolverSignal;
  let flights = 0;
  const engine = createAnnotationEngine({
    viewer: {
      camera: {
        flyToBoundingSphere() {
          flights += 1;
        },
      },
    },
    renderer,
    resolveTarget: ({ signal }) => {
      resolverSignal = signal;
      return new Promise((resolve) => {
        release = resolve;
      });
    },
  });
  const controller = new AbortController();
  const pending = engine.annotate([{ type: 'pin', target: 'Pending place' }], {
    flyTo: true,
    signal: controller.signal,
    isCurrent: () => !controller.signal.aborted,
  });
  controller.abort();
  assert.equal(resolverSignal.aborted, true);
  release({ lon: -97.74, lat: 30.27, label: 'Pending place' });
  const result = await pending;
  assert.equal(result.aborted, true);
  assert.equal(calls.add, 0);
  assert.equal(flights, 0);
  assert.equal(engine.count(), 0);
});

test('only an explicit navigation request permits resolving distant annotation targets', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  const { renderer } = throwingRendererHarness();
  renderer.destroy = () => {};
  const received = [];
  const engine = createAnnotationEngine({
    viewer: {},
    renderer,
    resolveTarget: async (options) => {
      received.push(options);
      return null;
    },
  });
  await engine.annotate([{ type: 'point', target: 'Remote landmark' }]);
  await engine.annotate([{ type: 'point', target: 'Remote landmark' }], {
    flyTo: true,
  });
  assert.deepEqual(
    received.map((options) => options.allowDistant),
    [false, true],
  );
  engine.destroy();
});

// A resolver that refuses far matches near the view, reporting them as the
// real one does, and resolves them when asked with allowDistant.
function farPlacesResolver(places, received) {
  return async ({ target, allowDistant, onFarMatch }) => {
    received.push([target, allowDistant]);
    const place = places[target];
    if (!place) return null;
    if (allowDistant) return { ...place.at, source: 'geocode' };
    onFarMatch?.({ name: place.name, distanceKm: place.distanceKm });
    return null;
  };
}

const CAPITOL = {
  'the Capitol': {
    at: { lon: -77.009, lat: 38.8899, height: 0 },
    name: 'United States Capitol, Washington, DC, United States',
    distanceKm: 2101,
  },
};

test('"mark the Capitol" over Austin reports the far match without placing it', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  const { renderer } = throwingRendererHarness();
  renderer.destroy = () => {};
  const received = [];
  const engine = createAnnotationEngine({
    viewer: {},
    renderer,
    resolveTarget: farPlacesResolver(CAPITOL, received),
  });
  const result = await engine.annotate([
    { type: 'pin', target: 'the Capitol' },
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.drawn, 0);
  assert.equal(engine.count(), 0);
  assert.deepEqual(received, [['the Capitol', false]]);
  assert.deepEqual(result.results[0].farMatches, [
    {
      target: 'the Capitol',
      name: 'United States Capitol, Washington, DC, United States',
      distanceKm: 2101,
    },
  ]);

  received.length = 0;
  const placed = await engine.annotate(
    [{ type: 'pin', target: 'the Capitol' }],
    {
      flyTo: true,
    },
  );
  assert.equal(placed.drawn, 1);
  assert.equal(placed.results[0].farMatches, undefined);
  assert.deepEqual(received, [['the Capitol', true]]);
  engine.destroy();
});

test('an arrow between two far named places reports both, and asked with flyTo places both ends', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  const { renderer } = throwingRendererHarness();
  renderer.destroy = () => {};
  const received = [];
  const engine = createAnnotationEngine({
    viewer: {},
    renderer,
    resolveTarget: farPlacesResolver(
      {
        'Eiffel Tower': {
          at: { lon: 2.2945, lat: 48.8584, height: 0 },
          name: 'Eiffel Tower, Paris, France',
          distanceKm: 8170,
        },
        'Louvre Museum': {
          at: { lon: 2.3376, lat: 48.8606, height: 0 },
          name: 'Louvre Museum, Paris, France',
          distanceKm: 8172,
        },
      },
      received,
    ),
  });
  const arrow = {
    type: 'arrow',
    target: 'Eiffel Tower',
    toTarget: 'Louvre Museum',
    label: 'Distance',
  };
  const refused = await engine.annotate([arrow]);
  assert.equal(refused.drawn, 0);
  assert.deepEqual(
    refused.results[0].farMatches.map((match) => match.target),
    ['Eiffel Tower', 'Louvre Museum'],
  );

  received.length = 0;
  const result = await engine.annotate([arrow], { flyTo: true });
  assert.equal(result.ok, true);
  assert.equal(result.drawn, 1);
  const [drawn] = result.results;
  assert.ok(
    drawn.distanceM > 3000 && drawn.distanceM < 3400,
    `measured ${drawn.distanceM} m`,
  );
  assert.match(drawn.label, /^Distance — 3\.\d km$/);
  assert.deepEqual(received, [
    ['Eiffel Tower', true],
    ['Louvre Museum', true],
  ]);
  engine.destroy();
});

test('a far match never joins marks that resolved near the view', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  const { renderer } = throwingRendererHarness();
  renderer.destroy = () => {};
  const received = [];
  const far = farPlacesResolver(CAPITOL, received);
  const engine = createAnnotationEngine({
    viewer: {},
    renderer,
    resolveTarget: async (options) =>
      options.target === 'Zilker Park'
        ? (received.push([options.target, options.allowDistant]),
          { ...FIXED_POINT, source: 'geocode' })
        : far(options),
  });
  const result = await engine.annotate([
    { type: 'pin', target: 'Zilker Park' },
    { type: 'pin', target: 'the Capitol' },
  ]);
  assert.equal(result.drawn, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.results[1].farMatches[0].distanceKm, 2101);
  assert.deepEqual(received, [
    ['Zilker Park', false],
    ['the Capitol', false],
  ]);
  engine.destroy();
});

test('recaption keeps borrowed geometry rather than its new anchor', async (t) => {
  installAnimationFrameStubs(t);
  const { renderer } = fakeRenderer();
  let first = true;
  const ring = [
    [-99, 31],
    [-98.99, 31],
    [-98.99, 31.01],
    [-99, 31],
  ];
  const engine = createAnnotationEngine({
    viewer: {},
    renderer,
    resolveTarget: async () => {
      if (first) {
        first = false;
        return { ...FIXED_POINT, ring, footprintKind: 'area' };
      }
      return {
        ...FIXED_POINT,
        source: 'osm-local',
        resolveOutline: async () => null,
      };
    },
  });
  await engine.annotate([{ type: 'area', target: 'Library', label: 'Old' }]);
  await engine.annotate([{ type: 'area', target: 'Library', label: 'New' }]);
  await flushMicrotasks();
  assert.equal(engine.list()[0].ring, ring);
  engine.clear();
});

// Draw's list works one hand-drawn mark at a time: hide, rename, recolour,
// frame and remove it, and hear about every change to the board.
test('hand-drawn marks: one mark can be hidden, renamed, recoloured, framed and removed', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  const { renderer, calls } = fakeRenderer();
  const flights = [];
  const engine = createAnnotationEngine({
    viewer: bindFakeCesiumCamera({
      camera: {
        heading: 0,
        flyToBoundingSphere: (sphere) => flights.push(sphere),
      },
    }),
    renderer,
  });
  let changes = 0;
  const unsubscribe = engine.onChange(() => {
    changes += 1;
  });

  const drawn = await engine.annotate(
    [
      {
        type: 'route',
        manual: true,
        path: [
          [-97.75, 30.26],
          [-97.73, 30.27],
        ],
        label: '',
      },
      {
        type: 'pin',
        manual: true,
        latitude: 30.27,
        longitude: -97.74,
        label: 'Camp',
        color: 'amber',
      },
    ],
    { persist: true },
  );
  assert.equal(drawn.drawn, 2);
  assert.equal(changes, 1, 'one annotate, one change');
  const [line, pin] = engine.list();
  assert.equal(line.manual, true);
  assert.equal(line.name, null);
  assert.match(
    line.label,
    /km|m$/,
    'an unnamed line is labelled by its length',
  );
  assert.equal(pin.name, 'Camp');

  assert.equal(engine.setHidden(pin.id, true), true);
  assert.equal(pin.hidden, true);
  assert.equal(changes, 2);

  const addsBefore = calls.add;
  assert.equal(
    engine.restyle(line.id, { name: 'Ridge walk', color: 'green' }),
    true,
  );
  assert.equal(line.name, 'Ridge walk');
  assert.match(line.label, /^Ridge walk — /, 'a renamed line keeps its length');
  assert.equal(line.color, 'green');
  assert.equal(calls.add, addsBefore + 1, 'the new look is drawn again');
  assert.equal(engine.restyle(line.id, { color: 'not-a-colour' }), true);
  assert.equal(line.color, 'green', 'an unknown colour is ignored');

  assert.equal(engine.frame(line.id), true);
  assert.equal(flights.length, 1);
  assert.equal(engine.frame('anno-missing'), false);

  assert.equal(engine.remove(pin.id), true);
  assert.deepEqual(
    engine.list().map(({ id }) => id),
    [line.id],
  );
  assert.equal(engine.remove(pin.id), false);

  engine.clear();
  assert.equal(engine.list().length, 0);
  const seen = changes;
  unsubscribe();
  await engine.annotate(
    [{ type: 'pin', manual: true, latitude: 1, longitude: 1 }],
    { persist: true },
  );
  assert.equal(changes, seen, 'an unsubscribed listener hears nothing');
});

test('a hand-drawn area keeps how it was drawn; other marks have none', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  const { renderer } = fakeRenderer();
  const engine = createAnnotationEngine({ viewer: {}, renderer });
  const ring = [
    [-97.75, 30.26],
    [-97.73, 30.26],
    [-97.73, 30.27],
    [-97.75, 30.26],
  ];
  await engine.annotate(
    [
      { type: 'area', manual: true, ring, drawnAs: 'rect' },
      { type: 'area', manual: true, ring, drawnAs: 'free', label: 'B' },
      { type: 'area', manual: true, ring, drawnAs: 'bogus', label: 'C' },
      { type: 'route', manual: true, path: ring.slice(0, 2), drawnAs: 'rect' },
    ],
    { persist: true },
  );
  assert.deepEqual(
    engine.list().map((mark) => mark.drawnAs),
    ['rect', 'free', null, null],
  );
});

test('a short drawn line is labelled in whole metres, never 0 m', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  const { renderer } = fakeRenderer();
  const engine = createAnnotationEngine({ viewer: {}, renderer });
  // 0.00003° of latitude: about 3.3 m.
  await engine.annotate(
    [
      {
        type: 'route',
        manual: true,
        path: [
          [-97.75, 30.26],
          [-97.75, 30.26003],
        ],
        label: '',
      },
    ],
    { persist: true },
  );
  assert.equal(engine.list()[0].label, '3 m');
});

// A finished hand-drawn area keeps its size on the map, as a line keeps its
// length: the size is measured once, from the ring as drawn, and a rename
// puts it back after the new name.
test('hand-drawn areas: the size stays on the label, named or not', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  const { renderer } = fakeRenderer();
  const engine = createAnnotationEngine({ viewer: {}, renderer });
  // 0.005° square at 30° N: about 482 m × 557 m.
  const square = [
    [-97.75, 30.26],
    [-97.745, 30.26],
    [-97.745, 30.265],
    [-97.75, 30.265],
    [-97.75, 30.26],
  ];
  const result = await engine.annotate(
    [{ type: 'area', manual: true, ring: square, label: '' }],
    { persist: true },
  );
  assert.equal(result.drawn, 1);
  const [area] = engine.list();
  assert.equal(area.name, null);
  assert.ok(
    area.areaM2 > 266_000 && area.areaM2 < 270_000,
    `measured ${area.areaM2} m²`,
  );
  assert.ok(
    area.perimeterM > 2070 && area.perimeterM < 2090,
    `measured ${area.perimeterM} m`,
  );
  assert.equal(
    area.label,
    '26.8 ha',
    'an unnamed area is labelled by its size',
  );

  assert.equal(engine.restyle(area.id, { name: 'Depot' }), true);
  assert.equal(area.label, 'Depot — 26.8 ha', 'a named area keeps its size');
  assert.equal(engine.restyle(area.id, { name: '' }), true);
  assert.equal(area.label, '26.8 ha', 'clearing the name leaves the size');

  // Drawn shapes take no picks; a click finds them by where it lands.
  assert.equal(engine.drawnMarkAt({ lon: -97.7475, lat: 30.2625 }, 0), area.id);
  assert.equal(engine.drawnMarkAt({ lon: -97.7, lat: 30.2625 }, 50), null);
  engine.clear();
  assert.equal(engine.drawnMarkAt({ lon: -97.7475, lat: 30.2625 }, 0), null);
});

test('an area that asks not to be measured carries no size', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  const { renderer } = fakeRenderer();
  const engine = createAnnotationEngine({ viewer: {}, renderer });
  const square = [
    [-97.75, 30.26],
    [-97.745, 30.26],
    [-97.745, 30.265],
    [-97.75, 30.265],
    [-97.75, 30.26],
  ];
  await engine.annotate(
    [{ type: 'area', manual: true, ring: square, label: '', measure: false }],
    { persist: true },
  );
  const [area] = engine.list();
  assert.equal(area.label, null, 'no label at all');
  assert.equal(area.areaM2, undefined);
});

test('a line can ask to be dashed and to carry no length', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  const { renderer } = fakeRenderer();
  const added = [];
  renderer.add = (anno) => added.push(anno);
  const engine = createAnnotationEngine({ viewer: {}, renderer });
  const path = [
    [-97.75, 30.26],
    [-97.7, 30.3],
  ];
  await engine.annotate(
    [
      {
        type: 'route',
        manual: true,
        path,
        label: '',
        dashed: true,
        measure: false,
      },
      { type: 'route', manual: true, path, label: '' },
    ],
    { persist: true },
  );
  assert.deepEqual(
    added.map((anno) => anno.dashed === true),
    [true, false],
  );
  const [dashed, plain] = added;
  assert.equal(dashed.label || null, null, 'no length on it');
  assert.match(plain.label, /km|m$/, 'a plain line keeps its length');
  // Draw lists the line, and a rename keeps it bare.
  engine.restyle(dashed.id, { name: 'Renamed' });
  assert.equal(added.at(-1).label, 'Renamed', 'no length comes back on rename');
  engine.restyle(plain.id, { name: 'Plain' });
  assert.match(added.at(-1).label, /^Plain — /, 'a plain line keeps its length on rename');
});

// A voice area handle (a state, a country) is listed under Draw too, but its
// outline came from a boundary, often in several parts with holes: no size is
// put on it from the main ring alone.
test('voice area handles get no size on their label', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  const { renderer } = fakeRenderer();
  const engine = createAnnotationEngine({ viewer: {}, renderer });
  const outer = [
    [10, 50],
    [11, 50],
    [11, 51],
    [10, 51],
    [10, 50],
  ];
  await engine.annotate(
    [
      {
        type: 'area',
        manual: true,
        origin: 'area',
        polygons: [[outer]],
        label: 'Region',
      },
    ],
    { persist: true },
  );
  const [area] = engine.list();
  assert.equal(area.origin, 'area');
  assert.equal(area.label, 'Region');
  assert.equal(area.areaM2 ?? null, null);
  engine.restyle(area.id, { name: 'Renamed' });
  assert.equal(area.label, 'Renamed');
  engine.clear();
});

// The list trusts these calls to change the globe, not just the list: each
// is checked by its effect (renderer calls, alpha, camera, notifications).
test('hand-drawn marks: remove, hide, clear, expiry and framing have their effect', async (t) => {
  const frames = [];
  const originalRequestAnimationFrame = globalThis.requestAnimationFrame;
  const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (callback) => frames.push(callback);
  globalThis.cancelAnimationFrame = () => {};
  let now = 1_000_000;
  t.mock.method(performance, 'now', () => now);
  _resetRenderGovernorForTest();
  t.after(() => {
    globalThis.requestAnimationFrame = originalRequestAnimationFrame;
    globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
    _resetRenderGovernorForTest();
  });
  const runFrames = () => {
    for (let i = 0; i < 5 && frames.length; i += 1) frames.shift()();
  };
  const { renderer, calls } = fakeRenderer();
  const flights = [];
  const engine = createAnnotationEngine({
    viewer: bindFakeCesiumCamera({
      camera: {
        heading: 0,
        flyToBoundingSphere: (sphere) => flights.push(sphere),
      },
    }),
    renderer,
  });
  let changes = 0;
  engine.onChange(() => {
    changes += 1;
  });

  await engine.annotate(
    [
      {
        type: 'pin',
        manual: true,
        latitude: 30.27,
        longitude: -97.74,
        label: 'Camp',
      },
      {
        type: 'pin',
        manual: true,
        latitude: 30.3,
        longitude: -97.7,
        label: 'Base',
      },
    ],
    { persist: true },
  );
  now += 1000;
  runFrames();
  const [camp, base] = engine.list();
  assert.equal(camp.alpha, 1);

  engine.setHidden(camp.id, true);
  runFrames();
  assert.equal(camp.alpha, 0, 'a hidden mark is drawn at alpha 0');
  assert.ok(engine.list().includes(camp), 'and stays on the board');
  engine.setHidden(camp.id, false);
  runFrames();
  assert.equal(camp.alpha, 1, 'showing it again is immediate, with no fade-in');

  const removes = calls.remove;
  let seen = changes;
  engine.remove(base.id);
  assert.equal(calls.remove, removes + 1, 'remove takes it off the globe');
  assert.equal(changes, seen + 1, 'and tells the list');

  seen = changes;
  engine.clear();
  assert.equal(changes, seen + 1, 'a clear tells the list');

  // A voice mark with a TTL: its expiry must reach the list too.
  await engine.annotate(
    [{ type: 'pin', latitude: 1, longitude: 1, label: 'Brief' }],
    {
      persist: false,
      ttlMs: 2000,
    },
  );
  seen = changes;
  now += 60_000;
  runFrames();
  assert.equal(engine.list().length, 0, 'the mark expired');
  assert.equal(changes, seen + 1, 'expiry tells the list');

  // A line across the antimeridian is framed there, not on the far side.
  await engine.annotate(
    [
      {
        type: 'route',
        manual: true,
        path: [
          [179.9, -17],
          [-179.9, -17.1],
        ],
        label: '',
      },
    ],
    { persist: true },
  );
  const [line] = engine.list();
  engine.frame(line.id);
  const centre = Cesium.Cartographic.fromCartesian(flights.at(-1).center);
  assert.ok(
    Math.abs(Math.abs(Cesium.Math.toDegrees(centre.longitude)) - 180) < 0.5,
    `framed at ${Cesium.Math.toDegrees(centre.longitude)}°, not near 180°`,
  );
});

test('hand-drawn marks: a voice mark or a hidden mark is not taken as their duplicate', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  const { renderer } = fakeRenderer();
  const engine = createAnnotationEngine({ viewer: {}, renderer });
  await engine.annotate(
    [
      {
        type: 'pin',
        manual: true,
        latitude: 30.27,
        longitude: -97.74,
        label: 'Camp',
      },
    ],
    { persist: true },
  );
  const [drawn] = engine.list();
  // The agent marks the same spot with the same label, briefly.
  await engine.annotate(
    [{ type: 'pin', latitude: 30.27, longitude: -97.74, label: 'Camp' }],
    {
      persist: false,
    },
  );
  assert.equal(engine.list().length, 2, 'the voice mark is its own mark');
  assert.equal(drawn.ttlMs, null, 'the drawn pin keeps persisting');
  assert.equal(drawn.manual, true);

  engine.setHidden(drawn.id, true);
  const again = await engine.annotate(
    [
      {
        type: 'pin',
        manual: true,
        latitude: 30.27,
        longitude: -97.74,
        label: 'Camp',
      },
    ],
    { persist: true },
  );
  assert.equal(again.drawn, 1);
  const visible = engine.list().filter((mark) => mark.manual && !mark.hidden);
  assert.equal(
    visible.length,
    1,
    'a pin dropped on a hidden one is a new, visible pin',
  );
});

test('hand-drawn marks: only a manual mark can be restyled', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  const { renderer } = fakeRenderer();
  const engine = createAnnotationEngine({
    viewer: {},
    renderer,
    resolveTarget: async () => ({ ...FIXED_POINT }),
  });
  await engine.annotate([
    { type: 'point', target: 'Texas Capitol', label: 'Capitol' },
  ]);
  const [voiceMark] = engine.list();
  assert.equal(voiceMark.manual, false);
  assert.equal(engine.restyle(voiceMark.id, { name: 'Renamed' }), false);
  assert.equal(voiceMark.label, 'Capitol');
});

test('a drawn line that rounds up to the next unit is labelled in it, not as 1000 m or 10.0 km', async (t) => {
  installAnimationFrameStubs(t);
  const labels = [];
  const renderer = {
    add(anno) {
      labels.push(anno.label);
    },
    update() {},
    remove() {},
    sync() {},
    destroy() {},
  };
  const engine = createAnnotationEngine({ viewer: {}, renderer });
  const metresPerDegree = (6371.0088 * 1000 * Math.PI) / 180;
  for (const metres of [994, 996, 9940, 9960]) {
    await engine.annotate([
      {
        type: 'route',
        manual: true,
        path: [
          [0, 0],
          [0, metres / metresPerDegree],
        ],
      },
    ]);
  }
  assert.deepEqual(labels, ['990 m', '1.0 km', '9.9 km', '10 km']);
  engine.destroy();
});

test('a mark in the highlight colour keeps it, and an unknown colour is neutral', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  const { renderer } = fakeRenderer();
  const engine = createAnnotationEngine({ viewer: {}, renderer });
  const pin = (longitude, color) => ({ type: 'pin', latitude: 30.27, longitude, color });
  await engine.annotate([pin(-97.74, 'highlight'), pin(-97.9, 'mauve')], {
    persist: true,
  });
  assert.deepEqual(
    engine.list().map(({ color }) => color),
    ['highlight', 'primary'],
  );
});

test('hand-drawn marks: two unnamed pins close together are two pins, whatever their colours', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  const { renderer } = fakeRenderer();
  const engine = createAnnotationEngine({ viewer: {}, renderer });
  const pin = (lon, color) => ({
    type: 'pin',
    manual: true,
    latitude: 30.27,
    longitude: lon,
    label: '',
    color,
  });
  await engine.annotate([pin(-97.74, 'primary')], { persist: true });
  await engine.annotate([pin(-97.7402, 'primary')], { persist: true });
  await engine.annotate([pin(-97.7404, 'red')], { persist: true });
  assert.deepEqual(
    engine.list().map(({ color }) => color),
    ['primary', 'primary', 'red'],
    'no drawn pin is dropped or replaced by the next',
  );
});

test('hand-drawn marks: hiding a mark before its first frame takes it off at once', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  let syncs = 0;
  const renderer = {
    add() {},
    update() {},
    remove() {},
    sync() {
      syncs += 1;
    },
    destroy() {},
  };
  const engine = createAnnotationEngine({ viewer: {}, renderer });
  await engine.annotate(
    [{ type: 'pin', manual: true, latitude: 1, longitude: 1 }],
    { persist: true },
  );
  const [mark] = engine.list();
  const before = syncs;
  engine.setHidden(mark.id, true);
  assert.ok(syncs > before, 'the renderer hears about it now');
  assert.ok(
    !getRenderGovernorDiagnostics().holds.includes('annotations'),
    'and the render hold goes with the last visible mark',
  );
});

test('hand-drawn marks: static pins never hold continuous render, and board edits wake a single frame', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  let renders = 0;
  installRenderGovernor(
    framePortFor({
      requestRenderMode: true,
      requestRender: () => (renders += 1),
    }),
  );
  const { renderer } = fakeRenderer();
  const engine = createAnnotationEngine({ viewer: {}, renderer });
  await engine.annotate(
    [
      { type: 'pin', manual: true, latitude: 1, longitude: 1 },
      { type: 'pin', manual: true, latitude: 2, longitude: 2 },
    ],
    { persist: true },
  );
  const [first, second] = engine.list();
  const held = () =>
    getRenderGovernorDiagnostics().holds.includes('annotations');
  assert.equal(held(), false, 'static pins let the scene idle');
  assert.equal(engine.hasVisibleMarks(), true);
  assert.ok(renders > 0, 'adding pins requested a frame');

  const beforeHide = renders;
  engine.setHidden(first.id, true);
  assert.equal(engine.hasVisibleMarks(), true, 'one visible mark remains');
  assert.ok(renders > beforeHide, 'hiding one pin requests a frame');

  const beforeLastHide = renders;
  engine.setHidden(second.id, true);
  assert.equal(held(), false, 'every mark hidden: the scene stays idle');
  assert.equal(engine.hasVisibleMarks(), false);
  assert.ok(renders > beforeLastHide, 'one frame takes the last mark off');

  const beforeShow = renders;
  engine.setHidden(second.id, false);
  assert.equal(held(), false, 'showing a static pin still does not spin');
  assert.equal(engine.hasVisibleMarks(), true);
  assert.ok(renders > beforeShow, 'showing a pin requests a frame');

  const beforeRemove = renders;
  engine.remove(second.id);
  assert.ok(renders > beforeRemove, 'removing a pin requests a frame');

  const beforeClear = renders;
  engine.clear();
  assert.ok(renders > beforeClear, 'clearing marks requests a frame');
});

test('continuous render hold activates only for visible animated directional routes and respects reduced motion', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  const { renderer, failAddOnce } = throwingRendererHarness();
  const engine = createAnnotationEngine({
    viewer: {},
    renderer,
    resolveTarget: async (req) => ({
      lon: req.longitude ?? 1,
      lat: req.latitude ?? 1,
      name: req.target || 'Point',
    }),
  });
  const held = () =>
    getRenderGovernorDiagnostics().holds.includes('annotations');

  // Manual route is static (solid/dashed, no flow uniform): zero continuous hold.
  await engine.annotate(
    [
      {
        type: 'route',
        manual: true,
        points: [
          { latitude: 1, longitude: 1 },
          { latitude: 2, longitude: 2 },
        ],
      },
    ],
    { persist: true },
  );
  assert.equal(held(), false, 'manual route does not spin');
  assert.equal(engine.hasVisibleMarks(), true);

  // Owned/workflow static mark sets hasVisibleMarks() even though list() omits it.
  const owned = await engine.annotate(
    [{ type: 'pin', manual: true, latitude: 3, longitude: 3 }],
    { persist: true, owner: 'workflow-1' },
  );
  engine.clear(); // clears only personal marks
  assert.equal(engine.list().length, 0);
  assert.equal(
    engine.hasVisibleMarks(),
    true,
    'owned visible marks report via hasVisibleMarks()',
  );
  assert.equal(held(), false, 'owned static pin does not spin');
  engine.remove(owned.ids[0]);
  assert.equal(engine.hasVisibleMarks(), false);

  // Non-manual directional route animates a shader flow uniform: holds 30 FPS.
  const routeSpec = {
    type: 'route',
    label: 'Flight corridor',
    points: [
      { latitude: 10, longitude: 10 },
      { latitude: 11, longitude: 11 },
    ],
  };
  await engine.annotate([routeSpec], { persist: true });
  const [routeMark] = engine.list();
  assert.equal(held(), true, 'animated directional route holds continuous render');

  // Hiding the animated route releases the hold; showing it re-acquires it.
  engine.setHidden(routeMark.id, true);
  assert.equal(held(), false, 'hidden route releases hold');
  engine.setHidden(routeMark.id, false);
  assert.equal(held(), true, 'visible route re-acquires hold');

  // Failed duplicate replacement releases the animated route hold cleanly.
  failAddOnce();
  await engine.annotate([{ ...routeSpec, color: 'amber' }], { persist: true });
  assert.equal(engine.list().length, 0);
  assert.equal(held(), false, 'failed route replacement releases hold');

  // Live prefers-reduced-motion toggle updates hold & syncs renderer, with listener cleanup.
  let reduced = false;
  const listeners = new Set();
  const prevWindow = globalThis.window;
  globalThis.window = {
    matchMedia: (q) => ({
      matches: q === '(prefers-reduced-motion: reduce)' && reduced,
      addEventListener: (_evt, fn) => listeners.add(fn),
      removeEventListener: (_evt, fn) => listeners.delete(fn),
    }),
  };
  try {
    let syncs = 0;
    const liveRenderer = {
      add() {},
      update() {},
      remove() {},
      sync() {
        syncs += 1;
      },
      destroy() {},
    };
    const liveEngine = createAnnotationEngine({
      viewer: {},
      renderer: liveRenderer,
      resolveTarget: async (req) => ({
        lon: req.longitude ?? 1,
        lat: req.latitude ?? 1,
        name: req.target || 'Point',
      }),
    });
    assert.equal(listeners.size, 1, 'subscribed to reduced-motion changes');
    await liveEngine.annotate([routeSpec], { persist: true });
    assert.equal(held(), true);

    reduced = true;
    const syncsBefore = syncs;
    for (const fn of listeners) fn();
    assert.equal(held(), false, 'enabling reduced motion releases hold live');
    assert.ok(syncs > syncsBefore, 'renderer synced on preference change');

    reduced = false;
    for (const fn of listeners) fn();
    assert.equal(held(), true, 'disabling reduced motion re-acquires hold live');

    liveEngine.destroy();
    assert.equal(listeners.size, 0, 'destroy removes reduced-motion listener');
    assert.equal(held(), false);
  } finally {
    globalThis.window = prevWindow;
  }
  engine.clear();
});

test('hand-drawn marks: a restyle the renderer cannot draw takes the mark off and says so', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  const { renderer, failAddOnce } = throwingRendererHarness();
  let syncs = 0;
  renderer.sync = () => (syncs += 1);
  const engine = createAnnotationEngine({ viewer: {}, renderer });
  await engine.annotate(
    [{ type: 'pin', manual: true, latitude: 1, longitude: 1 }],
    { persist: true },
  );
  const [mark] = engine.list();
  let changes = 0;
  engine.onChange(() => (changes += 1));
  const before = syncs;
  failAddOnce();
  assert.throws(
    () => engine.restyle(mark.id, { color: 'red' }),
    /WebGL context lost/,
  );
  assert.equal(engine.list().length, 0, 'no ghost row is left behind');
  assert.equal(changes, 1, 'the list hears about it');
  assert.ok(syncs > before, 'and the renderer is told');
});

test('hand-drawn marks: a mark shown again right after it was drawn appears at once, not fading in', async (t) => {
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  const queued = [];
  const raf = globalThis.requestAnimationFrame;
  const caf = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (callback) => queued.push(callback);
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    globalThis.requestAnimationFrame = raf;
    globalThis.cancelAnimationFrame = caf;
  });
  const tick = () => queued.splice(0).forEach((callback) => callback());
  const { renderer } = fakeRenderer();
  const engine = createAnnotationEngine({ viewer: {}, renderer });
  await engine.annotate(
    [{ type: 'pin', manual: true, latitude: 1, longitude: 1 }],
    { persist: true },
  );
  const [mark] = engine.list();
  engine.setHidden(mark.id, true);
  tick();
  assert.equal(mark.alpha, 0);
  engine.setHidden(mark.id, false);
  tick();
  assert.equal(mark.alpha, 1, 'no fade-in after a hide');
});

test('removing one mark whose cleanup fails keeps it addressable for a retry', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  const { renderer, calls } = fakeRenderer();
  let failRemove = true;
  renderer.remove = () => {
    calls.remove += 1;
    if (failRemove) throw new Error('renderer remove failed');
  };
  const engine = createAnnotationEngine({
    viewer: { camera: { heading: 0 } },
    renderer,
  });
  await engine.annotate(
    [
      {
        type: 'pin',
        manual: true,
        latitude: 30.27,
        longitude: -97.74,
        label: 'Camp',
      },
    ],
    { persist: true },
  );
  const [pin] = engine.list();
  assert.throws(() => engine.remove(pin.id), /renderer remove failed/);
  assert.deepEqual(
    engine.list().map(({ id }) => id),
    [pin.id],
    'the mark is not orphaned',
  );
  assert.equal(pin.cleanupPending, true);
  failRemove = false;
  assert.equal(engine.remove(pin.id), true);
  assert.deepEqual(engine.list(), []);
  assert.equal(pin.cleanupPending, undefined);
});

test('a building install in the batch does not re-judge marks that never installed', async (t) => {
  installAnimationFrameStubs(t);
  const h = controlledBuildingRenderer();
  const engine = createAnnotationEngine({
    viewer: {},
    renderer: h.renderer,
    resolveTarget: async ({ target }) =>
      target === 'Tower' ? { ...BUILDING_FP, lon: -97.7 } : { ...FIXED_POINT },
  });
  // The recolour replaces the first point within the same batch; without the
  // building that point's result stays ok, so the building must not change it.
  const batch = engine.annotate([
    { type: 'point', target: 'Capitol', label: 'Capitol' },
    { type: 'area', target: 'Tower', label: 'Tower' },
    { type: 'point', target: 'Capitol', label: 'Capitol', color: 'amber' },
  ]);
  await flushMicrotasks();
  h.pending[0].finish();
  const completed = await batch;
  assert.deepEqual(
    completed.results.map((result) => result.ok),
    [true, true, true],
  );
  assert.equal(completed.drawn, 3);
});

test('plain recaption keeps the old mark addressable when its removal throws', async (t) => {
  installAnimationFrameStubs(t);
  const { renderer } = fakeRenderer();
  const engine = createAnnotationEngine({
    viewer: {},
    renderer,
    resolveTarget: async () => ({ ...FIXED_POINT }),
  });
  await engine.annotate([
    { type: 'point', target: 'Capitol', label: 'Capitol' },
  ]);
  const old = engine.list()[0];
  const removals = [];
  let fail = true;
  renderer.remove = (anno) => {
    removals.push(anno.id);
    if (anno.id === old.id && fail) throw new Error('old route removal failed');
  };
  const swap = await engine.annotate([
    { type: 'point', target: 'Capitol', label: 'Capitol', color: 'amber' },
  ]);
  assert.equal(swap.drawn, 0);
  assert.deepEqual(
    engine.list().map((anno) => anno.id),
    [old.id],
    'failed cleanup remains reachable',
  );
  assert.equal(engine.list()[0].cleanupPending, true);
  fail = false;
  const attempts = removals.filter((id) => id === old.id).length;
  engine.clear();
  assert.ok(
    removals.filter((id) => id === old.id).length > attempts,
    'the old route is retried on the next clear',
  );
  assert.equal(engine.count(), 0);
});

// The camera assist frames a fresh mark only when none of it is in view:
// off the frustum or behind the globe, as the renderer's camera and query
// ports see it. A camera that cannot answer leaves the view alone.
test('camera assist frames marks out of view and leaves visible ones alone', async (t) => {
  installAnimationFrameStubs(t);
  const { bindRenderer } = await import('../render/rendererOf.js');
  const { horizonFrom } = await import('../geo/horizon.js');
  const viewerOver = (lon, lat, height, { broken = false } = {}) => {
    const position = Cesium.Cartesian3.fromDegrees(lon, lat, height);
    const direction = Cesium.Cartesian3.negate(
      Cesium.Cartesian3.normalize(position, new Cesium.Cartesian3()),
      new Cesium.Cartesian3(),
    );
    const right = Cesium.Cartesian3.normalize(
      Cesium.Cartesian3.cross(
        direction,
        Cesium.Cartesian3.UNIT_Z,
        new Cesium.Cartesian3(),
      ),
      new Cesium.Cartesian3(),
    );
    const up = Cesium.Cartesian3.cross(
      right,
      direction,
      new Cesium.Cartesian3(),
    );
    const view = Cesium.Matrix4.computeView(
      position,
      direction,
      up,
      right,
      new Cesium.Matrix4(),
    );
    const frustum = new Cesium.PerspectiveFrustum({
      fov: Cesium.Math.toRadians(60),
      aspectRatio: 16 / 9,
      near: 1,
      far: 5e7,
    });
    const flights = [];
    const viewer = {};
    const horizon = horizonFrom(position);
    bindRenderer(viewer, {
      camera: {
        pose: () => ({ heading: 0 }),
        matrices() {
          if (broken) throw new Error('no camera');
          return {
            view: Float64Array.from(Cesium.Matrix4.toArray(view)),
            projection: Float64Array.from(
              Cesium.Matrix4.toArray(frustum.projectionMatrix),
            ),
          };
        },
        flyTo: (...args) => flights.push(['flyTo', ...args]),
        flyToBounds: (...args) => flights.push(['flyToBounds', ...args]),
      },
      query: { isOccluded: (p) => !horizon.isPointVisible(p) },
    });
    return { viewer, flights };
  };
  const pinAt = async (viewer, lon, lat) => {
    const engine = createAnnotationEngine({
      viewer,
      renderer: fakeRenderer().renderer,
    });
    await engine.annotate(
      [{ type: 'pin', manual: true, latitude: lat, longitude: lon }],
      { persist: true, flyTo: false },
    );
  };

  const inView = viewerOver(-97.74, 30.27, 9000);
  await pinAt(inView.viewer, -97.742, 30.268);
  assert.equal(inView.flights.length, 0, 'a mark in view is left alone');

  const aside = viewerOver(-97.74, 30.27, 9000);
  await pinAt(aside.viewer, -97.5, 30.6);
  assert.equal(aside.flights.length, 1, 'a mark off the frustum is framed');

  const behind = viewerOver(60, 30, 9_000_000);
  await pinAt(behind.viewer, -120, -30);
  assert.equal(behind.flights.length, 1, 'a mark behind the globe is framed');

  const broken = viewerOver(-97.74, 30.27, 9000, { broken: true });
  await pinAt(broken.viewer, -97.5, 30.6);
  assert.equal(
    broken.flights.length,
    0,
    'a camera that cannot answer moves nothing',
  );
});

// The schema offers an arrow's ends as `points`, as a route's are; an arrow given
// that way is drawn from those points, and a missing end is named by its place.
test('an arrow takes its ends from points when target and toTarget are absent', async (t) => {
  installAnimationFrameStubs(t);
  const { renderer } = fakeRenderer();
  const asked = [];
  const engine = createAnnotationEngine({
    viewer: {},
    renderer,
    resolveTarget: async (request) => {
      asked.push(request);
      if (request.target === 'Nowhere') return null;
      return {
        ...FIXED_POINT,
        lon: request.longitude ?? FIXED_POINT.lon,
        lat: request.latitude ?? FIXED_POINT.lat,
      };
    },
  });
  const drawn = await engine.annotate([
    {
      type: 'arrow',
      points: [
        {
          target: 'Golden Gate Bridge',
          latitude: 37.829,
          longitude: -122.4796,
        },
        {
          target: 'Stanford University',
          latitude: 37.4313,
          longitude: -122.1694,
        },
      ],
    },
  ]);
  assert.equal(drawn.drawn, 1);
  assert.deepEqual(
    asked.map(({ target, latitude, longitude }) => [
      target,
      latitude,
      longitude,
    ]),
    [
      ['Golden Gate Bridge', 37.829, -122.4796],
      ['Stanford University', 37.4313, -122.1694],
    ],
  );

  const missing = await engine.annotate([
    {
      type: 'arrow',
      points: [{ target: 'Golden Gate Bridge' }, { target: 'Nowhere' }],
    },
  ]);
  assert.equal(missing.drawn, 0);
  assert.deepEqual(missing.results[0].failedTargets, ['Nowhere']);
  engine.clear();
});

// The search-bar pill clears the outlines it counts and leaves the shapes
// drawn by hand (index.js passes `keep`); its Undo brings back only those.
test('clear can keep marks: the kept ones stay selected, and undo restores only what went', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  const { renderer } = fakeRenderer();
  const engine = createAnnotationEngine({
    viewer: {},
    renderer,
    resolveTarget: async () => ({ ...FIXED_POINT }),
  });
  await engine.annotate(
    [
      {
        type: 'area',
        manual: true,
        origin: 'area',
        polygons: [
          [
            [
              [10, 50],
              [11, 50],
              [11, 51],
              [10, 51],
              [10, 50],
            ],
          ],
        ],
        label: 'Drawn',
      },
    ],
    { persist: true },
  );
  // A kept search pin.
  await engine.annotate(
    [{ type: 'point', target: 'Texas Capitol', label: 'Capitol' }],
    { persist: true },
  );
  const [drawn, region] = engine.list();
  assert.equal(drawn.manual, true);
  assert.notEqual(region.manual, true);
  engine.select(drawn.id);

  engine.clear({ keep: (anno) => anno.manual === true });
  assert.deepEqual(
    engine.list().map(({ id }) => id),
    [drawn.id],
  );
  assert.equal(
    engine.getSelectedId(),
    drawn.id,
    'the kept shape stays selected',
  );
  assert.equal(engine.undoCount(), 1);

  assert.equal(engine.undoClear(), true);
  assert.deepEqual(
    engine
      .list()
      .map(({ id }) => id)
      .sort(),
    [drawn.id, region.id].sort(),
  );

  engine.clear();
  assert.equal(engine.count(), 0, 'with no keep, the whole board goes');
  assert.equal(engine.getSelectedId(), null);
  assert.equal(engine.undoCount(), 2);
});

test('a mark by OpenStreetMap id hands the id on, and a new caption replaces it', async (t) => {
  installAnimationFrameStubs(t);
  const asked = [];
  const engine = createAnnotationEngine({
    viewer: {},
    renderer: { add() {}, remove() {}, update() {}, sync() {} },
    resolveTarget: async (request) => {
      asked.push(request);
      return { ...FIXED_POINT, resolveOutline: () => new Promise(() => {}) };
    },
  });
  t.after(() => engine.clear());
  const mark = (label) =>
    engine.annotate([
      {
        type: 'area',
        latitude: 1,
        longitude: 2,
        osmId: 'way/42',
        osmTags: [['amenity', 'hospital']],
        label,
      },
    ]);
  await mark('Hospital · 189 m');
  assert.equal(asked[0].osmId, 'way/42');
  assert.deepEqual(asked[0].osmTags, [['amenity', 'hospital']]);
  await mark('Hospital · 1901');
  assert.deepEqual(
    engine.list().map(({ label }) => label),
    ['Hospital · 1901'],
  );
});

test('two listed places side by side without outlines are two marks', async (t) => {
  installAnimationFrameStubs(t);
  const engine = createAnnotationEngine({
    viewer: {},
    renderer: { add() {}, remove() {}, update() {}, sync() {} },
    resolveTarget: async () => ({ ...FIXED_POINT }),
  });
  t.after(() => engine.clear());
  const mark = (osmId, label) =>
    engine.annotate([{ type: 'area', latitude: 1, longitude: 2, osmId, label }]);
  await mark('node/1', 'Cafe A');
  await mark('node/2', 'Cafe B');
  await mark('node/2', 'Cafe B · 20 m');
  assert.deepEqual(
    engine.list().map(({ label }) => label),
    ['Cafe A', 'Cafe B · 20 m'],
  );
});

test('a flight-time area takes another aircraft, and keeps a name of its own', async (t) => {
  installAnimationFrameStubs(t);
  _resetRenderGovernorForTest();
  t.after(() => _resetRenderGovernorForTest());
  const { renderer } = fakeRenderer();
  const engine = createAnnotationEngine({ viewer: {}, renderer });
  const reach = {
    place: 'Nadi',
    lat: -17.8,
    lon: 177.4,
    minutes: 60,
    by: 'jetliner',
    roundTrip: false,
    assumed: true,
  };
  const spec = {
    type: 'area',
    manual: true,
    origin: 'area',
    areaId: 'a1',
    ring: reachPolygons(reach)[0][0],
    reach,
    label: 'Nadi · 1 h · Jetliner',
  };
  await engine.annotate([spec], { persist: true });
  const [mark] = engine.list();
  assert.deepEqual(mark.reach, reach);
  assert.equal(mark.synthesized, true, 'dashed');
  assert.equal(
    mark.polygons.length,
    2,
    'counted in two parts at the date line',
  );
  assert.equal(engine.restyle(mark.id, { reachBy: 'helicopter' }), true);
  assert.equal(mark.reach.by, 'helicopter');
  assert.equal(mark.reach.assumed, true, 'still open to a switch');
  assert.equal(mark.label, 'Nadi · 1 h · Helicopter');
  assert.equal(mark.polygons.length, 1);
  engine.restyle(mark.id, { name: 'Search box' });
  engine.restyle(mark.id, { reachBy: 'jetliner' });
  assert.equal(mark.label, 'Search box');
  assert.equal(engine.restyle(mark.id, { reachBy: 'balloon' }), false);
  engine.clear();
});
