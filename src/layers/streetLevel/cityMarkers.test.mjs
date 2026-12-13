import assert from 'node:assert/strict';
import test from 'node:test';
import { indexCities } from '../../data/wikidataCities.js';
import {
  CITY_PICK_PREFIX,
  COVERAGE_DEADLINE_MS,
  COVERAGE_RETRY_MS,
  citiesFromCellsInSlices,
  largestCities,
  probeCities,
} from './cityMarkers.js';
import {
  CITY_ROWS,
  cityMarkerScene,
} from '../../testSupport/cityMarkerScene.mjs';
import { greatCircleKm } from '../../geoDistance.js';
import { turns, until } from '../../testSupport/until.mjs';

/** Counts a scene's finished coverage reads: each ends with state.notify. */
function finishedReads(scene) {
  const reads = { done: 0 };
  scene.state.notify = () => {
    reads.done += 1;
  };
  return reads;
}

const ROWS = [
  ...CITY_ROWS,
  ['Boulogne-Billancourt', 48.8397, 2.2399, 120_000, 'FR', 'Q172'],
  ['Tinyville', 10, 10, 2_000, 'XX', 'Q1'],
];
const cells = indexCities(ROWS);

test('cells name the largest nearby city, merged and ranked by imagery', async () => {
  const cities = await citiesFromCellsInSlices(
    [
      [2.3, 48.85, 5],
      [2.25, 48.84, 7],
      [4.84, 45.76, 20],
      [10, 10, 99], // only a small town near
      [-150, -50, 3], // open ocean
    ],
    cells,
  );
  assert.deepEqual(
    cities.map(({ name, count }) => [name, count]),
    [
      ['Lyon', 20],
      ['Paris', 12],
    ],
  );
});

test('largestCities keeps the pack order and limit', () => {
  assert.deepEqual(
    largestCities(ROWS, 2).map((city) => city.name),
    ['Paris', 'Lyon'],
  );
});

test('largestCities skips a row within the city radius of a larger one', () => {
  const rows = [
    ['Tokyo', 35.689, 139.692, 14_264_798, 'JP', 'Q1490'],
    ['Osaka', 34.694, 135.502, 2_700_000, 'JP', 'Q35765'],
    ['Tokyo', 35.684, 139.774, 9_640_742, 'JP', 'Q7473516'],
  ];
  assert.deepEqual(
    largestCities(rows).map((city) => city.id),
    ['Q1490', 'Q35765'],
  );
});

test('largestCities takes at most two cities per country, so the sample spreads', () => {
  const rows = [
    ['Shanghai', 31.23, 121.47, 24_000_000, 'CN', 'Q8686'],
    ['Beijing', 39.9, 116.4, 21_000_000, 'CN', 'Q956'],
    ['Chongqing', 29.56, 106.55, 16_000_000, 'CN', 'Q11725'],
    ['Delhi', 28.61, 77.21, 16_000_000, 'IN', 'Q1353'],
    ['Mumbai', 19.08, 72.88, 12_000_000, 'IN', 'Q1156'],
    ['Kolkata', 22.57, 88.36, 4_500_000, 'IN', 'Q1348'],
    ['New York', 40.71, -74.01, 8_800_000, 'US', 'Q60'],
    ['London', 51.51, -0.13, 8_900_000, 'GB', 'Q84'],
  ];
  assert.deepEqual(
    largestCities(rows, 5).map((city) => city.name),
    ['Shanghai', 'Beijing', 'Delhi', 'Mumbai', 'New York'],
  );
  assert.deepEqual(
    largestCities(rows).map((city) => city.name),
    ['Shanghai', 'Beijing', 'Delhi', 'Mumbai', 'New York', 'London'],
  );
});

