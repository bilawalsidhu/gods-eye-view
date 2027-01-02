import { test } from 'node:test';
import assert from 'node:assert/strict';
import { poseAt, viewOf } from '../testSupport/cameraPoses.mjs';
import { inLocale } from '../testSupport/inLocale.mjs';
import { baladSite } from '../testSupport/baladInstallation.mjs';
import { normalizeMilitaryInstallations } from './militaryInstallationData.js';
import { getLocale, setLocale, t } from '../i18n/index.js';
import { twoline2satrec } from 'satellite.js';
import { EARTH_RADIUS_KM } from '../geoDistance.js';
import { fromDegrees } from '../geo/ellipsoid.js';
import {
  CONTEXT_AREA,
  CONTEXT_FEATURE,
  CONTEXT_LINES,
  contextLine,
} from './contextGeometry.js';
import { createControls } from '../layers/awareness/controls.js';
import { createControls as createInstallationControls } from '../layers/installations/controls.js';
import { createOrbits } from '../layers/satellites/orbits.js';
import { createSatellitesLayer } from '../layers/satellites/index.js';
import { gnssAreaRecord } from '../layers/gnss/records.js';
import {
  aircraftInsights,
  cardFlightLevelDigits,
  setFlightLevelRule,
  describeEntity,
  findRecord,
  formatFact,
  layerBreakdown,
  layerMatches,
  layerRecords,
  layerRecordsNear,
  listTitle,
  nearbyByKind,
  layerCountsInside,
  nearbyForLayer,
  nearbyEntities,
  recordKey,
  recordMatches,
  recordTitle,
  searchEntities,
  viewSummaryForLayer,
} from './entityContext.js';
import { sayWords } from '../ui/stores/entityCard.js';

/** A data manager over fixed layer records. */
function manager(layers) {
  const map = new Map(
    Object.entries(layers).map(([id, { name, records }]) => [
      id,
      { id, name, enabled: true, module: { getAnalystRecords: () => records } },
    ]),
  );
  return {
    layers: map,
    isEnabled: (id) => map.get(id)?.enabled === true,
    getAll: () => [...map.values()],
  };
}

/** The warnings a flight record's card leads with. */
const warningsOf = (record) =>
  describeEntity(
    manager({
      flights: {
        name: 'Live Flights',
        records: [{ id: 'W', icao24: 'w00001', lat: 1, lon: 1, ...record }],
      },
    }),
    { layerId: 'flights', id: 'w00001' },
  ).warnings;

const flights = Array.from({ length: 2500 }, (_, i) => ({
  id: `FLT${i}`,
  icao24: `a${String(i).padStart(5, '0')}`,
  callsign: `FLT${i}`,
  lat: 34 + i * 0.001,
  lon: -118,
  altitudeM: 10000,
}));
const dams = [
  {
    id: 'Grand Coulee Dam',
    name: 'Grand Coulee Dam',
    lat: 47.957,
    lon: -118.981,
    operator: 'Bureau of Reclamation',
  },
  {
    id: '123456',
    name: null,
    lat: 47.9,
    lon: -118.9,
    operator: 'Some Utility',
  },
];
const dm = manager({
  flights: { name: 'Live Flights', records: flights },
  'local-dams': { name: 'Dams', records: dams },
});

test('uncached layer readers return empty results when a host reader fails', () => {
  const layerId = 'local-dams';
  const data = manager({ [layerId]: { records: [] } });
  const layer = data.layers.get(layerId);
  const center = { lat: 0, lon: 0 };
  const unavailable = () => {
    throw new Error('records unavailable');
  };
  layer.module.getAnalystRecords = unavailable;
  assert.deepEqual(layerRecords(data, layerId), []);
  assert.equal(nearbyForLayer(data, layer, center).count, 0);
  const globe = () =>
    viewSummaryForLayer(data, layer, null, center, { hemisphere: true });
  assert.equal(globe(), null);

  layer.module.getNearbyContextPoints = unavailable;
  assert.equal(nearbyForLayer(data, layer, center), null);
  assert.equal(globe(), null);
});

test('globe search resolves records using the point snapshot as receiver', () => {
  const layerId = 'local-dams';
  const data = manager({ [layerId]: { name: 'Dams', records: [] } });
  const layer = data.layers.get(layerId);
  const point = { id: 'dam-a', lat: 0, lon: 0 };
  const record = { ...point, name: 'Cedar Dam' };
  const snapshot = {
    points: [point],
    records: new Map([[point.id, record]]),
    recordForPoint(hit) {
      return this.records.get(hit.id);
    },
  };
  layer.module.getNearbyContextPoints = () => snapshot;
  const result = viewSummaryForLayer(data, layer, null, point, {
    hemisphere: true,
    query: 'cedar',
  });
  assert.equal(result.count, 1);
  assert.equal(result.items[0].title, 'Cedar Dam');
});

test('a failed selected-row conversion uses ordinary records or propagates a second failure', () => {
  const layerId = 'local-dams';
  const center = { lat: 0, lon: 0 };
  const ordinary = { id: 'ordinary', name: 'Cedar ordinary', ...center };
  const data = manager({ [layerId]: { name: 'Dams', records: [ordinary] } });
  const layer = data.layers.get(layerId);
  const snapshot = {
    points: [{ id: 'optimized', ...center }],
    recordForPoint(point, full = true) {
      assert.equal(this, snapshot);
      if (full) throw new Error('selected row conversion failed');
      return { ...point, name: 'Cedar optimized' };
    },
  };
  layer.module.getNearbyContextPoints = () => snapshot;
  let fallbackAttempts = 0;
  const options = {
    query: 'cedar',
    throwOnReadError: true,
    onSnapshotFallback: () => {
      fallbackAttempts++;
    },
  };
  const reads = [
    () => nearbyForLayer(data, layer, center, options),
    () =>
      viewSummaryForLayer(data, layer, null, center, {
        ...options,
        hemisphere: true,
      }),
  ];
  for (const read of reads) {
    const result = read();
    assert.equal(result.count, 1);
    assert.deepEqual(
      result.items.map(({ title }) => title),
      ['Cedar ordinary'],
    );
  }
  assert.equal(fallbackAttempts, 2);

  const failure = new Error('ordinary records failed');
  layer.module.getAnalystRecords = () => {
    throw failure;
  };
  for (const read of reads) assert.throws(read, (error) => error === failure);
  assert.equal(fallbackAttempts, 4);

  layer.module.getNearbyContextPoints = () => {
    throw new Error('snapshot unavailable');
  };
  const within = () =>
    layerRecordsNear(data, layerId, center, 25, { throwOnReadError: true });
  assert.throws(within, (error) => error === failure);
  layer.module.getAnalystRecords = () => [ordinary];
  assert.deepEqual(within(), [{ record: ordinary, km: 0 }]);
});

test('a click identity finds its record by key, past the first 2000 records', () => {
  const record = findRecord(dm, {
    layerId: 'flights',
    id: 'a02400',
    lat: 0,
    lon: 0,
  });
  assert.equal(record?.callsign, 'FLT2400');
});

test('a transit click finds its vehicle by the layer key and reads its state', () => {
  const buses = manager({
    transit: {
      name: 'Transit',
      records: [
        {
          id: 'M634',
          key: 'capmetro-austin:M634',
          route: '801',
          operator: 'CapMetro',
          status: 'IN_TRANSIT_TO',
          lat: 30.2,
          lon: -97.7,
        },
      ],
    },
  });
  const card = describeEntity(buses, {
    layerId: 'transit',
    id: 'capmetro-austin:M634',
    lat: 30.21,
    lon: -97.71,
  });
  assert.equal(card?.title, 'M634');
  const facts = Object.fromEntries(
    card.facts.map((fact) => [fact.label, fact.value]),
  );
  assert.equal(facts.Operator, 'CapMetro');
  assert.equal(facts.Status, 'Heading to next stop');
  assert.equal(facts.Key, undefined, 'the layer key is not shown');
});

test('transit vehicles with the same fleet label keep distinct Nearby and card keys', () => {
  const records = [
    { id: '42', label: '42', key: 'first:42', lat: 30.2, lon: -97.7 },
    { id: '42', label: '42', key: 'other:42', lat: 30.3, lon: -97.7 },
  ];
  const vehicles = manager({ transit: { name: 'Transit', records } });
  const group = nearbyForLayer(
    vehicles,
    vehicles.layers.get('transit'),
    records[0],
  );
  assert.deepEqual(
    group.items.map(({ key }) => key),
    ['transit:first:42', 'transit:other:42'],
  );
  const first = describeEntity(vehicles, group.items[0].identity);
  assert.equal(first.identity.id, 'first:42');
  const other = records.pop();
  records[0] = other;
  assert.equal(findRecord(vehicles, first.identity), null);
});

test('transit vehicles break down by motion, mode and reported state', () => {
  const at = { lat: 30.2, lon: -97.7 };
  const buses = manager({
    transit: {
      name: 'Transit',
      records: [
        {
          id: '1',
          mode: 'bus',
          motion: 'moving',
          status: 'IN_TRANSIT_TO',
          ...at,
        },
        {
          id: '2',
          mode: 'bus',
          motion: 'stopped',
          status: 'STOPPED_AT',
          ...at,
        },
        { id: '3', mode: 'rail', motion: 'moving', occupancy: 'FULL', ...at },
      ],
    },
  });
  const breakdown = layerBreakdown(buses, 'transit');
  assert.equal(breakdown.total, 3);
  const split = (title) =>
    Object.fromEntries(
      breakdown.splits
        .find((item) => item.title === title)
        .parts.map((part) => [part.label, part.count]),
    );
  assert.deepEqual(split('Motion'), { Moving: 2, Stopped: 1 });
  assert.deepEqual(split('Mode'), { Bus: 2, Rail: 1 });
  assert.deepEqual(split('Last reported'), {
    'Heading to next stop': 1,
    'Stopped at a stop': 1,
  });
  assert.deepEqual(split('Crowding'), { Full: 1 });
});

test('a moving item never borrows a nearby craft when its key is unknown', () => {
  const record = findRecord(dm, {
    layerId: 'flights',
    id: 'zzzzzz',
    label: 'NOPE',
    lat: 34.0004,
    lon: -118.05,
  });
  assert.equal(record, null);
});

test('an unnamed site goes by its operator, not its database number', () => {
  assert.equal(recordTitle(dams[1]), 'Some Utility');
});

test('a card lists facts with units and keeps the title out of them', () => {
  const card = describeEntity(dm, { layerId: 'flights', id: 'a00001' });
  assert.equal(card.title, 'FLT1');
  assert.equal(card.kind, 'aircraft');
  assert.ok(
    card.facts.some(
      (fact) => fact.label === 'Altitude' && fact.value === '32,808 ft',
    ),
  );
  assert.ok(!card.facts.some((fact) => fact.value === 'FLT1'));
});

test("an aircraft's card says it is on the ground; nothing else's does", () => {
  const card = (record) =>
    describeEntity(
      manager({
        flights: {
          name: 'Live Flights',
          records: [{ id: 'G', icao24: 'g00001', lat: 1, lon: 1, ...record }],
        },
      }),
      { layerId: 'flights', id: 'g00001' },
    );
  assert.equal(card({ altitudeM: 0, onGround: true }).onGround, true);
  assert.equal(card({ altitudeM: 900, onGround: false }).onGround, false);
});

