import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applySpotlight, clearSpotlight, getSpotlightState, isSpotlightHidden } from './data/spotlight.js';
import { ShareLinkManager } from './sharelink.js';
import { ShareRestoration } from './ui/shareRestoration.js';
import { DataLayerManager } from './testSupport/dataLayerManager.mjs';
import {
  LAYER_STATE_REGISTRY,
  REGISTERED_LAYER_IDS,
  createDefaultLayerState,
  decodeLayerStateParams,
} from './data/layerState.js';
import { LayerStateCoordinator } from './data/layerStateCoordinator.js';
import { bindFakeCesiumCamera } from './testSupport/fakeCameraPort.mjs';

const SHARE_A = 'v=2&lat=10.0000&lon=20.0000&alt=800&style=nvg&l=e';
const SHARE_B = 'v=2&lat=48.8584&lon=2.2945&alt=500&style=normal&l=f';

/**
 * A window whose address behaves like a tab's: `navigate` is a hash-only
 * navigation (new history entry plus hashchange), `back`/`forward` traverse
 * entries (popstate plus hashchange), and `history.replaceState` rewrites the
 * current entry without firing anything.
 */
function installTab(t, initialHash = '') {
  const prior = {
    window: globalThis.window,
    history: globalThis.history,
  };
  const target = new EventTarget();
  const location = new URL(
    `http://localhost/${initialHash ? `#${initialHash}` : ''}`,
  );
  const entries = [location.hash];
  let index = 0;
  const listeners = { hashchange: 0, popstate: 0 };
  const add = target.addEventListener.bind(target);
  const remove = target.removeEventListener.bind(target);
  target.addEventListener = (type, handler, options) => {
    if (type in listeners) listeners[type] += 1;
    add(type, handler, options);
  };
  target.removeEventListener = (type, handler, options) => {
    if (type in listeners) listeners[type] -= 1;
    remove(type, handler, options);
  };
  target.location = location;
  globalThis.window = target;
  globalThis.history = {
    replaceState(_state, _title, next) {
      location.hash = new URL(next, location.href).hash;
      entries[index] = location.hash;
    },
  };
  t.after(() => Object.assign(globalThis, prior));
  const go = (nextIndex) => {
    index = nextIndex;
    location.hash = entries[index];
    target.dispatchEvent(new Event('popstate'));
    target.dispatchEvent(new Event('hashchange'));
  };
  return {
    listeners,
    navigate(hash) {
      entries.splice(index + 1);
      entries.push(`#${hash}`);
      index = entries.length - 1;
      location.hash = hash;
      target.dispatchEvent(new Event('hashchange'));
    },
    back: () => go(index - 1),
    forward: () => go(index + 1),
  };
}

/** Queue timers instead of running them, so delayed work runs only on demand. */
function installManualTimers(t) {
  const prior = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  };
  const timers = new Map();
  let timerId = 0;
  globalThis.setTimeout = (fn) => {
    timers.set(++timerId, fn);
    return timerId;
  };
  globalThis.clearTimeout = (id) => timers.delete(id);
  t.after(() => Object.assign(globalThis, prior));
  return timers;
}

function fakeViewer() {
  return {
    camera: {
      changed: { addEventListener: () => () => {} },
      positionCartographic: { latitude: 0, longitude: 0, height: 1000 },
      heading: 0,
      pitch: -Math.PI / 2,
      roll: 0,
    },
  };
}

test('a hash navigation to a different share restores it and holds URL writes', (t) => {
  const tab = installTab(t, SHARE_A);
  const manager = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()));
  const initial = manager.parseInitialHash();
  manager.completeInitialRestore(initial.restoreToken);
  const navigated = [];
  manager.watchNavigation((state) => navigated.push(state));

  tab.navigate(SHARE_B);
  assert.equal(navigated.length, 1);
  assert.equal(navigated[0].lat, 48.8584);
  assert.equal(navigated[0].style, 'normal');
  assert.deepEqual(navigated[0].layerState.enabledLayerIds, ['flights']);
  assert.equal(manager._initialRestorePending, true);
  // Nothing from the previous view may overwrite the incoming link.
  manager._updateHash();
  assert.equal(window.location.hash, `#${SHARE_B}`);
  manager.completeInitialRestore(navigated[0].restoreToken);
  assert.equal(manager._initialRestorePending, false);
  manager.destroy();
});

