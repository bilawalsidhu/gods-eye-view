import test from 'node:test';
import assert from 'node:assert/strict';
import { createRendering } from './rendering.js';
import { createModel } from './model.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { POINT_HEIGHT_OFFSET_M } from './policy.js';

/** A city's stations rendered with a scripted terrain service. */
function harness({ cached = () => null, resolve } = {}) {
  const upserts = [];
  const selected = [];
  const asked = [];
  const state = {
    _stationRenderMap: new Map(),
    _cityRuntime: new Map(),
    _selectedKey: null,
    _stationSet: {
      upsert: (items) => upserts.push(items),
      remove: () => {},
    },
  };
  const parts = {
    selection: { _selectStation: (key) => selected.push(key) },
  };
  const context = {
    state,
    services: {
      render: { governorRequestRender: () => {} },
      terrain: {
        cachedRealEllipsoidalGround: cached,
        resolveEllipsoidalGround: async (coords) => {
          asked.push(coords);
          return resolve(coords);
        },
      },
    },
    parts,
    source: {},
  };
  parts.model = createModel(context);
  const rendering = createRendering(context);
  parts.rendering = rendering;
  return { state, rendering, upserts, selected, asked };
}

const STATIONS = new Map([
  ['1', { stationId: '1', name: 'A', lat: 37.78, lon: -122.41, capacity: 10 }],
  ['2', { stationId: '2', name: 'B', lat: 37.79, lon: -122.42, capacity: 20 }],
]);

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a city's stations take their ground from one terrain request and move onto it", async () => {
  const h = harness({
    resolve: (coords) => coords.map((_, i) => ({ ellipsoid: 10 + i })),
  });
  h.rendering.ensureCityPoints('sf', STATIONS);
  const first = h.state._stationRenderMap.get('sf:1');
  assert.deepEqual(
    first.position,
    fromDegrees(-122.41, 37.78, POINT_HEIGHT_OFFSET_M),
    'unknown ground: on the ellipsoid until the terrain answers',
  );
  await settle();
  assert.equal(h.asked.length, 1, 'one request for the city');
  assert.deepEqual(h.asked[0], [
    { lat: 37.78, lon: -122.41 },
    { lat: 37.79, lon: -122.42 },
  ]);
  assert.deepEqual(
    h.state._stationRenderMap.get('sf:2').position,
    fromDegrees(-122.42, 37.79, 11 + POINT_HEIGHT_OFFSET_M),
  );
  assert.equal(h.upserts.length, 2, 'added, then moved in place');
  assert.deepEqual(
    h.upserts[1].map((item) => item.id),
    ['sf:1', 'sf:2'],
  );
  assert.deepEqual(h.upserts[1][0].pos, first.position);
});

test('a station whose ground is already known starts on it', () => {
  const h = harness({
    cached: (lat) => (lat === 37.78 ? 50 : null),
    resolve: () => new Promise(() => {}),
  });
  h.rendering.ensureCityPoints('sf', STATIONS);
  assert.deepEqual(
    h.state._stationRenderMap.get('sf:1').position,
    fromDegrees(-122.41, 37.78, 50 + POINT_HEIGHT_OFFSET_M),
  );
});

test("the selected station's highlight and card follow it onto the ground", async () => {
  const h = harness({
    resolve: (coords) => coords.map(() => ({ ellipsoid: 5 })),
  });
  h.rendering.ensureCityPoints('sf', STATIONS);
  h.state._selectedKey = 'sf:2';
  await settle();
  assert.deepEqual(h.selected, ['sf:2']);
});

test('an answer for a city removed, or a station replaced, moves nothing', async () => {
  let answer;
  const h = harness({
    resolve: (coords) =>
      new Promise((resolve) => {
        answer = () => resolve(coords.map(() => ({ ellipsoid: 7 })));
      }),
  });
  h.rendering.ensureCityPoints('sf', STATIONS);
  const first = answer;
  h.rendering.removeCityPoints('sf');
  // Gone and back before the first answer: the new stations are not its.
  h.rendering.ensureCityPoints('sf', STATIONS);
  first();
  await settle();
  assert.equal(
    h.upserts.length,
    2,
    'the old answer moves none of the new dots',
  );
  answer();
  await settle();
  assert.equal(h.upserts.length, 3, 'their own answer moves them');
});

