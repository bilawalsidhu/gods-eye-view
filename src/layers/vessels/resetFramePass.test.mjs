/**
 * The vessel layer's frame pass is never doubled: its state reset (the test
 * seam `_setVesselStateForTest`) lets go of the pass its init installed, so
 * the next enable, which installs it again, leaves one.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createVesselLayer } from './index.js';
import { createIconBook } from '../../render/motion/iconBook.js';
import { createStubRenderer } from '../../render/stub/index.js';
import { bindRenderer } from '../../render/rendererOf.js';

const noop = () => {};

function services() {
  return {
    context: {
      clearSelectedEntityContextForLayer: noop,
      registerEntityContext: () => null,
    },
    trails: {
      createTrail: () => ({ setPositions: noop, clear: noop, destroy: noop }),
    },
    labels: { formatKnots: (knots) => `${knots} kt` },
    picking: { registerPickOwner: noop, unregisterPickOwner: noop },
    overlay: {
      setOverlayEntries: noop,
      setOverlaySourceVisible: noop,
      clearOverlaySource: noop,
    },
    geoid: { ensureGeoidReady: () => Promise.resolve() },
    sprites: {},
    focus: {
      focusNowMs: (now) => now,
      getFocusTarget: () => null,
      focusPassIsNeeded: () => false,
      forgetSpriteFocus: noop,
    },
    worldFocus: {},
    render: {
      holdContinuousRender: noop,
      releaseContinuousRender: noop,
      governorRequestRender: noop,
    },
  };
}

/** The layer on a stub scene, counting the frame listeners it holds. */
function layerOnStub(t) {
  const hadDocument = 'document' in globalThis;
  globalThis.document ??= {
    body: { classList: { contains: () => false, add: noop, remove: noop } },
    addEventListener: noop,
    removeEventListener: noop,
    getElementById: () => null,
    querySelector: () => null,
  };
  t.after(() => {
    if (!hadDocument) delete globalThis.document;
  });
  const stub = createStubRenderer();
  const viewer = {};
  t.after(bindRenderer(viewer, stub));
  let live = 0;
  const on = stub.frame.on.bind(stub.frame);
  stub.frame.on = (event, fn) => {
    const off = on(event, fn);
    if (event !== 'preRender') return off;
    live++;
    let removed = false;
    return () => {
      if (!removed) live--;
      removed = true;
      return off?.();
    };
  };
  const layer = createVesselLayer({
    source: { getSnapshot: async () => ({ records: [] }) },
    services: services(),
  });
  return { layer, viewer, live: () => live };
}

test('reset then enabled, the vessel layer holds one frame pass, as init then enabled does', (t) => {
  const plain = layerOnStub(t);
  plain.layer.init(plain.viewer);
  plain.layer.enable(plain.viewer);
  const reset = layerOnStub(t);
  reset.layer.init(reset.viewer);
  reset.layer.testing._setVesselStateForTest({
    viewer: reset.viewer,
    icons: createIconBook(),
    enabled: false,
  });
  reset.layer.enable(reset.viewer);
  assert.ok(plain.live() > 0, 'a frame pass');
  assert.equal(reset.live(), plain.live());
  plain.layer.disable();
  reset.layer.disable();
});
