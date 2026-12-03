import assert from 'node:assert/strict';
import test from 'node:test';
import { bindRenderer } from '../../render/rendererOf.js';
import { indexCities } from '../../data/wikidataCities.js';
import { CITY_PICK_PREFIX, createCityMarkers } from './cityMarkers.js';

const ROWS = [
  ['Paris', 48.8566, 2.3522, 2_100_000, 'FR', 'Q90'],
  ['Lyon', 45.764, 4.8357, 520_000, 'FR', 'Q456'],
];
const cells = indexCities(ROWS);
const wait = () => new Promise((resolve) => setTimeout(resolve, 20));

test('a partial overview is asked again once the server lets it rebuild (1 h)', async (t) => {
  const clock = { now: 1_000_000 };
  t.mock.method(Date, 'now', () => clock.now);
  let asks = 0;
  const viewer = {};
  const unbind = bindRenderer(viewer, {
    camera: { pose: () => ({ height: 9_000_000 }), on: () => () => {} },
    draw: {
      points: () => ({
        show: false,
        set(items) {
          this.items = items;
        },
        dispose() {},
      }),
    },
  });
  const overview = async () => {
    asks++;
    return asks === 1
      ? { configured: true, partial: true, cells: [[2.35, 48.85, 5]] }
      : {
          configured: true,
          partial: false,
          cells: [
            [2.35, 48.85, 5],
            [4.84, 45.76, 3],
          ],
        };
  };
  const state = {
    enabled: true,
    viewer: null,
    services: {},
    providers: new Map([
      ['m', { on: true, def: { id: 'mapillary' }, instance: { overview } }],
    ]),
  };
  const markers = createCityMarkers({
    state,
    loadCityPack: async () => ({ rows: ROWS, cells }),
    flyTo: () => {},
  });
  state.viewer = viewer;
  markers.attach(viewer);
  t.after(() => {
    markers.destroy();
    unbind();
  });
  await wait();
  assert.equal(markers.shownCount(), 1, 'Paris from the partial answer shows');
  clock.now += 60 * 60_000 - 1;
  markers.update();
  await wait();
  assert.equal(asks, 1, 'not asked again before the hour');
  clock.now += 1;
  markers.update();
  await wait();
  assert.equal(asks, 2, 'the partial overview is read again after its hour');
  assert.deepEqual(
    ['Q90', 'Q456']
      .map((id) => markers.cityOf(`${CITY_PICK_PREFIX}${id}`)?.name)
      .sort(),
    ['Lyon', 'Paris'],
  );
});
