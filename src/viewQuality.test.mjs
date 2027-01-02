import assert from 'node:assert/strict';
import test from 'node:test';
import { createPinia } from 'pinia';
import { createStubRenderer } from './render/stub/index.js';
import { memoryStorage } from './testSupport/memoryStorage.mjs';
import { useDisplayStore } from './ui/stores/display.js';
import { createViewFrameRate } from './viewFrameRate.js';
import { createViewQuality } from './viewQuality.js';

const key = 'godsEyeView.qualityPreset';
const desktop = { touchOnly: false, devicePixelRatio: 3 };
const patches = {
  low: {
    pixelRatio: 1,
    msaa: 0,
    tiles3dDetail: 0.35,
    terrainDetail: 0.4,
    imageryDetail: 0.5,
    particles: 0.35,
    postFx: 'low',
    milkyWay: 'low',
  },
  balanced: {
    pixelRatio: 1.5,
    msaa: 2,
    tiles3dDetail: 0.55,
    terrainDetail: 0.6,
    particles: 0.65,
  },
  high: {
    pixelRatio: 2,
    msaa: 4,
    tiles3dDetail: 0.85,
    terrainDetail: 0.85,
    particles: 1,
  },
  ultra: {
    pixelRatio: 3,
    msaa: 4,
    tiles3dDetail: 1,
    terrainDetail: 1,
    particles: 1,
  },
};

function fixture(browser, storage = memoryStorage()) {
  const store = useDisplayStore(createPinia());
  const applied = [];
  let probes = 0;
  const view = createViewQuality({
    store,
    storage,
    quality: {
      probe() {
        probes++;
        return { browser };
      },
      set(patch) {
        applied.push(patch);
        return [];
      },
    },
  });
  return { store, view, applied, probes: () => probes };
}

test('Auto resolves from the boot probe, including mobile, low-end Macs, and desktop browsers without memory or GPU timing', () => {
  for (const [browser, resolved, pixelRatio] of [
    [desktop, 'high', 2],
    [{ ...desktop, hardwareConcurrency: 12 }, 'high', 2],
    [{ ...desktop, hardwareConcurrency: 8 }, 'balanced', 1.5],
    [{ ...desktop, hardwareConcurrency: 4 }, 'low', 1],
    [{ ...desktop, deviceMemory: 4 }, 'low', 1],
    [{ ...desktop, deviceMemory: 8 }, 'balanced', 1.5],
    [{ ...desktop, touchOnly: true, deviceMemory: 8 }, 'balanced', 1.5],
    [{ ...desktop, touchOnly: true, deviceMemory: 4 }, 'low', 1],
    [{ ...desktop, touchOnly: true }, 'low', 1],
    [{ ...desktop, devicePixelRatio: 1 }, 'high', 1],
    [{ devicePixelRatio: NaN }, 'balanced', 1],
  ]) {
    const { store, applied } = fixture(
      browser,
      memoryStorage({ [key]: 'invalid' }),
    );
    assert.deepEqual(store.quality, {
      preset: 'auto',
      resolved,
      available: true,
    });
    assert.deepEqual(applied, [{ ...patches[resolved], pixelRatio }]);
  }
});

