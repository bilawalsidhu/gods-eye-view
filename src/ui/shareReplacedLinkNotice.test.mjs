// A notice already handed to ShellFeedback, queued behind another chip or
// showing, leaves the banner when another share opens in the tab.
import assert from 'node:assert/strict';
import test from 'node:test';

const MESSAGE = 'Shared layer selection could not be restored';

const prior = {
  window: globalThis.window,
  document: globalThis.document,
  requestAnimationFrame: globalThis.requestAnimationFrame,
  cancelAnimationFrame: globalThis.cancelAnimationFrame,
  getComputedStyle: globalThis.getComputedStyle,
};
globalThis.window = new EventTarget();
globalThis.document = {
  getElementById: () => null,
  addEventListener() {},
  removeEventListener() {},
  createElement: () => ({}),
  hidden: false,
};
globalThis.getComputedStyle = () => ({ visibility: 'hidden' });
globalThis.requestAnimationFrame = (callback) => {
  queueMicrotask(() => callback(0));
  return 1;
};
globalThis.cancelAnimationFrame = () => {};
test.after(() => {
  for (const [key, value] of Object.entries(prior)) {
    if (value === undefined) delete globalThis[key];
    else globalThis[key] = value;
  }
});

const { ShellFeedback } = await import('./shellFeedback.js');
const { ShareRestoration } = await import('./shareRestoration.js');

const microtasks = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

/** A page whose banner is ShellFeedback; `layers` drives its loading chip. */
function openPage(layers) {
  let chip = null;
  const feedback = new ShellFeedback({
    readLayers: () => layers,
    store: { publishLoading: (view) => (chip = view) },
  });
  feedback._armLoadingFeedbackTicker = () => {};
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
    showStatus: (message, options) =>
      feedback._showGlobalStatusNotice(message, options),
    feedback,
    updateFeedback: () => feedback._updateGlobalLoadingFeedback(),
  });
  owner.attachLinks({
    parseInitialHash: () => ({
      latitude: 30,
      longitude: -97,
      layerStateInvalid: true,
    }),
    applyState: async () => ({ camera: 'skipped' }),
    completeInitialRestore() {},
    watchNavigation: (callback) => {
      navigate = callback;
    },
  });
  owner.start();
  return {
    owner,
    feedback,
    // The banner's text while it shows, else null.
    banner: () => (chip && chip.hidden === false ? chip.label : null),
    navigate: (state) => navigate(state),
  };
}

const VALID = {
  latitude: 10,
  longitude: 20,
  layerStateInvalid: false,
  layerState: { enabledLayerIds: ['earthquakes'], options: {} },
};

test('a notice queued behind a retry chip does not appear over the link that replaced it', async (t) => {
  // An ALPR retry chip outranks every top-center notice while it lasts.
  const alpr = {
    id: 'alpr-cameras',
    name: 'ALPR cameras',
    enabled: true,
    stats: {
      status: 'unavailable',
      error: 'Unavailable',
      retryAt: Date.now() + 60_000,
    },
  };
  const page = openPage([alpr]);
  t.after(() => page.owner.destroy());
  page.owner._settleInitialShareRestore({
    status: 'settled',
    share: { camera: 'applied' },
    layers: [],
  });
  await microtasks();
  assert.notEqual(page.banner(), MESSAGE, 'the retry chip wins first');

  // The recipient opens a valid link in the tab; then the retry ends.
  await page.navigate(VALID);
  await microtasks();
  alpr.enabled = false;
  alpr.stats = {};
  page.feedback._updateGlobalLoadingFeedback(performance.now());
  assert.notEqual(
    page.banner(),
    MESSAGE,
    'the replaced link must not warn over the new one',
  );
});

test('a visible notice about a replaced link leaves the banner', async (t) => {
  const page = openPage([]);
  t.after(() => page.owner.destroy());
  page.owner._settleInitialShareRestore({
    status: 'settled',
    share: { camera: 'applied' },
    layers: [],
  });
  await microtasks();
  assert.equal(page.banner(), MESSAGE, 'shown for the invalid link');
  await page.navigate(VALID);
  await microtasks();
  page.feedback._updateGlobalLoadingFeedback(performance.now());
  assert.notEqual(page.banner(), MESSAGE);
});
