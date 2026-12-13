import test from 'node:test';
import assert from 'node:assert/strict';
import { createTransitLayer } from './index.js';
import { createActivityMarkers } from './activityMarkers.js';
import { fromDegrees, toLonLatH } from '../../geo/ellipsoid.js';
import { createTransitSource } from './source.js';
import { CATALOG_RETRY_FIRST_MS, catalogRetryDelayMs } from './viewport.js';
import { containsActivityArea } from '../../data/transitActivity.js';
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
  const flights = [];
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
        return { lat: at.lat, lon: at.lon, height: at.height ?? altitude };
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
      flyTo(destination) {
        flights.push(destination);
      },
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
    input,
    flights,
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
  const { viewer, draw, unbind, input, flights } = makeViewer({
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
        cachedGroundFloor: () => calls.floor ?? null,
        GROUND_FLOOR_LIFT_M: 1,
        neighborFloorM: () => null,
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
        registerWorldOverlayPaintLane(lane, painter) {
          calls.painter = painter;
          return {
            setActive(value) {
              calls.active = value;
            },
            requestPaint() {},
            unregister() {
              calls.active = false;
              calls.painter = null;
            },
          };
        },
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
        registerDynamicCredit(_, credit) {
          (calls.credits ??= []).push(credit.key);
          return calls.allowCredit !== false;
        },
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
    input,
    flights,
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

const CITY = { lat: 42.36, lon: -71.06 };
function answer(atMs = Date.now()) {
  return {
    atMs,
    feeds: ['mbta'],
    cells: [
      [42.36, -71.06, 'bus', 17],
      [42.41, -71.03, 'tram', 8],
    ],
  };
}
function activitySource(options = {}) {
  return {
    requestActivity: async () => answer(),
    getHistory() {
      throw new Error('a summary has no vehicle');
    },
    requestSnapshot: async (feed) => emptySnapshot(feed),
    ...options,
  };
}

test('one city answer warms without a viewer, transfers to the admitted layer and honors filters', async (t) => {
  const gate = deferred();
  let reads = 0,
    snapshots = 0,
    inner;
  const source = activitySource({
    requestActivity(area, { signal }) {
      reads++;
      inner = signal;
      assert.equal(area.radiusNm, 120);
      return gate.promise;
    },
    requestSnapshot() {
      snapshots++;
    },
  });
  const app = setup(t, { source, at: CITY, altitude: 300_000, init: false });
  const owner = new AbortController();
  const warm = app.layer.prepareActivity({
    point: CITY,
    heightM: 310_000,
    signal: owner.signal,
  });
  assert.equal(app.calls.cameraReads, 0);
  assert.ok(!app.calls.painter);
  assert.equal(reads, 1);
  app.layer.init(app.viewer);
  app.layer.setAutoManaged(true);
  app.layer.setVolumeCap({ maxVehicles: 2500 });
  app.layer.enable(app.viewer);
  owner.abort();
  assert.ok(!inner.aborted);
  const update = app.layer.update();
  gate.resolve(answer());
  await Promise.all([warm, update]);
  await flush();
  assert.equal(reads, 1);
  assert.equal(snapshots, 0);
  assert.deepEqual(app.calls.credits, ['transit-mbta']);
  assert.equal(app.layer.getStats().count, 25);
  assert.equal(app.state()._maintenanceTimer == null, true);
  assert.equal(app.calls.active, true);
  app.layer.setParams({ bus: false });
  assert.equal(app.layer.getStats().count, 8);
  assert.equal(
    app.layer.getRowControls().chips.find((c) => c.id === 'transit-tram').count,
    8,
  );
  app.layer.disable(app.viewer);
  assert.equal(app.calls.painter, null);
});

test('an early stop keeps the measured subset only while the wider view covers it', async (t) => {
  const pending = deferred();
  const at = { ...CITY, height: 180_000 };
  const radii = [];
  const app = setup(t, {
    at,
    init: false,
    source: activitySource({
      requestActivity(area) {
        radii.push(area.radiusNm);
        return area.radiusNm === 12
          ? Promise.resolve(answer())
          : pending.promise;
      },
    }),
  });
  const owner = new AbortController();
  const local = await app.layer.prepareActivity({
    point: at,
    heightM: 480_000,
    signal: owner.signal,
    rapid: true,
  });
  assert.ok(
    app.layer.presentActivity(local, {
      viewer: app.viewer,
      signal: owner.signal,
    }),
  );
  app.layer.init(app.viewer);
  app.layer.setAutoManaged(true);
  app.layer.enable(app.viewer);
  owner.abort();
  assert.deepEqual(radii, [12, 120]);
  assert.equal(
    app.layer.getStats().count,
    25,
    'retain a valid local subset during the wider request',
  );
  assert.equal(app.calls.active, true);
  at.lat += 0.12;
  app.parts().viewport.runProximityCheck();
  assert.equal(
    app.calls.active,
    false,
    'panning out of the small circle clears the subset',
  );
  pending.resolve(answer());
  await flush();
  assert.equal(app.layer.getStats().count, 25);
  assert.equal(app.calls.active, true);
});

test('only an active area can publish, even when an aborted transport answers late', async (t) => {
  const reads = [];
  const source = activitySource({
    requestActivity(area, { signal }) {
      const gate = deferred();
      reads.push({ gate, signal });
      return gate.promise;
    },
  });
  const app = setup(t, { source, at: CITY, altitude: 300_000 });
  const owner = new AbortController();
  const warm = app.layer.prepareActivity({
    point: CITY,
    heightM: 310_000,
    signal: owner.signal,
  });
  owner.abort();
  assert.ok(reads[0].signal.aborted);
  reads[0].gate.resolve(answer());
  await warm;
  app.layer.setAutoManaged(true);
  app.layer.enable(app.viewer);
  assert.equal(reads.length, 2);
  app.layer.disable(app.viewer);
  assert.ok(reads[1].signal.aborted);
  reads[1].gate.resolve(answer());
  await flush();
  assert.ok(!app.calls.painter);
  assert.equal(app.layer.getStats().count, 0);
});

test('a descent resolves to full feeds and a manual pin stops automatic grouping', async (t) => {
  const at = { ...CITY, height: 280_000 };
  const snapshots = [];
  const app = setup(t, {
    at,
    source: activitySource({
      requestSnapshot: async (feed) => {
        snapshots.push(feed);
        return emptySnapshot(feed);
      },
    }),
  });
  app.layer.setAutoManaged(true);
  app.layer.enable(app.viewer);
  await flush();
  assert.equal(app.layer.getStats().count, 25);
  at.height = 82_000;
  app.parts().viewport.runProximityCheck();
  assert.equal(snapshots.length, 0);
  at.height = 52_000;
  app.parts().viewport.runProximityCheck();
  await flush();
  assert.ok(snapshots.includes('mbta'));
  const count = snapshots.length;
  at.height = 130_000;
  app.parts().viewport.runProximityCheck();
  await flush();
  assert.equal(app.layer.getStats().count, 25);
  app.layer.setAutoManaged(false, { promote: true });
  await flush();
  assert.ok(snapshots.length > count);
  assert.equal(app.calls.active, false);
});

test('a replay seek revokes live detail immediately, keeps only recorded tracks and never falls back', async (t) => {
  let at,
    onTime,
    snapshots = 0,
    history = true;
  const reads = [];
  const wall = Date.now();
  const clock = {
    wallNow: () => wall,
    isLive: () => at === undefined,
    now: () => at ?? wall,
    subscribe(fn) {
      onTime = fn;
      return () => {
        onTime = null;
      };
    },
  };
  const app = setup(t, {
    at: CITY,
    altitude: 5_000,
    source: activitySource({
      activityClock: clock,
      activityHistory: () => history,
      requestActivity: async (area) => {
        reads.push(area.at);
        return answer(area.at * 1000);
      },
      requestSnapshot: async (id) => {
        snapshots++;
        return emptySnapshot(id);
      },
    }),
  });
  app.layer.setAutoManaged(true);
  app.layer.enable(app.viewer);
  await flush();
  assert.ok(snapshots > 0);
  const live = snapshots;
  at = wall - 180_000;
  onTime();
  assert.equal(app.state()._activeFeeds.size, 0);
  await flush();
  assert.equal(snapshots, live);
  assert.deepEqual(reads, [Math.floor(at / 1000)]);
  assert.equal(app.layer.getStats().count, 25);
  at = wall - 3_700_000;
  onTime();
  await app.layer.update();
  assert.equal(app.layer.getStats().count, 0);
  assert.equal(snapshots, live);
  history = false;
  at = wall - 300_000;
  onTime();
  await app.layer.update();
  assert.equal(reads.length, 1);
  assert.equal(snapshots, live);
  at = undefined;
  onTime();
  await flush();
  assert.ok(snapshots > live);
  app.layer.disable(app.viewer);
  assert.equal(onTime, null);
});

test('a failed summary reports initial unavailability and retry time, while a confirmed empty area stays empty', async (t) => {
  for (const failed of [false, true]) {
    const app = setup(t, {
      source: activitySource({
        requestActivity: async () => {
          if (failed)
            throw Object.assign(new Error('unavailable'), { retryInSec: 45 });
          return { atMs: Date.now(), feeds: [], cells: [] };
        },
      }),
      at: CITY,
      altitude: 350000,
    });
    app.layer.setAutoManaged(true);
    app.layer.enable(app.viewer);
    await app.layer.update();
    await flush();
    const stats = app.layer.getStats();
    assert.equal(stats.count, 0);
    assert.equal(stats.loading, false);
    if (failed) {
      assert.ok(stats.error);
      assert.equal(stats.lastUpdate, null);
      assert.ok(stats.retryInSec > 40);
    } else {
      assert.equal(stats.error, null);
      assert.ok(stats.lastUpdate > 0);
    }
    app.layer.disable(app.viewer);
  }
});

test('the timeline discovers only supported areas and a hidden seek revokes live ownership immediately', async (t) => {
  const { createWorldClock } = await import('../../time/worldClock.js');
  const clock = createWorldClock({ now: () => 1_790_000_000_000 });
  const pending = deferred();
  const reads = [],
    aborted = [];
  const app = setup(t, {
    at: CITY,
    altitude: 5000,
    source: activitySource({
      activityClock: clock,
      activityHistory: () => true,
      requestActivity: async (area) => {
        reads.push(area.at);
        return answer(area.at * 1000);
      },
      requestSnapshot(id, { signal }) {
        signal.addEventListener('abort', () => aborted.push(id));
        return pending.promise;
      },
    }),
  });
  app.layer.setAutoManaged(true);
  app.layer.enable(app.viewer);
  assert.ok(clock.isSupported());
  assert.equal(clock.coverage().end - clock.coverage().start, 58 * 60_000);
  assert.ok(app.state()._activeFeeds.size);
  app.state()._detectCache = { contacts: [{}] };
  document.visibilityState = 'hidden';
  document.dispatchEvent(new Event('visibilitychange'));
  clock.seek(clock.wallNow() - 300000);
  assert.ok(aborted.includes('mbta'));
  assert.equal(app.state()._activeFeeds.size, 0);
  assert.equal(app.state()._detectCache, null);
  pending.resolve(emptySnapshot('mbta'));
  await flush();
  assert.deepEqual(reads, []);
  assert.equal(app.state()._vehicles.size, 0);
  document.visibilityState = 'visible';
  document.dispatchEvent(new Event('visibilitychange'));
  await flush();
  assert.deepEqual(reads, [Math.floor(clock.now() / 1000)]);
  assert.equal(app.layer.getStats().count, 25);
  app.layer.disable(app.viewer);
  assert.equal(clock.coverage(), null);
  assert.equal(clock.follows('transit'), false);
});

test('accelerated playback completes a slow read, skips obsolete responses and serves the latest instant', async (t) => {
  t.mock.timers.enable({
    apis: ['Date', 'setTimeout'],
    now: 1_800_000_000_000,
  });
  let onTime;
  let at = Date.now() - 720_000;
  const clock = {
    wallNow: Date.now,
    isLive: () => false,
    isPlaying: () => true,
    now: () => at,
    getState: () => ({ jumps: 1 }),
    subscribe(fn) {
      onTime = fn;
      return () => (onTime = null);
    },
  };
  const reads = [],
    gate = deferred();
  const app = setup(t, {
    at: CITY,
    altitude: 350000,
    source: activitySource({
      activityClock: clock,
      activityHistory: () => true,
      requestActivity(area, { signal }) {
        reads.push({ at: area.at, signal });
        if (reads.length === 2) return gate.promise;
        return Promise.resolve(answer(area.at * 1000));
      },
    }),
  });
  app.layer.setAutoManaged(true);
  app.layer.enable(app.viewer);
  await flush();
  assert.equal(app.layer.getStats().count, 25);
  async function advance(n) {
    for (let i = 0; i < n; i++) {
      t.mock.timers.tick(125);
      at += 15_000;
      onTime({ jumps: 1 });
      await flush();
    }
  }
  await advance(6);
  assert.equal(reads.length, 2);
  assert.equal(reads[1].signal.aborted, false);
  assert.equal(app.layer.getStats().count, 0, 'an old frame must expire');
  gate.resolve(answer(reads[1].at * 1000));
  await flush();
  assert.equal(app.layer.getStats().count, 0);
  await advance(6);
  assert.ok(reads.length >= 3 && reads.length <= 4);
  assert.ok(reads.every((r) => !r.signal.aborted));
  assert.ok(app.layer.getStats().lastUpdate >= at - 15000);
  assert.ok(app.layer.getStats().lastUpdate <= at);
  app.layer.disable(app.viewer);
});

test('the next replay interval buffers a slow read briefly, and seek and teardown release it', async (t) => {
  t.mock.timers.enable({
    apis: ['Date', 'setTimeout'],
    now: 1_800_000_000_000,
  });
  let onTime;
  let at = Date.now() - 720_000;
  let held = 0;
  const clock = {
    wallNow: Date.now,
    isLive: () => false,
    isPlaying: () => true,
    now: () => at,
    getState: () => ({ jumps: 1 }),
    wait(id) {
      assert.equal(id, 'transit');
      held++;
      return () => held--;
    },
    subscribe(fn) {
      onTime = fn;
      return () => (onTime = null);
    },
  };
  const reads = [];
  const app = setup(t, {
    at: CITY,
    altitude: 350000,
    source: activitySource({
      activityClock: clock,
      activityHistory: () => true,
      requestActivity(area, { signal }) {
        const gate = deferred();
        reads.push({ at: area.at, signal, gate });
        return gate.promise;
      },
    }),
  });
  app.layer.setAutoManaged(true);
  app.layer.enable(app.viewer);
  function advance(jumps) {
    at += 15_000;
    onTime({ jumps });
  }
  advance(1);
  assert.equal(held, 1);
  reads[0].gate.resolve(answer(reads[0].at * 1000));
  await flush();
  assert.equal(held, 0);
  assert.equal(app.layer.getStats().count, 25);
  t.mock.timers.tick(500);
  advance(1);
  assert.equal(held, 1);
  t.mock.timers.tick(1500);
  assert.equal(held, 0, 'a stalled source must not freeze the world clock');
  advance(2);
  assert.ok(reads[1].signal.aborted);
  t.mock.timers.tick(160);
  advance(2);
  assert.equal(held, 1);
  advance(3);
  assert.equal(held, 0);
  t.mock.timers.tick(160);
  advance(3);
  assert.equal(held, 1);
  app.layer.disable(app.viewer);
  assert.equal(held, 0);
  assert.ok(reads.at(-1).signal.aborted);
});

test('replay respects retry limits across changing timestamps', async (t) => {
  t.mock.timers.enable({
    apis: ['Date', 'setTimeout'],
    now: 1_800_000_000_000,
  });
  let onTime,
    reads = 0,
    held = 0;
  let at = Date.now() - 720_000;
  const gate = deferred();
  const clock = {
    wallNow: Date.now,
    isLive: () => false,
    isPlaying: () => true,
    now: () => at,
    getState: () => ({ jumps: 1 }),
    wait() {
      held++;
      return () => held--;
    },
    subscribe(fn) {
      onTime = fn;
      return () => (onTime = null);
    },
  };
  const app = setup(t, {
    at: CITY,
    altitude: 350000,
    source: activitySource({
      activityClock: clock,
      activityHistory: () => true,
      requestActivity: () => {
        reads++;
        return gate.promise;
      },
    }),
  });
  app.layer.setAutoManaged(true);
  app.layer.enable(app.viewer);
  at += 15_000;
  onTime({ jumps: 1 });
  assert.equal(held, 1);
  gate.reject(Object.assign(new Error('retry later'), { retryInSec: 45 }));
  await flush();
  assert.equal(held, 0);
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(500);
    at += 15_000;
    onTime({ jumps: 1 });
    await flush();
  }
  assert.equal(reads, 1);
  assert.ok(app.layer.getStats().retryInSec > 40);
});

test('a count waits for its attribution and an unknown feed cannot announce a successful arrival', async (t) => {
  const gate = deferred();
  const app = setup(t, {
    at: CITY,
    altitude: 350000,
    source: activitySource({
      getFeeds: () => gate.promise,
      requestActivity: async () => ({ ...answer(), feeds: [SERVER_FEED.id] }),
    }),
  });
  app.layer.setAutoManaged(true);
  app.layer.enable(app.viewer);
  const updating = app.layer.update();
  await flush();
  assert.equal(app.layer.getStats().count, 0);
  assert.ok(!app.calls.active);
  gate.resolve([SERVER_FEED]);
  await updating;
  assert.equal(app.layer.getStats().count, 25);
  assert.deepEqual(app.calls.credits, ['transit-' + SERVER_FEED.id]);
  assert.equal(app.layer.getStats().error, null);
  app.layer.disable(app.viewer);
  const unknown = setup(t, {
    at: CITY,
    altitude: 350000,
    source: activitySource({
      requestActivity: async () => ({ ...answer(), feeds: ['unlisted'] }),
    }),
  });
  unknown.layer.setAutoManaged(true);
  unknown.layer.enable(unknown.viewer);
  await unknown.layer.update();
  assert.ok(unknown.layer.getStats().error);
  assert.ok(!unknown.calls.active);
});

test('painted activity claims a clean tap in screen space and respects a card or a drag', async (t) => {
  const { setClickCardHitTest } = await import('../../data/pickRegistry.js');
  t.after(() => setClickCardHitTest(null));
  const app = setup(t, {
    at: CITY,
    altitude: 300000,
    source: activitySource(),
  });
  app.layer.setAutoManaged(true);
  app.layer.enable(app.viewer);
  await app.layer.update();
  const rects = [];
  const ctx = new Proxy(
    {
      roundRect(...xywh) {
        rects.push(xywh);
      },
    },
    {
      get: (target, key) => target[key] ?? (() => {}),
    },
  );
  const m = new Float64Array(16);
  m[12] = 0.8;
  m[15] = 1;
  app.calls.painter({
    ctx,
    width: 1000,
    height: 600,
    viewProjectionMatrix: m,
    cameraHeight: 300000,
    sensor: { warp: true, k1: 0.35, k2: 0 },
  });
  const [x, y, w, h] = rects[0];
  const point = { x: x + w / 2, y: y + h / 2 };
  assert.ok(point.x < 870, 'the painted hit box moved under the lens');
  let claimed;
  app.input.input.onClick((event) => {
    claimed = event.overlay;
  });
  app.input.tap({ x: 900, y: 300 });
  assert.equal(app.flights.length, 0);
  setClickCardHitTest(() => ({ sourceId: 'above', entryId: 'one' }));
  app.input.tap(point);
  assert.equal(app.flights.length, 0);
  setClickCardHitTest(null);
  app.input.down(point);
  app.input.move({ ...point, x: point.x - 50 }, point);
  app.input.up(point);
  app.input.click(point);
  assert.equal(app.flights.length, 0);
  app.input.tap(point);
  assert.equal(claimed, true);
  assert.equal(app.flights.length, 1);
  assert.equal(app.flights[0].height, 40000);
  app.layer.disable(app.viewer);
  app.input.tap(point);
  assert.equal(app.flights.length, 1);
});

test('a settled low-altitude pan can redirect a dense local grid without a read per frame', (t) => {
  const start = { lat: 60.1709, lon: 24.9436, radiusNm: 2 };
  const end = { lat: 60.1697, lon: 24.9364 };
  const viewer = {};
  let focus = start,
    reads = 0,
    paint;
  t.after(
    bindRenderer(viewer, {
      canvas: { width: 1000, height: 600 },
      query: {
        pickEllipsoid() {
          reads++;
          return fromDegrees(focus.lon, focus.lat, 0);
        },
      },
    }),
  );
  const markers = createActivityMarkers({
    state: {},
    viewer,
    services: {
      overlays: {
        registerWorldOverlayPaintLane(_, draw) {
          paint = draw;
          return { setActive() {}, requestPaint() {}, unregister() {} };
        },
      },
    },
  });
  t.after(() => markers.dispose());
  const rows = Array.from({ length: 256 }, (_, i) => [
    start.lat + ((i >> 4) - 8) * 0.0012,
    start.lon + ((i % 16) - 8) * 0.0024,
    'bus',
    i === 117 ? 4 : 1,
  ]);
  const m = new Float64Array(16);
  m[15] = 1;
  const labels = [];
  const frame = {
    cameraHeight: 214,
    width: 1000,
    height: 600,
    viewProjectionMatrix: m,
    ctx: new Proxy(
      {
        fillText(value) {
          labels.push(value);
        },
      },
      { get: (o, k) => o[k] ?? (() => {}) },
    ),
    occluder: {
      isPointVisible(point) {
        const { lat, lon } = toLonLatH(point);
        return Math.hypot(lat - end.lat, lon - end.lon) < 0.0002;
      },
    },
  };
  markers.show(rows, false, 'low', start);
  paint(frame);
  focus = end;
  for (let i = 0; i < 60; i++) paint(frame);
  assert.equal(reads, 1);
  labels.length = 0;
  paint({ ...frame, cameraMoveEnd: true });
  assert.equal(reads, 2);
  assert.deepEqual(labels, ['×4']);
  markers.show(rows, true, 'low', start);
  paint({ ...frame, cameraMoveEnd: true });
  assert.equal(reads, 2, 'the recorded grid stays independent of the camera');
});

async function crowdedRegion(t) {
  const app = setup(t, {
    at: CITY,
    altitude: 1_200_000,
    source: activitySource({
      requestActivity: async () => ({
        ...answer(),
        cells: [[CITY.lat, CITY.lon, 'bus', 132]],
      }),
    }),
  });
  app.layer.setAutoManaged(true);
  app.layer.enable(app.viewer);
  await app.layer.update();
  return countPainter(app);
}

function countPainter(app) {
  const viewProjectionMatrix = new Float64Array(16);
  viewProjectionMatrix[15] = 1;
  function draw(options = {}) {
    const labels = [],
      strokes = [],
      marks = [];
    const ctx = new Proxy(
      {
        roundRect(x, y, w, h) {
          if (h === 20) labels.push({ x: x + w / 2, y: y + h / 2, w, h });
        },
        moveTo(x, y) {
          strokes.push([x, y]);
        },
        lineTo(x, y) {
          strokes.push([x, y]);
        },
        arc(x, y) {
          marks.push([x, y]);
        },
      },
      { get: (target, key) => target[key] ?? (() => {}) },
    );
    app.calls.painter({
      ctx,
      width: 1000,
      height: 600,
      cameraHeight: 1_200_000,
      viewProjectionMatrix,
      ...options,
    });
    return { labels, strokes, marks };
  }
  return { app, draw, viewProjectionMatrix };
}

test('a crowded regional count keeps its position during motion and only the badge is tappable', async (t) => {
  const { app, draw } = await crowdedRegion(t);
  const anchored = draw();
  assert.deepEqual(anchored.labels, [{ x: 500, y: 300, w: 57, h: 20 }]);
  assert.equal(anchored.strokes.length, 0);
  const overlapping = ({ x, y, w, h }) =>
    x < 508 && x + w > 492 && y < 308 && y + h > 292;
  const crowded = draw({ overlapsLiveContact: overlapping });
  assert.equal(crowded.labels.length, 1);
  const [label] = crowded.labels;
  const dx = label.x - 500,
    dy = label.y - 300;
  assert.ok(Math.hypot(dx, dy) > 20 && Math.hypot(dx, dy) <= 45);
  assert.ok(
    !overlapping({
      ...label,
      x: label.x - label.w / 2,
      y: label.y - label.h / 2,
    }),
  );
  assert.deepEqual(crowded.strokes, [
    [500, 300],
    [label.x - Math.sign(dx) * 10, label.y - Math.sign(dy) * 10],
  ]);
  assert.deepEqual(
    draw().labels,
    crowded.labels,
    'the passing contact does not make the label jump back',
  );
  app.input.tap({ x: 500, y: 300 });
  app.input.tap({ x: 500 + dx / 3, y: 300 + dy / 3 });
  assert.equal(app.flights.length, 0);
  app.input.tap({ x: label.x, y: label.y });
  assert.equal(app.flights.length, 1);
  assert.ok(Math.abs(app.flights[0].lat - CITY.lat) < 1e-8);
  assert.ok(Math.abs(app.flights[0].lon - CITY.lon) < 1e-8);
  assert.deepEqual(draw({ cameraMoveEnd: true }).labels, anchored.labels);
  app.input.tap({ x: label.x, y: label.y });
  assert.equal(app.flights.length, 1, 'the old hit target was retired');
});

test('a fast pan keeps the same count on its clear side until the camera settles', async (t) => {
  const { draw, viewProjectionMatrix: m } = await crowdedRegion(t);
  const [badge] = draw({ overlapsLiveContact: (r) => r.x < 550 }).labels;
  assert.equal(badge.x, 584);
  m[12] = 0.042;
  assert.deepEqual(draw().labels, [{ ...badge, x: 605 }]);
  assert.deepEqual(draw({ cameraMoveEnd: true }).labels, [
    { ...badge, x: 521 },
  ]);
});

test('a busy approach can use a gap between rows of live contacts', async (t) => {
  const { app, draw } = await crowdedRegion(t);
  for (const [width, height] of [
    [1180, 760],
    [390, 844],
    [844, 390],
  ]) {
    const x = width / 2;
    const y = height / 2;
    let calls = 0;
    const crosses = (r) => {
      const dx = Math.abs(r.x + r.w / 2 - x);
      const dy = Math.abs(r.y + r.h / 2 - y);
      return (
        (dx < 24 + r.w / 2 && dy < 90 + r.h / 2) ||
        (dx < 110 + r.w / 2 && dy < 12 + r.h / 2)
      );
    };
    const group = draw({
      width,
      height,
      overlapsLiveContact(rect) {
        calls++;
        return crosses(rect);
      },
    });
    assert.equal(group.labels.length, 1);
    assert.ok(calls <= 13);
    const [badge] = group.labels;
    assert.equal(
      crosses({ ...badge, x: badge.x - badge.w / 2, y: badge.y - badge.h / 2 }),
      false,
    );
    assert.ok(Math.hypot(badge.x - x, badge.y - y) <= 84);
    assert.deepEqual(group.strokes, [
      [x, y],
      [
        badge.x - Math.sign(badge.x - x) * 10,
        badge.y - Math.sign(badge.y - y) * 10,
      ],
    ]);
    const before = app.flights.length;
    app.input.tap({ x, y });
    app.input.tap({ x: (x + badge.x) / 2, y: (y + badge.y) / 2 });
    assert.equal(app.flights.length, before);
    app.input.tap(badge);
    assert.equal(app.flights.length, before + 1);
  }
});

test('the leading count keeps a clear side across grid changes and chooses a close alternative on collision', async (t) => {
  const { app, draw, viewProjectionMatrix: m } = await crowdedRegion(t);
  const right = draw({ overlapsLiveContact: (r) => r.x < 550 }).labels[0];
  assert.equal(right.x, 584);
  assert.deepEqual(draw({ cameraHeight: 350_000 }).labels, [right]);
  assert.deepEqual(
    draw({
      cameraHeight: 350_000,
      cameraMoveEnd: true,
      overlapsLiveContact: ({ x, y, w, h }) =>
        x < 505 && x + w > 495 && y < 305 && y + h > 295,
    }).labels,
    [right],
    'settling over an occupied anchor keeps the clear tap target',
  );
  const blocked = ({ x, y, w, h }) =>
    Math.abs(x + w / 2 - 500) < 50 || Math.abs(y + h / 2 - 300) < 40;
  const next = draw({ cameraHeight: 350_000, occupied: { collides: blocked } });
  assert.equal(next.labels.length, 1);
  assert.ok(
    Math.hypot(right.x - next.labels[0].x, right.y - next.labels[0].y) < 70,
  );
  app.input.tap(right);
  assert.equal(app.flights.length, 0);
  app.input.tap(next.labels[0]);
  assert.equal(app.flights.length, 1);
  assert.deepEqual(
    draw({ cameraHeight: 350_000, cameraTeleported: true }).labels.map(
      ({ x, y }) => [x, y],
    ),
    [[500, 300]],
  );
  assert.deepEqual(draw({ overlapsLiveContact: (r) => r.x < 550 }).labels, [
    right,
  ]);
  m[12] = 0.3;
  assert.deepEqual(
    draw({ cameraHeight: 350_000 }).labels.map(({ x, y }) => [x, y]),
    [[650, 300]],
  );
});

test('only a recorded city count can move aside for a passing contact below the regional cutoff', async (t) => {
  const { app, step } = await recordedView(t, {
    paused: true,
    latency: 100,
    frameAt: (atMs) => ({
      ...answer(atMs),
      cells: [[CITY.lat, CITY.lon, 'bus', 118]],
    }),
  });
  await step(150);
  const { draw } = countPainter(app);
  const nearHarbour = {
    overlapsLiveContact: ({ x, y, w, h }) =>
      x < 515 && x + w > 485 && y < 309 && y + h > 291,
  };
  const city = draw({ cameraHeight: 32_000, ...nearHarbour });
  assert.equal(city.labels.length, 1);
  assert.ok(Math.hypot(city.labels[0].x - 500, city.labels[0].y - 300) <= 56);
  assert.equal(draw({ cameraHeight: 4300, ...nearHarbour }).labels.length, 0);
  assert.equal(
    draw({ cameraHeight: 32_000, overlapsUi: () => true }).labels.length,
    0,
  );
});

test('the main total clears a dense contact cluster without extra probes when an axis is free', async (t) => {
  const { app, draw } = await crowdedRegion(t);
  for (const [width, height, limitX, limitY] of [
    [1000, 600, 84, 84],
    [390, 844, 56, 84],
    [844, 390, 84, 56],
    [390, 540, 56, 56],
  ]) {
    const x = width / 2,
      y = height / 2;
    let calls = 0;
    const crowded = draw({
      width,
      height,
      overlapsLiveContact(rect) {
        calls++;
        // A hub with live flight labels on both sides and a vessel below.
        return (
          rect.x < x + 56 &&
          rect.x + rect.w > x - 56 &&
          rect.y < y + 37 &&
          rect.y + rect.h > y - 37
        );
      },
    });
    assert.equal(crowded.labels.length, 1, 'a readable total at ' + width);
    assert.ok(calls <= 9);
    const [label] = crowded.labels;
    const radius = Math.hypot(label.x - x, label.y - y);
    assert.ok(radius > 45 && radius <= 84);
    assert.ok(Math.abs(label.x - x) <= limitX);
    assert.ok(Math.abs(label.y - y) <= limitY);
    assert.deepEqual(crowded.strokes, [
      [x, y],
      [
        label.x - (Math.sign(label.x - x) * label.w) / 2,
        label.y - (Math.sign(label.y - y) * label.h) / 2,
      ],
    ]);
    const n = app.flights.length;
    app.input.tap({ x, y });
    app.input.tap({ x: (x + label.x) / 2, y: (y + label.y) / 2 });
    assert.equal(app.flights.length, n, 'the leader is not a target');
    app.input.tap(label);
    assert.equal(app.flights.length, n + 1);
  }
});

test('a phone can use the long edge to clear a row of contacts in either orientation', async (t) => {
  const { draw } = await crowdedRegion(t);
  for (const [width, height] of [
    [390, 844],
    [844, 390],
    [390, 480],
  ]) {
    let calls = 0;
    const x = width / 2;
    const y = height / 2;
    const crowded = draw({
      width,
      height,
      overlapsLiveContact(rect) {
        calls++;
        return (
          Math.abs(rect.x + rect.w / 2 - x) < 50 + rect.w / 2 &&
          Math.abs(rect.y + rect.h / 2 - y) < 50 + rect.h / 2
        );
      },
    });
    assert.ok(calls <= 10);
    if (Math.max(width, height) < 600) {
      assert.deepEqual(crowded.labels, []);
    } else {
      assert.equal(crowded.labels.length, 1);
      const [label] = crowded.labels;
      assert.equal(Math.abs(label.x - x), width >= 600 ? 84 : 0);
      assert.equal(Math.abs(label.y - y), height >= 600 ? 84 : 0);
    }
  }
});

test('the leading count avoids label text and cards, and never peeks out from behind the timeline', async (t) => {
  const { draw } = await crowdedRegion(t);
  const cover = ({ x, y, w, h }) =>
    x < 480 && x + w > 470 && y < 310 && y + h > 290;
  const onText = draw({
    overlapsLiveContact: (rect, includeLabels) => includeLabels && cover(rect),
  });
  assert.equal(onText.labels.length, 1);
  assert.equal(onText.strokes.length, 2);
  const onCard = draw({ occupied: { collides: cover }, cameraMoveEnd: true });
  assert.deepEqual(onCard.labels, onText.labels);
  const underPanel = draw({ overlapsUi: ({ y, h }) => y + h >= 300 });
  assert.deepEqual(underPanel, { labels: [], strokes: [], marks: [] });
});

test('a displaced count still yields to opaque panels, the tube, viewport edges and every occupied slot', async (t) => {
  const { draw, viewProjectionMatrix: m } = await crowdedRegion(t);
  const panel = ({ x, y, w, h }) =>
    x < 502 && x + w > 498 && y < 302 && y + h > 298;
  assert.deepEqual(draw({ overlapsHardUi: panel }), {
    labels: [],
    strokes: [],
    marks: [],
  });
  const moved = draw({ overlapsLiveContact: panel });
  assert.equal(moved.labels.length, 1);
  let calls = 0;
  const blocked = draw({
    overlapsLiveContact: () => {
      calls++;
      return true;
    },
  });
  assert.ok(calls <= 14, 'one anchor, at most twelve alternatives and one dot');
  assert.deepEqual(blocked, { labels: [], strokes: [], marks: [] });
  // A valid anchor just inside the tube. No space to the right for a badge.
  m[12] = 0.68;
  const outward = ({ x }) => x < 845;
  assert.equal(
    draw({ sensor: { tube: true }, overlapsLiveContact: outward }).labels
      .length,
    0,
  );
  m[12] = 0.99;
  assert.equal(
    draw({ overlapsLiveContact: ({ x }) => x < 990 }).labels.length,
    0,
  );
  m[12] = 0;
  assert.equal(
    draw({ cameraHeight: 65_000, overlapsLiveContact: panel }).labels.length,
    0,
  );
});

async function descent(
  t,
  {
    detail,
    tier = 'low',
    profile = 'constrained',
    latency = 340,
    destination = CITY,
  } = {},
) {
  const { LayerLifecycle } = await import('../../data/lifecycle.js');
  const { createSmartLayersController } =
    await import('../../smartLayers/controller.js');
  t.mock.timers.enable({
    apis: ['Date', 'setTimeout', 'setInterval'],
    now: Date.now(),
  });
  let ctrl, manager;
  t.after(async () => {
    ctrl?.destroy();
    await manager?.destroyLayer('transit');
  });
  const at = { ...destination, height: 12_000_000 };
  const reads = [],
    snapshots = [];
  const app = setup(t, {
    at,
    init: false,
    source: activitySource({
      requestActivity(area, { signal }) {
        reads.push({ area, signal });
        return new Promise((resolve) =>
          setTimeout(() => {
            const value = answer();
            if (destination !== CITY)
              value.cells[0] = [destination.lat, destination.lon, 'bus', 17];
            if (area.radiusNm === 2) value.cells.pop();
            resolve(value);
          }, latency),
        );
      },
      requestSnapshot(feed) {
        snapshots.push(feed);
        return detail && feed === 'mbta'
          ? detail.promise
          : Promise.resolve(emptySnapshot(feed));
      },
    }),
  });
  manager = new LayerLifecycle(app.viewer);
  manager.register(app.layer);
  const events = new Map();
  const camera = {
    pose: () => at,
    viewRectangle: () => null,
    flying: false,
    on(name, fn) {
      events.set(name, fn);
      return () => events.delete(name);
    },
  };
  ctrl = createSmartLayersController({
    manager,
    camera,
    displayQuality: { preset: tier, resolved: tier },
    profile: () => profile,
    storage: null,
    reducedMotion: true,
  });
  const advance = async (ms) => {
    t.mock.timers.tick(ms);
    await flush(1);
  };
  return { app, manager, camera, events, at, reads, snapshots, advance, ctrl };
}

for (const supersede of [false, true]) {
  test(
    'an explicit enable restores full Transit after Auto stops' +
      (supersede ? ' and an off request is superseded' : ''),
    async (t) => {
      const { app, manager, ctrl, at, advance, snapshots } = await descent(t);
      at.height = 1_000;
      await advance(2400);
      await flush();
      assert.ok(ctrl.isAuto('transit'));
      const { activity, ingestion } = app.parts();
      assert.equal(ingestion.effectiveVehicleCap(), 300);
      const reads = snapshots.length;
      ctrl.setEnabled(false);
      assert.equal(activity.released, true);
      assert.equal(activity.automaticPresentation, true);
      assert.equal(ingestion.effectiveVehicleCap(), 300);
      assert.equal(snapshots.length, reads);
      const off =
        supersede && manager.setEnabled('transit', false, { origin: 'user' });
      const accepted = manager.setEnabled('transit', true, { origin: 'voice' });
      if (off) assert.equal(await off, false);
      assert.equal(await accepted, true);
      assert.equal(activity.released, false);
      assert.equal(activity.automaticPresentation, false);
      assert.equal(app.state()._volumeCap, null);
      assert.equal(ingestion.effectiveVehicleCap(), 15_000);
      ctrl.setEnabled(true);
      await advance(2400);
      assert.ok(ctrl.getState().sessionLockedOn.includes('transit'));
      assert.equal(ctrl.isAuto('transit'), false);
      assert.equal(activity.automaticPresentation, false);
      assert.equal(app.state()._volumeCap, null);
    },
  );
}

test('a superseded enable never promotes released Transit or starts a manual poll', async (t) => {
  const { app, manager, ctrl, at, advance, snapshots } = await descent(t);
  at.height = 1_000;
  await advance(2400);
  await flush();
  assert.ok(ctrl.isAuto('transit'));
  ctrl.setEnabled(false);
  const ownership = t.mock.method(app.layer, 'setAutoManaged');
  const before = snapshots.length;
  const on = manager.setEnabled('transit', true, { origin: 'voice' });
  const off = manager.setEnabled('transit', false, { origin: 'user' });
  assert.equal(await on, false);
  assert.equal(await off, true);
  await flush();
  assert.equal(ownership.mock.callCount(), 0);
  assert.equal(snapshots.length, before);
  assert.equal(app.parts().activity.released, false);
  assert.equal(app.state()._volumeCap, null);
  assert.equal(manager.isEnabled('transit'), false);
});

test('a continuous descent can show one authorized count before the manager starts transit and keeps it on admission', async (t) => {
  const { app, manager, camera, events, at, reads, snapshots, advance } =
    await descent(t);
  await advance(2400);
  assert.equal(reads.length, 0);
  camera.flying = true;
  events.get('moveStart')();
  for (let i = 1; i <= 180; i++) {
    at.height = 12_000_000 * (1 / 40) ** (i / 180);
    events.get('changed')();
    await advance(17);
  }
  assert.equal(reads.length, 1);
  assert.equal(reads[0].signal.aborted, false);
  assert.equal(snapshots.length, 0);
  assert.equal(manager.isEnabled('transit'), false);
  assert.equal(manager.layers.get('transit').initialized, false);
  assert.equal(app.state()._maintenanceTimer == null, true);
  assert.deepEqual(app.calls.credits, ['transit-mbta']);
  assert.ok(app.calls.active && app.layer.presentingActivity());
  const painter = app.calls.painter;
  const m = new Float64Array(16);
  m[15] = 1;
  const labels = [];
  const ctx = new Proxy(
    {
      fillText(label) {
        labels.push(label);
      },
    },
    { get: (o, k) => o[k] ?? (() => {}) },
  );
  painter({
    ctx,
    width: 1000,
    height: 600,
    viewProjectionMatrix: m,
    cameraHeight: at.height,
  });
  assert.ok(labels.length > 0);
  app.input.tap({ x: 500, y: 300 });
  assert.equal(app.flights.length, 1, 'the temporary count accepts taps');
  camera.flying = false;
  events.get('moveEnd')();
  await advance(1600);
  await flush();
  assert.ok(manager.isEnabled('transit'));
  assert.equal(app.layer.getStats().count, 25);
  assert.equal(app.layer.presentingActivity(), false);
  assert.equal(reads.length, 1);
  assert.equal(snapshots.length, 0);
  assert.equal(app.calls.painter, painter);
  assert.deepEqual(app.calls.credits, ['transit-mbta']);
  painter({
    ctx,
    width: 1000,
    height: 600,
    viewProjectionMatrix: m,
    cameraHeight: at.height,
  });
  app.input.tap({ x: 500, y: 300 });
  assert.equal(
    app.flights.length,
    2,
    'exactly one tap handler survives adoption',
  );
  await manager.setEnabled('transit', false);
  assert.equal(app.calls.painter, null);
});

test('revoking a prepared area drops temporary paint, attribution work and hit testing without fleet startup', async (t) => {
  const app = setup(t, {
    at: CITY,
    altitude: 300_000,
    init: false,
    source: activitySource(),
  });
  const owner = new AbortController();
  const options = { viewer: app.viewer, signal: owner.signal, tier: 'low' };
  const warmed = await app.layer.prepareActivity({
    point: CITY,
    heightM: 300_000,
    signal: owner.signal,
  });
  assert.ok(
    !app.layer.presentActivity({ ...warmed }, options),
    'only the validated answer can be published',
  );
  assert.ok(app.layer.presentActivity(warmed, options));
  assert.ok(app.calls.painter);
  owner.abort();
  assert.equal(app.calls.painter, null);
  assert.equal(app.layer.presentingActivity(), false);
  assert.ok(!app.layer.presentActivity(warmed, options));
  assert.deepEqual(app.calls.credits, ['transit-mbta']);
  assert.equal(app.state()._viewer, null);
  assert.equal(app.state()._activeFeeds.size, 0);
});

test('a cold uninterrupted approach refines the area twice and waits for a visible replacement', async (t) => {
  const detail = deferred();
  const { app, manager, camera, events, at, reads, snapshots, advance, ctrl } =
    await descent(t, { detail });
  app.calls.floor = 12;
  await advance(200);
  camera.flying = true;
  events.get('moveStart')();
  let paint;
  const m = new Float64Array(16);
  m[15] = 1;
  const labels = [];
  const ctx = new Proxy(
    {
      fillText(label) {
        labels.push(label);
      },
    },
    { get: (o, k) => o[k] ?? (() => {}) },
  );
  function expectCount() {
    labels.length = 0;
    assert.equal(app.calls.painter, paint);
    assert.ok(app.calls.active);
    paint({
      ctx,
      width: 1000,
      height: 600,
      viewProjectionMatrix: m,
      cameraHeight: at.height,
    });
    assert.ok(
      labels.length > 0,
      'one measured group remains visible at ' + at.height,
    );
  }
  for (let i = 1; i <= 360; i++) {
    at.height = 12_000_000 * (1 / 6000) ** (i / 360);
    events.get('changed')();
    await advance(17);
    if (!paint && app.calls.active) paint = app.calls.painter;
    if (at.height <= 800_000)
      assert.ok(paint, 'already visible at regional arrival');
    if (paint) expectCount();
  }
  assert.deepEqual(
    reads.map(({ area }) => area.radiusNm),
    [120, 12, 2],
  );
  assert.ok(reads.every(({ signal }) => !signal.aborted));
  assert.equal(snapshots.length, 0);
  assert.equal(manager.layers.get('transit').initialized, false);
  assert.ok(app.layer.presentingActivity());
  camera.flying = false;
  events.get('moveEnd')();
  for (let i = 0; i < 20; i++) {
    await advance(100);
    expectCount();
  }
  assert.equal(snapshots.filter((id) => id === 'mbta').length, 1);
  assert.equal(app.layer.presentingActivity(), false);
  assert.equal(app.layer.activityCoverage().overview, false);
  assert.ok(app.layer.activityCoverage().detailFeedIds.has('mbta'));
  const now = Date.now();
  detail.resolve(
    Response.json({
      feedId: 'mbta',
      name: 'Local',
      fetchedAt: now,
      feedTimestamp: null,
      version: '2.0',
      entityCount: 1,
      truncated: false,
      count: 1,
      vehicles: [
        {
          id: '42',
          ...CITY,
          timestamp: Math.floor(now / 1000),
          timestampSource: 'vehicle',
          routeId: '1',
        },
      ],
    }),
  );
  await flush();
  assert.equal(app.state()._vehicles.size, 1);
  expectCount();
  await advance(300);
  assert.ok([...app.state()._visible].some((entry) => entry.marker.show));
  assert.equal(app.calls.active, false);
  assert.ok(manager.isEnabled('transit'));
  assert.equal(reads.length, 3);
  app.input.tap({ x: 500, y: 300 });
  assert.equal(
    app.flights.length,
    0,
    'the retired count cannot capture another tap',
  );
  const previous = snapshots.length;
  ctrl.destroy();
  await flush();
  assert.equal(
    snapshots.length,
    previous,
    'releasing Auto cannot start a full fleet poll',
  );
  assert.equal(app.state()._volumeCap.maxVehicles, 300);
  assert.equal(app.state()._volumeCap.maxTerrainEntries, 3000);
  await manager.setEnabled('transit', false);
  assert.equal(app.state()._volumeCap, null);
});

test('a pre-funded vehicle cap controls automatic detail without opening a fleet on a summary-only budget', async (t) => {
  const location = { ...CITY, height: 320_000 };
  const reads = [];
  const snapshots = [];
  const app = setup(t, {
    at: location,
    source: activitySource({
      async requestActivity(area) {
        reads.push(area.radiusNm);
        return answer();
      },
      async requestSnapshot(feed) {
        snapshots.push(feed);
        return emptySnapshot(feed);
      },
    }),
  });
  const full = { summaryOnly: true, compact: false };
  const funded = { maxVehicles: 300, maxTerrainEntries: 3000, compact: false };
  app.layer.setAutoManaged(true);
  app.layer.setVolumeCap(full);
  app.layer.enable(app.viewer);
  await app.layer.update();
  location.height = 2800;
  app.parts().viewport.runProximityCheck();
  await app.layer.update();
  assert.deepEqual(reads, [120, 2]);
  assert.equal(app.layer.getStats().count, 25);
  assert.equal(snapshots.length, 0);
  assert.equal(app.state()._maintenanceTimer, null);
  app.layer.setVolumeCap(funded);
  await flush();
  assert.equal(app.parts().ingestion.effectiveVehicleCap(), 300);
  assert.deepEqual(
    snapshots.filter((id) => id === 'mbta'),
    ['mbta'],
  );
  assert.ok(app.state()._maintenanceTimer != null);
  app.layer.setVolumeCap(full);
  await flush();
  assert.equal(app.state()._activeFeeds.size, 0);
  assert.equal(app.state()._maintenanceTimer, null);
  assert.equal(app.layer.getStats().count, 25);
  app.layer.setAutoManaged(false, { promote: true });
  app.layer.setVolumeCap(null);
  await flush();
  assert.equal(app.parts().ingestion.effectiveVehicleCap(), 15_000);
  assert.ok(app.layer.activityCoverage().detailFeedIds.has('mbta'));
});

for (const [next, latencies] of [
  [{ lat: 43.6532, lon: -79.3832 }, [120, 520, 900, 1200, 1600]],
  [{ lat: 43.774, lon: -79.414 }, [120, 520, 900]],
])
  for (const latency of latencies) {
    const downtown = next.lat === 43.6532;
    test(
      'an owned regional count follows a continuous intercity approach ' +
        (downtown ? 'downtown' : 'away from the hub') +
        ' with ' +
        latency +
        ' ms responses',
      async (t) => {
        t.mock.timers.enable({
          apis: ['Date', 'setTimeout', 'setInterval'],
          now: 1_800_000_000_000,
        });
        const at = { ...CITY, height: 300_000 };
        const reads = [],
          polls = [];
        const app = setup(t, {
          at,
          source: activitySource({
            requestActivity(area, { signal }) {
              reads.push({ ...area, signal, wall: Date.now() });
              return new Promise((resolve) =>
                setTimeout(() => {
                  const toronto = containsActivityArea(area, next, 0);
                  const cells = toronto
                    ? [[next.lat, next.lon, 'bus', 43]]
                    : containsActivityArea(area, CITY, 0)
                      ? answer().cells
                      : [];
                  resolve({
                    atMs: Date.now(),
                    cells,
                    feeds: cells.length
                      ? [toronto ? 'ttc-toronto' : 'mbta']
                      : [],
                  });
                }, latency),
              );
            },
            requestSnapshot(id) {
              polls.push(id);
              return emptySnapshot(id);
            },
          }),
        });
        const advance = async (ms) => {
          t.mock.timers.tick(ms);
          await flush(1);
        };
        app.layer.setAutoManaged(true);
        app.layer.enable(app.viewer);
        await advance(latency);
        assert.equal(app.layer.getStats().count, 25);
        const start = Date.now();
        for (let i = 1; i <= 180; i++) {
          const x = i / 180,
            f = x * x * (3 - 2 * x);
          at.lat = CITY.lat + (next.lat - CITY.lat) * f;
          at.lon = CITY.lon + (next.lon - CITY.lon) * f;
          at.height = 300_000 * (950 / 300_000) ** x;
          app.parts().viewport.onCameraChanged();
          await advance(33);
        }
        assert.equal(polls.length, 0);
        const land = Date.now();
        if (downtown && latency <= 520)
          assert.equal(app.layer.getStats().count, 43);
        for (let i = 0; i < 25; i++) await advance(50);
        const destReads = reads.filter((r) => containsActivityArea(r, next, 0));
        assert.ok(
          destReads.length > 0 &&
            destReads[0].wall < land + (downtown ? 0 : 400),
          JSON.stringify(reads),
        );
        assert.ok(
          reads.length <= 6,
          'bounded requests despite 180 camera events',
        );
        assert.ok(polls.includes('ttc-toronto'));
        assert.equal(app.layer.getStats().count, 43, JSON.stringify(reads));
        assert.ok(app.calls.credits.includes('transit-ttc-toronto'));
        assert.ok(Date.now() - start < 7200);
      },
    );
  }

for (const ending of ['visible detail', 'diversion', 'disable']) {
  test('an in-flight city replacement cannot survive ' + ending, async (t) => {
    t.mock.timers.enable({
      apis: ['Date', 'setTimeout', 'setInterval'],
      now: 1_800_000_000_000,
    });
    const at = { ...CITY, height: 300_000 };
    const replacement = deferred();
    let signal;
    const app = setup(t, {
      at,
      source: activitySource({
        async requestActivity(area, options) {
          if (area.lon > -74) return answer();
          signal = options.signal;
          return replacement.promise;
        },
      }),
    });
    const advance = async (ms) => {
      t.mock.timers.tick(ms);
      await flush();
    };
    app.layer.setAutoManaged(true);
    app.layer.enable(app.viewer);
    await app.layer.update();
    Object.assign(at, { lat: 43.6532, lon: -79.3832, height: 3000 });
    for (let i = 0; i < 4; i++) {
      app.parts().viewport.onCameraChanged();
      await advance(120);
    }
    assert.ok(signal && !signal.aborted);
    await advance(340);
    assert.ok(
      !signal.aborted,
      'a relevant arrival survives the first detail request',
    );
    if (ending === 'visible detail') {
      const marker = { marker: { show: true } };
      app.state()._visible.add(marker);
      app.parts().activity.detailReady();
      app.state()._visible.delete(marker);
    } else if (ending === 'diversion') {
      at.lat = 0;
      at.lon = 0;
      app.parts().viewport.runProximityCheck();
    } else app.layer.disable(app.viewer);
    assert.equal(signal.aborted, true);
    replacement.resolve({
      atMs: Date.now(),
      feeds: ['ttc-toronto'],
      cells: [[43.6532, -79.3832, 'bus', 43]],
    });
    await flush();
    assert.ok(!app.calls.active);
    assert.notEqual(app.layer.getStats().count, 43);
  });
}

test('an interrupted handoff can still acquire street scale without extending the original expiry', async (t) => {
  t.mock.timers.enable({
    apis: ['Date', 'setTimeout', 'setInterval'],
    now: 1_800_000_000_000,
  });
  const pending = deferred();
  const at = { ...CITY, height: 300_000 };
  const reads = [];
  const app = setup(t, {
    at,
    source: activitySource({
      async requestActivity(area) {
        reads.push(area.radiusNm);
        const result = answer();
        if (area.radiusNm === 2) result.cells.pop();
        return result;
      },
      requestSnapshot: () => pending.promise,
    }),
  });
  const advance = async (ms) => {
    t.mock.timers.tick(ms);
    await flush();
  };
  app.layer.setAutoManaged(true);
  app.layer.enable(app.viewer);
  await app.layer.update();
  at.height = 40_000;
  app.parts().viewport.onCameraChanged();
  await advance(340);
  assert.equal(app.layer.getStats().count, 25);
  await advance(1100);
  at.height = 900;
  app.parts().viewport.onCameraChanged();
  await advance(50);
  assert.deepEqual(reads, [120, 12, 2]);
  assert.equal(app.layer.getStats().count, 17);
  assert.equal(app.calls.active, true);
  await advance(340);
  await advance(6320);
  assert.equal(app.calls.active, true);
  await advance(200);
  assert.equal(app.calls.active, false);
  pending.resolve(emptySnapshot('mbta'));
  await flush();
});

test('a late city response refines at the final height after the last camera event', async (t) => {
  t.mock.timers.enable({
    apis: ['Date', 'setTimeout', 'setInterval'],
    now: 1_800_000_000_000,
  });
  const pending = deferred();
  const at = { ...CITY, height: 300_000 };
  const reads = [];
  const app = setup(t, {
    at,
    source: activitySource({
      async requestActivity(area) {
        reads.push(area.radiusNm);
        if (area.radiusNm < 120)
          await new Promise((resolve) => setTimeout(resolve, 900));
        const result = answer();
        if (area.radiusNm === 2) result.cells.pop();
        return result;
      },
      requestSnapshot: () => pending.promise,
    }),
  });
  const advance = async (ms) => {
    t.mock.timers.tick(ms);
    await flush();
  };
  app.layer.setAutoManaged(true);
  app.layer.enable(app.viewer);
  await app.layer.update();
  at.height = 40_000;
  app.parts().viewport.onCameraChanged();
  await advance(400);
  for (let i = 1; i <= 12; i++) {
    at.height = 40_000 * (900 / 40_000) ** (i / 12);
    app.parts().viewport.onCameraChanged();
    await advance(33);
  }
  assert.deepEqual(reads, [120, 12]);
  await advance(150);
  assert.deepEqual(reads, [120, 12, 2]);
  await advance(900);
  assert.equal(app.layer.getStats().count, 17);
  assert.equal(app.calls.active, true);
  await advance(6400);
  assert.equal(app.calls.active, true);
  await advance(200);
  assert.equal(app.calls.active, false);
  pending.resolve(emptySnapshot('mbta'));
  await flush();
});

test('a settled long pan re-ranks a clipped fleet before the next periodic poll and coalesces return visits', async (t) => {
  t.mock.timers.enable({
    apis: ['Date', 'setTimeout', 'setInterval'],
    now: 1_800_000_000_000,
  });
  const location = { ...CITY, height: 3000 };
  const polls = [];
  const app = setup(t, {
    at: location,
    source: activitySource({
      async requestSnapshot(feedId) {
        if (feedId !== 'mbta') return emptySnapshot(feedId);
        polls.push(Date.now());
        const vehicles = Array.from({ length: 600 }, (_, i) => ({
          id: String(i),
          routeId: '1',
          lat: CITY.lat + (i >= 300 ? 0.3 : 0),
          lon: CITY.lon,
          timestamp: Math.floor(Date.now() / 1000),
          timestampSource: 'vehicle',
        }));
        return Response.json({
          feedId,
          name: 'Local',
          fetchedAt: Date.now(),
          vehicles,
          count: vehicles.length,
        });
      },
    }),
  });
  app.layer.setAutoManaged(true);
  app.layer.setVolumeCap({
    maxVehicles: 300,
    maxTerrainEntries: 3000,
    compact: true,
  });
  app.layer.enable(app.viewer);
  await app.layer.update();
  const local = () =>
    [...app.state()._vehicles.values()].filter(
      (v) => Math.abs(v.record.lat - location.lat) < 0.01,
    ).length;
  const advance = async (ms) => {
    t.mock.timers.tick(ms);
    await flush();
  };
  const pan = (offset) => {
    location.lat = CITY.lat + offset;
    app.parts().viewport.onCameraChanged();
  };
  assert.equal(local(), 300);
  pan(0.003);
  await advance(500);
  assert.equal(polls.length, 1, 'small motions reuse the ranking');
  for (let i = 1; i <= 10; i++) {
    pan(0.03 * i);
    await advance(40);
  }
  assert.equal(polls.length, 1, 'no fleet reads during motion');
  await advance(340);
  assert.equal(polls.length, 2);
  assert.equal(local(), 300);
  pan(0);
  await advance(400);
  pan(0.3);
  await advance(400);
  pan(0);
  await advance(400);
  assert.equal(polls.length, 2, 'a reversal cannot burst full-feed reads');
  await advance(4000);
  assert.equal(polls.length, 3);
  assert.equal(local(), 300);
  pan(0.3);
  await advance(400);
  app.layer.disable(app.viewer);
  await advance(5500);
  assert.equal(polls.length, 3, 'disable drops pending retargeting');
});

test('overlapping clipped feeds share a pan budget and catch up at the latest focus', async (t) => {
  t.mock.timers.enable({
    apis: ['Date', 'setTimeout', 'setInterval'],
    now: 1_800_000_000_000,
  });
  const at = { ...CITY, height: 3000 };
  const polls = [];
  const app = setup(t, {
    at,
    source: activitySource({
      async requestSnapshot(id) {
        polls.push({ id, wall: Date.now(), lat: at.lat });
        const vehicles = Array.from({ length: 50 }, (_, i) => ({
          id: String(i),
          routeId: '1',
          lat: CITY.lat + (i % 10) * 0.045,
          lon: CITY.lon,
          timestamp: Math.floor(Date.now() / 1000),
          timestampSource: 'vehicle',
        }));
        return Response.json({
          feedId: id,
          fetchedAt: Date.now(),
          vehicles,
          count: vehicles.length,
        });
      },
    }),
  });
  const base = TRANSIT_ENABLED_FEEDS.find((f) => f.id === 'mbta');
  app.state()._catalogFeeds = [3, 0, 2, 1].map((i) => ({
    ...base,
    id: 'local-' + i,
    center: { ...CITY, lon: CITY.lon + i * 0.01 },
    loadRadiusKm: 90,
  }));
  app.layer.setAutoManaged(true);
  app.layer.setVolumeCap({
    maxVehicles: 10,
    maxTerrainEntries: 100,
    compact: true,
  });
  app.layer.enable(app.viewer);
  await app.layer.update();
  assert.equal(polls.length, 4);
  polls.length = 0;
  async function advance(ms) {
    t.mock.timers.tick(ms);
    await flush();
  }
  for (let i = 1; i <= 7; i++) {
    at.lat = CITY.lat + i * 0.045;
    app.parts().viewport.onCameraChanged();
    await advance(400);
    if (i === 1) {
      assert.deepEqual(
        polls.map((p) => p.id),
        ['local-0', 'local-1'],
      );
      assert.ok(
        [...app.state()._vehicles.values()].some(
          (e) => Math.abs(e.record.lat - at.lat) < 0.001,
        ),
      );
    }
    for (let j = 0; j < 10; j++) await advance(400);
  }
  const count = polls.length;
  assert.ok(count <= 16, JSON.stringify(polls));
  assert.equal(new Set(polls.map((p) => p.id)).size, 4);
  for (let i = 2; i < count; i++)
    assert.ok(polls[i].wall - polls[i - 2].wall >= 4000);
  for (let i = 0; i < 20; i++) await advance(400);
  assert.ok(polls.length <= count + 2);
  for (const id of app.state()._activeFeeds.keys()) {
    assert.equal(polls.findLast((p) => p.id === id)?.lat, at.lat);
  }
  const settled = polls.length;
  await advance(12_000);
  assert.equal(
    polls.length,
    settled,
    'a parked camera stops spending its pan budget',
  );
});

test('uncapped and entirely admitted fleets do not refresh on camera arrival', async (t) => {
  const location = { ...CITY, height: 3000 };
  const polls = [];
  const app = setup(t, {
    at: location,
    source: activitySource({
      async requestSnapshot(feedId) {
        if (feedId === 'mbta') polls.push(feedId);
        return emptySnapshot(feedId);
      },
    }),
  });
  app.layer.setAutoManaged(true);
  app.layer.enable(app.viewer);
  await app.layer.update();
  location.lat += 0.3;
  app.parts().viewport.runProximityCheck();
  app.layer.setVolumeCap({ maxVehicles: 300, compact: true });
  location.lat -= 0.3;
  app.parts().viewport.runProximityCheck();
  await flush();
  assert.equal(polls.length, 1);
});

test('a summary budget preserves only existing selected and ridden vehicles until release', async (t) => {
  const polls = [];
  const app = setup(t, {
    at: { ...CITY, height: 2500 },
    source: activitySource({
      async requestActivity() {
        return answer();
      },
      async requestSnapshot(feedId) {
        polls.push(feedId);
        if (feedId !== 'mbta') return emptySnapshot(feedId);
        const fetchedAt = Date.now();
        const vehicles = Array.from({ length: 10 }, (_, i) => ({
          ...CITY,
          id: String(i),
          routeId: '1',
          timestamp: Math.floor(fetchedAt / 1000),
          timestampSource: 'vehicle',
        }));
        return Response.json({
          feedId,
          name: 'Local',
          fetchedAt,
          vehicles,
          count: vehicles.length,
        });
      },
    }),
  });
  app.layer.setAutoManaged(true);
  app.layer.setVolumeCap({ maxVehicles: 300, maxTerrainEntries: 3000 });
  app.layer.enable(app.viewer);
  await app.layer.update();
  const state = app.state();
  const keys = [...state._vehicles.keys()];
  assert.equal(keys.length, 10);
  state._selectedKey = keys[7];
  state._cockpitSubjectKey = keys[9];
  app.layer.setVolumeCap({ summaryOnly: true, maxTerrainEntries: 20 });
  assert.deepEqual([...state._vehicles.keys()], [keys[7], keys[9]]);
  polls.length = 0;
  await app.layer.update();
  assert.deepEqual(polls, ['mbta']);
  assert.deepEqual([...state._vehicles.keys()], [keys[7], keys[9]]);
  state._selectedKey = null;
  await app.layer.update();
  assert.deepEqual([...state._vehicles.keys()], [keys[9]]);
  state._cockpitSubjectKey = null;
  await app.layer.update();
  assert.equal(state._vehicles.size, 0);
  assert.equal(state._activeFeeds.size, 0);
  assert.equal(app.parts().ingestion.effectiveVehicleCap(), 0);
  assert.equal(app.layer.getStats().count, 25);
});

test('a second movement during the first vehicle poll keeps the adopted count and that poll', async (t) => {
  const detail = deferred();
  t.after(() => detail.resolve(emptySnapshot('mbta')));
  const { at, camera, events, app, advance, manager, snapshots } =
    await descent(t, { detail });
  await advance(300);
  camera.flying = true;
  events.get('moveStart')();
  for (let i = 1; i <= 180; i++) {
    at.height = 12_000_000 * (1 / 6000) ** (i / 180);
    events.get('changed')();
    await advance(33);
  }
  const painter = app.calls.painter;
  camera.flying = false;
  events.get('moveEnd')();
  for (let i = 0; i < 15; i++) await advance(100);
  assert.ok(app.calls.active);
  assert.equal(app.layer.presentingActivity(), false);
  assert.ok(app.state()._inFlight.has('mbta'));
  camera.flying = true;
  events.get('moveStart')();
  for (let i = 1; i <= 12; i++) {
    at.height = 2000 - i * 100;
    events.get('changed')();
    app.parts().viewport.onCameraChanged();
    await advance(100);
    assert.equal(manager.isEnabled('transit'), true);
    assert.equal(app.calls.painter, painter);
    assert.equal(app.calls.active, true);
    assert.ok(app.state()._inFlight.has('mbta'));
  }
  assert.equal(snapshots.filter((feed) => feed === 'mbta').length, 1);
  assert.equal(app.layer.getStats().count, 17);
  detail.resolve(emptySnapshot('mbta'));
  await advance(100);
  await advance(7900);
  assert.ok(!app.calls.active, 'a second move cannot renew the handoff');
});

test('a visible 3D vehicle can replace a group even after its flat marker is hidden', async (t) => {
  const at = { ...CITY, height: 105_000 };
  const app = setup(t, { at, source: activitySource() });
  app.layer.setAutoManaged(true);
  app.layer.enable(app.viewer);
  await app.layer.update();
  assert.equal(app.layer.getStats().count, 25);
  at.height = 2_000;
  app.parts().viewport.runProximityCheck();
  const vehicle = { marker: { show: false }, modelOwnsVisual: false };
  app.state()._visible.add(vehicle);
  app.parts().activity.detailReady();
  assert.ok(
    app.calls.active,
    'a vehicle with neither visual cannot replace the group',
  );
  vehicle.modelOwnsVisual = true;
  app.parts().activity.detailReady();
  app.state()._visible.delete(vehicle);
  assert.equal(app.calls.active, false);
});

test('a real overview in the transition band stays compact on adoption and expires once on an empty detail handoff', async (t) => {
  t.mock.timers.enable({
    apis: ['Date', 'setTimeout', 'setInterval'],
    now: Date.now(),
  });
  const at = { ...CITY, height: 105_000 };
  const app = setup(t, { at, init: false, source: activitySource() });
  const owner = new AbortController();
  const warmed = await app.layer.prepareActivity({
    point: CITY,
    heightM: at.height,
    signal: owner.signal,
  });
  assert.ok(
    app.layer.presentActivity(warmed, {
      viewer: app.viewer,
      signal: owner.signal,
    }),
  );
  at.height = 82_000;
  app.layer.init(app.viewer);
  app.layer.setAutoManaged(true);
  app.layer.enable(app.viewer);
  owner.abort();
  await flush();
  assert.ok(app.layer.activityCoverage().overview);
  assert.equal(app.layer.getStats().count, 25);
  assert.equal(app.state()._activeFeeds.size, 0);
  at.height = 48_000;
  app.parts().viewport.runProximityCheck();
  await flush();
  assert.ok(app.layer.activityCoverage().detailFeedIds.has('mbta'));
  assert.ok(app.calls.active);
  t.mock.timers.tick(7_900);
  app.parts().viewport.runProximityCheck();
  assert.ok(app.calls.active);
  t.mock.timers.tick(101);
  assert.equal(
    app.calls.active,
    false,
    'another camera check cannot renew the deadline',
  );
});

test('a refused credit prevents a preview, a count and a successful arrival', async (t) => {
  const app = setup(t, {
    at: CITY,
    altitude: 300_000,
    source: activitySource(),
  });
  app.calls.allowCredit = false;
  const owner = new AbortController();
  const warmed = await app.layer.prepareActivity({
    point: CITY,
    heightM: 300_000,
    signal: owner.signal,
  });
  assert.equal(
    app.layer.presentActivity(warmed, {
      viewer: app.viewer,
      signal: owner.signal,
    }),
    false,
  );
  assert.ok(!app.calls.painter);
  app.layer.setAutoManaged(true);
  app.layer.enable(app.viewer);
  await app.layer.update();
  assert.equal(app.layer.getStats().count, 0);
  assert.ok(app.layer.getStats().error);
  assert.ok(!app.calls.active);
  app.calls.allowCredit = true;
  await app.layer.update();
  assert.equal(app.layer.getStats().count, 25);
});

test('an empty refinement clears disproven cells while preserving nearby groups outside the smaller circle', async (t) => {
  const reads = [];
  const app = setup(t, {
    at: CITY,
    init: false,
    source: activitySource({
      async requestActivity({ radiusNm }) {
        reads.push(radiusNm);
        return radiusNm === 2
          ? { atMs: Date.now(), cells: [], feeds: [] }
          : answer();
      },
    }),
  });
  const owner = new AbortController();
  const warmed = await app.layer.prepareActivity({
    point: CITY,
    heightM: 300_000,
    signal: owner.signal,
  });
  assert.ok(
    app.layer.presentActivity(warmed, {
      viewer: app.viewer,
      signal: owner.signal,
      point: CITY,
    }),
  );
  app.layer.refineActivity(39_000, () => CITY);
  await flush();
  app.layer.refineActivity(13_300, () => CITY);
  await flush();
  app.layer.refineActivity(12_000, () => CITY);
  assert.deepEqual(reads, [120, 12, 2]);
  assert.ok(app.calls.active && app.layer.presentingActivity());
  const labels = [];
  const matrix = new Float64Array(16);
  matrix[15] = 1;
  app.calls.painter({
    width: 800,
    height: 600,
    cameraHeight: 12_000,
    viewProjectionMatrix: matrix,
    ctx: new Proxy(
      { fillText: (label) => labels.push(label) },
      { get: (o, k) => o[k] ?? (() => {}) },
    ),
  });
  assert.deepEqual(labels, ['×8']);
  owner.abort();
  assert.equal(app.calls.painter, null);
});

test('a cancelled or diverted approach cannot relabel the next view with a late refinement', async (t) => {
  for (const reason of ['cancel', 'pan', 'seek', 'empty', 'fail']) {
    const gate = deferred();
    let next = CITY;
    let live = true;
    let signal;
    const app = setup(t, {
      at: CITY,
      init: false,
      source: activitySource({
        activityClock: {
          isLive: () => live,
          now: () => Date.now() - 2000,
          wallNow: Date.now,
        },
        requestActivity(area, options) {
          signal = options.signal;
          return area.radiusNm === 120
            ? Promise.resolve(answer())
            : gate.promise;
        },
      }),
    });
    const owner = new AbortController();
    const warmed = await app.layer.prepareActivity({
      point: CITY,
      heightM: 300_000,
      signal: owner.signal,
    });
    assert.ok(
      app.layer.presentActivity(warmed, {
        viewer: app.viewer,
        signal: owner.signal,
      }),
    );
    app.layer.refineActivity(39_000, () => next);
    if (reason === 'cancel') owner.abort();
    if (reason === 'pan') next = SYDNEY;
    if (reason === 'seek') live = false;
    if (reason === 'fail') gate.reject(new Error('timeout'));
    else
      gate.resolve(
        reason === 'empty'
          ? { atMs: Date.now(), cells: [], feeds: [] }
          : answer(),
      );
    await flush();
    assert.equal(signal.aborted, reason === 'cancel');
    assert.deepEqual(app.calls.credits, ['transit-mbta']);
    if (reason === 'empty') {
      assert.equal(app.calls.active, false);
      assert.equal(app.layer.presentingActivity(), false);
    }
    owner.abort();
    assert.equal(app.calls.painter, null);
    assert.equal(app.state()._activeFeeds.size, 0);
  }
});

for (const [profile, tier, frameMs, latency] of [
  ['constrained', 'low', 33, 900],
  ['constrained', 'balanced', 17, 360],
  ['constrained', 'low', 33, 450],
  ['desktop', 'balanced', 17, 120],
  ['desktop', 'balanced', 25, 300],
  ['desktop', 'high', 17, 120],
  ['constrained', 'low', 33, 1100],
  ['constrained', 'low', 33, 1400],
  ['constrained', 'low', 33, 1600],
]) {
  test(
    'a 1.3 km drift keeps the last measured area during a six-second approach (' +
      [profile, tier, frameMs, latency].join(', ') +
      ')',
    async (t) => {
      const { app, camera, events, at, reads, snapshots, advance } =
        await descent(t, { profile, tier, latency });
      await advance(200);
      camera.flying = true;
      events.get('moveStart')();
      const m = new Float64Array(16);
      m[15] = 1;
      let first, drawn;
      const ctx = new Proxy(
        {
          fillText() {
            drawn = true;
          },
        },
        { get: (o, k) => o[k] ?? (() => {}) },
      );
      for (let i = 1; i <= Math.ceil(6000 / frameMs); i++) {
        const progress = Math.min(1, (i * frameMs) / 6000);
        at.height = 12_000_000 * (1 / 60_000) ** progress;
        at.lat = CITY.lat + 0.0117 * progress;
        events.get('changed')();
        await advance(frameMs);
        if (!first && app.calls.active) first = app.calls.painter;
        if (first) {
          assert.equal(app.calls.painter, first);
          drawn = false;
          first({
            ctx,
            width: 1000,
            height: 600,
            viewProjectionMatrix: m,
            cameraHeight: at.height,
          });
          assert.ok(
            drawn,
            'measured activity should remain visible at ' + at.height,
          );
        }
      }
      assert.ok(first);
      assert.deepEqual(
        reads.map((r) => r.area.radiusNm),
        [12, 2],
      );
      assert.ok(reads.at(-1).area.lat > CITY.lat + 0.005);
      assert.equal(snapshots.length, 0);
      camera.flying = false;
      events.get('moveEnd')();
      assert.ok(app.layer.presentingActivity());
      events.get('moveStart')();
      at.lat += 0.08;
      await advance(160);
      events.get('changed')();
      assert.equal(
        app.layer.presentingActivity(),
        false,
        'a real diversion cancels',
      );
    },
  );
}

async function recordedView(
  t,
  {
    rate,
    latency,
    limit = 8,
    malformed = false,
    frameAt = answer,
    refuse,
    oversized = Infinity,
    maxFrames = () => oversized,
    refusalLatency = 0,
    lookbackMs = 1_800_000,
    paused = false,
    retry = 45,
    location = CITY,
  },
) {
  const { createWorldClock } = await import('../../time/worldClock.js');
  t.mock.timers.enable({
    apis: ['Date', 'setTimeout', 'setInterval'],
    now: 1_800_000_000_000,
  });
  const clock = createWorldClock({
    now: Date.now,
    monotonicNow: Date.now,
    requestFrame: (fn) => setTimeout(fn, 16),
    cancelFrame: clearTimeout,
  });
  const start = Date.now() - lookbackMs;
  clock.seek(start);
  if (!paused) clock.play({ rate, continuous: true });
  const reads = [];
  const app = setup(t, {
    at: location,
    altitude: 300_000,
    source: activitySource({
      activityClock: clock,
      activityHistory: () => true,
      activityFrameLimit: limit,
      requestActivity({ at, frames = 1, radiusNm, lat, lon }, { signal }) {
        reads.push({
          at,
          frames,
          signal,
          wall: Date.now(),
          radiusNm,
          lat,
          lon,
        });
        if (frames > maxFrames()) {
          const error = Object.assign(new Error('too large'), {
            reduceFrames: true,
          });
          if (!refusalLatency) throw error;
          return new Promise((_, reject) =>
            setTimeout(() => reject(error), refusalLatency),
          );
        }
        if (reads.length === refuse)
          throw Object.assign(new Error('limited'), {
            retryInSec: retry,
            rateLimited: true,
          });
        return new Promise((resolve) =>
          setTimeout(() => {
            const result = frameAt(at * 1000, radiusNm);
            if (frames > 1) {
              result.following = Array.from({ length: frames - 1 }, (_, i) =>
                frameAt((at + (i + 1) * 15) * 1000, radiusNm),
              );
              if (malformed) result.following.at(-1).atMs += 1000;
            }
            resolve(result);
          }, latency),
        );
      },
    }),
  });
  app.layer.setAutoManaged(true);
  app.layer.enable(app.viewer);
  async function step(ms = 16) {
    t.mock.timers.tick(ms);
    await flush(1);
  }
  return { app, clock, reads, step, start };
}

for (const [rate, latency, limit] of [
  [1, 120, 8],
  [10, 120, 8],
  [30, 120, 8],
  [60, 520, 8],
  [120, 120, 8],
  [120, 520, 8],
  [120, 900, 8],
  [25, 520, 1],
]) {
  test(
    'sustained ' +
      rate +
      'x playback never loses an eligible response (' +
      latency +
      ' ms, ' +
      limit +
      ' frames)',
    async (t) => {
      const { app, clock, reads, step, start } = await recordedView(t, {
        rate,
        latency,
        limit,
      });
      await step(latency);
      const sampled = new Set();
      let held = 0;
      for (let i = 0; i < 500; i++) {
        await step();
        const stats = app.layer.getStats();
        assert.equal(stats.count, 25, 'clock step ' + i);
        assert.ok(stats.lastUpdate <= clock.now(), 'no later frame shown');
        assert.ok(
          clock.now() - stats.lastUpdate <= 15_000,
          'at most one interval old',
        );
        sampled.add(stats.lastUpdate);
        if (clock.getState().buffering) held++;
      }
      assert.ok(
        sampled.size >= Math.min(12, 1 + Math.floor((rate * 8) / 15)),
        'receive every sustainable interval',
      );
      assert.ok(
        reads.every(
          (read, index) =>
            !read.signal.aborted &&
            read.frames <= limit &&
            (read.at + (read.frames - 1) * 15) * 1000 <= read.wall &&
            (!index || read.wall - reads[index - 1].wall >= 500),
        ),
      );
      if (limit === 8) {
        assert.ok(held < 5, 'a rolling buffer covers these response times');
        assert.ok(clock.now() - start > rate * 7_900);
      }
      const then = clock.now();
      app.layer.disable(app.viewer);
      assert.ok(!clock.getState().buffering);
      await step(1000);
      assert.ok(clock.now() >= then + rate * 1000, 'no residual time gate');
      clock.pause();
    },
  );
}

test('a scrub or hidden tab revokes outstanding lookahead and resumes at the actual instant', async (t) => {
  const { app, clock, reads, step, start } = await recordedView(t, {
    rate: 120,
    latency: 520,
  });
  await step(520);
  assert.ok(reads[1].at * 1000 > clock.now());
  clock.seek(start + 432_000);
  assert.equal(reads[1].signal.aborted, true);
  assert.equal(app.layer.getStats().count, 0);
  clock.pause();
  await step(160);
  assert.equal(
    reads.length,
    2,
    'a seek cannot reset the interval between reads',
  );
  await step(340);
  assert.equal(reads.at(-1).frames, 1);
  await step(520);
  assert.equal(app.layer.getStats().lastUpdate, start + 432_000);
  clock.play();
  await step(600);
  document.visibilityState = 'hidden';
  document.dispatchEvent(new Event('visibilitychange'));
  assert.ok(!clock.getState().buffering);
  const length = reads.length,
    time = clock.now();
  await step(2000);
  assert.equal(reads.length, length);
  assert.ok(clock.now() >= time + 240_000);
  document.visibilityState = 'visible';
  document.dispatchEvent(new Event('visibilitychange'));
  await step(520);
  assert.ok(app.layer.getStats().lastUpdate > time);
  assert.ok(app.layer.getStats().lastUpdate <= clock.now());
  clock.goLive();
  assert.ok(!clock.getState().buffering);
  assert.equal(app.layer.getStats().count, 0);
});

test('settling after a delayed frame never holds the clock for a page that skips the missing step', async (t) => {
  const location = { ...CITY, height: 33_500 };
  const { app, clock, reads, step } = await recordedView(t, {
    rate: 120,
    latency: 440,
    location,
  });
  for (let elapsed = 20; elapsed <= 3600; elapsed += 20) {
    if (elapsed >= 800 && elapsed <= 1500) {
      location.height = 21_500;
      app.parts().viewport.onCameraChanged();
    }
    // The free-running camera predicts past the last covered interval.
    if (elapsed === 1500) await step(250);
    await step(20);
    const { count, lastUpdate } = app.layer.getStats();
    if (count)
      assert.ok(
        lastUpdate <= clock.now() && clock.now() - lastUpdate <= 15_000,
      );
    if (reads.at(-1).at * 1000 > clock.now())
      assert.equal(clock.getState().buffering, false);
  }
  assert.equal(reads.at(-1).radiusNm, 12);
  assert.equal(app.layer.getStats().count, 25);
  assert.ok(reads.every((r, i) => !i || r.wall - reads[i - 1].wall >= 500));
  clock.pause();
});

test('an expired count disappears as soon as playback resumes after a slow size refusal', async (t) => {
  let request = 0;
  const { app, clock, reads, step } = await recordedView(t, {
    rate: 120,
    latency: 120,
    maxFrames: () => (++request === 2 ? 1 : 8),
    refusalLatency: 3100,
  });
  let heldAtBoundary = false;
  let cleared = false;
  for (let elapsed = 20; elapsed <= 4800; elapsed += 20) {
    await step(20);
    const { count, lastUpdate } = app.layer.getStats();
    if (count) {
      const age = clock.now() - lastUpdate;
      if (age === 15_000 && clock.getState().buffering) heldAtBoundary = true;
      assert.ok(age >= 0 && age <= 15_000, 'sample age ' + age);
    } else if (heldAtBoundary && !clock.getState().buffering) cleared = true;
  }
  assert.ok(heldAtBoundary, 'the eligible count stays through a bounded wait');
  assert.ok(cleared, 'the clock moves on while the next page is missing');
  assert.equal(app.layer.getStats().count, 25, 'smaller pages recover');
  assert.ok(reads.every((r, i) => !i || r.wall - reads[i - 1].wall >= 500));
  clock.pause();
});

test('a mismatched trailing sample fails the whole sequence and releases the clock', async (t) => {
  const { app, clock, reads, step } = await recordedView(t, {
    rate: 120,
    latency: 520,
    malformed: true,
  });
  await step(520);
  assert.equal(app.layer.getStats().count, 0);
  assert.ok(app.layer.getStats().error);
  assert.ok(!clock.getState().buffering);
  await step(3000);
  assert.equal(reads.length, 1);
  assert.ok(!app.calls.active);
  clock.pause();
});

test('draining buffered frames after a refusal cannot bypass the shared retry interval', async (t) => {
  const { app, clock, reads, step, start } = await recordedView(t, {
    rate: 120,
    latency: 520,
    refuse: 2,
  });
  await step(520);
  assert.equal(reads.length, 2);
  for (let i = 0; i < 50; i++) await step();
  assert.ok(
    app.layer.getStats().lastUpdate > start,
    'earlier approved samples remain usable',
  );
  for (let i = 0; i < 75; i++) await step();
  assert.equal(reads.length, 2);
  assert.equal(app.layer.getStats().count, 0);
  assert.ok(app.layer.getStats().retryInSec >= 42);
  assert.equal(clock.getState().buffering, false);
  clock.seek(start + 300_000);
  await step(200);
  assert.equal(reads.length, 2, 'a seek still respects the refusal');
  clock.pause();
});

for (const rate of [300, 600, 1800, 3600, 7200, 18000, 36000]) {
  test(
    'a ' +
      rate +
      'x cursor never waits for slow transit or requests the future',
    async (t) => {
      const { app, clock, reads, step, start } = await recordedView(t, {
        rate,
        latency: 120,
      });
      let displayed = 0;
      for (let i = 1; i <= 310; i++) {
        await step();
        assert.equal(clock.getState().buffering, false);
        assert.equal(clock.now() - start, 16 * i * rate);
        const { count, lastUpdate } = app.layer.getStats();
        if (rate > 600 && clock.now() < Date.now())
          assert.match(app.layer.getStats().coverage, /Pause replay.*600×/);
        if (count) {
          displayed++;
          assert.ok(lastUpdate <= clock.now());
          assert.ok(clock.now() - lastUpdate <= 15_000);
        }
      }
      // Above 600× a complete page would flash past in under 200 ms.
      if (rate > 600) {
        assert.equal(displayed, 0);
        assert.equal(reads.length, 0);
      } else assert.ok(displayed >= (rate === 300 ? 190 : 65));
      assert.ok(
        reads.every(
          (read, i) =>
            (read.at + (read.frames - 1) * 15) * 1000 <= read.wall &&
            (!i || read.wall - reads[i - 1].wall >= 500),
        ),
      );
      clock.pause();
      clock.seek(start + 113_000);
      await step(500);
      await step(120);
      assert.equal(app.layer.getStats().lastUpdate, start + 113_000);
    },
  );
}

for (const [latency, limit] of [
  [2700, 8],
  [520, 1],
]) {
  test(
    '120x samples usable instants when the source cannot sustain every frame (' +
      latency +
      ' ms)',
    async (t) => {
      const { app, clock, step, start, reads } = await recordedView(t, {
        rate: 120,
        latency,
        limit,
      });
      const samples = new Set();
      let waits = 0;
      for (let i = 0; i < 625; i++) {
        await step();
        if (clock.getState().buffering) waits++;
        const stats = app.layer.getStats();
        if (stats.count) {
          assert.ok(stats.lastUpdate <= clock.now());
          assert.ok(clock.now() - stats.lastUpdate <= 15_000);
          samples.add(stats.lastUpdate);
        }
      }
      assert.ok(samples.size >= 6, 'skip to the expected arrival time');
      assert.ok(waits <= 94, 'at most one initial 1.5 s wait');
      assert.ok(clock.now() - start >= 120 * 8_480);
      assert.ok(reads.length <= 21);
      clock.pause();
    },
  );
}

for (const [latency, slowdown] of [
  [360, 38],
  [450, 38],
  [900, 38],
  [900, 74],
  [900, 90],
  [900, 96],
]) {
  test(
    'an ongoing zoom at 120x keeps timely groups through slowdown at frame ' +
      slowdown +
      ' with ' +
      latency +
      ' ms replies',
    async (t) => {
      const location = { ...CITY, height: 33_500 };
      const { app, clock, reads, step } = await recordedView(t, {
        rate: 120,
        latency,
        location,
        frameAt(atMs, radiusNm) {
          return {
            ...answer(atMs),
            cells: [[CITY.lat, CITY.lon, 'bus', radiusNm]],
          };
        },
      });
      await step(latency);
      assert.equal(app.layer.getStats().count, 30);
      let held = 0,
        precise = false;
      for (let i = 0; i < 300; i++) {
        if (i < 38) {
          location.height = 33_500 - (12_000 * i) / 37;
          app.parts().viewport.onCameraChanged();
        }
        const change = [0, 13, 25, 38].indexOf(i - slowdown);
        if (change !== -1) {
          clock.setRate([60, 30, 10, 1][change]);
          clock.pause();
          clock.play({ continuous: true });
        }
        await step();
        if (clock.getState().buffering) held++;
        const { count, lastUpdate } = app.layer.getStats();
        if (count === 12) precise = true;
        assert.equal(count, precise ? 12 : 30, 'frame ' + i);
        assert.ok(
          lastUpdate <= clock.now() && clock.now() - lastUpdate <= 15_000,
          'observation age at frame ' + i,
        );
        // A late slowdown can invalidate a prediction just after it
        // starts. Allow at most one read interval and the response time
        // from that first rate change, plus a tick for each timer.
        if ((i - slowdown) * 16 >= 500 + latency + 32)
          assert.ok(
            precise,
            'a covered page must not defer the local reading at 1x',
          );
      }
      assert.ok(held * 16 <= latency, 'no repeated clock holds on slowdown');
      assert.ok(
        reads.every(
          (r, i) =>
            !i ||
            !reads[i - 1].signal.aborted ||
            r.at !== reads[i - 1].at ||
            r.radiusNm !== reads[i - 1].radiusNm,
        ),
        'keep an earlier local read across successive speed changes',
      );
      assert.ok(reads.every((r, i) => !i || r.wall - reads[i - 1].wall >= 500));
      clock.pause();
    },
  );
}

for (const pause of [true, false]) {
  test(
    'a recorded city subset stays visible during a one-step pullback ' +
      (pause ? 'and pause' : 'while playing'),
    async (t) => {
      const location = { ...CITY, height: 21_500 };
      const { app, clock, reads, step } = await recordedView(t, {
        rate: 1,
        latency: 520,
        location,
        lookbackMs: 1_806_000,
        frameAt(atMs, radiusNm) {
          return {
            ...answer(atMs),
            cells: [[CITY.lat, CITY.lon, 'bus', radiusNm]],
          };
        },
      });
      for (let i = 0; i < 80; i++) await step();
      const local = app.layer.getStats();
      assert.equal(local.count, 12);
      assert.ok(clock.now() > local.lastUpdate);
      location.lon += 0.003;
      location.height = 32_115;
      // Pause can trigger the first check of the wider view, before the
      // camera's last debounced change.
      if (pause) clock.pause();
      else app.parts().viewport.onCameraChanged();
      const cursor = Math.floor(clock.now() / 1000);
      for (let i = 0; i < 30; i++) {
        await step();
        assert.equal(app.layer.getStats().count, 12, 'step ' + i);
        assert.equal(app.layer.getStats().lastUpdate, local.lastUpdate);
        assert.ok(clock.now() - local.lastUpdate <= 15_000);
      }
      const larger = reads.find((r) => r.radiusNm === 30);
      assert.ok(
        larger,
        'request the wider area without waiting for the next interval',
      );
      assert.equal(larger.at, pause ? cursor : local.lastUpdate / 1000);
      await step(100);
      assert.equal(app.layer.getStats().count, 30);
      assert.equal(app.layer.getStats().lastUpdate, larger.at * 1000);
      assert.ok(reads.every((r, i) => !i || r.wall - reads[i - 1].wall >= 500));
      clock.pause();
      clock.seek(local.lastUpdate - 1_000);
      assert.equal(app.layer.getStats().count, 0);
    },
  );
}

test('a wider recording cannot carry an old subset away from its focus or across two scales', async (t) => {
  const location = { ...CITY, height: 21_500 };
  const { app, clock, step } = await recordedView(t, {
    location,
    latency: 120,
    rate: 1,
  });
  await step(120);
  assert.equal(app.layer.getStats().count, 25);
  location.height = 32_115;
  location.lat += 0.24;
  app.parts().viewport.runProximityCheck();
  assert.equal(
    app.layer.getStats().count,
    0,
    'the old circle misses the new focus',
  );
  location.height = 21_500;
  location.lat = CITY.lat;
  app.parts().viewport.runProximityCheck();
  for (let i = 0; i < 80; i++) await step();
  assert.equal(app.layer.getStats().count, 25);
  location.height = 100_000;
  clock.pause();
  await step();
  assert.equal(
    app.layer.getStats().count,
    0,
    'a two-step zoom needs a fresh area',
  );
});

for (const crossing of ['before', 'after']) {
  test(
    'drop uncovered groups when a pan crosses the edge ' +
      crossing +
      ' the finer request starts',
    async (t) => {
      const location = { ...CITY, height: 33_500 };
      const { app, clock, reads, step } = await recordedView(t, {
        rate: 120,
        latency: 900,
        location,
        frameAt(atMs, radiusNm) {
          return {
            ...answer(atMs),
            cells: [[CITY.lat, CITY.lon, 'bus', radiusNm]],
          };
        },
      });
      await step(900);
      app.parts().viewport.onCameraChanged();
      for (let i = 0; i < 33; i++) await step();
      // At 31 km the new 12 NM circle still fits within the 30 NM recording.
      location.height = 21_500;
      location.lat = CITY.lat + 0.282;
      app.parts().viewport.onCameraChanged();
      const bridging = reads.at(-1);
      assert.equal(bridging.radiusNm, 30);
      assert.equal(bridging.signal.aborted, false);
      await step(80);
      // Four more kilometres leave the old coverage but keep the local view.
      if (crossing === 'before') {
        location.lat = CITY.lat + 0.32;
        app.parts().viewport.onCameraChanged();
      }
      clock.setRate(30);
      // Finish the covered batch and start the finer read.
      for (let i = 0; i < 19; i++) await step();
      const local = reads.at(-1);
      assert.equal(local.radiusNm, 12);
      assert.equal(app.layer.getStats().count, 30);
      if (crossing === 'after') location.lat = CITY.lat + 0.32;
      app.parts().viewport.onCameraChanged();
      // Keep moving so the world clock is free to cross the next recorded step.
      await step(136);
      app.parts().viewport.onCameraChanged();
      assert.equal(app.layer.getStats().count, 0);
      for (let i = 0; i < 46; i++) {
        await step();
        if (i % 12 === 0) app.parts().viewport.onCameraChanged();
        assert.equal(app.layer.getStats().count, 0, 'no queued outer sample');
      }
      await step(60);
      assert.equal(local.signal.aborted, false);
      assert.equal(app.layer.getStats().count, 12);
      clock.pause();
    },
  );
}

test('a covered pullback can keep a recorded subset with its pan margin', async (t) => {
  const location = { ...CITY, height: 21_500 };
  const { app, clock, step, reads } = await recordedView(t, {
    rate: 60,
    latency: 520,
    location,
    frameAt(atMs, radiusNm) {
      return {
        ...answer(atMs),
        cells: [[CITY.lat, CITY.lon, 'bus', radiusNm]],
      };
    },
  });
  await step(520);
  location.lat += 0.08;
  for (let i = 0; i < 75; i++) {
    app.parts().viewport.onCameraChanged();
    await step();
  }
  assert.equal(app.layer.getStats().count, 15);
  location.height = 32_115;
  clock.pause();
  await step();
  assert.equal(app.layer.getStats().count, 15);
  for (let i = 0; i < 70; i++) await step();
  assert.equal(reads.at(-1).radiusNm, 30);
  assert.equal(app.layer.getStats().count, 30);
});

test('a 5 NM viewport is distinct from a 2 NM viewport with a pan margin', async (t) => {
  const location = { ...CITY, height: 9_100 };
  const { app, step, reads } = await recordedView(t, {
    rate: 1,
    paused: true,
    latency: 120,
    location,
  });
  await step(120);
  assert.equal(reads[0].radiusNm, 5);
  assert.equal(app.layer.getStats().count, 25);
  // The new focus is 4 NM away. Its 2 NM circle protrudes by 1 NM.
  location.lat += 4 / 60;
  location.height = 2_100;
  app.parts().viewport.runProximityCheck();
  assert.equal(app.layer.getStats().count, 0);
  await step(380);
  await step(120);
  assert.equal(reads.at(-1).radiusNm, 2);
  assert.equal(app.layer.getStats().count, 25);
});

test('a paused descent requests the finer grid even when the previous radius is exactly twice as large', async (t) => {
  const location = { ...CITY, height: 96_000 };
  const { app, clock, step, reads } = await recordedView(t, {
    rate: 1,
    paused: true,
    latency: 120,
    location,
    frameAt(atMs, radiusNm) {
      return {
        ...answer(atMs),
        cells: [[CITY.lat, CITY.lon, 'bus', radiusNm]],
      };
    },
  });
  await step(120);
  assert.equal(app.layer.getStats().count, 60);
  location.height = 51_000;
  app.parts().viewport.runProximityCheck();
  await step(380);
  assert.equal(app.layer.getStats().count, 60);
  await step(120);
  assert.equal(app.layer.getStats().count, 30);
  assert.deepEqual(
    reads.map((r) => r.radiusNm),
    [60, 30],
  );
  assert.equal(reads[1].at, Math.floor(clock.now() / 1000));
});

for (const [rate, tick, latency, limit] of [
  [1, 33, 900, 1],
  [1, 33, 450, 1],
  [1, 17, 120, 1],
  [1, 33, 900, 8],
  [30, 33, 900, 8],
  [60, 33, 900, 8],
  [120, 33, 900, 8],
]) {
  test(`halving the recorded radius near a step keeps coverage at ${rate}x with ${latency} ms replies and a frame limit of ${limit}`, async (t) => {
    const location = { ...CITY, height: 96_000 };
    const { app, clock, step, reads } = await recordedView(t, {
      rate,
      latency,
      limit,
      location,
      lookbackMs: 1_801_200,
      frameAt(atMs, radiusNm) {
        return {
          ...answer(atMs),
          cells: [[CITY.lat, CITY.lon, 'bus', radiusNm]],
        };
      },
    });
    await step(latency);
    assert.equal(app.layer.getStats().count, 60);
    // Exercise both a covered step still in flight and a queued one.
    if (rate === 1) assert.equal(reads[0].frames, Math.min(2, limit));
    const incoming = reads.at(-1);
    let held = 0;
    let fine = false;
    for (let ms = 0; ms < 3_600; ms += tick) {
      if (ms < 2_100) {
        location.height =
          96_000 -
          45_000 * Math.min(1, ms / 600) -
          9_000 * Math.max(0, (ms - 600) / 1_500);
        app.parts().viewport.onCameraChanged();
      } else if (ms - tick < 2_100) clock.pause();
      await step(tick);
      const { count, lastUpdate } = app.layer.getStats();
      if (count === 30) fine = true;
      assert.equal(count, fine ? 30 : 60, 'at ' + ms + ' ms');
      assert.ok(
        lastUpdate <= clock.now() && clock.now() - lastUpdate <= 15_000,
      );
      if (clock.getState().buffering) held += tick;
      if (ms >= 2_000) assert.ok(fine, 'refine before the pause');
    }
    assert.ok(held <= (rate === 120 ? tick : 0));
    assert.equal(incoming.signal.aborted, false);
    assert.equal(
      app.layer.getStats().lastUpdate,
      Math.floor(clock.now() / 1000) * 1000,
    );
    assert.ok(reads.every((r, i) => !i || r.wall - reads[i - 1].wall >= 500));
  });
}

test('a pan before a recorded descent keeps the covered group through pause', async (t) => {
  const location = { ...CITY, height: 33_500 };
  const { app, clock, step, reads } = await recordedView(t, {
    rate: 1,
    latency: 520,
    location,
    lookbackMs: 1_801_200,
    frameAt(atMs) {
      return {
        ...answer(atMs),
        cells: [[CITY.lat + 0.12, CITY.lon, 'bus', 17]],
      };
    },
  });
  await step(520);
  for (let ms = 0; ms < 3_200; ms += 16) {
    if (ms < 2_112) {
      location.lat = CITY.lat + 0.12 * Math.min(1, ms / 250);
      location.height =
        33_500 - 12_000 * Math.max(0, Math.min(1, (ms - 1_500) / 600));
      app.parts().viewport.onCameraChanged();
    } else if (ms === 2_112) clock.pause();
    await step();
    const stats = app.layer.getStats();
    assert.equal(stats.count, 17, 'lost the covered group at ' + ms);
    assert.ok(
      stats.lastUpdate <= clock.now() &&
        clock.now() - stats.lastUpdate <= 15_000,
    );
  }
  assert.ok(reads.some((r) => r.radiusNm === 33));
  assert.equal(reads.at(-1).radiusNm, 12);
  assert.equal(
    app.layer.getStats().lastUpdate,
    Math.floor(clock.now() / 1000) * 1000,
  );
  assert.ok(reads.every((r, i) => !i || r.wall - reads[i - 1].wall >= 500));
});

test('a slow pan keeps an imminent step in flight only while its focus stays covered', async (t) => {
  const location = { ...CITY, height: 33_500 };
  const { app, clock, step, reads } = await recordedView(t, {
    rate: 1,
    latency: 900,
    limit: 1,
    location,
    lookbackMs: 1_801_200,
  });
  await step(900);
  const imminent = reads.at(-1);
  assert.ok(imminent.at * 1000 > clock.now());
  for (let ms = 0; ms < 1_450; ms += 33) {
    location.lat = CITY.lat + 0.12 * Math.min(1, ms / 250);
    app.parts().viewport.onCameraChanged();
    await step(33);
    assert.ok(!imminent.signal.aborted);
    assert.equal(app.layer.getStats().count, 25);
    assert.equal(clock.getState().buffering, false);
  }
  assert.equal(imminent.at * 1000, app.layer.getStats().lastUpdate);
  const padded = reads.at(-1);
  assert.equal(padded.radiusNm, 33);
  location.lat = CITY.lat + 0.87;
  app.parts().viewport.runProximityCheck();
  assert.ok(padded.signal.aborted);
  assert.equal(app.layer.getStats().count, 0);
  clock.pause();
});

test('the next read drops the recorded pan margin without cancelling a usable response', async (t) => {
  const location = { ...CITY, height: 21500 };
  const { app, clock, step, reads } = await recordedView(t, {
    rate: 60,
    latency: 520,
    location,
  });
  await step(520);
  location.lat += 0.08;
  for (let i = 0; i < 35; i++) {
    app.parts().viewport.onCameraChanged();
    await step();
  }
  const moving = reads.at(-1);
  assert.equal(moving.radiusNm, 15);
  for (let i = 0; i < 100; i++) await step();
  assert.ok(!moving.signal.aborted);
  assert.equal(reads.at(-1).radiusNm, 12);
  assert.equal(reads.at(-1).lat, location.lat);
  assert.ok(reads.every((r, i) => !i || r.wall - reads[i - 1].wall >= 500));
  clock.pause();
});

for (const [height, shift] of [
  [3_500, 0],
  [21_500, 0.38],
]) {
  test(
    'slowing to 1x redirects a pending prediction when the previous circle cannot cover ' +
      height +
      ' m at the new focus',
    async (t) => {
      const location = { ...CITY, height: 33_500 };
      const { app, clock, step, reads } = await recordedView(t, {
        rate: 120,
        latency: 900,
        location,
      });
      await step(900);
      location.height = height;
      location.lat += shift;
      for (let i = 0; i < 36; i++) {
        app.parts().viewport.onCameraChanged();
        await step();
      }
      assert.equal(
        app.layer.getStats().count,
        0,
        'clear a different city or scale',
      );
      const prediction = reads.at(-1);
      assert.ok(prediction.at * 1000 > clock.now() + 30_000);
      clock.setRate(1);
      assert.ok(prediction.signal.aborted);
      for (let i = 0; i < 100; i++) {
        await step();
        const { lastUpdate } = app.layer.getStats();
        if (lastUpdate)
          assert.ok(
            lastUpdate <= clock.now() && clock.now() - lastUpdate <= 15_000,
          );
      }
      assert.equal(app.layer.getStats().count, 25);
      assert.ok(reads.every((r, i) => !i || r.wall - reads[i - 1].wall >= 500));
      assert.ok(
        reads.some(
          (r) =>
            !r.signal.aborted &&
            r.radiusNm === prediction.radiusNm &&
            r.at < prediction.at,
        ),
      );
      assert.equal(clock.getState().buffering, false);
      clock.pause();
    },
  );
}

for (const untilChange of [16, 128]) {
  test(
    'returning to real time replaces fast lookahead after ' +
      untilChange +
      ' ms without waiting for its future instant',
    async (t) => {
      const { app, clock, reads, step } = await recordedView(t, {
        rate: 600,
        latency: 120,
      });
      await step(untilChange);
      clock.setRate(1);
      const changedAt = clock.now();
      for (let i = 0; i < 65; i++) await step();
      const { count, lastUpdate } = app.layer.getStats();
      assert.equal(count, 25);
      assert.ok(lastUpdate <= clock.now());
      assert.ok(clock.now() - lastUpdate <= 15_000);
      assert.ok(clock.now() > changedAt);
      assert.ok(!clock.getState().buffering);
      assert.ok(reads.every((r, i) => !i || r.wall - reads[i - 1].wall >= 500));
      clock.pause();
    },
  );
}

test('very fast playback cancels prior reads and slowing down reacquires the actual cursor', async (t) => {
  const { app, clock, reads, step } = await recordedView(t, {
    rate: 120,
    latency: 520,
  });
  await step(16);
  clock.setRate(1800);
  assert.ok(reads[0].signal.aborted);
  assert.equal(clock.getState().buffering, false);
  await step(160);
  assert.equal(reads.length, 1);
  assert.match(app.layer.getStats().coverage, /Pause replay/);
  clock.setRate(1);
  const cursor = clock.now();
  for (let i = 0; i < 65; i++) await step();
  assert.equal(reads[1].at, Math.floor(cursor / 15_000) * 15);
  assert.equal(app.layer.getStats().count, 25);
  clock.pause();
});

for (const [rate, minimum] of [
  [300, 0.55],
  [600, 0.23],
]) {
  test(
    'bounded sampling keeps showing timely results throughout a ' +
      rate +
      'x scan',
    async (t) => {
      const { app, clock, reads, step } = await recordedView(t, {
        rate,
        latency: 520,
      });
      let shown = 0,
        steps = 0;
      const windows = new Set();
      while (clock.now() < Date.now() && steps < 500) {
        await step();
        assert.equal(clock.getState().buffering, false);
        steps++;
        const stats = app.layer.getStats();
        if (!stats.count) continue;
        assert.ok(stats.lastUpdate <= clock.now());
        assert.ok(clock.now() - stats.lastUpdate <= 15_000);
        shown++;
        windows.add(Math.floor(steps / 100));
      }
      assert.ok(shown >= minimum * steps);
      assert.equal(windows.size, Math.ceil(steps / 100));
      assert.ok(reads.every((r, i) => !i || r.wall - reads[i - 1].wall >= 500));
      clock.pause();
    },
  );
}

test('speeding past the capacity of a pending window releases its time hold immediately', async (t) => {
  const { app, clock, step } = await recordedView(t, {
    rate: 60,
    latency: 520,
  });
  await step(16);
  assert.equal(clock.getState().buffering, true);
  clock.setRate(600);
  const then = clock.now();
  await step(160);
  assert.equal(clock.getState().buffering, false);
  assert.equal(clock.now() - then, 600 * 160);
  assert.equal(app.layer.getStats().count, 0);
  clock.pause();
});

test('a size refusal halves subsequent batches without overlapping or bypassing pacing', async (t) => {
  const { app, clock, reads, step } = await recordedView(t, {
    rate: 120,
    latency: 130,
    oversized: 4,
  });
  await step(1);
  await step(499);
  await step(130);
  assert.deepEqual(
    reads.map((r) => r.frames),
    [8, 4],
  );
  assert.equal(app.layer.getStats().count, 25);
  for (let i = 0; i < 128; i++) await step();
  assert.ok(
    reads
      .slice(1)
      .every((read, i) => read.frames <= 4 && read.wall - reads[i].wall >= 500),
  );
  assert.equal(clock.getState().buffering, false);
  clock.pause();
});

for (const recovery of [
  'another area',
  'a distant seek',
  'the next density probe',
]) {
  test(
    'a dense recording limits only its own window and recovers on ' + recovery,
    async (t) => {
      const location = { ...CITY, height: 300_000 };
      let capacity = 1;
      const { app, clock, reads, step, start } = await recordedView(t, {
        rate: 120,
        latency: 160,
        location,
        maxFrames: () => capacity,
      });
      for (let n = 0; n < 122; n++) await step();
      assert.deepEqual(
        reads.slice(0, 4).map((r) => r.frames),
        [8, 4, 2, 1],
      );
      capacity = 8;
      if (recovery === 'another area') {
        location.height = 3000;
        app.parts().viewport.runProximityCheck();
      } else if (recovery === 'a distant seek') {
        clock.seek(start - 800_000);
        clock.play({ rate: 120, continuous: true });
      } else {
        // Keep the same geometry and cursor for the wall-time probe.
        clock.pause();
        await step(31_000);
        clock.play({ rate: 120, continuous: true });
      }
      const began = reads.length;
      let visible = 0;
      for (let i = 0; i < 300; i++) {
        await step();
        if (app.layer.getStats().count) visible++;
      }
      assert.ok(reads.slice(began).some((r) => r.frames === 8));
      assert.ok(
        visible > 245,
        'the new interval stays populated after reacquisition',
      );
      assert.ok(reads.every((r, i) => !i || r.wall - reads[i - 1].wall >= 500));
      clock.pause();
    },
  );
}

for (const [limited, delay] of [
  [false, 15],
  [true, 1],
  [true, 45],
]) {
  test(
    'automatic admission respects a ' +
      delay +
      ' second ' +
      (limited ? 'account throttle' : 'live outage') +
      ' across rewind',
    async (t) => {
      const { createWorldClock } = await import('../../time/worldClock.js');
      const { LayerLifecycle } = await import('../../data/lifecycle.js');
      const { createSmartLayersController } =
        await import('../../smartLayers/controller.js');
      t.mock.timers.enable({
        apis: ['Date', 'setTimeout', 'setInterval'],
        now: 1_800_000_000_000,
      });
      const clock = createWorldClock({ now: Date.now });
      const location = { ...CITY, height: 300_000 };
      const reads = [];
      let manager, ctrl;
      t.after(async () => {
        ctrl?.destroy();
        await manager?.destroyLayer('transit');
      });
      const app = setup(t, {
        at: location,
        init: false,
        source: activitySource({
          activityClock: clock,
          activityHistory: () => true,
          async requestActivity({ at }) {
            reads.push({ when: Date.now(), at });
            if (reads.length === 1)
              throw Object.assign(new Error('source unavailable'), {
                retryInSec: delay,
                rateLimited: limited,
              });
            return answer(at === undefined ? Date.now() : at * 1000);
          },
        }),
      });
      manager = new LayerLifecycle(app.viewer);
      manager.register(app.layer);
      ctrl = createSmartLayersController({
        manager,
        clock,
        camera: {
          pose: () => location,
          viewRectangle: () => null,
          on: () => () => {},
        },
        displayQuality: { preset: 'low', resolved: 'low' },
        profile: () => 'constrained',
        host: { exactReplay: true, timeCapable: (id) => id === 'transit' },
        storage: null,
        reducedMotion: true,
      });
      const advance = async (ms) => {
        for (let i = 0; i < ms / 100; i++) {
          t.mock.timers.tick(100);
          await flush(1);
        }
      };
      await advance(3000);
      assert.ok(reads.length > 0);
      const seek = Date.now();
      clock.seek(seek - 5 * 60_000);
      await advance(5000);
      if (limited && delay === 45) {
        assert.equal(reads.length, 1);
        await advance(40000);
      }
      const historical = reads.find((r) => r.at != null);
      assert.ok(historical, JSON.stringify(reads));
      const permitted = Math.max(
        seek,
        reads[0].when + (limited ? delay * 1000 : 0),
      );
      assert.ok(historical.when >= permitted, JSON.stringify(reads));
      assert.ok(
        historical.when <= Math.max(seek + 1500, permitted) + 400,
        JSON.stringify(reads),
      );
      if (limited && delay === 1)
        assert.equal(reads[1].when - reads[0].when, 1000);
      if (limited)
        assert.ok(
          reads.slice(1).every((r) => r.when - reads[0].when >= delay * 1000),
        );
      assert.equal(app.layer.getStats().count, 25);
    },
  );
}

test('healthy uninterrupted playback restores full batches while the cursor travels through new track windows', async (t) => {
  let capacity = 1;
  const { app, clock, reads, step } = await recordedView(t, {
    rate: 120,
    latency: 160,
    maxFrames: () => capacity,
  });
  for (let i = 0; i < 123; i++) await step();
  assert.deepEqual(
    reads.slice(0, 4).map((r) => r.frames),
    [8, 4, 2, 1],
  );
  capacity = 8;
  let good = 0;
  for (let i = 0; i < 700; i++) {
    await step();
    if (app.layer.getStats().count) good++;
    const at = app.layer.getStats().lastUpdate;
    assert.ok(!at || at <= clock.now());
  }
  assert.ok(good > 530, good + ' ticks of 700');
  assert.equal(reads.at(-1).frames, 8);
  assert.ok(reads.every((r, i) => !i || r.wall - reads[i - 1].wall >= 500));
  clock.pause();
});

test('a second dense window falls back to its known size and still recovers during the same run', async (t) => {
  let capacity = 1;
  const { app, clock, reads, step } = await recordedView(t, {
    rate: 120,
    latency: 160,
    maxFrames: () => capacity,
  });
  for (let i = 0; i < 390; i++) await step();
  assert.deepEqual(
    reads.slice(0, 4).map((r) => r.frames),
    [8, 4, 2, 1],
  );
  const later = reads.slice(4);
  assert.deepEqual(
    later.filter((r) => r.frames > 1).map((r) => r.frames),
    [8],
  );
  assert.equal(later.at(-1).frames, 1);
  capacity = 8;
  for (let i = 0; i < 380; i++) {
    await step();
    const at = app.layer.getStats().lastUpdate;
    assert.ok(!at || at <= clock.now());
  }
  assert.equal(reads.at(-1).frames, 8);
  assert.equal(app.layer.getStats().count, 25);
  assert.ok(reads.every((r, i) => !i || r.wall - reads[i - 1].wall >= 500));
  clock.pause();
});

for (const [available, minimum] of [
  [1, 80],
  [2, 200],
  [4, 600],
]) {
  test(
    'delayed size refusals preserve the clock and a working batch size of ' +
      available,
    async (t) => {
      let capacity = 1;
      const { app, clock, reads, step } = await recordedView(t, {
        rate: 120,
        latency: 160,
        lookbackMs: 45 * 60_000,
        refusalLatency: 160,
        maxFrames: () => capacity,
      });
      for (let i = 0; i < 390; i++) await step();
      assert.deepEqual(
        reads.slice(0, 4).map((r) => r.frames),
        [8, 4, 2, 1],
      );
      capacity = available;
      const resumed = reads.length;
      const began = clock.now();
      let shown = 0;
      for (let i = 0; i < 810; i++) {
        await step();
        if (available < 4) assert.equal(clock.getState().buffering, false);
        if (app.layer.getStats().count) shown++;
        const at = app.layer.getStats().lastUpdate;
        assert.ok(!at || at <= clock.now());
      }
      assert.ok(
        clock.now() - began > 810 * 16 * 115,
        'a rejected probe cannot repeatedly slow the shared clock',
      );
      const recovered = reads
        .slice(resumed)
        .findIndex((r) => r.frames === available);
      assert.ok(
        recovered >= 0 && recovered < 13,
        JSON.stringify(reads.map((r) => r.frames)),
      );
      const later = reads.slice(resumed + recovered);
      assert.ok(later.every((r) => r.frames >= available));
      assert.ok(later.filter((r) => r.frames === available).length >= 8);
      assert.ok(shown >= minimum, 'visible ' + shown + ' of 810 ticks');
      assert.ok(reads.every((r, i) => !i || r.wall - reads[i - 1].wall >= 500));
      clock.pause();
    },
  );
}

for (const limited of [false, true]) {
  test(
    'a live ' +
      (limited ? 'account refusal delays' : 'outage permits') +
      ' a paused read in another area',
    async (t) => {
      const { createWorldClock } = await import('../../time/worldClock.js');
      t.mock.timers.enable({
        apis: ['Date', 'setTimeout', 'setInterval'],
        now: 1_800_000_000_000,
      });
      const clock = createWorldClock({ now: Date.now });
      const location = { ...CITY, height: 300_000 };
      const reads = [];
      const app = setup(t, {
        at: location,
        source: activitySource({
          activityClock: clock,
          activityHistory: () => true,
          async requestActivity({ at, radiusNm }) {
            reads.push(radiusNm);
            if (at === undefined)
              throw Object.assign(new Error('unavailable'), {
                retryInSec: 15,
                rateLimited: limited,
              });
            return answer(at * 1000);
          },
        }),
      });
      app.layer.setAutoManaged(true);
      app.layer.enable(app.viewer);
      await app.layer.update();
      assert.deepEqual(reads, [120]);
      assert.equal(app.layer.getStats().retryInSec, 15);
      location.height = 3000;
      clock.seek(Date.now() - 300_000);
      await flush();
      if (limited) {
        assert.deepEqual(reads, [120]);
        t.mock.timers.tick(15_000);
        await flush();
      }
      assert.deepEqual(reads, [120, 2]);
      assert.equal(app.layer.getStats().count, 25);
    },
  );
}

test('rapid paused seeks coalesce behind a shared read budget and converge on the last exact second', async (t) => {
  const { app, clock, reads, step, start } = await recordedView(t, {
    paused: true,
    latency: 30,
  });
  await step(30);
  for (let i = 1; i <= 31; i++) {
    clock.seek(start + i * 5000);
    await step(160);
    await step(40);
  }
  await step(500);
  await step(30);
  assert.ok(reads.length <= 14);
  assert.ok(
    reads.every((read, i) => !i || read.wall - reads[i - 1].wall >= 500),
  );
  assert.equal(app.layer.getStats().lastUpdate, start + 31 * 5000);
});

test('a paused rate limit retries the current cursor once after the stated second', async (t) => {
  const { app, clock, reads, step, start } = await recordedView(t, {
    paused: true,
    latency: 30,
    refuse: 1,
    retry: 1,
  });
  await step(15);
  clock.seek(start + 321_000);
  await step(984);
  assert.equal(reads.length, 1);
  await step(1);
  assert.equal(reads.length, 2);
  await step(30);
  assert.equal(app.layer.getStats().lastUpdate, start + 321_000);
  await step(2000);
  assert.equal(reads.length, 2);
});

for (const [profile, tier, frame, latency] of [
  ['constrained', 'low', 33, 900],
  ['constrained', 'balanced', 17, 360],
  ['constrained', 'low', 33, 450],
  ['desktop', 'balanced', 17, 120],
  ['desktop', 'balanced', 25, 300],
  ['desktop', 'high', 17, 120],
]) {
  test(
    'a destination far from the feed centre refines to its own neighbourhood on ' +
      profile +
      ' ' +
      tier +
      ' at ' +
      latency +
      ' ms',
    async (t) => {
      const destination = { ...CITY, lat: 42.86 };
      const { at, app, camera, events, advance, reads } = await descent(t, {
        profile,
        tier,
        latency,
        destination,
      });
      await advance(250);
      camera.flying = true;
      events.get('moveStart')();
      for (let i = 1; i <= Math.ceil(8000 / frame); i++) {
        at.height =
          12_000_000 * (1 / 60_000) ** Math.min(1, (i * frame) / 8000);
        events.get('changed')();
        await advance(frame);
      }
      assert.deepEqual(
        reads.map((r) => r.area.radiusNm),
        [120, 12, 2],
      );
      assert.ok(
        Math.abs(reads[0].area.lat - CITY.lat) < 0.005,
        'wide circle starts at feed',
      );
      assert.equal(reads.at(-1).area.lat, destination.lat);
      assert.ok(app.layer.presentingActivity());
      assert.ok(app.calls.active);
    },
  );
}

test('a cancelled admission mid-descent cannot retire an already adopted small area', async (t) => {
  const { at, app, camera, events, advance, reads } = await descent(t, {
    latency: 900,
  });
  await advance(300);
  async function move(start, end, ms) {
    camera.flying = true;
    events.get('moveStart')();
    for (let i = 1; i <= Math.ceil(ms / 33); i++) {
      at.height = start * (end / start) ** Math.min(1, (i * 33) / ms);
      events.get('changed')();
      if (app.state()._enabled) app.parts().viewport.onCameraChanged();
      await advance(33);
    }
    camera.flying = false;
    events.get('moveEnd')();
  }
  await move(12_000_000, 300_000, 2000);
  for (let i = 0; i < 13; i++) await advance(100);
  assert.ok(app.calls.active);
  const painter = app.calls.painter;
  await move(300_000, 200, 2200);
  assert.equal(app.calls.painter, painter);
  assert.ok(app.calls.active);
  assert.deepEqual(
    reads.map((r) => r.area.radiusNm),
    [12, 120, 2],
  );
  assert.equal(reads.at(-1).area.radiusNm, 2);
  assert.ok(
    reads.find((r) => r.area.radiusNm === 120)?.signal.aborted,
    'wider request revoked when the dive resumes',
  );
});

test('a covered change of destination below the entry band can replace the count just once', async (t) => {
  const { at, app, camera, events, advance, reads, snapshots } = await descent(
    t,
    { latency: 120 },
  );
  await advance(300);
  camera.flying = true;
  events.get('moveStart')();
  for (let i = 1; i <= 120; i++) {
    at.height = 12_000_000 * (25_000 / 12_000_000) ** (i / 120);
    events.get('changed')();
    await advance(33);
  }
  assert.ok(app.layer.presentingActivity());
  await advance(150);
  const earlier = reads.length;
  at.lat += 0.09;
  events.get('changed')();
  assert.ok(!app.layer.presentingActivity());
  await advance(130);
  await advance(130);
  assert.equal(reads.length, earlier + 1);
  assert.ok(app.layer.presentingActivity());
  assert.equal(reads.at(-1).area.lat, at.lat);
  assert.equal(reads.at(-1).area.radiusNm, 12);
  at.lat += 0.09;
  events.get('changed')();
  await advance(500);
  assert.ok(!app.layer.presentingActivity());
  assert.equal(
    reads.length,
    earlier + 1,
    'an extended pan does not chase new areas',
  );
  assert.equal(snapshots.length, 0);
});

for (const [rate, latency, minimum] of [
  [0, 520, 460],
  [0, 900, 460],
  [60, 240, 450],
  [60, 520, 440],
  [60, 900, 420],
  [120, 520, 410],
  [120, 900, 320],
]) {
  test(
    'a 16 km recorded pan maintains coverage at ' +
      rate +
      'x with ' +
      latency +
      ' ms replies',
    async (t) => {
      const location = { ...CITY, height: 3000 };
      const { app, clock, reads, step } = await recordedView(t, {
        rate: rate || 1,
        latency,
        paused: !rate,
        location,
      });
      await step(latency);
      let shown = 0;
      for (let i = 1; i <= 460; i++) {
        location.lat = CITY.lat + (0.144 * i) / 460;
        app.parts().viewport.onCameraChanged();
        await step();
        assert.equal(clock.getState().buffering, false);
        const stats = app.layer.getStats();
        if (!stats.count) continue;
        assert.ok(stats.lastUpdate <= clock.now());
        assert.ok(clock.now() - stats.lastUpdate <= 15_000);
        shown++;
      }
      assert.ok(shown >= minimum, String(shown));
      assert.ok(reads.some((r) => r.radiusNm > 2));
      assert.ok(
        reads.every(
          (r, i) =>
            r.radiusNm <= 5 && (!i || r.wall - reads[i - 1].wall >= 500),
        ),
      );
      for (let i = 0; i < 125; i++) await step();
      assert.equal(reads.at(-1).radiusNm, 2);
      assert.equal(reads.at(-1).lat, location.lat);
      assert.equal(app.layer.getStats().count, 25);
      clock.pause();
    },
  );
}

for (const paused of [true, false]) {
  test(
    'recorded ' +
      (paused ? 'paused' : 'playing') +
      ' camera work keeps up with a moving viewport without a request per event',
    async (t) => {
      const location = { ...CITY, height: 300_000 };
      const { app, clock, reads, step } = await recordedView(t, {
        rate: 120,
        latency: 240,
        location,
        paused,
      });
      await step(240);
      assert.equal(reads[0].radiusNm, 120);
      const beforeMove = clock.now();
      for (let i = 1; i <= 160; i++) {
        location.height = 300_000 * (3000 / 300_000) ** (i / 160);
        location.lat = CITY.lat + (0.2 * i) / 160;
        app.parts().viewport.onCameraChanged();
        await step(33);
      }
      if (!paused)
        assert.ok(
          clock.now() - beforeMove >= 120 * 5000,
          'moving between recorded areas must not repeatedly hold the timeline',
        );
      assert.ok(
        reads.some((r) => r.radiusNm === 2),
        'the local read starts during descent',
      );
      for (let i = 0; i < 45; i++) await step(33);
      const last = reads.at(-1);
      assert.equal(last.radiusNm, 2);
      assert.ok(Math.abs(last.lat - location.lat) < 0.007);
      assert.ok(reads.length <= 15);
      assert.ok(reads.every((r, i) => !i || r.wall - reads[i - 1].wall >= 500));
      assert.ok(app.layer.getStats().count);
      assert.ok(app.layer.getStats().lastUpdate <= clock.now());
      clock.pause();
    },
  );
}

for (const latency of [140, 900]) {
  test(
    'an oblique approach converging on a measured city keeps the same presentation at ' +
      latency +
      ' ms',
    async (t) => {
      const { at, app, camera, events, advance, reads, snapshots } =
        await descent(t, { latency });
      await advance(2400);
      camera.flying = true;
      events.get('moveStart')();
      // A tilt moves the centre ray by tens of kilometres at high altitude
      // even though the camera is descending towards the same city.
      const path = [
        [3_000_000, 68, 10],
        [1_860_000, 48, 12],
        [1_300_000, 30, 8],
        [1_025_000, 21, 5],
        [390_000, 5, 21],
        [250_000, 2.4, 9],
        [65_000, 0.4, 28],
        [12_000, 0.1, 38],
        [2_000, 0, 50],
      ];
      let painter;
      for (const [height, offsetKm, frames] of path) {
        const start = at.height,
          lat = at.lat;
        for (let i = 1; i <= frames; i++) {
          at.height = start * (height / start) ** (i / frames);
          at.lat = lat + (CITY.lat + offsetKm / 111.2 - lat) * (i / frames);
          events.get('changed')();
          await advance(33);
          if (app.calls.active) painter ??= app.calls.painter;
          if (painter)
            assert.equal(
              app.calls.painter,
              painter,
              'lost the group at ' + at.height,
            );
        }
      }
      assert.ok(painter && app.layer.presentingActivity());
      assert.deepEqual(
        reads.map((r) => r.area.radiusNm),
        [120, 12, 2],
      );
      assert.ok(reads.every((r) => !r.signal.aborted));
      assert.deepEqual(snapshots, []);
      // Leaving the local circle is still a diversion.
      at.lon += 0.4;
      await advance(180);
      events.get('changed')();
      assert.equal(app.layer.presentingActivity(), false);
    },
  );
}

test('speed selection and pause keep an eligible recorded fix until the exact second replaces it', async (t) => {
  const { app, clock, reads, step, start } = await recordedView(t, {
    rate: 1,
    paused: true,
    latency: 180,
    lookbackMs: 1_803_000,
  });
  await step(600);
  assert.equal(app.layer.getStats().lastUpdate, start);
  for (const speed of [10, 30, 60, 120]) {
    clock.setRate(speed);
    await step(16);
    assert.equal(
      app.layer.getStats().lastUpdate,
      start,
      'speed selection must not clear a paused frame',
    );
    assert.equal(reads.length, 1);
  }
  clock.play({ continuous: true });
  function timely() {
    const { count, lastUpdate } = app.layer.getStats();
    assert.equal(count, 25);
    assert.ok(lastUpdate <= clock.now() && clock.now() - lastUpdate <= 15_000);
  }
  for (let i = 0; i < 100; i++) {
    await step();
    timely();
  }
  // Each speed button can stop a step driver and restart continuous playback
  // in the same task. These are not seeks.
  for (const rate of [60, 30, 10, 1]) {
    clock.setRate(rate);
    clock.pause();
    clock.play({ continuous: true });
    await step();
    timely();
  }
  clock.pause();
  const at = Math.floor(clock.now() / 1000) * 1000;
  timely();
  for (let i = 0; i < 50; i++) {
    await step();
    timely();
  }
  assert.equal(app.layer.getStats().lastUpdate, at);
  assert.ok(reads.every((r, i) => !i || r.wall - reads[i - 1].wall >= 500));
  clock.seek(at - 60000);
  assert.equal(
    app.layer.getStats().count,
    0,
    'a seek must never keep a later observation',
  );
});

test('a slight inward tilt at a city radius boundary preserves a playing history window', async (t) => {
  const location = { ...CITY, height: 32_114 };
  const { app, clock, reads, step } = await recordedView(t, {
    rate: 120,
    latency: 220,
    location,
  });
  await step(220);
  assert.equal(reads[0].radiusNm, 30);
  for (let i = 0; i < 290; i++) {
    location.height = 32_114 - i * 3;
    location.lat = CITY.lat + i * 0.000005;
    app.parts().viewport.onCameraChanged();
    await step();
    const { count, lastUpdate } = app.layer.getStats();
    assert.equal(count, 25, 'lost a covered frame at ' + location.height);
    assert.ok(lastUpdate <= clock.now() && clock.now() - lastUpdate <= 15_000);
    assert.equal(clock.getState().buffering, false);
  }
  assert.ok(reads.every((r) => r.radiusNm === 30 && !r.signal.aborted));
  location.height = 24000;
  app.parts().viewport.onCameraChanged();
  for (let i = 0; i < 80; i++) await step();
  assert.equal(reads.at(-1).radiusNm, 12);
  clock.pause();
});

test('starting play during a pan can finish the first window without repeatedly holding the clock', async (t) => {
  const location = { ...CITY, height: 33_500 };
  const { app, clock, step, start, reads } = await recordedView(t, {
    rate: 1,
    paused: true,
    latency: 220,
    location,
    lookbackMs: 1_801_000,
  });
  await step(220);
  for (let i = 0; i < 80; i++) {
    location.height -= 15;
    app.parts().viewport.onCameraChanged();
    await step();
  }
  clock.play({ rate: 120, continuous: true });
  for (let i = 0; i < 250; i++) {
    location.height -= 4;
    app.parts().viewport.onCameraChanged();
    await step();
    const { count, lastUpdate } = app.layer.getStats();
    assert.equal(count, 25, 'lost the exact reading on frame ' + i);
    assert.ok(lastUpdate <= clock.now() && clock.now() - lastUpdate <= 15_000);
    if (i > 14) assert.equal(clock.getState().buffering, false);
  }
  assert.ok(clock.now() - start >= 120 * 3750);
  assert.ok(reads.every((r, i) => !i || r.wall - reads[i - 1].wall >= 500));
  clock.pause();
});
