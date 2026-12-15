import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createSmartLayersController } from './controller.js';
import { planSmartLayers, priorityFor } from './policy.js';
import {
  clickCard,
  registerClickClaim,
  unregisterClickClaim,
} from '../data/pickRegistry.js';
import {
  _connectContextCard,
  closeContextCard,
  openContextCard,
} from '../ui/contextCard.js';
import { createControls } from '../layers/traffic/controls.js';
import { createState } from '../layers/traffic/state.js';

function createFakeTimers(startMs = 1_700_000_000_000) {
  let now = startMs;
  let seq = 1;
  const tasks = new Map();
  return {
    now: () => now,
    setTimeout(fn, ms) {
      const id = seq++;
      tasks.set(id, { fn, due: now + Math.max(0, Number(ms) || 0) });
      return id;
    },
    clearTimeout(id) {
      tasks.delete(id);
    },
    async advance(ms) {
      const target = now + ms;
      while (true) {
        let nextId = null;
        let nextDue = Infinity;
        for (const [id, entry] of tasks) {
          if (entry.due <= target && entry.due < nextDue) {
            nextId = id;
            nextDue = entry.due;
          }
        }
        if (nextId == null) break;
        const entry = tasks.get(nextId);
        tasks.delete(nextId);
        now = entry.due;
        entry.fn();
        await Promise.resolve();
      }
      now = target;
      await Promise.resolve();
    },
  };
}

function createFakeCamera(initialHeightM = 18_000) {
  let height = initialHeightM;
  const listeners = new Map();
  return {
    flying: false,
    pose: () => ({ lat: 37.7749, lon: -122.4194, height }),
    viewRectangle: () => null,
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return () => listeners.get(event)?.delete(fn);
    },
    setHeight(next) {
      height = next;
    },
    emit(event) {
      for (const fn of [...(listeners.get(event) || [])]) fn();
    },
  };
}

function createFakeManager(layerModules) {
  const layers = new Map();
  const enabled = new Set();
  for (const [id, mod] of Object.entries(layerModules)) {
    layers.set(id, { id, module: mod });
  }
  return {
    layers,
    enabled,
    getAll: () =>
      [...layers.keys()].map((id) => ({
        id,
        enabled: enabled.has(id),
        loading: false,
      })),
    async setEnabled(id, next) {
      if (next) enabled.add(id);
      else enabled.delete(id);
      return true;
    },
  };
}

