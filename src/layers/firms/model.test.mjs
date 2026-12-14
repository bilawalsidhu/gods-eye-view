import test from 'node:test';
import assert from 'node:assert/strict';
import { getLocale, setLocale } from '../../i18n/index.js';
import { createModel } from './model.js';
import { createFireAnchors, FIRE_ANCHOR_LIFT_M } from './anchors.js';
import { createGroundFloor } from '../../services/groundFloor.js';
import { createTerrainHeights } from '../../services/terrainHeights.js';
import { fromDegrees } from '../../geo/ellipsoid.js';

const HOUR_MS = 3600000;

test('a fire age that rounds to 48 hours reads in days, as 48 hours does', () => {
  const previousLocale = getLocale();
  const { formatAge, formatAgeLabel } = createModel({
    services: { anchors: {} },
  });
  try {
    setLocale('en');
    assert.equal(formatAge(47.4 * HOUR_MS), '47h');
    assert.equal(formatAge(47.5 * HOUR_MS), '2d');
    assert.equal(formatAge(47.6 * HOUR_MS), '2d');
    assert.equal(formatAge(48 * HOUR_MS), '2d');
    assert.equal(formatAgeLabel(47.4 * HOUR_MS), '47h');
    assert.equal(formatAgeLabel(47.5 * HOUR_MS), '2d');
    assert.equal(formatAgeLabel(47.6 * HOUR_MS), formatAgeLabel(48 * HOUR_MS));
    assert.equal(formatAgeLabel(48 * HOUR_MS), '2d');
  } finally {
    setLocale(previousLocale);
  }
});

test('both fire age formatters agree on invalid, sub-hour and multi-day ages', () => {
  const previousLocale = getLocale();
  const { formatAge, formatAgeLabel } = createModel({
    services: { anchors: {} },
  });
  try {
    setLocale('en');
    for (const format of [formatAge, formatAgeLabel]) {
      assert.equal(format(-1), '');
      assert.equal(format(Number.NaN), '');
      assert.equal(format(0.5 * HOUR_MS), '<1h');
      assert.equal(format(1 * HOUR_MS), '1h');
      assert.equal(format(72 * HOUR_MS), '3d');
    }
  } finally {
    setLocale(previousLocale);
  }
});

test('a fire sits at its floor read through its kept point, as through fireAnchorHeight; a floor that warms, or a fire that moves, moves it', async () => {
  const heights = new Map([['35.123,-118.456', 812.25]]);
  const terrain = createTerrainHeights({
    source: {
      async getHeights(chunk) {
        return chunk.map((p) => ({
          ellipsoid: heights.get(`${p.lat},${p.lon}`),
        }));
      },
    },
  });
  const floor = createGroundFloor({ terrain });
  // Reads by degrees, counted: a fire with a kept point makes none.
  let byDegrees = 0;
  const anchors = createFireAnchors({
    ...floor,
    cachedGroundFloor: (lat, lon) => {
      byDegrees += 1;
      return floor.cachedGroundFloor(lat, lon);
    },
    resolveGroundFloorCells: async () => true,
  });
  const { firePosition } = createModel({ services: { anchors } });
  const fire = { lat: 35.1232, lon: -118.4561 };
  // Cold: on the ellipsoid, as before.
  assert.deepEqual(
    { ...firePosition(fire) },
    { ...fromDegrees(fire.lon, fire.lat, 0) },
  );
  // Read through the point kept with it, not by its degrees.
  const point = fire._anchorPoint;
  assert.ok(point && point.lat === fire.lat && point.lon === fire.lon);
  const cold = firePosition(fire);
  assert.equal(
    firePosition(fire),
    cold,
    'the same point while nothing changes',
  );
  await terrain.resolveEllipsoidalGround([{ lat: 35.123, lon: -118.456 }]);
  const warm = firePosition(fire);
  assert.equal(
    anchors.fireAnchorHeight(fire.lat, fire.lon),
    812.25 + FIRE_ANCHOR_LIFT_M,
  );
  assert.deepEqual(
    { ...warm },
    { ...fromDegrees(fire.lon, fire.lat, 812.25 + FIRE_ANCHOR_LIFT_M) },
  );
  // A rendered-mesh reading for its cell wins, as it does for fireAnchorHeight.
  floor.reportMeshFloorCell(fire.lat, fire.lon, 820.5);
  assert.deepEqual(
    { ...firePosition(fire) },
    {
      ...fromDegrees(
        fire.lon,
        fire.lat,
        anchors.fireAnchorHeight(fire.lat, fire.lon),
      ),
    },
  );
  // Moved to a cold cell: read there, not at its old cell.
  fire.lat = 36.5;
  assert.deepEqual(
    { ...firePosition(fire) },
    { ...fromDegrees(fire.lon, 36.5, 0) },
  );
  assert.equal(byDegrees, 2, 'only the two checks above read by degrees');
  // A fire whose place is not a number is read as fireAnchorHeight reads it.
  const lost = { lat: Number.NaN, lon: 1 };
  assert.deepEqual(
    { ...firePosition(lost) },
    { ...fromDegrees(1, Number.NaN, 0) },
  );
  assert.equal(byDegrees, 3);
  // Read by another model, over another floor: a point of that floor's own.
  const other = createGroundFloor({ terrain });
  const otherAnchors = createFireAnchors({
    ...other,
    resolveGroundFloorCells: async () => true,
  });
  const before = fire._anchorPoint;
  createModel({ services: { anchors: otherAnchors } }).firePosition(fire);
  assert.notEqual(fire._anchorPoint, before);
});
