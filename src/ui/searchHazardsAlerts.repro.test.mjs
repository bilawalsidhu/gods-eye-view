import test from 'node:test';
import assert from 'node:assert/strict';
import { readPanelContext } from './panelContext.js';
function cards(over = {}) {
  return {
    card: null,
    get panelSurface() {
      return this.card ? 'item' : 'view';
    },
    view: { center: { lat: 10, lon: 20 } },
    liveLayers: () => [],
    valueAt: () => undefined,
    layerModule: () => null,
    sourceOf: () => null,
    readWeather: async () => null,
    nearbyLayers: () => [],
    inspectorRows: [],
    readViewContextShown: () => false,
    inView: () => [],
    inspectorGroups: () => [],
    viewWeather: null,
    ...over,
  };
}
const alerts = Array.from({ length: 5 }, (_, i) => ({
  title: `Alert ${i}`,
  text: i === 4 ? 'mayday matchword' : 'ordinary',
  distanceKm: i + 1,
  identity: { layerId: 'ais-live-vessels', id: `v${i}` },
}));
const place = {
  key: 'place:x',
  layerId: 'place',
  identity: { id: 'x' },
  title: 'Cape',
  lat: 28.5,
  lon: -80.6,
};
const hazards = async () => ({
  rows: [
    { kind: 'quake', title: 'M4.1 quake', detail: 'shallow', distanceKm: 3 },
  ],
  failed: [],
});
const mk = () =>
  cards({
    card: place,
    alertsAt: (lat, lon, { limit }) => alerts.slice(0, limit),
  });

test('an unmatched search exports no hazard or alert the card hides', async () => {
  const panel = await readPanelContext(mk(), {
    hazards,
    waitMs: 50,
    radiusKm: 25,
    query: 'zzzz',
  });
  assert.deepEqual(
    panel.conditions.hazards.rows,
    [],
    'hazard rows exported under unmatched search',
  );
  assert.deepEqual(
    panel.conditions.alerts,
    [],
    'alerts exported under unmatched search',
  );
});
test('a search matching only the fifth alert finds it, as the card does', async () => {
  const panel = await readPanelContext(mk(), {
    hazards,
    waitMs: 50,
    radiusKm: 25,
    query: 'matchword',
  });
  assert.ok(
    panel.conditions.alerts.some((a) => a.text?.includes('matchword')),
    JSON.stringify(panel.conditions.alerts),
  );
});

test('search hides the rows outside the layer filter', async () => {
  const c = cards({
    card: place,
    liveLayers: () => [{ id: 'local-firms' }],
    layerModule: () => ({
      getRowControls: () => ({
        filtersInCard: true,
        slider: { value: 5, min: 0, valueText: '5 MW' },
      }),
      getParams: () => ({}),
      getFilteredOutNearest: () => ({
        total: 3,
        rows: [{ id: 'FIRE-1', key: 'k1', frp: 1, distanceKm: 2 }],
      }),
    }),
  });
  const options = { hazards, waitMs: 50 };
  assert.ok((await readPanelContext(c, options)).conditions.filters[0].outside);
  assert.equal(
    (await readPanelContext(c, { ...options, query: 'zzzz' })).conditions
      .filters[0].outside,
    null,
  );
});
