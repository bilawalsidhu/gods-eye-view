// Distances between two kinds of OpenStreetMap place: the box to search for
// the other kind, and the nearest one to each place.
//
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  coverBoxes,
  growBox,
  nearestAmong,
  searchedKm,
} from './osmRelation.js';
import { approxDistanceKm } from './approxDistance.js';

const nearestPlace = (from, others, options) =>
  nearestAmong(others)(from, options);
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

test('a place is searched around only as far as the nearest edge of the box', () => {
  const box = [0, 0, 1, 1];
  assert.ok(searchedKm(place('node/1', 0.5, 0.5), box) > 50);
  const edge = searchedKm(place('node/1', 0.5, 0.95), box);
  assert.ok(edge > 5.5 && edge < 5.57, `${edge}`);
  assert.ok(searchedKm(place('node/1', 0.5, -179.9), [179, 0, -179, 1]) > 50);
});

test('the nearest is the one a look at every place finds', () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const some = (n, prefix) =>
    Array.from({ length: n }, (_, i) =>
      place(`${prefix}/${i}`, random() * 20 - 10, random() * 20 - 10),
    );
  const others = some(400, 'node');
  const nearest = nearestAmong(others);
  for (const from of some(100, 'way')) {
    const least = Math.min(
      ...others.map((o) => approxDistanceKm(from.lat, from.lon, o.lat, o.lon)),
    );
    assert.equal(nearest(from).km, least);
  }
});

test('boxes cover what is wanted, in few and small pieces', () => {
  const options = { maxDeg2: 4, maxBoxes: 6 };
  const size = ([w, s, e, n]) => ((e - w + 360) % 360 || 360) * (n - s);
  const within = [-9.5, 37, -6.2, 42.1];
  const whole = coverBoxes([within], { within, ...options });
  assert.equal(whole.length, 5, '16.8 square degrees in five');
  assert.ok(whole.every((box) => size(box) <= 4));
  const total = whole.reduce((sum, box) => sum + size(box), 0);
  assert.ok(Math.abs(total - size(within)) < 1e-6, 'no gap, no overlap');
  // Two far corners take two small boxes, clipped to the area.
  const corners = [
    [-9.6, 36.9, -9.3, 37.1],
    [-6.4, 42, -6.1, 42.2],
  ];
  const sparse = coverBoxes(corners, { within, ...options });
  assert.equal(sparse.length, 2);
  const rounded = sparse.map((box) => box.map((v) => Math.round(v * 10) / 10));
  assert.deepEqual(rounded, [
    [-9.5, 37, -9.3, 37.1],
    [-6.4, 42, -6.2, 42.1],
  ]);
  assert.deepEqual(
    coverBoxes(corners, { within, touching: [[-7, 41, -6, 43]], ...options })
      .length,
    1,
  );
  assert.equal(
    coverBoxes([[-20, 30, 10, 60]], {
      within: [-20, 30, 10, 60],
      ...options,
    }),
    null,
  );
  assert.deepEqual(coverBoxes([], { within, ...options }), []);
  const across = coverBoxes([[179.5, -17, -179.5, -16]], {
    within: [179, -18, -179, -15],
    ...options,
  });
  assert.deepEqual(across, [[179.5, -17, -179.5, -16]]);
});
