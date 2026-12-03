// A pad on high ground lifts the start of the replay ascent; supplied
// trajectory fixes (drawn separately at their own altitude) must keep theirs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMissionPaths } from './paths.js';
import { fromDegrees, toCartographicRadians } from '../../geo/ellipsoid.js';

const pad = fromDegrees(100.29, 40.96, 0);
const fix5 = fromDegrees(100.3, 40.97, 5_000);
const fix10 = fromDegrees(100.32, 40.99, 10_000);
const orbit = Array.from({ length: 96 }, (_, i) => {
  const a = (i / 96) * 2 * Math.PI;
  return fromDegrees(100 + 60 * Math.cos(a), 40 * Math.sin(a), 400_000);
});
const near = (path, target) => {
  let best = null;
  for (const p of path) {
    const d = Math.hypot(p.x - target.x, p.y - target.y);
    if (!best || d < best.d) best = { d, p };
  }
  return toCartographicRadians(best.p).height;
};

test('supplied_trajectory_ground: supplied fixes keep their altitude when the pad is lifted', () => {
  const flat = buildMissionPaths(pad, [fix5, fix10], orbit, null, 0).ascentPath;
  const lifted = buildMissionPaths(
    pad,
    [fix5, fix10],
    orbit,
    null,
    1_000,
  ).ascentPath;
  const padH = toCartographicRadians(lifted[0]).height;
  assert.ok(Math.abs(padH - 1_000) < 1, `pad at ${padH}`);
  const h5 = near(lifted, fix5),
    h10 = near(lifted, fix10);
  const f5 = near(flat, fix5),
    f10 = near(flat, fix10);
  assert.ok(
    Math.abs(h5 - f5) < 5,
    `5 km fix moved by ${(h5 - f5).toFixed(0)} m`,
  );
  assert.ok(
    Math.abs(h10 - f10) < 5,
    `10 km fix moved by ${(h10 - f10).toFixed(0)} m`,
  );
});
