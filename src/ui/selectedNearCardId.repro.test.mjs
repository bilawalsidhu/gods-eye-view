import test from 'node:test';
import assert from 'node:assert/strict';
import { readPanelContext } from './panelContext.js';
import { describeEntity } from '../data/entityContext.js';
import { nearPointId } from '../layers/streetLevel/photos.js';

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

test('an open Street Level coverage-line card exports no six-decimal point in its key or id', async () => {
  const id = nearPointId('mapillary', {
    lat: 10.123456,
    lon: 20.567812,
    sequenceId: 's1',
  });
  const record = {
    id,
    name: 'Mapillary',
    lat: 10.123456,
    lon: 20.567812,
    providerId: 'mapillary',
    provider: 'Mapillary',
    sequenceId: 's1',
  };
  const card = describeEntity(null, { layerId: 'street-level', id, record });
  assert.ok(card, 'card built');
  const panel = await readPanelContext(
    cards({ card, liveLayers: () => [{ id: 'street-level' }] }),
    opts,
  );
  const json = JSON.stringify(panel.item);
  assert.equal(panel.item.id, 'near:mapillary:s1');
  assert.equal(panel.item.key, 'street-level:near:mapillary:s1');
  assert.ok(
    !json.includes('10.123456') && !json.includes('20.567812'),
    json.slice(0, 400),
  );
});
