import assert from 'node:assert/strict';
import test from 'node:test';
import { bindRenderer } from '../../render/rendererOf.js';
import { indexCities } from '../../data/wikidataCities.js';
import {
  COVERAGE_DEADLINE_MS,
  COVERAGE_RETRY_MS,
  createCityMarkers,
} from './cityMarkers.js';

const flush = async (n = 30) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

function scene(t, rows, probe, { height = 9_000_000 } = {}) {
  const cam = { height };
  const viewer = {};
  let points = null;
  const unbind = bindRenderer(viewer, {
    camera: { pose: () => ({ height: cam.height }), on: () => () => {} },
    draw: {
      points: () =>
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
    providers: new Map([
      [
        'k',
        {
          on: true,
          def: { id: 'kartaview' },
          instance: { hasImageryNear: probe },
        },
      ],
    ]),
  };
  const cells = indexCities(rows);
  const markers = createCityMarkers({
    state,
    loadCityPack: async () => ({ rows, cells }),
    flyTo: () => {},
  });
  state.viewer = viewer;
  markers.attach(viewer);
  t.after(() => {
    markers.destroy();
    unbind();
  });
  return {
    markers,
    cam,
    state,
    names: () => (markers.cities() ?? []).map((c) => c.name).sort(),
  };
}

test('a city whose probe failed is asked again after the wait, alone', async (t) => {
  const clock = { now: 1_000_000 };
  t.mock.method(Date, 'now', () => clock.now);
  const rows = [
    ['Paris', 48.85, 2.35, 2_100_000, 'FR', 'Q90'],
    ['Lyon', 45.76, 4.83, 520_000, 'FR', 'Q456'],
  ];
  let lyonDown = true;
  const asked = [];
  const s = scene(t, rows, async (city) => {
    asked.push(city.name);
    if (city.name === 'Lyon' && lyonDown)
      throw Object.assign(new Error('timeout'), { timedOut: true });
    return true;
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(s.names(), ['Paris']);
  lyonDown = false;
  clock.now += COVERAGE_RETRY_MS * 5;
  s.markers.detach();
  s.markers.attach({}); // toggle
  s.markers.update();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(
    asked.filter((n) => n === 'Paris').length,
    1,
    'Paris is not probed again',
  );
  assert.ok(
    asked.filter((n) => n === 'Lyon').length >= 2,
    'the timed-out Lyon probe is retried',
  );
  assert.deepEqual(s.names(), ['Lyon', 'Paris']);
});

test('the coverage deadline keeps the cities already confirmed', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => t.mock.timers.reset());
  const rows = Array.from({ length: 40 }, (_, i) => [
    `C${i}`,
    -60 + i * 3,
    -170 + i * 8,
    5_000_000 - i,
    `K${i}`,
    `Q${i}`,
  ]);
  const pending = [];
  const s = scene(
    t,
    rows,
    (city, { signal }) =>
      new Promise((resolve, reject) => {
        pending.push({ city, resolve });
        signal?.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        });
      }),
  );
  await flush();
  // answer the first 30 cities with imagery, one by one
  let answered = 0;
  while (answered < 30 && pending.length) {
    pending.shift().resolve(true);
    answered++;
    await flush();
  }
  t.mock.timers.tick(COVERAGE_DEADLINE_MS);
  await flush(60);
  assert.equal(answered, 30);
  assert.equal(
    s.names().length,
    30,
    `confirmed cities survive the deadline (got ${s.names().length})`,
  );
});