test('nearby lists the closest of the same kind and one of each other layer', () => {
  const card = describeEntity(dm, {
    layerId: 'local-dams',
    id: 'Grand Coulee Dam',
  });
  const { same, other } = nearbyEntities(dm, card, { radiusKm: 2000 });
  assert.equal(same[0].title, 'Some Utility');
  assert.equal(other.length, 1);
  assert.equal(other[0].layerId, 'flights');
});

test('a card and its Contacts alias omit their shared subject from Nearby', () => {
  const here = { lat: 30.3, lon: -97.7 };
  const layers = manager({
    flights: {
      name: 'Live Flights',
      records: [{ icao24: 'abc123', callsign: 'UAL1', ...here }],
    },
    'military-awareness': { name: 'Global Context', records: [] },
  });
  const subject = {
    layerId: 'flights',
    id: 'abc123',
    label: 'UAL1',
    position: fromDegrees(here.lon, here.lat, 10000),
  };
  const contacts = layers.layers.get('military-awareness');
  contacts.module = createControls({
    state: { enabled: true, subject },
    services: {},
    parts: {},
  }).methods;
  const card = describeEntity(layers, { layerId: 'flights', id: 'abc123' });
  const options = { excludeKey: card.key };
  const contactsList = () => nearbyForLayer(layers, contacts, here, options);
  assert.deepEqual(nearbyByKind(layers, here, options).other, []);
  assert.deepEqual(nearbyEntities(layers, card).other, []);
  assert.equal(contactsList().count, 0);

  const alias = describeEntity(layers, {
    layerId: 'military-awareness',
    id: 'flights:abc123',
  });
  assert.equal(alias.key, 'military-awareness:flights:abc123');
  assert.deepEqual(nearbyEntities(layers, alias).other, []);
  assert.deepEqual(
    nearbyByKind(layers, here, { excludeKey: alias.key }).flights.items,
    [],
  );
  assert.equal(
    nearbyForLayer(layers, layers.layers.get('flights'), here, {
      excludeKey: alias.key,
    }).count,
    0,
  );

  subject.layerId = 'military';
  assert.equal(
    nearbyByKind(layers, here, options).other[0]?.key,
    'military-awareness:military:abc123',
  );
  assert.equal(
    contactsList().count,
    1,
    'an identical ID in another layer stays visible',
  );
});

test('selected-card nearby rows open a cable at the point used for its distance', () => {
  const layerId = 'telegeography-submarine-cables';
  const here = { lat: 21, lon: -160 };
  const cable = {
    id: 'cable:example',
    name: 'Example Cable',
    feature: 'cable',
    lat: 21,
    lon: -150,
    parts: [here],
  };
  const layers = manager({ [layerId]: { name: 'Cables', records: [cable] } });
  const layer = layers.layers.get(layerId);
  const rows = [
    nearbyEntities(layers, { layerId, ...here }).same[0],
    nearbyForLayer(layers, layer, here).items[0],
    nearbyForLayer(layers, layer, here, { query: 'example' }).items[0],
    nearbyForLayer(layers, layer, here, { radiusKm: 25, beyond: 10 }).items[0],
  ];
  assert.deepEqual(
    rows.map((row) => [
      row.identity.id,
      row.distanceKm,
      row.identity.lat,
      row.identity.lon,
    ]),
    rows.map(() => [cable.id, 0, here.lat, here.lon]),
  );
  for (const row of rows) {
    const { lat, lon } = describeEntity(layers, row.identity);
    assert.deepEqual({ lat, lon }, here);
  }
});

test('Street Level Nearby retains drawn sequences while listing loaded photos beyond the radius', () => {
  const layerId = 'street-level';
  const here = { lat: 0, lon: 0 };
  const photo = { id: 'mapillary:1', lat: 0, lon: 1 };
  const sequence = {
    id: 'near:mapillary:sample',
    lat: 0,
    lon: 0.01,
    providerId: 'mapillary',
    sequenceId: 'drawn',
  };
  const layers = manager({ [layerId]: { records: [photo] } });
  const layer = layers.layers.get(layerId);
  layer.module.getRecordsNear = () => [photo, sequence];

  const group = nearbyForLayer(layers, layer, here, {
    radiusKm: 25,
    beyond: 10,
  });
  assert.equal(group.count, 1);
  assert.deepEqual(
    group.items.map(({ key }) => key),
    ['street-level:near:mapillary:drawn'],
  );
  assert.deepEqual(
    group.beyond.map(({ identity }) => identity.id),
    [photo.id],
  );
});

test('a cable card names its kind once, not again as a fact', () => {
  const layerId = 'telegeography-submarine-cables';
  const landing = {
    id: 'landing:example',
    name: 'Example Beach',
    feature: 'landing point',
    country: 'Example',
    lat: 21,
    lon: -150,
  };
  const card = describeEntity(
    manager({ [layerId]: { name: 'Cables', records: [landing] } }),
    { layerId, id: landing.id },
  );
  assert.equal(card.kind, 'cable landing point');
  assert.deepEqual(
    card.facts.map((fact) => fact.field),
    ['country'],
  );
});

test('a rounded GeoJSON pick stays on its selected part when the card refreshes', () => {
  const layerId = 'local-datacenters';
  const part = { lat: 37.12345648, lon: 179.99999972 };
  const site = {
    id: 'campus',
    name: 'Campus',
    lat: 20,
    lon: 10,
    parts: [part],
  };
  const data = manager({ [layerId]: { records: [site] } });
  const card = describeEntity(data, {
    layerId,
    id: 'campus_2',
    label: site.name,
    lat: 37.123456,
    lon: -180,
  });
  assert.deepEqual({ lat: card.lat, lon: card.lon }, part);
  const refreshed = describeEntity(data, card.identity);
  assert.deepEqual({ lat: refreshed.lat, lon: refreshed.lon }, part);
});

test('search ranks an exact name first and needs two characters', () => {
  assert.deepEqual(searchEntities(dm, 'f'), []);
  const [first] = searchEntities(dm, 'FLT12');
  assert.equal(first.title, 'FLT12');
  assert.equal(searchEntities(dm, 'coulee')[0]?.title, 'Grand Coulee Dam');
});

test('fact formatting follows the field suffix', () => {
  assert.equal(formatFact('speedMps', 100).value, '194 kt');
  // Orbital speeds read in km/s, road and rail in km/h.
  assert.equal(formatFact('speedMps', 7670).value, '7.67 km/s');
  assert.equal(
    formatFact('speedMps', 10, { kind: 'vehicle' }).value,
    '36 km/h',
  );
  // Units follow the field's suffix; feed codes and bare words read as words.
  assert.equal(formatFact('containedPct', 96).value, '96%');
  assert.equal(formatFact('windKt', 30).value, '30 kt');
  assert.equal(formatFact('pressureHpa', 1009).value, '1,009 hPa');
  assert.equal(formatFact('classification', 'TD').value, 'Tropical depression');
  assert.equal(formatFact('telecom', 'data_center').value, 'Data center');
  assert.equal(formatFact('icao24', 'abcdef').value, 'abcdef');
  assert.equal(formatFact('shipType', 70).value, 'Cargo');
  assert.equal(formatFact('shipType', 'Tanker').value, 'Tanker');
  assert.equal(
    formatFact('discoveredTime', Date.UTC(2026, 5, 29)).value,
    '29 Jun 2026',
  );
  assert.equal(
    formatFact('updatedTime', 1_700_000_000_000, { nowMs: 1_700_000_060_000 })
      .age,
    60_000,
  );
  assert.equal(formatFact('altitudeM', 420000).value, '420 km');
  assert.equal(formatFact('confidence', 0.82).value, '82%');
  assert.equal(formatFact('onGround', false), null);
  assert.equal(
    formatFact('lastContactAtMs', 1_700_000_000_000, {
      nowMs: 1_700_000_060_000,
    }).age,
    60_000,
  );
});

test('warnings lead with an emergency, then the squawk code, and stay out of the facts', () => {
  assert.deepEqual(warningsOf({ emergency: true, emergencyKind: 'medical' }), [
    'Emergency: medical',
  ]);
  assert.deepEqual(warningsOf({ squawk: '7600' }), [
    'Radio failure (squawk 7600)',
  ]);
  assert.deepEqual(warningsOf({ squawk: '1200', emergencyKind: 'none' }), []);
  assert.deepEqual(warningsOf({ tsunami: 1 }), ['Tsunami warning issued']);
  const urgent = manager({
    flights: {
      name: 'Live Flights',
      records: [
        {
          id: 'X1',
          icao24: 'x00001',
          callsign: 'X1',
          lat: 1,
          lon: 1,
          emergency: true,
          emergencyKind: 'fuel',
        },
      ],
    },
  });
  const card = describeEntity(urgent, { layerId: 'flights', id: 'x00001' });
  assert.deepEqual(card.warnings, ['Emergency: fuel']);
  assert.ok(!card.facts.some((fact) => /emergency/i.test(fact.label)));
});

test('the view summary counts items inside the view, closest to the middle first', () => {
  const group = viewSummaryForLayer(
    dm,
    dm.layers.get('flights'),
    { west: -119, south: 34, east: -117, north: 34.5 },
    { lat: 34.1, lon: -118 },
    { perLayer: 2 },
  );
  assert.equal(group.layerId, 'flights');
  assert.equal(group.count, 501);
  assert.equal(group.items[0].title, 'FLT100');
});

test('the view summary counts a multipart cable once at its closest visible piece', () => {
  const first = { lat: 0, lon: 0 };
  const closest = { lat: 0, lon: -179 };
  const cable = {
    id: 'cable:test',
    ...first,
    parts: [first, { lat: 0, lon: 175 }, closest],
  };
  const cables = manager({
    'telegeography-submarine-cables': { name: 'Cables', records: [cable] },
  });
  const center = { lat: 0, lon: 179 };
  const rect = { west: 174, east: -178, south: -2, north: 2 };
  const layer = cables.layers.get('telegeography-submarine-cables');

  for (const [view, options] of [
    [null, { hemisphere: true }],
    [rect, {}],
  ]) {
    const group = viewSummaryForLayer(cables, layer, view, center, options);
    assert.ok(group, 'the cable is in view even though its first piece is not');
    assert.equal(group.count, 1);
    assert.equal(group.items.length, 1);
    const { id, lat, lon } = group.items[0].identity;
    assert.equal(id, cable.id);
    assert.deepEqual({ lat, lon }, closest);
  }

  delete cable.lat;
  delete cable.lon;
  const partOnly = viewSummaryForLayer(cables, layer, rect, center);
  assert.equal(partOnly.count, 1, 'a visible part works without a main point');
});