test("the app's own hash writes never trigger a restore", (t) => {
  installTab(t, SHARE_A);
  const manager = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()));
  manager.completeInitialRestore(manager.parseInitialHash().restoreToken);
  let restores = 0;
  manager.watchNavigation(() => {
    restores += 1;
  });
  manager._updateHash();
  assert.notEqual(window.location.hash, `#${SHARE_A}`);
  // replaceState fires nothing, but a stray event for our own hash is ignored.
  window.dispatchEvent(new Event('hashchange'));
  window.dispatchEvent(new Event('popstate'));
  assert.equal(restores, 0);
  assert.equal(manager._initialRestorePending, false);
  manager.destroy();
});

test('restore applies a hash even when the address already shows it', (t) => {
  installTab(t, SHARE_A);
  const manager = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()));
  manager.completeInitialRestore(manager.parseInitialHash().restoreToken);
  const restored = [];
  manager.watchNavigation((state) => restored.push(state));
  // Back landed here already, so the hash is known and a hashchange is ignored.
  window.dispatchEvent(new Event('hashchange'));
  assert.equal(restored.length, 0);
  assert.equal(manager.restore(SHARE_A), true);
  assert.equal(restored.length, 1);
  manager.destroy();
});

test('restore reports a hash that is not a share state as not restored', (t) => {
  installTab(t, SHARE_A);
  const manager = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()));
  manager.completeInitialRestore(manager.parseInitialHash().restoreToken);
  const restored = [];
  manager.watchNavigation((state) => restored.push(state));
  assert.equal(manager.restore('not-a-share-state'), false);
  assert.equal(restored.length, 0);
  // The caller's hashchange fallback is not swallowed as already known.
  assert.equal(manager._knownHash, null);
  assert.equal(manager.restore(SHARE_A), true);
  assert.equal(restored.length, 1);
  manager.destroy();
});

test('holding writes first writes a view change still waiting for its debounce', (t) => {
  installTab(t, SHARE_A);
  const timers = installManualTimers(t);
  const manager = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()));
  manager.completeInitialRestore(manager.parseInitialHash().restoreToken);
  const before = window.location.hash;
  manager._buildHashParams = () => new URLSearchParams('v=2&lat=5');
  manager._scheduleUpdate();
  assert.equal(window.location.hash, before, 'still waiting');
  manager.holdWrites(true);
  assert.equal(window.location.hash, '#v=2&lat=5', 'written before the hold');
  manager._buildHashParams = () => new URLSearchParams('v=2&lat=9');
  assert.equal(manager.snapshotHash(), 'v=2&lat=9');
  assert.equal(
    window.location.hash,
    '#v=2&lat=5',
    'snapshot leaves the URL alone',
  );
  manager._scheduleUpdate();
  assert.equal(timers.size, 0, 'nothing scheduled while held');
  manager.destroy();
});

test('each owner releases only its own hold on writes', (t) => {
  installTab(t, SHARE_A);
  const timers = installManualTimers(t);
  const manager = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()));
  manager.completeInitialRestore(manager.parseInitialHash().restoreToken);
  manager.holdWrites(true, 'opening');
  manager.holdWrites(true);
  manager.holdWrites(false, 'opening');
  manager._scheduleUpdate();
  assert.equal(timers.size, 0, 'Stories still holds them');
  manager.holdWrites(false);
  assert.equal(timers.size, 1, 'written again once none holds');
  manager.destroy();
});

