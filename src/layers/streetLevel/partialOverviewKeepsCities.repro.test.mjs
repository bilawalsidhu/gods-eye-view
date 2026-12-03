import assert from 'node:assert/strict';
import test from 'node:test';
import { bindRenderer } from '../../render/rendererOf.js';
import { indexCities } from '../../data/wikidataCities.js';
import { createCityMarkers } from './cityMarkers.js';

const ROWS = [
  ['Paris', 48.8566, 2.3522, 2_100_000, 'FR', 'Q90'],
  ['Lyon', 45.764, 4.8357, 520_000, 'FR', 'Q456'],
];
const cells = indexCities(ROWS);
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
};

function harness(providers) {
  const viewer = {};
  bindRenderer(viewer, {
    camera: {
      pose: () => ({ height: 9_000_000 }),
      on: () => () => {},
      flyTo() {},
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
    providers: new Map(providers),
  };
  const markers = createCityMarkers({
    state,
    loadCityPack: async () => ({ rows: ROWS, cells }),
  });
  state.viewer = viewer;
  return {
    markers,
    viewer,
    names: () => (markers.cities() || []).map((c) => c.name),
  };
}

async function refreshOverview(t, partial) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const answers = [
    { configured: true, partial: true, cells: [[2.35, 48.85, 5]] },
    { configured: true, partial, cells: [[4.84, 45.76, 3]] },
  ];
  const h = harness([
    [
      'mapillary',
      {
        on: true,
        def: { id: 'mapillary' },
        instance: { overview: async () => answers.shift() },
      },
    ],
  ]);
  h.markers.attach(h.viewer);
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual(h.names(), ['Paris']);
  t.mock.timers.tick(3_600_000 + 10);
  await settle();
  return h.names();
}

test('a later partial overview keeps cities an earlier one confirmed', async (t) => {
  assert.deepEqual(await refreshOverview(t, true), ['Paris', 'Lyon']);
});

test('a complete overview replaces the cities a partial one kept', async (t) => {
  assert.deepEqual(await refreshOverview(t, false), ['Lyon']);
});
