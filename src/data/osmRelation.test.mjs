// Distances between two kinds of OpenStreetMap place: the box to search for
// the other kind, and the nearest one to each place.
//
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { growBox, nearestPlace, nearestIsCertain } from './osmRelation.js';

const place = (id, lat, lon, name = null) => ({
  id,
  lat,
  lon,
  name,
  osmType: id.split('/')[0],
});

test('a box grows by the distance on every side, more degrees of longitude up north', () => {
  const [w, s, e, n] = growBox([10, 59, 11, 60], 10);
  assert.ok(s <= 59 - 10 / 111.32 && s > 58.9);
  assert.ok(n >= 60 + 10 / 111.32 && n < 60.1);
  const lonKm = 111.32 * Math.cos((60 * Math.PI) / 180);
  assert.ok(w <= 10 - 10 / lonKm && w > 9.8);
  assert.ok(e >= 11 + 10 / lonKm && e < 11.2);
});

test('a grown box wraps at the antimeridian and stops at the poles', () => {
  const [w, , e] = growBox([179, -17, 179.95, -16], 20);
  assert.ok(w > 178 && w < 179);
  assert.ok(e > -180 && e < -179.8, `crosses to ${e}`);
  const west = growBox([-179.95, -17, -179, -16], 20);
  assert.ok(west[0] > 179.8 && west[2] > -179);
  const crossing = growBox([179.5, -17, -179.5, -16], 20);
  assert.ok(crossing[0] > 179 && crossing[2] < -179);
  const pole = growBox([10, 89.95, 11, 90], 20);
  assert.deepEqual([pole[0], pole[2], pole[3]], [-180, 180, 90]);
});

test('the nearest place is found across the antimeridian', () => {
  const near = nearestPlace(place('node/1', -16.5, 179.99), [
    place('node/2', -16.5, 179.8),
    place('node/3', -16.5, -179.99, 'Across'),
  ]);
  assert.equal(near.place.name, 'Across');
  assert.ok(near.km > 2 && near.km < 2.3, `${near.km}`);
  assert.equal(nearestPlace(place('node/1', 0, 0), []), null);
});

test('a place is never its own neighbour, nor is its second mapping', () => {
  const self = place('node/1', 0, 0, 'Central');
  const outline = place('way/9', 0.0001, 0, 'Central');
  const other = place('node/2', 0.01, 0, 'Other');
  const near = nearestPlace(self, [self, outline, other], { sameKind: true });
  assert.equal(near.place.id, 'node/2');
  assert.equal(
    nearestPlace(self, [self, outline, other]).place.id,
    'way/9',
    'another kind of the same name next door is a real neighbour',
  );
});

test('a nearest place is certain only when it is closer than the searched edge', () => {
  const box = [0, 0, 1, 1];
  assert.equal(nearestIsCertain(place('node/1', 0.5, 0.5), 40, box), true);
  assert.equal(nearestIsCertain(place('node/1', 0.5, 0.95), 40, box), false);
  assert.equal(
    nearestIsCertain(place('node/1', 0.5, -179.9), 40, [179, 0, -179, 1]),
    true,
  );
});
