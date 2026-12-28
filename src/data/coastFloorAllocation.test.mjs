/**
 * A coast kept above the ground (`floorCoastArc`, aircraftIconLayer.js)
 * reads its arc into points of its own, written in place, instead of a new
 * point for every step it reads: what it plans is what it planned, and the
 * points it hands back are its caller's. The allocation test runs in a
 * predictable V8 of its own (testSupport/predictableV8.mjs).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { floorCoastArc } from './aircraftIconLayer.js';
import { fromDegrees } from '../geo/ellipsoid.js';
import { predictableTests } from '../testSupport/predictableV8.mjs';
import { sampleAllocations } from '../testSupport/allocationSampler.mjs';

/** A coast from `height` m at 30° N, east at `speed` m/s. */
const coast = (height, speed, climb, turn = 0) => ({
  kind: 'arc',
  fix: fromDegrees(0, 30, height),
  t0: 0,
  minDtS: -60,
  maxDtS: 20,
  speedMps: speed,
  trackDeg: 90,
  turnRateDps: turn,
  climbMps: climb,
});

/** Ground that rises east of the meridian (m), or unknown past 0.05°. */
const slope = (lat, lon) => (lon > 0.05 ? null : Math.max(0, lon * 20_000));

test('every plan a coast hands back keeps its points through the plans after it', () => {
  const plans = [];
  for (const [height, speed, climb] of [
    [100, 100, 0],
    [300, 150, -5],
    [50, 80, 2],
  ])
    for (const t of [0, 1_000, 4_000, 19_000, 25_000])
      for (const ground of [slope, () => 200, () => 0]) {
        const plan = floorCoastArc(coast(height, speed, climb), t, ground);
        plans.push([plan, structuredClone(plan)]);
      }
  assert.ok(plans.some(([plan]) => plan?.pos));
  // Read after every other plan was made: none was written over.
  for (const [plan, copy] of plans) assert.deepEqual(plan, copy);
  const points = plans.flatMap(([plan]) =>
    plan?.pos ? [plan.pos, plan.motion.fix].filter(Boolean) : [],
  );
  for (const [plan] of plans)
    if (plan?.motion?.fix) assert.equal(plan.motion.fix, plan.pos);
  assert.equal(
    new Set(points).size,
    plans.filter(([plan]) => plan?.pos).length,
    'a point a plan',
  );
});

const CALLS = 300;

const allocationTest = predictableTests(
  import.meta.url,
  'coast floor: the allocation tests pass in a predictable V8',
);

allocationTest('a coast read step by step makes no point a step', async () => {
  const arc = coast(100, 100, 0);
  // Known flat ground: the coast is read along its whole lookahead.
  const frame = () => {
    for (let c = 0; c < CALLS; c++) floorCoastArc(arc, c % 5, () => 0);
  };
  for (let warm = 0; warm < 20; warm++) frame();
  const { found, bytes } = await sampleAllocations(frame, {
    file: '/render/motion/iconMotion.js',
  });
  assert.deepEqual(found, [], `${bytes / CALLS} B a call`);
});