test('a hash write keeps the state another owner stored on the entry', (t) => {
  installTab(t, SHARE_A);
  const written = [];
  globalThis.history.state = { gevStories: { stories: 'explore', depth: 1 } };
  const replace = globalThis.history.replaceState;
  globalThis.history.replaceState = (state, title, next) => {
    written.push(state);
    replace(state, title, next);
  };
  const manager = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()));
  manager.completeInitialRestore(manager.parseInitialHash().restoreToken);
  manager._updateHash();
  assert.deepEqual(written, [
    // The other owner's place is kept; the live-entry marker rides along so a
    // reload of this address is not read as an authored share.
    { gevStories: { stories: 'explore', depth: 1 }, gevLiveView: true },
  ]);
  manager.destroy();
});

test('a non-share hash is ignored and Back/Forward restores each entry once', (t) => {
  const tab = installTab(t, SHARE_A);
  const manager = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()));
  manager.completeInitialRestore(manager.parseInitialHash().restoreToken);
  // The app rewrites entry 0 with its own state; Back must return to that.
  manager._updateHash();
  const ownHash = window.location.hash.slice(1);
  const navigated = [];
  manager.watchNavigation((state) => navigated.push(state));

  tab.navigate('not-a-share');
  assert.equal(navigated.length, 0);
  assert.equal(manager._initialRestorePending, false);

  tab.navigate(SHARE_B);
  assert.equal(navigated.length, 1);
  manager.completeInitialRestore(navigated[0].restoreToken);

  tab.back(); // not-a-share
  tab.back(); // the app's own rewritten first entry
  assert.equal(navigated.length, 2, 'popstate and hashchange restore once');
  assert.equal(window.location.hash.slice(1), ownHash);
  assert.equal(navigated[1].lat, 0);
  manager.completeInitialRestore(navigated[1].restoreToken);

  tab.forward();
  tab.forward();
  assert.equal(navigated.length, 3);
  assert.equal(navigated[2].lat, 48.8584);
  manager.destroy();
});

test('a newer navigation supersedes an older restore and its pending write', (t) => {
  const tab = installTab(t, SHARE_A);
  const timers = installManualTimers(t);

  const manager = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()));
  manager.completeInitialRestore(manager.parseInitialHash().restoreToken);
  assert.equal(timers.size, 1, 'releasing suppression schedules a write');
  const navigated = [];
  manager.watchNavigation((state) => navigated.push(state));

  tab.navigate(SHARE_B);
  assert.equal(
    timers.size,
    0,
    'the pending write of the old view is cancelled',
  );
  tab.navigate(SHARE_A);
  const [older, newer] = navigated;
  assert.ok(newer.restoreToken > older.restoreToken);
  manager.completeInitialRestore(older.restoreToken);
  assert.equal(
    manager._initialRestorePending,
    true,
    'a superseded restore cannot release writes',
  );
  manager.completeInitialRestore(newer.restoreToken);
  assert.equal(manager._initialRestorePending, false);
  manager.destroy();
});

