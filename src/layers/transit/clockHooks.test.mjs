// Transit's feed checks read the layer's clock (`parts.clock`) and hand
// their work to a host that takes its answers late: `abortFeed`,
// `retireRecords` and `afterTakes` on the ingestion part. Without them the
// checks run exactly as they always have.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createState } from './state.js';
import { createViewport, CATALOG_RETRY_FIRST_MS } from './viewport.js';
import { bindRenderer } from '../../render/rendererOf.js';
import { CAMERA_DEBOUNCE_MS } from '../../data/transitPolicy.js';

const BOSTON = { lat: 42.3601, lon: -71.0589 };
const T0 = 1_789_000_000_000;

/** A viewer double whose camera port stands over `at`, `height` metres up. */
function viewer(t, at, height) {
  const host = {};
  const unbind = bindRenderer(host, {
    camera: {
      pose: () => ({ lon: at.lon, lat: at.lat, height }),
      viewRectangle: () => ({
        west: at.lon - 0.1,
        south: at.lat - 0.1,
        east: at.lon + 0.1,
        north: at.lat + 0.1,
      }),
      on: () => () => {},
    },
  });
  t.after(unbind);
  return host;
}

/**
 * A viewport over Boston at street height, with a feed out of view still
 * active and polling, and every call its parts get written to `log`.
 */
function viewport(t, { ingestion = {}, clock = null, source = {} } = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: T0 });
  const log = [];
  const services = {
    overlays: {
      setOverlayEntries() {},
      setOverlaySourceVisible() {},
      clearOverlaySource() {},
    },
    render: { governorRequestRender: (why) => log.push(['render', why]) },
  };
  const state = createState({ services });
  const parts = {
    ingestion: {
      pollFeed: (feed) => log.push(['poll', feed.id]),
      removeFeedVehicles: (feedId) => log.push(['remove', feedId]),
      sweepAgedVehicles: (nowMs) => log.push(['sweep', nowMs]),
      ...ingestion,
    },
    rendering: {
      requestVisibility() {},
      syncRenderHold: () => log.push(['hold']),
    },
    ...(clock ? { clock } : {}),
  };
  parts.viewport = createViewport({ state, services, parts, source });
  state._enabled = true;
  state._viewer = viewer(t, BOSTON, 4_000);
  const controller = new AbortController();
  state._activeFeeds.set('elsewhere', { id: 'elsewhere' });
  state._inFlight.set('elsewhere', { controller });
  return { state, parts, log, controller };
}

test('with no hooks, a feed left behind is aborted and the sweep runs at once at the page time', (t) => {
  const { state, parts, log, controller } = viewport(t);
  parts.viewport.runProximityCheck();
  assert.equal(controller.signal.aborted, true);
  assert.equal(state._inFlight.has('elsewhere'), false);
  assert.deepEqual(log, [
    ['remove', 'elsewhere'],
    ['poll', 'mbta'],
    ['sweep', T0],
    ['hold'],
    ['render', 'transit-proximity'],
  ]);
});

test('a host’s abortFeed stops a feed left behind in place of the layer’s abort', (t) => {
  const aborted = [];
  const { state, parts, controller } = viewport(t, {
    ingestion: { abortFeed: (feedId) => aborted.push(feedId) },
  });
  parts.viewport.runProximityCheck();
  assert.deepEqual(aborted, ['elsewhere']);
  assert.equal(controller.signal.aborted, false, 'the host’s to abort');
  assert.equal(state._inFlight.has('elsewhere'), true, 'and to forget');
  assert.equal(state._activeFeeds.has('elsewhere'), false);
});

test('retireRecords hears of a feed left behind once its vehicles are gone', (t) => {
  const { parts, log } = viewport(t, {
    ingestion: { retireRecords: (feedId) => log.push(['retire', feedId]) },
  });
  parts.viewport.runProximityCheck();
  assert.deepEqual(log.slice(0, 2), [
    ['remove', 'elsewhere'],
    ['retire', 'elsewhere'],
  ]);
});