test('Omnibar area counts use the closest qualifying cable part and count the cable once', () => {
  const layerId = 'telegeography-submarine-cables';
  const part = { lat: 0, lon: -179.9 };
  const cable = {
    id: 'example',
    lat: 0,
    lon: 0,
    parts: [{ lat: 0, lon: 178 }, part],
  };
  const data = manager({ [layerId]: { records: [cable] } });
  const center = { lat: 0, lon: 179.9 };
  for (const area of [
    { rect: { west: 177, east: -179, south: -1, north: 1 } },
    { radiusKm: 30 },
  ]) {
    const { count, items } = layerMatches(data, layerId, { center, ...area });
    assert.equal(count, 1);
    assert.equal(items.length, 1);
    const picked = describeEntity(data, items[0].identity);
    assert.deepEqual({ lat: picked.lat, lon: picked.lon }, part);
  }
  assert.equal(layerMatches(data, layerId, { center, radiusKm: 5 }).count, 0);
});

test('the globe view counts only the cap a camera at its height can see', () => {
  // From 10,000 km up the horizon is acos(6371/16371), about 67 degrees
  // from the centre: 60 degrees away is in view, 80 is over the horizon.
  const places = manager({
    'local-datacenters': {
      name: 'Data centers',
      records: [
        { id: 'near', name: 'Near', lat: 0, lon: 60 },
        { id: 'far', name: 'Far', lat: 0, lon: 80 },
      ],
    },
  });
  const center = { lat: 0, lon: 0 };
  const layer = places.layers.get('local-datacenters');
  const group = viewSummaryForLayer(places, layer, null, center, {
    hemisphere: true,
    heightM: 10_000_000,
  });
  assert.equal(group.count, 1);
  assert.equal(group.items[0].title, 'Near');
  assert.equal(
    viewSummaryForLayer(places, layer, null, center, { hemisphere: true })
      .count,
    2,
    'without a height, the hemisphere',
  );
});

test('GeoJSON lines and points share the same Nearby radius threshold', () => {
  const degreesAt = (km) => (km / EARTH_RADIUS_KM) * (180 / Math.PI);
  const near = { lat: degreesAt(24.99998), lon: 0 };
  const far = { lat: degreesAt(26), lon: 0 };
  const layerId = 'local-dams';
  const data = manager({
    [layerId]: {
      records: [
        { id: 'point', ...near },
        {
          id: 'line',
          key: 'geojson:id:line',
          ...far,
          [CONTEXT_LINES]: [contextLine([near, far])],
        },
      ],
    },
  });
  const nearby = nearbyForLayer(
    data,
    data.layers.get(layerId),
    { lat: 0, lon: 0 },
    { radiusKm: 25 },
  );
  assert.equal(nearby.count, 2);
  assert.equal(nearby.items[1].distanceKm, nearby.items[0].distanceKm);
});

test('a GeoJSON crest across the globe limb opens at its closest visible point', () => {
  const layerId = 'local-dams';
  const data = manager({
    [layerId]: {
      name: 'Dams',
      records: [
        {
          id: 'crest',
          key: 'geojson:id:crest',
          name: 'Horizon Crest',
          lat: 0,
          lon: 57,
          [CONTEXT_LINES]: [
            contextLine([
              { lat: 0, lon: 55 },
              { lat: 0, lon: 57 },
            ]),
          ],
        },
        {
          id: 'meridian',
          key: 'geojson:id:meridian',
          name: 'Meridian Crest',
          lat: 15,
          lon: 55,
          [CONTEXT_LINES]: [
            contextLine([
              { lat: -15, lon: 55 },
              { lat: 15, lon: 55 },
            ]),
          ],
        },
      ],
    },
  });
  const center = { lat: 0, lon: 60 };
  const group = viewSummaryForLayer(
    data,
    data.layers.get(layerId),
    null,
    center,
    {
      hemisphere: true,
      heightM: 5_000_000,
      eye: { lat: 0, lon: 0 },
    },
  );
  assert.equal(group?.count, 2);
  assert.deepEqual(
    group.items.map((row) => row.title),
    ['Horizon Crest', 'Meridian Crest'],
  );
  const card = describeEntity(data, group.items[0].identity);
  assert.ok(
    card.lon > 55.5 && card.lon < 56,
    'the anchor is just inside the limb',
  );
  assert.equal(describeEntity(data, card.identity).lon, card.lon);
  assert.equal(
    group.items[1].identity.lat,
    0,
    'a segment can show its middle while both ends are hidden',
  );
});

test('an elevated satellite beyond the surface horizon can still be in view', () => {
  const center = { lat: 0, lon: 0 };
  const layers = manager({
    satellites: {
      name: 'Satellites',
      records: [
        { id: 'front', lat: 0, lon: 70, altitudeM: 550_000 },
        { id: 'over-limb', lat: 0, lon: 80, altitudeM: 550_000 },
        { id: 'occluded', lat: 0, lon: 110, altitudeM: 550_000 },
      ],
    },
    'local-datacenters': {
      name: 'Data centers',
      records: [{ id: 'ground', lat: 0, lon: 80 }],
    },
  });
  // From 20,000 km, the surface horizon is at 76 degrees. The satellite
  // above longitude 80 clears the limb while the one at 110 is hidden.
  const options = { hemisphere: true, heightM: 20_000_000 };
  const satellites = viewSummaryForLayer(
    layers,
    layers.layers.get('satellites'),
    null,
    center,
    options,
  );
  assert.equal(satellites.count, 2);
  assert.deepEqual(
    satellites.items.map((item) => item.identity.id),
    ['front', 'over-limb'],
  );
  assert.equal(
    viewSummaryForLayer(
      layers,
      layers.layers.get('local-datacenters'),
      null,
      center,
      options,
    ),
    null,
  );
});

test('globe search finds an airborne aircraft that clears the limb', () => {
  const center = { lat: 0, lon: 0 };
  const layers = manager({
    flights: {
      name: 'Live Flights',
      records: [
        {
          callsign: 'LIMB1',
          lat: 0,
          lon: 57,
          altitudeM: 10_000,
          onGround: false,
        },
        {
          callsign: 'LIMB2',
          lat: 0,
          lon: 57,
          altitudeM: 10_000,
          onGround: true,
        },
        {
          callsign: 'LIMB3',
          lat: 0,
          lon: 80,
          altitudeM: 10_000,
          onGround: false,
        },
      ],
    },
  });
  const group = viewSummaryForLayer(
    layers,
    layers.layers.get('flights'),
    null,
    center,
    {
      hemisphere: true,
      heightM: 5_000_000,
      query: 'LIMB',
    },
  );
  assert.equal(group?.count, 1);
  assert.deepEqual(
    group.items.map(({ title }) => title),
    ['LIMB1'],
  );
});

test("on a tilted globe view the horizon is the camera's, while rows rank from the centre", () => {
  // A camera 5,000 km above (0, 0) whose middle of the screen falls on
  // (0, 25): its horizon is about 56 degrees from (0, 0), so a place at
  // longitude 70 is behind the Earth, though only 45 degrees from the centre.
  const places = manager({
    'local-datacenters': {
      name: 'Data centers',
      records: [
        { id: 'near', name: 'Near', lat: 0, lon: 25 },
        { id: 'under', name: 'Under', lat: 0, lon: 0 },
        { id: 'behind', name: 'Behind', lat: 0, lon: 70 },
      ],
    },
  });
  const group = viewSummaryForLayer(
    places,
    places.layers.get('local-datacenters'),
    null,
    { lat: 0, lon: 25 },
    {
      hemisphere: true,
      heightM: 5_000_000,
      eye: { lat: 0, lon: 0 },
    },
  );
  assert.equal(group.count, 2);
  assert.deepEqual(
    group.items.map((item) => item.title),
    ['Near', 'Under'],
    'nearest the centre first',
  );
  assert.ok(group.items[0].distanceKm < 1, 'measured from the centre');
});

test('the view summary with no rows wanted still counts, and never throws', () => {
  const group = viewSummaryForLayer(
    dm,
    dm.layers.get('flights'),
    null,
    { lat: 34.1, lon: -118 },
    {
      perLayer: 0,
      hemisphere: true,
    },
  );
  assert.equal(group.layerId, 'flights');
  assert.ok(group.count > 0);
  assert.deepEqual(group.items, []);
});

test('in-view satellites use their drawn positions when available and otherwise use layer records', (t) => {
  const satrec = twoline2satrec(
    '1 25544U 98067A   08264.51782528 -.00002182  00000-0 -11606-4 0  2927',
    '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.72125391563537',
  );
  const at = new Date(Date.UTC(2008, 8, 20, 12));
  t.mock.method(Date, 'now', () => at.getTime());
  const orbits = createOrbits({
    state: {},
    services: {},
    parts: {},
    source: {},
  });
  const module = createSatellitesLayer({
    services: {
      picking: {},
      focus: {},
      readout: {},
      overlays: {},
      context: {},
      render: {},
      layerState: { isExplicitLayerStateOrigin: () => false },
    },
    source: {
      readGroup() {
        assert.fail('the seeded ISS needs no catalog request');
      },
    },
  });
  let rendererAsked = 0;
  const point = {
    get pos() {
      rendererAsked++;
      return fromDegrees(80, 0, 550_000);
    },
  };
  module.testing._setTrackedSatelliteRefreshStateForTest({
    noradId: 25544,
    name: 'ISS (ZARYA)',
    satrec,
    point,
    viewer: {},
    entity: {},
    now: () => at.getTime(),
  });
  const layer = { id: 'satellites', name: 'Satellites', enabled: true, module };
  const layers = {
    layers: new Map([['satellites', layer]]),
    getAll: () => [layer],
    isEnabled: () => true,
  };
  const sgp4 = orbits.propagatePosition(satrec, at);
  const group = viewSummaryForLayer(
    layers,
    layer,
    null,
    { lat: sgp4.latitude, lon: sgp4.longitude },
    { hemisphere: true },
  );
  const item = group.items[0];
  assert.equal(item.title, 'ISS (ZARYA)');
  assert.equal(item.identity.lat, sgp4.latitude);
  assert.equal(item.identity.lon, sgp4.longitude);
  assert.ok(item.distanceKm < 0.01, 'centred on its propagated point');
  assert.equal(rendererAsked, 0, 'no renderer position is read');

  module.setParams({ showPoints: true });
  const drawn = viewSummaryForLayer(
    layers,
    layer,
    null,
    { lat: 0, lon: 0 },
    { hemisphere: true, heightM: 20_000_000 },
  );
  assert.equal(drawn.items[0].title, 'ISS (ZARYA)');
  assert.ok(Math.abs(drawn.items[0].identity.lon - 80) < 1e-6);
  assert.equal(rendererAsked, 1, 'the drawn point clears the limb');
  module.setParams({ showPoints: false });
  const hidden = viewSummaryForLayer(
    layers,
    layer,
    null,
    { lat: sgp4.latitude, lon: sgp4.longitude },
    { hemisphere: true },
  );
  assert.equal(hidden.items[0]?.identity.lon, sgp4.longitude);
  assert.equal(
    rendererAsked,
    1,
    'hidden standalone buffers can hold old coordinates',
  );
});

