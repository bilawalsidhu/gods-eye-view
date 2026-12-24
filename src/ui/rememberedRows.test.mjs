import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fromDegreesInto } from '../geo/ellipsoid.js';
import { setDrawnPoint } from '../geo/viewFrame.js';
import { greatCircleKm } from '../geoDistance.js';
import { openViews, poseAt, viewOf } from '../testSupport/cameraPoses.mjs';
import {
  LIST_ROWS,
  rememberedRows,
  viewMeasure,
  viewRememberedRows,
} from './stores/entityCard.js';
import { describeEntity } from '../data/entityContext.js';
import { cableAnalystRecords } from '../layers/submarineCables/records.js';
import {
  CONTEXT_AREA,
  CONTEXT_LINES,
  contextLine,
} from '../data/contextGeometry.js';

/** A layer that has seen `records`. */
const seenModule = (records) => ({ getSeenRecords: () => records });

test('a remembered point drawn in view keeps its reported distance', (t) => {
  const where = viewOf(poseAt(0, 0, 5000));
  setDrawnPoint('flights', (record, _id, out) => {
    if (record.id !== 'in') return false;
    fromDegreesInto(0, 0, 1000, out);
    return true;
  });
  t.after(() => setDrawnPoint('flights', () => false));
  const { inside } = viewRememberedRows(
    seenModule([
      { id: 'out', lat: 0.06, lon: 0 },
      { id: 'in', lat: 0.4, lon: 0 },
    ]),
    'flights',
    where.center,
    [],
    1,
    viewMeasure(where),
  );
  assert.equal(inside.length, 1);
  assert.ok(inside[0].distanceKm > 44);
});

test('remembered points out of view are measured from the centre without four ground corners', () => {
  for (const [view, pose] of Object.entries(openViews(0, 0))) {
    const where = viewOf(pose);
    const records = [
      { id: 'far', lat: -0.4, lon: -0.7 },
      { id: 'near', lat: -0.03, lon: -0.05 },
    ];
    const { inside, outside } = viewRememberedRows(
      seenModule(records),
      'flights',
      where.center,
      [],
      2,
      viewMeasure(where),
    );
    assert.equal(inside.length, 0, view);
    assert.deepEqual(
      outside.map((row) => [row.identity.id, row.distanceKm]),
      [records[1], records[0]].map((record) => [
        record.id,
        greatCircleKm(where.center, record),
      ]),
      view,
    );
  }
});

/** A line record anchored at its first point. */
function line(id, points) {
  const [lon, lat] = points[0];
  const record = { id, name: id, lat, lon };
  Object.defineProperty(record, CONTEXT_LINES, {
    value: [contextLine(points.map(([lon, lat]) => ({ lon, lat })))],
  });
  return record;
}

/** A zone record: its outline as a line and as an area, anchored at `anchor`. */
function zone(id, ring, anchor) {
  const record = { id, name: id, lat: anchor.lat, lon: anchor.lon };
  Object.defineProperty(record, CONTEXT_LINES, {
    value: [contextLine(ring.map(([lon, lat]) => ({ lon, lat })))],
  });
  Object.defineProperty(record, CONTEXT_AREA, {
    value: [[ring.map(([lon, lat]) => [lon, lat])]],
  });
  return record;
}

/** A square ring of half-side `d` degrees around a point. */
const sq = (lon, lat, d) => [
  [lon - d, lat - d],
  [lon + d, lat - d],
  [lon + d, lat + d],
  [lon - d, lat + d],
  [lon - d, lat - d],
];

test('remembered rows leave out the selected item by its key, and keep a neighbour a few metres off', () => {
  // A FIRMS card names its fire by the detection key; the record's id is FIRE-n.
  const records = [
    {
      id: 'FIRE-00001',
      key: 'firms:1:1:1:N',
      name: 'FIRE-00001',
      lat: 1,
      lon: 1,
    },
    {
      id: 'FIRE-00002',
      key: 'firms:1.0001:1:2:N',
      name: 'FIRE-00002',
      lat: 1.00005,
      lon: 1,
    },
    {
      id: 'FIRE-00003',
      key: 'firms:2:2:3:N',
      name: 'FIRE-00003',
      lat: 2,
      lon: 2,
    },
  ];
  const rows = rememberedRows(
    seenModule(records),
    'local-firms',
    { lat: 1, lon: 1 },
    [],
    5,
    'local-firms:firms:1:1:1:N',
  );
  assert.deepEqual(
    rows.map((row) => row.identity.id),
    ['firms:1.0001:1:2:N', 'firms:2:2:3:N'],
    'the subject is gone; the fire 6 m away stays',
  );
  assert.ok(rows[0].distanceKm < 0.01);
});

