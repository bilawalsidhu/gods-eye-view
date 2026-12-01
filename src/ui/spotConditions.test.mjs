import assert from 'node:assert/strict';
import test from 'node:test';
import {
  hazardReadNear,
  useHazardSources,
  weatherLook,
} from './spotConditions.js';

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

test("hazards are read through the application's own sources, one it was not given unavailable, and the defaults again once let go", async (t) => {
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    asked.push(String(url));
    return new Response('down', { status: 503 });
  });
  const missing = {
    getSnapshot() {
      throw new Error('not configured');
    },
  };
  const stop = useHazardSources({
    earthquakes: {
      getSnapshot: async () => [
        {
          stableId: 'q',
          lat: 35,
          lon: -108,
          mag: 4.2,
          place: 'Fixture',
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
            windKt: 90,
            position: { latitude: 35.1, longitude: -108 },
            positionAt: '2026-11-30T00:00:00Z',
          },
        ],
      }),
    },
    perimeters: missing,
    fires: missing,
  });
  t.after(stop);
  const { rows, failed } = await hazardReadNear(35, -108, 30, { fires: true });
  assert.deepEqual(rows.map(({ kind }) => kind).sort(), ['quake', 'storm']);
  assert.deepEqual(failed, ['wildfire', 'hotspots']);
  assert.deepEqual(asked, [], 'no default feed is fetched');
  stop();
  // Let go: the snapshots it read are dropped and the defaults read again.
  await hazardReadNear(35, -108, 30);
  assert.ok(asked.some((url) => url.includes('earthquake.usgs.gov')));
});

test('stopping the newer of two sets of hazard sources reads the older again, not the defaults', async (t) => {
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    asked.push(String(url));
    return new Response('down', { status: 503 });
  });
  const quakeAt = (place) => ({
    earthquakes: {
      getSnapshot: async () => [
        { stableId: place, lat: 0, lon: 0, mag: 3, place, time: 1 },
      ],
    },
  });
  const places = async () =>
    (await hazardReadNear(0, 0)).rows.map(({ detail }) => detail);
  const stopOlder = useHazardSources(quakeAt('older'));
  t.after(stopOlder);
  assert.deepEqual(await places(), ['older']);
  const stopNewer = useHazardSources(quakeAt('newer'));
  assert.deepEqual(await places(), ['newer']);
  stopNewer();
  assert.deepEqual(await places(), ['older']);
  stopOlder();
  // Stopping the older one first leaves the newer one read.
  const stopFirst = useHazardSources(quakeAt('first'));
  const stopSecond = useHazardSources(quakeAt('second'));
  t.after(stopSecond);
  await places();
  stopFirst();
  assert.deepEqual(await places(), ['second']);
  assert.deepEqual(asked, [], 'no default feed is fetched');
});
