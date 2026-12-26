// Vehicles a server placed from their timetable (`positionSource:
// 'schedule'`) and feeds a server's catalog adds: what the shared Transit
// data says about them. The built-in proxy serves neither.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CATALOG_MAX_ADDED_FEEDS,
  TRANSIT_ENABLED_FEEDS,
  TRANSIT_FEED_REGISTRY,
  TRANSIT_POSITION_SOURCES,
  getTransitFeed,
  isDrawnTransitPositionSource,
  publicTransitCatalog,
  transitFeedFromCatalog,
  transitFeedsInRange,
  transitFeedsWithCatalog,
  transitModeFor,
} from './transitFeeds.js';
import * as transitSource from './transitProxy.js';
import {
  TIMETABLE_POSITION_ALPHA,
  isTimetablePosition,
  reportAgeText,
} from './transitPolicy.js';
import { TIMETABLE_RING, transitIcon } from './transitIcons.js';
import { buildTransitSelectionCopy } from '../layers/transit/policy.js';

const ENTRY = Object.freeze({
  id: 'server-sydney',
  name: 'Sydney Light Rail',
  operator: 'An operator',
  region: 'Sydney, NSW',
  center: { lat: -33.8688, lon: 151.2093 },
  loadRadiusKm: 40,
  license: 'CC BY 4.0',
  licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  attribution: 'An operator',
  historyRetention: false,
});

test('the transit source module names the position sources, a timetable placement among them', () => {
  assert.deepEqual([...TRANSIT_POSITION_SOURCES], ['gps', 'schedule']);
  assert.equal(
    transitSource.TRANSIT_POSITION_SOURCES,
    TRANSIT_POSITION_SOURCES,
  );
  assert.ok(Object.isFrozen(TRANSIT_POSITION_SOURCES));
  for (const positionSource of ['gps', 'schedule', undefined, null])
    assert.equal(
      isDrawnTransitPositionSource({ positionSource }),
      true,
      String(positionSource),
    );
  assert.equal(isDrawnTransitPositionSource({}), true);
  assert.equal(
    isDrawnTransitPositionSource({ positionSource: 'event' }),
    false,
  );
  assert.equal(isTimetablePosition({ positionSource: 'schedule' }), true);
  assert.equal(isTimetablePosition({ positionSource: 'gps' }), false);
  assert.equal(isTimetablePosition(null), false);
});

test('the built-in proxy catalog leaves the feeds polled exactly as registered', () => {
  const feeds = transitFeedsWithCatalog(publicTransitCatalog());
  assert.deepEqual(feeds, TRANSIT_ENABLED_FEEDS);
  feeds.forEach((feed, i) => assert.equal(feed, TRANSIT_ENABLED_FEEDS[i]));
  assert.deepEqual(transitFeedsWithCatalog(null), TRANSIT_ENABLED_FEEDS);
  assert.deepEqual(transitFeedsWithCatalog([]), TRANSIT_ENABLED_FEEDS);
});

test('a catalog feed this build does not register is added with its name, region, credit and centre', () => {
  const feeds = transitFeedsWithCatalog([
    ...publicTransitCatalog(),
    { ...ENTRY, defaultMode: 'tram', sourceUrl: 'https://example.org/data' },
  ]);
  assert.equal(feeds.length, TRANSIT_ENABLED_FEEDS.length + 1);
  const feed = feeds.at(-1);
  assert.equal(feed.id, ENTRY.id);
  assert.equal(feed.name, 'Sydney Light Rail');
  assert.equal(feed.region, 'Sydney, NSW');
  assert.deepEqual({ ...feed.center }, ENTRY.center);
  assert.equal(feed.license, 'CC BY 4.0');
  assert.equal(feed.licenseUrl, ENTRY.licenseUrl);
  assert.equal(feed.attribution, 'An operator');
  assert.equal(feed.sourceUrl, 'https://example.org/data');
  assert.equal(feed.defaultMode, 'tram');
  assert.ok(Object.isFrozen(feed));
  // Not a door to an upstream: the built-in proxy never resolves it.
  assert.equal(getTransitFeed(ENTRY.id), null);
  // The camera finds it where the catalog puts it.
  assert.deepEqual(
    transitFeedsInRange(-33.87, 151.2, 0, feeds).map((f) => f.id),
    [ENTRY.id],
  );
  assert.deepEqual(transitFeedsInRange(-33.87, 151.2), []);
  // A vehicle's route type names its mode; without one, the catalog's default.
  assert.equal(transitModeFor(feed, 'L1', 'v', 3), 'bus');
  assert.equal(transitModeFor(feed, 'L1', 'v'), 'tram');
  assert.equal(
    transitFeedFromCatalog({ ...ENTRY, defaultMode: 'hovercraft' }).defaultMode,
    'unknown',
  );
});

