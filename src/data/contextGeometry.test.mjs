import test from 'node:test';
import assert from 'node:assert/strict';
import {
  contextLine,
  footprintGroundDistance,
  linePointWithinRadius,
  linePointInRect,
} from './contextGeometry.js';

test('out-of-range vertices are excluded from rectangle and radius queries', () => {
  const path = contextLine([
    { lat: 0, lon: 181 },
    { lat: 91, lon: 0 },
  ]);
  assert.deepEqual(path.points(), []);
  const start = performance.now();
  const center = { lat: 0, lon: 0 };
  assert.equal(
    linePointInRect([path], { west: -1, east: 1, south: -1, north: 1 }, center),
    null,
  );
  assert.equal(linePointWithinRadius([path], center, 100), null);
  assert.ok(performance.now() - start < 250);
});

test('spherical clipping uses the valid segment of a path with an out-of-range longitude', () => {
  const from = { lat: 0, lon: -2 };
  const to = { lat: 0, lon: 2 };
  const path = contextLine([from, { lat: 0, lon: 1e10 }, to]);
  assert.deepEqual(path.points(), [from, to]);

  const center = { lat: 0, lon: 0 };
  const start = performance.now();
  const point = linePointInRect(
    [path],
    { west: -1, east: 1, south: -1, north: 1 },
    center,
    true,
  );
  assert.ok(performance.now() - start < 250);
  assert.equal(point.lat, 0);
  assert.ok(Math.abs(point.lon) < 0.001);
});

test('a line point in the rectangle is the nearest one the visibility test accepts', () => {
  const paths = [
    contextLine([
      { lat: 0, lon: -1 },
      { lat: 0, lon: 1 },
    ]),
  ];
  const rect = { west: -1, east: 1, south: -1, north: 1 };
  const nearest = (visible) =>
    linePointInRect(paths, rect, { lat: 0.5, lon: 0 }, false, visible);
  const point = nearest((at) => at.lon > 0.4);
  assert.ok(point.lon > 0.4 && point.lon < 0.41);
  assert.equal(
    nearest(() => false),
    null,
  );
});

test('a point on the far side of the globe is not inside the view footprint', () => {
  const eye = { lat: 36, lon: -118 };
  const corners = [
    { lat: 56, lon: -143 },
    { lat: 56, lon: -93 },
    { lat: 16, lon: -98 },
    { lat: 16, lon: -138 },
  ];
  const distance = footprintGroundDistance(corners, eye, 3_000_000);
  assert.ok(distance, 'a footprint distance function');
  assert.equal(distance(eye), 0, 'the centre is inside');
  const nearOutside = distance({ lat: 14, lon: -118 });
  assert.ok(
    nearOutside > 0 && nearOutside < 1000,
    `near exterior point ${nearOutside}`,
  );
  const antipode = distance({ lat: -36, lon: 62 });
  const pariaman = distance({ lat: -0.62, lon: 100.12 });
  assert.ok(antipode > 5000, `antipode is ${antipode} km from the view`);
  assert.ok(pariaman > 5000, `Pariaman is ${pariaman} km from the view`);
});
