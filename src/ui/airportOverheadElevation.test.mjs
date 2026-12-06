import test from 'node:test';
import assert from 'node:assert/strict';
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