test('remembered rows skip by a bare or a layer-prefixed id, and fill only what is left', () => {
  const records = [
    { id: 'a', name: 'A', lat: 0, lon: 0 },
    { id: 'b', name: 'B', lat: 0, lon: 0.1 },
    { id: 'c', name: 'C', lat: 0, lon: 0.2 },
  ];
  const ids = (skip, listed = [], limit = 5) =>
    rememberedRows(
      seenModule(records),
      'dams',
      { lat: 0, lon: 0 },
      listed,
      limit,
      skip,
    ).map((row) => row.identity.id);
  assert.deepEqual(ids('a'), ['b', 'c']);
  assert.deepEqual(ids('dams:b'), ['a', 'c']);
  assert.deepEqual(
    ids('', [{ key: 'dams:a' }], 2),
    ['b'],
    'one listed already, one left to fill',
  );
});

test('remembered rows drop records with no id, and label an unnamed site by what it is', () => {
  const rows = rememberedRows(
    seenModule([
      { name: 'No id', lat: 0, lon: 0 },
      { id: 7, lat: 0, lon: 0.1 },
    ]),
    'datacenters',
    { lat: 0, lon: 0 },
    [],
    5,
  );
  assert.deepEqual(
    rows.map((row) => row.identity.id),
    [7],
  );
  assert.ok(rows[0].identity.label, 'a label to show');
  assert.equal(rows[0].identity.label, rows[0].title);
});

test('a remembered cable row opens at the part that earned its distance', () => {
  const record = Object.freeze({
    id: 'cable:demo',
    name: 'Demo cable',
    feature: 'cable',
    lat: 10,
    lon: 0,
    parts: [
      { lat: 0.01, lon: 0 },
      { lat: 5, lon: 0 },
    ],
  });
  const module = seenModule([record]);
  const [row] = rememberedRows(
    module,
    'submarine-cables',
    { lat: 0, lon: 0 },
    [],
    5,
  );
  assert.ok(row.distanceKm < 2, `row distance ${row.distanceKm}`);
  const dm = { layers: new Map(), getLayer: () => null };
  const card = describeEntity(dm, row.identity);
  const km = Math.hypot(card.lat - 0, card.lon - 0) * 111.2;
  assert.ok(
    km < 2,
    `card opens ${km.toFixed(0)} km from the centre while the row says ${row.distanceKm.toFixed(1)} km`,
  );
});

test('Beyond the view keeps the remembered record closest to the view edge', () => {
  const view = {
    center: { lat: 0, lon: 0 },
    eye: { lat: 0, lon: 0 },
    heightM: 200_000,
    groundFootprint: true,
    rect: { west: -2, east: 2, south: -0.5, north: 0.5 },
    corners: null,
  };
  const north = Array.from({ length: 100 }, (_, i) => ({
    id: `n${i}`,
    name: `n${i}`,
    lat: 0.6,
    lon: -0.5 + i * 0.01,
  }));
  const east = { id: 'east', name: 'east', lat: 0, lon: 2.01 };
  for (const order of [
    [...north, east],
    [east, ...north],
  ]) {
    const module = seenModule(order);
    const { inside, outside } = viewRememberedRows(
      module,
      'installations',
      view.center,
      [],
      LIST_ROWS,
      viewMeasure(view),
    );
    assert.equal(inside.length, 0);
    assert.equal(outside[0].identity.id, 'east');
    assert.ok(outside[0].distanceKm < 2);
  }
});

test('exterior line edge distance ranks a line by its nearest approach to the view', () => {
  const where = {
    center: { lat: 0, lon: 0 },
    rect: { west: -1, east: 1, south: -1, north: 1 },
    corners: null,
    heightM: 300_000,
    eye: { lat: 0, lon: 0 },
  };
  const measure = viewMeasure(where, false);
  // Ends about 1 km past the north-east corner.
  const zone = line('zone', [
    [1.45, 0],
    [1.009, 1],
  ]);
  // About 5 km east of the east edge.
  const point = { id: 'point', name: 'point', lat: 0, lon: 1.045 };
  // Whichever is read first.
  for (const order of [
    [zone, point],
    [point, zone],
  ]) {
    const ids = order.map((record) => record.id).join(', ');
    const module = seenModule(order);
    const two = viewRememberedRows(
      module,
      'drone-airspace',
      where.center,
      [],
      2,
      measure,
    );
    assert.equal(two.inside.length, 0, ids);
    assert.equal(
      two.outside[0].identity.id,
      'zone',
      `the line passing 1 km from the corner ranks first (${ids})`,
    );
    const one = viewRememberedRows(
      module,
      'drone-airspace',
      where.center,
      [],
      1,
      measure,
    );
    assert.equal(one.outside[0]?.identity.id, 'zone', ids);
  }
});