test('afterTakes runs the sweep and the render hold when the host says, on its clock then', (t) => {
  const jobs = [];
  let wall = T0 - 9_000;
  const clock = {
    wall: () => wall,
    mono: () => 0,
    timeout: (run, ms) => setTimeout(run, ms),
    clear: (id) => clearTimeout(id),
  };
  const { parts, log } = viewport(t, {
    clock,
    ingestion: { afterTakes: (job) => jobs.push(job) },
  });
  parts.viewport.runProximityCheck();
  assert.equal(jobs.length, 1);
  assert.deepEqual(
    log.filter(([what]) => what === 'sweep' || what === 'hold'),
    [],
    'nothing swept before the host’s answers are taken',
  );
  assert.deepEqual(log.at(-1), ['render', 'transit-proximity']);
  wall += 4_000;
  jobs[0]();
  assert.deepEqual(log.slice(-2), [['sweep', T0 - 5_000], ['hold']]);
});

test('the catalog’s retry is timed and set on the layer’s clock', async (t) => {
  const timers = [];
  const cleared = [];
  let wall = T0 - 60_000;
  const clock = {
    wall: () => wall,
    mono: () => 0,
    timeout: (run, ms) => timers.push({ run, ms }) - 1,
    clear: (id) => cleared.push(id),
  };
  const { state, parts } = viewport(t, {
    clock,
    source: {
      getFeeds: async () => {
        throw new Error('down');
      },
    },
  });
  t.mock.method(console, 'warn', () => {});
  parts.viewport.loadCatalog();
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
  assert.equal(state._catalogRetryAt, T0 - 60_000 + CATALOG_RETRY_FIRST_MS);
  assert.deepEqual(
    timers.map(({ ms }) => ms),
    [CATALOG_RETRY_FIRST_MS],
  );
  assert.equal(state._catalogRetryTimer, 0);

  // Turned off and on before the retry is due, it waits for the time left
  // on the same clock.
  parts.viewport.cancelCatalog();
  assert.deepEqual(cleared, [0]);
  wall += 1_000;
  parts.viewport.loadCatalog();
  assert.deepEqual(
    timers.map(({ ms }) => ms),
    [CATALOG_RETRY_FIRST_MS, CATALOG_RETRY_FIRST_MS - 1_000],
  );
});

test('the camera’s debounce is set and cleared on the layer’s clock', (t) => {
  const timers = [];
  const cleared = [];
  const clock = {
    wall: () => T0,
    mono: () => 0,
    timeout: (run, ms) => timers.push({ run, ms }) - 1,
    clear: (id) => cleared.push(id),
  };
  const { state, parts, log } = viewport(t, { clock });
  state._cameraDebounceTimer = 'before';
  parts.viewport.onCameraChanged();
  assert.deepEqual(cleared, ['before']);
  assert.deepEqual(
    timers.map(({ ms }) => ms),
    [CAMERA_DEBOUNCE_MS],
  );
  assert.equal(state._cameraDebounceTimer, 0);
  t.mock.timers.tick(CAMERA_DEBOUNCE_MS);
  assert.deepEqual(log, [], 'no page timer ran the check');
  timers[0].run();
  assert.equal(state._cameraDebounceTimer, null);
  assert.deepEqual(log.at(-1), ['render', 'transit-proximity']);
});

test('with no clock, the camera’s debounce is a page timer', (t) => {
  const { state, parts, log } = viewport(t);
  parts.viewport.onCameraChanged();
  assert.notEqual(state._cameraDebounceTimer, null);
  t.mock.timers.tick(CAMERA_DEBOUNCE_MS - 1);
  assert.deepEqual(log, []);
  t.mock.timers.tick(1);
  assert.equal(state._cameraDebounceTimer, null);
  assert.deepEqual(log.at(-1), ['render', 'transit-proximity']);
});
