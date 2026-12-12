import test from 'node:test';
import assert from 'node:assert/strict';
import { FlightRecords } from '../layers/flights/records.js';
import { mapAnalystRecord } from '../data/flights.js';
import { describeEntity } from '../data/entityContext.js';
import { aircraftOverheadTest } from './inspectorOverhead.js';
import {
  describePlace,
  overheadAnchorAltitudeM,
  placeIdentity,
} from './placeCard.js';

const airport = {
  ident: 'SLLP',
  name: 'El Alto',
  lat: -16.5,
  lon: -68.19,
  elevationFt: 3000 / 0.3048,
};

test("an airport card's Overhead looks up from its field, not sea level", () => {
  const card = describePlace(placeIdentity({ airport }));
  assert.equal(card.altitudeM, null, 'the pin stays on the ground');
  assert.ok(Math.abs(overheadAnchorAltitudeM(card) - 3000) < 1e-6);
  // ~10 km north at 3,500 m: ~2.9 degrees up from the field.
  const plane = { lat: -16.5 + 10 / 111.2, lon: -68.19 };
  const overhead = aircraftOverheadTest({
    lat: card.lat,
    lon: card.lon,
    altitudeM: overheadAnchorAltitudeM(card),
  });
  assert.equal(overhead(plane, 3500, false), false);
});

test('an item with its own altitude keeps it; a bare spot reads sea level', () => {
  assert.equal(
    overheadAnchorAltitudeM({ altitudeM: 900, groundAltitudeM: 3000 }),
    900,
  );
  assert.equal(
    overheadAnchorAltitudeM(describePlace(placeIdentity({ lat: 1, lon: 2 }))),
    0,
  );
  assert.equal(overheadAnchorAltitudeM(null), 0);
});

// A selected aircraft that reports only a GPS height must look up from that
// height, not from sea level: a contact 1 km below it is not overhead.
test('an aircraft with only a GPS height anchors its Overhead at the height it flies', () => {
  const store = new FlightRecords({
    geoidHeight: () => 0,
    cachedGroundFloor: () => null,
    floorAltitudeM: (altitude) => altitude,
    approxDistanceKm: () => 0,
    fleetModels: () => null,
  });
  store.geoidReady = true;
  const { meta } = store.receive(
    {
      id: 'abc123', reference: 'abc123', longitude: 0, latitude: 0,
      callsign: 'GPS1', baroAltitudeM: null, ellipsoidAltitudeM: 3000,
      onGround: false, speedMps: 120, courseDeg: 90, positionTimeMs: 1700000000000,
    },
    { viewerLatDeg: null, viewerLonDeg: null, trackedId: null, floorWarmPoints: [] },
  );
  meta.rawLat = 0;
  meta.rawLon = 0;
  const record = mapAnalystRecord('abc123', meta);
  const layers = new Map([
    ['flights', { id: 'flights', name: 'Live Flights', enabled: true, module: { getAnalystRecords: () => [record] } }],
  ]);
  const card = describeEntity(
    { layers, isEnabled: (id) => layers.get(id)?.enabled === true, getAll: () => [...layers.values()] },
    { layerId: 'flights', id: 'abc123' },
  );
  assert.ok(card, 'card');
  const anchor = overheadAnchorAltitudeM(card);
  const overhead = aircraftOverheadTest({ lat: 0, lon: 0, altitudeM: anchor });
  // 5 km east, 2,000 m: about 11° below the selected aircraft.
  const below = { lat: 0, lon: 5 / 111.32 };
  assert.equal(overhead(below, 2000, false), false);
  assert.equal(anchor, 3000);
});