test('destroy removes the navigation listeners', (t) => {
  const tab = installTab(t, SHARE_A);
  const manager = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()));
  manager.parseInitialHash();
  let restores = 0;
  manager.watchNavigation(() => {
    restores += 1;
  });
  assert.deepEqual(tab.listeners, { hashchange: 1, popstate: 1 });
  manager.watchNavigation(() => {
    restores += 1;
  });
  assert.deepEqual(
    tab.listeners,
    { hashchange: 1, popstate: 1 },
    'rewatching replaces',
  );
  manager.destroy();
  assert.deepEqual(tab.listeners, { hashchange: 0, popstate: 0 });
  tab.navigate(SHARE_B);
  assert.equal(restores, 0);
});

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** A ShareRestoration over a real ShareLinkManager with a stub restore sink. */
function restorationHarness(t, initialHash, navigationOverrides = {}) {
  const tab = installTab(t, initialHash);
  const timers = installManualTimers(t);

  const restores = [];
  let navigationGeneration = 0;
  const manager = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()), {
    onRestore: (state) => {
      const gate = deferred();
      restores.push({ state, gate });
      return gate.promise;
    },
    isNavigationCurrent: () => false,
  });
  const layerCalls = [];
  const handoffs = [];
  const owner = new ShareRestoration({
    viewer: { canvas: new EventTarget() },
    navigation: {
      _beginDeferredNavigation: () => ++navigationGeneration,
      _reassertNavigationHandoff: (generation, options) => {
        handoffs.push({ generation, options });
        return true;
      },
      _stampNavigation() {},
      ...navigationOverrides,
    },
    syncShareState() {},
    syncModels3d() {},
    showStatus() {},
    feedback: {},
    updateFeedback() {},
  });
  owner.attachLinks(manager);
  owner._layerStateCoordinator = {
    applyShareLayerState(options) {
      layerCalls.push(options);
      return Promise.resolve([]);
    },
    getDurableState: () => null,
    cancelPendingShareTracking: () => false,
    destroy() {},
  };
  owner.start();
  t.after(() => owner.destroy());
  return { tab, timers, manager, owner, restores, layerCalls, handoffs };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('a navigated share runs the start-up restore pipeline and supersedes the delayed one', async (t) => {
  const { tab, timers, manager, owner, restores, layerCalls } =
    restorationHarness(t, SHARE_A);
  assert.equal(timers.size, 1, 'start-up restore waits for its delayed flight');

  tab.navigate(SHARE_B);
  assert.equal(timers.size, 0, 'the delayed start-up restore never runs');
  assert.equal((await owner.initialRestorePromise).status, 'superseded');
  assert.equal(restores.length, 1);
  assert.equal(restores[0].state.style, 'normal');
  assert.equal(restores[0].state.mapStack, 'photoreal');
  assert.deepEqual(layerCalls[0].shareLayerState.enabledLayerIds, ['flights']);

  restores[0].gate.resolve();
  await flush();
  assert.equal(manager._initialRestorePending, false);
});

test('a navigated share releases the old Follow passively, never as a saved preference', (t) => {
  const { tab, handoffs } = restorationHarness(t, SHARE_A);
  tab.navigate(SHARE_B);
  assert.equal(handoffs.length, 1);
  assert.deepEqual(handoffs[0].options, { trackingOrigin: 'programmatic' });
});

test('a navigated share that fails to start never freezes the address bar', async (t) => {
  const settled = [];
  let calls = 0;
  const { tab, manager } = restorationHarness(t, SHARE_A, {
    // Start-up reserves the camera; the navigated share then fails to.
    _beginDeferredNavigation: () => {
      calls += 1;
      if (calls > 1) throw new Error('navigation unavailable');
      return calls;
    },
  });
  window.addEventListener('gev:share-navigation-restore-settled', (event) =>
    settled.push(event.detail),
  );
  tab.navigate(SHARE_B);
  assert.equal(manager._initialRestorePending, false);
  assert.equal(settled[0]?.status, 'failed');
});

test('a second navigation during a restore supersedes it end to end', async (t) => {
  const { tab, manager, restores, layerCalls } = restorationHarness(t, SHARE_A);
  tab.navigate(SHARE_B);
  tab.navigate(SHARE_A);
  assert.equal(restores.length, 2);
  assert.equal(layerCalls.length, 2);
  assert.deepEqual(layerCalls[1].shareLayerState.enabledLayerIds, [
    'earthquakes',
  ]);

  // The newer restore finishes first; the older one settling late must not
  // release or reopen anything.
  restores[1].gate.resolve();
  await flush();
  assert.equal(manager._initialRestorePending, false);
  manager._initialRestorePending = true; // observe any late release
  restores[0].gate.resolve();
  await flush();
  assert.equal(manager._initialRestorePending, true);
});

