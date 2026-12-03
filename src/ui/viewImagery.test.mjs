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
import { validateBox } from '../layers/recentImagery/model.js';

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
const CLEAR = { day: '2026-12-01', product: 'S30', resolutionM: 30 };
const turn = () => new Promise((resolve) => setImmediate(resolve));

/** A controller over a search the test answers by hand. */
function fixture() {
  const searches = [];
  const published = [];
  const time = { now: 0 };
  const imagery = createViewImagery({
    clock: () => time.now,
    search: (box, { signal }) =>
      new Promise((resolve, reject) => {
        const entry = { box, signal, resolve, reject };
        signal.addEventListener('abort', () => reject(signal.reason));
        searches.push(entry);
      }),
    publish: (offer) => published.push(offer),
  });
  const input = (changes = {}) => ({
    shown: true,
    layerOn: false,
    moving: false,
    view: view(),
    tier: METRO,
    ...changes,
  });
  const last = () => published.at(-1) ?? null;
  return { imagery, searches, published, input, last, time };
}

test('the row reads only city-to-region views whose box the layer accepts', () => {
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

test('a clear day for the view shows the row; none shows nothing', async () => {
  const f = fixture();
  f.imagery.update(f.input());
  assert.equal(f.searches.length, 1);
  assert.equal(f.last(), null, 'nothing while unknown');
  f.searches[0].resolve(CLEAR);
  await turn();
  assert.deepEqual(f.last(), {
    ...CLEAR,
    key: f.last().key,
    box: AUSTIN,
  });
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
  assert.deepEqual(f.last().box, shift(AUSTIN, 0.004), 'the tap gets the view');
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
  first.resolve(CLEAR);
  await turn();
  assert.equal(f.last(), null, 'an aborted read shows nothing');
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

test('stop aborts the read and publishes nothing more', async () => {
  const f = fixture();
  f.imagery.update(f.input());
  f.imagery.stop();
  assert.equal(f.searches[0].signal.aborted, true);
  f.imagery.update(f.input({ view: view(shift(AUSTIN, 1)) }));
  assert.equal(f.searches.length, 1);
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
