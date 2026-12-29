/**
 * Writing a contact's motion into a detection source allocates nothing once
 * the source has seen segments of many shapes:
 * in a page many layers hand it segments, so the reads of a segment's fields
 * see more shapes than V8 keeps apart, and each number such a read takes from
 * a field is boxed. `setMotionAt` takes the segment as numbers instead.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  DetectionSource,
  MOTION_ARC,
  MOTION_LERP,
  MOTION_POINT,
  MOTION_STRIDE,
} from './detectionSource.js';

// Sampled in a V8 that runs nothing on other threads (`--predictable`), as
// detectionSourceAllocation.test.mjs is: run otherwise, this file runs itself
// so, and passes as it does.
const PREDICTABLE = process.execArgv.includes('--predictable');

/** This process's environment, but the test runner's context for a child. */
function withoutTestContext() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}
const allocationTest = PREDICTABLE ? test : () => {};
if (!PREDICTABLE)
  test('the motion allocation tests pass in a predictable V8', () => {
    const run = spawnSync(
      process.execPath,
      [
        '--predictable',
        '--test',
        '--test-reporter=spec',
        fileURLToPath(import.meta.url),
      ],
      {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        env: withoutTestContext(),
      },
    );
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  });

/** Bytes sampled in detectionSource.js while `run` ran, by allocating frame. */
async function sampledInSource(run) {
  const session = new Session();
  session.connect();
  try {
    await session.post('HeapProfiler.enable');
    await session.post('HeapProfiler.startSampling', {
      samplingInterval: 16,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
    run();
    const { profile } = await session.post('HeapProfiler.stopSampling');
    const found = [];
    const visit = (node) => {
      if (
        node.selfSize > 0 &&
        node.callFrame.url.endsWith('/detectionSource.js')
      )
        found.push(
          `${node.callFrame.functionName || '(anonymous)'}:${node.callFrame.lineNumber + 1} ${node.selfSize} B`,
        );
      for (const child of node.children ?? []) visit(child);
    };
    visit(profile.head);
    return found;
  } finally {
    session.disconnect();
  }
}

const SLOTS = 120;
const FRAMES = 300;

/** Segments of many shapes, as many layers' are: lerps and arcs, plain and classed, with fields in other orders and fields of their own. */
class Point {
  constructor(x, y, z) {
    this.x = x;
    this.y = y;
    this.z = z;
  }
}
function mixedSegments(i) {
  // Points of several shapes too: a literal, a class, fields in another
  // order, a field of their own.
  const x = 6_371_000.5 + i;
  const points = [
    (k) => ({ x: x + k, y: i * 0.5, z: k + 0.5 }),
    (k) => new Point(x + k, i * 0.5, k + 0.5),
    (k) => ({ y: i * 0.5, x: x + k, z: k + 0.5 }),
    (k) => ({ x: x + k, y: i * 0.5, z: k + 0.5, w: 1 }),
  ];
  const p = (k) => points[(i + k) % points.length](k);
  class Lerp {
    constructor() {
      this.kind = 'lerp';
      this.from = p(0);
      this.to = p(1);
      this.t0 = 1000 + i;
      this.t1 = 2000 + i;
    }
  }
  class Arc {
    constructor() {
      this.kind = 'arc';
      this.fix = p(2);
      this.t0 = 1000 + i;
      this.minDtS = 0;
      this.maxDtS = 30;
      this.speedMps = 200 + i;
      this.trackDeg = 90;
      this.turnRateDps = 0.5;
      this.climbMps = 0;
    }
  }
  return [
    { kind: 'lerp', from: p(0), to: p(1), t0: 1000 + i, t1: 2000 + i },
    {
      kind: 'lerp',
      from: p(0),
      to: p(1),
      t0: 1000 + i,
      t1: 2000 + i,
      course0Deg: 10,
      courseSlopeDeg: 2,
    },
    { t1: 2000 + i, t0: 1000 + i, to: p(1), from: p(0), kind: 'lerp' },
    new Lerp(),
    {
      kind: 'arc',
      fix: p(2),
      t0: 1000 + i,
      minDtS: 0,
      maxDtS: 30,
      speedMps: 200 + i,
      trackDeg: 90,
      turnRateDps: 0.5,
      climbMps: 0,
    },
    { kind: 'arc', fix: p(2), t0: 1000 + i, speedMps: 100, trackDeg: 45 },
    new Arc(),
    { kind: 'arc', fix: p(2), t0: 1.5, minDtS: 0, maxDtS: 9, extra: 'x' },
  ];
}

/** A source whose `setMotion` has seen every shape above, many times. */
function sourceAfterMixedShapes() {
  const source = new DetectionSource();
  source.ensureSlots(SLOTS);
  const pos = { x: 6_371_000, y: 0, z: 0 };
  for (let round = 0; round < 400; round++) {
    const segments = mixedSegments(round);
    for (let slot = 0; slot < SLOTS; slot++)
      source.setMotion(slot, segments[(slot + round) % segments.length], pos);
  }
  return source;
}

/** A lerp or an arc for `slot` on frame `k`, as numbers in `setMotionAt`'s order. */
function fillMotion(values, slot, k) {
  values[0] = 6_371_000 + slot + k;
  values[1] = slot * 0.5;
  values[2] = k * 0.25;
  values[3] = 6_371_100 + slot + k;
  values[4] = slot * 0.5 + 1;
  values[5] = k * 0.25 + 2;
  values[6] = 1000 + k * 16.5;
  values[7] = 2000 + k * 16.5;
  values[8] = slot % 2 === 0 ? 30 + k * 0.1 : Number.NaN;
  values[9] = slot % 3 === 0 ? 0.5 : Number.NaN;
}

allocationTest(
  'setMotionAt writes motion allocating nothing after segments of many shapes',
  async () => {
    const source = sourceAfterMixedShapes();
    const values = new Float64Array(MOTION_STRIDE);
    const frame = (k) => {
      for (let slot = 0; slot < SLOTS; slot++) {
        fillMotion(values, slot, k);
        source.setMotionAt(slot, slot % 2 ? MOTION_ARC : MOTION_LERP, values);
      }
    };
    for (let k = 0; k < 2000; k++) frame(k);
    assert.deepEqual(
      await sampledInSource(() => {
        for (let k = 0; k < FRAMES; k++) frame(k + 0.5);
      }),
      [],
    );
  },
);

test('setMotionAt writes what setMotion writes for the same segment', () => {
  const byObject = new DetectionSource();
  const byNumbers = new DetectionSource();
  byObject.ensureSlots(8);
  byNumbers.ensureSlots(8);
  const values = new Float64Array(MOTION_STRIDE);
  const lerp = {
    kind: 'lerp',
    from: { x: 1, y: 2, z: 3 },
    to: { x: 4, y: 5, z: 6 },
    t0: 7,
    t1: 8,
    course0Deg: 9,
  };
  byObject.setMotion(0, lerp, null);
  values.set([1, 2, 3, 4, 5, 6, 7, 8, 9, Number.NaN]);
  byNumbers.setMotionAt(0, MOTION_LERP, values);
  const arc = {
    kind: 'arc',
    fix: { x: 1, y: 2, z: 3 },
    t0: 4,
    maxDtS: 6,
    speedMps: 7,
    trackDeg: 8,
    turnRateDps: 9,
  };
  byObject.setMotion(1, arc, null);
  values.set([1, 2, 3, 4, Number.NaN, 6, 7, 8, 9, Number.NaN]);
  byNumbers.setMotionAt(1, MOTION_ARC, values);
  assert.deepEqual(
    Array.from(byNumbers.motion.subarray(0, 2 * MOTION_STRIDE)),
    Array.from(byObject.motion.subarray(0, 2 * MOTION_STRIDE)),
  );
  assert.deepEqual(
    Array.from(byNumbers.kind.subarray(0, 2)),
    Array.from(byObject.kind.subarray(0, 2)),
  );
  // Unchanged numbers leave the slot as it was (no new revision), as
  // setMotion's do; changed ones mark it.
  const rev = byNumbers.rev[1];
  byNumbers.setMotionAt(1, MOTION_ARC, values);
  assert.equal(byNumbers.rev[1], rev, 'the same numbers: not changed');
  values[6] = 7.5;
  byNumbers.setMotionAt(1, MOTION_ARC, values);
  assert.equal(byNumbers.rev[1], rev + 1, 'a changed number: changed');
  // Any kind but a lerp or an arc is a point, as setMotion puts a segment
  // that is neither (or none) at its position.
  for (const kind of [MOTION_POINT, 0, 7, -1]) {
    const points = new DetectionSource();
    const viaObject = new DetectionSource();
    points.ensureSlots(1);
    viaObject.ensureSlots(1);
    values.set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    points.setMotionAt(0, kind, values);
    viaObject.setMotion(0, { kind: 'hold' }, { x: 1, y: 2, z: 3 });
    assert.deepEqual(
      Array.from(points.motion.subarray(0, MOTION_STRIDE)),
      Array.from(viaObject.motion.subarray(0, MOTION_STRIDE)),
      `kind ${kind}`,
    );
    assert.equal(points.kind[0], viaObject.kind[0], `kind ${kind}`);
  }
});
