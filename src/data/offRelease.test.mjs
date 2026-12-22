import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LayerLifecycle, OFF_RELEASE_MS } from './lifecycle.js';

function layer(calls, extra = {}) {
  return {
    id: 'feed',
    name: 'Feed',
    getStats: () => ({ count: 0 }),
    async init() {
      calls.push('init');
    },
    enable() {
      calls.push('enable');
    },
    disable() {
      calls.push('disable');
    },
    async update() {},
    ...extra,
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('a layer off for OFF_RELEASE_MS frees its memory, and is initialized again when switched on if its release undid init', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const lifecycle = new LayerLifecycle({});
  lifecycle.register(
    layer(calls, {
      releaseMemory() {
        calls.push('release');
        return true;
      },
      releaseMemoryNeedsInit: true,
    }),
  );
  await lifecycle.setEnabled('feed', true);
  await lifecycle.setEnabled('feed', false);
  t.mock.timers.tick(OFF_RELEASE_MS - 1);
  await flush();
  assert.ok(!calls.includes('release'), 'not before the time');
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(calls, ['init', 'enable', 'disable', 'release']);
  await lifecycle.setEnabled('feed', true);
  assert.deepEqual(calls.slice(4), ['init', 'enable']);
  assert.equal(lifecycle.isEnabled('feed'), true);
});

test('a layer switched back on before OFF_RELEASE_MS keeps its memory', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const lifecycle = new LayerLifecycle({});
  lifecycle.register(
    layer(calls, {
      releaseMemory() {
        calls.push('release');
        return true;
      },
    }),
  );
  await lifecycle.setEnabled('feed', true);
  await lifecycle.setEnabled('feed', false);
  t.mock.timers.tick(OFF_RELEASE_MS / 2);
  await lifecycle.setEnabled('feed', true);
  t.mock.timers.tick(OFF_RELEASE_MS);
  await flush();
  assert.deepEqual(calls, ['init', 'enable', 'disable', 'enable']);
});

test('a release whose layer keeps its init does not initialize it again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const lifecycle = new LayerLifecycle({});
  lifecycle.register(
    layer(calls, {
      releaseMemory() {
        calls.push('release');
        return true;
      },
    }),
  );
  await lifecycle.setEnabled('feed', true);
  await lifecycle.setEnabled('feed', false);
  t.mock.timers.tick(OFF_RELEASE_MS);
  await flush();
  await lifecycle.setEnabled('feed', true);
  assert.deepEqual(calls, ['init', 'enable', 'disable', 'release', 'enable']);
});

test('releaseLayerMemory refuses a layer that is on, and one with nothing to free', async () => {
  const calls = [];
  const lifecycle = new LayerLifecycle({});
  lifecycle.register(
    layer(calls, {
      releaseMemory() {
        calls.push('release');
        return true;
      },
    }),
  );
  await lifecycle.setEnabled('feed', true);
  assert.equal(await lifecycle.releaseLayerMemory('feed'), false);
  assert.ok(!calls.includes('release'));
  const plain = new LayerLifecycle({});
  plain.register(layer([]));
  await plain.setEnabled('feed', true);
  await plain.setEnabled('feed', false);
  assert.equal(await plain.releaseLayerMemory('feed'), false);
});

test('a switch-on that is aborted leaves the layer off, and it is freed after OFF_RELEASE_MS', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  let started;
  const begun = new Promise((resolve) => (started = resolve));
  let finish;
  let block = false;
  const lifecycle = new LayerLifecycle({});
  lifecycle.register(
    layer(calls, {
      enable() {
        calls.push('enable');
        if (!block) return true;
        started();
        return new Promise((resolve) => (finish = resolve));
      },
      releaseMemory() {
        calls.push('release');
        return true;
      },
    }),
  );
  await lifecycle.setEnabled('feed', true);
  await lifecycle.setEnabled('feed', false);
  block = true;
  const controller = new AbortController();
  const switching = lifecycle.setEnabled('feed', true, {
    signal: controller.signal,
  });
  await begun;
  controller.abort();
  finish(true);
  await switching;
  await flush();
  assert.equal(lifecycle.isEnabled('feed'), false);
  t.mock.timers.tick(OFF_RELEASE_MS);
  await flush();
  await flush();
  assert.equal(calls.at(-1), 'release');
});

test('listeners hear memory-released when a layer is freed', async () => {
  const lifecycle = new LayerLifecycle({});
  lifecycle.register(
    layer([], {
      releaseMemory: () => true,
    }),
  );
  const heard = [];
  lifecycle.subscribe((change) => {
    if (change?.type === 'memory-released') heard.push(change.layerId);
  });
  await lifecycle.setEnabled('feed', true);
  await lifecycle.setEnabled('feed', false);
  assert.equal(await lifecycle.releaseLayerMemory('feed'), true);
  assert.deepEqual(heard, ['feed']);
});

test('releaseLayerMemory on a layer whose disable frees it says so only once it is off', async () => {
  let started;
  const begun = new Promise((resolve) => (started = resolve));
  let finish = null;
  const lifecycle = new LayerLifecycle({});
  lifecycle.register(
    layer([], {
      releasesMemoryOnDisable: true,
      disable() {
        started();
        return new Promise((resolve) => (finish = resolve));
      },
    }),
  );
  await lifecycle.setEnabled('feed', true);
  assert.equal(await lifecycle.releaseLayerMemory('feed'), false, 'on');
  const switchingOff = lifecycle.setEnabled('feed', false);
  await begun;
  assert.equal(
    await lifecycle.releaseLayerMemory('feed'),
    false,
    'mid switch-off',
  );
  finish();
  await switchingOff;
  assert.equal(await lifecycle.releaseLayerMemory('feed'), true, 'off');
});
