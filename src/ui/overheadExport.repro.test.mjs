import test from 'node:test';
import assert from 'node:assert/strict';
import { readPanelContext } from './panelContext.js';

const noHazards = async () => ({ rows: [], failed: [] });
const row = (id) => ({
  key: `flights:${id}`,
  title: id,
  distanceKm: 0,
  identity: { layerId: 'flights', id, label: id },
});
function cards(group) {
  return {
    card: null,
    panelSurface: 'view',
    get panelSurface() {
      return this.card ? 'item' : 'view';
    },
    view: {
      center: { lat: 10, lon: 20 },
      rect: { west: 19.9, east: 20.1, south: 9.9, north: 10.1 },
      heightM: 8000,
    },
    liveLayers: () => [
      { id: 'flights', name: 'Flights', stats: { count: 10 } },
    ],
    valueAt: () => undefined,
    layerModule: () => ({ getAnalystRecords: () => [] }),
    sourceOf: () => null,
    readWeather: async () => null,
    nearbyLayers: () => [],
    inspectorRows: [],
    readViewContextShown: () => true,
    inView: () => [],
    inspectorGroups: () => [group],
    viewWeather: null,
  };
}
const opts = {
  hazards: noHazards,
  waitMs: 50,
  radiusKm: 250,
  lastLoaded: { recent: () => null },
  query: '',
};

test('the view export includes overhead-only aircraft', async () => {
  const group = {
    layerId: 'flights',
    layerName: 'Flights',
    scope: 'none',
    count: 0,
    items: [],
    beyond: [],
    overhead: {
      count: 1,
      items: [row('UAL1')],
      keys: new Set(['flights:UAL1']),
    },
  };
  const panel = await readPanelContext(cards(group), opts);
  const flights = panel.view.layers.find((l) => l.layerId === 'flights');
  assert.equal(flights.scope, 'overhead');
  assert.equal(flights.count, 1);
  assert.ok(
    JSON.stringify(flights ?? {}).includes('UAL1'),
    'the overhead aircraft is exported',
  );
});

test('the view export counts ground and overhead aircraft like Inspect', async () => {
  const group = {
    layerId: 'flights',
    layerName: 'Flights',
    scope: 'view',
    count: 1,
    items: [row('GROUND1')],
    beyond: [],
    overhead: {
      count: 1,
      items: [row('UAL1')],
      keys: new Set(['flights:UAL1']),
    },
  };
  const panel = await readPanelContext(cards(group), opts);
  const flights = panel.view.layers.find((l) => l.layerId === 'flights');
  assert.equal(flights.count, 2);
  assert.deepEqual(
    flights.overhead.items.map((r) => r.id),
    ['UAL1'],
  );
});
