import assert from 'node:assert/strict';
import test from 'node:test';
import { createAirQualityLayer } from './index.js';
import { airQualityBandText, mapAnalystRecord } from './model.js';
import {
  AIR_QUALITY_MAX_POINTS,
  airQualityGrid,
  aqiBandIndex,
  normalizeAirQuality,
} from './records.js';
import { createOpenMeteoAirQualitySource } from './source.js';

const sample = (usAqi = 79) => ({
  latitude: 40.7,
  longitude: -74,
  current: {
    time: 1791738000,
    us_aqi: usAqi,
    pm2_5: 14.9,
    pm10: 17.1,
    ozone: 48,
  },
});

test('EPA bands step at 50, 100, 150, 200 and 300', () => {
  assert.deepEqual(
    [0, 50, 51, 100, 101, 150, 151, 200, 201, 300, 301, 999].map(aqiBandIndex),
    [0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5],
  );
  assert.deepEqual(
    [null, NaN, -1, undefined].map(aqiBandIndex),
    [-1, -1, -1, -1],
  );
  assert.equal(airQualityBandText({ band: 3 }), 'Unhealthy');
  assert.equal(airQualityBandText({ band: -1 }), 'No data');
});

test('the lattice is fixed to the world, bounded, and finer when zoomed in', () => {
  const usa = airQualityGrid([-125, 24, -66, 50]);
  assert.equal(usa.stepDeg, 5);
  assert.ok(usa.points.length <= AIR_QUALITY_MAX_POINTS);
  assert.ok(usa.points.every(({ lat, lon }) => lat % 5 === 0 && lon % 5 === 0));
  const city = airQualityGrid([-74.3, 40.5, -73.7, 41]);
  assert.equal(city.stepDeg, 0.25);
  assert.deepEqual(city.points[0], { lat: 40.5, lon: -74.25 });
  // A slightly different view asks for the same points.
  assert.deepEqual(
    airQualityGrid([-74.31, 40.49, -73.69, 41.01]).points,
    city.points,
  );
  // No usable rectangle: the coarse worldwide lattice, away from the poles.
  for (const rectangle of [null, [10, 10, 5, 20], [0, 0, NaN, 1]]) {
    const world = airQualityGrid(rectangle);
    assert.equal(world.stepDeg, 30);
    assert.equal(world.points.length, 60);
    assert.ok(world.points.every(({ lat }) => Math.abs(lat) <= 60));
  }
});

test('answers are paired with the points asked for, in order', () => {
  const points = [
    { lat: 40.75, lon: -74 },
    { lat: 34, lon: -118.25 },
  ];
  const rows = normalizeAirQuality([sample(), sample(162)], points);
  assert.deepEqual(rows[0], {
    stableId: '40.75,-74',
    lat: 40.75,
    lon: -74,
    usAqi: 79,
    band: 1,
    pm25: 14.9,
    pm10: 17.1,
    ozone: 48,
    timeMs: 1791738000000,
  });
  assert.equal(rows[1].band, 3);
  // A single point comes back as a bare object.
  assert.equal(normalizeAirQuality(sample(), [points[0]]).length, 1);
  // No index where the model has none: kept, flagged as unknown.
  const [empty] = normalizeAirQuality(
    { current: { time: null, us_aqi: null } },
    [points[0]],
  );
  assert.deepEqual([empty.usAqi, empty.band, empty.timeMs], [null, -1, null]);
  assert.equal(normalizeAirQuality([sample()], points), null);
  assert.equal(normalizeAirQuality([{}, {}], points), null);
  assert.equal(normalizeAirQuality({ error: true }, [points[0]]), null);
});

