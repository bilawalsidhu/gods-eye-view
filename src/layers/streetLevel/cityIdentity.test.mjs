import assert from 'node:assert/strict';
import test from 'node:test';
import { bindRenderer } from '../../render/rendererOf.js';
import { indexCities } from '../../data/wikidataCities.js';
import { COVERAGE_RETRY_MS, createCityMarkers } from './cityMarkers.js';

const ROWS = [
  ['Paris', 48.8566, 2.3522, 2_100_000, 'FR', 'Q90'],
  ['Lyon', 45.764, 4.8357, 520_000, 'FR', 'Q456'],
];
const cells = indexCities(ROWS);
const wait = () => new Promise((resolve) => setTimeout(resolve, 20));

test('a saved Paris row id does not fly to Lyon after the coverage changes', async (t) => {
  const clock = { now: 1_000_000 };
  t.mock.method(Date, 'now', () => clock.now);
  let asks = 0;
  const flights = [];
  const viewer = {};
  const unbind = bindRenderer(viewer, {
    camera: {
      pose: () => ({ height: 9_000_000 }),
      on: () => () => {},
      flyTo: (target) => flights.push(target),
    },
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
  const state = {
    enabled: true,
    viewer: null,
    services: {},
    providers: new Map([
      [
        'm',
        {
          on: true,
          def: { id: 'mapillary' },
          instance: {
            overview: async () => {
              asks++;
              if (asks === 1) throw new Error('offline');
              return { configured: true, cells: [[4.84, 45.76, 3]] };
            },
          },
        },
      ],
      [
        'k',
        {
          on: true,
          def: { id: 'kartaview' },
          instance: {
            hasImageryNear: async (city) => city.name === 'Paris',
          },
        },
      ],
    ]),
  };
  const markers = createCityMarkers({
    state,
    loadCityPack: async () => ({ rows: ROWS, cells }),
  });
  state.viewer = viewer;
  markers.attach(viewer);
  t.after(() => {
    markers.destroy();
    unbind();
  });
  await wait();
  const [paris] = markers.cities();
  assert.equal(paris.name, 'Paris');
  const countBefore = markers.shownCount();
  state.providers.get('k').on = false;
  clock.now += COVERAGE_RETRY_MS;
  markers.update();
  await wait();
  assert.equal(markers.cities()[0].name, 'Lyon');
  assert.equal(
    markers.shownCount(),
    countBefore,
    'same count: a count-based revision does not change',
  );
  markers.handlePick(paris.id);
  assert.ok(
    !flights.some((target) => Math.abs(target.lat - 45.764) < 0.01),
    `the stale Paris row (${paris.id}) must not fly to Lyon`,
  );
});