test('heights that are not pressure altitudes show no flight level', () => {
  let pressure = false;
  setFlightLevelRule(() => pressure);
  try {
    const insights = aircraftInsights({ altitudeM: 10668, verticalRateMps: 0 });
    assert.equal(
      insights.find((item) => item.label === 'Flight level'),
      undefined,
    );
    assert.equal(cardFlightLevelDigits(10668), '');
    pressure = true;
    assert.equal(cardFlightLevelDigits(10668), '350');
  } finally {
    setFlightLevelRule(null);
  }
  assert.equal(cardFlightLevelDigits(10668), '350');
});

test('flight insights work out phase, flight level, Mach, squawk meaning and signal age', () => {
  const insights = aircraftInsights(
    {
      altitudeM: 10668,
      verticalRateMps: 0,
      speedMps: 230,
      squawk: '7000',
      lastContactAtMs: 1_000_000,
    },
    { nowMs: 1_012_000 },
  );
  const value = (label) => insights.find((item) => item.label === label)?.value;
  assert.equal(value('Phase'), 'Cruising, level');
  assert.equal(value('Flight level'), 'FL350');
  assert.equal(value('Mach'), 'M 0.78');
  assert.equal(value('Squawk {code}'), 'VFR conspicuity');
  assert.deepEqual(
    insights.find((item) => item.label === 'Squawk {code}').labelValues,
    { code: '7000' },
  );
  assert.equal(value('Signal'), '12 s ago');
  assert.equal(aircraftInsights({ onGround: true })[0].value, 'On the ground');
  assert.match(
    aircraftInsights({ verticalRateMps: -8 })[0].value,
    /^Descending 1600 ft\/min$/,
  );
});

test('a layer breakdown splits aircraft by status and type, inside a view when given', () => {
  const craft = [
    {
      id: 'A',
      lat: 10,
      lon: 10,
      onGround: false,
      military: false,
      aircraftClass: 'airliner',
    },
    {
      id: 'B',
      lat: 10,
      lon: 11,
      onGround: false,
      military: true,
      aircraftClass: 'fastjet',
    },
    {
      id: 'C',
      lat: 10,
      lon: 12,
      onGround: true,
      military: true,
      aircraftClass: 'airliner',
    },
    {
      id: 'D',
      lat: 60,
      lon: 12,
      onGround: false,
      military: false,
      aircraftClass: 'airliner',
    },
  ];
  const data = manager({
    flights: { name: 'Live Flights', records: craft },
    'local-dams': { name: 'Dams', records: dams },
  });
  const all = layerBreakdown(data, 'flights');
  assert.equal(all.total, 4);
  assert.deepEqual(all.splits[0].parts, [
    { label: 'Civilian, in the air', count: 2 },
    { label: 'Military, in the air', count: 1 },
    { label: 'On the ground', count: 1 },
  ]);
  assert.deepEqual(all.splits[1].parts, [
    { label: 'Airliners', count: 3 },
    { label: 'Fast jets', count: 1 },
  ]);
  const near = layerBreakdown(data, 'flights', {
    rect: { west: 9, east: 13, south: 9, north: 11 },
  });
  assert.equal(near.total, 3);
  assert.equal(layerBreakdown(data, 'local-dams'), null);
});

test('a moving item with an unknown key is not matched to a craft right beside it', () => {
  // About 110 m from FLT0: well inside any nearest-item reach.
  assert.equal(
    findRecord(dm, {
      layerId: 'flights',
      id: 'zzzzzz',
      label: 'NOPE',
      lat: 34.001,
      lon: -118,
    }),
    null,
  );
});

test('sites that share a key are told apart by where the identity says they are', () => {
  const sites = [
    {
      id: 'Amazon Web Services',
      name: 'Amazon Web Services',
      lat: -52.942,
      lon: -70.849,
    },
    {
      id: 'Amazon Web Services',
      name: 'Amazon Web Services',
      lat: -33.557,
      lon: -70.813,
    },
  ];
  const data = manager({
    'local-datacenters': { name: 'Datacenters', records: sites },
  });
  const identity = {
    layerId: 'local-datacenters',
    id: 'Amazon Web Services',
    label: 'Amazon Web Services',
    lat: -33.557,
    lon: -70.813,
  };
  assert.equal(findRecord(data, identity), sites[1]);
  const card = describeEntity(data, identity);
  assert.equal(card.lat, -33.557);
  // The card's own identity finds the same site again, as its refresh does.
  assert.equal(findRecord(data, card.identity), sites[1]);
});

test('a link is built only from a language code, and a level is not a warning', () => {
  const site = {
    id: 'X',
    name: 'X',
    lat: 1,
    lon: 1,
    wikipedia: 'evil.example/a#:Y',
    alert: 'green',
  };
  const data = manager({ 'local-dams': { name: 'Dams', records: [site] } });
  const card = describeEntity(data, {
    layerId: 'local-dams',
    id: 'X',
    lat: 1,
    lon: 1,
  });
  assert.deepEqual(card.links, []);
  assert.deepEqual(card.warnings, []);
});

test('a breakdown names "Other" once', () => {
  const ships = [30, 30, 70, 70, 70, 80, 80, 60, 37, 52, 52, 90, 90, 90].map(
    (shipType, i) => ({
      id: `S${i}`,
      mmsi: String(i),
      lat: 1,
      lon: 1 + i * 0.01,
      shipType,
    }),
  );
  const data = manager({
    'ais-live-vessels': { name: 'Vessels', records: ships },
  });
  for (const split of layerBreakdown(data, 'ais-live-vessels').splits) {
    const labels = split.parts.map((part) => part.label);
    assert.equal(labels.filter((label) => label === 'Other').length <= 1, true);
    assert.equal(new Set(labels).size, labels.length);
  }
});

test('vessels split by category as the chips name them, then by type', () => {
  const ship = (i, extra) => ({
    id: `V${i}`,
    mmsi: String(366000000 + i),
    lat: 1,
    lon: 1 + i * 0.01,
    shipType: null,
    typeBroad: null,
    destination: null,
    virtual: false,
    ...extra,
  });
  const ships = [
    ship(1, { shipType: '80' }),
    ship(2, { shipType: '84' }),
    ship(3, { shipType: 'Oil Products Tanker' }),
    ship(4, { shipType: '70' }),
    // Typed by its broad type only.
    ship(5, { typeBroad: 'Cargo' }),
    // A SAR aircraft and a coast station, by their MMSIs.
    ship(6, { mmsi: '111244100' }),
    ship(7, { mmsi: '002442234' }),
    // A virtual aid to navigation.
    ship(8, { virtual: true }),
  ];
  const data = manager({
    'ais-live-vessels': { name: 'Vessels', records: ships },
  });
  const breakdown = layerBreakdown(data, 'ais-live-vessels');
  assert.equal(breakdown.total, 8);
  assert.deepEqual(
    breakdown.splits.map((split) => split.title),
    ['Category', 'Type'],
  );
  const category = { context: 'vessel category' };
  assert.deepEqual(breakdown.splits[0].parts, [
    { label: 'Tankers', count: 3, ...category },
    { label: 'Cargo', count: 2, ...category },
    { label: 'Other', count: 2, ...category },
    { label: 'Service', count: 1, ...category },
  ]);
  // The rows read as the chips do: plural category names.
  try {
    setLocale('ru');
    assert.deepEqual(
      breakdown.splits[0].parts.map((part) =>
        t(part.label, { context: part.context }),
      ),
      ['Танкеры', 'Грузовые', 'Прочие', 'Служебные'],
    );
  } finally {
    setLocale('en');
  }
  // What the category is read from is not a fact on the card.
  const card = describeEntity(data, {
    layerId: 'ais-live-vessels',
    id: 'V8',
    lat: 1,
    lon: 1 + 8 * 0.01,
  });
  assert.deepEqual(
    card.facts.filter((fact) => ['typeBroad', 'virtual'].includes(fact.field)),
    [],
  );
});

test('a card shows the photo its layer looked up: the tracked airliner, the selected vessel', () => {
  const photo = {
    src: 'https://cdn.example/p.jpg',
    link: 'https://example/p',
    photographer: 'A. Spotter',
    width: 640,
  };
  const planes = manager({
    flights: {
      name: 'Live Flights',
      records: [
        {
          id: 'DAL1',
          icao24: 'aa0001',
          callsign: 'DAL1',
          lat: 34,
          lon: -118,
          typeCode: 'B739',
          category: 'A3',
        },
        { id: 'DAL2', icao24: 'aa0002', callsign: 'DAL2', lat: 35, lon: -118 },
      ],
    },
    'ais-live-vessels': {
      name: 'Vessels',
      records: [
        {
          id: 'EVER GIVEN',
          vesselId: 'v1',
          mmsi: '353136000',
          lat: 30,
          lon: 32,
        },
      ],
    },
  });
  planes.layers.get('flights').module.getTrackedSubject = () => ({
    id: 'aa0001',
    photo,
  });
  planes.layers.get('ais-live-vessels').module.getVesselPhoto = (id) =>
    id === 'v1' ? { ...photo, licence: 'CC BY 4.0' } : null;

  const tracked = describeEntity(planes, { layerId: 'flights', id: 'aa0001' });
  assert.deepEqual(tracked.photo, {
    src: photo.src,
    link: photo.link,
    photographer: 'A. Spotter',
    licence: '',
  });
  // What picks the globe's fleet model for it, and for a vessel.
  assert.deepEqual(tracked.modelSubject, {
    fleet: 'aircraft',
    typeCode: 'B739',
    category: 'A3',
    callsign: 'DAL1',
    transmitter: false,
  });
  assert.deepEqual(
    describeEntity(planes, { layerId: 'ais-live-vessels', id: 'EVER GIVEN' })
      .modelSubject,
    {
      fleet: 'vessel',
      type: null,
      typeBroad: null,
      mmsi: '353136000',
      destination: null,
      virtual: false,
      length: null,
      beam: null,
      name: null,
    },
  );
  // Photos are looked up for the tracked plane only.
  assert.equal(
    describeEntity(planes, { layerId: 'flights', id: 'aa0002' }).photo,
    null,
  );
  assert.equal(
    describeEntity(planes, { layerId: 'ais-live-vessels', id: 'EVER GIVEN' })
      .photo.licence,
    'CC BY 4.0',
  );
  assert.equal(tracked.photoStatus, 'found');
});