test('the source asks only for points it has not seen recently', async () => {
  const urls = [];
  let clock = 0;
  const source = createOpenMeteoAirQualitySource({
    now: () => clock,
    fetchImpl: async (url) => {
      urls.push(new URL(url));
      const count = new URL(url).searchParams.get('latitude').split(',').length;
      return {
        ok: true,
        json: async () => Array.from({ length: count }, () => sample()),
      };
    },
  });
  const a = { lat: 40, lon: -75 };
  const b = { lat: 40, lon: -70 };
  assert.equal((await source.getPoints({ points: [a, b] })).length, 2);
  assert.equal(urls[0].origin, 'https://air-quality-api.open-meteo.com');
  assert.equal(urls[0].searchParams.get('latitude'), '40,40');
  assert.equal(urls[0].searchParams.get('longitude'), '-75,-70');
  const c = { lat: 45, lon: -70 };
  const rows = await source.getPoints({ points: [b, c] });
  assert.deepEqual(
    rows.map((row) => row.stableId),
    ['40,-70', '45,-70'],
  );
  assert.equal(urls[1].searchParams.get('latitude'), '45');
  await source.getPoints({ points: [a, b, c] });
  assert.equal(urls.length, 2);
  clock = 31 * 60_000;
  await source.getPoints({ points: [a] });
  assert.equal(urls.length, 3);

  await assert.rejects(
    createOpenMeteoAirQualitySource({
      fetchImpl: async () => ({ ok: false, status: 429 }),
    }).getPoints({ points: [a] }),
    /Open-Meteo HTTP 429/,
  );
  await assert.rejects(
    createOpenMeteoAirQualitySource({
      fetchImpl: async () => ({ ok: true, json: async () => [] }),
    }).getPoints({ points: [a] }),
    /Malformed Open-Meteo response/,
  );
  await assert.rejects(
    source.getPoints({
      points: Array.from({ length: AIR_QUALITY_MAX_POINTS + 1 }, () => a),
    }),
    RangeError,
  );
});

function harness(
  source,
  view = { west: -1.3, south: 0.7, east: -1.29, north: 0.71 },
) {
  const sources = [];
  const published = [];
  const listeners = [];
  const viewer = {
    dataSources: {
      add: (value) => sources.push(value),
      remove: (value) => sources.splice(sources.indexOf(value), 1),
    },
    camera: {
      computeViewRectangle: () => view,
      moveEnd: {
        addEventListener(listener) {
          listeners.push(listener);
          return () => listeners.splice(listeners.indexOf(listener), 1);
        },
      },
    },
  };
  const layer = createAirQualityLayer({
    source,
    overlayHost: {
      setEntries: (...args) => published.push(args),
      setVisible() {},
      clearSource() {},
    },
  });
  layer.init(viewer);
  layer.enable(viewer);
  return { layer, viewer, sources, published, listeners };
}

test('samples across the view are drawn; only poor air is labelled', async () => {
  const asked = [];
  const h = harness({
    async getPoints({ points }) {
      asked.push(points);
      return normalizeAirQuality(
        points.map((_, index) =>
          index === 0
            ? sample(162)
            : index === 1
              ? { current: {} }
              : sample(40),
        ),
        points,
      );
    },
  });
  assert.equal(await h.layer.update(), true);
  assert.ok(asked[0].length >= 4);
  // The point with no modelled value is not drawn as clean air.
  assert.equal(h.sources[0].entities.values.length, asked[0].length - 1);
  assert.deepEqual(
    h.published.at(-1)[1].map((entry) => entry.title),
    ['AQI 162 · Unhealthy'],
  );
  assert.equal(h.layer.getStats().worst, 162);
  assert.equal(h.layer.getStats().count, asked[0].length - 1);
  assert.equal(h.layer.getRowControls().legend[3].count, 1);
  assert.equal(h.layer.getAnalystRecords()[0].band, 'Unhealthy');
  assert.equal(h.listeners.length, 1);
  h.layer.disable();
  assert.equal(h.listeners.length, 0);
  assert.deepEqual(h.layer.getAnalystRecords(), []);
  h.layer.destroy(h.viewer);
  assert.equal(h.sources.length, 0);
});

test('a failed refresh keeps the display; a late one cannot publish', async () => {
  let fail = false;
  const h = harness({
    async getPoints({ points }) {
      if (fail) throw new Error('Open-Meteo HTTP 429');
      return normalizeAirQuality(
        points.map(() => sample()),
        points,
      );
    },
  });
  await h.layer.update();
  const drawn = h.sources[0].entities.values.length;
  fail = true;
  assert.equal(await h.layer.update(), false);
  assert.equal(h.layer.getStats().error, 'Open-Meteo HTTP 429');
  assert.equal(h.sources[0].entities.values.length, drawn);
  h.layer.destroy(h.viewer);

  let resolve;
  const late = harness({
    getPoints: () =>
      new Promise((done) => {
        resolve = done;
      }),
  });
  const pending = late.layer.update();
  late.layer.destroy(late.viewer);
  resolve([]);
  assert.equal(await pending, false);
  assert.equal(late.published.length, 0);
  assert.equal(mapAnalystRecord({}, 2).id, 'AQ-0002');
  assert.throws(() => createAirQualityLayer({ overlayHost: {} }), TypeError);
  assert.throws(
    () => createAirQualityLayer({ source: { getPoints() {} } }),
    TypeError,
  );
});
