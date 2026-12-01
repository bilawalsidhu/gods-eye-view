import assert from 'node:assert/strict';
import test from 'node:test';
import { hazardReadNear, weatherLook } from './spotConditions.js';
import { setHazardSources } from './hazardSources.js';
import { resolveCatalogSources } from '../app/sourceComposition.js';

test('an omitted weather code stays unknown while WMO zero means clear', () => {
  assert.equal(weatherLook(null).label, 'Conditions unknown');
  assert.equal(weatherLook(0).label, 'Clear');
});

test('a wildfire is placed at its card anchor, not its first ring', async (t) => {
  // Two polygons: the larger one, far from the first, carries the anchor.
  const square = (lon, lat, size) => [
    [
      [lon, lat],
      [lon + size, lat],
      [lon + size, lat + size],
      [lon, lat + size],
      [lon, lat],
    ],
  ];
  t.mock.method(globalThis, 'fetch', async (url) =>
    String(url) === '/api/fire-perimeters'
      ? Response.json({
          rows: [
            {
              stableId: 'fire',
              name: 'Fixture Fire',
              acres: 1200,
              containedPct: 30,
              updatedTime: Date.now() - 3600000,
              polygons: [square(-110, 35, 0.01), square(-108, 35, 0.2)],
            },
          ],
        })
      : new Response('down', { status: 503 }),
  );
  const { rows } = await hazardReadNear(35.1, -107.9, 30, { force: true });
  const fires = rows.filter(({ kind }) => kind === 'wildfire');
  assert.equal(fires.length, 1);
  assert.equal(fires[0].title, 'Fixture Fire');
  assert.ok(fires[0].distanceKm < 5, `${fires[0].distanceKm} km`);
});

test('hazards omit the selected event but keep other events at the same location', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) =>
    String(url).includes('earthquake.usgs.gov')
      ? Response.json({
          features: ['selected', 'another'].map((id, index) => ({
            id,
            geometry: { type: 'Point', coordinates: [-108, 35, 4] },
            properties: { mag: 3.5, place: id, time: index + 1 },
          })),
        })
      : new Response('down', { status: 503 }),
  );
  const { rows } = await hazardReadNear(35, -108, 30, {
    force: true,
    excludeKey: 'earthquakes:selected',
  });
  assert.deepEqual(
    rows.map(({ detail, distanceKm }) => [detail, distanceKm]),
    [['another', 0]],
  );
});

/** Count fetch calls and answer each as a failed service. */
function countFetches(t) {
  const fetches = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    fetches.push(String(url));
    return new Response('down', { status: 503 });
  });
  return fetches;
}

test('hazards are read from the feeds the application gave its catalog', async (t) => {
  const fetches = countFetches(t);
  t.after(
    setHazardSources({
      earthquakes: {
        getSnapshot: async () => [
          {
            stableId: 'q',
            lat: 35,
            lon: -108,
            mag: '3.5',
            place: 'Fixture quake',
            time: 1,
          },
        ],
      },
      cyclones: {
        getSnapshot: async () => ({
          storms: [
            {
              id: 's',
              name: 'Fixture',
              classification: 'HU',
              windKt: 80,
              position: { latitude: 35.1, longitude: -108 },
              positionAt: new Date().toISOString(),
            },
          ],
        }),
      },
      'fire-perimeters': {
        getSnapshot: async () => ({
          fires: [
            {
              stableId: 'w',
              name: 'Fixture Fire',
              anchor: { lat: 35.05, lon: -108 },
            },
          ],
        }),
      },
      firms: {
        getSnapshot: async () => ({ fires: [{ lat: 35.02, lon: -108 }] }),
      },
    }),
  );
  const { rows, failed } = await hazardReadNear(35, -108, 50, {
    fires: true,
    force: true,
  });
  assert.deepEqual(
    rows.map(({ kind }) => kind),
    ['storm', 'wildfire', 'hotspots', 'quake'],
  );
  assert.deepEqual(failed, []);
  assert.deepEqual(fetches, []);
});

test("a hazard feed the application left out reads as unavailable, not as Core's own feed", async (t) => {
  const fetches = countFetches(t);
  const { sources } = resolveCatalogSources({});
  t.after(
    setHazardSources({
      earthquakes: sources.earthquakes,
      cyclones: sources.cyclones,
      'fire-perimeters': sources['fire-perimeters'],
      firms: sources.firms,
    }),
  );
  const { rows, failed } = await hazardReadNear(35, -108, 50, {
    fires: true,
    force: true,
  });
  assert.deepEqual(rows, []);
  assert.deepEqual([...failed].sort(), [
    'hotspots',
    'quake',
    'storm',
    'wildfire',
  ]);
  assert.deepEqual(fetches, []);
});

test("a new set of hazard feeds is read at once, not from the previous set's kept snapshots", async (t) => {
  countFetches(t);
  const feeds = (place) => ({
    earthquakes: {
      getSnapshot: async () => [{ stableId: 'q', lat: 35, lon: -108, place }],
    },
    cyclones: { getSnapshot: async () => ({ storms: [] }) },
    'fire-perimeters': { getSnapshot: async () => ({ fires: [] }) },
    firms: { getSnapshot: async () => ({ fires: [] }) },
  });
  const releaseA = setHazardSources(feeds('A quake'));
  const first = await hazardReadNear(35, -108, 50);
  releaseA();
  assert.equal(
    first.rows.find(({ kind }) => kind === 'quake').detail,
    'A quake',
  );
  t.after(setHazardSources(feeds('B quake')));
  const second = await hazardReadNear(35, -108, 50);
  assert.equal(
    second.rows.find(({ kind }) => kind === 'quake').detail,
    'B quake',
  );
});
