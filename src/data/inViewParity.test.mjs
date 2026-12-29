import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scenes, viewOf } from '../testSupport/cameraPoses.mjs';
import { createAnalystEngine } from './analystEngine.js';
import { viewSummaryForLayer } from './entityContext.js';
import { AWARENESS_RADIUS_M } from './militaryAwarenessEngine.js';

function panelSummary(id, records, where) {
  const layer = {
    id,
    name: id,
    enabled: true,
    module: { getAnalystRecords: () => records },
  };
  const manager = {
    layers: new Map([[id, layer]]),
    isEnabled: (key) => key === id,
    getAll: () => [layer],
  };
  const { rect, center, heightM, eye, corners } = where;
  const globe = heightM >= 7_000_000;
  const wholeWorld =
    rect.west === -180 &&
    rect.east === 180 &&
    rect.south === -90 &&
    rect.north === 90;
  return viewSummaryForLayer(manager, layer, rect, center, {
    perLayer: 50,
    includeEmpty: true,
    hemisphere: globe || wholeWorld,
    clipViewport: !globe,
    heightM,
    eye,
    corners,
  });
}

for (const [name, scene] of Object.entries(scenes)) {
  test(`panel and voice agree on the records in view: ${name}`, async () => {
    const where = viewOf(scene.pose);
    const engine = createAnalystEngine(scene);
    for (const [layer, ids] of Object.entries(scene.expected)) {
      const panel = panelSummary(layer, scene.records[layer], where);
      const voice = await engine.query({
        layers: [layer],
        scope: { kind: 'view' },
        limit: 50,
      });
      assert.equal(panel.count, ids.length, layer);
      assert.equal(voice.count, ids.length, layer);
      assert.deepEqual(panel.items.map((item) => item.identity.id).sort(), ids);
      assert.deepEqual(voice.items.map((item) => item.id).sort(), ids);
    }
  });
}

test('the Cockpit window names a radius around the subject', async () => {
  const engine = createAnalystEngine({
    ...scenes.flight,
    getContextSubject: () => ({ lat: 45, lon: 10, label: 'RIDE1' }),
  });
  const layers = ['flights', 'earthquakes'];
  const view = await engine.query({ layers, scope: { kind: 'view' } });
  assert.equal(view.count, 4);
  assert.deepEqual(view.items.map((item) => item.id).sort(), [
    'ahead-100km-air',
    'ahead-300km-ground',
    'ahead-500km-air',
    'ahead-50km-ground',
  ]);
  const window = await engine.query({
    layers,
    scope: { kind: 'radius', km: AWARENESS_RADIUS_M / 1000 },
  });
  assert.equal(window.scopeLabel, 'within 250 km of RIDE1');
  assert.equal(window.count, 4);
  assert.deepEqual(window.items.map((item) => item.id).sort(), [
    'ahead-100km-air',
    'ahead-50km-ground',
    'behind-100km-air',
    'below-ground',
  ]);
});

test.todo(
  'panel should include ground (59.43, 11.13) in poseAt(60, 10, 50000, 135, -35)',
);
test.todo(
  'panel should exclude air (0, -158, 10000) in poseAt(0, 179.5, 800000, 90, -60)',
);
test.todo('panel should exclude ground (45, 0) in poseAt(0, 0, 5e6)');