test('a catalog entry never changes a registered feed', () => {
  const mbta = getTransitFeed('mbta');
  const feeds = transitFeedsWithCatalog([
    { ...ENTRY, id: 'mbta', name: 'Not MBTA', center: { lat: 0, lon: 0 } },
  ]);
  assert.equal(
    feeds.find((feed) => feed.id === 'mbta'),
    mbta,
  );
  assert.equal(feeds.length, TRANSIT_ENABLED_FEEDS.length);
  // A registered feed this build leaves off is taken as registered when a
  // server serves it.
  const off = TRANSIT_FEED_REGISTRY.find(
    (feed) => feed.defaultEnabled !== true,
  );
  if (off) {
    const withOff = transitFeedsWithCatalog([{ ...ENTRY, id: off.id }]);
    assert.equal(withOff.at(-1), off);
  }
});

test('a malformed catalog entry is skipped rather than drawn without its credit', () => {
  const bad = [
    null,
    'feed',
    { ...ENTRY, id: 'Not An Id' },
    { ...ENTRY, center: { lat: 91, lon: 0 } },
    { ...ENTRY, center: null },
    { ...ENTRY, loadRadiusKm: 0 },
    { ...ENTRY, loadRadiusKm: 5000 },
    { ...ENTRY, name: '' },
    { ...ENTRY, region: undefined },
    { ...ENTRY, license: 'x'.repeat(201) },
    { ...ENTRY, attribution: 7 },
    { ...ENTRY, licenseUrl: 'javascript:alert(1)' },
    { ...ENTRY, licenseUrl: 'not a url' },
  ];
  for (const entry of bad)
    assert.equal(transitFeedFromCatalog(entry), null, JSON.stringify(entry));
  assert.deepEqual(transitFeedsWithCatalog(bad), TRANSIT_ENABLED_FEEDS);
  // An unsafe source link is dropped; the feed keeps its licence link.
  const feed = transitFeedFromCatalog({
    ...ENTRY,
    sourceUrl: 'javascript:alert(1)',
  });
  assert.equal(feed.sourceUrl, undefined);
  // The first of two entries with one id wins.
  const twice = transitFeedsWithCatalog([ENTRY, { ...ENTRY, name: 'Second' }]);
  assert.equal(twice.at(-1).name, ENTRY.name);
  assert.equal(twice.length, TRANSIT_ENABLED_FEEDS.length + 1);
});

test('a vehicle placed from its timetable says so where the report age goes', () => {
  const t = (text, values) =>
    `T(${text.replace(/\{(\w+)\}/g, (_, key) => values?.[key])})`;
  const now = 1_789_000_000_000;
  const record = {
    id: 'sched:T1',
    lat: 42.36,
    lon: -71.06,
    timestamp: now / 1000 - 30,
    timestampSource: 'vehicle',
    routeId: 'Red',
  };
  assert.equal(
    reportAgeText(record, null, now, now, t),
    'T(Reported 30 s ago)',
  );
  assert.equal(
    reportAgeText({ ...record, positionSource: 'schedule' }, null, now, now, t),
    'T(Timetable position)',
  );
  const feed = getTransitFeed('mbta');
  const live = buildTransitSelectionCopy(feed, record, 'subway', now, now);
  const placed = buildTransitSelectionCopy(
    feed,
    { ...record, positionSource: 'schedule' },
    'subway',
    now,
    now,
  );
  const ageAt = live.details.findIndex((line) => /^Reported/.test(line));
  assert.ok(ageAt > 0);
  assert.equal(placed.details[ageAt], 'Timetable position');
  assert.ok(!placed.details.some((line) => /Reported \d/.test(line)));
});

