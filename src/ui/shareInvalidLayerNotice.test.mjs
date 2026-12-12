// shareLinks.test.mjs stubs _presentAfterStartupCover; these run the real
// one. A replaced link or a visible start-up cover holds the notice back.
import assert from 'node:assert/strict';
import test from 'node:test';

import { ShareRestoration } from './shareRestoration.js';

const MESSAGE = 'Shared layer selection could not be restored';
const INVALID = { latitude: 30, longitude: -97, layerStateInvalid: true };
const VALID = {
  latitude: 10,
  longitude: 20,
  layerStateInvalid: false,
  layerState: { enabledLayerIds: ['earthquakes'], options: {} },
};

/** Browser globals; `cover` is `#loading-screen` (none when null). */
function installBrowserGlobals(t, cover = null) {
  const prior = {
    window: globalThis.window,
    document: globalThis.document,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    getComputedStyle: globalThis.getComputedStyle,
  };
  globalThis.window = new EventTarget();
  globalThis.document = {
    getElementById: (id) => (id === 'loading-screen' ? cover : null),
  };
  globalThis.getComputedStyle = (element) => ({
    visibility: element.visibility,
  });
  globalThis.requestAnimationFrame = (callback) => {
    queueMicrotask(() => callback(0));
    return 1;
  };
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete globalThis[key];
      else globalThis[key] = value;
    }
  });
}

/** An owner over a stub link manager; `navigate` opens a share in the tab. */
function createOwner(initialState, notices) {
  let navigate = null;
  const owner = new ShareRestoration({
    viewer: { canvas: new EventTarget() },
    navigation: {
      _beginDeferredNavigation: () => 1,
      _reassertNavigationHandoff: () => true,
      _stampNavigation() {},
    },
    syncShareState() {},
    syncModels3d() {},
    showStatus: (message) => notices.push(message),
    feedback: {},
    updateFeedback() {},
  });
  owner.attachLinks({
    parseInitialHash: () => initialState,
    applyState: async () => ({ camera: 'skipped' }),
    completeInitialRestore() {},
    watchNavigation: (callback) => {
      navigate = callback;
    },
  });
  return { owner, navigate: (state) => navigate(state) };
}

const microtasks = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

test('a valid link opened before the start-up restore settles drops the invalid-layer notice', async (t) => {
  installBrowserGlobals(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const notices = [];
  const { owner, navigate } = createOwner(INVALID, notices);
  owner.start();
  await navigate(VALID);
  t.mock.timers.tick(1500);
  await owner.initialRestorePromise;
  await microtasks();
  t.mock.timers.tick(1000);
  await microtasks();
  assert.deepEqual(notices, []);
  owner.destroy();
});

test('a valid link opened while the notice waits for the start-up cover drops it', async (t) => {
  const cover = Object.assign(new EventTarget(), { visibility: 'visible' });
  installBrowserGlobals(t, cover);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const notices = [];
  const { owner, navigate } = createOwner(INVALID, notices);
  owner.start();
  t.mock.timers.tick(1500);
  await owner.initialRestorePromise;
  await microtasks();
  await navigate(VALID);
  cover.visibility = 'hidden';
  cover.dispatchEvent(new Event('transitionend'));
  t.mock.timers.tick(1000);
  await microtasks();
  assert.deepEqual(notices, []);
  owner.destroy();
});

test('the invalid-layer notice waits while the opening still shows the start-up cover', async (t) => {
  // The opening keeps #loading-screen visible until the drawn planet fades
  // (630 + 840 ms in src/app/openingIntro.js), then fades it for 0.8 s.
  const cover = Object.assign(new EventTarget(), { visibility: 'visible' });
  installBrowserGlobals(t, cover);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const notices = [];
  const { owner } = createOwner(INVALID, notices);
  owner.start();
  t.mock.timers.tick(1500);
  assert.equal((await owner.initialRestorePromise).status, 'settled');
  await microtasks();
  t.mock.timers.tick(1000);
  await microtasks();
  assert.deepEqual(notices, []);

  cover.visibility = 'hidden';
  cover.dispatchEvent(new Event('transitionend'));
  await microtasks();
  assert.deepEqual(notices, [MESSAGE]);
  owner.destroy();
});

test('the invalid-layer notice shows after the fallback second when no transitionend comes', async (t) => {
  const cover = Object.assign(new EventTarget(), { visibility: 'visible' });
  installBrowserGlobals(t, cover);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const notices = [];
  const { owner } = createOwner(INVALID, notices);
  owner.start();
  t.mock.timers.tick(1500);
  await owner.initialRestorePromise;
  await microtasks();
  assert.deepEqual(notices, []);

  cover.visibility = 'hidden';
  t.mock.timers.tick(1000);
  await microtasks();
  assert.deepEqual(notices, [MESSAGE]);
  owner.destroy();
});
