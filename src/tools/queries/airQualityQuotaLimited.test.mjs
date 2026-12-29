import assert from 'node:assert/strict';
import test from 'node:test';
import { catalogFor, routeFetch } from '../../testSupport/airQualityRoute.mjs';

const NOW = Date.UTC(2026, 0, 15, 12);
const station = (id, lat, lon, ageMs = 30 * 60_000) => {
  const at = Date.now() - ageMs;
  return {
    id: `openaq:${id}:aqi`,
    provider: 'openaq',
    stationId: id,
    name: `Station ${id}`,
    lat,
    lon,
    network: 'AirNow',
    owner: 'Agency',
    licenses: [],
    monitor: true,
    parameter: 'aqi',
    scale: 'US AQI',
    kind: 'observation',
    values: { pm25: 50 },
    valueTimes: { pm25: at },
    valueAveraging: { pm25: null },
    valueMethods: { pm25: 'nowcast' },
    excluded: {},
    hourValues: {},
    dayValues: {},
    observedMs: at,
  };
};

const quotaPayload = (readings, retryAt) => ({
  schemaVersion: 1,
  readings,
  partial: true,
  stale: true,
  failureStatus: 429,
  retryAt,
});
const area = { lat: 43.65, lon: -79.38, radius_km: 50 };

test('get_air_quality does not present an exhausted OpenAQ quota as ongoing discovery (empty area)', async (t) => {
  t.mock.method(Date, 'now', () => NOW);
  const retryAt = NOW + 30_000;
  const route = routeFetch(quotaPayload([], retryAt));
  await assert.rejects(
    catalogFor(route.fetchImpl).call('get_air_quality', { area }),
    { code: 'retry_later', retryAfterSeconds: 30 },
  );
});

test('get_air_quality keeps a cached station under an exhausted quota and says when it refreshes', async (t) => {
  t.mock.method(Date, 'now', () => NOW);
  const retryAt = NOW + 30_000;
  const route = routeFetch(
    quotaPayload([station('s1', 43.65, -79.38)], retryAt),
  );
  const result = await catalogFor(route.fetchImpl).call('get_air_quality', {
    area,
  });
  assert.equal(result.data.rows[0].id, 'openaq:s1:aqi');
  assert.doesNotMatch(result.summary, /still in progress/);
  assert.equal(result.data.providers[0].status, 'rate_limited');
  assert.equal(result.data.providers[0].retry_after_seconds, 30);
});

test('get_air_quality reports the wait for partial station discovery', async (t) => {
  t.mock.method(Date, 'now', () => NOW);
  const route = routeFetch({
    schemaVersion: 1,
    readings: [station('s1', 43.65, -79.38)],
    partial: true,
    stale: false,
    failureStatus: null,
    retryAt: NOW + 3_540_000,
  });
  const result = await catalogFor(route.fetchImpl).call('get_air_quality', {
    area,
  });
  assert.equal(result.data.providers[0].status, 'ok');
  assert.equal(result.data.providers[0].retry_after_seconds, 3540);
  assert.match(result.summary, /ask again with the same area in about 3540 s/);
});

test('control: ordinary partial discovery still invites another query', async () => {
  const route = routeFetch({
    schemaVersion: 1,
    readings: [station('s1', 43.65, -79.38)],
    partial: true,
    stale: false,
    failureStatus: null,
  });
  const result = await catalogFor(route.fetchImpl).call('get_air_quality', {
    area,
  });
  assert.match(result.summary, /ask again/);
});