test("a card says where its photo lookup stands: the selected aircraft's, the vessel's, none for a layer without photos", () => {
  const photo = {
    src: 'https://t.plnspttrs.net/1.jpg',
    link: 'https://www.planespotters.net/photo/1',
    photographer: 'A. Spotter',
  };
  const layers = manager({
    flights: {
      name: 'Live Flights',
      records: [
        { id: 'DAL1', icao24: 'aa0001', callsign: 'DAL1', lat: 34, lon: -118 },
        { id: 'DAL2', icao24: 'aa0002', callsign: 'DAL2', lat: 35, lon: -118 },
        { id: 'DAL3', icao24: 'aa0003', callsign: 'DAL3', lat: 36, lon: -118 },
      ],
    },
    'ais-live-vessels': {
      name: 'Vessels',
      records: [
        { id: 'A', vesselId: 'v1', mmsi: '353136000', lat: 30, lon: 32 },
        { id: 'B', vesselId: 'v2', mmsi: '', lat: 31, lon: 32 },
      ],
    },
    transit: {
      name: 'Transit',
      records: [{ id: 'bus1', lat: 40, lon: -74 }],
    },
  });
  const statuses = { aa0001: 'found', aa0002: 'pending', aa0003: 'missing' };
  const flights = layers.layers.get('flights').module;
  // Any aircraft whose card opens, tracked or not.
  flights.getTrackedSubject = () => null;
  flights.getAircraftPhoto = (id) => (id === 'aa0001' ? photo : null);
  flights.getAircraftPhotoStatus = (id) => statuses[id] ?? null;
  const vessels = layers.layers.get('ais-live-vessels').module;
  vessels.getVesselPhoto = () => null;
  vessels.getVesselPhotoStatus = (id) => (id === 'v1' ? 'pending' : 'missing');

  const card = (layerId, id) => describeEntity(layers, { layerId, id });
  assert.equal(card('flights', 'aa0001').photo.photographer, 'A. Spotter');
  assert.equal(card('flights', 'aa0001').photoStatus, 'found');
  assert.equal(card('flights', 'aa0002').photo, null);
  assert.equal(card('flights', 'aa0002').photoStatus, 'pending');
  assert.equal(card('flights', 'aa0003').photoStatus, 'missing');
  assert.equal(card('ais-live-vessels', 'A').photoStatus, 'pending');
  assert.equal(card('ais-live-vessels', 'B').photoStatus, 'missing');
  assert.equal(card('transit', 'bus1').photoStatus, null);
  assert.equal(card('transit', 'bus1').photo, null);
  // A status a layer names without a photo is read as no lookup.
  flights.getAircraftPhotoStatus = () => 'found';
  assert.equal(card('flights', 'aa0002').photoStatus, null);
});

test('an aircraft card says where its route lookup stands, none for a layer that looks up no routes', () => {
  const aircraft = (icao24) => ({ id: icao24, icao24, lat: 34, lon: -118 });
  const layers = manager({
    flights: { name: 'Live Flights', records: [aircraft('aa0001')] },
    'military-flights': { name: 'Military', records: [aircraft('ae0001')] },
  });
  const flights = layers.layers.get('flights').module;
  flights.getAircraftRouteStatus = (id) => (id === 'aa0001' ? 'pending' : null);
  const status = (layerId, id) =>
    describeEntity(layers, { layerId, id }).routeStatus;
  assert.equal(status('flights', 'aa0001'), 'pending');
  assert.equal(status('military-flights', 'ae0001'), null);
  flights.getAircraftRouteStatus = () => {
    throw new Error('stopped');
  };
  assert.equal(status('flights', 'aa0001'), null);
});

test('an aid or a platform on the vessels layer flies no flag, whatever its MMSI names', () => {
  const card = (shipType) =>
    describeEntity(
      manager({
        'ais-live-vessels': {
          name: 'Vessels',
          records: [
            {
              id: 'MARK',
              vesselId: 'v1',
              mmsi: '235123456',
              shipType,
              lat: 54,
              lon: 1,
            },
          ],
        },
      }),
      { layerId: 'ais-live-vessels', id: 'MARK' },
    );
  assert.equal(card('70').countryCode, 'GB');
  for (const shipType of ['Navigation Aid', 'Platform'])
    assert.equal(card(shipType).countryCode, null, shipType);
});

test('a train naming no category or mode picks its model as plain rail', () => {
  const trains = manager({
    rail: {
      name: 'Rail',
      records: [
        { id: 'rail:feed:T1', lat: 59.9, lon: 10.7, category: null },
        {
          id: 'rail:feed:M1',
          lat: 59.91,
          lon: 10.71,
          category: 'regional',
          mode: 'rail',
        },
      ],
    },
  });
  assert.deepEqual(
    describeEntity(trains, { layerId: 'rail', id: 'rail:feed:T1' })
      .modelSubject,
    { fleet: 'transit', railCategory: null, railMode: 'rail' },
  );
  assert.deepEqual(
    describeEntity(trains, { layerId: 'rail', id: 'rail:feed:M1' })
      .modelSubject,
    { fleet: 'transit', railCategory: 'regional', railMode: 'rail' },
  );
});

test('Nearby reads one enabled layer, nearest first, with a count of what is in range', () => {
  const here = { lat: 30, lon: -97 };
  const layers = manager({
    flights: {
      name: 'Live Flights',
      records: [
        { icao24: 'far', callsign: 'FAR', lat: 31, lon: -97 },
        { icao24: 'near', callsign: 'NEAR', lat: 30.05, lon: -97 },
        { icao24: 'out', callsign: 'OUT', lat: 40, lon: -97 },
      ],
    },
    earthquakes: { name: 'Earthquakes', records: [] },
  });
  // A layer with no list of items (a weather map) has no list at all.
  layers.layers.set('weather-radar', {
    id: 'weather-radar',
    name: 'Radar',
    enabled: true,
    module: {},
  });
  // A layer that is off is never read.
  layers.layers.set('vessels-off', {
    id: 'vessels-off',
    name: 'Vessels',
    enabled: false,
    module: {
      getAnalystRecords: () => [{ mmsi: '1', name: 'BOAT', lat: 30, lon: -97 }],
    },
  });
  const ask = (id, options) =>
    nearbyForLayer(layers, layers.layers.get(id), here, options);
  const list = ask('flights', { radiusKm: 250, limit: 1 });
  assert.equal(list.count, 2);
  assert.equal(ask('earthquakes').count, 0);
  assert.equal(ask('weather-radar'), null);
  assert.equal(ask('vessels-off'), null);
  assert.deepEqual(
    list.items.map((item) => item.title),
    ['NEAR'],
    'the nearest leads, up to the limit',
  );
  assert.equal(list.items[0].identity.layerId, 'flights');
  assert.equal(ask('flights', { query: 'far' }).count, 1);
  assert.equal(
    ask('flights', { excludeKey: 'flights:near' }).items[0].title,
    'FAR',
  );
  assert.equal(
    nearbyForLayer(layers, layers.layers.get('flights'), null),
    null,
  );
});

test('Nearby keeps counts and stable nearest rows when only a few of many matches are shown', () => {
  const records = Array.from({ length: 300 }, (_, i) => ({
    icao24: `plane-${i}`,
    callsign: i % 3 ? 'Keep' : 'Other',
    lat: 30 + ((i * 17) % 50) / 100,
    lon: -97,
  }));
  const layers = manager({ flights: { name: 'Flights', records } });
  const expected = records
    .filter(
      (record) => record.callsign === 'Keep' && record.icao24 !== 'plane-1',
    )
    .sort((a, b) => a.lat - b.lat);
  const options = { query: 'keep', excludeKey: 'flights:plane-1' };
  for (const limit of [0, 3, 12]) {
    const list = nearbyForLayer(
      layers,
      layers.layers.get('flights'),
      { lat: 30, lon: -97 },
      { ...options, limit },
    );
    assert.equal(list.count, expected.length);
    assert.deepEqual(
      list.items.map((item) => item.identity.record),
      expected.slice(0, limit),
    );
  }
});

test('the screen footprint tests airborne aircraft at their altitude', () => {
  const center = { lat: 0, lon: 0 };
  const corners = [
    { lat: 0.1, lon: -0.1 },
    { lat: -0.1, lon: -0.1 },
    { lat: -0.1, lon: 0.1 },
    { lat: 0.1, lon: 0.1 },
  ];
  const records = [0.02, 0.08].map((lon, index) => ({
    id: String(index),
    lat: 0,
    lon,
    altitudeM: 10_000,
    onGround: false,
  }));
  const dm = manager({ flights: { records } });
  const group = viewSummaryForLayer(
    dm,
    dm.getAll()[0],
    {
      west: -0.1,
      south: -0.1,
      east: 0.1,
      north: 0.1,
    },
    center,
    { corners, eye: center, heightM: 20_000, clipViewport: true },
  );
  assert.deepEqual(
    group.items.map(({ identity }) => identity.id),
    ['0'],
  );
});

test('installation and its Contacts record exclude each other', () => {
  // A source record; installations/controls.js turns it into the analyst record (inst).
  const src = {
    id: 'osm:way/42',
    name: 'Fort Example',
    class: 'base',
    latitude: 10,
    longitude: 20,
  };
  const [inst] = createInstallationControls({
    state: { enabled: true, records: [src] },
    services: {},
    parts: {},
    source: {},
  }).methods.getAnalystRecords();
  // Contacts record as awareness/controls.js builds it from subjectFromContext({id: record.id}).
  const contact = {
    id: `military-installations:${src.id}`,
    name: src.name,
    subjectLayer: 'military-installations',
    lat: 10,
    lon: 20,
  };
  const dm = manager({
    'military-installations': { name: 'Installations', records: [inst] },
    'military-awareness': { name: 'Contacts', records: [contact] },
  });
  const cardKey = recordKey('military-installations', inst);
  const groups = nearbyByKind(
    dm,
    { lat: 10, lon: 20 },
    { radiusKm: 25, excludeKey: cardKey },
  );
  assert.equal(
    groups.other.length,
    0,
    'the selected installation reappears through Contacts',
  );
  const contactKey = recordKey('military-awareness', contact);
  const list = nearbyForLayer(
    dm,
    { id: 'military-installations', enabled: true },
    { lat: 10, lon: 20 },
    { radiusKm: 25, excludeKey: contactKey },
  );
  assert.equal(list.count, 0, 'the Contacts card lists its own subject');
});

test('a layer that hands out what it has near a point is counted from that: Street Level counts its drawn lines', () => {
  const here = { lat: 30, lon: -97 };
  const asked = [];
  const lines = [
    {
      id: 'near:mapillary:30.001000,-97.000000',
      name: 'Mapillary',
      lat: 30.001,
      lon: -97,
    },
    {
      id: 'near:mapillary:30.010000,-97.000000',
      name: 'Mapillary',
      lat: 30.01,
      lon: -97,
    },
  ];
  const layers = manager({
    'street-level': { name: 'Street Level', records: [] },
  });
  layers.layers.get('street-level').module.getRecordsNear = (
    point,
    radiusKm,
  ) => {
    asked.push([point, radiusKm]);
    return lines;
  };
  const list = nearbyForLayer(layers, layers.layers.get('street-level'), here, {
    radiusKm: 5,
    limit: 3,
  });
  assert.deepEqual(asked, [[here, 5]], 'asked for the radius Context shows');
  assert.equal(list.count, 2, 'not 0 while it has lines in view');
  assert.equal(list.items[0].title, 'Mapillary');
  assert.equal(
    list.items[0].identity.id,
    'near:mapillary:30.001000,-97.000000',
    'a row opens the photo nearest its line',
  );
  const card = describeEntity(layers, {
    layerId: 'street-level',
    id: 'near:mapillary:30.010000,-97.000000',
    record: lines[1],
  });
  assert.equal(
    nearbyEntities(layers, card).same[0].title,
    'Mapillary',
    'a card lists the lines near it too',
  );
  layers.layers.get('street-level').enabled = false;
  assert.equal(
    nearbyForLayer(layers, layers.layers.get('street-level'), here, {
      radiusKm: 5,
    }),
    null,
    'never read while off',
  );
});

