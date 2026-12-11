// src/ui/viewImagery.test.mjs — Context's Recent Imagery row: which views
// it reads, one catalog read per quantized view, its cache and its aborts.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VIEW_IMAGERY_CACHE_MS,
  VIEW_IMAGERY_CACHE_SIZE,
  createViewImagery,
  imageryQueryBox,
  viewImageryBox,
} from './viewImagery.js';
import { createRecentImageryLayer } from '../layers/recentImagery/index.js';
import { searchHls } from '../layers/recentImagery/catalog.js';
import {
  fakeRenderer,
  fakeThumbnails,
  response,
} from '../layers/recentImagery/testDoubles.mjs';
import { tenMetreAllowed, validateBox } from '../layers/recentImagery/model.js';

// Austin at metro framing: about 40 km across.
const AUSTIN = { west: -97.95, south: 30.1, east: -97.55, north: 30.45 };
const METRO = { band: 4, globe: false, city: true };
const view = (rect = AUSTIN, extra = {}) => ({
  center: {
    lat: (rect.south + rect.north) / 2,
    lon: (rect.west + rect.east) / 2,
  },
  rect,
  groundFootprint: true,
  ...extra,
});
const shift = (rect, dLon, dLat = 0) => ({
  west: rect.west + dLon,
  east: rect.east + dLon,
  south: rect.south + dLat,
  north: rect.north + dLat,
});
const CLEAR = { day: '2026-12-01', resolutionM: 30 };
const turn = () => new Promise((resolve) => setImmediate(resolve));

/** A controller over a search the test answers by hand. */
function fixture({ honourAbort = true, rank = (answer) => answer } = {}) {
  const ranked = [];
  const searches = [];
  const published = [];
  const time = { now: 0 };
  const imagery = createViewImagery({
    clock: () => time.now,
    search: (box, { signal }) =>
      new Promise((resolve, reject) => {
        const entry = { box, signal, resolve, reject };
        if (honourAbort)
          signal.addEventListener('abort', () => reject(signal.reason));
        searches.push(entry);
      }),
    rank(answer, view) {
      ranked.push(view);
      return rank(answer, view);
    },
    publish: (offer) => published.push(offer),
  });
  const input = (changes = {}) => ({
    shown: true,
    layerOn: false,
    moving: false,
    view: view(),
    tier: METRO,
    clearWindow: '2026-12-03 s2+hls',
    ...changes,
  });
  const last = () => published.at(-1) ?? null;
  return { ranked, imagery, searches, published, input, last, time };
}

test('the row reads only regional and closer views whose box the layer accepts', () => {
  assert.deepEqual(viewImageryBox(view(), METRO), AUSTIN);
  for (const band of [3, 5, 6])
    assert.ok(viewImageryBox(view(), { band, globe: false }), `band ${band}`);
  // Globe, continental and country framing: no row.
  for (const band of [0, 1, 2])
    assert.equal(viewImageryBox(view(), { band, globe: band === 0 }), null);
  assert.equal(viewImageryBox(view(), { band: 4, globe: true }), null);
  assert.equal(viewImageryBox(view(), null), null);
  // A box over the layer's 1,000 km limit, or a view of the sky.
  const wide = { west: -104, south: 27, east: -92, north: 34 };
  assert.equal(viewImageryBox(view(wide), METRO), null);
  assert.equal(
    viewImageryBox(view(AUSTIN, { groundFootprint: false }), METRO),
    null,
  );
  assert.equal(viewImageryBox(null, METRO), null);
});

test('the query box holds the view, stays inside the limit and is shared by a small pan', () => {
  const query = imageryQueryBox(AUSTIN);
  assert.ok(validateBox(query).ok);
  assert.ok(query.west <= AUSTIN.west && query.east >= AUSTIN.east);
  assert.ok(query.south <= AUSTIN.south && query.north >= AUSTIN.north);
  assert.deepEqual(imageryQueryBox(shift(AUSTIN, 0.004, -0.003)), query);
  assert.notDeepEqual(imageryQueryBox(shift(AUSTIN, 0.5)), query);
  // A dateline view keeps its short arc.
  const fiji = imageryQueryBox({
    west: 179.8,
    south: -18,
    east: -179.7,
    north: -17.6,
  });
  assert.ok(fiji.west > fiji.east && validateBox(fiji).ok);
});

