/**
 * Advancing every sprite's focus each pass, a target on screen, allocates
 * nothing once settled: sampled in a predictable V8 of the file's own
 * (testSupport/predictableV8.mjs). The same with a host's own state store,
 * keyed by integers and kept in arrays behind one reused view.
 */
import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import { advanceSpriteFocus, forgetSpriteFocus } from './focusDeemphasis.js';
import { predictableTests } from '../testSupport/predictableV8.mjs';

const allocationTest = predictableTests(import.meta.url);

/** What a function named `frame` allocates over 200 calls, sampled. */
async function allocationsIn(frame) {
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
  return found;
}

const N = 3000;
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

allocationTest(
  'advancing thousands of sprites around a target allocates nothing once settled',
  async () => {
    const sprites = Array.from({ length: N }, () => ({}));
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
    const found = await allocationsIn(frame);
    // Settled: the 28 farther ones under the target at the floor, the rest
    // at full emphasis, every pass.
    assert.equal(sum[0], 200 * (N - 28 + 28 * 0.25));
    assert.deepEqual(found, []);
  },
);

allocationTest(
  'advancing thousands of sprites kept in a store of integer keys allocates nothing once settled',
  async () => {
    // The host's store: each key's fields in arrays, through one view of
    // plain fields, loaded on get and written back on the next get or begin.
    const factor = new Float64Array(N);
    const desired = new Float64Array(N);
    const transitionFrom = new Float64Array(N);
    const transitionStartMs = new Float64Array(N);
    const wasFarther = new Uint8Array(N);
    const present = new Uint8Array(N);
    const view = {
      factor: 0.5,
      desired: 0.5,
      transitionFrom: 0.5,
      transitionStartMs: 0.5,
      wasFarther: false,
    };
    let bound = -1;
    const writeBack = () => {
      if (bound < 0) return;
      factor[bound] = view.factor;
      desired[bound] = view.desired;
      transitionFrom[bound] = view.transitionFrom;
      transitionStartMs[bound] = view.transitionStartMs;
      wasFarther[bound] = view.wasFarther ? 1 : 0;
      bound = -1;
    };
    const store = {
      get(key) {
        writeBack();
        if (present[key] !== 1) return undefined;
        bound = key;
        view.factor = factor[key];
        view.desired = desired[key];
        view.transitionFrom = transitionFrom[key];
        view.transitionStartMs = transitionStartMs[key];
        view.wasFarther = wasFarther[key] === 1;
        return view;
      },
      begin(key) {
        writeBack();
        present[key] = 1;
        bound = key;
        return view;
      },
      set() {
        throw new Error('set is not called when the store has begin');
      },
      delete(key) {
        present[key] = 0;
        if (bound === key) bound = -1;
      },
    };
    const args = {
      screenPosition: null,
      cameraDistance: 0,
      nowMs: 0,
      target,
      spriteHalfWidthPx: 0,
      spriteHalfHeightPx: 0,
      focusStates: store,
    };
    const sum = new Float64Array(1);
    // Sprites forgotten before each advance, so each pass begins their
    // state again: every tenth one settled at full emphasis.
    const churn = new Uint8Array(N);
    let nowMs = 1_000_000;
    const frame = () => {
      nowMs += 100;
      for (let i = 0; i < N; i++) {
        if (churn[i] === 1) forgetSpriteFocus(i, store);
        args.screenPosition = screen[i];
        args.cameraDistance = distance[i];
        args.nowMs = nowMs;
        args.spriteHalfWidthPx = 6.5;
        args.spriteHalfHeightPx = 4.25;
        sum[0] += advanceSpriteFocus(i, args).factor;
      }
    };
    for (let f = 0; f < 300; f++) frame();
    writeBack();
    let churned = 0;
    for (let i = 0; i < N; i += 10)
      if (desired[i] === 1) {
        churn[i] = 1;
        churned += 1;
      }
    assert.ok(churned > 250, `churned ${churned}`);
    // Settled again, with the churn running.
    for (let f = 0; f < 300; f++) frame();
    sum[0] = 0;
    const found = await allocationsIn(frame);
    // The same settled factors as the WeakMap form.
    assert.equal(sum[0], 200 * (N - 28 + 28 * 0.25));
    assert.deepEqual(found, []);
  },
);
