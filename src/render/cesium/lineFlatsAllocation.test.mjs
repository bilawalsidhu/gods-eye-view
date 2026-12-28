/**
 * Lines moved on every frame keep where they run in the arrays they kept
 * (`flatPositionsInto`, draw.js): moving them makes nothing new, for
 * points, places and packed positions alike. Each scenario is sampled in a
 * predictable V8 of its own (testSupport/predictableV8.mjs); a control
 * flattening anew (`flatPositions`) goes past the budget.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { flatPositions, flatPositionsInto } from './draw.js';
import { predictableTests } from '../../testSupport/predictableV8.mjs';
import { sampleAllocations } from '../../testSupport/allocationSampler.mjs';

const N = 50;
const POINTS = 40;
const WARM_FRAMES = 300;
const FRAMES = 100;

/** Lines of `POINTS` points made by `point(k)`, kept and moved in place. */
function lines(point) {
  return Array.from({ length: N }, () =>
    Array.from({ length: POINTS }, (_, k) => point(k)),
  );
}

/** The bytes a frame of `flatten` over moved lines takes. */
async function framesOf(positionsOf, move, flatten) {
  const kept = new Array(N).fill(null);
  const clock = new Float64Array(1);
  const frame = () => {
    for (let i = 0; i < N; i++) kept[i] = flatten(kept[i], positionsOf(i));
  };
  for (let f = 0; f < WARM_FRAMES; f++) {
    clock[0] += 1;
    move(clock[0]);
    frame();
  }
  const sampled = await sampleAllocations(() => {
    for (let f = 0; f < FRAMES; f++) {
      clock[0] += 1;
      move(clock[0]);
      frame();
    }
  });
  return { sampled, kept };
}

const points = lines((k) => ({ x: 6.4e6 + k * 10.5, y: 1.5, z: 2.5 }));
const places = lines((k) => ({ lon: 4 + k * 0.01, lat: 51.5, height: 10.5 }));
const packed = Array.from({ length: N }, () => new Float64Array(POINTS * 3));
const movePoints = (t) => {
  for (const line of points)
    for (let k = 0; k < line.length; k++) line[k].x = 6.4e6 + k * 10.5 + t;
};
const movePlaces = (t) => {
  for (const line of places)
    for (let k = 0; k < line.length; k++)
      line[k].lon = 4 + k * 0.01 + (t % 13) * 1e-6;
};
const movePacked = (t) => {
  for (const line of packed)
    for (let k = 0; k < line.length; k++) line[k] = k * 0.5 + t;
};

for (const [name, positions, move] of [
  ['points', points, movePoints],
  ['places', places, movePlaces],
  ['packed positions', packed, movePacked],
]) {
  const scenario = predictableTests(
    import.meta.url,
    `lines: ${name} moved on every frame make nothing new (predictable V8)`,
  );
  scenario(
    `lines of ${name} moved on every frame make no new flat positions`,
    async () => {
      const { sampled, kept } = await framesOf(
        (i) => positions[i],
        move,
        flatPositionsInto,
      );
      assert.deepEqual(sampled.found, [], `${sampled.bytes / FRAMES} B`);
      // What it keeps is what flattening anew gives.
      for (let i = 0; i < N; i++)
        assert.deepEqual(kept[i], flatPositions(positions[i]));
    },
  );
}

const control = predictableTests(
  import.meta.url,
  'lines: the control allocates (predictable V8)',
);
control(
  'control: lines flattened anew every frame make an array a line',
  async () => {
    const { sampled } = await framesOf(
      (i) => points[i],
      movePoints,
      (_, positions) => flatPositions(positions),
    );
    assert.ok(sampled.bytes / FRAMES > N * POINTS * 8, `${sampled.bytes} B`);
  },
);

test('a flat array not made by flatPositionsInto is never written: a new one is made', () => {
  const given = [1, 2, 3];
  const made = flatPositionsInto(given, [{ x: 4, y: 5, z: 6 }]);
  assert.notEqual(made, given);
  assert.deepEqual(given, [1, 2, 3]);
  assert.deepEqual(made, [4, 5, 6]);
  // Its own, shorter or longer, written in place.
  assert.equal(flatPositionsInto(made, [{ lon: 1, lat: 2 }]), made);
  assert.deepEqual(made, [1, 2, 0, NaN]);
  assert.equal(
    flatPositionsInto(made, new Float64Array([7, 8, 9, 10, 11])),
    made,
  );
  assert.deepEqual(made, [7, 8, 9, 10, 11]);
});