test('Auto picks Balanced on a desktop screen where High would draw more than 4 megapixels', () => {
  for (const [browser, resolved, pixelRatio] of [
    // 1440 x 900 at density 2: High would draw 5.18 Mpx.
    [{ ...desktop, devicePixelRatio: 2, screen: [1440, 900] }, 'balanced', 1.5],
    // Density 3 is measured at High's cap of 2: 3.2 Mpx, not 7.2.
    [{ ...desktop, screen: [1000, 800] }, 'high', 2],
    [
      { ...desktop, devicePixelRatio: 2, screen: [1920, 1080] },
      'balanced',
      1.5,
    ],
    [{ ...desktop, devicePixelRatio: 1, screen: [1920, 1080] }, 'high', 1],
    [{ ...desktop, devicePixelRatio: 1, screen: [2560, 1440] }, 'high', 1],
    // Exactly 4 Mpx keeps High.
    [{ ...desktop, devicePixelRatio: 1, screen: [2000, 2000] }, 'high', 1],
    // A large monitor of ordinary density keeps High however many pixels it
    // has: 3440 x 1440 at the system's 120 % (4.95 Mpx), in a window with a
    // sidebar; 4K at 100, 125 and 150 % (8.29 Mpx); 5120 x 1440.
    [
      {
        ...desktop,
        devicePixelRatio: 1.2,
        screen: [2867, 1200],
        window: { innerWidth: 2017, outerWidth: 2085 },
      },
      'high',
      1.2,
    ],
    [
      {
        ...desktop,
        devicePixelRatio: 1,
        screen: [3840, 2160],
        window: { innerWidth: 3840, outerWidth: 3840 },
      },
      'high',
      1,
    ],
    [
      {
        ...desktop,
        devicePixelRatio: 1.25,
        screen: [3072, 1728],
        window: { innerWidth: 3072, outerWidth: 3072 },
      },
      'high',
      1.25,
    ],
    [
      {
        ...desktop,
        devicePixelRatio: 1.5,
        screen: [2560, 1440],
        window: { innerWidth: 2544, outerWidth: 2560 },
      },
      'high',
      1.5,
    ],
    [
      {
        ...desktop,
        devicePixelRatio: 1,
        screen: [5120, 1440],
        window: { innerWidth: 5120, outerWidth: 5120 },
      },
      'high',
      1,
    ],
    // Turned upright.
    [
      {
        ...desktop,
        devicePixelRatio: 1.25,
        screen: [1728, 3072],
        window: { innerWidth: 1728, outerWidth: 1728 },
      },
      'high',
      1.25,
    ],
    // The page zoomed in a little, to 125 %.
    [
      {
        ...desktop,
        devicePixelRatio: 1.25,
        screen: [3840, 2160],
        window: { innerWidth: 3072, outerWidth: 3840 },
      },
      'high',
      1.25,
    ],
    // A dense monitor takes Balanced: 5K at 200 %, also with a panel beside
    // the page (as zooming in, it narrows the page in its window) and zoomed
    // out to 80 %; 4K at 175 %. So does a laptop's 2560 x 1600 at 150 %.
    [
      {
        ...desktop,
        devicePixelRatio: 2,
        screen: [2560, 1440],
        window: { innerWidth: 2560, outerWidth: 2560 },
      },
      'balanced',
      1.5,
    ],
    [
      {
        ...desktop,
        devicePixelRatio: 2,
        screen: [2560, 1440],
        window: { innerWidth: 2000, outerWidth: 2560 },
      },
      'balanced',
      1.5,
    ],
    [
      {
        ...desktop,
        devicePixelRatio: 1.6,
        screen: [2560, 1440],
        window: { innerWidth: 3200, outerWidth: 2560 },
      },
      'balanced',
      1.5,
    ],
    [
      {
        ...desktop,
        devicePixelRatio: 1.75,
        screen: [2194, 1234],
        window: { innerWidth: 2000, outerWidth: 2194 },
      },
      'balanced',
      1.5,
    ],
    [
      {
        ...desktop,
        devicePixelRatio: 1.5,
        screen: [1707, 1067],
        window: { innerWidth: 1707, outerWidth: 1707 },
      },
      'balanced',
      1.5,
    ],
    // Nor is a laptop's 3200 x 2000 at 150 % a large monitor.
    [
      {
        ...desktop,
        devicePixelRatio: 1.5,
        screen: [2133, 1333],
        window: { innerWidth: 2133, outerWidth: 2133 },
      },
      'balanced',
      1.5,
    ],
    // Firefox scales the screen and both window widths with the zoom: a 1920 x
    // 1080 screen of density 2 at 80 %.
    [
      {
        ...desktop,
        devicePixelRatio: 1.579,
        screen: [2432, 1368],
        window: { innerWidth: 2432, outerWidth: 2432 },
      },
      'balanced',
      1.5,
    ],
    // With the window's widths unknown (a page in a frame), so is the zoom:
    // this could be a 5K screen at 200 %, zoomed out.
    [
      { ...desktop, devicePixelRatio: 1.6, screen: [2560, 1440] },
      'balanced',
      1.5,
    ],
    // A modest machine stays Balanced on a large monitor.
    [
      {
        ...desktop,
        hardwareConcurrency: 8,
        devicePixelRatio: 1,
        screen: [3840, 2160],
        window: { innerWidth: 3840, outerWidth: 3840 },
      },
      'balanced',
      1,
    ],
    // An unknown screen keeps High.
    [{ ...desktop, devicePixelRatio: 2, screen: [0, 0] }, 'high', 2],
    // The limit only lowers High: a Low machine stays Low on a large screen.
    [
      { ...desktop, deviceMemory: 4, devicePixelRatio: 2, screen: [1440, 900] },
      'low',
      1,
    ],
    // Chromium page zoom scales the density but not screen.*; the window's
    // inner/outer width undoes it. 2560 x 1440 at 110 %: 3.69 Mpx; 1920 x
    // 1080 at 150 %: 2.07 Mpx; 1440 x 900 Retina at 80 %: 5.18 Mpx.
    [
      {
        ...desktop,
        devicePixelRatio: 1.1,
        screen: [2560, 1440],
        window: { innerWidth: 2327, outerWidth: 2560 },
      },
      'high',
      1.1,
    ],
    [
      {
        ...desktop,
        devicePixelRatio: 1.5,
        screen: [1920, 1080],
        window: { innerWidth: 1280, outerWidth: 1920 },
      },
      'high',
      1.5,
    ],
    [
      {
        ...desktop,
        devicePixelRatio: 1.6,
        screen: [1440, 900],
        window: { innerWidth: 1800, outerWidth: 1440 },
      },
      'balanced',
      1.5,
    ],
    // A smaller window at 100 % is still measured full-screen.
    [
      {
        ...desktop,
        devicePixelRatio: 2,
        screen: [1440, 900],
        window: { innerWidth: 1200, outerWidth: 1200 },
      },
      'balanced',
      1.5,
    ],
  ]) {
    const [width, height] = browser.screen;
    const { store, applied } = fixture({
      ...browser,
      screen: { width, height },
    });
    const label = `${width} x ${height} at ${browser.devicePixelRatio}`;
    assert.equal(store.quality.resolved, resolved, label);
    assert.deepEqual(applied, [{ ...patches[resolved], pixelRatio }], label);
  }
});