test('probeCities reports each answer and calls failed cities partial', async () => {
  const asked = [];
  const answers = [];
  const lyonOnly = {
    async hasImageryNear(city) {
      asked.push(`b:${city.name}`);
      if (city.name !== 'Lyon') throw new Error('offline');
      return true;
    },
  };
  const result = await probeCities(largestCities(ROWS, 3), lyonOnly, {
    onAnswer: (city, has) => answers.push([city.name, has]),
  });
  assert.deepEqual(answers, [['Lyon', true]]);
  assert.equal(result.partial, true);
  assert.equal(asked.length, 3);
});

test('markers follow the lit sources: Mapillary overview with the key, keyless probes for KartaView', async (t) => {
  const probe = { hasImageryNear: async (city) => city.name === 'Paris' };
  const keyed = { configured: true, cells: [[4.84, 45.76, 3]] };
  for (const [overview, lit, expected] of [
    [keyed, 'mapillary', ['Lyon']],
    // Without the key and with no keyless provider lit, there are no markers.
    [{ configured: false, cells: [] }, 'mapillary', []],
    // KartaView lit shows its own cities, even with the key set.
    [keyed, 'kartaview', ['Paris']],
  ]) {
    let flown = null;
    const scene = cityMarkerScene(t, {
      rows: ROWS,
      flyTo: (fly) => (flown = fly),
      providers: [
        {
          on: lit === 'mapillary',
          def: { id: 'mapillary' },
          instance: { overview: async () => overview },
        },
        { on: lit === 'kartaview', def: { id: 'kartaview' }, instance: probe },
      ],
    });
    const { markers } = scene;
    const reads = finishedReads(scene);
    await until(() => reads.done === 1);
    const points = scene.points();
    assert.equal(Boolean(points?.show), expected.length > 0);
    assert.deepEqual(
      (points?.items ?? []).map((item) => item.id),
      expected.map(
        (name) => CITY_PICK_PREFIX + { Paris: 'Q90', Lyon: 'Q456' }[name],
      ),
    );
    assert.equal(markers.shownCount(), expected.length || null);
    if (expected.length) {
      assert.equal(markers.cityOf(points.items[0].id).name, expected[0]);
      assert.equal(markers.handlePick(points.items[0].id), true);
      assert.equal(typeof flown, 'function');
    }
    assert.equal(markers.handlePick('mly:seq:1'), false);
  }
});

function retryScene(
  t,
  { overview, probe, keylessOn = false, height, linesHidden },
) {
  const clock = { now: 1_000_000 };
  t.mock.method(Date, 'now', () => clock.now);
  const scene = cityMarkerScene(t, {
    rows: ROWS,
    height,
    linesHidden,
    flyTo: () => {},
    providers: [
      { on: true, def: { id: 'mapillary' }, instance: { overview } },
      {
        on: keylessOn,
        def: { id: 'kartaview' },
        instance: { hasImageryNear: probe },
      },
    ],
  });
  const reads = finishedReads(scene);
  /** Until `count` coverage reads have finished in all. */
  const readsDone = (count) => until(() => reads.done === count);
  const name = () => scene.markers.cities()?.[0]?.name ?? null;
  return { ...scene, clock, readsDone, name };
}

test('a failed overview read is asked again after the wait, alone', async (t) => {
  let asks = 0;
  let probes = 0;
  const scene = retryScene(t, {
    overview: async () => {
      asks++;
      if (asks === 1) throw new Error('offline');
      return { configured: true, cells: [[4.84, 45.76, 3]] };
    },
    probe: async (city) => (probes++, city.name === 'Paris'),
  });
  await scene.readsDone(1);
  assert.equal(scene.name(), null);
  assert.equal(probes, 0, 'a switched-off provider is not probed');
  scene.markers.update();
  await turns();
  assert.equal(asks, 1, 'not asked again before the wait');
  scene.clock.now += COVERAGE_RETRY_MS;
  scene.markers.update();
  await scene.readsDone(2);
  assert.equal(asks, 2);
  assert.equal(probes, 0);
  assert.equal(scene.name(), 'Lyon', 'the overview’s cities once it answers');
  assert.equal(scene.points().items.length, 1);
});

