import test from 'node:test';
import assert from 'node:assert/strict';
import { readPanelContext } from './panelContext.js';
test('empty Nearby groups take no export slot ahead of a matching layer', async () => {
  const groups = Array.from({ length: 9 }, (_, i) => ({
    layerId: `layer${i}`,
    layerName: `Layer ${i}`,
    scope: 'nearby',
    count: i === 8 ? 1 : 0,
    items:
      i === 8
        ? [
            {
              title: 'Match',
              distanceKm: 2,
              identity: { layerId: 'layer8', id: 'm1' },
            },
          ]
        : [],
    beyond: [],
  }));
  const c = {
    panelSurface: 'item',
    card: {
      key: 'place:x',
      layerId: 'place',
      identity: { id: 'x' },
      title: 'Cape',
      lat: 28.5,
      lon: -80.6,
    },
    view: { center: { lat: 10, lon: 20 } },
    liveLayers: () => groups.map(({ layerId }) => ({ id: layerId })),
    valueAt: () => undefined,
    layerModule: () => null,
    sourceOf: () => null,
    readWeather: async () => null,
    nearbyLayers: () => groups,
    inspectorRows: [],
    readViewContextShown: () => false,
    inView: () => [],
    inspectorGroups: () => [],
    viewWeather: null,
  };
  const panel = await readPanelContext(c, {
    hazards: async () => ({ rows: [], failed: [] }),
    waitMs: 50,
    radiusKm: 25,
    query: 'match',
  });
  assert.ok(!panel.truncated);
  const ids = panel.conditions.nearby.flatMap((g) => g.items.map((r) => r.id));
  assert.ok(
    ids.includes('m1'),
    `groups: ${panel.conditions.nearby.map((g) => g.layerId).join(',')}`,
  );
});
