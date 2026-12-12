import test from 'node:test';
import assert from 'node:assert/strict';
import { createTransitLayer } from './index.js';
import { createTransitSource } from './source.js';
import { CATALOG_RETRY_FIRST_MS, catalogRetryDelayMs } from './viewport.js';
import { spriteDrawOrder } from '../../data/spriteOrder.js';
import {
  TRANSIT_ENABLED_FEEDS,
  publicTransitCatalog,
} from '../../data/transitFeeds.js';
import { fakeDrawPort } from '../../testSupport/fakeDrawPort.mjs';
import { fakeInput } from '../../input/testDoubles.mjs';
import { bindRenderer } from '../../render/rendererOf.js';

const SYDNEY = { lat: -33.8688, lon: 151.2093 };
const SERVER_FEED = Object.freeze({
  id: 'server-sydney',
  name: 'Sydney Light Rail',
  operator: 'An operator',
  region: 'Sydney, NSW',
  center: { lat: SYDNEY.lat, lon: SYDNEY.lon },
  loadRadiusKm: 40,
  license: 'CC BY 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  attribution: 'An operator',
  historyRetention: false,
  defaultMode: 'tram',
});

const tickImmediate = () => new Promise((resolve) => setImmediate(resolve));
const flush = async (n = 4) => {
  for (let i = 0; i < n; i += 1) await tickImmediate();
};

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeViewer({ at = SYDNEY, altitude = 4_000, onCameraRead } = {}) {
  const host = {
    isDestroyed: () => false,
    scene: {
      canvas: new EventTarget(),
      pick: () => undefined,
    },
  };
  const draw = fakeDrawPort();
  const unbind = bindRenderer(host, {
    draw,
    frame: {
      on: () => () => {},
      requestRender() {},
    },
    camera: {
      on: () => () => {},
      pose() {
        onCameraRead?.();
        return { lat: at.lat, lon: at.lon, height: altitude };
      },
      viewRectangle() {
        onCameraRead?.();
        return {
          west: at.lon - 0.1,
          south: at.lat - 0.1,
          east: at.lon + 0.1,
          north: at.lat + 0.1,
        };
      },
      flyTo() {},
      cancelFlight() {},
      follow() {},
      followed: null,
    },
    globe: {
      isGlobeVisible: () => true,
      surfaceVersion: () => 0,
    },
    query: {
      isOccluded: () => false,
      project: () => null,
      async sampleHeight(points) {
        return points.map(() => null);
      },
    },
  });
  const input = fakeInput(host);
  return {
    viewer: host,
    draw,
    unbind() {
      input.destroy();
      unbind();
    },
  };
}

function setup(t, { source, init = true, at = SYDNEY, altitude = 4_000 } = {}) {
  t.mock.method(console, 'log', () => {});
  const previousDocument = globalThis.document;
  globalThis.document = Object.assign(new EventTarget(), {
    visibilityState: 'visible',
    documentElement: { dataset: {} },
  });
  const calls = {
    render: [],
    snapshots: [],
    history: [],
    cameraReads: 0,
    overlays: [],
  };
  const { viewer, draw, unbind } = makeViewer({
    at,
    altitude,
    onCameraRead() {
      calls.cameraReads += 1;
    },
  });
  const layer = createTransitLayer({
    source,
    services: {
      ground: {
        cachedGroundFloor: () => null,
        coarseFloorCoord: (lat, lon) => ({ lat, lon }),
        lowestWarmGroundFloor: () => null,
        warmGroundFloor() {},
      },
      mesh: {
        sampleMeshFloorCells() {},
      },
      render: {
        governorRequestRender(reason) {
          calls.render.push(reason);
        },
        holdContinuousRender() {},
        releaseContinuousRender() {},
      },
      sprites: { spriteDrawOrder },
      picking: {
        registerPickOwner() {},
        unregisterPickOwner() {},
      },
      overlays: {
        setOverlayEntries(id, entries) {
          calls.overlays.push(['setEntries', id, entries]);
        },
        setOverlaySourceVisible(id, visible) {
          calls.overlays.push(['setVisible', id, visible]);
        },
        clearOverlaySource(id) {
          calls.overlays.push(['clearSource', id]);
        },
      },
      credits: {
        registerDynamicCredit() {},
        transitFeedCredit: (feed) => ({
          key: `transit-${feed.id}`,
          html: feed.name,
        }),
      },
    },
  });
  if (init) layer.init(viewer);
  t.after(() => {
    try {
      layer.destroy(viewer);
    } catch {
      /* may already be destroyed */
    }
    unbind();
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  });
  return {
    layer,
    viewer,
    draw,
    calls,
    state: () => layer.testing._transitStateForTest(),
    parts: () => layer.testing._transitPartsForTest(),
  };
}

