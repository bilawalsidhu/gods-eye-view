import assert from 'node:assert/strict';
import test from 'node:test';
import { drawnScopeOf, runScopes } from '../app/workflows.js';
import { placeOf, placePoints } from './place.js';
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

test('a place’s ground is its outline’s hull or its box’s corners; a pin or a bare item has none', () => {
  const sorted = (points) =>
    [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const shape = (geometry, positions) =>
    placeOf({
      kind: 'aoi',
      geometry,
      positions: positions.map(([lon, lat]) => ({ lat, lon })),
    });
  // A freehand area's inner points add nothing across a track.
  assert.deepEqual(
    sorted(
      placePoints(
        shape('polygon', [
          [10, 50],
          [10.5, 50.2],
          [11, 50],
          [11, 51],
          [10.5, 50.5],
          [10, 51],
        ]),
      ),
    ),
    [
      [10, 50],
      [10, 51],
      [11, 50],
      [11, 51],
    ],
  );
  // A straight line folds to its two ends; a bent one keeps its bend.
  assert.deepEqual(
    sorted(
      placePoints(
        shape('line', [
          [0, 0],
          [1, 1],
          [2, 2],
        ]),
      ),
    ),
    [
      [0, 0],
      [2, 2],
    ],
  );
  assert.equal(
    placePoints(
      shape('line', [
        [0, 0],
        [1, 2],
        [2, 0],
      ]),
    ).length,
    3,
  );
  assert.deepEqual(placePoints(shape('point', [[5, 5]])), []);
  // The view and a site: their box's corners, over ±180° too.
  assert.deepEqual(
    sorted(
      placePoints(
        placeOf({
          kind: 'scene',
          bounds: { west: 178, south: -18, east: -179, north: -16 },
        }),
      ),
    ),
    [
      [-179, -18],
      [-179, -16],
      [178, -18],
      [178, -16],
    ],
  );
  const site = {
    kind: 'entity',
    layer: 'bases',
    id: '7',
    position: { lat: 1, lon: 2 },
    bounds: { west: 1.9, south: 0.9, east: 2.1, north: 1.1 },
  };
  assert.equal(placePoints(placeOf(site)).length, 4);
  assert.deepEqual(
    placePoints(placeOf({ ...site, bounds: undefined })),
    [],
    'an item with no outline is its point',
  );
  assert.deepEqual(placePoints(null), []);
});

test('a box half the world wide or more, or reaching a pole, has no outline to judge by: the circle stands in', () => {
  const box = (west, south, east, north) => ({
    kind: 'item',
    bbox: { west, south, east, north },
  });
  // The whole-world view, and the view with the Arctic in it.
  assert.deepEqual(placePoints(box(-180, -90, 180, 90)), []);
  assert.deepEqual(placePoints(box(-180, 30, 180, 90)), []);
  // Wider than half the world, across the antimeridian too.
  assert.deepEqual(placePoints(box(-100, 10, 100, 50)), []);
  assert.deepEqual(placePoints(box(100, 10, 0, 50)), []);
  // A box short of both still has its four corners.
  assert.equal(placePoints(box(-10, 30, 40, 70)).length, 4);
  assert.equal(placePoints(box(170, 10, -170, 20)).length, 4);
});

test('a typed name finds the area you named so, with or without "the … area"', async () => {
  const { namedAreaOption } = await import('./placeScope.js');
  const area = (markId, name, extra = {}) => ({
    key: `drawn:${markId}`,
    markId,
    scope: { kind: 'aoi', geometry: 'polygon', name },
    ...extra,
  });
  const options = [
    area('docks', 'Docks'),
    area('ldn', 'London'),
    { key: 'view', scope: { kind: 'scene', name: 'This view' } },
  ];
  for (const said of ['London', 'london', ' London area ', 'the London area'])
    assert.equal(namedAreaOption(options, said)?.markId, 'ldn', said);
  // An area really called "Bay Area" keeps its whole name.
  assert.equal(
    namedAreaOption([area('bay', 'Bay Area')], 'bay area')?.markId,
    'bay',
  );
  assert.equal(namedAreaOption(options, 'Austin'), null);
  assert.equal(namedAreaOption(options, 'This view'), null, 'only your areas');
  // Two named alike: the one whose card is open, else the newest (listed first).
  const twice = [
    area('new', 'London'),
    area('old', 'London', { selected: true }),
  ];
  assert.equal(namedAreaOption(twice, 'London').markId, 'old');
  assert.equal(namedAreaOption(twice.slice(0, 1), 'London').markId, 'new');
});

test('"the … area" tries the name whole, without "the", then without "area"; isolates and accents do not count', async () => {
  const { namedAreaOption } = await import('./placeScope.js');
  const area = (markId, name) => ({
    key: `drawn:${markId}`,
    markId,
    scope: { kind: 'aoi', geometry: 'polygon', name },
  });
  const bay = [area('bay', 'Bay Area'), area('b', 'Bay')];
  assert.equal(namedAreaOption(bay, 'the Bay Area')?.markId, 'bay');
  assert.equal(
    namedAreaOption([area('h', 'The Hague')], 'the Hague area')?.markId,
    'h',
  );
  // Arabic and Hebrew default names wrap the number in isolates (t()).
  assert.equal(
    namedAreaOption([area('a1', 'منطقة ⁨1⁩')], 'منطقة 1')?.markId,
    'a1',
  );
  assert.equal(namedAreaOption([area('q', 'Québec')], 'Québec')?.markId, 'q');
});

test('"the drawn area" is a drawn shape: the selected one, else the newest shape before a pin; never an outline resolve_area drew', async () => {
  const { drawnOption } = await import('./placeScope.js');
  const shape = (key, markId, geometry = 'polygon', extra = {}) => ({
    key,
    markId,
    scope: { kind: 'aoi', geometry, name: markId },
    ...extra,
  });
  const yard = shape('drawn:yard', 'yard');
  const pin = shape('drawn', 'pin', 'point');
  assert.equal(drawnOption([pin, yard])?.markId, 'yard', 'a newer pin');
  assert.equal(drawnOption([pin])?.markId, 'pin', 'only a pin');
  assert.equal(
    drawnOption([{ ...pin, selected: true }, yard])?.markId,
    'pin',
    'a pin picked on purpose',
  );
  const paris = shape('area:paris', 'paris', 'polygon', { selected: true });
  assert.equal(drawnOption([paris, yard])?.markId, 'yard');
  assert.equal(drawnOption([paris]), null);
});

test('an outline of more points than a call takes arguments still gives its hull', () => {
  const ring = Array.from({ length: 250_000 }, (_, i) => {
    const angle = (i / 250_000) * 2 * Math.PI;
    return [20 + Math.cos(angle), 40 + Math.sin(angle)];
  });
  const points = placePoints(
    placeOf({
      kind: 'aoi',
      geometry: 'polygon',
      outline: { type: 'Polygon', coordinates: [[...ring, ring[0]]] },
    }),
  );
  assert.ok(points.length >= 3 && points.length <= 256, `${points.length}`);
  const north = Math.max(...points.map(([, lat]) => lat));
  assert.ok(Math.abs(north - 41) < 0.001, `north ${north}`);
});
