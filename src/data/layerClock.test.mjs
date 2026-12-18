import test from 'node:test';
import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import { realClock, runAtOnce } from './layerClock.js';
import { predictableTests } from '../testSupport/predictableV8.mjs';

// Sampled in a predictable V8 of its own (testSupport/predictableV8.mjs).
const allocationTest = predictableTests(import.meta.url);

test('the page clock reads the page’s time and timers when called', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000 });
  t.mock.method(performance, 'now', () => 42);
  assert.equal(realClock.wall(), 1_000);
  assert.equal(realClock.mono(), 42);
  const ran = [];
  realClock.timeout(() => ran.push('first'), 100);
  const second = realClock.timeout(() => ran.push('second'), 100);
  realClock.clear(second);
  t.mock.timers.tick(99);
  assert.deepEqual(ran, []);
  t.mock.timers.tick(1);
  assert.deepEqual(ran, ['first']);
  assert.equal(realClock.wall(), 1_100);
});

test('with no host, a job runs at once', () => {
  const ran = [];
  runAtOnce(() => ran.push('job'));
  assert.deepEqual(ran, ['job']);
});

// The sampling heap profiler, keeping what a collection freed: a function
// that allocates nothing is never sampled; one that allocates each call is
// sampled at this interval for certain.
const SAMPLING_INTERVAL_BYTES = 16;

async function sampleAllocations(run) {
  const session = new Session();
  session.connect();
  try {
    await session.post('HeapProfiler.enable');
    await session.post('HeapProfiler.startSampling', {
      samplingInterval: SAMPLING_INTERVAL_BYTES,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
    run();
    const { profile } = await session.post('HeapProfiler.stopSampling');
    return profile;
  } finally {
    session.disconnect();
  }
}

/** What was sampled where `match(callFrame)` is the allocating frame. */
function sampled(profile, match) {
  const found = [];
  const visit = (node) => {
    if (node.selfSize > 0 && match(node.callFrame))
      found.push(
        `${node.callFrame.functionName || '(anonymous)'} ${node.callFrame.url}:${node.callFrame.lineNumber + 1} ${node.selfSize} B`,
      );
    for (const child of node.children ?? []) visit(child);
  };
  visit(profile.head);
  return found;
}

/** Bytes sampled in the frames named `callers` while `run` runs. */
async function sampledIn(callers, run) {
  const profile = await sampleAllocations(run);
  return sampled(profile, (frame) => callers.has(frame.functionName));
}

const parts = {};
// As a layer reads its clock: its host's, else the page's.
const clock = () => parts.clock ?? realClock;
const out = new Float64Array(1);
let runs = 0;
const job = () => {
  runs += 1;
};
const CALLS = 20_000;

allocationTest(
  'reading the monotonic clock, clearing a timer and handing a job over allocate nothing',
  async () => {
    // Optimized, the clock's functions run inlined in their caller's frame.
    function step() {
      out[0] = clock().mono();
      clock().clear(undefined);
      (parts.afterTakes ?? runAtOnce)(job);
    }
    function steps() {
      for (let i = 0; i < CALLS; i++) step();
    }
    // Warmed until optimized.
    for (let i = 0; i < 3; i++) steps();
    runs = 0;
    const found = await sampledIn(
      new Set(['steps', 'step', 'job', 'mono', 'clear', 'runAtOnce']),
      steps,
    );
    assert.equal(runs, CALLS);
    assert.deepEqual(found, []);
  },
);

/** The bytes sampled in `loop`'s frame (the reads inlined in it). */
async function bytesIn(loop) {
  for (let i = 0; i < 3; i++) loop();
  const found = await sampledIn(new Set([loop.name, 'wall']), loop);
  return found.reduce((sum, line) => sum + Number(line.split(' ').at(-2)), 0);
}

function direct() {
  for (let i = 0; i < CALLS; i++) out[0] = Date.now();
}

function viaClock() {
  for (let i = 0; i < CALLS; i++) out[0] = clock().wall();
}

allocationTest(
  'reading the wall clock allocates what Date.now() does, no more',
  async () => {
    // Date.now() answers with a number too large to keep unboxed: one heap
    // number a call, whoever calls it.
    const page = await bytesIn(direct);
    const layer = await bytesIn(viaClock);
    assert.ok(page > 0, 'Date.now() is sampled');
    assert.ok(
      Math.abs(layer - page) <= page * 0.02,
      `the clock: ${layer} B; Date.now(): ${page} B`,
    );
  },
);
