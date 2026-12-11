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

test('a cancelled disable restores ON with the drawing', async (t) => {
  const viewer = { scene: { pick: () => null } };
  const { draw } = bindFakeDraw(viewer);
  const layer = perimeters.createFirePerimetersLayer({
    source: { getSnapshot: async () => snapshot() },
    overlayHost: {
      setEntries() {},
      setVisible() {},
      clearSource() {},
      hitTest: () => null,
    },
    inciwebSource: { getIndex: async () => [] },
    inciwebPublications: { getPublication: async () => null },
  });
  const live = (suffix) =>
    [...draw.sets.values()].find(
      (r) => !r.disposed && r.spec.id.endsWith(suffix),
    );
  const shown = () =>
    ['fills', 'lines', 'halos', 'markers'].map((k) => {
      const s = live(':' + k);
      return s ? `${k}:${s.items.size}:${s.show !== false}` : `${k}:none`;
    });
  const manager = new LayerLifecycle(viewer);
  t.after(() => manager.destroyAll());
  manager.register(layer);
  assert.equal(await manager.setEnabled(layer.id, true), true);
  const before = shown();
  assert.deepEqual(before, [
    'fills:1:true',
    'lines:1:true',
    'halos:1:true',
    'markers:1:true',
  ]);
  let reenable = null;
  let armed = true;
  manager.subscribe((c) => {
    if (
      armed &&
      c.type === 'visibility-transition' &&
      c.lifecycleState === 'disabling'
    ) {
      armed = false;
      queueMicrotask(() => {
        reenable = manager.setEnabled(layer.id, true);
      });
    }
  });
  await manager.setEnabled(layer.id, false);
  assert.equal(await reenable, true);
  assert.deepEqual(shown(), before, 'geometry back when ON settles');
});