test('the layer coordinator replaces in-flight share layers with the navigated share', async () => {
  const enableGates = new Map();
  const manager = new DataLayerManager({});
  for (const id of REGISTERED_LAYER_IDS) {
    manager.register({
      id,
      name: id,
      icon: '',
      source: 'test',
      async init() {
        return true;
      },
      async enable() {
        const gate = enableGates.get(id);
        if (gate) await gate.promise;
        return true;
      },
      async update() {
        return true;
      },
      async disable() {
        return true;
      },
    });
  }
  manager.finalizeRegistrations(LAYER_STATE_REGISTRY);
  const quakeGate = deferred();
  enableGates.set('earthquakes', quakeGate);
  const writes = [];
  const storage = {
    getItem: () => null,
    setItem: (...args) => writes.push(args),
  };
  const sink = {
    provider: null,
    setLayerStateProvider(provider) {
      this.provider = provider;
    },
    onLayerStateChange() {},
  };
  const coordinator = new LayerStateCoordinator(manager, sink, { storage });
  const first = coordinator.start({
    shareLayerState: decodeLayerStateParams(new URLSearchParams(SHARE_A)),
    allowLocalState: false,
  });
  const second = coordinator.applyShareLayerState({
    shareLayerState: decodeLayerStateParams(new URLSearchParams(SHARE_B)),
  });
  quakeGate.resolve();
  await Promise.all([first, second]);
  const enabled = (id) => manager.getLayerLifecycleState(id)?.enabled === true;
  assert.equal(enabled('earthquakes'), false);
  assert.equal(enabled('flights'), true);
  assert.deepEqual(sink.provider().enabledLayerIds, ['flights']);
  assert.equal(coordinator.source, 'share');
  assert.deepEqual(
    writes,
    [],
    'a passive share restore never writes local preferences',
  );

  // A share without a layer payload restores the defaults, as a reload does.
  await coordinator.applyShareLayerState({ shareLayerState: null });
  assert.equal(coordinator.source, 'legacy-share');
  assert.deepEqual(
    sink.provider().enabledLayerIds,
    createDefaultLayerState().enabledLayerIds,
  );
  assert.equal(
    enabled('flights'),
    createDefaultLayerState().enabledLayerIds.includes('flights'),
  );
  coordinator.destroy();
});

test('a link made away from live carries its world time to the page that opens it', (t) => {
  installTab(t, SHARE_A);
  const worldTime = Date.UTC(2026, 9, 30, 6, 15, 42);
  const sharer = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()), {
    worldClock: { isLive: () => false, now: () => worldTime + 400 },
  });
  const link = sharer.buildLink({ nowMs: Date.UTC(2026, 10, 1) });
  sharer.destroy();
  const code = new URL(link).pathname.split('/').at(-1);
  const opener = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()), {
    initialShareCode: code,
  });
  assert.equal(opener.parseInitialHash().worldTime, worldTime);
  opener.destroy();

  const live = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()), {
    worldClock: { isLive: () => true, now: () => worldTime },
  });
  const liveCode = new URL(live.buildLink()).pathname.split('/').at(-1);
  live.destroy();
  const liveOpener = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()), {
    initialShareCode: liveCode,
  });
  assert.equal(liveOpener.parseInitialHash().worldTime, null);
  liveOpener.destroy();
});

test('a copied link carries the Data Library selection to a clean recipient', (t) => {
  installTab(t, SHARE_A);
  const sharer = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()));
  sharer.setLibraryParamsEncoder((params) => params.set('lib', '03.0a'));
  const code = new URL(sharer.buildLink()).pathname.split('/').at(-1);
  sharer.destroy();
  const opener = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()), { initialShareCode: code });
  assert.deepEqual(opener.parseInitialHash().library, ['03', '0a']);
  assert.deepEqual(opener.initialLibraryTokens, ['03', '0a']);
  opener.destroy();

  // A link with every library entry off is a share that switches none on.
  const none = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()));
  const noneCode = new URL(none.buildLink()).pathname.split('/').at(-1);
  none.destroy();
  const noneOpener = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()), {
    initialShareCode: noneCode,
  });
  noneOpener.parseInitialHash();
  assert.deepEqual(noneOpener.initialLibraryTokens, []);
  noneOpener.destroy();

  // A page opened without a share leaves the library its stored selection.
  installTab(t, '');
  const plain = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()));
  plain.parseInitialHash();
  assert.equal(plain.initialLibraryTokens, null);
  plain.destroy();
});