test("Nearby names a remembered photo with no title as its card does, never by its id; lines keep their source's name", () => {
  const here = { lat: 30, lon: -97 };
  const untitled = {
    id: 'mapillary:3640240722906662',
    name: null,
    lat: 30.0005,
    lon: -97,
    providerId: 'mapillary',
    provider: 'Mapillary',
  };
  const titled = {
    ...untitled,
    id: 'mapillary:7',
    name: 'Congress Ave',
    lat: 30.002,
  };
  const line = {
    id: 'near:mapillary:30.001000,-97.000000',
    name: 'Mapillary',
    lat: 30.001,
    lon: -97,
    providerId: 'mapillary',
    provider: 'Mapillary',
  };
  const layers = manager({
    'street-level': { name: 'Street Level', records: [untitled, titled] },
  });
  layers.layers.get('street-level').module.getRecordsNear = () => [
    untitled,
    titled,
    line,
  ];
  const card = describeEntity(layers, {
    layerId: 'street-level',
    id: untitled.id,
    record: untitled,
  });
  assert.equal(card.title, 'Street-level photo', 'the card is unchanged');
  const photoWords = { text: 'Street-level photo' };
  assert.deepEqual(card.titleWords, photoWords);

  const list = nearbyForLayer(layers, layers.layers.get('street-level'), here, {
    radiusKm: 5,
    limit: 3,
  });
  assert.deepEqual(
    list.items.map((item) => [item.title, item.titleWords]),
    [
      ['Street-level photo', photoWords],
      ['Mapillary', null],
      ['Congress Ave', null],
    ],
  );
  assert.equal(list.items[0].identity.id, untitled.id, 'it still opens');

  const near = nearbyEntities(layers, { ...card, key: 'elsewhere' });
  assert.deepEqual(
    near.same.map((item) => [item.title, item.titleWords]),
    [
      ['Street-level photo', photoWords],
      ['Mapillary', null],
      ['Congress Ave', null],
    ],
  );

  const inView = viewSummaryForLayer(
    layers,
    layers.layers.get('street-level'),
    { west: -98, south: 29, east: -96, north: 31 },
    here,
  );
  assert.deepEqual(
    inView.items.map((item) => [item.title, item.titleWords]),
    [
      ['Street-level photo', photoWords],
      ['Congress Ave', null],
    ],
  );

  const matched = layerMatches(layers, 'street-level', {
    center: here,
    radiusKm: 5,
  });
  assert.deepEqual(
    matched.items.map((item) => [item.title, item.titleWords]),
    [
      ['Street-level photo', photoWords],
      ['Congress Ave', null],
    ],
  );

  const previous = getLocale();
  try {
    setLocale('fr');
    for (const query of ['Street-level photo', t('Street-level photo')]) {
      assert.deepEqual(
        searchEntities(layers, query).map((row) => row.identity.id),
        [untitled.id],
      );
      assert.equal(
        nearbyForLayer(layers, layers.layers.get('street-level'), here, {
          radiusKm: 5,
          query,
        }).count,
        1,
      );
    }
  } finally {
    setLocale(previous);
  }
  const [found] = searchEntities(layers, '3640240722906662');
  assert.equal(found.title, 'Street-level photo');
  assert.deepEqual(found.titleWords, photoWords);
});

test('a fire detection with only its id keeps its list ID and descriptive card title', () => {
  const fire = { id: 'FIRE-00012', lat: 30.0005, lon: -97, frp: 12 };
  const layers = manager({
    'local-firms': { name: 'Fires', records: [fire] },
  });
  const card = describeEntity(layers, { layerId: 'local-firms', id: fire.id });
  assert.equal(card.title, 'Fire detection');
  const list = nearbyForLayer(
    layers,
    layers.layers.get('local-firms'),
    { lat: 30, lon: -97 },
    { radiusKm: 5 },
  );
  assert.equal(list.items[0].title, fire.id);
  assert.deepEqual(list.items[0].titleWords, null);

  for (const label of [fire.id, undefined]) {
    const identityOnly = describeEntity(null, {
      layerId: 'local-firms',
      id: fire.id,
      label,
    });
    assert.equal(identityOnly.title, 'Fire detection');
    assert.deepEqual(identityOnly.titleWords, { text: 'Fire detection' });
  }
  const named = describeEntity(null, {
    layerId: 'local-firms',
    id: fire.id,
    label: 'North slope',
  });
  assert.equal(named.title, 'North slope');
});

test('a local park radius includes enclosing grounds, excluding holes and outside points', () => {
  const outer = [
    [-2, -2],
    [2, -2],
    [2, 2],
    [-2, 2],
    [-2, -2],
  ];
  const pond = [
    [-0.5, -0.5],
    [0.5, -0.5],
    [0.5, 0.5],
    [-0.5, 0.5],
    [-0.5, -0.5],
  ];
  const grounds = {
    id: 'grounds',
    lat: 1.9,
    lon: 1.9,
    [CONTEXT_AREA]: [[outer, pond]],
  };
  const center = { lat: 0, lon: 5 };
  const rect = { west: 4.9, east: 5.1, south: -0.1, north: 0.1 };
  const read = (lon) => {
    const anchor = { lat: 0, lon };
    const bench = { id: 'bench', lat: 0, lon: lon + 0.01 };
    const dm = manager({ 'local-parks': { records: [grounds, bench] } });
    return viewSummaryForLayer(dm, dm.getAll()[0], rect, center, {
      includeEmpty: true,
      inspector: {
        radius: 5,
        localScopes: { anchor },
        isPoint: (r) => !r[CONTEXT_AREA],
      },
    });
  };
  const inside = read(1);
  assert.equal(inside.scope, 'nearby');
  assert.deepEqual(
    inside.items.map((item) => item.identity.id),
    ['grounds', 'bench'],
  );
  assert.equal(inside.items[0].distanceKm, 0);
  assert.equal(inside.items[0].identity.lon, 1);
  for (const lon of [0, 3])
    assert.deepEqual(
      read(lon).items.map((item) => item.identity.id),
      ['bench'],
    );
});

test('a view tilted to the sky counts only what lies between the side edges and the horizon', () => {
  const center = { lat: 0, lon: 0 };
  const dm = manager({
    'local-parks': {
      records: [
        { id: 'Valley Park', lat: 0.5, lon: 0 },
        { id: 'East Park', lat: 0.5, lon: 1.5 },
        { id: 'Ridge Park', lat: 6, lon: 0 },
      ],
    },
  });
  const ids = (corners) =>
    viewSummaryForLayer(
      dm,
      dm.getAll()[0],
      { west: -3, east: 3, south: -0.1, north: 7 },
      center,
      {
        corners,
        eye: center,
        heightM: 20_000,
        clipViewport: true,
        includeEmpty: true,
      },
    ).items.map(({ identity }) => identity.id);
  assert.deepEqual(ids(null), ['Valley Park', 'East Park']);
  assert.deepEqual(
    ids([
      { lat: 0.1, lon: -0.1, edge: true },
      { lat: -0.1, lon: -0.1 },
      { lat: -0.1, lon: 0.1 },
      { lat: 0.1, lon: 0.1, edge: true },
    ]),
    ['Valley Park'],
  );
});

test('a line whose nearest piece is off screen counts at its visible piece', () => {
  const center = { lat: 0, lon: 0 };
  const corners = [
    { lat: 0.1, lon: 0 },
    { lat: 0, lon: -0.1 },
    { lat: -0.1, lon: 0 },
    { lat: 0, lon: 0.1 },
  ];
  const record = {
    id: 'loop-trail',
    name: 'Park loop',
    lat: 1,
    lon: 1,
    [CONTEXT_LINES]: [
      contextLine([
        { lat: 0.06, lon: 0.06 },
        { lat: 0.09, lon: 0.09 },
      ]),
      contextLine([
        { lat: 0.092, lon: -0.02 },
        { lat: 0.092, lon: 0.02 },
      ]),
    ],
  };
  const dm = manager({ 'park-trails': { records: [record] } });
  const group = viewSummaryForLayer(
    dm,
    dm.getAll()[0],
    { west: -0.1, east: 0.1, south: -0.1, north: 0.1 },
    center,
    {
      eye: center,
      heightM: 20_000,
      clipViewport: true,
      corners,
      includeEmpty: true,
    },
  );
  assert.equal(group.count, 1);
  assert.equal(group.items[0].identity.lat, 0.092);
});

test('a trail grazing a rotated viewport between samples is counted at its visible tip', () => {
  const center = { lat: 0, lon: 0 };
  const corners = [
    { lat: 0.1, lon: 0.0275 },
    { lat: 0.0275, lon: -0.1 },
    { lat: -0.1, lon: -0.0275 },
    { lat: -0.0275, lon: 0.1 },
  ];
  const trail = {
    id: 'ridge',
    key: 'geojson:id:ridge',
    name: 'Park ridge trail',
    [CONTEXT_LINES]: [
      contextLine([
        { lat: 0.0997, lon: -0.1 },
        { lat: 0.0997, lon: 0.1 },
      ]),
    ],
  };
  const dm = manager({ 'park-trails': { records: [trail] } });
  const group = viewSummaryForLayer(
    dm,
    dm.getAll()[0],
    { west: -0.1, east: 0.1, south: -0.1, north: 0.1 },
    center,
    {
      eye: center,
      heightM: 20_000,
      clipViewport: true,
      corners,
      includeEmpty: true,
    },
  );
  assert.equal(group.count, 1);
  assert.ok(Math.abs(group.items[0].identity.lon - 0.0275) < 0.001);
});

test("a feature's description is the card's paragraph, not one of its facts", () => {
  const pier = {
    id: 'pier-1',
    name: 'Ferry pier',
    lat: 47.6,
    lon: -122.3,
    [CONTEXT_FEATURE]: {
      properties: {
        description: 'Old ferry   pier,\nrebuilt 1990',
        operator: 'Port',
      },
    },
  };
  const dm = manager({ places: { name: 'Places', records: [pier] } });
  const card = describeEntity(dm, { layerId: 'places', id: 'pier-1' });
  assert.equal(card.description, 'Old ferry pier, rebuilt 1990');
  assert.equal(
    card.facts.some((fact) => fact.field === 'description'),
    false,
  );

  const long = 'é'.repeat(999) + '😀😀';
  const told = describeEntity(dm, {
    layerId: 'places',
    id: 'told',
    record: { id: 'told', name: 'Told', description: long },
  });
  assert.equal(Array.from(told.description).length, 1000);
  assert.ok(told.description.endsWith('…'));
  assert.equal(
    describeEntity(dm, {
      layerId: 'places',
      id: 'quiet',
      record: { id: 'quiet', name: 'Quiet' },
    }).description,
    null,
  );
});

test('an unlisted type is named with the card word of its own context', () => {
  const fact = formatFact('aircraftClass', 'unknown');
  assert.equal(fact.value, 'Aircraft');
  assert.equal(fact.words.context, 'aircraft class');
  assert.equal(
    formatFact('aircraftClass', 'airliner').words.context,
    undefined,
  );
});

