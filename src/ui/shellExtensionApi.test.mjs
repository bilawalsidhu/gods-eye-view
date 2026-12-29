import assert from 'node:assert/strict';
import test from 'node:test';

import { StyleManager } from './applicationShell.js';
import { createMapSourceControls } from './mapSourceControls.js';
import { ShellFacade } from './shellFacade.js';

test('ShellFacade exposes public setStyleParameter, showToast, and initialShareState', () => {
  const calls = [];
  const shareState = { layerOrigin: 'share-restore', dormantShare: true };
  const facade = Object.assign(Object.create(ShellFacade.prototype), {
    _visualSettings: {
      setStyleParameter: (name, value) => calls.push(['param', name, value]),
    },
    _feedback: {
      _showToast: (message) => calls.push(['toast', message]),
    },
    _shareRestoration: {
      _initialShareState: shareState,
      _hasShareState: true,
    },
  });

  facade.setStyleParameter('gain', 0.75);
  facade.showToast('Copied coordinates');
  assert.equal(facade.initialShareState, shareState);
  assert.equal(facade.hasShareState, true);
  assert.deepEqual(calls, [
    ['param', 'gain', 0.75],
    ['toast', 'Copied coordinates'],
  ]);
});

test('StyleManager exposes refreshMapSources, selectMapStack, and syncShare option on setMapStack', async () => {
  const calls = [];
  const shell = Object.assign(Object.create(StyleManager.prototype), {
    mapStackController: {
      getStacks: () => [
        { id: 'satellite-live', label: 'Satellite', available: true },
      ],
      getActiveId: () => 'satellite-live',
      getState: () => ({ activeId: 'satellite-live', lastError: null }),
    },
    _mapSourceControls: {
      refresh: () => calls.push(['refresh']),
      select: async (stackId, opts) => {
        calls.push(['select', stackId, opts]);
        return { activeId: stackId };
      },
    },
  });

  shell.refreshMapSources();
  const selected = await shell.selectMapStack('google-photoreal', {
    syncShare: false,
  });
  assert.deepEqual(selected, { activeId: 'google-photoreal' });

  const setResult = await shell.setMapStack('satellite-live', {
    syncShare: false,
  });
  assert.deepEqual(setResult, {
    ok: true,
    activeStack: 'satellite-live',
    error: null,
  });

  assert.deepEqual(calls, [
    ['refresh'],
    ['select', 'google-photoreal', { syncShare: false }],
    ['select', 'satellite-live', { syncShare: false }],
  ]);
});

test('mapSourceControls suppresses share sync callbacks during select(..., { syncShare: false })', async () => {
  let listener = null;
  let activeId = 'esri-imagery';
  const events = [];
  const controls = createMapSourceControls({
    controller: {
      getStacks: () => [
        { id: 'esri-imagery', label: 'Esri', available: true },
        { id: 'satellite-live', label: 'Satellite', available: true },
      ],
      getActiveId: () => activeId,
      getState: (status = 'ready') => ({ activeId, status }),
      setStack: async (stackId) => {
        activeId = stackId;
        listener?.();
        return { activeId, status: 'ready' };
      },
    },
    subscribe: (fn) => {
      listener = fn;
      return () => {
        listener = null;
      };
    },
    claimSelection: () => events.push('claim'),
    onStateChanged: () => events.push('syncShare'),
    onError: (msg) => events.push(`error:${msg}`),
  });

  await controls.select('satellite-live', { syncShare: false });
  assert.deepEqual(events, []);

  // External controller changes outside a suppressed select still sync share state.
  listener?.();
  assert.deepEqual(events, ['syncShare']);

  // Normal select with syncShare: true claims selection and syncs share state.
  await controls.select('esri-imagery', { syncShare: true });
  assert.ok(events.includes('claim'));
  // External controller switch to a different stack while a quiet select is pending
  // still notifies share sync.
  let resolveSlow;
  const slowControls = createMapSourceControls({
    controller: {
      getStacks: () => [
        { id: 'esri-imagery', label: 'Esri', available: true },
        { id: 'satellite-live', label: 'Satellite', available: true },
        { id: 'osm', label: 'OSM', available: true },
      ],
      getActiveId: () => activeId,
      getState: (status = 'ready') => ({ activeId, status }),
      setStack: (stackId) =>
        new Promise((resolve) => {
          resolveSlow = () => {
            activeId = stackId;
            listener?.();
            resolve({ activeId, status: 'ready' });
          };
        }),
    },
    subscribe: (fn) => {
      listener = fn;
      return () => {
        listener = null;
      };
    },
    claimSelection: () => events.push('claim'),
    onStateChanged: () => events.push(`syncShare:${activeId}`),
    onError: () => {},
  });
  events.length = 0;
  const pendingQuiet = slowControls.select('satellite-live', {
    syncShare: false,
  });
  activeId = 'osm';
  listener?.();
  assert.deepEqual(events, ['syncShare:osm']);
  resolveSlow();
  await pendingQuiet;
  assert.deepEqual(events, ['syncShare:osm']);
  slowControls.destroy();

  controls.destroy();
});