test('a view within the 10 m limit is asked about with a box within it too', () => {
  // About 190 km across: the 1/8° grid would snap it to about 208 km.
  const near = { west: 0.06, south: 0.06, east: 1.768, north: 1.768 };
  assert.ok(tenMetreAllowed(near));
  const query = imageryQueryBox(near);
  assert.ok(tenMetreAllowed(query), 'the query box stays within 10 m');
  assert.ok(query.west <= near.west && query.east >= near.east);
  assert.ok(query.south <= near.south && query.north >= near.north);
  // A view past the 10 m limit keeps the coarse grid.
  const wide = imageryQueryBox({
    west: 0.06,
    south: 0.06,
    east: 2.9,
    north: 2.9,
  });
  assert.equal(wide.east - wide.west, 3, 'snapped to the 1/4° grid');
});

test('a clear day for the view shows the row; none shows nothing', async () => {
  const f = fixture();
  f.imagery.update(f.input());
  assert.equal(f.searches.length, 1);
  assert.equal(f.last(), null, 'nothing while unknown');
  f.searches[0].resolve(CLEAR);
  await turn();
  assert.deepEqual(f.last(), CLEAR);
  // Another view with no clear day.
  f.imagery.update(f.input({ view: view(shift(AUSTIN, 3)) }));
  assert.equal(f.last(), null);
  f.searches[1].resolve(null);
  await turn();
  assert.equal(f.last(), null);
});

test('no read while Context is closed, the layer is on, or the view is out of band', async () => {
  const f = fixture();
  f.imagery.update(f.input({ shown: false }));
  f.imagery.update(f.input({ layerOn: true }));
  f.imagery.update(f.input({ tier: { band: 1, globe: false } }));
  f.imagery.update(f.input({ tier: { band: 0, globe: true } }));
  assert.equal(f.searches.length, 0);
  assert.equal(f.last(), null);
});

test('one read per quantized view, on settle only, and the cache answers a return', async () => {
  const f = fixture();
  f.imagery.update(f.input({ moving: true }));
  assert.equal(f.searches.length, 0, 'a moving camera is not read');
  f.imagery.update(f.input());
  f.imagery.update(f.input());
  f.imagery.update(f.input({ view: view(shift(AUSTIN, 0.004)) }));
  assert.equal(f.searches.length, 1, 'the same quantized view reads once');
  f.searches[0].resolve(CLEAR);
  await turn();
  assert.equal(f.last()?.day, CLEAR.day);
  assert.deepEqual(
    f.ranked.at(-1),
    shift(AUSTIN, 0.004),
    'the exact view is ranked',
  );
  f.imagery.update(f.input({ view: view(shift(AUSTIN, 2)) }));
  assert.equal(f.searches.length, 2);
  f.searches[1].resolve(null);
  await turn();
  f.imagery.update(f.input());
  assert.equal(f.searches.length, 2, 'a cached view is not read again');
  assert.equal(f.last()?.day, CLEAR.day);
  f.imagery.update(f.input({ view: view(shift(AUSTIN, 2)) }));
  assert.equal(f.searches.length, 2);
  assert.equal(f.last(), null, 'no clear day is cached too');
});

test('a view change, Context closing or the layer turning on aborts the read in flight', async () => {
  const f = fixture();
  f.imagery.update(f.input());
  const first = f.searches[0];
  f.imagery.update(f.input({ view: view(shift(AUSTIN, 1)), moving: true }));
  assert.equal(first.signal.aborted, true, 'the view moved on');
  f.imagery.update(f.input({ view: view(shift(AUSTIN, 1)) }));
  const second = f.searches[1];
  f.imagery.update(f.input({ view: view(shift(AUSTIN, 1)), shown: false }));
  assert.equal(second.signal.aborted, true, 'Context closed');
  f.imagery.update(f.input({ view: view(shift(AUSTIN, 1)) }));
  const third = f.searches[2];
  f.imagery.update(f.input({ view: view(shift(AUSTIN, 1)), layerOn: true }));
  assert.equal(third.signal.aborted, true, 'the layer is on');
  // An aborted read is not cached: the view is read again.
  f.imagery.update(f.input({ view: view(shift(AUSTIN, 1)) }));
  assert.equal(f.searches.length, 4);
});

test('the row hides when the layer turns on and while Context is closed', async () => {
  const f = fixture();
  f.imagery.update(f.input());
  f.searches[0].resolve(CLEAR);
  await turn();
  assert.ok(f.last());
  f.imagery.update(f.input({ layerOn: true }));
  assert.equal(f.last(), null);
  f.imagery.update(f.input());
  assert.ok(f.last(), 'back from the cache once the layer is off');
  f.imagery.update(f.input({ shown: false }));
  assert.equal(f.last(), null);
  assert.equal(f.searches.length, 1);
});

