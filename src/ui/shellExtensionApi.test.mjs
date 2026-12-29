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

test('mapSourceControls suppresses share sync across switching/ready/fallback for quiet selects without dropping overlapping external switches', async () => {
  let listener = null;
  let activeId = 'esri-imagery';
  let switchGen = 0;
  const events = [];
  const controls = createMapSourceControls({
    controller: {
      getStacks: () => [
        { id: 'esri-imagery', label: 'Esri', available: true },
        { id: 'satellite-live', label: 'Satellite', available: true },
        { id: 'osm', label: 'OSM', available: true },
      ],
      getActiveId: () => activeId,
      getSwitchGeneration: () => switchGen,
      getState: (status = 'ready') => ({ activeId, status }),
      setStack: async (stackId) => {
        switchGen++;
        // Real MapSourceController emits 'switching' BEFORE activeId changes.
        listener?.();
        await Promise.resolve();
        // Simulate fallback (satellite-live -> osm) still under the same quiet generation.
        activeId = stackId === 'satellite-live' ? 'osm' : stackId;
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
    onStateChanged: () => events.push(`syncShare:${activeId}`),
    onError: (msg) => events.push(`error:${msg}`),
  });

  // Quiet switch emitting switching (old activeId) -> ready (fallback activeId) stays silent.
  await controls.select('satellite-live', { syncShare: false });
  assert.deepEqual(events, []);

  // External controller changes outside a quiet select still sync share state.
  switchGen++;
  listener?.();
  assert.deepEqual(events, ['syncShare:osm']);

  // Normal select with syncShare: true claims selection and syncs share state.
  await controls.select('esri-imagery', { syncShare: true });
  assert.ok(events.includes('claim'));
  assert.ok(events.includes('syncShare:esri-imagery'));

  // External controller switch (new switchGen) landing while a quiet select is pending
  // still notifies share sync without dropping the external update.
  let resolveSlow;
  let slowGen = 0;
  const slowControls = createMapSourceControls({
    controller: {
      getStacks: () => [
        { id: 'esri-imagery', label: 'Esri', available: true },
        { id: 'satellite-live', label: 'Satellite', available: true },
        { id: 'osm', label: 'OSM', available: true },
      ],
      getActiveId: () => activeId,
      getSwitchGeneration: () => slowGen,
      getState: (status = 'ready') => ({ activeId, status }),
      setStack: (stackId) => {
        const myGen = ++slowGen;
        listener?.(); // synchronous 'switching' under quiet generation
        return new Promise((resolve) => {
          resolveSlow = () => {
            if (myGen === slowGen) {
              activeId = stackId;
              listener?.();
            }
            resolve({ activeId, status: 'ready' });
          };
        });
      },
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
  // External switch increments generation and lands first.
  slowGen++;
  activeId = 'osm';
  listener?.();
  assert.deepEqual(events, ['syncShare:osm']);
  resolveSlow();
  await pendingQuiet;
  assert.deepEqual(events, ['syncShare:osm']);
  slowControls.destroy();

  // Quiet select that returns early (unavailable stack, no generation bump) must
  // NOT suppress a synchronous external switch's 'switching' or 'ready' events.
  let unavailGen = 0;
  let unavailListener = null;
  let unavailStatus = 'ready';
  const unavailSeen = [];
  const unavailController = {
    getStacks: () => [],
    getActiveId: () => 'osm',
    getSwitchGeneration: () => unavailGen,
    getState: () => ({ activeId: 'osm', status: unavailStatus }),
    async setStack(id) {
      if (id === 'unavailable') return this.getState();
      unavailGen++;
      unavailStatus = 'switching';
      unavailListener?.();
      await Promise.resolve();
      unavailStatus = 'ready';
      unavailListener?.();
      return this.getState();
    },
  };
  const unavailControls = createMapSourceControls({
    controller: unavailController,
    subscribe: (fn) => {
      unavailListener = fn;
      return () => {
        unavailListener = null;
      };
    },
    onStateChanged: () => unavailSeen.push(unavailStatus),
  });
  await Promise.all([
    unavailControls.select('unavailable', { syncShare: false }),
    unavailController.setStack('external'),
  ]);
  assert.deepEqual(unavailSeen, ['switching', 'ready']);
  unavailControls.destroy();

  controls.destroy();
});
