import assert from 'node:assert/strict';
import test from 'node:test';
import { drawnScopeOf, runScopes } from '../app/workflows.js';
import { placeOf } from './place.js';
import { placeScope } from './placeScope.js';

test('the view is a place with its bounds and nothing else', () => {
  assert.deepEqual(
    placeOf({
      kind: 'scene',
      bounds: { west: 1, south: 2, east: 3, north: 4 },
      name: 'This view',
    }),
    {
      kind: 'view',
      label: 'This view',
      bbox: { west: 1, south: 2, east: 3, north: 4 },
      outline: null,
      point: null,
      sourceId: null,
      crossesAntimeridian: false,
    },
  );
  const pacific = placeOf({
    kind: 'scene',
    bounds: { west: 170, south: -10, east: -170, north: 10 },
  });
  assert.equal(
    pacific.crossesAntimeridian,
    true,
    'west past east runs over ±180°',
  );
});

test('an item is its position, with its site box when the card has an outline', () => {
  const card = (outline) => ({
    title: 'Ramstein',
    identity: {
      layerId: 'military-installations',
      id: 'r1',
      lat: 49.44,
      lon: 7.6,
    },
    ...(outline ? { outline } : {}),
  });
  const [bare] = runScopes({ card: card() });
  assert.deepEqual(placeOf(bare.scope), {
    kind: 'item',
    label: 'Ramstein',
    bbox: null,
    outline: null,
    point: { lat: 49.44, lon: 7.6 },
    sourceId: 'military-installations:r1',
    crossesAntimeridian: false,
  });
  const [site] = runScopes({
    card: card({ west: 7.5, south: 49.4, east: 7.7, north: 49.5, at: 3 }),
  });
  assert.deepEqual(site.scope.bounds, {
    west: 7.5,
    south: 49.4,
    east: 7.7,
    north: 49.5,
  });
  assert.deepEqual(placeOf(site.scope).bbox, {
    west: 7.5,
    south: 49.4,
    east: 7.7,
    north: 49.5,
  });
});

test('a drawn shape keeps its outline with every ring, its box and its mark', () => {
  const outer = [
    [0, 0],
    [4, 0],
    [4, 4],
    [0, 4],
    [0, 0],
  ];
  const hole = [
    [1, 1],
    [2, 1],
    [2, 2],
    [1, 1],
  ];
  const scope = drawnScopeOf({
    id: 'a1',
    type: 'area',
    manual: true,
    name: 'Yard',
    polygons: [
      [outer, hole],
      [
        [
          [10, 10],
          [11, 10],
          [11, 11],
          [10, 10],
        ],
      ],
    ],
  });
  assert.equal(scope.markId, 'a1');
  assert.equal(scope.outline.type, 'MultiPolygon');
  const place = placeOf(scope);
  assert.equal(place.kind, 'shape');
  assert.equal(place.label, 'Yard');
  assert.equal(place.sourceId, 'drawn:a1');
  assert.equal(place.point, null);
  assert.deepEqual(
    place.outline.coordinates[0],
    [outer, hole],
    'the hole stays a ring of its own',
  );
  assert.deepEqual(place.bbox, { west: 0, south: 0, east: 11, north: 11 });
  assert.equal(
    scope.positions.length,
    4 + 3,
    'positions still list the outer rings only',
  );
});

test('a pin is a point; a line its path; a scope without an outline is read from its positions', () => {
  const pin = placeOf(
    drawnScopeOf({
      id: 'p',
      type: 'pin',
      manual: true,
      name: 'Spot',
      anchor: { lat: 50, lon: 30 },
    }),
  );
  assert.deepEqual(pin.point, { lat: 50, lon: 30 });
  assert.deepEqual(pin.outline, { type: 'Point', coordinates: [30, 50] });
  assert.deepEqual(pin.bbox, { west: 30, south: 50, east: 30, north: 50 });
  const line = placeOf(
    drawnScopeOf({
      id: 'l',
      type: 'route',
      manual: true,
      name: 'Fence',
      path: [
        [0, 0],
        [1, 2],
      ],
    }),
  );
  assert.equal(line.outline.type, 'LineString');
  assert.deepEqual(line.bbox, { west: 0, south: 0, east: 1, north: 2 });
  // A scope from a voice command or an older run: positions only.
  const old = placeOf({
    kind: 'aoi',
    geometry: 'polygon',
    positions: [
      { lat: 0, lon: 0 },
      { lat: 1, lon: 0 },
      { lat: 1, lon: 1 },
    ],
  });
  assert.deepEqual(old.outline, {
    type: 'Polygon',
    coordinates: [
      [
        [0, 0],
        [0, 1],
        [1, 1],
        [0, 0],
      ],
    ],
  });
  assert.equal(old.sourceId, null);
});

test('no scope, or one of no known kind, is no place', () => {
  assert.equal(placeOf(null), null);
  assert.equal(placeOf({ kind: 'planet' }), null);
});

test('a found place over ±180° gets the narrow box, west > east; a drawn shape keeps its own', () => {
  const fiji = placeOf(
    placeScope({
      name: 'Fiji',
      latitude: -17,
      longitude: 178,
      extent: [177, -12, -178, -21],
    }),
  );
  assert.deepEqual(fiji.bbox, {
    west: 177,
    south: -21,
    east: -178,
    north: -12,
  });
  assert.equal(fiji.crossesAntimeridian, true);
  const wide = placeOf({
    kind: 'aoi',
    geometry: 'line',
    drawn: true,
    positions: [
      { lat: 0, lon: -100 },
      { lat: 1, lon: 100 },
    ],
    name: 'Line 1',
  });
  assert.deepEqual(wide.bbox, { west: -100, south: 0, east: 100, north: 1 });
  assert.equal(wide.crossesAntimeridian, false);
});
