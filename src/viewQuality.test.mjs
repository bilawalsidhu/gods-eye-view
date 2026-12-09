import assert from 'node:assert/strict';
import test from 'node:test';
import { createPinia } from 'pinia';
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

test('missing or wholly unsupported quality is disabled without overwriting a saved preference', () => {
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
  }
});
