// src/data/lifecycleVisibility.test.mjs — 1 s status/clock intervals skip work
// while document/visibilityTarget is hidden and catch up on return (HAL-1941 P1-10).
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, h } from 'vue';
import { createPinia } from 'pinia';
import { LayerLifecycle } from './lifecycle.js';
import { worldClock } from '../time/worldClock.js';
import { useWorldTimeStore } from '../ui/stores/worldTime.js';
import { useNow } from '../ui/useNow.js';

test('LayerLifecycle updateInterval: 0 skips 1 s status ticks when hidden and catches up on visible', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const listeners = new Set();
  const visibilityTarget = {
    hidden: true,
    visibilityState: 'hidden',
    addEventListener(type, fn) {
      if (type === 'visibilitychange') listeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'visibilitychange') listeners.delete(fn);
    },
  };

  const lifecycle = new LayerLifecycle({}, { visibilityTarget });
  lifecycle.register({
    id: 'test-status-layer',
    name: 'Test Status Layer',
    updateInterval: 0,
    init() {},
    enable() {},
    disable() {},
    update() {},
    destroy() {},
    getStats: () => ({ count: 1 }),
  });

  await lifecycle.setEnabled('test-status-layer', true);
  let statusEvents = 0;
  const off = lifecycle.subscribeActivity((event) => {
    if (event?.type === 'status') statusEvents += 1;
  });
  t.after(async () => {
    off();
    await lifecycle.destroyLayer('test-status-layer');
  });

  // Hidden tab: 5 seconds of interval ticks publish 0 status events.
  t.mock.timers.tick(5000);
  assert.equal(statusEvents, 0, '1 s status interval skips while hidden');

  // Returning to visible triggers an immediate catch-up status publish.
  visibilityTarget.hidden = false;
  visibilityTarget.visibilityState = 'visible';
  for (const fn of listeners) fn();
  assert.equal(statusEvents, 1, 'visibilitychange triggers status catch-up');

  // Visible interval ticks resume normally.
  t.mock.timers.tick(2000);
  assert.equal(statusEvents, 3, 'visible 1 s status ticks resume');
});

test('useWorldTimeStore and useNow 1 s intervals skip ticks when document is hidden', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    value: true,
  });
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'hidden',
  });
  t.after(() => {
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      value: false,
    });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
  });

  const offCoverage = worldClock.register({
    id: 'test-visibility',
    coverage: () => ({ start: Date.now() - 3600_000, end: Date.now() }),
  });
  worldClock.follow('test-visibility', true);
  worldClock.goLive();
  t.after(() => {
    worldClock.follow('test-visibility', false);
    offCoverage?.();
  });

  const pinia = createPinia();
  const worldTime = useWorldTimeStore(pinia);
  const beforeWorldNow = worldTime.time.timeMs;

  let clockRef;
  const app = createApp({
    setup() {
      clockRef = useNow();
      return () => h('div');
    },
  }).use(pinia);
  const host = document.body.appendChild(document.createElement('div'));
  app.mount(host);
  t.after(() => {
    app.unmount();
    host.remove();
  });
  const beforeUseNow = clockRef.value;

  // Advance Date.now and interval timers while hidden: neither 1 s timer updates.
  const origDateNow = Date.now;
  let fakeNow = origDateNow() + 5000;
  Date.now = () => fakeNow;
  t.after(() => {
    Date.now = origDateNow;
  });

  t.mock.timers.tick(5000);
  assert.equal(
    worldTime.time.timeMs,
    beforeWorldNow,
    'worldTime skips 1 s tick while hidden',
  );
  assert.equal(
    clockRef.value,
    beforeUseNow,
    'useNow skips 1 s tick while hidden',
  );

  // Becoming visible lets the 1 s timers update immediately / on next tick.
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    value: false,
  });
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'visible',
  });
  document.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(1000);
  assert.equal(
    worldTime.time.timeMs,
    fakeNow,
    'worldTime resumes when visible',
  );
  assert.equal(clockRef.value, fakeNow, 'useNow resumes when visible');
});