test('a remembered zone wholly outside the view rectangle is not counted in view (corners null)', () => {
  const where = {
    center: { lat: 0, lon: 0 },
    rect: { west: -0.5, east: 0.5, south: -0.5, north: 0.5 },
    corners: null,
    heightM: 40_000,
    eye: { lat: 0, lon: 0 },
  };
  const measure = viewMeasure(where, false);
  const far = zone('far', sq(5, 0, 0.05), { lat: 0, lon: 5 });
  const crossing = zone('cross', sq(0.5, 0, 0.1), { lat: 0, lon: 0.5 });
  const module = seenModule([far, crossing]);
  const { inside, outside } = viewRememberedRows(
    module,
    'drone-airspace',
    where.center,
    [],
    10,
    measure,
  );
  assert.ok(outside.some((r) => r.identity.id === 'far'));
  assert.ok(inside.some((r) => r.identity.id === 'cross'));
  assert.ok(
    !inside.some((r) => r.identity.id === 'far'),
    'zone ~550 km east counted In view',
  );
});

test('a remembered zone that crosses a wide, shallow view away from its nearest point is counted in view', () => {
  const where = {
    center: { lat: 0, lon: 0 },
    rect: { west: -5, east: 5, south: -0.5, north: 0.5 },
    corners: null,
    heightM: 200_000,
    eye: { lat: 0, lon: 0 },
  };
  const measure = viewMeasure(where, false);
  const cross = zone(
    'cross',
    [
      [0, 0.6],
      [4, 0.4],
      [4, 0.45],
      [0, 0.65],
      [0, 0.6],
    ],
    { lat: 0.6, lon: 0 },
  );
  const north = zone(
    'north',
    [
      [0, 2],
      [1, 2],
      [1, 2.5],
      [0, 2.5],
      [0, 2],
    ],
    { lat: 2, lon: 0 },
  );
  const { inside, outside } = viewRememberedRows(
    seenModule([cross, north]),
    'drone-airspace',
    where.center,
    [],
    10,
    measure,
  );
  assert.ok(
    inside.some((r) => r.identity.id === 'cross'),
    'crossing zone not in view',
  );
  assert.ok(outside.some((r) => r.identity.id === 'north'));
});

test('a zone crossing a tilted footprint away from its nearest in-rectangle point is in view', () => {
  const where = {
    center: { lat: 0.1, lon: 0 },
    rect: { west: -2, east: 2, south: -0.3, north: 0.5 },
    corners: [
      { lat: 0.5, lon: -2 },
      { lat: -0.3, lon: -0.5 },
      { lat: -0.3, lon: 0.5 },
      { lat: 0.5, lon: 2 },
    ],
    heightM: 100_000,
    eye: { lat: -1, lon: 0 },
  };
  const measure = viewMeasure(where, false);
  assert.ok(measure, 'measure');
  // sanity: A outside the footprint, B inside it
  assert.equal(measure.member({ lat: 0, lon: -1.5 }), false, 'A outside');
  assert.equal(measure.member({ lat: 0.45, lon: -1.8 }), true, 'B inside');
  const sliver = zone(
    'sliver',
    [
      [-1.5, 0],
      [-1.8, 0.45],
      [-1.82, 0.45],
      [-1.52, 0],
      [-1.5, 0],
    ],
    { lat: 0, lon: -1.5 },
  );
  const module = seenModule([sliver]);
  const { inside, outside } = viewRememberedRows(
    module,
    'drone-airspace',
    where.center,
    [],
    10,
    measure,
  );
  assert.equal(outside.length, 0);
  assert.ok(
    inside.some((r) => r.identity.id === 'sliver'),
    'zone crossing the footprint listed beyond the view',
  );
});

test('remembered zones rank by nearest boundary', () => {
  const KM_PER_DEG = 111.195;
  // A: big square from lon 2.7deg (~300 km) to 6.3deg, anchor at 4.5deg (~500 km).
  const a0 = 300 / KM_PER_DEG,
    a1 = 700 / KM_PER_DEG,
    mid = 500 / KM_PER_DEG;
  const A = zone(
    'A',
    [
      [a0, -1.8],
      [a1, -1.8],
      [a1, 1.8],
      [a0, 1.8],
      [a0, -1.8],
    ],
    { lat: 0, lon: mid },
  );
  // B: compact zone at ~400 km.
  const b = 400 / KM_PER_DEG;
  const B = zone(
    'B',
    [
      [b - 0.01, -0.01],
      [b + 0.01, -0.01],
      [b + 0.01, 0.01],
      [b - 0.01, 0.01],
      [b - 0.01, -0.01],
    ],
    { lat: 0, lon: b },
  );
  const module = { getSeenRecords: () => [B, A] };
  const rows = rememberedRows(
    module,
    'drone-airspace',
    { lat: 0, lon: 0 },
    [],
    5,
  );
  assert.equal(
    rows[0].identity.id,
    'A',
    'A edge (~300 km) is nearer than B (~400 km)',
  );
  assert.ok(Math.abs(rows[0].distanceKm - 300) < 5);
});

