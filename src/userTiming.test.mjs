import test from 'node:test';
import assert from 'node:assert/strict';
import { useUserTimingTimeline } from './userTiming.js';
import { PHASE_COLLECT, phaseBegin, phaseEnd } from './data/detectionPhases.js';
import { drainWildlifeWork } from './layers/wildlifeSightings/performance.js';

function* oneStage() {
  yield 'rank';
  return 0;
}

test("one switch turns Core's measures on and off, clearing them as it stops", (t) => {
  const measured = [];
  const cleared = [];
  const timeline = {
    now: () => 1,
    mark() {},
    measure: (name) => measured.push(name),
    clearMarks() {},
    clearMeasures: (name) => cleared.push(name),
  };
  const work = () => {
    phaseBegin(PHASE_COLLECT);
    phaseEnd(PHASE_COLLECT);
    drainWildlifeWork(oneStage());
  };
  work();
  assert.deepEqual(measured, []);
  useUserTimingTimeline(timeline);
  t.after(() => useUserTimingTimeline(null));
  work();
  assert.deepEqual(measured, [
    'detection:collect',
    'wildlife-sightings:bucket',
    'wildlife-sightings:rank',
  ]);
  cleared.length = 0;
  useUserTimingTimeline(null);
  assert.ok(cleared.includes('detection:collect'));
  assert.ok(cleared.includes('wildlife-sightings:rank'));
  measured.length = 0;
  work();
  assert.deepEqual(measured, []);
});
