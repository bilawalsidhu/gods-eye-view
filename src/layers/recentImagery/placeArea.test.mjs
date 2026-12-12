// src/layers/recentImagery/placeArea.test.mjs — the imagery area a
// workflow's place asks for: the view as it is, an item's outline or point,
// a drawn shape's box padded within the limits it fits, or why not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { areaForPlace } from './placeArea.js';
import { boxSideKm, tenMetreAllowed, validateBox } from './model.js';

const KM_PER_DEG_LAT = 111.32;
const place = (fields) => ({
  kind: 'shape',
  label: 'Area 1',
  bbox: null,
  outline: null,
  point: null,
  sourceId: null,
  crossesAntimeridian: false,
  ...fields,
});
// A box `widthKm` × `heightKm` centred on the equator at `lon`.
const boxKm = (widthKm, heightKm, lon = 10) => ({
  west: lon - widthKm / 2 / KM_PER_DEG_LAT,
  south: -heightKm / 2 / KM_PER_DEG_LAT,
  east: lon + widthKm / 2 / KM_PER_DEG_LAT,
  north: heightKm / 2 / KM_PER_DEG_LAT,
});
const shape = (bbox) =>
  place({ bbox, outline: { type: 'Polygon', coordinates: [] } });
const near = (actual, expected, message) =>
  assert.ok(
    Math.abs(actual - expected) <= 0.5,
    `${message}: ${actual} not within 0.5 of ${expected}`,
  );

test('a view keeps its box', () => {
  const bbox = { west: 4, south: 51, east: 5, north: 52 };
  assert.deepEqual(areaForPlace(place({ kind: 'view', bbox })), {
    how: 'view',
    box: bbox,
  });
});

test('an outlined item is a site', () => {
  const bbox = { west: 4, south: 51, east: 4.1, north: 51.1 };
  assert.deepEqual(
    areaForPlace(place({ kind: 'item', bbox, point: { lat: 51, lon: 4 } })),
    { how: 'site', outline: bbox },
  );
});

test('a point item is a pin', () => {
  assert.deepEqual(
    areaForPlace(place({ kind: 'item', point: { lat: 51.5, lon: 4.2 } })),
    { how: 'pin', lon: 4.2, lat: 51.5 },
  );
});

test('a drawn pin is a pin', () => {
  assert.deepEqual(
    areaForPlace(
      place({
        bbox: { west: 4.2, south: 51.5, east: 4.2, north: 51.5 },
        outline: { type: 'Point', coordinates: [4.2, 51.5] },
        point: { lat: 51.5, lon: 4.2 },
      }),
    ),
    { how: 'pin', lon: 4.2, lat: 51.5 },
  );
});

test('a 100 km square is padded 7.5 km a side', () => {
  const area = areaForPlace(shape(boxKm(100, 100)));
  assert.equal(area.how, 'shape');
  const { width, height } = boxSideKm(area.box);
  near(width, 115, 'width');
  near(height, 115, 'height');
});

test('a 190 km shape pads only up to 200 km', () => {
  const area = areaForPlace(shape(boxKm(190, 60)));
  const { width, height } = boxSideKm(area.box);
  near(width, 200, 'longer side');
  near(height, 70, 'shorter side, padded as much');
});

test('a 900 km shape pads only up to 1,000 km', () => {
  const area = areaForPlace(shape(boxKm(100, 900)));
  const { width, height } = boxSideKm(area.box);
  near(height, 1000, 'longer side');
  near(width, 200, 'shorter side, padded as much');
});

test('a north–south line gets width', () => {
  const area = areaForPlace(
    place({
      bbox: boxKm(0, 50),
      outline: { type: 'LineString', coordinates: [] },
    }),
  );
  const { width, height } = boxSideKm(area.box);
  near(width, 7.5, 'width');
  near(height, 57.5, 'height');
});

test('a shape over 1,000 km is refused', () => {
  const area = areaForPlace(shape(boxKm(1200, 100)));
  assert.equal(area.how, undefined);
  assert.match(area.refused, /^Area is 1,200 km wide · limit 1,000 km$/);
});

test('a shape across ±180° is refused', () => {
  const bbox = { west: 179, south: 0, east: -179, north: 1 };
  const area = areaForPlace({ ...shape(bbox), crossesAntimeridian: true });
  assert.equal(area.refused, 'Select one side of the dateline');
});

test('a view across ±180° keeps its box, as USE VIEW does', () => {
  const bbox = { west: 179, south: 0, east: -179, north: 1 };
  assert.deepEqual(
    areaForPlace(place({ kind: 'view', bbox, crossesAntimeridian: true })),
    { how: 'view', box: bbox },
  );
});

test('a place with no box or point is refused', () => {
  assert.equal(typeof areaForPlace(place({ kind: 'item' })).refused, 'string');
  assert.equal(typeof areaForPlace(null).refused, 'string');
});

test('an oversized view is refused as a View, as USE VIEW says it', () => {
  const area = areaForPlace({
    kind: 'view',
    bbox: { west: -110, south: 25, east: -90, north: 35 },
  });
  assert.match(area.refused, /^View is [\d,]+ km wide · limit 1,000 km$/);
});

test('a shape padded up to 200 km stays a 10 m box, also once shared', () => {
  for (let side = 186; side < 200; side += 0.37) {
    for (const [w, h] of [
      [side, 40],
      [40, side],
    ]) {
      const area = areaForPlace(shape(boxKm(w, h, 10 + side / 7)));
      assert.equal(tenMetreAllowed(area.box), true, `${w} × ${h} km`);
    }
  }
});

test('a shape padded up to 1,000 km is a valid box', () => {
  for (let side = 931; side < 1000; side += 3.1) {
    for (const [w, h] of [
      [side, 300],
      [300, side],
    ]) {
      const area = areaForPlace(shape(boxKm(w, h, 10 + side / 70)));
      assert.equal(validateBox(area.box).ok, true, `${w} × ${h} km`);
    }
  }
});

test('padding stops at the imagery latitude limit, north and south', () => {
  for (const [south, north] of [
    [84, 85],
    [-85, -84],
  ]) {
    const area = areaForPlace(shape({ west: 10, south, east: 20, north }));
    assert.equal(validateBox(area.box).ok, true, `${south}..${north}`);
    assert.ok(
      Math.abs(area.box.north) <= 85.0511 &&
        Math.abs(area.box.south) <= 85.0511,
      `${area.box.south}..${area.box.north} inside ±85.0511`,
    );
    assert.ok(
      area.box.south < Math.min(south, north) ||
        area.box.north > Math.max(south, north),
      'still padded on the side away from the pole',
    );
  }
});

test('a buffered shape is not padded again', () => {
  const bbox = boxKm(100, 100);
  const area = areaForPlace(shape(bbox), { padded: false });
  assert.equal(area.how, 'shape');
  const { width, height } = boxSideKm(area.box);
  near(width, 100, 'width');
  near(height, 100, 'height');
  assert.ok(
    'refused' in areaForPlace(shape(boxKm(100, 1100)), { padded: false }),
    'the size limit still holds',
  );
});