test('a failed read shows nothing, is not cached, and is not retried until the view changes', async () => {
  const f = fixture();
  f.imagery.update(f.input());
  f.searches[0].reject(new Error('HTTP 503 from CMR'));
  await turn();
  assert.equal(f.last(), null);
  f.imagery.update(f.input());
  assert.equal(f.searches.length, 1, 'the failed view is not retried at once');
  f.imagery.update(f.input({ view: view(shift(AUSTIN, 1)) }));
  f.imagery.update(f.input());
  assert.equal(f.searches.length, 3, 'read again after the view came back');
});

test('the cache is bounded: the oldest view is read again', async () => {
  const f = fixture();
  for (let i = 0; i <= VIEW_IMAGERY_CACHE_SIZE; i += 1) {
    f.imagery.update(f.input({ view: view(shift(AUSTIN, i)) }));
    f.searches.at(-1).resolve(null);
    await turn();
  }
  const reads = f.searches.length;
  f.imagery.update(f.input({ view: view(shift(AUSTIN, 1)) }));
  assert.equal(f.searches.length, reads, 'a recent view is cached');
  f.imagery.update(f.input({ view: view(AUSTIN) }));
  assert.equal(f.searches.length, reads + 1, 'the oldest was dropped');
});

test('stop aborts the read', () => {
  const f = fixture();
  f.imagery.update(f.input());
  f.imagery.stop();
  assert.equal(f.searches[0].signal.aborted, true);
});

test('an answer is kept for half an hour, then the view is read again', async () => {
  const f = fixture();
  f.imagery.update(f.input());
  f.searches[0].resolve(null);
  await turn();
  f.time.now = VIEW_IMAGERY_CACHE_MS - 1;
  f.imagery.update(f.input({ view: view(shift(AUSTIN, 1)) }));
  f.imagery.update(f.input());
  assert.equal(f.searches.length, 2, 'still cached');
  f.searches[1].resolve(null);
  await turn();
  f.time.now = VIEW_IMAGERY_CACHE_MS;
  f.imagery.update(f.input());
  assert.equal(f.searches.length, 3, 'read again once old');
  f.searches[2].resolve(CLEAR);
  await turn();
  assert.equal(f.last()?.day, CLEAR.day, 'a new pass shows');
});

function ummItem({ id, begin, cloud, polygon }) {
  return {
    meta: { 'concept-id': id },
    umm: {
      TemporalExtent: {
        RangeDateTime: { BeginningDateTime: begin, EndingDateTime: begin },
      },
      AdditionalAttributes: [
        { Name: 'SPATIAL_COVERAGE', Values: ['100'] },
        { Name: 'CLOUD_COVERAGE', Values: [String(cloud)] },
      ],
      SpatialExtent: {
        HorizontalSpatialDomain: {
          Geometry: {
            GPolygons: [
              {
                Boundary: {
                  Points: polygon.map(([Longitude, Latitude]) => ({
                    Longitude,
                    Latitude,
                  })),
                },
              },
            ],
          },
        },
      },
    },
  };
}
const rect = (w, s, e, n) => [
  [w, s],
  [e, s],
  [e, n],
  [w, n],
];
// Clear S30 scene covering the view (east edge just past the view's east edge).
const CLEAR_SCENE = {
  id: 'G-clear',
  begin: '2026-12-01T17:12:01Z',
  cloud: 4,
  polygon: rect(-98.5, 29.5, -97.548, 31),
};
// Cloudy S30 scene of the same day, east of the view: only the snapped padding reaches it.
const CLOUDY_SCENE = {
  id: 'G-cloudy',
  begin: '2026-12-01T17:12:05Z',
  cloud: 80,
  polygon: rect(-97.545, 29.5, -97.0, 31),
};

function boundsAwareFetch(calls) {
  return async (url) => {
    const [w, s, e, n] = /bounding_box=([^&]+)/
      .exec(url)[1]
      .split(',')
      .map(Number);
    calls.push({ s30: url.includes('C2021957295'), box: [w, s, e, n] });
    if (!url.includes('C2021957295'))
      return response({ json: { hits: 0, items: [] } });
    const items = [CLEAR_SCENE, CLOUDY_SCENE]
      .filter(({ polygon }) => {
        const xs = polygon.map((p) => p[0]);
        const ys = polygon.map((p) => p[1]);
        return (
          Math.min(...xs) <= e &&
          Math.max(...xs) >= w &&
          Math.min(...ys) <= n &&
          Math.max(...ys) >= s
        );
      })
      .map(ummItem);
    return response({ json: { hits: items.length, items } });
  };
}