test('a share navigated to in this tab hands its library tokens over', (t) => {
  const tab = installTab(t, SHARE_A);
  const manager = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()));
  manager.parseInitialHash();
  const received = [];
  manager.setLibraryShareListener((tokens) => received.push(tokens));
  manager.watchNavigation(() => {});
  tab.navigate(`${SHARE_B}&lib=01`);
  tab.navigate(SHARE_A);
  tab.back();
  assert.deepEqual(received, [['01'], [], ['01']]);
  manager.destroy();
});

test('restore forwards an optional layerOrigin on the navigated state', (t) => {
  installTab(t, '');
  const manager = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()));
  const seen = [];
  manager.watchNavigation((state) =>
    seen.push([state.layerOrigin, state.dormantShare]),
  );
  assert.equal(
    manager.restore(SHARE_A, {
      layerOrigin: 'local-restore',
      dormantShare: false,
    }),
    true,
  );
  assert.equal(
    manager.restore(SHARE_B, {
      layerOrigin: 'share-restore',
      dormantShare: true,
    }),
    true,
  );
  assert.equal(manager.restore(SHARE_A), true);
  assert.deepEqual(seen, [
    ['local-restore', false],
    ['share-restore', true],
    [undefined, undefined],
  ]);
  manager.destroy();
});

// Regression: a tab-history replay restores this tab's own view, so it must not
// count as an authored link; a pasted or bookmarked address still does.
test('a tab-history replay is not an authored share, a pasted link is', (t) => {
  installTab(t, '');
  const manager = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()));
  const seen = [];
  manager.watchNavigation((state) => seen.push(state.authoredShare));
  assert.equal(
    manager.restore(SHARE_A, { layerOrigin: 'local-restore' }),
    true,
  );
  assert.equal(
    manager.restore(SHARE_B, { layerOrigin: 'share-restore' }),
    true,
  );
  assert.equal(manager.restore(SHARE_A), true);
  assert.deepEqual(seen, [false, true, true]);
  manager.destroy();
});

test('copying and opening a Spotlight applies the predicate before the layer is enabled', async (t) => {
  installTab(t);
  const timers = installManualTimers(t);
  t.after(clearSpotlight);
  const sharer = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()));
  sharer.setLayerStateProvider(() => ({ enabledLayerIds: ['earthquakes'] }));
  const stamp = { nowMs: Date.UTC(2026, 0, 1) };
  const plain = sharer.buildLink(stamp);
  const spec = {
    mode: 'isolate',
    layers: ['earthquakes'],
    minMagnitude: 4,
    region: { bbox: [0, 0, 10, 10] },
    label: 'Regional earthquakes',
  };
  applySpotlight(spec);
  const link = sharer.buildLink(stamp);
  assert.notEqual(link, plain);
  sharer.destroy();
  clearSpotlight();

  const opener = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()), {
    initialShareCode: new URL(link).pathname.split('/').at(-1),
  });
  const owner = new ShareRestoration({
    viewer: { canvas: new EventTarget() },
    navigation: {
      _beginDeferredNavigation: () => 1,
      _reassertNavigationHandoff: () => false,
    },
    syncShareState() {},
    syncModels3d() {},
    showStatus() {},
  });
  t.after(() => owner.destroy());
  owner.attachLinks(opener);
  owner.start();

  let observed;
  const data = new DataLayerManager({});
  data.register({
    id: 'earthquakes',
    name: 'Earthquakes',
    icon: '',
    source: 'test',
    async enable() {
      observed = getSpotlightState().spec;
      return true;
    },
    async init() {
      return true;
    },
    async update() {
      return true;
    },
    async disable() {
      return true;
    },
  });
  data.finalizeRegistrations(
    LAYER_STATE_REGISTRY.filter((entry) => entry.id === 'earthquakes'),
  );
  owner.connect(data);
  const flightTimer = timers.get(owner._initialShareRestoreTimeout);
  flightTimer();
  const result = await owner.initialRestorePromise;
  assert.equal(result.status, 'settled');
  assert.deepEqual(observed, { ...spec, layerKey: 'earthquakes' });
  assert.equal(
    isSpotlightHidden('earthquakes', 'q1', { mag: 5, lat: 5, lon: 5 }),
    false,
  );
  assert.equal(
    isSpotlightHidden('earthquakes', 'q2', { mag: 5, lat: 20, lon: 5 }),
    true,
  );
  assert.equal(
    isSpotlightHidden('earthquakes', 'q3', { mag: 2, lat: 5, lon: 5 }),
    true,
  );
});