test('a terrain failure or a missing height leaves the dots where they are', async () => {
  const failing = harness({
    resolve: () => Promise.reject(new Error('offline')),
  });
  failing.rendering.ensureCityPoints('sf', STATIONS);
  await settle();
  assert.equal(failing.upserts.length, 1);
  const partial = harness({
    resolve: () => [{ ellipsoid: NaN }, { ellipsoid: 3 }],
  });
  partial.rendering.ensureCityPoints('sf', STATIONS);
  await settle();
  assert.deepEqual(
    partial.upserts[1].map((item) => item.id),
    ['sf:2'],
  );
});

test('without a terrain service the stations sit 2 m above the ellipsoid and nothing is sampled', () => {
  const state = {
    _stationRenderMap: new Map(),
    _cityRuntime: new Map(),
    _selectedKey: null,
    _stationSet: { upsert: () => {} },
  };
  const parts = {};
  const context = {
    state,
    services: { render: { governorRequestRender: () => {} } },
    parts,
    source: {},
  };
  parts.model = createModel(context);
  const rendering = createRendering(context);
  rendering.ensureCityPoints('sf', STATIONS);
  assert.deepEqual(
    state._stationRenderMap.get('sf:1').position,
    fromDegrees(-122.41, 37.78, POINT_HEIGHT_OFFSET_M),
  );
});

test('a station given the sea-level stand-in is asked again; one on the terrain is not', async () => {
  let source = 'geoid-fallback';
  const h = harness({
    resolve: (coords) => coords.map(() => ({ ellipsoid: 1, source })),
  });
  h.rendering.ensureCityPoints('sf', STATIONS);
  await settle();
  h.rendering.ensureCityPoints('sf', STATIONS);
  await settle();
  assert.equal(h.asked.length, 2, 'the stand-in is asked about again');
  source = 'reearth';
  h.rendering.ensureCityPoints('sf', STATIONS);
  await settle();
  h.rendering.ensureCityPoints('sf', STATIONS);
  await settle();
  assert.equal(h.asked.length, 3, 'on the terrain: asked no more');
});

test('a station already asked about is not asked again before the answer', async () => {
  let answer;
  const h = harness({
    resolve: (coords) =>
      new Promise((resolve) => {
        answer = () =>
          resolve(coords.map(() => ({ ellipsoid: 1, source: 'reearth' })));
      }),
  });
  h.rendering.ensureCityPoints('sf', STATIONS);
  h.rendering.ensureCityPoints('sf', STATIONS);
  await settle();
  assert.equal(h.asked.length, 1);
  answer();
  await settle();
  h.rendering.ensureCityPoints('sf', STATIONS);
  await settle();
  assert.equal(h.asked.length, 1);
});

test('a terrain failure leaves the stations to be asked again', async () => {
  let fail = true;
  const h = harness({
    resolve: (coords) =>
      fail
        ? Promise.reject(new Error('offline'))
        : coords.map(() => ({ ellipsoid: 4, source: 'reearth' })),
  });
  h.rendering.ensureCityPoints('sf', STATIONS);
  await settle();
  fail = false;
  h.rendering.ensureCityPoints('sf', STATIONS);
  await settle();
  assert.equal(h.asked.length, 2);
  assert.deepEqual(
    h.state._stationRenderMap.get('sf:1').position,
    fromDegrees(-122.41, 37.78, 4 + POINT_HEIGHT_OFFSET_M),
  );
});

test("a city's status refresh lifts stations the terrain failed for when it came in", async () => {
  let fail = true;
  const h = harness({
    resolve: (coords) =>
      fail
        ? Promise.reject(new Error('offline'))
        : coords.map(() => ({ ellipsoid: 9, source: 'reearth' })),
  });
  h.rendering.ensureCityPoints('sf', STATIONS);
  await settle();
  fail = false;
  h.rendering.applyStatusToPoints('sf', new Map());
  await settle();
  assert.equal(h.asked.length, 2);
  assert.deepEqual(
    h.state._stationRenderMap.get('sf:2').position,
    fromDegrees(-122.42, 37.79, 9 + POINT_HEIGHT_OFFSET_M),
  );
  h.rendering.applyStatusToPoints('sf', new Map());
  await settle();
  assert.equal(h.asked.length, 2, 'on the terrain: asked no more');
});
