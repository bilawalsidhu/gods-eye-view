// Nearby measures every loaded item each time the open item moves: only the
// rows it shows may have their whole record built.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLightPoints } from './lightPoints.js';
import { alertsNear, nearbyForLayer } from './entityContext.js';
import { footprintGroundDistance } from './contextGeometry.js';

const HERE = { lat: 10, lon: 20 };

/** Aircraft every 0.1 degrees north of HERE, the last without a position. */
const fleet = (count) =>
  Array.from({ length: count }, (_, i) => ({
    icao24: `a${i}`,
    id: `F${i}`,
    callsign: `F${i}`,
    lat: i === count - 1 ? null : HERE.lat + i * 0.1,
    lon: HERE.lon,
  }));

function layerOf(records, { light }) {
  const built = [];
  const byId = new Map(records.map((record) => [record.icao24, record]));
  const getNearbyRecords = createLightPoints({
    ids: () => byId.keys(),
    place(id, point) {
      const { lat, lon } = byId.get(id);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
      point.lat = lat;
      point.lon = lon;
      return true;
    },
    record(id) {
      built.push(id);
      return byId.get(id);
    },
  });
  const module = {
    getAnalystRecords: () => records,
    ...(light && { getNearbyRecords }),
  };
  const layer = { id: 'flights', name: 'Live Flights', enabled: true, module };
  const data = {
    layers: new Map([['flights', layer]]),
    isEnabled: () => true,
    getAll: () => [layer],
  };
  return { data, layer, built };
}

const read = ({ data, layer }, options) =>
  nearbyForLayer(data, layer, HERE, { deferred: true, ...options });

/** Distances from a view over a square about 11 N, not from HERE. */
const VIEW = footprintGroundDistance(
  [
    { lat: 11.4, lon: 19.5 },
    { lat: 11.4, lon: 20.5 },
    { lat: 10.9, lon: 20.5 },
    { lat: 10.9, lon: 19.5 },
  ],
  { lat: 11.15, lon: 20 },
  60_000,
);

const CASES = {
  'within a radius': { radiusKm: 50 },
  'with rows past the radius': { radiusKm: 25, beyond: 4 },
  'with the closest standing in': { radiusKm: 0.001, closestFallback: true },
  'with the closest of an empty radius': {
    radiusKm: -1,
    closestFallback: true,
  },
  'leaving out the open aircraft': { radiusKm: 50, excludeKey: 'flights:a1' },
  'leaving out an item of another layer': {
    radiusKm: 50,
    beyond: 4,
    excludeKey: 'satellites:25544',
  },
  'with a breakdown': { radiusKm: 50, breakdown: true },
  'for a search': { radiusKm: 500, query: 'f12' },
  'measured by a view': { radiusKm: 60, groundDistance: VIEW },
};

for (const [name, options] of Object.entries(CASES))
  test(`light points give the list whole records give, ${name}`, () => {
    const whole = read(layerOf(fleet(40), { light: false }), options);
    const light = read(layerOf(fleet(40), { light: true }), options);
    assert.ok(whole.items.length > 0);
    assert.deepEqual(light, whole);
  });

test('only the rows shown have their record built', () => {
  const near = layerOf(fleet(400), { light: true });
  const list = read(near, {
    radiusKm: 1000,
    limit: 3,
    beyond: 5,
    excludeKey: 'satellites:25544',
  });
  assert.ok(list.count > 80);
  assert.equal(near.built.length, 8);
});

test('the open item’s own layer builds no more to leave it out', () => {
  const near = layerOf(fleet(400), { light: true });
  const list = read(near, {
    radiusKm: 5,
    limit: 3,
    beyond: 5,
    excludeKey: 'flights:a0',
  });
  assert.equal(list.count, 0);
  assert.equal(list.beyond.length, 5);
  assert.ok(near.built.length <= 12, `${near.built.length} records built`);
});

test('a read cut short leaves the next one whole', () => {
  const { layer } = layerOf(fleet(10), { light: true });
  const { points } = layer.module.getNearbyRecords();
  for (const point of points) if (point.lat > 10.2) break;
  assert.equal([...points].length, 9);
});

/** Counts what a layer is asked for while its warnings are gathered. */
function warningLayer(id, module) {
  const asked = { all: 0 };
  const layer = {
    id,
    name: id,
    enabled: true,
    module: {
      ...module,
      getAnalystRecords() {
        asked.all++;
        return module.records;
      },
    },
  };
  return { layer, asked };
}

test('warnings come from a layer’s own warning records when it lists them', () => {
  const calm = { icao24: 'a1', callsign: 'CALM', lat: 10, lon: 20 };
  const mayday = {
    icao24: 'a2',
    callsign: 'MAYDAY',
    lat: 10.1,
    lon: 20,
    squawk: '7700',
  };
  const lost = { ...mayday, icao24: 'a3', lat: null };
  const records = [calm, mayday, lost];
  const alertsOf = (module) => {
    const { layer, asked } = warningLayer('flights', { records, ...module });
    const data = {
      layers: new Map([['flights', layer]]),
      isEnabled: () => true,
      getAll: () => [layer],
    };
    return { alerts: alertsNear(data, HERE), asked };
  };
  const whole = alertsOf({});
  const own = alertsOf({ getWarningRecords: () => [mayday, lost] });
  assert.equal(whole.alerts.length, 1);
  assert.deepEqual(own.alerts, whole.alerts);
  assert.equal(own.asked.all, 0);
  const failed = alertsOf({
    getWarningRecords() {
      throw new Error('records unavailable');
    },
  });
  assert.deepEqual(failed.alerts, whole.alerts, 'read from all its records');
});

test('layers whose records never carry a warning are not read for one', () => {
  for (const id of ['satellites', 'ais-live-vessels', 'local-firms']) {
    const { layer, asked } = warningLayer(id, { records: [] });
    alertsNear(
      {
        layers: new Map([[id, layer]]),
        isEnabled: () => true,
        getAll: () => [layer],
      },
      HERE,
    );
    assert.equal(asked.all, 0, id);
  }
});

test('a read stops at the number of items asked for', () => {
  const { layer, built } = layerOf(fleet(6), { light: true });
  const ids = (max) =>
    Array.from(layer.module.getNearbyRecords(max).points, ({ point }) => point);
  assert.deepEqual(ids(2), ['a0', 'a1']);
  assert.deepEqual(ids(), ['a0', 'a1', 'a2', 'a3', 'a4']);
  assert.deepEqual(built, []);
});
