import test from 'node:test';
import assert from 'node:assert/strict';
import { Session } from 'node:inspector/promises';
import {
  PHASE_CLEAR_MS,
  PHASE_NAMES,
  PHASE_SOLVE,
  PHASE_SWEEP,
  phaseBegin,
  phaseEnd,
  useDetectionPhaseTimeline,
} from './detectionPhases.js';
import { predictableTests } from '../testSupport/predictableV8.mjs';

// Sampled in a predictable V8 of its own (testSupport/predictableV8.mjs).
const allocationTest = predictableTests(import.meta.url);

const ourMeasures = () =>
  performance
    .getEntriesByType('measure')
    .filter((entry) => PHASE_NAMES.includes(entry.name));

/** Every phase begun and ended `times` times. */
function takePhases(times) {
  for (let k = 0; k < times; k++)
    for (let phase = 0; phase < PHASE_NAMES.length; phase++) {
      phaseBegin(phase);
      phaseEnd(phase);
    }
}

// First in this file: the timeline as the module leaves it.
test('phases are off until switched on: nothing in the timeline', () => {
  takePhases(3);
  assert.deepEqual(ourMeasures(), []);
});

test('switched on, phases are measured in the timeline by name, and switching off clears them', (t) => {
  const before = useDetectionPhaseTimeline(performance);
  t.after(() => useDetectionPhaseTimeline(before));
  takePhases(2);
  assert.deepEqual(
    ourMeasures().map((entry) => entry.name),
    [...PHASE_NAMES, ...PHASE_NAMES],
  );
  assert.equal(useDetectionPhaseTimeline(null), performance);
  assert.deepEqual(ourMeasures(), []);
  takePhases(1);
  assert.deepEqual(ourMeasures(), []);
});

test('a phase begun before the timeline was switched on is not measured', (t) => {
  const measured = [];
  phaseBegin(PHASE_SWEEP);
  const before = useDetectionPhaseTimeline({
    now: () => 5,
    measure: (name) => measured.push(name),
    clearMeasures() {},
  });
  t.after(() => useDetectionPhaseTimeline(before));
  phaseEnd(PHASE_SWEEP);
  assert.deepEqual(measured, []);
});

/** Bytes sampled in detectionPhases.js while `run` runs. */
async function phaseAllocations(run) {
  const session = new Session();
  session.connect();
  try {
    await session.post('HeapProfiler.enable');
    await session.post('HeapProfiler.startSampling', {
      samplingInterval: 16,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
    await run();
    const { profile } = await session.post('HeapProfiler.stopSampling');
    const found = [];
    const visit = (node) => {
      // A copy of the module loaded with a query is its file too.
      if (
        node.selfSize > 0 &&
        node.callFrame.url.split('?')[0].endsWith('/detectionPhases.js')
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

allocationTest('off, phases allocate nothing', async () => {
  takePhases(20_000);
  assert.deepEqual(await phaseAllocations(() => takePhases(20_000)), []);
  assert.deepEqual(ourMeasures(), []);
});

allocationTest(
  'on, phases allocate nothing of ours (the timeline keeps nothing)',
  async () => {
    const clock = new Float64Array(1);
    const before = useDetectionPhaseTimeline({
      now: () => (clock[0] += 0.25),
      measure() {},
      clearMeasures() {},
    });
    try {
      takePhases(20_000);
      assert.deepEqual(await phaseAllocations(() => takePhases(20_000)), []);
    } finally {
      useDetectionPhaseTimeline(before);
    }
  },
);

allocationTest(
  'control: the sampler sees what detectionPhases.js allocates',
  async () => {
    // Loading a copy of the module makes its names, options and arrays, in
    // its own file's frames.
    const found = await phaseAllocations(
      () => import('./detectionPhases.js?control'),
    );
    assert.ok(found.length > 0);
  },
);

test('past its end, the first phase to end switches measuring off and clears it', (t) => {
  let now = 100;
  const measured = [];
  const cleared = [];
  const timeline = {
    now: () => now,
    measure: (name) => measured.push(name),
    clearMeasures: (name) => cleared.push(name),
  };
  const before = useDetectionPhaseTimeline(timeline, 200);
  t.after(() => useDetectionPhaseTimeline(before));
  phaseBegin(PHASE_SWEEP);
  phaseEnd(PHASE_SWEEP);
  assert.deepEqual(measured, [PHASE_NAMES[PHASE_SWEEP]]);
  // The same timeline again only moves the end: what was taken stays.
  useDetectionPhaseTimeline(timeline, 300);
  now = 250;
  phaseBegin(PHASE_SWEEP);
  phaseEnd(PHASE_SWEEP);
  assert.equal(measured.length, 2);
  assert.deepEqual(cleared, []);
  now = 300;
  phaseBegin(PHASE_SOLVE);
  phaseEnd(PHASE_SOLVE);
  assert.equal(measured.length, 2);
  assert.deepEqual(cleared, [PHASE_NAMES[PHASE_SWEEP]]);
  now = 301;
  takePhases(1);
  assert.equal(measured.length, 2);
});

test('an end with no start, past the end, still switches measuring off', (t) => {
  let now = 100;
  const measured = [];
  const cleared = [];
  const before = useDetectionPhaseTimeline(
    {
      now: () => now,
      measure: (name) => measured.push(name),
      clearMeasures: (name) => cleared.push(name),
    },
    200,
  );
  t.after(() => useDetectionPhaseTimeline(before));
  phaseBegin(PHASE_SWEEP);
  phaseEnd(PHASE_SWEEP);
  now = 200;
  // No start of its own: an unmatched end.
  phaseEnd(PHASE_SOLVE);
  assert.deepEqual(cleared, [PHASE_NAMES[PHASE_SWEEP]]);
  now = 100;
  takePhases(1);
  assert.deepEqual(measured, [PHASE_NAMES[PHASE_SWEEP]], 'off');
});

test('a phase is measured by its name from its start, with the same options every time, and cleared every PHASE_CLEAR_MS', (t) => {
  let now = 1_000;
  const measured = [];
  const cleared = [];
  const options = new Set();
  const before = useDetectionPhaseTimeline({
    now: () => now,
    measure(name, o) {
      options.add(o);
      measured.push([name, o.start, o.end]);
    },
    clearMeasures: (name) => cleared.push(name),
  });
  t.after(() => useDetectionPhaseTimeline(before));
  phaseBegin(PHASE_SWEEP);
  now += 4;
  phaseEnd(PHASE_SWEEP);
  phaseBegin(PHASE_SWEEP);
  now += 2;
  phaseEnd(PHASE_SWEEP);
  assert.deepEqual(measured, [
    [PHASE_NAMES[PHASE_SWEEP], 1_000, 1_004],
    [PHASE_NAMES[PHASE_SWEEP], 1_004, 1_006],
  ]);
  assert.equal(options.size, 1);
  assert.deepEqual(cleared, []);
  now += PHASE_CLEAR_MS;
  phaseBegin(PHASE_SOLVE);
  phaseEnd(PHASE_SOLVE);
  // Only what was measured since the last clear.
  assert.deepEqual(cleared, [PHASE_NAMES[PHASE_SWEEP]]);
});

test('a timeline without measure measures nothing', (t) => {
  const before = useDetectionPhaseTimeline({ now: () => 0 });
  t.after(() => useDetectionPhaseTimeline(before));
  phaseBegin(PHASE_SWEEP);
  phaseEnd(PHASE_SWEEP);
});
