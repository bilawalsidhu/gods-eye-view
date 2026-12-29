// The area within a time as the Directions layer answers it: the ring, or
// why there is none, and nothing of the layer's own changed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDirectionsLayer } from './index.js';

const ask = { mode: 'foot', at: { lat: 53.55, lon: 10 }, minutes: 15 };
const ring = [
  [9.9, 53.5],
  [10.1, 53.5],
  [10, 53.6],
  [9.9, 53.5],
];
const layerOf = (getAreaWithin) =>
  createDirectionsLayer({
    services: {},
    source: {
      getRoute: async () => ({}),
      ...(getAreaWithin && { getAreaWithin }),
    },
    overlayHost: {},
  });
const failing = (error) => async () => {
  throw error;
};

test('the layer answers areas only where its source does', async () => {
  assert.equal('areaWithin' in layerOf(null), false);
  const layer = layerOf(async () => ({ ok: true, ring }));
  assert.deepEqual(await layer.areaWithin(ask), { ring });
  assert.equal(layer.getSnapshot().route, null);
  assert.equal(layer.getSnapshot().status, 'idle');
});

test('an area that does not come says why', async () => {
  for (const [answer, error] of [
    [
      async () => ({ ok: false, error: 'no road near that place' }),
      'Routing failed: no road near that place',
    ],
    [async () => ({}), 'Routing unavailable'],
    [failing(new DOMException('late', 'TimeoutError')), 'Routing timed out'],
    [
      failing(new TypeError('Failed to fetch')),
      'Routing unavailable — no response from the routing service',
    ],
  ])
    assert.deepEqual(await layerOf(answer).areaWithin(ask), { error });
});

test('an area stopped by its run is stopped, not refused', async () => {
  const controller = new AbortController();
  const layer = layerOf(async (_request, { signal }) => {
    controller.abort();
    signal.throwIfAborted();
  });
  await assert.rejects(layer.areaWithin(ask, { signal: controller.signal }), {
    name: 'AbortError',
  });
});
