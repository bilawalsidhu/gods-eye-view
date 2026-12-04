import test from 'node:test';
import assert from 'node:assert/strict';
import {
  contextLine,
  footprintGroundDistance,
  linePointWithinRadius,
  linePointInRect,
  linePointNearestFootprint,
} from './contextGeometry.js';
import { greatCircleKm } from '../geoDistance.js';

test('out-of-range vertices are excluded from rectangle and radius queries', () => {
  const path = contextLine([
    { lat: 0, lon: 181 },
    { lat: 91, lon: 0 },
  ]);
  assert.deepEqual(path.points(), []);
  const center = { lat: 0, lon: 0 };
  assert.equal(
    linePointInRect([path], { west: -1, east: 1, south: -1, north: 1 }, center),
    null,
  );
  assert.equal(linePointWithinRadius([path], center, 100), null);
});

test('spherical clipping uses the valid segment of a path with an out-of-range longitude', () => {
  const from = { lat: 0, lon: -2 };
  const to = { lat: 0, lon: 2 };
  const path = contextLine([from, { lat: 0, lon: 1e10 }, to]);
  assert.deepEqual(path.points(), [from, to]);

  const center = { lat: 0, lon: 0 };
  const point = linePointInRect(
    [path],
    { west: -1, east: 1, south: -1, north: 1 },
    center,
    true,
  );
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

test('refining a long line to the view edge stops at its budget', () => {
  const line = contextLine(
    Array.from({ length: 20_001 }, (_, i) => ({ lat: 1, lon: i * 0.001 })),
  );
  let calls = 0;
  const distanceToFootprint = (p) => {
    calls++;
    return greatCircleKm(p, { lat: 0, lon: p.lon });
  };
  const result = linePointNearestFootprint(
    [line],
    distanceToFootprint,
    Infinity,
    () => 0,
    { left: 10_000 },
  );
  assert.ok(calls <= 10_100, `distance calls: ${calls}`);
  assert.ok(result.at);
  assert.ok(Math.abs(result.at.lat - 1) < 1e-9);
  assert.ok(
    Math.abs(
      result.km - greatCircleKm({ lat: 1, lon: 0 }, { lat: 0, lon: 0 }),
    ) < 0.01,
  );
});
