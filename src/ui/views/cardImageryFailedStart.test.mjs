import '../../testSupport/registerDom.mjs';
import '../../testSupport/stubMgrs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApplication } from 'gods-eye-view/application';
import { StyleManager } from 'gods-eye-view/ui/shell';
import { bindRenderer } from '../../render/rendererOf.js';
import { fakeInput } from '../../input/testDoubles.mjs';
import { fakeCameraPort } from '../../testSupport/fakeCameraPort.mjs';
import { shellServices } from '../../testSupport/shellServices.mjs';
import { mountApplicationViews } from './index.js';
import { ESRI_TILES } from '../../maps/attribution.js';
import { cardImagery, setCardImagery } from '../mapTiles.js';
import { LocationSearch } from '../location.js';

const noop = () => {};

async function boot({ hudThrows, cardImageryValue, services = {} }) {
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
  let styleManager = null;
  const app = createApplication({
    createScene: () => ({ viewer }),
    createControls: ({ scene, defer }) => {
      // Same order as createApplicationControls: construct, then defer dispose.
      styleManager = new StyleManager(scene.viewer, {
        services: shellServices(
          hudThrows
            ? {
                IntelHUD: class {
                  constructor() {
                    throw new Error('HUD sentinel');
                  }
                },
              }
            : services,
        ),
        mapStackController,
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
    } finally {
      mountApplicationViews(document, { omit: ['context'] });
      unbind();
      input.destroy();
    }
  };
  return { app, error, stop, styleManager };
}

test('a failed start leaves the card imagery as it was, whatever the map sources name', async () => {
  for (const cardImageryValue of [
    { tiles: '/fixture-a/{z}/{y}/{x}', credit: 'Fixture A' },
    null,
  ]) {
    const { app, error, stop } = await boot({
      hudThrows: true,
      cardImageryValue,
    });
    try {
      assert.match(String(error?.message), /HUD sentinel/);
      assert.equal(app.getState().status, 'failed');
      assert.equal(cardImagery()?.tiles, ESRI_TILES);
    } finally {
      await stop();
    }
    assert.equal(cardImagery()?.tiles, ESRI_TILES);
  }
});

test("an application's card imagery is drawn while it runs and released when it stops", async () => {
  const { error, stop } = await boot({
    hudThrows: false,
    cardImageryValue: { tiles: '/fixture-b/{z}/{y}/{x}', credit: 'Fixture B' },
  });
  try {
    assert.equal(error, null);
    assert.equal(cardImagery()?.tiles, '/fixture-b/{z}/{y}/{x}');
  } finally {
    await stop();
  }
  assert.equal(cardImagery()?.tiles, ESRI_TILES);
});

class ThrowingSearch extends LocationSearch {
  destroy() {
    super.destroy?.();
    throw new Error('search sentinel');
  }
}

test('an application whose teardown throws still releases its card imagery', async () => {
  const releaseOlder = setCardImagery(null);
  try {
    const a = await boot({
      hudThrows: false,
      cardImageryValue: { tiles: '/tiles-a/{z}/{y}/{x}', credit: 'A' },
      services: { LocationSearch: ThrowingSearch },
    });
    try {
      assert.equal(a.error, null);
      assert.equal(cardImagery()?.tiles, '/tiles-a/{z}/{y}/{x}');
    } finally {
      try {
        await assert.rejects(a.stop(), /cleanup failed/i);
      } finally {
        // The sentinel ends teardown before the traffic ticker stops.
        a.styleManager?._feedback.destroy();
      }
    }
    assert.equal(cardImagery(), null, 'the older owner is drawn again');
    const b = await boot({
      hudThrows: false,
      cardImageryValue: { tiles: '/tiles-b/{z}/{y}/{x}', credit: 'B' },
    });
    try {
      assert.equal(cardImagery()?.tiles, '/tiles-b/{z}/{y}/{x}');
    } finally {
      await b.stop();
    }
    assert.equal(cardImagery(), null, 'stopping B does not bring back A');
  } finally {
    releaseOlder();
  }
});

test('a start refused for its card imagery leaves no shell timer or listener running', async () => {
  const live = new Set();
  const origSet = globalThis.setInterval,
    origClear = globalThis.clearInterval;
  globalThis.setInterval = (fn, ms, ...a) => {
    const h = origSet(fn, ms, ...a);
    live.add(h);
    return h;
  };
  globalThis.clearInterval = (h) => {
    live.delete(h);
    return origClear(h);
  };
  const resize = new Set();
  const add = window.addEventListener.bind(window),
    rem = window.removeEventListener.bind(window);
  window.addEventListener = (t, f, o) => {
    if (t === 'resize') resize.add(f);
    return add(t, f, o);
  };
  window.removeEventListener = (t, f, o) => {
    if (t === 'resize') resize.delete(f);
    return rem(t, f, o);
  };
  const baseI = live.size,
    baseR = resize.size;
  let failed;
  try {
    failed = await boot({
      hudThrows: false,
      cardImageryValue: { tiles: '/t/{z}/{y}/{x}' },
    });
    await failed.stop();
    assert.match(String(failed.error?.message), /credit/);
    assert.equal(
      live.size - baseI,
      0,
      'a failed start leaves no interval running',
    );
    assert.equal(
      resize.size - baseR,
      0,
      'a failed start leaves no resize listener',
    );
    assert.equal(cardImagery()?.tiles, ESRI_TILES);
  } finally {
    failed?.styleManager?.dispose?.();
    for (const h of live) origClear(h);
    globalThis.setInterval = origSet;
    globalThis.clearInterval = origClear;
    window.addEventListener = add;
    window.removeEventListener = rem;
  }
});