test('a mapped site’s card is titled in the UI language, with its original name beside it when that differs', () => {
  const balad = baladSite();
  const [plain] = normalizeMilitaryInstallations({
    elements: [
      {
        type: 'node',
        id: 2,
        lat: 35.7,
        lon: 51.4,
        tags: { military: 'base', name: 'پادگان' },
      },
    ],
  }).records;
  const records = createInstallationControls({
    state: { enabled: true, records: [balad, plain] },
    services: {},
    parts: {},
    source: {},
  }).methods.getAnalystRecords();
  const dm = manager({
    'military-installations': { name: 'Mapped Installations', records },
  });
  const card = (site) =>
    describeEntity(dm, { layerId: 'military-installations', id: site.id });
  const original = (shown) =>
    shown.facts.find((fact) => fact.field === 'originalName')?.value;
  assert.equal(card(balad).title, 'Balad Air Base');
  assert.equal(original(card(balad)), 'قاعدة بلد الجوية');
  inLocale('ru', () => {
    assert.equal(card(balad).title, 'Авиабаза Балад');
    assert.equal(original(card(balad)), 'قاعدة بلد الجوية');
  });
  assert.equal(card(plain).title, 'پادگان');
  assert.equal(original(card(plain)), undefined);
});

test('a vessel card leads with Type, Speed and Course and lists Destination, MMSI, Size and position time, speed or not', () => {
  const ships = manager({
    'ais-live-vessels': {
      name: 'Vessels',
      records: [
        {
          id: 'ECODIAMOND',
          vesselId: 'v1',
          name: 'ECODIAMOND',
          mmsi: '240490800',
          shipType: '84',
          destination: 'PERIOXI',
          length: 144,
          beam: 23,
          speedKts: null,
          courseDeg: null,
          positionEpochSec: Date.UTC(2026, 0, 1, 17, 41, 48) / 1000,
          navStatus: null,
          lat: 37,
          lon: 23,
        },
      ],
    },
  });
  const card = describeEntity(ships, {
    layerId: 'ais-live-vessels',
    id: 'ECODIAMOND',
  });
  assert.deepEqual(card.headline, ['vesselType', 'speedKts', 'courseDeg']);
  const shown = Object.fromEntries(
    card.facts.map((fact) => [fact.field, fact.value]),
  );
  // Every headline figure is there, "—" when unreported, as the callout's "--".
  assert.deepEqual(
    card.headline.map((field) => shown[field]),
    ['Tanker', '—', '—'],
  );
  assert.equal(shown.destination, 'PERIOXI');
  assert.equal(shown.mmsi, '240490800');
  assert.equal(shown.size, '144 × 23 m');
  assert.equal(shown.positionTime, '17:41:48Z');
  assert.equal(shown.imo, undefined);
  // The flag its MMSI names, and how old its position is.
  assert.equal(card.countryCode, 'GR');
  const fixAtMs = Date.UTC(2026, 0, 1, 17, 41, 48);
  assert.equal(card.observedAtMs, fixAtMs);
  assert.equal(
    describeEntity(
      ships,
      { layerId: 'ais-live-vessels', id: 'ECODIAMOND' },
      { nowMs: fixAtMs + 240_000 },
    ).observedAgeMs,
    240_000,
  );
  assert.equal(shown.shipType, undefined);
});

test('a mapped camera faces in degrees with its compass point', () => {
  assert.equal(formatFact('directionDeg', 182).value, '182° S');
  assert.equal(formatFact('directionDeg', 359.6).value, '0° N');
});

test('a shipwreck card leads with its deaths and depth and lists what its map card says', () => {
  const card = describeEntity(
    manager({
      shipwrecks: {
        name: 'Shipwrecks',
        records: [
          {
            id: 'wikidata:Q1',
            name: 'Example',
            vesselType: 'Ferry',
            year: 1912,
            lat: 41.7,
            lon: -49.9,
            depthM: 3800,
            casualties: 1500,
            survivors: 700,
            country: 'Canada',
            cause: 'Struck an iceberg',
          },
        ],
      },
    }),
    { layerId: 'shipwrecks', id: 'wikidata:Q1' },
  );
  assert.deepEqual(card.headline, ['casualties', 'depthM']);
  const shown = Object.fromEntries(
    card.facts.map((fact) => [fact.field, [fact.label, fact.value]]),
  );
  assert.deepEqual(shown.casualties, ['Fatalities', '1,500']);
  assert.deepEqual(shown.depthM, ['Depth', '3,800 m']);
  assert.deepEqual(shown.survivors, ['Survivors', '700']);
  assert.deepEqual(shown.year, ['Year', '1912']);
  assert.equal(shown.cause[1], 'Struck an iceberg');
  assert.equal(shown.country[1], 'Canada');
});

test('a GNSS score beside a band edge shows its hundredth', () => {
  const record = gnssAreaRecord({
    id: '842a107ffffffff',
    lat: 33.1,
    lon: 35.2,
    aircraft: 51,
    degraded: 2,
    percentDegraded: 1.96,
    level: 'low',
  });
  const card = describeEntity(null, {
    layerId: 'gnss-integrity',
    id: record.id,
    record,
  });
  assert.equal(
    card.facts.find((fact) => fact.field === 'lowAccuracyPct').value,
    '1.96%',
  );
});

test('a GNSS area card leads with its low-accuracy score and band and says it is a sample', () => {
  const nowMs = Date.UTC(2026, 11, 3, 12);
  const record = gnssAreaRecord({
    id: '842a107ffffffff',
    lat: 33.1,
    lon: 35.2,
    aircraft: 24,
    degraded: 4,
    percentDegraded: 12.5,
    level: 'high',
    observedAt: nowMs - 4 * 60_000,
  });
  const card = describeEntity(
    null,
    { layerId: 'gnss-integrity', id: record.id, record },
    { nowMs },
  );
  assert.equal(card.kind, 'GNSS area');
  assert.equal(card.title, 'Sampled GNSS area');
  assert.deepEqual(card.headline, ['lowAccuracyPct', 'scoreBand']);
  const shown = Object.fromEntries(
    card.facts.map((fact) => [fact.field, [fact.label, fact.value]]),
  );
  assert.deepEqual(shown.lowAccuracyPct, ['Low-accuracy score', '12.5%']);
  assert.deepEqual(shown.scoreBand, ['Band', '> 10%']);
  assert.deepEqual(shown.sampledAircraft, ['Aircraft sampled', '24']);
  assert.deepEqual(shown.lowAccuracyAircraft, ['Reporting low accuracy', '4']);
  assert.deepEqual(shown.h3Cell, ['H3 cell', '842a107ffffffff']);
  assert.deepEqual(shown.sampleWindowMin, ['Sample window', '30 min']);
  assert.equal(card.source, 'adsb.lol');
  assert.equal(card.observedAgeMs, 4 * 60_000, 'its age, as last sampled');
  assert.equal(card.key, 'gnss-integrity:842a107ffffffff');
});

test('a GhostMaps report card hides its raw product id and lists its description lines', () => {
  const record = {
    id: 'cip:0',
    product: 'cip',
    map: 'Intel Picture',
    name: 'Strike',
    folder: 'Kinetic',
    lat: 48.5,
    lon: 35.1,
  };
  Object.defineProperty(record, 'details', {
    get: () => [
      { label: 'Date Of Event', value: '11/3/2026' },
      { label: '', value: 'Reported near the bridge.' },
    ],
  });
  const card = describeEntity(null, {
    layerId: 's2-ghostmaps',
    id: record.id,
    record,
  });
  assert.equal(
    card.facts.some(({ field }) => field === 'product'),
    false,
    'no raw product id',
  );
  assert.ok(card.facts.some(({ field }) => field === 'map'));
  assert.deepEqual(
    card.facts
      .filter(({ field }) => field.startsWith('details:'))
      .map(({ label, value }) => [label, value]),
    [
      ['Date Of Event', '11/3/2026'],
      ['Details', 'Reported near the bridge.'],
    ],
  );
});

test('a generated list title is searchable', async () => {
  const rec = { id: '406123', lat: 1, lon: 2 };
  assert.equal(listTitle('flights', rec).title, 'Aircraft');
  assert.equal(recordMatches(rec, 'aircraft', 'Flights', 'flights'), true);
  try {
    await setLocale('de');
    assert.equal(recordMatches(rec, 'flugzeug', 'Flights', 'flights'), true);
  } finally {
    await setLocale('en');
  }
});

test('numeric transit fleet labels stay distinct', () => {
  const records = [
    { id: '417', label: '417', key: 'feed:v1', lat: 30.2, lon: -97.7 },
    { id: '418', label: '418', key: 'feed:v2', lat: 30.3, lon: -97.7 },
  ];
  const m = manager({ transit: { name: 'Transit', records } });
  const rows = records.map((r) => listTitle('transit', r).title);
  const cards = [
    describeEntity(m, {
      layerId: 'transit',
      id: 'feed:v1',
      lat: 30.2,
      lon: -97.7,
    }).title,
    describeEntity(m, {
      layerId: 'transit',
      id: 'feed:v2',
      lat: 30.3,
      lon: -97.7,
    }).title,
  ];

  assert.deepEqual(rows, ['417', '418']);
  assert.deepEqual(cards, ['417', '418']);
});

test('an unnamed AIS vessel row keeps its MMSI', () => {
  const record = {
    id: '211331640',
    mmsi: '211331640',
    vesselId: '211331640',
    lat: 54,
    lon: 10,
  };
  assert.equal(listTitle('ais-live-vessels', record).title, '211331640');
});

test('an aircraft with an all-digit ICAO24 keeps it in its row and card', () => {
  const record = { id: '406543', icao24: '406543', lat: 51, lon: 0 };
  const card = describeEntity(
    manager({ flights: { name: 'Live Flights', records: [record] } }),
    { layerId: 'flights', id: '406543' },
  );
  assert.equal(card?.title, '406543');
  assert.equal(listTitle('flights', record).title, '406543');
});

test('compass point follows the language', async () => {
  const fact = formatFact('directionDeg', 225);
  try {
    await setLocale('fr');
    const fr = sayWords(fact.words, fact.value);
    await setLocale('es');
    const es = sayWords(fact.words, fact.value);

    assert.match(fr, /SO/);
    assert.match(es, /SO/);
  } finally {
    await setLocale('en');
  }
});

test('perimeter cause/behavior/complexity translate', async () => {
  try {
    await setLocale('de');
    const out = [
      'cause:Human',
      'behavior:Moderate',
      'complexity:Type 3 Incident',
    ].map((p) => {
      const [f, v] = p.split(':');
      const fact = formatFact(f, v);
      return sayWords(fact.words, fact.value);
    });

    assert.deepEqual(out, ['Mensch', 'Mäßig', 'Einsatz Typ 3']);
  } finally {
    await setLocale('en');
  }
});

