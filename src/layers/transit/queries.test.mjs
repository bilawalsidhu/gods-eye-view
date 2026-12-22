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
    parts: { viewport: { pollableFeeds: () => TRANSIT_ENABLED_FEEDS } },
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
