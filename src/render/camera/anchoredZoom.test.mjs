import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ANCHOR_RADIUS_PX,
  anchoredEye,
  anchoredStandoffM,
  anchoredZoomDistanceM,
  cesiumWheelArcPx,
  cesiumWheelDelta,
  cesiumZoomCoastPx,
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
  // The cap is on the speed's part: a larger follow minimum still holds.
  assert.equal(anchoredStandoffM({ minRangeM: 200_000, speedMps: 50_000 }), 200_000);
  assert.equal(anchoredStandoffM({ speedMps: Number.NaN }), 150);
});

test('a step heads for the stand-off and never passes it', () => {
  const base = { standoffM: 2000, zoomFactor: 5, heightPx: 800 };
  let d = 20_000;
  for (let i = 0; i < 200; i += 1) {
    const next = anchoredZoomDistanceM({
      ...base,
      distanceM: d,
      arcPx: cesiumWheelArcPx(100),
    });
    assert.ok(next < d, 'every notch moves in');
    assert.ok(next > 2000, 'and stops short of the stand-off');
    d = next;
  }
  assert.ok(d - 2000 < 1, 'it eases onto the stand-off');
});

test('a step takes the share of the distance left that Cesium takes', () => {
  // Cesium (ScreenSpaceCameraController handleZoom): zoomFactor × distance ×
  // min(travel / height, maximumMovementRatio).
  const base = { standoffM: 2000, zoomFactor: 5, heightPx: 800 };
  const arcPx = cesiumWheelArcPx(100);
  assert.ok(Math.abs(arcPx - 13.089969389957473) < 1e-12);
  const one = anchoredZoomDistanceM({ ...base, distanceM: 12_000, arcPx });
  assert.ok(Math.abs((12_000 - one) / 10_000 - (5 * arcPx) / 800) < 1e-12);
  // The travel is capped as Cesium caps it: a tenth of the screen by default.
  const big = anchoredZoomDistanceM({ ...base, distanceM: 12_000, arcPx: 1e6 });
  assert.ok(Math.abs(big - 7000) < 1e-9);
  const capped = anchoredZoomDistanceM({
    ...base,
    distanceM: 12_000,
    arcPx: 1e6,
    maximumMovementRatio: 0.05,
  });
  assert.ok(Math.abs(capped - 9500) < 1e-9);
});

test('zoom out moves away; no travel, no height, or at the stand-off: no step', () => {
  const base = { standoffM: 2000, zoomFactor: 5, heightPx: 800 };
  const out = anchoredZoomDistanceM({ ...base, distanceM: 9000, arcPx: -8 });
  assert.ok(Math.abs(out - 9000 * (1 + (5 * 8) / 800)) < 1e-9);
  assert.equal(anchoredZoomDistanceM({ ...base, distanceM: 9000, arcPx: 0 }), 9000);
  assert.equal(anchoredZoomDistanceM({ ...base, distanceM: 1500, arcPx: 13 }), 1500);
  assert.equal(
    anchoredZoomDistanceM({ ...base, distanceM: 9000, arcPx: 13, heightPx: 0 }),
    9000,
  );
});

test('the coast is Cesium\'s zoom inertia: half the travel, decaying, then none', () => {
  const arc = cesiumWheelArcPx(100);
  assert.ok(Math.abs(cesiumZoomCoastPx(arc, 0, 0.8) - arc / 2) < 1e-12);
  const later = cesiumZoomCoastPx(arc, 0.1, 0.8);
  assert.ok(Math.abs(later - (arc / 2) * Math.exp(-0.5)) < 1e-12);
  assert.ok(cesiumZoomCoastPx(-arc, 0.1, 0.8) < 0, 'outward coasts outward');
  // Under half a pixel it has died out: ln(arc) / 5 s for inertia 0.8.
  assert.equal(cesiumZoomCoastPx(arc, Math.log(arc) / 5 + 0.01, 0.8), 0);
  assert.equal(cesiumZoomCoastPx(arc, 0, 1), 0, 'no inertia');
  assert.equal(cesiumZoomCoastPx(arc, -1, 0.8), 0);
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
  // Back along the same ray when zooming out; never through the target.
  const back = anchoredEye(eye, target, 6000);
  assert.ok(
    Math.abs(Math.hypot(target.x - back.x, target.y - back.y) - 6000) < 1e-9,
  );
  assert.ok(Math.abs((target.x - back.x) / 6000 - before.x) < 1e-12);
  assert.deepEqual(anchoredEye(eye, target, 0), eye);
  assert.deepEqual(anchoredEye(eye, target, Number.NaN), eye);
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
