import assert from 'node:assert/strict';
import test from 'node:test';
import { catalogFor, routeFetch } from '../../testSupport/airQualityRoute.mjs';

test('get_air_quality refuses a zero-width bbox as invalid_arguments before any OpenAQ request', async () => {
  const route = routeFetch({ schemaVersion: 1, readings: [] });
  const catalog = catalogFor(route.fetchImpl);
  for (const bbox of [
    [20, 50, 20, 51],
    [21, 52, 21, 53],
    [180, 50, -180, 51],
  ]) {
    await assert.rejects(
      catalog.call('get_air_quality', { area: { bbox } }),
      (error) =>
        error.code === 'invalid_arguments' && /bbox/.test(error.message),
    );
  }
  assert.equal(route.calls.length, 0);
  // Controls: an antimeridian crossing and a full-longitude box still work.
  for (const bbox of [
    [179, 50, -179, 51],
    [-180, 40, 180, 41],
  ]) {
    const result = await catalog.call('get_air_quality', { area: { bbox } });
    assert.equal(result.data.total, 0);
  }
  assert.equal(route.calls.length, 2);
});