test('a rejected key is not asked again; probes all failing are', async (t) => {
  let asks = 0;
  let probes = 0;
  let offline = true;
  const scene = retryScene(t, {
    keylessOn: true,
    overview: async () => {
      asks++;
      throw Object.assign(new Error('rejected'), { status: 403 });
    },
    probe: async (city) => {
      probes++;
      if (offline) throw new Error('offline');
      return city.name === 'Paris';
    },
  });
  // The overview's refusal and the probes' failure.
  await scene.readsDone(2);
  assert.equal(scene.name(), null, 'nothing to show yet');
  offline = false;
  const probed = probes;
  scene.clock.now += COVERAGE_RETRY_MS;
  scene.markers.update();
  await scene.readsDone(3);
  assert.equal(asks, 1, 'the rejected key is left alone');
  assert.ok(probes > probed, 'the probes are asked again');
  assert.equal(scene.name(), 'Paris');
});

test('with the overview’s cities and only Mapillary lit, no keyless probe is sent', async (t) => {
  let probes = 0;
  const scene = retryScene(t, {
    overview: async () => ({ configured: true, cells: [[4.84, 45.76, 3]] }),
    probe: async () => (probes++, true),
  });
  await scene.readsDone(1);
  assert.equal(scene.name(), 'Lyon');
  assert.equal(probes, 0);
});

test('another layer’s own city read gets the signal and is cancelled at its deadline', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => t.mock.timers.reset());
  let loads = 0;
  const signals = [];
  const { markers } = cityMarkerScene(t, {
    rows: ROWS,
    attach: false,
    own: {
      prefix: 'own:',
      shown: () => true,
      load: (pack, signal) => {
        loads++;
        signals.push(signal);
        return new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason)),
        );
      },
    },
  });
  markers.update();
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.equal(loads, 1);
  t.mock.timers.tick(COVERAGE_DEADLINE_MS);
  for (let i = 0; i < 5; i++) await Promise.resolve();
  assert.equal(signals[0].aborted, true, 'the read is cancelled');
});

test('city markers do not stand in for the lines below their own height', async (t) => {
  const scene = retryScene(t, {
    overview: async () => ({ configured: false }),
    probe: async (city) => city.name === 'Paris',
    keylessOn: true,
    height: 10_000,
    linesHidden: () => true,
  });
  // Below the marker height nothing is read.
  await turns();
  assert.equal(scene.markers.shownCount(), null);
  assert.ok(!scene.points()?.show);
  scene.camera.height = 40_000;
  scene.markers.update();
  // The overview (unconfigured) and the KartaView probes.
  await scene.readsDone(2);
  assert.equal(scene.markers.shownCount(), 1);
});

test('below the marker height no ground height is sampled for the city dots', async (t) => {
  let samples = 0;
  const { markers } = cityMarkerScene(t, {
    height: 500,
    groundHeight: () => {
      samples++;
      return 20;
    },
    providers: [{ on: true, def: { id: 'mapillary' }, instance: {} }],
  });
  await turns();
  samples = 0;
  for (let i = 0; i < 60; i++) markers.update();
  assert.equal(samples, 0, 'below marker height no surface sample is needed');
});

const settleImmediates = async (rounds) => {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
};

// Switching off the last city source and resetting the probes in one go (setParams does
// both before its queued update) must not leave the old cities drawn and flyable.
test('the last source off plus a probe reset clears its cities', async (t) => {
  const entry = {
    on: true,
    def: { id: 'kartaview' },
    instance: { hasImageryNear: async (city) => city.name === 'Paris' },
  };
  const scene = cityMarkerScene(t, { providers: [entry] });
  await settleImmediates(30);
  scene.markers.update();
  await settleImmediates(30);
  assert.deepEqual(scene.names(), ['Paris'], 'Paris is marked first');
  // As setParams: the provider goes off, the filter change resets the probes,
  // then the queued notify runs update().
  entry.on = false;
  scene.markers.resetProbes();
  scene.markers.update();
  const flew = scene.markers.layerMethods(() => true).flyToCity('sl:city:Q90');
  assert.deepEqual(
    { cities: scene.names(), flew },
    { cities: [], flew: false },
  );
});

