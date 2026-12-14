import assert from 'node:assert/strict';
import test from 'node:test';
import * as perimeters from './index.js';
import { LayerLifecycle } from '../../data/lifecycle.js';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';

const ring = [
  [-108.1, 35.2],
  [-108.0, 35.2],
  [-108.0, 35.3],
  [-108.1, 35.2],
];
const fire = {
  id: '2026-NMGNF-000123',
  name: 'Fixture Fire',
  acres: 512.5,
  containedPct: 40,
  state: 'US-NM',
  category: 'WF',
  discoveredTime: 1757900000000,
  updatedTime: 1757950000000,
  perimeterTime: 1757940000000,
  anchor: perimeters.perimeterAnchorDegrees([[ring]]),
};
const snapshot = () => ({
  at: null,
  fetchedAt: null,
  stale: false,
  revision: 'r1',
  note: null,
  fires: [fire],
  pieces: [
    { fireId: fire.id, born: null, polygons: [[ring]], outline: [ring] },
  ],
});

// The first read answers at once; every later one waits for release().
function slowLayer() {
  const read = { calls: 0, aborted: false, release: () => {} };
  let started;
  read.started = new Promise((r) => (started = r));
  const layer = perimeters.createFirePerimetersLayer({
    source: {
      getSnapshot: async ({ signal } = {}) => {
        if (++read.calls === 1) return snapshot();
        started();
        return new Promise((resolve, reject) => {
          read.release = () => resolve(snapshot());
          signal?.addEventListener('abort', () => {
            read.aborted = true;
            reject(signal.reason);
          });
        });
      },
    },
    overlayHost: {
      setEntries() {},
      setVisible() {},
      clearSource() {},
      hitTest: () => null,
    },
    inciwebSource: { getIndex: async () => [] },
    inciwebPublications: { getPublication: async () => null },
  });
  return { layer, read };
}

const within = (promise, ms = 300) =>
  Promise.race([
    promise,
    new Promise((r) => setTimeout(() => r('waiting'), ms)),
  ]);

// Turns the layer on, then off with a turn-on that cancels the turn-off, and
// returns that turn-on once the read it starts reaches the source.
async function cancelDisable(manager, layer, read) {
  assert.equal(await manager.setEnabled(layer.id, true), true);
  let reenable = null;
  let armed = true;
  manager.subscribe((c) => {
    if (
      armed &&
      c.type === 'visibility-transition' &&
      c.lifecycleState === 'disabling'
    ) {
      armed = false;
      queueMicrotask(() => (reenable = manager.setEnabled(layer.id, true)));
    }
  });
  void manager.setEnabled(layer.id, false);
  assert.notEqual(
    await within(read.started),
    'waiting',
    'the cancelled turn-off reads again',
  );
  return { reenable };
}

test('a cancelled disable restores ON, then the drawing once the read lands', async (t) => {
  const viewer = { scene: { pick: () => null } };
  const { draw } = bindFakeDraw(viewer);
  const { layer, read } = slowLayer();
  const manager = new LayerLifecycle(viewer);
  t.after(() => {
    read.release();
    return manager.destroyAll();
  });
  manager.register(layer);
  const counts = () =>
    ['fills', 'lines', 'halos', 'markers'].map(
      (k) =>
        [...draw.sets.values()].find(
          (r) => !r.disposed && r.spec.id.endsWith(':' + k),
        )?.items.size ?? 0,
    );
  const { reenable } = await cancelDisable(manager, layer, read);
  assert.equal(await within(reenable), true, 'ON settles before the read');
  assert.deepEqual(counts(), [0, 0, 0, 0]);
  read.release();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(counts(), [1, 1, 1, 1]);
});

for (const next of ['turn-off', 'destroy'])
  test(`a ${next} after a cancelled disable aborts its read and does not wait`, async () => {
    const viewer = { scene: { pick: () => null } };
    bindFakeDraw(viewer);
    const { layer, read } = slowLayer();
    const manager = new LayerLifecycle(viewer);
    manager.register(layer);
    try {
      const { reenable } = await cancelDisable(manager, layer, read);
      assert.equal(await within(reenable), true, 'ON settles before the read');
      const settled = await within(
        next === 'turn-off'
          ? manager.setEnabled(layer.id, false)
          : manager.destroyLayer(layer.id),
      );
      assert.notEqual(settled, 'waiting', `${next} waits for the source`);
      assert.equal(read.aborted, true, 'the read is aborted');
    } finally {
      read.release();
      await manager.destroyAll();
    }
  });