test('a vehicle placed from its timetable is drawn dimmed in a hollow ring', () => {
  assert.ok(TIMETABLE_POSITION_ALPHA > 0.5 && TIMETABLE_POSITION_ALPHA < 0.7);
  const decode = (uri) =>
    Buffer.from(uri.split(',')[1], 'base64').toString('utf8');
  for (const style of ['normal', 'thermal', 'retro'])
    for (const heading of [true, false]) {
      const plain = transitIcon('tram', undefined, { style, heading });
      const ringed = transitIcon('tram', undefined, {
        style,
        heading,
        timetable: true,
      });
      assert.notEqual(plain, ringed);
      assert.ok(!decode(plain).includes(TIMETABLE_RING));
      // The ring is drawn first, under the glyph, and open (no fill).
      const svg = decode(ringed);
      assert.ok(svg.includes(TIMETABLE_RING));
      assert.ok(svg.indexOf(TIMETABLE_RING) < svg.indexOf('fill="white"'));
      assert.ok(!/<circle[^>]*fill="(?!none)/.test(TIMETABLE_RING));
      // Same raster size: the billboard keeps its size.
      assert.equal(
        svg.match(/width="(\d+)"/)[1],
        decode(plain).match(/width="(\d+)"/)[1],
      );
    }
});

test('a server catalog adds at most CATALOG_MAX_ADDED_FEEDS feeds, in its order', () => {
  assert.equal(CATALOG_MAX_ADDED_FEEDS, 500);
  const many = Array.from({ length: CATALOG_MAX_ADDED_FEEDS + 50 }, (_, i) => ({
    ...ENTRY,
    id: `server-${i}`,
  }));
  const feeds = transitFeedsWithCatalog([...publicTransitCatalog(), ...many]);
  assert.equal(
    feeds.length,
    TRANSIT_ENABLED_FEEDS.length + CATALOG_MAX_ADDED_FEEDS,
  );
  assert.equal(feeds.at(-1).id, `server-${CATALOG_MAX_ADDED_FEEDS - 1}`);
  // The registry's feeds are kept whatever the catalog holds.
  for (const feed of TRANSIT_ENABLED_FEEDS) assert.ok(feeds.includes(feed));
});

test('a complete catalog is the whole list: a registered feed it leaves out is not kept', () => {
  const complete = (catalog) =>
    transitFeedsWithCatalog(catalog, { complete: true });
  const mbta = getTransitFeed('mbta');
  assert.deepEqual(complete([ENTRY, { id: 'mbta', name: 'Not MBTA' }]), [
    mbta,
    transitFeedFromCatalog(ENTRY),
  ]);
  // The registered one is this build's own record, not the catalog's words.
  assert.equal(complete([{ id: 'mbta' }])[0], mbta);
  assert.deepEqual(complete(publicTransitCatalog()), TRANSIT_ENABLED_FEEDS);
  assert.deepEqual(complete([]), []);
  assert.deepEqual(complete(null), []);
  // The limit on added feeds counts only feeds this build does not enable.
  const many = Array.from({ length: CATALOG_MAX_ADDED_FEEDS + 50 }, (_, i) => ({
    ...ENTRY,
    id: `server-${i}`,
  }));
  assert.equal(
    complete([{ id: 'mbta' }, ...many]).length,
    1 + CATALOG_MAX_ADDED_FEEDS,
  );
});