test('manual presets and Auto survive reload, with Auto resolved anew on that boot', () => {
  const storage = memoryStorage();
  const { store, view, applied, probes } = fixture(desktop, storage);
  const rates = [];
  const frame = createViewFrameRate({
    store,
    storage,
    apply: (fps) => rates.push(fps),
  });
  store.act('setFrameRate', 120);
  for (const preset of ['low', 'balanced', 'high', 'ultra']) {
    store.act('setQualityPreset', preset);
    assert.deepEqual(applied.at(-1), patches[preset]);
    assert.equal(storage.getItem(key), preset);
    const reload = fixture(desktop, storage);
    assert.equal(reload.store.quality.preset, preset);
    assert.deepEqual(reload.applied, [patches[preset]]);
    reload.view.destroy();
  }
  store.act('setQualityPreset', 'auto');
  store.act('setQualityPreset', 'auto');
  store.act('setQualityPreset', 'targetFps');
  assert.equal(applied.length, 6);
  assert.deepEqual(applied.at(-1), patches.high);
  assert.equal(probes(), 1);
  assert.equal(storage.getItem(key), 'auto');
  const reload = fixture({ ...desktop, touchOnly: true }, storage);
  assert.equal(reload.store.quality.resolved, 'low');
  assert.deepEqual(rates, [60, 120]);
  assert.equal(store.frameRate.fps, 120);
  view.destroy();
  assert.equal(store.quality, null);
  store.act('setQualityPreset', 'ultra');
  assert.equal(applied.length, 6);
  assert.equal(store.frameRate.fps, 120);
  frame.destroy();
});

