/**
 * Advancing every sprite's focus each pass, a target on screen, allocates
 * nothing once settled: sampled in a predictable V8 of the file's own
 * (testSupport/predictableV8.mjs).
 */
import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import { advanceSpriteFocus } from './focusDeemphasis.js';
import { predictableTests } from '../testSupport/predictableV8.mjs';

const allocationTest = predictableTests(import.meta.url);

allocationTest(
  'advancing thousands of sprites around a target allocates nothing once settled',
  async () => {
    const N = 3000;
    const sprites = Array.from({ length: N }, () => ({}));
    // Some under the target's rect, some nearer and some farther than it,
    // most away from it; sizes and distances not whole.
    const screen = Array.from({ length: N }, (_, i) => ({
      x: (i * 37.3) % 1280,
      y: (i * 11.7) % 900,
    }));
    const distance = Float64Array.from(
      { length: N },
      (_, i) => 1000.5 + (i % 7) * 400.25,
    );
    const target = {
      screenRect: { left: 600, right: 680, top: 400, bottom: 480 },
      cameraDistance: 2000.5,
    };
    const args = {
      screenPosition: null,
      cameraDistance: 0,
      nowMs: 0,
      target,
      spriteHalfWidthPx: 0,
      spriteHalfHeightPx: 0,
    };
    // Factors summed in a typed array: nothing allocated to keep them.
    const sum = new Float64Array(1);
    let nowMs = 1_000_000;
    const frame = () => {
      nowMs += 100;
      for (let i = 0; i < N; i++) {
        args.screenPosition = screen[i];
        args.cameraDistance = distance[i];
        args.nowMs = nowMs;
        args.spriteHalfWidthPx = 6.5;
        args.spriteHalfHeightPx = 4.25;
        sum[0] += advanceSpriteFocus(sprites[i], args).factor;
      }
    };
    // Settled: every transition over.
    for (let f = 0; f < 600; f++) frame();
    sum[0] = 0;
    const session = new Session();
    session.connect();
    await session.post('HeapProfiler.enable');
    await session.post('HeapProfiler.startSampling', {
      samplingInterval: 16,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
    for (let f = 0; f < 200; f++) frame();
    const { profile } = await session.post('HeapProfiler.stopSampling');
    session.disconnect();
    const found = [];
    const under = (node) => {
      if (node.selfSize > 0)
        found.push(
          `${node.callFrame.functionName || '(anonymous)'}:${node.callFrame.lineNumber + 1} ${node.selfSize} B`,
        );
      for (const child of node.children ?? []) under(child);
    };
    const visit = (node) => {
      if (node.callFrame.functionName === 'frame') under(node);
      else for (const child of node.children ?? []) visit(child);
    };
    visit(profile.head);
    // Settled: the 28 farther ones under the target at the floor, the rest
    // at full emphasis, every pass.
    assert.equal(sum[0], 200 * (N - 28 + 28 * 0.25));
    assert.deepEqual(found, []);
  },
);