test('an unavailable or denied filter target reports failure and never opens a global view', async (t) => {
  t.after(clearSpotlight);
  const { owner, layerCalls, restores } = restorationHarness(t, '');
  let notices = 0;
  owner._presentAfterStartupCover = () => {
    notices++;
  };
  owner._dataManager = { layers: new Map(), isEnabled: () => false };
  const state = {
    restoreToken: 1,
    spotlight: { mode: 'isolate', layers: ['earthquakes'], minMagnitude: 4 },
    layerState: { enabledLayerIds: ['earthquakes'] },
  };
  const results = [];
  window.addEventListener('gev:share-navigation-restore-settled', (e) =>
    results.push(e.detail.status),
  );
  await owner._restoreNavigatedShare(state);
  assert.deepEqual(results, ['failed']);
  assert.equal(layerCalls.length, 0);
  assert.equal(restores.length, 0);
  owner._dataManager.layers.set('earthquakes', {});
  owner._layerStateCoordinator.applyShareLayerState = async () => {
    assert.equal(getSpotlightState().spec.minMagnitude, 4);
    return [{ layerId: 'earthquakes', targetEnabled: true, succeeded: false }];
  };
  await owner._restoreNavigatedShare(state);
  assert.deepEqual(results, ['failed', 'failed']);
  assert.equal(notices, 2);
  assert.equal(restores.length, 0);
  assert.equal(getSpotlightState().active, false);
});

test('non-replayable or oversized active scopes cannot produce an unfiltered link', (t) => {
  installTab(t);
  const manager = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()));
  t.after(() => {
    clearSpotlight();
    manager.destroy();
  });
  for (const constraints of [
    { idScopedOnly: true },
    { region: { bbox: [0, 0, 1, 1], label: 'x'.repeat(250) } },
  ]) {
    applySpotlight({
      layers: ['earthquakes'],
      mode: 'isolate',
      minMagnitude: 3,
      ...constraints,
    });
    assert.equal(manager.buildLink(), null);
  }
});