async function refreshOverview(t, partial) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const answers = [
    { configured: true, partial: true, cells: [[2.35, 48.85, 5]] },
    { configured: true, partial, cells: [[4.84, 45.76, 3]] },
  ];
  const h = cityMarkerScene(t, {
    attach: false,
    providers: [
      {
        on: true,
        def: { id: 'mapillary' },
        instance: { overview: async () => answers.shift() },
      },
    ],
  });
  h.markers.attach(h.viewer);
  t.mock.timers.tick(1);
  await settleImmediates(6);
  assert.deepEqual(h.names(), ['Paris']);
  t.mock.timers.tick(3_600_000 + 10);
  await settleImmediates(6);
  return h.names();
}

test('a later partial overview keeps cities an earlier one confirmed', async (t) => {
  assert.deepEqual(await refreshOverview(t, true), ['Paris', 'Lyon']);
});

test('a complete overview replaces the cities a partial one kept', async (t) => {
  assert.deepEqual(await refreshOverview(t, false), ['Lyon']);
});

// A city named by a covered cell 25 km out must fly to that coverage, not to the catalog centre.
const PARIS_ONLY = [CITY_ROWS[0]];
// The only Mapillary coverage: ~25 km north of the centre, no imagery there.
const COVERED = { lat: 49.0814, lon: 2.3522 };

test('a city marker flight frames the coverage that put it on the globe', async (t) => {
  const { markers, points, flights, state } = cityMarkerScene(t, {
    rows: PARIS_ONLY,
    providers: [
      {
        on: true,
        def: { id: 'mapillary' },
        instance: {
          overview: async () => ({
            configured: true,
            cells: [[COVERED.lon, COVERED.lat, 40]],
          }),
        },
      },
    ],
  });
  const reads = finishedReads({ state });
  await until(() => reads.done === 1);
  assert.equal(points()?.items?.length, 1, 'Paris is marked');
  assert.equal(markers.handlePick(points().items[0].id), true);
  const target = flights[0];
  assert.ok(target, 'the camera was asked to fly');
  // Straight down from `height` with a 60° field of view, the frame reaches
  // about height * tan(30°) to each side (~2.9 km at 5 km).
  const halfFrameKm = (target.height / 1000) * Math.tan(Math.PI / 6) * 1.2;
  const offKm = greatCircleKm(target, COVERED);
  assert.ok(
    offKm <= halfFrameKm,
    `flight lands ${offKm.toFixed(1)} km from the only coverage; the frame reaches ~${halfFrameKm.toFixed(1)} km`,
  );
});

test('a flight into a cell with two clusters lands on real coverage, not between them', async (t) => {
  // The cell's mean sits 10 km east of the cluster that put Paris on the globe.
  const mean = { lat: COVERED.lat, lon: COVERED.lon + 0.137 };
  const { markers, points, flights, state } = cityMarkerScene(t, {
    rows: PARIS_ONLY,
    providers: [
      {
        on: true,
        def: { id: 'mapillary' },
        instance: {
          overview: async () => ({
            configured: true,
            cells: [[mean.lon, mean.lat, 40, COVERED.lon, COVERED.lat]],
          }),
        },
      },
    ],
  });
  const reads = finishedReads({ state });
  await until(() => reads.done === 1);
  assert.equal(points()?.items?.length, 1, 'Paris is marked');
  assert.equal(markers.handlePick(points().items[0].id), true);
  const target = flights[0];
  assert.ok(target, 'the camera was asked to fly');
  const halfFrameKm = (target.height / 1000) * Math.tan(Math.PI / 6) * 1.2;
  const offKm = greatCircleKm(target, COVERED);
  assert.ok(
    offKm <= halfFrameKm,
    `flight lands ${offKm.toFixed(1)} km from the coverage; the frame reaches ~${halfFrameKm.toFixed(1)} km`,
  );
});