function emptySnapshot(feedId) {
  return {
    ok: true,
    status: 200,
    headers: new Headers(),
    async json() {
      return {
        feedId,
        name: feedId,
        fetchedAt: Date.now(),
        feedTimestamp: null,
        version: '2.0',
        entityCount: 0,
        truncated: false,
        count: 0,
        vehicles: [],
      };
    },
  };
}

test('prepareCoverage warms catalog metadata while disabled with no snapshots, timers, proximity or viewer work', async (t) => {
  t.mock.method(console, 'log', () => {});
  const requested = [];
  const source = createTransitSource({
    fetchImpl: async (url) => {
      requested.push(url);
      if (url === '/api/transit/feeds') {
        return new Response(
          JSON.stringify({ feeds: [...publicTransitCatalog(), SERVER_FEED] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          feedId: SERVER_FEED.id,
          name: SERVER_FEED.name,
          fetchedAt: Date.now(),
          vehicles: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    },
  });

  // Also works before init(viewer): zero viewer involvement.
  const app = setup(t, { source, init: false });
  const feeds = await app.layer.prepareCoverage();

  assert.ok(Array.isArray(feeds), 'returns pollable feeds array');
  assert.ok(Object.isFrozen(feeds), 'returned feeds array is readonly');
  assert.equal(feeds, app.state()._catalogFeeds, 'reuses _catalogFeeds');
  assert.ok(
    feeds.some((feed) => feed.id === SERVER_FEED.id),
    'includes server catalog feed via transitFeedsWithCatalog',
  );
  assert.deepEqual(requested, ['/api/transit/feeds'], 'only fetched metadata');

  const st = app.state();
  assert.equal(st._enabled, false);
  assert.equal(st._activeFeeds.size, 0);
  assert.equal(st._inFlight.size, 0);
  assert.equal(st._catalogRetryTimer, null);
  assert.equal(st._maintenanceTimer, null);
  assert.equal(st._visibilityTimer, null);
  assert.equal(st._cameraDebounceTimer, null);
  assert.equal(st._floorTimer, null);
  assert.equal(app.calls.cameraReads, 0);
  assert.deepEqual(app.calls.render, []);
  assert.deepEqual(app.calls.overlays, []);

  // Repeat call returns cached readonly feeds without re-fetching (handles null/empty options too).
  const again = await app.layer.prepareCoverage(null);
  assert.equal(again, feeds);
  assert.deepEqual(requested, ['/api/transit/feeds']);

  // Also verify metadata-only when init(viewer) has already run while disabled.
  const initialized = setup(t, { source, init: true });
  initialized.calls.overlays.length = 0;
  initialized.calls.render.length = 0;
  initialized.calls.cameraReads = 0;
  const coverageSetBefore = [...initialized.draw.sets.values()].find((set) =>
    set.spec.id.endsWith(':coverage'),
  );
  const initFeeds = await initialized.layer.prepareCoverage({});
  assert.ok(initFeeds?.some((feed) => feed.id === SERVER_FEED.id));
  assert.equal(initialized.state()._enabled, false);
  assert.equal(initialized.calls.cameraReads, 0);
  assert.deepEqual(initialized.calls.render, []);
  assert.deepEqual(initialized.calls.overlays, []);
  assert.equal(coverageSetBefore?.show, false);
  assert.equal(coverageSetBefore?.items.size ?? 0, 0);

  // Later enable reuses the warmed catalog without a second /api/transit/feeds fetch.
  app.layer.init(app.viewer);
  app.layer.enable(app.viewer);
  await flush();
  assert.equal(
    requested.filter((url) => url === '/api/transit/feeds').length,
    2,
    'enable reuses prepared catalog (1 fetch per layer instance)',
  );
  assert.ok(
    requested.includes(`/api/transit/vehicles/${SERVER_FEED.id}`),
    'enable immediately polls server catalog feed in range',
  );
});

test('prepareCoverage returns readonly registry feeds when source has no getFeeds', async (t) => {
  const source = {
    requestSnapshot: async (feedId) => emptySnapshot(feedId),
    getHistory: async () => [],
  };
  const app = setup(t, { source, init: false });
  const feeds = await app.layer.prepareCoverage();
  assert.equal(feeds, TRANSIT_ENABLED_FEEDS);
  assert.ok(Object.isFrozen(feeds));
});

test('concurrent prepareCoverage calls coalesce; partial abort keeps fetch alive, last abort cancels cleanly without backoff', async (t) => {
  t.mock.method(console, 'log', () => {});
  const requests = [];
  const source = {
    getFeeds({ signal }) {
      const gate = deferred();
      const rec = { signal, gate };
      requests.push(rec);
      signal?.addEventListener(
        'abort',
        () =>
          gate.reject(
            Object.assign(new Error('Aborted'), { name: 'AbortError' }),
          ),
        { once: true },
      );
      return gate.promise;
    },
    requestSnapshot: async (feedId) => emptySnapshot(feedId),
    getHistory: async () => [],
  };

  const app = setup(t, { source });

  // Already-aborted signal returns undefined immediately and does not fetch.
  const preAborted = new AbortController();
  preAborted.abort('already-aborted');
  assert.equal(
    await app.layer.prepareCoverage({ signal: preAborted.signal }),
    undefined,
  );
  assert.equal(requests.length, 0);

  // Two concurrent callers share one request.
  const c1 = new AbortController();
  const c2 = new AbortController();
  const p1 = app.layer.prepareCoverage({ signal: c1.signal });
  const p2 = app.layer.prepareCoverage({ signal: c2.signal });
  assert.equal(requests.length, 1);

  // Aborting c1 resolves only p1; underlying request stays live for p2.
  c1.abort('smart-layers-probe-cancelled');
  assert.equal(await p1, undefined);
  assert.equal(requests[0].signal.aborted, false);

  // Aborting c2 (the last waiter while disabled) aborts the underlying fetch.
  c2.abort('smart-layers-probe-timeout');
  assert.equal(await p2, undefined);
  assert.equal(requests[0].signal.aborted, true);
  await flush();

  // Cancellation must not poison backoff.
  assert.equal(app.state()._catalogFailures, 0);
  assert.equal(app.state()._catalogRetryAt, 0);
  assert.equal(app.state()._catalogRetryTimer, null);
  assert.equal(app.state()._catalogRequest, null);

  // Subsequent call immediately starts a new fetch and succeeds.
  const p3 = app.layer.prepareCoverage();
  assert.equal(requests.length, 2);
  requests[1].gate.resolve([...publicTransitCatalog(), SERVER_FEED]);
  const feeds = await p3;
  assert.ok(feeds?.some((feed) => feed.id === SERVER_FEED.id));

  // Even after caching, an already-aborted signal honors cancellation.
  assert.equal(
    await app.layer.prepareCoverage({ signal: preAborted.signal }),
    undefined,
  );
});

test('prepareCoverage coalesces onto live enable/loadCatalog and aborting it never cancels the live layer request', async (t) => {
  t.mock.method(console, 'log', () => {});
  const requests = [];
  const snapshots = [];
  const source = {
    getFeeds({ signal }) {
      const gate = deferred();
      requests.push({ signal, gate });
      signal?.addEventListener(
        'abort',
        () =>
          gate.reject(
            Object.assign(new Error('Aborted'), { name: 'AbortError' }),
          ),
        { once: true },
      );
      return gate.promise;
    },
    requestSnapshot: async (feedId) => {
      snapshots.push(feedId);
      return emptySnapshot(feedId);
    },
    getHistory: async () => [],
  };

  const app = setup(t, { source });
  app.layer.enable(app.viewer);
  assert.equal(requests.length, 1, 'enable started loadCatalog');

  const ac = new AbortController();
  const prep = app.layer.prepareCoverage({ signal: ac.signal });
  assert.equal(requests.length, 1, 'coalesced onto live request');

  ac.abort('smart-layers-cancelled');
  assert.equal(await prep, undefined);
  assert.equal(
    requests[0].signal.aborted,
    false,
    'aborting prepareCoverage must not cancel the live layer request',
  );

  requests[0].gate.resolve([...publicTransitCatalog(), SERVER_FEED]);
  await flush();
  assert.ok(
    app.state()._catalogFeeds?.some((feed) => feed.id === SERVER_FEED.id),
    'live layer received the catalog',
  );
  assert.ok(
    snapshots.includes(SERVER_FEED.id),
    'live layer ran proximity check and polled the added feed',
  );
});

test('enable coalesces onto an in-flight prepareCoverage request and protects it from caller abort', async (t) => {
  t.mock.method(console, 'log', () => {});
  const requests = [];
  const snapshots = [];
  const source = {
    getFeeds({ signal }) {
      const gate = deferred();
      requests.push({ signal, gate });
      signal?.addEventListener(
        'abort',
        () =>
          gate.reject(
            Object.assign(new Error('Aborted'), { name: 'AbortError' }),
          ),
        { once: true },
      );
      return gate.promise;
    },
    requestSnapshot: async (feedId) => {
      snapshots.push(feedId);
      return emptySnapshot(feedId);
    },
    getHistory: async () => [],
  };

  const app = setup(t, { source });
  const ac = new AbortController();
  const prep = app.layer.prepareCoverage({ signal: ac.signal });
  assert.equal(requests.length, 1);

  // Layer turns on while prepareCoverage is still in flight.
  app.layer.enable(app.viewer);
  assert.equal(requests.length, 1, 'enable coalesced onto in-flight request');

  // Caller cancels prepareCoverage; live layer still needs the request.
  ac.abort('caller-timeout');
  assert.equal(await prep, undefined);
  assert.equal(
    requests[0].signal.aborted,
    false,
    'live enable keeps the shared catalog request alive',
  );

  requests[0].gate.resolve([...publicTransitCatalog(), SERVER_FEED]);
  await flush();
  assert.ok(
    app.state()._catalogFeeds?.some((feed) => feed.id === SERVER_FEED.id),
  );
  assert.ok(snapshots.includes(SERVER_FEED.id));
});

test('disable releases layer claim without breaking in-flight prepareCoverage, while still aborting unshared loadCatalog', async (t) => {
  t.mock.method(console, 'log', () => {});
  const requests = [];
  const snapshots = [];
  const source = {
    getFeeds({ signal }) {
      const gate = deferred();
      requests.push({ signal, gate });
      signal?.addEventListener(
        'abort',
        () =>
          gate.reject(
            Object.assign(new Error('Aborted'), { name: 'AbortError' }),
          ),
        { once: true },
      );
      return gate.promise;
    },
    requestSnapshot: async (feedId) => {
      snapshots.push(feedId);
      return emptySnapshot(feedId);
    },
    getHistory: async () => [],
  };

  const app = setup(t, { source });

  // Unshared live loadCatalog is aborted on disable as before.
  app.layer.enable(app.viewer);
  assert.equal(requests.length, 1);
  app.layer.disable(app.viewer);
  assert.equal(requests[0].signal.aborted, true);

  // Shared with prepareCoverage: disable drops layer claim, prepareCoverage completes metadata-only.
  const prep = app.layer.prepareCoverage();
  assert.equal(requests.length, 2);
  app.layer.enable(app.viewer);
  assert.equal(requests.length, 2);
  app.layer.disable(app.viewer);
  assert.equal(requests[1].signal.aborted, false);

  snapshots.length = 0;
  requests[1].gate.resolve([...publicTransitCatalog(), SERVER_FEED]);
  const feeds = await prep;
  await flush();
  assert.ok(feeds?.some((feed) => feed.id === SERVER_FEED.id));
  assert.equal(app.state()._enabled, false);
  assert.deepEqual(
    snapshots,
    [],
    'resolving after disable does not run proximity or poll vehicles',
  );
});

test('destroy tears down an in-flight prepareCoverage immediately and blocks later calls', async (t) => {
  const requests = [];
  const source = {
    // Deliberately ignores abort signal to verify teardown still resolves waiters promptly.
    getFeeds({ signal }) {
      const gate = deferred();
      requests.push({ signal, gate });
      return gate.promise;
    },
    requestSnapshot: async (feedId) => emptySnapshot(feedId),
    getHistory: async () => [],
  };

  const app = setup(t, { source });
  const prep = app.layer.prepareCoverage();
  assert.equal(requests.length, 1);

  app.layer.destroy(app.viewer);
  assert.equal(
    requests[0].signal.aborted,
    true,
    'destroy aborts catalog fetch',
  );
  assert.equal(await prep, undefined, 'waiter resolves promptly on destroy');

  // Late upstream settlement after destroy must not mutate catalog state.
  requests[0].gate.resolve([...publicTransitCatalog(), SERVER_FEED]);
  await flush();
  assert.equal(app.state()._catalogFeeds, null);

  // Calls after destroy return undefined without fetching.
  assert.equal(await app.layer.prepareCoverage(), undefined);
  assert.equal(requests.length, 1);
});

test('prepareCoverage preserves backoff and fallback on failure across disabled and enabled states', async (t) => {
  t.mock.timers.enable({
    apis: ['Date', 'setTimeout'],
    now: 1_789_000_000_000,
  });
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'log', () => {});

  let shouldFail = true;
  let getFeedsCalls = 0;
  const source = {
    async getFeeds() {
      getFeedsCalls += 1;
      if (shouldFail) throw new Error('Transit feeds HTTP 503');
      return [...publicTransitCatalog(), SERVER_FEED];
    },
    requestSnapshot: async (feedId) => emptySnapshot(feedId),
    getHistory: async () => [],
  };

  const app = setup(t, { source });

  // First attempt fails while disabled: records backoff, sets no timer, preserves fallback.
  assert.equal(await app.layer.prepareCoverage(), undefined);
  assert.equal(getFeedsCalls, 1);
  assert.equal(app.state()._catalogFailures, 1);
  assert.equal(
    app.state()._catalogRetryAt,
    Date.now() + CATALOG_RETRY_FIRST_MS,
  );
  assert.equal(app.state()._catalogRetryTimer, null, 'no timer while disabled');
  assert.equal(
    app.parts().viewport.pollableFeeds(),
    TRANSIT_ENABLED_FEEDS,
    'fallback to built-in enabled feeds preserved',
  );

  // Another prepareCoverage during backoff does not fetch or schedule timers.
  t.mock.timers.tick(CATALOG_RETRY_FIRST_MS - 1_000);
  assert.equal(await app.layer.prepareCoverage(), undefined);
  assert.equal(getFeedsCalls, 1);
  assert.equal(app.state()._catalogRetryTimer, null);

  // Enabling during backoff honors remaining backoff and schedules retry timer.
  app.layer.enable(app.viewer);
  await flush();
  assert.equal(getFeedsCalls, 1, 'enable does not bypass backoff');
  assert.notEqual(
    app.state()._catalogRetryTimer,
    null,
    'enabled layer schedules retry for remaining backoff',
  );

  // prepareCoverage during enabled backoff also honors backoff without disturbing timer.
  assert.equal(await app.layer.prepareCoverage(), undefined);
  assert.equal(getFeedsCalls, 1);

  // When remaining backoff elapses, enabled retry fires and fails -> 2nd backoff.
  t.mock.timers.tick(1_000);
  await flush();
  assert.equal(getFeedsCalls, 2);
  assert.equal(app.state()._catalogFailures, 2);

  // Disable stops timer; after 2nd backoff expires while disabled, prepareCoverage retries and succeeds.
  app.layer.disable(app.viewer);
  assert.equal(app.state()._catalogRetryTimer, null);
  shouldFail = false;
  t.mock.timers.tick(catalogRetryDelayMs(2) - 1);
  assert.equal(await app.layer.prepareCoverage(), undefined);
  assert.equal(getFeedsCalls, 2);

  t.mock.timers.tick(1);
  const feeds = await app.layer.prepareCoverage();
  assert.equal(getFeedsCalls, 3);
  assert.ok(feeds?.some((feed) => feed.id === SERVER_FEED.id));
  assert.equal(app.state()._catalogFailures, 0);
  assert.equal(app.state()._catalogRetryAt, 0);
  assert.equal(app.state()._catalogRetryTimer, null);
});

test('prepareCoverage failing after enable coalesced still schedules live retry, and due retry while enabled resists caller abort', async (t) => {
  t.mock.timers.enable({
    apis: ['Date', 'setTimeout'],
    now: 1_789_000_000_000,
  });
  t.mock.method(console, 'warn', () => {});

  const requests = [];
  const source = {
    getFeeds({ signal }) {
      const gate = deferred();
      requests.push({ signal, gate });
      signal?.addEventListener(
        'abort',
        () =>
          gate.reject(
            Object.assign(new Error('Aborted'), { name: 'AbortError' }),
          ),
        { once: true },
      );
      return gate.promise;
    },
    requestSnapshot: async (feedId) => emptySnapshot(feedId),
    getHistory: async () => [],
  };

  const app = setup(t, { source });
  const p1 = app.layer.prepareCoverage();
  app.layer.enable(app.viewer);
  assert.equal(requests.length, 1);

  requests[0].gate.reject(new Error('Transit feeds HTTP 503'));
  assert.equal(await p1, undefined);
  await flush();
  assert.equal(app.state()._catalogFailures, 1);
  assert.notEqual(
    app.state()._catalogRetryTimer,
    null,
    'live enabled layer still gets its retry timer after coalesced failure',
  );

  // Advance to the exact retry deadline without letting the timer fire first,
  // then start the retry via prepareCoverage while enabled and abort its signal.
  t.mock.timers.setTime(Date.now() + CATALOG_RETRY_FIRST_MS);
  const ac = new AbortController();
  const p2 = app.layer.prepareCoverage({ signal: ac.signal });
  assert.equal(requests.length, 2);
  ac.abort('smart-layers-timeout');
  assert.equal(await p2, undefined);
  assert.equal(
    requests[1].signal.aborted,
    false,
    'live enabled layer keeps the due retry request alive after caller abort',
  );

  requests[1].gate.resolve([...publicTransitCatalog(), SERVER_FEED]);
  await flush();
  assert.ok(
    app.state()._catalogFeeds?.some((feed) => feed.id === SERVER_FEED.id),
  );
});
