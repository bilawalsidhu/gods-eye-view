import assert from 'node:assert/strict';
import test from 'node:test';
import { bindRenderer } from '../../render/rendererOf.js';
import { indexCities } from '../../data/wikidataCities.js';
import {
  CITY_PICK_PREFIX,
  COVERAGE_DEADLINE_MS,
  COVERAGE_RETRY_MS,
  citiesFromCells,
  createCityMarkers,
  largestCities,
  probeCities,
} from './cityMarkers.js';

const ROWS = [
  ['Paris', 48.8566, 2.3522, 2_100_000, 'FR', 'Q90'],
  ['Lyon', 45.764, 4.8357, 520_000, 'FR', 'Q456'],
];
const cells = indexCities(ROWS);
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

function harness({ providers, own = null, loadCityPack }) {
  let points = null;
  const viewer = {};
  const flights = [];
  bindRenderer(viewer, {
    camera: {
      pose: () => ({ height: 9_000_000 }),
      on: () => () => {},
      flyTo: (target) => flights.push(target),
    },
    draw: {
      points: () =>
        (points = {
          show: false,
          set(items) {
            this.items = items;
          },
          dispose() {},
        }),
      icons: () =>
        (points = {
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
    providers: new Map(providers || []),
  };
  const markers = createCityMarkers({
    state,
    loadCityPack: loadCityPack ?? (async () => ({ rows: ROWS, cells })),
    own,
  });
  state.viewer = viewer;
  return {
    state,
    markers,
    viewer,
    flights,
    names: () => (markers.cities() || []).map((c) => c.name),
  };
}

test('provider scope: KartaView lit shows only KartaView cities and never asks Panoramax or the Mapillary overview', async () => {
  const calls = { kartaview: 0, panoramax: 0, overview: 0 };
  const h = harness({
    providers: [
      [
        'mapillary',
        {
          on: false,
          def: { id: 'mapillary' },
          instance: {
            overview: async () => {
              calls.overview++;
              return { configured: true, cells: [] };
            },
          },
        },
      ],
      [
        'kartaview',
        {
          on: true,
          def: { id: 'kartaview' },
          instance: {
            hasImageryNear: async (c) => {
              calls.kartaview++;
              return c.name === 'Paris';
            },
          },
        },
      ],
      [
        'panoramax',
        {
          on: false,
          def: { id: 'panoramax' },
          instance: {
            hasImageryNear: async (c) => {
              calls.panoramax++;
              return c.name === 'Lyon';
            },
          },
        },
      ],
    ],
  });
  h.markers.attach(h.viewer);
  await flush();
  const observed = { names: h.names(), ...calls };
  assert.deepEqual(
    observed,
    { names: ['Paris'], kartaview: 2, panoramax: 0, overview: 0 },
    JSON.stringify(observed),
  );
});

test('partial coverage: a Mapillary overview marked partial is read again after the retry window', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  let reads = 0;
  const h = harness({
    providers: [
      [
        'mapillary',
        {
          on: true,
          def: { id: 'mapillary' },
          instance: {
            overview: async () => {
              reads++;
              return reads === 1
                ? { configured: true, partial: true, cells: [[2.35, 48.85, 5]] }
                : {
                    configured: true,
                    partial: false,
                    cells: [
                      [2.35, 48.85, 5],
                      [4.84, 45.76, 3],
                    ],
                  };
            },
          },
        },
      ],
    ],
  });
  h.markers.attach(h.viewer);
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(1);
    await Promise.resolve();
    await Promise.resolve();
  }
  await new Promise((r) => setImmediate(r));
  const first = h.names();
  t.mock.timers.tick(3_600_000 - 10);
  h.markers.update();
  await new Promise((r) => setImmediate(r));
  assert.equal(reads, 1, 'not read again before the hour');
  t.mock.timers.tick(20);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  const observed = { first, reads, after: h.names() };
  assert.deepEqual(
    observed,
    { first: ['Paris'], reads: 2, after: ['Paris', 'Lyon'] },
    JSON.stringify(observed),
  );
});

test('partial coverage: own coverage marked partial is read again after the retry wait', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  let reads = 0;
  const h = harness({
    own: {
      prefix: 'alpr:city:',
      setPrefix: 'alpr:',
      icon: 'x',
      iconSize: 28,
      flyHeight: 9000,
      countField: 'cameras',
      shown: () => true,
      // First read: only the US extract answered (allSettled dropped Canada).
      load: async (pack) => {
        reads++;
        return reads === 1
          ? {
              cities: citiesFromCells([[2.35, 48.85, 5]], pack.cells),
              partial: true,
            }
          : {
              cities: citiesFromCells(
                [
                  [2.35, 48.85, 5],
                  [4.84, 45.76, 3],
                ],
                pack.cells,
              ),
              partial: false,
            };
      },
    },
  });
  h.markers.attach(h.viewer);
  await flush();
  t.mock.timers.tick(COVERAGE_RETRY_MS);
  h.markers.update();
  await flush();
  const observed = { reads, names: h.names() };
  assert.deepEqual(
    observed,
    { reads: 2, names: ['Paris', 'Lyon'] },
    JSON.stringify(observed),
  );
});

test('pack deadline: a stalled city-pack load is released by the coverage deadline and retried', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  let packCalls = 0;
  const h = harness({
    providers: [
      [
        'kartaview',
        {
          on: true,
          def: { id: 'kartaview' },
          instance: { hasImageryNear: async () => true },
        },
      ],
    ],
    loadCityPack: () => {
      packCalls++;
      return packCalls === 1
        ? new Promise(() => {})
        : Promise.resolve({ rows: ROWS, cells });
    },
  });
  h.markers.attach(h.viewer);
  t.mock.timers.tick(COVERAGE_DEADLINE_MS + COVERAGE_RETRY_MS + 1000);
  await new Promise((r) => setImmediate(r));
  h.markers.update();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  const observed = { packCalls, names: h.names() };
  assert.deepEqual(
    observed,
    { packCalls: 2, names: ['Paris', 'Lyon'] },
    JSON.stringify(observed),
  );
});

test('probe backoff: after a 429 with a retry interval, no new probe starts during the wait', async () => {
  const many = Array.from({ length: 12 }, (_, i) => ({
    id: `c${i}`,
    name: `C${i}`,
    lat: i,
    lon: i,
    count: 0,
  }));
  let calls = 0;
  let refused = false;
  const panoramax = {
    async hasImageryNear() {
      calls++;
      if (!refused) {
        refused = true;
        const error = new Error('Panoramax is busy');
        error.status = 429;
        error.retryAfterSec = 60;
        throw error;
      }
      return false;
    },
  };
  await probeCities(many, panoramax).catch(() => {});
  // Only the calls already in flight may finish during the hold.
  assert.ok(calls <= 3, `calls during the hold: ${calls}`);
});

test('the shipped pack yields one Tokyo among keyless probe cities', async () => {
  const { readFile } = await import('node:fs/promises');
  const pack = JSON.parse(
    await readFile(
      new URL(
        '../../data/local_data/wikidata_cities/cities.json',
        import.meta.url,
      ),
    ),
  );
  const names = largestCities(pack.rows).map((c) => c.name);
  assert.equal(
    names.filter((n) => n === 'Tokyo').length,
    1,
    `Tokyo rows: ${names.filter((n) => n === 'Tokyo').length}`,
  );
});
