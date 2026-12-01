// City-core rail (trams, light rail, streetcars, metro) is the Transit
// layer's: every operator feed whose trams the Rail layer used to draw is
// polled here, and its tram and metro routes read as tram or subway, so the
// Tram and Metro chips count them. A feed registered for its trams keeps
// nothing else, and a feed whose trains the Rail layer draws drops them, so
// each train is drawn once. Route ids are those the operators' static
// GTFS gave on 2026-11-10; the live feeds carried the same ids on 2026-12-01
// where those lines were running.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getRegisteredTransitFeed,
  TRANSIT_ENABLED_FEEDS,
  getTransitFeed,
  publicTransitCatalog,
  transitKeepsVehicle,
  transitFeedsInRange,
  transitModeFor,
  transitModeResolved,
} from './transitFeeds.js';

const feed = (id) => getTransitFeed(id);
const mode = (id, routeId) => transitModeFor(feed(id), routeId);

/** Feed id, a point in its city, its tram or metro routes, and a bus route. */
const CITY_RAIL = [
  [
    'tbm-bordeaux',
    [44.84, -0.58],
    { tram: ['59', '60', '61', '62', '163', '164'] },
    '01',
  ],
  ['tam-montpellier', [43.61, 3.88], { tram: ['1', '2', '3', '4', '5'] }, '6'],
  ['metrotransit-msp', [44.98, -93.27], { tram: ['901', '902'] }, '888'],
  [
    'septa-philadelphia',
    [39.95, -75.16],
    {
      tram: ['T1', 'T2', 'T3', 'T4', 'T5', 'G1', 'D1', 'D2'],
      subway: ['M1'],
    },
    'M1_BUS',
  ],
  ['sorta-cincinnati', [39.11, -84.51], { tram: ['100'] }, '78'],
  ['cats-charlotte', [35.22, -80.84], { tram: ['501', '510'] }, '9'],
  ['grt-ion', [43.45, -80.49], { tram: ['301'] }, null],
  ['jp-toyama-tram', [36.7, 137.21], { tram: ['市内軌道線(3002-1)'] }, null],
  ['translink-seq', [-28.0, 153.43], { tram: ['L1-32'] }, '700-4'],
  [
    'king-county-metro',
    [47.62, -122.34],
    { tram: ['100340', '102638'] },
    '100001',
  ],
  ['jp-manyosen', [36.75, 137.02], { tram: ['越ノ潟行(1)'] }, null],
  [
    'mbta',
    [42.36, -71.06],
    {
      tram: ['Green-B', 'Green-E', 'Mattapan'],
      subway: ['Red', 'Orange', 'Blue'],
    },
    '66',
  ],
  ['rtd-denver', [39.74, -104.99], { tram: ['101E', '103W', '107R'] }, '15'],
  [
    'adelaide-metro',
    [-34.93, 138.6],
    { tram: ['GLNELG', 'BTANIC', 'FESTVL'] },
    null,
  ],
];

test('every city-core rail feed is polled by Transit and covers its city', () => {
  for (const [id, [lat, lon]] of CITY_RAIL) {
    assert.ok(feed(id), `${id} is routable`);
    assert.ok(
      publicTransitCatalog().some((entry) => entry.id === id),
      `${id} is offered to the browser`,
    );
    assert.ok(
      transitFeedsInRange(lat, lon).some((entry) => entry.id === id),
      `${id} covers its city`,
    );
  }
});

test('tram and metro routes read as tram or subway, the buses as buses', () => {
  for (const [id, , routes, bus] of CITY_RAIL) {
    for (const [expected, ids] of Object.entries(routes))
      for (const routeId of ids) {
        assert.equal(mode(id, routeId), expected, `${id} ${routeId}`);
        // The tram-only feeds have no other mode to tell it from.
        if (feed(id).defaultMode !== 'tram')
          assert.equal(transitModeResolved(feed(id), routeId), true, routeId);
      }
    if (bus !== null) assert.equal(mode(id, bus), 'bus', `${id} ${bus}`);
  }
  // A tram-only feed draws a tram whatever its route id says.
  for (const id of ['grt-ion', 'jp-manyosen', 'jp-toyama-tram']) {
    assert.equal(feed(id).defaultMode, 'tram', id);
    assert.equal(mode(id, null), 'tram', id);
  }
});

test('the mixed feeds tell their commuter rail apart', () => {
  assert.equal(mode('rtd-denver', 'A'), 'rail');
  assert.equal(mode('rtd-denver', '113G'), 'rail');
  assert.equal(mode('rtd-denver', '117N'), 'rail');
  assert.equal(mode('rtd-denver', null), 'bus', 'no route: the default');
  assert.equal(transitModeResolved(feed('rtd-denver'), null), false);
  assert.equal(mode('mbta', 'CR-Worcester'), 'rail');
  assert.equal(mode('adelaide-metro', 'SEAFRD'), 'rail');
  // Northstar ended on 2026-01-04; its route id is a bus now.
  assert.equal(mode('metrotransit-msp', '888'), 'bus');
});

