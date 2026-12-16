/**
 * A layer's source written, read and sized each frame allocates nothing
 * once optimized. Sampled in a process of its own, in a V8 that runs
 * nothing on other threads (`--predictable`): what is sampled is then
 * optimized or not by the same count of calls on every run, whatever the
 * machine's load, and no other test's objects have been read by the same
 * functions before.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  DetectionRowReader,
  DetectionSource,
  NUM_HEADING,
} from './detectionSource.js';

const PREDICTABLE = process.execArgv.includes('--predictable');

/** This process's environment, but the test runner's context for a child. */
function withoutTestContext() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}
const allocationTest = PREDICTABLE ? test : () => {};
if (!PREDICTABLE)
  test('the source allocation test passes in a predictable V8', () => {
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
        // A run of its own, not a part of this one's (whose reports go to
        // the runner, leaving the exit status 0).
        env: withoutTestContext(),
      },
    );
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    // It ran, rather than nothing at all.
    assert.match(run.stdout, /✔ a source made current/);
  });

const CURVE = Object.freeze({
  near: 100_000,
  nearValue: 1.6,
  far: 20_000_000,
  farValue: 0.6,
});
const ORIENTED = Object.freeze({ beam: 36, length: 40, height: 9, quadM: 64 });
const RECEDE = Object.freeze({
  active: true,
  limbM: 3_500_000,
  strength: 0.5,
  shrink: 1,
});
const RECEDE_PARAMS = Object.freeze({ startLimbRatio: 0.4, scaleFloor: 0.6 });

/** Seeded segments of every kind, from a point near (lon 10, lat 45). */
function segments(count) {
  const out = [];
  for (let i = 0; i < count; i++) {
    const fx = 4_400_000 + i * 913.7;
    const fy = 776_000 + i * 411.3;
    const fz = 4_480_000 - i * 271.9;
    const t0 = 1_000_000 + i * 17;
    if (i % 3 === 0)
      out.push({
        kind: 'lerp',
        from: { x: fx, y: fy, z: fz },
        to: { x: fx + 9_000, y: fy - 4_000, z: fz + 2_000 },
        t0,
        t1: t0 + (i % 5 === 0 ? 0 : 3_000),
        ...(i % 2 === 0 ? { course0Deg: 30 + i, courseSlopeDeg: 4 } : {}),
      });
    else if (i % 3 === 1)
      out.push({
        kind: 'arc',
        fix: { x: fx, y: fy, z: fz },
        t0,
        minDtS: -2,
        maxDtS: 30,
        speedMps: 200 + i,
        trackDeg: (i * 37) % 360,
        turnRateDps: i % 4 === 0 ? 0 : (i % 7) - 3,
        climbMps: i % 5,
      });
    else out.push({ kind: 'hold', courseDeg: i * 11 });
  }
  return out;
}

allocationTest(
  'a source made current, read and sized each frame allocates nothing once optimized',
  async () => {
    const source = new DetectionSource();
    source.setRecede(RECEDE, RECEDE_PARAMS);
    source.setBracket({ num: 20, den: 23, pad: 2, orientMinPx: 0 });
    const list = segments(120);
    const points = [];
    for (let i = 0; i < list.length; i++) {
      const slot = source.slotFor(`c${i}`);
      points.push({ x: 4_400_000 + i, y: 776_000, z: 4_480_000 });
      source.setMotion(slot, list[i], points[i]);
    }
    const order = list.map((_, i) => i);
    source.setOrder(order, order.length);
    const reader = new DetectionRowReader();
    const pose = {
      position: { x: 4_400_000, y: 776_000, z: 7_000_000 },
      direction: { x: 0, y: 0, z: -1 },
      right: { x: 1, y: 0, z: 0 },
      up: { x: 0, y: 1, z: 0 },
      fovy: 1,
    };
    reader.view(pose, pose.position, 900);
    const xyz = new Float64Array(3);
    const glide = { fromCourseDeg: 300, t0: 1_000_500, rateDps: 3 };
    // A layer making its source current each frame: the same values (no
    // change), an override, and every slot read and sized.
    const frame = (f) => {
      source.beginFrame(1_000_000 + f * 16);
      for (let i = 0; i < list.length; i++) {
        source.setMotion(i, list[i], points[i]);
        source.setCourse(i, 10, i % 4 === 1 ? glide : null);
        source.setIconSize(i, 20, 60, CURVE, ORIENTED);
        source.setNumber(i, NUM_HEADING, 12.5);
        if (i % 10 === 0) source.setOverride(i, points[i], 9, 7);
        reader.position(source, i, xyz);
        reader.bracket(source, i, xyz);
      }
    };
    for (let f = 0; f < 4000; f++) frame(f);
    const session = new Session();
    session.connect();
    await session.post('HeapProfiler.enable');
    await session.post('HeapProfiler.startSampling', {
      samplingInterval: 16,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
    for (let f = 0; f < 300; f++) frame(f);
    const { profile } = await session.post('HeapProfiler.stopSampling');
    session.disconnect();
    const found = [];
    const visit = (node) => {
      if (
        node.selfSize > 0 &&
        node.callFrame.url.endsWith('/detectionSource.js')
      )
        found.push(`${node.callFrame.functionName} ${node.selfSize} B`);
      for (const child of node.children ?? []) visit(child);
    };
    visit(profile.head);
    assert.deepEqual(found, []);
  },
);
