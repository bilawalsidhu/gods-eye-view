import test from 'node:test';
import assert from 'node:assert/strict';
import { createQueries } from './queries.js';
import { TRANSIT_ENABLED_FEEDS } from '../../data/transitFeeds.js';

test('the empty-coverage note counts regions, not feeds', () => {
  const rio = TRANSIT_ENABLED_FEEDS.filter(
    (feed) => feed.region === 'Rio de Janeiro, RJ',
  );
  assert.equal(rio.length, 2, 'Rio is one region with two feeds');
  const regions = new Set(TRANSIT_ENABLED_FEEDS.map((feed) => feed.region));
  assert.ok(regions.size < TRANSIT_ENABLED_FEEDS.length);

  const stats = createQueries({
    state: {
      _activeFeeds: new Map(),
      _vehicles: new Map(),
      _enabled: true,
      _altitudeGateOpen: true,
    },
    parts: {},
  }).methods.getStats();
  assert.equal(stats.status, 'zoom-in');
  assert.equal(
    stats.coverage,
    `No feed here yet · ${regions.size} regions available`,
  );
});

test('a vehicle record carries the route type the globe draws its model from', () => {
  const vehicle = {
    key: 'k',
    mode: 'rail',
    routeType: 101,
    record: { id: 'v1', lat: 1, lon: 2 },
  };
  const state = {
    _enabled: true,
    _activeFeeds: new Map(),
    _vehicles: new Map([['k', vehicle]]),
  };
  const { methods } = createQueries({ state, parts: {} });
  assert.equal(methods.getAnalystRecords()[0].routeType, 101);
});

test('a vehicle is found where it is drawn, by its key', () => {
  const vehicle = {
    key: 'feed:v1',
    record: { id: 'v1', label: 'Bus 7', lat: 1, lon: 2 },
    sample: { lat: 0.9, lon: 1.9 },
  };
  let shown = true;
  const { methods } = createQueries({
    state: { _vehicles: new Map([['feed:v1', vehicle]]) },
    parts: { rendering: { categoryShown: () => shown } },
  });
  assert.deepEqual(methods.drawnPlaceOf('feed:v1'), { lat: 0.9, lon: 1.9 });
  assert.equal(methods.drawnPlaceOf('Bus 7'), null);
  vehicle.sample = { lat: NaN, lon: NaN };
  assert.deepEqual(methods.drawnPlaceOf('feed:v1'), { lat: 1, lon: 2 });
  shown = false;
  assert.equal(methods.drawnPlaceOf('feed:v1'), null, 'a hidden category');
});
