import assert from 'node:assert/strict';
import test from 'node:test';
import { hazardReadNear } from './spotConditions.js';
import { setHazardSources } from './hazardSources.js';

function countFetches(t) {
  const fetches = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    fetches.push(String(url));
    return new Response('down', { status: 503 });
  });
  return fetches;
}
const empty = (shape) => ({ getSnapshot: async () => shape });

test('signal: a host source written to the layer contract getSnapshot({ signal })', async (t) => {
  countFetches(t);
  const calls = [];
  const cyclones = {
    async getSnapshot({ signal }) {
      calls.push(signal);
      return {
        storms: [
          {
            id: 's',
            name: 'Fixture',
            classification: 'HU',
            windKt: 80,
            position: { latitude: 35, longitude: -108 },
            positionAt: new Date().toISOString(),
          },
        ],
      };
    },
  };
  // Positive control: the layer passes { signal }.
  const layer = await cyclones.getSnapshot({
    signal: new AbortController().signal,
  });
  assert.equal(layer.storms.length, 1);
  t.after(
    setHazardSources({
      earthquakes: empty([]),
      cyclones,
      'fire-perimeters': empty({ fires: [] }),
      firms: empty({ fires: [] }),
    }),
  );
  const result = await hazardReadNear(35, -108, 50);
  assert.deepEqual(result.failed, []);
  assert.ok(calls[1] instanceof AbortSignal);
});
