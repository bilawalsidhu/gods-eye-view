import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BUFFER_LIMITS,
  bufferProblem,
  bufferStart,
  bufferStops,
  bufferable,
  shrinkRoomKm,
} from './bufferRules.js';

const KM_PER_DEG = 111.32;

/** A drawn square `side` km wide centred on (lat, lon), by its corners. */
function squareArea(lat, lon, side) {
  const dLat = side / 2 / KM_PER_DEG;
  const dLon = side / 2 / (KM_PER_DEG * Math.cos((lat * Math.PI) / 180));
  return {
    kind: 'aoi',
    geometry: 'polygon',
    positions: [
      { lat: lat - dLat, lon: lon - dLon },
      { lat: lat - dLat, lon: lon + dLon },
      { lat: lat + dLat, lon: lon + dLon },
      { lat: lat + dLat, lon: lon - dLon },
    ],
  };
}

const DEF = { buffers: true };

test('an area, a line and a point take a buffer; the view and an item do not', () => {
  assert.equal(bufferable(DEF, { kind: 'aoi', geometry: 'polygon' }), 'polygon');
  assert.equal(bufferable(DEF, { kind: 'aoi', geometry: 'line' }), 'line');
  assert.equal(bufferable(DEF, { kind: 'aoi', geometry: 'point' }), 'point');
  assert.equal(bufferable(DEF, { kind: 'scene' }), null);
  assert.equal(bufferable({ buffers: false }, { kind: 'aoi', geometry: 'point' }), null);
});

test('a point, like a line, only grows', () => {
  assert.deepEqual(BUFFER_LIMITS.point, [0, 50]);
  assert.equal(bufferProblem(2, 'point'), null);
  assert.match(bufferProblem(-1, 'point'), /0 to 50 km/);
});

test('an area offers −5 … +50 km with None; a line and a point start at +1 km, with no None', () => {
  assert.deepEqual(bufferStops('polygon', 20), [-5, -2, -1, 0, 1, 2, 5, 10, 25, 50]);
  assert.deepEqual(bufferStops('line'), [0.5, 1, 2, 5, 10, 25, 50]);
  assert.deepEqual(bufferStops('point'), [0.5, 1, 2, 5, 10, 25, 50]);
  assert.equal(bufferStart('polygon'), 0);
  assert.equal(bufferStart('line'), 1);
  assert.equal(bufferStart('point'), 1);
});

test('shrink stops that would swallow the area drop out: a 3 km pond keeps −1 km', () => {
  const pond = shrinkRoomKm(squareArea(39, -120, 3));
  assert.ok(Math.abs(pond - 1.5) < 0.05, `a 3 km square has 1.5 km to shrink, not ${pond}`);
  assert.deepEqual(bufferStops('polygon', pond), [-1, 0, 1, 2, 5, 10, 25, 50]);
  const lake = shrinkRoomKm(squareArea(39, -120, 16));
  assert.deepEqual(bufferStops('polygon', lake), [-5, -2, -1, 0, 1, 2, 5, 10, 25, 50]);
  // A shrink of exactly half the width leaves nothing either.
  assert.deepEqual(bufferStops('polygon', 2), [-1, 0, 1, 2, 5, 10, 25, 50]);
  assert.deepEqual(bufferStops('polygon', 0.4), [0, 1, 2, 5, 10, 25, 50]);
});

test('an area of unknown size keeps every stop; a run that swallows it is still refused', () => {
  assert.deepEqual(bufferStops('polygon', null), [-5, -2, -1, 0, 1, 2, 5, 10, 25, 50]);
  assert.equal(shrinkRoomKm({ kind: 'aoi', geometry: 'polygon', positions: [] }), null);
  assert.equal(shrinkRoomKm({ kind: 'aoi', geometry: 'line', positions: [{ lat: 0, lon: 0 }, { lat: 1, lon: 1 }] }), null);
});

test('an outline with a hole has less room than its outer ring', () => {
  const outer = squareArea(39, -120, 10).positions.map(({ lat, lon }) => [lon, lat]);
  const inner = squareArea(39, -120, 6).positions.map(({ lat, lon }) => [lon, lat]);
  const ring = (points) => [...points, points[0]];
  const solid = shrinkRoomKm({ kind: 'aoi', geometry: 'polygon', outline: { type: 'Polygon', coordinates: [ring(outer)] } });
  const holed = shrinkRoomKm({ kind: 'aoi', geometry: 'polygon', outline: { type: 'Polygon', coordinates: [ring(outer), ring(inner)] } });
  assert.ok(Math.abs(solid - 5) < 0.1, `solid ${solid}`);
  // (100 − 36) km² over (40 + 24) km of edge: 2 km of room.
  assert.ok(Math.abs(holed - 2) < 0.1, `holed ${holed}`);
});
