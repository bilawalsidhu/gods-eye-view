import test from 'node:test';
import assert from 'node:assert/strict';
import { readPanelContext } from './panelContext.js';
import { describePlace, placeIdentity } from './placeCard.js';
import { nearPointId } from '../layers/streetLevel/photos.js';
import { parseCoordinateQuery } from '../search/coordinateParser.js';

const noHazards = async () => ({ rows: [], failed: [] });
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
const opts = {
  hazards: noHazards,
  waitMs: 50,
  radiusKm: 25,
  query: '',
  lastLoaded: { recent: () => null },
};

test('a place opened from typed coordinates exports its title at the shared precision', async () => {
  const parsed = parseCoordinateQuery('10.123456, 20.567812');
  const card = describePlace(
    placeIdentity({
      name: parsed.label,
      lat: parsed.lat,
      lon: parsed.lon,
      from: 'search',
    }),
  );
  const panel = await readPanelContext(cards({ card }), opts);
  assert.equal(panel.item.lat, 10.123);
  const json = JSON.stringify(panel);
  assert.ok(
    !json.includes('10.1235') && !json.includes('20.5678'),
    `title=${panel.item.title}`,
  );
});

test('a Street Level coverage row exports its provider and sequence, not its point', async () => {
  const card = describePlace(
    placeIdentity({
      name: 'Home',
      lat: 10.123456,
      lon: 20.567812,
      from: 'spot',
    }),
  );
  const id = nearPointId('kartaview', {
    lat: 10.123456,
    lon: 20.567812,
    sequenceId: 's1',
  });
  const group = {
    layerId: 'street-level',
    layerName: 'Street Level',
    scope: 'radius',
    count: 1,
    items: [
      {
        title: 'Street photo',
        distanceKm: 0,
        identity: { layerId: 'street-level', id: id.slice(0) },
      },
    ],
    beyond: [],
  };
  const panel = await readPanelContext(
    cards({
      card,
      nearbyLayers: () => [group],
      liveLayers: () => [{ id: 'street-level' }],
    }),
    opts,
  );
  const json = JSON.stringify(panel);
  assert.ok(!json.includes('10.123456'), json.slice(0, 1200));
});

test('a search narrows the exported card facts and description', async () => {
  const card = {
    key: 'flights:abc',
    layerId: 'flights',
    identity: { layerId: 'flights', id: 'abc' },
    title: 'ABC123',
    lat: 30,
    lon: -97,
    moving: true,
    facts: [
      { field: 'alt', label: 'Altitude', value: '10000 ft' },
      { field: 'spd', label: 'Speed', value: '300 kn' },
    ],
    description: 'Receiver-derived note',
  };
  const panel = await readPanelContext(cards({ card }), {
    ...opts,
    query: 'altitude',
  });
  assert.equal(panel.searchActive, true);
  assert.equal(panel.item.description, null);
  assert.deepEqual(
    panel.item.facts.map((f) => f.label),
    ['Altitude'],
    JSON.stringify(panel.item.facts) + ' desc=' + panel.item.description,
  );
});

test('a search narrows the exported mission stages', async () => {
  const missions = {
    enabled: true,
    mission: {
      id: 'm1',
      title: 'M',
      stages: [{ name: 'Stage Alpha' }, { name: 'Stage Beta' }],
    },
  };
  const panel = await readPanelContext(cards({ panelSurface: 'mission' }), {
    ...opts,
    missions,
    query: 'stage beta',
  });
  assert.deepEqual(
    panel.mission.stages.map((s) => s.name),
    ['Stage Beta'],
  );
});
