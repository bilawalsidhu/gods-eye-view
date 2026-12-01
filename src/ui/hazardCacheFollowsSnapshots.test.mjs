import assert from 'node:assert/strict';
import test from 'node:test';
import { hazardReadNear } from './spotConditions.js';
import { noteHazardRefresh, setHazardSources } from './hazardSources.js';

function countFetches(t) {
  const fetches = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    fetches.push(String(url));
    return new Response('down', { status: 503 });
  });
  return fetches;
}
const empty = (shape) => ({ getSnapshot: async () => shape });

test('a second card within 5 min shows the earlier snapshot after a timeline seek', async (t) => {
  countFetches(t);
  let day = 'live';
  const perimeters = {
    getSnapshot: async ({ signal } = {}) => ({
      at: day === 'live' ? null : Date.UTC(2026, 6, 3),
      fires: [
        {
          id: 'f',
          name: day === 'live' ? 'Live fire' : 'Archive fire',
          anchor: { lat: 35, lon: -108 },
        },
      ],
      pieces: [],
    }),
  };
  t.after(
    setHazardSources({
      earthquakes: empty([]),
      cyclones: empty({ storms: [] }),
      'fire-perimeters': perimeters,
      firms: empty({ fires: [] }),
    }),
  );
  const first = await hazardReadNear(35, -108, 10);
  assert.deepEqual(
    first.rows.map((r) => r.title),
    ['Live fire'],
  );
  day = 'archive';
  noteHazardRefresh('fire-perimeters');
  // The host's refreshLayer makes the layer read the same source again:
  const layerSees = await perimeters.getSnapshot({
    signal: new AbortController().signal,
  });
  assert.equal(layerSees.fires[0].name, 'Archive fire');
  const second = await hazardReadNear(35.01, -108, 10);
  assert.deepEqual(
    second.rows.map((r) => r.title),
    ['Archive fire'],
  );
});

test('camera-following anchor: cached anchor from previous view', async (t) => {
  countFetches(t);
  let lon = -108;
  const perimeters = {
    getSnapshot: async () => ({
      at: null,
      fires: [{ id: 'f', name: 'Big fire', anchor: { lat: 35, lon } }],
      pieces: [],
    }),
  };
  t.after(
    setHazardSources({
      earthquakes: empty([]),
      cyclones: empty({ storms: [] }),
      'fire-perimeters': perimeters,
      firms: empty({ fires: [] }),
    }),
  );
  await hazardReadNear(35, -108, 10);
  lon = -107;
  noteHazardRefresh('fire-perimeters');
  const after = await hazardReadNear(35, -107, 10);
  assert.equal(after.rows.length, 1, `rows ${after.rows.length}`);
});
