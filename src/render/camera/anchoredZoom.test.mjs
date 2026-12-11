import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ANCHOR_RADIUS_PX,
  anchoredEye,
  anchoredStandoffM,
  anchoredZoomDistanceM,
  cesiumWheelDelta,
  cursorOnAnchor,
} from './anchoredZoom.js';

test('stand-off is ten seconds of motion, floored at the follow minimum', () => {
  assert.equal(anchoredStandoffM({}), 150);
  assert.equal(anchoredStandoffM({ minRangeM: 400 }), 400);
  // An airliner at cruise.
  assert.equal(anchoredStandoffM({ minRangeM: 150, speedMps: 200 }), 2000);
  // A vessel never comes closer than its follow minimum.
  assert.equal(anchoredStandoffM({ minRangeM: 150, speedMps: 8 }), 150);
  // Low orbit, and the cap.
  assert.equal(anchoredStandoffM({ speedMps: 7600 }), 76_000);
  assert.equal(anchoredStandoffM({ speedMps: 50_000 }), 100_000);
  assert.equal(anchoredStandoffM({ speedMps: Number.NaN }), 150);
});

test('a step heads for the stand-off and never passes it', () => {
  const base = { standoffM: 2000, zoomFactor: 5, heightPx: 800 };
  let d = 20_000;
  for (let i = 0; i < 200; i += 1) {
    const next = anchoredZoomDistanceM({ ...base, distanceM: d, wheelDelta: 100 });
    assert.ok(next < d, 'every notch moves in');
    assert.ok(next > 2000, 'and stops short of the stand-off');
    d = next;
  }
  assert.ok(d - 2000 < 1, 'it eases onto the stand-off');
  // A notch is the share of the distance left that Cesium's own zoom takes.
  const one = anchoredZoomDistanceM({ ...base, distanceM: 12_000, wheelDelta: 100 });
  const expected = 5 * 7.5 * ((100 * Math.PI) / 180) / 800;
  assert.ok(Math.abs((12_000 - one) / 10_000 - expected) < 1e-12);
});

test('zoom out, no height, or already at the stand-off: no step', () => {
  const base = { standoffM: 2000, zoomFactor: 5, heightPx: 800 };
  assert.equal(anchoredZoomDistanceM({ ...base, distanceM: 9000, wheelDelta: -100 }), 9000);
  assert.equal(anchoredZoomDistanceM({ ...base, distanceM: 1500, wheelDelta: 100 }), 1500);
  assert.equal(
    anchoredZoomDistanceM({ ...base, distanceM: 9000, wheelDelta: 100, heightPx: 0 }),
    9000,
  );
  // A huge delta takes at most nine tenths of the way.
  const big = anchoredZoomDistanceM({ ...base, distanceM: 12_000, wheelDelta: 1e6 });
  assert.ok(Math.abs(big - 3000) < 1e-9);
});

test('the eye moves along its ray to the target, so the target keeps its pixel', () => {
  const eye = { x: 1000, y: -2000, z: 3000 };
  const target = { x: 4000, y: 2000, z: 3000 };
  const before = {
    x: (target.x - eye.x) / 5000,
    y: (target.y - eye.y) / 5000,
    z: 0,
  };
  const moved = anchoredEye(eye, target, 2000);
  const d = Math.hypot(target.x - moved.x, target.y - moved.y, target.z - moved.z);
  assert.ok(Math.abs(d - 2000) < 1e-9);
  const after = {
    x: (target.x - moved.x) / d,
    y: (target.y - moved.y) / d,
    z: (target.z - moved.z) / d,
  };
  for (const k of ['x', 'y', 'z']) assert.ok(Math.abs(after[k] - before[k]) < 1e-12);
  // Never moves away or through.
  assert.deepEqual(anchoredEye(eye, target, 6000), eye);
});

test('Cesium wheel delta: pixels, lines and pages, positive zooms in', () => {
  assert.equal(cesiumWheelDelta({ deltaY: -100, deltaMode: 0 }), 100);
  assert.equal(cesiumWheelDelta({ deltaY: -3, deltaMode: 1 }), 120);
  assert.equal(cesiumWheelDelta({ deltaY: 1, deltaMode: 2 }), -120);
  assert.equal(cesiumWheelDelta({}), 0);
});

test('the cursor is on the anchor within the radius, in front of the eye', () => {
  const cursor = { x: 500, y: 300 };
  assert.ok(cursorOnAnchor({ x: 500, y: 300 }, cursor, true));
  assert.ok(cursorOnAnchor({ x: 500 + ANCHOR_RADIUS_PX, y: 300 }, cursor, true));
  assert.ok(!cursorOnAnchor({ x: 500 + ANCHOR_RADIUS_PX + 1, y: 300 }, cursor, true));
  assert.ok(!cursorOnAnchor({ x: 500, y: 300 }, cursor, false));
  assert.ok(!cursorOnAnchor(null, cursor, true));
  assert.ok(!cursorOnAnchor({ x: Number.NaN, y: 0 }, cursor, true));
});
