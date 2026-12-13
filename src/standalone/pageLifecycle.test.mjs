import test from 'node:test';
import assert from 'node:assert/strict';
import { installPageLifecycle } from './pageLifecycle.js';
import { createApplication } from '../app/application.js';
import { LayerLifecycle } from '../data/lifecycle.js';

function pageEvent(type, persisted) {
  const event = new Event(type);
  Object.defineProperty(event, 'persisted', { value: persisted });
  return event;
}

test('persisted pagehide pauses reversibly for bfcache and persisted pageshow resumes without destroying', () => {
  const win = new EventTarget();
  const doc = { hidden: false };
  const calls = [];
  const app = {
    getComponents: () => ({
      tools: {
        setPageSuspended(paused) {
          calls.push(['suspend', paused]);
        },
      },
    }),
    destroySync() {
      calls.push(['destroySync']);
    },
    destroy() {
      calls.push(['destroy']);
    },
  };

  const lifecycle = installPageLifecycle(app, { target: win, doc });
  win.dispatchEvent(pageEvent('pagehide', true));
  assert.equal(lifecycle.isPaused(), true);
  assert.equal(lifecycle.isUnloaded(), false);
  assert.deepEqual(calls, [['suspend', true]]);

  // Non-persisted pageshow does not falsely unpause a bfcache-paused page.
  win.dispatchEvent(pageEvent('pageshow', false));
  assert.equal(lifecycle.isPaused(), true);
  assert.deepEqual(calls, [['suspend', true]]);

  // Persisted pageshow restores cleanly.
  win.dispatchEvent(pageEvent('pageshow', true));
  assert.equal(lifecycle.isPaused(), false);
  assert.equal(lifecycle.isUnloaded(), false);
  assert.deepEqual(calls, [
    ['suspend', true],
    ['suspend', false],
  ]);

  lifecycle.dispose();
});

test('persisted pagehide falls back to frame.suspend when tools are not ready yet', () => {
  const win = new EventTarget();
  const doc = { hidden: false };
  const calls = [];
  const app = {
    getComponents: () => ({
      scene: {
        renderer: {
          frame: {
            suspend(paused) {
              calls.push(['frame.suspend', paused]);
            },
            requestRender(reason) {
              calls.push(['frame.requestRender', reason]);
            },
          },
        },
      },
    }),
    destroySync() {
      calls.push(['destroySync']);
    },
  };

  const lifecycle = installPageLifecycle(app, { target: win, doc });
  win.dispatchEvent(pageEvent('pagehide', true));
  win.dispatchEvent(pageEvent('pageshow', true));
  assert.deepEqual(calls, [
    ['frame.suspend', true],
    ['frame.suspend', false],
    ['frame.requestRender', 'bfcache-restore'],
  ]);

  // If document is still hidden on pageshow, frame stays suspended.
  calls.length = 0;
  doc.hidden = true;
  win.dispatchEvent(pageEvent('pagehide', true));
  win.dispatchEvent(pageEvent('pageshow', true));
  assert.deepEqual(calls, [['frame.suspend', true]]);
  lifecycle.dispose();
});

test('non-persisted pagehide synchronously tears down the app and detaches listeners', () => {
  const win = new EventTarget();
  const calls = [];
  const app = {
    getComponents: () => ({
      tools: {
        setPageSuspended(paused) {
          calls.push(['suspend', paused]);
        },
      },
    }),
    destroySync() {
      calls.push(['destroySync']);
    },
  };

  const lifecycle = installPageLifecycle(app, { target: win, doc: {} });
  win.dispatchEvent(pageEvent('pagehide', false));
  // Synchronous: already destroyed before returning to the event loop.
  assert.equal(lifecycle.isUnloaded(), true);
  assert.equal(lifecycle.isPaused(), false);
  assert.deepEqual(calls, [['destroySync']]);

  // Subsequent events are ignored.
  win.dispatchEvent(pageEvent('pagehide', false));
  win.dispatchEvent(pageEvent('pageshow', true));
  assert.deepEqual(calls, [['destroySync']]);
});

