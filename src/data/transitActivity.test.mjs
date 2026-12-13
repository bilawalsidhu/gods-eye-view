import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activityLevel,
  convergesOnActivity,
  groupTransitActivity,
  sameActivityArea,
  transitActivityArea,
  validTransitActivity,
} from './transitActivity.js';

const boston = { lat: 42.36, lon: -71.06 };

test('wide activity admits a city at the edge of a view, including across the date line', () => {
  const point = { lat: 0, lon: 178 };
  const center = { lat: 0, lon: -179 };
  const feeds = [{ center, loadRadiusKm: 20 }];
  const bounds = { south: -4, north: 4, west: 174, east: -178 };
  assert.deepEqual(transitActivityArea(point, 1_000_000, { feeds, bounds }), {
    ...center,
    radiusNm: 120,
  });
  assert.equal(transitActivityArea(point, 1_000_000, { feeds }), null);
  assert.equal(
    transitActivityArea(point, 1_000_000, { feeds, bounds, recorded: true }),
    null,
  );
  assert.equal(transitActivityArea(point, 5_000_000, { feeds, bounds }), null);
  assert.equal(transitActivityArea(null, 50_000), null);
  assert.ok(transitActivityArea(boston, 5_000, { recorded: true }));
});

test('only motion toward the measured regional centre can exceed the normal drift allowance', () => {
  const area = { lat: 0, lon: 179.9, radiusNm: 120 };
  const start = { lat: 0, lon: -179.6 };
  const near = { lat: 0, lon: -179.99 };
  assert.ok(convergesOnActivity(area, start, near));
  assert.ok(!convergesOnActivity(area, near, start));
  assert.ok(!convergesOnActivity(area, start, { ...near, lat: 0.4 }));
  assert.ok(!convergesOnActivity(area, start, { ...near, lon: 179.6 }));
  assert.ok(!convergesOnActivity({ ...area, radiusNm: 12 }, start, near));
  assert.ok(!convergesOnActivity(area, { ...start, lon: -178 }, near));
  assert.ok(!convergesOnActivity(area, start, null));
});

test('the reader reuses nearby circles only at the same time and at a comparable scale', () => {
  const a = { ...boston, radiusNm: 120 };
  assert.ok(sameActivityArea(a, { ...a, lon: -71.2 }));
  assert.ok(!sameActivityArea(a, { ...a, lat: 45 }));
  assert.ok(!sameActivityArea(a, { ...a, radiusNm: 12 }));
  assert.ok(!sameActivityArea(a, { ...a, at: 10 }));
  assert.ok(!sameActivityArea({ ...a, at: 10 }, { ...a, at: 11 }));
});

test('dense groups conserve counts under either budget and separate the antimeridian', () => {
  const rows = Array.from({ length: 256 }, (_, i) => [
    40 + (i % 16) * 0.2,
    -70 + Math.floor(i / 16) * 0.1,
    'bus',
    i + 1,
  ]);
  for (const limit of [48, 96]) {
    const groups = groupTransitActivity(rows, activityLevel(40_000), limit);
    assert.ok(groups.length > 1 && groups.length <= limit);
    assert.equal(
      groups.reduce((n, c) => n + c.count, 0),
      32896,
    );
    assert.deepEqual(
      groupTransitActivity(rows, activityLevel(40_000), limit),
      groups,
    );
  }
  const edge = groupTransitActivity(
    [
      [1, 179.99, 'bus', 100],
      [1, -179.99, 'bus', 50],
    ],
    4,
    48,
  );
  assert.equal(edge.length, 2);
  assert.ok(edge.every((c) => Math.abs(c.lon) > 179.9));
  const [weighted] = groupTransitActivity(
    [
      [1, 1, 'bus', 3],
      [1, 2, 'tram', 1],
    ],
    4,
    48,
  );
  assert.deepEqual(weighted, { lat: 1, lon: 1.25, count: 4 });
  assert.ok(activityLevel(1_000_000) < activityLevel(100_000));
});

test('a stale, oversized or mistimed answer never masquerades as live or recorded activity', () => {
  const answer = {
    atMs: 1_700_000_000_000,
    feeds: ['moving'],
    cells: [[1, 2, 'bus', 3]],
  };
  assert.ok(validTransitActivity(answer, undefined, answer.atMs));
  assert.ok(!validTransitActivity(answer, undefined, answer.atMs + 120_000));
  assert.ok(!validTransitActivity(answer, answer.atMs / 1000 - 5, answer.atMs));
  assert.ok(
    validTransitActivity(answer, answer.atMs / 1000, answer.atMs + 120_000),
  );
  for (const cells of [
    Array(257).fill(answer.cells[0]),
    [null],
    [[NaN, 2, 'bus', 1]],
    [[1, 200, 'bus', 1]],
    [[1, 2, 'bus', 0]],
  ]) {
    assert.ok(
      !validTransitActivity({ ...answer, cells }, undefined, answer.atMs),
    );
  }
});

test('an oblique sky fallback or a schedule-only network cannot admit distant activity', () => {
  const feeds = [{ center: boston, loadRadiusKm: 10 }];
  const bounds = { west: -180, east: 180, south: -90, north: 90 };
  assert.equal(
    transitActivityArea({ lat: 10, lon: -154 }, 300000, { feeds, bounds }),
    null,
  );
  const schedule = [
    { ...feeds[0], positions: 'schedule', historyRetention: true },
  ];
  for (const recorded of [false, true])
    assert.equal(
      transitActivityArea(boston, 300000, { feeds: schedule, recorded }),
      null,
    );
  const unavailable = {
    atMs: Date.now(),
    cells: [[42, -71, 'bus', 4]],
    feeds: [],
  };
  assert.equal(validTransitActivity(unavailable, undefined, Date.now()), false);
});

test('aggregate history capability cannot authorize individual vehicle trails', async () => {
  const { transitFeedsWithCatalog, TRANSIT_ENABLED_FEEDS } =
    await import('./transitFeeds.js');
  const before = TRANSIT_ENABLED_FEEDS.find((f) => f.id === 'hsl-helsinki');
  const withRecording = transitFeedsWithCatalog([
    {
      id: before.id,
      activityHistory: true,
      historyRetention: true,
      center: { lat: 0, lon: 0 },
    },
  ]);
  const after = withRecording.find((f) => f.id === before.id);
  assert.deepEqual(after.center, before.center);
  assert.equal(after.historyRetention, before.historyRetention);
  assert.ok(!after.historyRetention);
  assert.ok(!before.activityHistory);
  assert.ok(
    transitActivityArea(before.center, 100000, {
      feeds: [after],
      recorded: true,
    }),
  );
  assert.equal(
    transitActivityArea(before.center, 100000, {
      feeds: [before],
      recorded: true,
    }),
    null,
  );
});
