import assert from 'node:assert/strict';
import test from 'node:test';
import {
  hazardReadNear,
  useHazardSources,
  weatherLook,
} from './spotConditions.js';
import { formatUtcDayMonth, t as tr } from '../i18n/index.js';
import { adaptFirmsRecords } from '../data/firmsAdapt.js';
import { fireDetectionKey } from '../data/firmsLabels.js';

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
  assert.equal(fires[0].detail, '1,200 ac · 30% contained');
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

// Sources that each hold one snapshot, the others empty.
function onlySources(t, given) {
  const empty = (snapshot) => ({ getSnapshot: async () => snapshot });
  const stop = useHazardSources({
    earthquakes: empty([]),
    cyclones: empty({ storms: [] }),
    perimeters: empty({ fires: [], pieces: [] }),
    fires: empty({ fires: [] }),
    ...given,
  });
  t.after(stop);
  return stop;
}

test('hazard sources are read with a signal, as their layers read them', async (t) => {
  const signals = [];
  onlySources(t, {
    cyclones: {
      // Written to the layer contract: no default for the options.
      async getSnapshot({ signal }) {
        signals.push(signal);
        return { storms: [] };
      },
    },
  });
  const { failed } = await hazardReadNear(35, -108, 50, { force: true });
  assert.deepEqual(failed, []);
  assert.ok(signals[0] instanceof AbortSignal);
});

test('an archived FIRMS snapshot names its 24 h window; a live one reads last day', async (t) => {
  const at = Date.UTC(2026, 9, 21, 15, 0);
  const hotspots = async (snapshotAt) => {
    const stop = onlySources(t, {
      fires: {
        getSnapshot: async () => ({
          at: snapshotAt,
          fires: [{ lat: 35, lon: -108 }],
        }),
      },
    });
    const { rows } = await hazardReadNear(35, -108, 50, {
      fires: true,
      force: true,
    });
    stop();
    return rows.find(({ kind }) => kind === 'hotspots').detail;
  };
  assert.equal(
    await hotspots(at),
    tr('24 h to {day} {time} UTC', {
      day: formatUtcDayMonth(at),
      time: '15:00',
    }),
  );
  assert.equal(await hotspots(null), tr('last day'));
});

test('an archived perimeter shows only the times known at its snapshot', async (t) => {
  const at = Date.UTC(2026, 6, 3, 12);
  const fire = (id, updatedTime, discoveredTime = at - 86_400_000) => ({
    id,
    name: 'Fixture Fire',
    anchor: { lat: 35, lon: -108 },
    discoveredTime,
    updatedTime,
  });
  onlySources(t, {
    perimeters: {
      getSnapshot: async () => ({
        at,
        fires: [
          fire('known', at - 3_600_000),
          fire('updated-later', at + 7_200_000),
          fire('found-later', at + 7_200_000, at + 3_600_000),
        ],
        pieces: [],
      }),
    },
  });
  const { rows } = await hazardReadNear(35, -108, 50, { force: true });
  assert.deepEqual(
    rows.filter(({ kind }) => kind === 'wildfire').map(({ time }) => time),
    [at - 3_600_000, at - 86_400_000, null],
  );
});

/** A FIRMS record as the source hands it over. */
const firmsRecord = (lat, lon, extra = {}) => ({
  lat,
  lon,
  frp: 5,
  confidence: 'n',
  acqDate: '2026-12-29',
  acqTime: '1000',
  satellite: 'N21',
  instrument: 'VIIRS',
  ...extra,
});
const firmsExcludeKey = (record) =>
  `local-firms:${fireDetectionKey(adaptFirmsRecords([record])[0])}`;

test('with a satellite fire hit selected, only the hits within the radius are converted', async (t) => {
  // Only a conversion reads a record's confidence.
  const converted = new Set();
  const counted = (lat, lon) =>
    Object.defineProperty(firmsRecord(lat, lon), 'confidence', {
      get() {
        converted.add(this);
        return 'n';
      },
    });
  const selected = firmsRecord(5, 5);
  onlySources(t, {
    fires: {
      getSnapshot: async () => ({
        fires: [
          selected,
          counted(5.2, 5),
          counted(5.1, 5),
          ...Array.from({ length: 500 }, (_, i) => counted(-40, i / 10)),
        ],
      }),
    },
  });
  const { rows } = await hazardReadNear(5, 5, 100, {
    fires: true,
    excludeKey: firmsExcludeKey(selected),
  });
  const [hits] = rows;
  assert.equal(hits.title, '2 satellite fire hits');
  assert.deepEqual(hits.at, { lat: 5.1, lon: 5 }, 'the nearest other hit');
  assert.equal(converted.size, 2);
});

test('a selected satellite fire hit is left out, its twin from another satellite and unusable records are not mixed up with it', async (t) => {
  const selected = firmsRecord(0, 0);
  onlySources(t, {
    fires: {
      getSnapshot: async () => ({
        fires: [
          null,
          // A blank coordinate is not a zero: neither is a hit at 0, 0.
          firmsRecord('', ''),
          firmsRecord(null, null),
          firmsRecord(0, 200),
          selected,
          firmsRecord('0', '0', { satellite: 'N20' }),
          firmsRecord(0.5, 0),
          firmsRecord(20, 0),
        ],
      }),
    },
  });
  const read = async (excludeKey) =>
    (await hazardReadNear(0, 0, 100, { fires: true, excludeKey })).rows.map(
      ({ title, distanceKm }) => [title, Math.round(distanceKm)],
    );
  assert.deepEqual(await read(firmsExcludeKey(selected)), [
    ['2 satellite fire hits', 0],
  ]);
  assert.deepEqual(await read('local-firms:firms:9.0000:9.0000:0:N'), [
    ['3 satellite fire hits', 0],
  ]);
});

test('Context excludes only the selected provider at a shared position and time', async (t) => {
  const nasa = firmsRecord(-27, -56, { satellite: 'GOES-19' });
  const goes = {
    ...nasa,
    provider: 'conae-goes',
    acqMs: Date.UTC(2026, 11, 29, 10),
    frp: null,
    confidence: null,
  };
  onlySources(t, {
    fires: {
      getSnapshot: async () => ({
        fires: [nasa, goes, firmsRecord(-27.2, -56)],
      }),
    },
  });
  for (const selected of [nasa, goes]) {
    const { rows } = await hazardReadNear(-27, -56, 50, {
      fires: true,
      excludeKey: firmsExcludeKey(selected),
    });
    assert.equal(rows[0].title, '2 satellite fire hits');
    assert.equal(rows[0].distanceKm, 0);
  }
});
