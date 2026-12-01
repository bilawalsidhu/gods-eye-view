import '../../testSupport/registerDom.mjs';
import '../../testSupport/stubMgrs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApplication } from 'gods-eye-view/application';
import { StyleManager } from 'gods-eye-view/ui/shell';
import { bindRenderer } from '../../render/rendererOf.js';
import { fakeInput } from '../../input/testDoubles.mjs';
import { fakeCameraPort } from '../../testSupport/fakeCameraPort.mjs';
import { ShareLinkManager } from '../../sharelink.js';
import { LocationSearch } from '../location.js';
import { mountApplicationViews } from './index.js';
import { ESRI_TILES } from '../../maps/attribution.js';
import { cardImagery } from '../mapTiles.js';

const noop = () => {};
function services(hudThrows) {
  return {
    ShareLinkManager,
    LocationSearch,
    interruptCameraMotion: noop,
    CITY_POIS: {},
    flightsLayer: {},
    militaryFlightsLayer: {},
    satellitesLayer: {},
    cctvLayer: {},
    radioLayer: { endTuning: noop },
    IntelHUD: class {
      constructor() {
        if (hudThrows) throw new Error('HUD sentinel');
      }
      getVariant() {
        return 'tactical';
      }
      setVariant() {}
      setMode() {}
      attachDataManager() {}
      destroy() {}
    },
    CelestialRing: class {
      setEnabled() {}
      destroy() {}
    },
    OrbitController: class {
      stop() {}
    },
    initWorldOverlay: noop,
    subscribeWorldOverlayActions: () => noop,
    initDetection: noop,
    initTrackedReadout: noop,
    setDetectionStyle: noop,
    setDetectionTuning: noop,
    setDetectionModeByLabel: noop,
    setKeyholeFadeTuning: noop,
    getKeyholeFadeTuning: () => ({}),
    getDetectionTuning: () => ({ allocationStrategy: 'ELASTIC' }),
    getDetectionMode: () => 'OFF',
    isScopeMaskEnabled: () => false,
    isCelestialRingStyleSupported: () => false,
    getScopeMaskFeather: () => 0,
    getScopeTerminusOverride: () => null,
    governorRequestRender: noop,
    holdContinuousRender: noop,
    releaseContinuousRender: noop,
    destroyTrackedReadout: noop,
    destroyDetection: noop,
    destroyWorldOverlay: noop,
  };
}

async function boot({ hudThrows, cardImageryValue, entityLookup = null }) {
  document.body.replaceChildren();
  const host = document.createElement('div');
  host.className = 'gev-view';
  host.setAttribute('data-gev-view', 'context');
  document.body.append(host);
  const viewer = { scene: {} };
  const input = fakeInput(viewer);
  const { port } = fakeCameraPort({ pose: { height: 20_000_000 } });
  const unbind = bindRenderer(viewer, {
    camera: { ...port, setView: noop, cancelFlight: noop, flyToBounds: noop },
    frame: { on: () => noop, requestRender: noop },
    globe: { weather: {} },
  });
  const mapStackController = {
    getCardImagery: () => cardImageryValue,
    getStacks: () => [],
    getState: () => ({
      activeId: null,
      activeStack: null,
      status: 'ready',
      lastError: null,
    }),
    getActiveId: () => null,
    setStack: async () => ({}),
  };
  const app = createApplication({
    createScene: () => ({ viewer }),
    createControls: ({ scene, defer }) => {
      // Same order as createApplicationControls: construct, then defer dispose.
      const styleManager = new StyleManager(scene.viewer, {
        services: services(hudThrows),
        mapStackController,
        entityLookup,
      });
      defer(() => styleManager.dispose());
      return { styleManager };
    },
    createData: noop,
    createTools: noop,
  });
  let error = null;
  try {
    await app.start();
  } catch (e) {
    error = e;
  }
  const stop = async () => {
    try {
      await app.destroy();
    } catch {}
    mountApplicationViews(document, { omit: ['context'] });
    unbind();
    input.destroy();
  };
  return { app, error, stop };
}

test('custom imagery from a failed start does not reach the next application', async () => {
  assert.equal(cardImagery()?.tiles, ESRI_TILES);
  const first = await boot({
    hudThrows: true,
    cardImageryValue: { tiles: '/fixture-a/{z}/{y}/{x}' },
  });
  assert.match(String(first.error?.message), /HUD sentinel/);
  assert.equal(first.app.getState().status, 'failed');
  await first.stop();
  assert.equal(cardImagery()?.tiles, ESRI_TILES);
  const second = await boot({ hudThrows: false, cardImageryValue: undefined });
  assert.equal(second.error, null);
  await second.stop();
  assert.equal(cardImagery()?.tiles, ESRI_TILES, 'leak');
});

test('null imagery from a failed start does not reach the next application', async () => {
  const first = await boot({ hudThrows: true, cardImageryValue: null });
  assert.ok(first.error);
  await first.stop();
  assert.equal(cardImagery()?.tiles, ESRI_TILES);
  const second = await boot({ hudThrows: false, cardImageryValue: undefined });
  await second.stop();
  assert.equal(cardImagery()?.tiles, ESRI_TILES, 'leak null');
});

test("an application's card imagery is drawn while it runs and released when it stops", async () => {
  const { error, stop } = await boot({
    hudThrows: false,
    cardImageryValue: { tiles: '/fixture-b/{z}/{y}/{x}' },
  });
  assert.equal(error, null);
  assert.equal(cardImagery()?.tiles, '/fixture-b/{z}/{y}/{x}');
  await stop();
  assert.equal(cardImagery()?.tiles, ESRI_TILES);
});
