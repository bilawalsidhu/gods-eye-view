// The click dispatcher's input port over a viewer double: the Cesium adapter's.
import '../../render/cesium/input.js';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter, once } from 'node:events';
import test from 'node:test';
import * as Cesium from 'cesium';
import { worldClock } from '../../time/worldClock.js';
import { createSatelliteSource } from './source.js';
import { createState } from './state.js';
import { createControls } from './controls.js';
import { createOrbits } from './orbits.js';
import { createLabels } from './labels.js';
import { createTracking } from './tracking.js';
import { createRendering } from './rendering.js';
import { bindRenderer } from '../../render/rendererOf.js';
import { fakeSceneFrame } from '../../testSupport/fakeCesiumScene.mjs';
import { fakeDrawPort } from '../../testSupport/fakeDrawPort.mjs';
import { satelliteTle } from '../../testSupport/satelliteTle.mjs';
import { createCatalog } from './catalog.js';
import { createLifecycle } from './lifecycle.js';
import { createInteraction } from './interaction.js';
import { createIngestion } from './ingestion.js';
import { layerFeedState } from '../../data/feedState.js';
import { lastLoadedCounts, recordLoadedCounts } from '../../ui/contextLists.js';
import { selectCountTiles } from '../../ui/layerCounts.js';

const GROUPS = [
  'stations',
  'visual',
  'gps-ops',
  'glo-ops',
  'galileo',
  'geo',
  'starlink',
  // Added after Starlink so the fixture ids above keep their numbers.
  'resource',
  'weather',
  'planet',
  'sar',
  'science',
  // Read from /api/satellites/classified, the last part of which names it.
  'classified',
];
/** The core catalog's groups, one owned satellite each. */
const CORE = GROUPS.filter((group) => group !== 'starlink');

function recordSatellites(stats) {
  recordLoadedCounts([{ id: 'satellites', enabled: true, stats }], () => true);
}