test('the row ranks the exact view, not the padded query box', async () => {
  const calls = [];
  const fetchImpl = boundsAwareFetch(calls);
  const layer = createRecentImageryLayer({
    catalog: { searchHls: (request) => searchHls({ ...request, fetchImpl }) },
    renderer: fakeRenderer(),
    thumbnails: fakeThumbnails(),
    host: () => ({ collection: {}, kind: 'globe' }),
    now: () => new Date('2026-12-03T12:00:00Z'),
  });
  const query = imageryQueryBox(AUSTIN);
  const direct = layer.clearDayIn(await layer.readClearDays(AUSTIN), AUSTIN);
  const published = [];
  const imagery = createViewImagery({
    search: (box, options) => layer.readClearDays(box, options),
    rank: (answer, view) => layer.clearDayIn(answer, view),
    publish: (offer) => published.push(offer),
  });
  imagery.update({
    shown: true,
    layerOn: false,
    moving: false,
    view: { rect: AUSTIN, groundFootprint: true },
    tier: METRO,
    clearWindow: '2026-12-03 s2+hls',
  });
  await turn();
  assert.deepEqual(calls.at(-1).box, [
    query.west,
    query.south,
    query.east,
    query.north,
  ]);
  const offer = published.at(-1) ?? null;
  assert.equal(
    direct?.day,
    '2026-12-01',
    'control: the exact view has a clear day',
  );
  assert.equal(offer?.day, direct?.day, 'Context should offer the same day');
});

test('a moving camera hides the cached day and a read that lands meanwhile', async () => {
  const f = fixture();
  f.imagery.update(f.input());
  f.searches[0].resolve(CLEAR);
  await turn();
  assert.deepEqual(f.last(), CLEAR);
  f.imagery.update(f.input({ moving: true }));
  assert.equal(f.last(), null);
  f.imagery.update(f.input());
  assert.deepEqual(f.last(), CLEAR);

  const other = view(shift(AUSTIN, 1));
  f.imagery.update(f.input({ view: other }));
  f.imagery.update(f.input({ view: other, moving: true }));
  f.searches[1].resolve(CLEAR);
  await turn();
  assert.equal(f.last(), null);
  f.imagery.update(f.input({ view: other }));
  assert.deepEqual(f.last(), CLEAR);
  assert.equal(f.searches.length, 2);
});

test('near the size limit a finer grid still shares reads', async () => {
  const f = fixture();
  const base = { west: 0.1, south: 0.01, east: 0.5, north: 8.99 };
  const query = imageryQueryBox(base);
  assert.ok(validateBox(query).ok);
  assert.ok(query.west <= base.west && query.east >= base.east);
  assert.ok(query.south <= base.south && query.north >= base.north);
  assert.notDeepEqual(query, base);
  for (let i = 0; i < 5; i++) {
    f.imagery.update(
      f.input({
        view: view(shift(base, i * 0.001)),
        tier: { band: 3, globe: false },
      }),
    );
    f.searches.at(-1).resolve(null);
    await turn();
  }
  assert.ok(f.searches.length < 5);
});

test('a new catalog window retires the previous read and cached day', async () => {
  const f = fixture();
  f.imagery.update(f.input());
  f.searches[0].resolve(CLEAR);
  await turn();
  assert.deepEqual(f.last(), CLEAR);
  f.imagery.update(f.input({ clearWindow: '2026-06-15 s2+hls' }));
  assert.equal(f.searches.length, 2);
  assert.equal(f.last(), null);
  f.imagery.update(f.input({ clearWindow: '2026-06-16 s2+hls' }));
  assert.ok(f.searches[1].signal.aborted);
});

test('a read that answers after its abort is neither shown nor cached', async () => {
  const f = fixture({ honourAbort: false });
  f.imagery.update(f.input());
  f.imagery.update(f.input({ view: view(shift(AUSTIN, 1)) }));
  assert.ok(f.searches[0].signal.aborted);
  f.searches[0].resolve(CLEAR);
  await turn();
  assert.equal(f.last(), null);
  f.imagery.update(f.input());
  assert.equal(f.searches.length, 3);
});

test('an answer that cannot tell is dropped and not read again until the view changes', async () => {
  const f = fixture({
    rank(answer) {
      if (answer.errors?.length) throw new Error('Imagery catalog unavailable');
      return answer;
    },
  });
  f.imagery.update(f.input());
  f.searches[0].resolve({ errors: ['unavailable'] });
  await turn();
  assert.equal(f.last(), null);
  f.imagery.update(f.input());
  assert.equal(f.searches.length, 1);
  assert.equal(f.ranked.length, 1);
  f.imagery.update(f.input({ view: view(shift(AUSTIN, 1)) }));
  f.imagery.update(f.input());
  assert.equal(f.searches.length, 3);
});