test('a sky-only low view gives remembered ground sites distinct distances', () => {
  const view = {
    center: { lat: 0, lon: 0 },
    eye: { lat: 0, lon: 0 },
    heightM: 2000,
    groundFootprint: false,
    rect: { west: -180, south: -90, east: 180, north: 90 },
    corners: null,
  };
  const measure = viewMeasure(view);
  assert.equal(measure, null);
  const module = seenModule([
    { id: 'a', lat: 0, lon: 0.045 },
    { id: 'b', lat: 0, lon: 0.18 },
  ]);
  const { inside, outside } = viewRememberedRows(
    module,
    'installations',
    view.center,
    [],
    LIST_ROWS,
    measure,
  );
  assert.deepEqual(inside, []);
  assert.ok(Math.abs(outside[0].distanceKm - 5) < 0.1);
  assert.ok(Math.abs(outside[1].distanceKm - 20) < 0.1);
});

test('a remembered perimeter row opens with its area and containment', () => {
  // A perimeters-shaped module: its analyst records, area and containment
  // included, are the records it has seen (listsSeen).
  const perimeter = {
    id: 'P1',
    name: 'Ridge Fire',
    acres: 12000,
    containedPct: 40,
    lat: 40,
    lon: -120,
  };
  const perimeters = {
    listsSeen: true,
    getAnalystRecords: () => [perimeter],
    getContextRecord: (id) => (id === 'P1' ? perimeter : undefined),
  };
  const manager = {
    layers: new Map([['fire-perimeters', { module: perimeters }]]),
    isEnabled: () => true,
    getAll: () => [{ id: 'fire-perimeters', enabled: true }],
  };
  const [row] = rememberedRows(
    perimeters,
    'fire-perimeters',
    { lat: 30, lon: -100 },
    [],
    5,
  );
  assert.ok(row, 'the remembered row is listed');
  const first = describeEntity(manager, row.identity);
  const later = describeEntity(manager, first.identity);
  for (const [when, card] of [
    ['first render', first],
    ['2 s refresh', later],
  ]) {
    const fact = (field) =>
      card.facts?.find((f) => f.field === field)?.words?.values?.n;
    assert.equal(fact('acres'), 12000, `${when} shows the area`);
    assert.equal(fact('containedPct'), 40, `${when} shows containment`);
  }
});

// Filling Beyond the view for the bundled Submarine Cables set refines
// out-of-view cable lines to the view edge on the main thread.
const CABLES = 'telegeography-submarine-cables';
let cableModule;
function cables() {
  if (cableModule) return cableModule;
  const dir = 'src/data/local_data/telegeography_submarine_cables/';
  const records = cableAnalystRecords({
    _enabled: true,
    _loaded: true,
    _cachedCableJson: JSON.parse(fs.readFileSync(dir + 'cable-geo.json')),
    _cachedLandingJson: JSON.parse(
      fs.readFileSync(dir + 'landing-point-geo.json'),
    ),
  });
  cableModule = { listsSeen: true, getAnalystRecords: () => records };
  return cableModule;
}
const centers = [
  { lat: 43.3, lon: 5.4 },
  { lat: 1.3, lon: 103.8 },
  { lat: 40.7, lon: -74 },
  { lat: -33.9, lon: 151.2 },
  { lat: 50, lon: 10 },
];

function cityView(c) {
  const rect = {
    west: c.lon - 0.15,
    east: c.lon + 0.15,
    south: c.lat - 0.1,
    north: c.lat + 0.1,
  };
  return {
    center: c,
    eye: c,
    heightM: 20_000,
    groundFootprint: true,
    rect,
    corners: [
      { lat: rect.north, lon: rect.west },
      { lat: rect.north, lon: rect.east },
      { lat: rect.south, lon: rect.east },
      { lat: rect.south, lon: rect.west },
    ],
  };
}

test('filling a city view measures cables to the view edge a bounded number of times', () => {
  const module = cables();
  for (const center of centers) {
    const measure = viewMeasure(cityView(center));
    let calls = 0;
    const counted = {
      ...measure,
      edgeKm: (at) => {
        calls++;
        return measure.edgeKm(at);
      },
    };
    const rows = rememberedRows(module, CABLES, center, [], 100, '', counted);
    assert.equal(rows.length, 100, `rows at ${center.lat},${center.lon}`);
    assert.ok(
      calls < 60_000,
      `${calls} view-edge distances at ${center.lat},${center.lon}`,
    );
  }
});