async function fixture(t) {
  const policy = {
    stale: new Set(),
    invalid: new Set(),
    ids: {},
    body: {},
    status: 200,
    hold: false,
  };
  const held = new EventEmitter();
  let heldCount = 0;
  const server = http.createServer((req, res) => {
    const group = req.url.split('/').at(-1);
    if (policy.hold) {
      held.emit('request', ++heldCount);
      return;
    }
    const status = group === 'starlink' ? policy.starlinkStatus : null;
    res.writeHead(status ?? policy.status, {
      'Content-Type': 'text/plain',
      'X-TLE-Cache': policy.stale.has(group) ? 'STALE-ERROR' : 'MISS',
    });
    res.end(
      policy.body[group] ??
        satelliteTle(
          policy.ids[group] ?? 25545 + GROUPS.indexOf(group),
          policy.invalid.has(group),
        ),
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const source = createSatelliteSource({
    fetchImpl: (path, options) =>
      fetch(`http://127.0.0.1:${server.address().port}${path}`, options),
  });
  // Application host services and native EventTargets; a fake draw port,
  // input handler, events, SGP4, ingestion and lifecycle run without a WebGL scene.
  const noop = () => {};
  const services = {
    overlays: {
      setOverlayEntries: noop,
      setOverlaySourceVisible: noop,
      clearOverlaySource: noop,
    },
    layerState: { isExplicitLayerStateOrigin: () => false },
    focus: {
      clearFocusTarget: noop,
      publishFocusTargetAt: noop,
      getFocusTarget: () => null,
    },
    context: {
      clearTrackedSubjectContext: noop,
      getContextStore: () => ({ entities: new Map() }),
      refreshTrackedSubjectContext: noop,
      selectTrackedSubjectContext: noop,
    },
    readout: { refreshTrackedReadout: noop },
    render: { holdContinuousRender: noop, releaseContinuousRender: noop },
    picking: { registerPickOwner: noop, unregisterPickOwner: noop },
  };
  const previousDocument = globalThis.document;
  globalThis.document = new EventTarget();
  const state = createState({ services });
  const parts = {};
  const context = { state, services, parts, source };
  for (const [name, factory] of Object.entries({
    controls: createControls,
    orbits: createOrbits,
    labels: createLabels,
    tracking: createTracking,
    rendering: createRendering,
    catalog: createCatalog,
    interaction: createInteraction,
    lifecycle: createLifecycle,
    ingestion: createIngestion,
  })) {
    parts[name] = factory(context);
  }
  parts.stationPanel = { _syncStationPanel() {}, _destroyStationPanel() {} };
  const viewer = {
    scene: {
      canvas: new EventTarget(),
      primitives: new Cesium.PrimitiveCollection(),
      preRender: new Cesium.Event(),
    },
    trackedEntityChanged: new Cesium.Event(),
  };
  const unbind = bindRenderer(viewer, {
    frame: fakeSceneFrame(viewer),
    draw: fakeDrawPort(),
  });
  await parts.lifecycle.methods.init(viewer);
  t.after(async () => {
    unbind();
    if (state._sets) parts.lifecycle.methods.destroy(viewer);
    viewer.scene.primitives.destroy();
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return {
    state,
    parts,
    viewer,
    policy,
    update: (options) => parts.ingestion.methods.update(viewer, options),
    stats: () => parts.controls.methods.getStats(),
    feed: () => layerFeedState(parts.controls.methods.getStats()),
    async waitHeld(count) {
      while (heldCount < count)
        await once(held, 'request', { signal: AbortSignal.timeout(3000) });
    },
  };
}

test('stale core records surface through actual HTTP, ingestion and feed state, then recover', async (t) => {
  const f = await fixture(t);
  await f.update();
  assert.equal(f.feed(), 'nominal');
  assert.equal(f.stats().count, CORE.length);
  f.policy.stale = new Set(CORE);
  await f.update();
  assert.equal(f.stats().count, CORE.length);
  assert.equal(f.stats().stale, true);
  assert.equal(f.feed(), 'stale');
  f.policy.stale = new Set(['visual']);
  await f.update();
  assert.equal(f.feed(), 'stale');
  f.policy.stale.clear();
  await f.update();
  assert.equal(f.stats().stale, false);
  assert.equal(f.feed(), 'nominal');
});

test('a stale duplicate cannot taint its earlier fresh winning record', async (t) => {
  const f = await fixture(t);
  f.policy.stale.add('visual');
  f.policy.ids.visual = 25545;
  await f.update();
  assert.equal(f.stats().count, CORE.length - 1);
  assert.equal(f.state._catalog.get(25545).group, 'stations');
  assert.equal(f.stats().stale, false);
  assert.equal(f.feed(), 'nominal');
  f.policy.stale = new Set(['stations']);
  await f.update();
  assert.equal(f.stats().count, CORE.length - 1);
  assert.equal(
    f.stats().stale,
    true,
    'a later fresh duplicate does not replace the stale winner',
  );
});

test('a stale group of duplicates keeps the last complete count', async (t) => {
  const f = await fixture(t);
  t.after(() => lastLoadedCounts.clear());
  f.policy.ids.visual = 25545;
  await f.update();
  recordSatellites(f.stats());
  const complete = lastLoadedCounts.recent('satellites');
  assert.equal(complete.count, CORE.length - 1);

  // Visual's cached body repeats Stations; Weather freshly loses a point.
  f.policy.stale.add('visual');
  f.policy.ids.weather = 25545;
  await f.update();
  assert.equal(f.stats().count, CORE.length - 2);
  assert.equal(f.stats().stale, false, 'the fresh winner stays live');
  assert.equal(f.stats().countPending, true);
  recordSatellites(f.stats());
  assert.deepEqual(lastLoadedCounts.recent('satellites'), complete);

  f.policy.stale.clear();
  await f.update();
  recordSatellites(f.stats());
  assert.equal(lastLoadedCounts.recent('satellites').count, CORE.length - 2);
});

test('an incomplete Satellites load with no prior count or summary leaves the off tile blank', async (t) => {
  const f = await fixture(t);
  t.after(() => lastLoadedCounts.clear());
  lastLoadedCounts.clear();
  f.policy.stale.add('visual');
  await f.update();
  assert.equal(f.stats().countPending, true);
  recordSatellites(f.stats());
  assert.equal(lastLoadedCounts.recent('satellites'), null);
  const [tile] = selectCountTiles([{ id: 'satellites', enabled: false }], {
    worldwide: {},
    recent: (id, time) => lastLoadedCounts.recent(id, time),
    now: Date.now(),
    toneOf: () => 'nominal',
    kindOf: () => 'items',
  });
  assert.equal(tile.count, null);
});

test('an OMM record missing mean elements leaves the group incomplete and adds no NaN point', async (t) => {
  const f = await fixture(t);
  f.policy.body.visual = JSON.stringify([
    {
      OBJECT_NAME: 'MISSING ELEMENTS',
      NORAD_CAT_ID: 99999,
      EPOCH: '2026-10-16T00:00:00.000000',
    },
  ]);
  await f.update();
  assert.equal(f.stats().countPending, true);
  assert.equal(f.stats().count, CORE.length - 1);
  assert.equal(f.state._points.has(99999), false);
});

test('invalid stale orbital elements are not admitted as provenance', async (t) => {
  const f = await fixture(t);
  f.policy.stale.add('visual');
  f.policy.invalid.add('visual');
  await f.update();
  assert.equal(f.stats().count, CORE.length - 1);
  assert.equal(f.state._catalog.has(25546), false);
  assert.equal(f.stats().stale, false);
});

test('failed and aborted core refreshes keep provenance of retained records', async (t) => {
  const f = await fixture(t);
  f.policy.stale.add('stations');
  await f.update();
  const priorTime = f.stats().lastUpdate;
  f.policy.status = 503;
  await f.update();
  assert.equal(f.stats().count, CORE.length);
  assert.equal(f.stats().stale, true);
  assert.equal(f.stats().status, 'unavailable');
  assert.equal(f.stats().lastUpdate, priorTime);
  f.policy.hold = true;
  const controller = new AbortController();
  const work = f.update({ signal: controller.signal });
  await f.waitHeld(CORE.length);
  controller.abort();
  await assert.rejects(work, { name: 'AbortError' });
  assert.equal(f.stats().count, CORE.length);
  assert.equal(f.stats().stale, true);
  assert.equal(f.stats().lastUpdate, priorTime);
  assert.equal(f.state._activeUpdateControllers.size, 0);
});

test('only an unfinished dense catalog reports a pending count', () => {
  const services = { overlays: {}, layerState: {} };
  const state = createState({ services });
  const { getStats } = createControls({ state, services }).methods;
  state._params.catalog = 'dense';
  state._denseStatus = 'loading';
  assert.equal(getStats().countPending, true);
  state._denseStatus = 'ready';
  assert.equal(Object.hasOwn(getStats(), 'countPending'), false);
  state._params.catalog = 'core';
  state._denseStatus = 'idle';
  assert.equal(Object.hasOwn(getStats(), 'countPending'), false);
});

test('requesting core, turning off Starlink, or the next core poll clears pending dense fallback unless core is incomplete', async (t) => {
  t.after(() => lastLoadedCounts.clear());
  const recoveries = [
    {
      name: 'catalog',
      apply: (f) =>
        assert.equal(
          f.parts.controls.methods.setParams({ catalog: 'core' }),
          true,
        ),
    },
    {
      name: 'classes',
      apply: (f) =>
        assert.equal(
          f.parts.controls.methods.setParams({ classes: { starlink: false } }),
          true,
        ),
    },
    {
      name: 'next core poll',
      apply: async (f) => {
        await f.update();
      },
    },
  ];
  for (const recovery of recoveries) {
    await t.test(`clears pending fallback via ${recovery.name}`, async (st) => {
      lastLoadedCounts.clear();
      const f = await fixture(st);
      f.state._params.catalog = 'dense';
      await f.update();
      assert.equal((await f.state._denseLoadPromise).status, 'ready');
      recordSatellites(f.stats());
      const dense = lastLoadedCounts.recent('satellites');
      assert.equal(dense.count, CORE.length + 1);

      f.policy.starlinkStatus = 503;
      await f.update();
      assert.equal(
        (await f.state._denseLoadPromise).status,
        'source-unavailable',
      );
      assert.equal(f.state._params.catalog, 'core');
      assert.equal(f.state._denseStatus, 'failed');
      assert.equal(f.state._denseFallback, true);
      assert.equal(f.stats().countPending, true);
      assert.equal(f.stats().count, CORE.length);
      recordSatellites(f.stats());
      assert.deepEqual(lastLoadedCounts.recent('satellites'), dense);

      await recovery.apply(f);
      assert.equal(f.state._denseFallback, false);
      assert.equal(Object.hasOwn(f.stats(), 'countPending'), false);
      recordSatellites(f.stats());
      assert.equal(lastLoadedCounts.recent('satellites').count, CORE.length);
    });
  }

  await t.test(
    'keeps countPending when core catalog itself is incomplete',
    async (st) => {
      lastLoadedCounts.clear();
      const fIncomplete = await fixture(st);
      fIncomplete.state._params.catalog = 'dense';
      await fIncomplete.update();
      assert.equal((await fIncomplete.state._denseLoadPromise).status, 'ready');
      recordSatellites(fIncomplete.stats());
      const prior = lastLoadedCounts.recent('satellites');
      assert.equal(prior.count, CORE.length + 1);

      fIncomplete.policy.stale.add('visual');
      fIncomplete.policy.ids.weather = 25545;
      fIncomplete.policy.starlinkStatus = 503;
      await fIncomplete.update();
      assert.equal(
        (await fIncomplete.state._denseLoadPromise).status,
        'source-unavailable',
      );
      assert.equal(fIncomplete.state._coreCountIncomplete, true);
      assert.equal(fIncomplete.state._denseFallback, true);

      assert.equal(
        fIncomplete.parts.controls.methods.setParams({ catalog: 'core' }),
        true,
      );
      assert.equal(fIncomplete.state._denseFallback, false);
      assert.equal(fIncomplete.stats().countPending, true);
      recordSatellites(fIncomplete.stats());
      assert.deepEqual(lastLoadedCounts.recent('satellites'), prior);
    },
  );
});

test('removing Starlink restores the core count only within its original week and beats an older peer dense load', (t) => {
  t.after(() => lastLoadedCounts.clear());
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const services = {
    overlays: {},
    layerState: { isExplicitLayerStateOrigin: () => false },
  };
  const state = createState({ services });
  const parts = {
    rendering: {
      _removePoint: (id) => state._points.delete(id),
      _setPointShown() {},
    },
    labels: { _syncIssOverlay() {} },
  };
  parts.catalog = createCatalog({ state, services, parts });
  const { getStats, setParams } = createControls({
    state,
    services,
    parts,
  }).methods;
  state._lastUpdate = now;
  const loadDense = () => {
    now += 1000;
    state._params.catalog = 'dense';
    state._denseStatus = 'ready';
    state._countCompletedAt = now;
    state._denseIds = [3];
    for (const id of [1, 2, 3]) state._points.set(id, {});
    state._count = state._points.size;
    recordSatellites(getStats());
    assert.equal(lastLoadedCounts.recent('satellites').count, 3);
  };
  loadDense();
  const denseEntry = lastLoadedCounts.recent('satellites');
  now += 1000;
  setParams({ classes: { starlink: false } });
  assert.equal(getStats().countCompletedAt, now);
  assert.ok(getStats().countCompletedAt > denseEntry.completedAt);
  recordSatellites(getStats());
  const kept = lastLoadedCounts.recent('satellites');
  assert.equal(kept.count, 2);
  assert.equal(kept.seenAt, state._lastUpdate);
  assert.equal(kept.completedAt, now);
  // An older peer dense load cannot override the Starlink-removed core count.
  lastLoadedCounts.receive({ satellites: denseEntry }, {});
  assert.equal(lastLoadedCounts.recent('satellites').count, 2);
  assert.equal(lastLoadedCounts.recent('satellites').completedAt, now);

  loadDense();
  now += 8 * 24 * 60 * 60_000;
  assert.equal(lastLoadedCounts.recent('satellites'), null);
  setParams({ classes: { starlink: false } });
  assert.equal(getStats().count, 2);
  recordSatellites(getStats());
  const [tile] = selectCountTiles([{ id: 'satellites', enabled: false }], {
    worldwide: { satellites: { count: 4, at: now } },
    recent: (id, time) => lastLoadedCounts.recent(id, time),
    now,
    toneOf: () => 'nominal',
    kindOf: () => 'items',
  });
  assert.equal(tile.count, 4);
});

test('dense provenance belongs to its admitted records and clears on removal', async (t) => {
  const f = await fixture(t);
  await f.update();
  f.policy.stale.add('starlink');
  f.state._params.catalog = 'dense';
  assert.equal((await f.parts.catalog._loadDenseCatalog()).status, 'ready');
  assert.equal(f.stats().count, CORE.length + 1);
  assert.equal(f.feed(), 'stale');
  f.state._params.catalog = 'core';
  f.parts.catalog._removeDenseCatalog();
  assert.equal(f.stats().count, CORE.length);
  assert.equal(f.feed(), 'nominal');
  f.policy.stale = new Set(['stations']);
  await f.update();
  f.state._params.catalog = 'dense';
  await f.parts.catalog._loadDenseCatalog();
  f.state._params.catalog = 'core';
  f.parts.catalog._removeDenseCatalog();
  assert.equal(
    f.feed(),
    'stale',
    'removing dense data must not clear core provenance',
  );
});

test('dense extras keep their launch year for mission orbit matching', async (t) => {
  const f = await fixture(t);
  await f.update();
  f.state._params.catalog = 'dense';
  assert.equal((await f.parts.catalog._loadDenseCatalog()).status, 'ready');
  // Every fixture set carries the 1998-067A designator.
  const track = (launchTime) =>
    f.parts.orbits.getSatelliteOrbitTrack('OWNED ORBIT FIXTURE 25551', {
      launchTime,
    });
  assert.equal(track('1998-11-20T06:40:00Z')?.noradId, 25551);
  assert.equal(track('2026-06-29T02:25:00Z'), null);
});

test('cancelling dense replacement preserves admitted stale extras until rebuild', async (t) => {
  const f = await fixture(t);
  await f.update();
  f.policy.stale.add('starlink');
  f.state._params.catalog = 'dense';
  await f.parts.catalog._loadDenseCatalog();
  f.policy.hold = true;
  const controller = new AbortController();
  const work = f.parts.catalog._loadDenseCatalog({ signal: controller.signal });
  await f.waitHeld(1);
  controller.abort();
  assert.equal((await work).status, 'cancelled');
  assert.equal(f.stats().count, CORE.length + 1);
  assert.equal(f.feed(), 'stale');
  f.policy.hold = false;
  f.policy.stale.clear();
  f.state._params.catalog = 'core';
  await f.update();
  assert.equal(f.stats().count, CORE.length);
  assert.equal(f.feed(), 'nominal');
});

test('destroy aborts an in-flight response and initialization starts with new ownership', async (t) => {
  const f = await fixture(t);
  f.policy.stale.add('stations');
  await f.update();
  f.policy.hold = true;
  const work = f.update();
  await f.waitHeld(CORE.length);
  const rejected = assert.rejects(work, { name: 'AbortError' });
  f.parts.lifecycle.methods.destroy(f.viewer);
  assert.equal(f.stats().count, 0);
  assert.equal(f.stats().stale, false);
  await f.parts.lifecycle.methods.init(f.viewer);
  await rejected;
  assert.equal(f.stats().stale, false);
  f.policy.hold = false;
  f.policy.stale.clear();
  await f.update();
  assert.equal(f.stats().count, CORE.length);
  assert.equal(f.feed(), 'nominal');
});

test('destroy takes the layer off the world clock, and init puts it back', async (t) => {
  // Each registration the layer makes, while it stands.
  const register = worldClock.register;
  const standing = new Set();
  worldClock.register = (source) => {
    standing.add(source);
    const off = register.call(worldClock, source);
    return () => {
      standing.delete(source);
      off();
    };
  };
  t.after(() => {
    worldClock.register = register;
  });
  const f = await fixture(t);
  const mine = () =>
    [...standing].filter(({ id }) => id === 'satellites').length;
  assert.equal(mine(), 1);
  f.parts.lifecycle.methods.destroy(f.viewer);
  assert.equal(mine(), 0);
  await f.parts.lifecycle.methods.init(f.viewer);
  assert.equal(mine(), 1);
});