test('the feeds carried over keep their licence basis and credit', () => {
  for (const id of [
    'septa-philadelphia',
    'king-county-metro',
    'sorta-cincinnati',
    'cats-charlotte',
    'grt-ion',
    'jp-manyosen',
    'jp-toyama-tram',
  ]) {
    const entry = getRegisteredTransitFeed(id);
    assert.equal(entry.defaultEnabled, true, id);
    assert.match(entry.licenseUrl, /^https:\/\//, id);
    assert.ok(entry.attribution, id);
    assert.equal(typeof entry.terms.quote, 'string', id);
    assert.ok(entry.terms.note, `${id} records its basis`);
    assert.doesNotMatch(entry.terms.note, /@/, id);
  }
  assert.ok(
    getRegisteredTransitFeed('cats-charlotte').terms.note.startsWith(
      'Publishes no terms; used without a published licence (project owner decision, 2026-11-10).',
    ),
  );
  assert.equal(
    getRegisteredTransitFeed('king-county-metro').attribution,
    'Transit scheduling, geographic, and real-time data provided by permission of King County',
  );
  for (const id of ['jp-manyosen', 'jp-toyama-tram']) {
    assert.equal(getRegisteredTransitFeed(id).license, 'CC0 1.0', id);
    assert.equal(getRegisteredTransitFeed(id).refreshMs, 30_000, id);
  }
  // Each Japanese tram feed is polled around its own city only.
  for (const [lat, lon] of [
    [35.68, 139.77],
    [35.17, 136.88],
  ])
    for (const id of ['jp-manyosen', 'jp-toyama-tram'])
      assert.ok(
        !transitFeedsInRange(lat, lon).some((entry) => entry.id === id),
        id,
      );
});

const keeps = (id, routeId) => transitKeepsVehicle(feed(id), routeId);

test('a feed registered for its trams keeps only them, never its buses', () => {
  for (const [id, trams, buses] of [
    [
      'septa-philadelphia',
      ['T1', 'T5', 'G1', 'D1', 'D2', 'M1'],
      ['M1_BUS', '47', null],
    ],
    ['king-county-metro', ['100340', '102638'], ['100001', null]],
    ['sorta-cincinnati', ['100'], ['78', null]],
    ['cats-charlotte', ['501', '510'], ['9', null]],
  ]) {
    for (const routeId of trams)
      assert.ok(keeps(id, routeId), `${id} ${routeId}`);
    for (const routeId of buses)
      assert.equal(keeps(id, routeId), false, `${id} ${routeId}`);
    assert.doesNotMatch(feed(id).name, /bus/i, `${id} is not named for buses`);
  }
});

test('trains the Rail layer draws are dropped here, so each is drawn once', () => {
  for (const [id, train, kept] of [
    ['mbta', 'CR-Worcester', ['Red', 'Green-E', 'Mattapan', '66', 'Boat-F1']],
    ['rtd-denver', 'A', ['101E', '15', null]],
    ['rtd-denver', '113G', ['107R']],
    ['adelaide-metro', 'SEAFRD', ['GLNELG', null]],
    ['translink-seq', 'BRCA-5', ['L1-32', 'F1-4055', '600']],
    ['hsl-helsinki', '3001I', ['1007', '31M1', '1019']],
    ['capmetro-austin', '550', ['801', null]],
    ['entur-norway', 'VYG:Line:R10', ['TRO:Line:1_310']],
    ['entur-norway', 'SJN:Line:21', []],
  ]) {
    assert.equal(mode(id, train), 'rail', `${id} ${train} is a train`);
    assert.equal(keeps(id, train), false, `${id} ${train}`);
    for (const routeId of kept)
      assert.ok(keeps(id, routeId), `${id} ${routeId}`);
  }
  // Entur trains of operators the Rail layer does not poll stay here.
  assert.equal(mode('entur-norway', 'GJB:Line:R30'), 'rail');
  assert.ok(keeps('entur-norway', 'GJB:Line:R30'));
});

test('some Transit feeds still keep trains, so the Rail chip still counts', () => {
  const keepsTrains = TRANSIT_ENABLED_FEEDS.filter(
    (entry) =>
      typeof entry.keepVehicle !== 'function' ||
      entry.keepVehicle('rail', null) ||
      entry.id === 'entur-norway',
  ).map((entry) => entry.id);
  assert.ok(keepsTrains.includes('pid-praha'), 'Prague S and R trains');
  assert.equal(mode('pid-praha', 'L1004'), 'rail');
  assert.ok(keeps('pid-praha', 'L1004'));
});