describe('Wave 1 + Wave 2 combined seam', () => {
  it('LOCAL_FIRST[5] places traffic ahead of regional tail so Balanced and High desktop admit G5 city flow', () => {
    const order = priorityFor(5, 'balanced');
    assert.equal(order.indexOf('traffic'), 3);
    const plan = planSmartLayers({
      band: 5,
      profile: 'desktop',
      tier: 'balanced',
      cityFlow: true,
      lookAt: { lat: 37.7749, lon: -122.4194 },
      camerasNear: true,
    });
    assert.ok(plan.enable.includes('traffic'));
  });

  it('fast-climb keeps city-capable traffic active across 45–50.4 km and retires it above 50.4 km', async () => {
    const timers = createFakeTimers();
    const camera = createFakeCamera(20_000);
    const trafficMod = {
      canShowCityFlow: () => true,
      setAutoManaged() {},
      setActivityTier() {},
      setLayerOpacity() {},
    };
    const manager = createFakeManager({
      flights: {},
      military: {},
      traffic: trafficMod,
    });

    const controller = createSmartLayersController({
      manager,
      camera,
      timers,
      profile: () => 'desktop',
      displayQuality: { preset: 'auto', resolved: 'high' },
      storage: null,
      reducedMotion: true,
    });
    controller.setEnabled(true);
    await timers.advance(2_000);
    assert.equal(manager.enabled.has('traffic'), true);

    // Climb into the 45–50.4 km hysteresis shoulder: must stay active mid-climb.
    camera.setHeight(47_000);
    camera.emit('moveStart');
    camera.emit('changed');
    await Promise.resolve();
    assert.equal(manager.enabled.has('traffic'), true);

    // Climb past the 50.4 km hysteretic G5 exit: retires immediately on fast climb.
    camera.setHeight(52_000);
    camera.emit('changed');
    await Promise.resolve();
    assert.equal(manager.enabled.has('traffic'), false);

    controller.destroy();
  });

  it('forwards adaptive quality tier changes to traffic setActivityTier and resets on relinquish', async () => {
    const timers = createFakeTimers();
    const camera = createFakeCamera(20_000);
    const frameHandlers = new Set();
    const frameSignals = {
      on(event, fn) {
        if (event === 'frame') frameHandlers.add(fn);
        return () => frameHandlers.delete(fn);
      },
    };
    const tiers = [];
    const trafficMod = {
      canShowCityFlow: () => true,
      setAutoManaged() {},
      setActivityTier(tier) {
        tiers.push(tier);
      },
      setLayerOpacity() {},
    };
    const manager = createFakeManager({
      flights: {},
      traffic: trafficMod,
    });

    const controller = createSmartLayersController({
      manager,
      camera,
      timers,
      profile: () => 'desktop',
      displayQuality: { preset: 'auto', resolved: 'ultra' },
      frameSignals,
      frameRate: () => 60,
      storage: null,
      reducedMotion: true,
    });
    controller.setEnabled(true);
    await timers.advance(2_000);
    assert.equal(tiers.at(-1), 'ultra');

    // Simulate two expensive 30-frame motion windows so adaptive drops ultra -> high
    // while traffic ownership remains unchanged.
    camera.emit('moveStart');
    for (let i = 0; i < 60; i++) {
      for (const fn of frameHandlers) fn({ cpuMs: 30, gpuMs: 30 });
    }
    camera.emit('moveEnd');
    await timers.advance(2_000);
    assert.equal(tiers.at(-1), 'high');

    // Relinquishing ownership resets activity tier to null.
    controller.setEnabled(false);
    assert.equal(tiers.at(-1), null);
    controller.destroy();
  });

  it('fallback click claims yield to label/station claims regardless of registration order', () => {
    const hitA = { sourceId: 'installations', entryId: 'base-1' };
    const hitRoad = { sourceId: 'traffic', entryId: 'seg-1' };
    try {
      // Traffic registered BEFORE installations
      registerClickClaim('traffic', () => hitRoad, { fallback: true });
      registerClickClaim('installations', () => hitA);
      assert.deepEqual(clickCard({ screenPosition: { x: 10, y: 10 } }), hitA);

      unregisterClickClaim('traffic');
      unregisterClickClaim('installations');

      // Traffic registered AFTER installations
      registerClickClaim('installations', () => hitA);
      registerClickClaim('traffic', () => hitRoad, { fallback: true });
      assert.deepEqual(clickCard({ screenPosition: { x: 10, y: 10 } }), hitA);

      // When primary claim misses, fallback road claim wins
      unregisterClickClaim('installations');
      assert.deepEqual(
        clickCard({ screenPosition: { x: 10, y: 10 } }),
        hitRoad,
      );
    } finally {
      unregisterClickClaim('traffic');
      unregisterClickClaim('installations');
    }
  });

  it('identity-matched closeContextCard closes only matching outgoing cards', () => {
    let activeCard = null;
    const disconnect = _connectContextCard({
      select(item) {
        activeCard = item;
        return true;
      },
      clear() {
        activeCard = null;
      },
      clearIfMatch({ layerId, id }) {
        if (activeCard?.layerId === layerId && activeCard?.id === String(id)) {
          activeCard = null;
        }
      },
    });
    try {
      openContextCard({ layerId: 'traffic', id: 'seg-1' });
      assert.equal(activeCard?.id, 'seg-1');

      // Replacement card is never disturbed by stale traffic close
      openContextCard({ layerId: 'air-quality', id: 'st-9' });
      closeContextCard({ layerId: 'traffic', id: 'seg-1', ifMatchOnly: true });
      assert.equal(activeCard?.layerId, 'air-quality');

      // Matching stale traffic card closes cleanly
      openContextCard({ layerId: 'traffic', id: 'seg-1' });
      closeContextCard({ layerId: 'traffic', id: 'seg-1', ifMatchOnly: true });
      assert.equal(activeCard, null);
    } finally {
      disconnect();
    }
  });

  it('traffic getDetectableObjects respects composed Auto dissolve opacity', () => {
    const state = createState({ source: {} });
    state._enabled = true;
    state._band = 6;
    state._showDots = true;
    state._detailEffAlpha = 1;
    state._layerOpacity = 1;
    state._dots = [
      {
        id: 'd1',
        bucket: 'free',
        point: { show: true, pos: { x: 1, y: 2, z: 3 } },
      },
    ];
    const { methods: controls } = createControls({
      state,
      parts: {},
      source: {},
    });

    const full = controls.getDetectableObjects();
    assert.equal(full.length, 1);
    const fullAlpha = full[0].bracketAlpha;

    state._layerOpacity = 0.7;
    const dimmed = controls.getDetectableObjects();
    assert.equal(dimmed.length, 1);
    assert.ok(Math.abs(dimmed[0].bracketAlpha - fullAlpha * 0.7) < 1e-6);

    state._layerOpacity = 0;
    assert.equal(controls.getDetectableObjects().length, 0);
  });
});
