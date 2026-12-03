import test from 'node:test';
import assert from 'node:assert/strict';
import { readPanelContext } from './panelContext.js';
import { describePlace, placeIdentity } from './placeCard.js';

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
const spot = () =>
  describePlace(
    placeIdentity({ name: 'Home', lat: 10.1234, lon: 20.5678, from: 'spot' }),
  );

test('a picked spot exports no identifier finer than its shared location', async () => {
  const card = spot();
  const panel = await readPanelContext(cards({ card }), opts);
  const json = JSON.stringify(panel);
  assert.equal(panel.item.lat, 10.123);
  assert.ok(
    !json.includes('10.1234') && !json.includes('20.5678'),
    json.slice(0, 400),
  );
});

test('the subject-only summary exports no finer identifier either', async () => {
  const card = {
    ...spot(),
    warnings: Array.from({ length: 60 }, (_, i) =>
      `warning text number ${i} `.repeat(6),
    ),
  };
  const panel = await readPanelContext(cards({ card }), opts);
  const json = JSON.stringify(panel);
  assert.equal(panel.truncated, true);
  assert.ok(!('conditions' in panel), 'expected subject-only summary');
  assert.ok(!json.includes('10.1234') && !json.includes('20.5678'), json);
});
