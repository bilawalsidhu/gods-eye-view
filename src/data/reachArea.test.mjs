// The area an aircraft can reach in a given time: its size, and a geometry
// that counts correctly over the date line and the poles.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REACH_MAX_KM,
  cleanReach,
  reachAircraftOf,
  reachPolygons,
  reachRadiusKm,
} from './reachArea.js';
import {
  multiPolygonAreaKm2,
  pointInPreparedArea,
  prepareArea,
} from './areaGeometry.js';
import { EARTH_RADIUS_KM, destinationPoint } from '../geoDistance.js';

const reach = (extra) =>
  cleanReach({
    place: 'Here',
    lat: 0,
    lon: 0,
    minutes: 60,
    by: 'jetliner',
    ...extra,
  });

test('an hour is the cruising speed; there and back is half of it', () => {
  assert.equal(reachRadiusKm(reach()), 850);
  assert.equal(reachRadiusKm(reach({ by: 'helicopter' })), 240);
  assert.equal(reachRadiusKm(reach({ by: 'light_aircraft' })), 220);
  assert.equal(reachRadiusKm(reach({ minutes: 120, roundTrip: true })), 850);
});

test('a reach that cannot be drawn is none', () => {
  assert.equal(cleanReach(null), null);
  assert.equal(reach({ by: 'walk' }), null, 'walking needs streets');
  assert.equal(reach({ minutes: 0 }), null);
  assert.equal(reach({ lat: 91 }), null);
  assert.equal(reach({ minutes: 60 * 24 }), null, `over ${REACH_MAX_KM} km`);
});

test('an aircraft class takes a speed only where one of the three fits', () => {
  for (const klass of [
    'airliner',
    'widebody',
    'quadjet',
    'regionaljet',
    'bizjet',
  ])
    assert.equal(reachAircraftOf(klass), 'jetliner', klass);
  assert.equal(reachAircraftOf('helicopter'), 'helicopter');
  assert.equal(reachAircraftOf('light'), 'light_aircraft');
  for (const klass of [
    'turboprop',
    'fastjet',
    'glider',
    'balloon',
    'unknown',
    null,
  ])
    assert.equal(reachAircraftOf(klass), null, String(klass));
});

// Points just inside and just outside, all the way round.
const PLACES = [
  ['Arusha', -3.37, 36.69],
  ['Fiji, over the date line', -17.76, 177.44],
  ['Adak, over it the other way', 51.88, -176.65],
  ['Longyearbyen, over the pole', 78.25, 15.47],
  ['the South Pole itself', -90, 0],
];
for (const [name, lat, lon] of PLACES)
  for (const minutes of [60, 180])
    test(`${minutes} min from ${name} holds what is within it`, () => {
      const at = reach({ lat, lon, minutes });
      const km = reachRadiusKm(at);
      const polygons = reachPolygons(at);
      const prepared = prepareArea(polygons);
      assert.equal(pointInPreparedArea(prepared, lat, lon), true, 'its centre');
      for (let bearing = 3; bearing < 360; bearing += 12)
        for (const [share, inside] of [
          [0.5, true],
          [0.99, true],
          [1.01, false],
        ]) {
          const p = destinationPoint(lat, lon, bearing, km * share * 1000);
          const wrapped = ((((p.lon + 180) % 360) + 360) % 360) - 180;
          assert.equal(
            pointInPreparedArea(prepared, p.lat, wrapped),
            inside,
            `${share} at ${bearing}°: ${p.lat}, ${wrapped}`,
          );
        }
      for (const [ring] of polygons)
        for (const [x, y] of ring)
          assert.ok(Math.abs(x) <= 180 && Math.abs(y) <= 90, `${x}, ${y}`);
      const cap =
        2 *
        Math.PI *
        EARTH_RADIUS_KM ** 2 *
        (1 - Math.cos(km / EARTH_RADIUS_KM));
      const area = multiPolygonAreaKm2(polygons);
      assert.ok(Math.abs(area / cap - 1) < 0.01, `${area} km², not ${cap}`);
      // What a consumer that reads only the box searches.
      const [west, south, east, north] = prepared.bbox;
      if (Math.abs(lat) + km / 111.2 >= 90) {
        assert.deepEqual([west, east], [-180, 180], 'every longitude');
        assert.equal(lat > 0 ? north : south, lat > 0 ? 90 : -90);
      } else if (polygons.length > 1)
        assert.ok(west > east, 'over the date line');
      else assert.ok(west < east);
    });