test('non-persisted pagehide before application promise resolves tears down as soon as it resolves', async () => {
  const win = new EventTarget();
  const pending = Promise.withResolvers();
  const calls = [];
  const lifecycle = installPageLifecycle(pending.promise, {
    target: win,
    doc: {},
  });

  win.dispatchEvent(pageEvent('pagehide', false));
  assert.equal(lifecycle.isUnloaded(), true);

  pending.resolve({
    destroySync() {
      calls.push('destroySync');
    },
  });
  await pending.promise;
  await Promise.resolve();
  assert.deepEqual(calls, ['destroySync']);
});

test('createApplication.destroySync synchronously stops layer loops, workers, and WebGL contexts on non-persisted pagehide', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const win = new EventTarget();
  const events = [];
  let workerTerminated = false;
  let contextLost = false;
  let loopRunning = true;
  let intervalTicks = 0;

  const dataManager = new LayerLifecycle(
    { isDestroyed: () => false },
    { visibilityTarget: new EventTarget() },
  );
  dataManager.register({
    id: 'worker-layer',
    name: 'Worker Layer',
    updateInterval: 250,
    init() {},
    enable() {
      events.push('layer:enable');
    },
    update() {
      intervalTicks += 1;
    },
    disable() {
      events.push('layer:disable');
    },
    destroy() {
      workerTerminated = true;
      events.push('layer:destroy');
    },
  });
  dataManager.finalizeRegistrations([
    { id: 'worker-layer', disposition: 'local-only' },
  ]);

  const app = createApplication({
    createScene({ defer }) {
      defer(() => {
        loopRunning = false;
        contextLost = true;
        events.push('scene:destroy');
      });
      return {
        renderer: {
          frame: {
            suspend(paused) {
              loopRunning = !paused;
              events.push(`frame:suspend:${paused}`);
            },
          },
        },
      };
    },
    createControls({ defer }) {
      defer(() => events.push('controls:destroy'));
      return {};
    },
    createData({ defer }) {
      defer(async () => {
        await dataManager.destroyAll();
        events.push('data:async-cleanup');
      });
      return { dataManager };
    },
    createTools({ defer }) {
      defer(() => events.push('tools:destroy'));
      return {
        setPageSuspended(paused) {
          loopRunning = !paused;
          events.push(`tools:suspend:${paused}`);
        },
      };
    },
  });

  await app.start();
  await dataManager.setEnabled('worker-layer', true);
  events.length = 0;
  intervalTicks = 0;

  const lifecycle = installPageLifecycle(app, { target: win, doc: {} });

  // First: bfcache round-trip keeps loops/workers/context intact.
  win.dispatchEvent(pageEvent('pagehide', true));
  assert.equal(loopRunning, false);
  assert.equal(workerTerminated, false);
  assert.equal(contextLost, false);
  win.dispatchEvent(pageEvent('pageshow', true));
  assert.equal(loopRunning, true);
  assert.equal(workerTerminated, false);
  assert.equal(contextLost, false);

  // Second: non-persisted exit synchronously tears down everything before any await.
  events.length = 0;
  win.dispatchEvent(pageEvent('pagehide', false));
  assert.equal(workerTerminated, true, 'worker terminated synchronously');
  assert.equal(contextLost, true, 'WebGL context released synchronously');
  assert.equal(loopRunning, false, 'render loop stopped synchronously');
  assert.equal(dataManager.layers.size, 0, 'layer registry cleared');
  assert.equal(app.getState().status, 'destroyed');
  assert.deepEqual(events, [
    'layer:disable',
    'layer:destroy',
    'tools:destroy',
    'controls:destroy',
    'scene:destroy',
  ]);

  // No layer update intervals fire after synchronous teardown.
  t.mock.timers.tick(2_000);
  assert.equal(intervalTicks, 0);
  lifecycle.dispose();
});
