/**
 * A layer's detection source written, read and sized each frame, and a
 * mirror applying its messages, allocate nothing once optimized: sampled
 * in a process of its own, so no other test's shapes reach the source's
 * code first, in a V8 that runs nothing on other threads (`--predictable`),
 * so the code sampled is the code optimized, whatever the machine's load.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  DetectionRowReader,
  DetectionSource,
  DetectionSourceMirror,
  FLAG_TRACKED,
  NUM_HEADING,
} from './detectionSource.js';
import {
  CURVE,
  ORIENTED,
  RECEDE,
  RECEDE_PARAMS,
  placed,
  segments,
} from '../testSupport/detectionSourceFixtures.mjs';

const PREDICTABLE = process.execArgv.includes('--predictable');

/** This process's environment, but the test runner's context for a child. */
function withoutTestContext() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

if (!PREDICTABLE)
  test('the source read and mirror allocation tests pass in a predictable V8 of their own', () => {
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

(PREDICTABLE ? test : () => {})(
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
    // The first 4.8 s again, while lerps run and arcs are short of their
    // clamp.
    for (let f = 0; f < 300; f++) frame(f);
    const { profile } = await session.post('HeapProfiler.stopSampling');
    session.disconnect();
    // Everything under a frame: optimized, the source's calls are inlined
    // into it and named for it.
    const found = [];
    const under = (node) => {
      if (node.selfSize > 0)
        found.push(
          `${node.callFrame.functionName || '(anonymous)'} ${node.callFrame.url}:${node.callFrame.lineNumber + 1} ${node.selfSize} B`,
        );
      for (const child of node.children ?? []) under(child);
    };
    const visit = (node) => {
      if (
        node.callFrame.functionName === 'frame' &&
        node.callFrame.url.endsWith('/detectionSourceReadAllocation.test.mjs')
      )
        under(node);
      else for (const child of node.children ?? []) visit(child);
    };
    visit(profile.head);
    assert.deepEqual(found, []);
  },
);

(PREDICTABLE ? test : () => {})(
  'a mirror applying messages where no id changed allocates nothing',
  async () => {
    const source = placed(Array.from({ length: 60 }, (_, i) => `c${i}`));
    source.setFlags(3, FLAG_TRACKED);
    const mirror = new DetectionSourceMirror();
    const send = (f) => {
      source.beginFrame(1_000_000 + f * 16);
      source.setNumber(f % 60, NUM_HEADING, f % 360);
      const msg = source.writeMessage();
      mirror.apply(msg);
      source.recycle(msg);
    };
    for (let f = 0; f < 4000; f++) send(f);
    const session = new Session();
    session.connect();
    await session.post('HeapProfiler.enable');
    await session.post('HeapProfiler.startSampling', {
      samplingInterval: 16,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
    for (let f = 0; f < 300; f++) send(f);
    const { profile } = await session.post('HeapProfiler.stopSampling');
    session.disconnect();
    const found = [];
    const visit = (node) => {
      if (
        node.selfSize > 0 &&
        node.callFrame.url.endsWith('/detectionSource.js') &&
        node.callFrame.functionName === 'apply'
      )
        found.push(`${node.callFrame.functionName} ${node.selfSize} B`);
      for (const child of node.children ?? []) visit(child);
    };
    visit(profile.head);
    assert.deepEqual(found, []);
  },
);