test('nearest-first breakdown covers every counted vessel', () => {
  const records = [];
  for (let i = 0; i < 100; i++)
    records.push({
      id: 'c' + i,
      mmsi: String(200000000 + i),
      shipType: 70,
      lat: 0.001 * (i % 10),
      lon: 0.001 * Math.floor(i / 10),
    });
  for (let i = 0; i < 50; i++)
    records.push({
      id: 't' + i,
      mmsi: String(300000000 + i),
      shipType: 80,
      lat: 0.5 + 0.001 * i,
      lon: 0.5,
    });
  const m = manager({ 'ais-live-vessels': { name: 'Vessels', records } });
  const row = m.layers.get('ais-live-vessels');
  const rect = { west: -1, east: 1, south: -1, north: 1 };
  const g = viewSummaryForLayer(
    m,
    row,
    rect,
    { lat: 0, lon: 0 },
    {
      perLayer: 100,
      breakdown: true,
      inspector: {
        nearestOnly: true,
        snapshot: { source: null, points: records },
      },
    },
  );
  const total = (g.breakdown?.splits?.[0]?.parts || []).reduce(
    (s, p) => s + p.count,
    0,
  );

  assert.equal(g.count, 150);
  assert.equal(total, 150);
});

test('a card carries the box round its outline and when it was mapped', () => {
  const square = (west, south, side) => [
    [west, south],
    [west + side, south],
    [west + side, south + side],
    [west, south + side],
    [west, south],
  ];
  // A drawn area: a data centre's two buildings, one across the dateline.
  const site = {
    id: 'dc',
    name: 'DC',
    lat: 0,
    lon: 179.95,
    [CONTEXT_AREA]: [[square(179.9, 0, 0.05)], [square(-179.98, 0.02, 0.01)]],
  };
  // A mapped installation: its footprint from the layer's own record.
  const { methods: installations } = createInstallationControls({
    state: {
      enabled: true,
      records: [],
      recordById: new Map([
        [
          'osm:way/7',
          {
            id: 'osm:way/7',
            kind: 'installation',
            footprint: square(20, 10, 0.02),
          },
        ],
      ]),
    },
    services: {},
    parts: {},
    source: {},
  });
  const layers = new Map(
    Object.entries({
      'local-datacenters': { records: [site, { id: 'bare', lat: 1, lon: 1 }] },
      'military-installations': {
        records: [{ id: 'osm:way/7', name: 'Fort', lat: 10.01, lon: 20.01 }],
        contextOutline: installations.contextOutline,
      },
      'fire-perimeters': {
        records: [{ id: 'F', name: 'F Fire', lat: 35, lon: -108 }],
        contextOutline: (record) =>
          record.id === 'F'
            ? { area: [[square(-108, 35, 0.1)]], at: 1234 }
            : null,
      },
    }).map(([id, { records, ...module }]) => [
      id,
      {
        id,
        enabled: true,
        module: { getAnalystRecords: () => records, ...module },
      },
    ]),
  );
  const dm = {
    layers,
    isEnabled: () => true,
    getAll: () => [...layers.values()],
  };
  const outline = (layerId, id) => describeEntity(dm, { layerId, id }).outline;
  const close = (actual, expected) =>
    Object.entries(expected).every(([key, value]) =>
      value === null
        ? actual[key] === null
        : Math.abs(actual[key] - value) < 1e-9,
    );
  const dc = outline('local-datacenters', 'dc');
  assert.ok(
    close(dc, { west: 179.9, south: 0, east: -179.97, north: 0.05, at: null }),
    JSON.stringify(dc),
  );
  assert.equal(outline('local-datacenters', 'bare'), null);
  assert.ok(
    close(outline('military-installations', 'osm:way/7'), {
      west: 20,
      south: 10,
      east: 20.02,
      north: 10.02,
      at: null,
    }),
  );
  assert.ok(
    close(outline('fire-perimeters', 'F'), {
      west: -108,
      south: 35,
      east: -107.9,
      north: 35.1,
      at: 1234,
    }),
  );
});

test('an aircraft card keeps the height it is drawn at for the camera, not as a fact', () => {
  const data = manager({
    flights: {
      name: 'Live Flights',
      records: [
        {
          id: 'HLJ631',
          icao24: 'a00001',
          callsign: 'HLJ631',
          lat: 1,
          lon: 1,
          onGround: false,
          altitudeM: null,
          renderAltitudeM: 10000,
        },
      ],
    },
  });
  const card = describeEntity(data, { layerId: 'flights', id: 'a00001' });
  assert.equal(card.altitudeM, null);
  assert.equal(card.renderAltitudeM, 10000);
  assert.equal(
    card.facts.some((fact) => /render/i.test(fact.label)),
    false,
  );
});

test('a sky-only view counts an airborne aircraft with no reported altitude at the height it is drawn at', () => {
  const skyFrustum = {
    position: fromDegrees(0, 0, 100),
    direction: { x: 1, y: 0, z: 0 },
    right: { x: 0, y: 1, z: 0 },
    up: { x: 0, y: 0, z: 1 },
    tanX: 1,
    tanY: 1,
  };
  const data = manager({
    flights: {
      name: 'Live Flights',
      records: [
        {
          id: 'HLJ631',
          icao24: 'a00001',
          callsign: 'HLJ631',
          lat: 0,
          lon: 0.01,
          onGround: false,
          altitudeM: null,
          renderAltitudeM: 10000,
        },
      ],
    },
  });
  const result = viewSummaryForLayer(
    data,
    data.layers.get('flights'),
    null,
    { lat: 0, lon: 0 },
    { hemisphere: true, skyFrustum, includeEmpty: true },
  );
  assert.equal(result.count, 1);
});

test('a sky-only view from an eye below the ellipsoid counts the aircraft in it', () => {
  const pose = poseAt(40.75, -73.98, -31, 0, 20);
  const tanY = Math.tan(pose.fovy / 2);
  const skyFrustum = { ...pose, tanY, tanX: tanY * pose.aspectRatio };
  const at = (id, lat) => ({
    id,
    icao24: id,
    lat,
    lon: -73.98,
    onGround: false,
    altitudeM: 10000,
  });
  const data = manager({
    flights: {
      name: 'Live Flights',
      records: [at('a00001', 41), at('a00002', 40.5)],
    },
  });
  const result = viewSummaryForLayer(
    data,
    data.layers.get('flights'),
    null,
    { lat: 40.75, lon: -73.98 },
    { hemisphere: true, skyFrustum, includeEmpty: true },
  );
  assert.deepEqual(
    result.items.map((item) => item.identity.id),
    ['a00001'],
  );
});

test('what each layer has inside an outline: most first, none left out, off layers not read', () => {
  const square = {
    type: 'Polygon',
    coordinates: [
      [
        [4, 51],
        [4.1, 51],
        [4.1, 51.1],
        [4, 51.1],
        [4, 51],
      ],
    ],
  };
  const layers = manager({
    vessels: {
      name: 'Vessels',
      records: [
        { mmsi: '1', lat: 51.05, lon: 4.05 },
        { mmsi: '2', lat: 51.02, lon: 4.08 },
        { mmsi: '3', lat: 52, lon: 4.05 },
      ],
    },
    cameras: { name: 'Cameras', records: [{ id: 'c', lat: 51.01, lon: 4.01 }] },
    rail: { name: 'Rail', records: [{ id: 'r', lat: 50, lon: 4 }] },
    quakes: { name: 'Quakes', records: [{ id: 'q', lat: 51.05, lon: 4.05 }] },
  });
  layers.layers.get('quakes').enabled = false;
  assert.deepEqual(layerCountsInside(layers, square), {
    on: 3,
    rows: [
      { layerId: 'vessels', name: 'Vessels', count: 2 },
      { layerId: 'cameras', name: 'Cameras', count: 1 },
    ],
  });
  const multi = { type: 'MultiPolygon', coordinates: [square.coordinates] };
  assert.equal(layerCountsInside(layers, multi).rows[0].count, 2);
  assert.deepEqual(
    layerCountsInside(layers, square, {
      shownLayerName: (name) => `<${name}>`,
    }).rows.map((row) => row.name),
    ['<Vessels>', '<Cameras>'],
  );
  assert.deepEqual(
    layerCountsInside(layers, { type: 'LineString', coordinates: [] }),
    { on: 3, rows: [] },
  );
  assert.deepEqual(layerCountsInside(layers, null), { on: 3, rows: [] });
});

test('area records count inside an outline, once per record when any of its places is', () => {
  const square = {
    type: 'Polygon',
    coordinates: [
      [
        [30, 50],
        [31, 50],
        [31, 51],
        [30, 51],
        [30, 50],
      ],
    ],
  };
  const layers = manager({
    news: {
      name: 'News',
      records: [
        // Its own place is outside; another of its places is inside.
        {
          id: 'roundup',
          lat: 46.5,
          lon: 30.7,
          positions: [
            { lat: 46.5, lon: 30.7 },
            { lat: 50.4, lon: 30.5 },
          ],
        },
        // Both places inside: still one report.
        {
          id: 'twice',
          lat: 50.2,
          lon: 30.2,
          positions: [
            { lat: 50.2, lon: 30.2 },
            { lat: 50.6, lon: 30.8 },
          ],
        },
        {
          id: 'away',
          lat: 46.5,
          lon: 30.7,
          positions: [{ lat: 46.5, lon: 30.7 }],
        },
      ],
    },
  });
  // News gives area records and no analyst records, as the layer does.
  const news = layers.layers.get('news');
  const records = news.module.getAnalystRecords();
  news.module = { getAnalystRecords: () => [], getAreaRecords: () => records };
  assert.deepEqual(layerCountsInside(layers, square).rows, [
    { layerId: 'news', name: 'News', count: 2 },
  ]);
});

function viewportIds(pose, id, records, framed = true) {
  const { rect, center, eye, heightM, frustum } = viewOf(pose);
  const data = manager({ [id]: { name: id, records } });
  const result = viewSummaryForLayer(data, data.layers.get(id), rect, center, {
    frame: framed ? frustum : null,
    clipViewport: true,
    hemisphere: false,
    includeEmpty: true,
    eye,
    heightM,
  });
  return result.items.map((item) => item.identity.id);
}

test('a frame decides membership where the rectangle would drop it', () => {
  const pose = poseAt(60, 10, 50000, 135, -35);
  const points = [{ id: 'south', lat: 59.43, lon: 11.13 }];
  assert.deepEqual(viewportIds(pose, 'earthquakes', points), ['south']);
  assert.deepEqual(viewportIds(pose, 'earthquakes', points, false), []);
});

test('a frame decides membership across the antimeridian', () => {
  const pose = poseAt(0, 179.5, 800000, 90, -60);
  const air = [
    { id: 'air', lat: 0, lon: -158, altitudeM: 10000, onGround: false },
  ];
  const ground = [
    { id: 'inside', lat: -9, lon: -172 },
    { id: 'outside', lat: 0, lon: -160 },
  ];
  assert.deepEqual(viewportIds(pose, 'flights', air), []);
  assert.deepEqual(viewportIds(pose, 'earthquakes', ground), ['inside']);
  assert.deepEqual(viewportIds(pose, 'flights', air, false), ['air']);
  assert.deepEqual(viewportIds(pose, 'earthquakes', ground, false), [
    'outside',
  ]);
});

test('below globe height a frame replaces the hemisphere stand-in', () => {
  const pose = poseAt(0, 0, 5e6);
  const points = [{ id: 'north', lat: 45, lon: 0 }];
  assert.deepEqual(viewportIds(pose, 'earthquakes', points), []);
  assert.deepEqual(viewportIds(pose, 'earthquakes', points, false), ['north']);
});