test('tankers, military helicopters and Starlink Spotlights survive copy, open and restore', (t) => {
  installTab(t);
  t.after(clearSpotlight);
  const hormuz = {
    center: { lat: 26.57, lon: 56.25 },
    radiusKm: 120,
    label: 'Strait of Hormuz',
  };
  for (const [spec, match, miss] of [
    [
      {
        mode: 'exclude',
        layers: ['ais-live-vessels'],
        layerKey: 'ais-live-vessels',
        vesselCategory: 'tankers',
        region: hormuz,
        label: 'Oil tankers',
      },
      { shipType: 80, lat: 26.6, lon: 56.3 },
      { shipType: 70, lat: 26.6, lon: 56.3 },
    ],
    [
      {
        mode: 'isolate',
        layers: ['military'],
        layerKey: 'military',
        aircraftClass: 'helicopters',
      },
      { typeCode: 'H60' },
      { typeCode: 'C17' },
    ],
    [
      {
        mode: 'isolate',
        layers: ['satellites'],
        layerKey: 'satellites',
        satelliteClass: 'starlink',
      },
      { satelliteClass: 'starlink' },
      { satelliteClass: 'imaging' },
    ],
  ]) {
    const [layer] = spec.layers;
    const sharer = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()));
    sharer.setLayerStateProvider(() => ({ enabledLayerIds: [layer] }));
    applySpotlight(spec);
    const link = sharer.buildLink({ nowMs: Date.UTC(2026, 0, 1) });
    sharer.destroy();
    clearSpotlight();
    assert.ok(link, layer);

    const opener = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()), {
      initialShareCode: new URL(link).pathname.split('/').at(-1),
    });
    const state = opener.parseInitialHash();
    opener.destroy();
    const { layerKey: _layerKey, ...shared } = spec;
    assert.deepEqual(state.spotlight, shared);
    assert.ok(state.layerState.enabledLayerIds.includes(layer));

    const owner = new ShareRestoration({
      viewer: { canvas: new EventTarget() },
      syncShareState() {},
      syncModels3d() {},
      showStatus() {},
    });
    owner._dataManager = { layers: new Map([[layer, {}]]) };
    assert.equal(owner._prepareSpotlight(state), true);
    owner.destroy();
    assert.equal(getSpotlightState().mode, spec.mode);
    // Exclude hides the match; isolate hides everything else.
    const hidden = spec.mode === 'exclude' ? match : miss;
    const shown = spec.mode === 'exclude' ? miss : match;
    assert.equal(isSpotlightHidden(layer, 'a', hidden), true, layer);
    assert.equal(isSpotlightHidden(layer, 'b', shown), false, layer);
  }
});

// Guard: the live writer stamps every entry it writes with `gevLiveView`, and a
// reload of a stamped entry is the live view, not an authored share. A writer
// that clears the state drops that stamp, and the next reload reads the app's
// own address as a share again: first launch disappears and Smart Layers stands
// down. Nothing stops a future owner from calling replaceState(null, …) — this
// walks the runtime and fails on one.
const STATE_WRITE = /\.(?:replaceState|pushState)\s*\(/g;
const SRC_ROOT = fileURLToPath(new URL('.', import.meta.url));

// The panel's embed host mounts this document at a link's view, and that view
// is an authored one of the host's choosing, so the stamp must not claim it.
const MAY_CLEAR_STATE = new Set(['src/app/globePanelRuntime.js']);

function runtimeSources(dir = SRC_ROOT, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'testSupport') runtimeSources(path, out);
    } else if (/\.(?:js|vue)$/.test(entry.name) && !entry.name.includes('.test.')) {
      out.push(path);
    }
  }
  return out;
}

/** The text between a call's opening parenthesis and its first top-level comma. */
function firstArgument(text, open) {
  let depth = 1;
  let arg = '';
  for (let i = open + 1; i < text.length; i += 1) {
    const char = text[i];
    if (char === '(' || char === '[' || char === '{') depth += 1;
    else if (char === ')' || char === ']' || char === '}') depth -= 1;
    if (depth === 0 || (depth === 1 && char === ',')) break;
    arg += char;
  }
  return arg;
}

test('every writer of the address keeps the state the marker rides in', () => {
  const offenders = [];
  for (const path of runtimeSources()) {
    const name = 'src/' + relative(SRC_ROOT, path).split(sep).join('/');
    if (MAY_CLEAR_STATE.has(name)) continue;
    const text = readFileSync(path, 'utf8');
    for (const match of text.matchAll(STATE_WRITE)) {
      const arg = firstArgument(text, match.index + match[0].length - 1).trim();
      const clears = arg === 'null' || arg === 'undefined';
      const literal = /^[[{]/.test(arg) && !arg.includes('history.state');
      if (clears || literal) offenders.push(`${name}: ${arg.split('\n')[0]}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'a writer clears the history entry state, dropping the gevLiveView marker (keep ' +
      '`history.state`, or list the file in MAY_CLEAR_STATE with the reason)',
  );
});