test('a partial renderer gets only its supported keys and sample counts, even if the probe fails', () => {
  const store = useDisplayStore(createPinia());
  const applied = [];
  const fail = () => {
    throw new Error('unavailable');
  };
  createViewQuality({
    store,
    storage: { getItem: fail, setItem: fail },
    quality: {
      probe: fail,
      knobs: () => [
        { key: 'msaa', options: [0, 2] },
        { key: 'tiles3dDetail' },
        { key: 'targetFps' },
      ],
      set(patch) {
        applied.push(patch);
        return ['tiles3dDetail'];
      },
    },
  });
  assert.equal(store.quality.resolved, 'balanced');
  store.act('setQualityPreset', 'ultra');
  assert.equal(store.quality.available, true);
  assert.deepEqual(applied, [
    { msaa: 2, tiles3dDetail: 0.55 },
    { msaa: 2, tiles3dDetail: 1 },
  ]);
});

test('resetQualityPreset restores Auto and overwrites saved quality across tabs', (t) => {
  const renderer = createStubRenderer();
  const { quality } = renderer;
  const store = useDisplayStore(createPinia());
  const storage = memoryStorage();
  const view = createViewQuality({ store, quality, storage });
  t.after(() => {
    view.destroy();
    renderer.destroy();
  });
  store.act('setQualityPreset', 'low');
  assert.equal(storage.getItem(key), 'low');
  store.act('resetQualityPreset');
  assert.equal(store.quality.preset, 'auto');
  assert.equal(storage.getItem(key), 'auto');
  storage.setItem(key, 'low');
  store.act('resetQualityPreset');
  assert.equal(store.quality.preset, 'auto');
  assert.equal(storage.getItem(key), 'auto');
});

test('resetQualityPreset reapplies the resolved Auto tier patch', () => {
  const store = useDisplayStore(createPinia());
  const storage = memoryStorage();
  const applied = [];
  createViewQuality({
    store,
    storage,
    quality: {
      probe: () => ({
        browser: {
          touchOnly: true,
          hardwareConcurrency: 8,
          devicePixelRatio: 2,
        },
      }),
      knobs: () => [{ key: 'msaa', options: [0, 2, 4] }],
      set(patch) {
        applied.push(patch);
      },
    },
  });
  store.act('setQualityPreset', 'high');
  store.act('setQualityPreset', 'low');
  store.act('resetQualityPreset');
  assert.equal(store.quality.preset, 'auto');
  assert.equal(store.quality.resolved, 'balanced');
  assert.equal(storage.getItem(key), 'auto');
  assert.equal(applied.at(-1).msaa, patches.balanced.msaa);
});

test('unsupported quality keeps the saved preference until an explicit reset', () => {
  for (const quality of [
    undefined,
    { knobs: () => [{ key: 'targetFps' }], set: assert.fail },
    { set: (patch) => Object.keys(patch) },
  ]) {
    const store = useDisplayStore(createPinia());
    const storage = memoryStorage({ [key]: 'high' });
    createViewQuality({ store, storage, quality });
    assert.deepEqual(store.quality, {
      preset: 'high',
      resolved: 'high',
      available: false,
    });
    store.act('setQualityPreset', 'ultra');
    assert.equal(storage.getItem(key), 'high');
    store.act('resetQualityPreset');
    assert.equal(store.quality.preset, 'auto');
    assert.equal(store.quality.available, false);
    assert.equal(storage.getItem(key), 'auto');
  }
});
