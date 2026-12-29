/**
 * The view sprites' per-frame scan over the orbit catalog fixture, the eye
 * 1,500 km from the ISS and turning (testSupport/satelliteViewScene.mjs):
 * it hands out exactly what the scan as it was before (kept in
 * testSupport/viewSpritesReference.mjs) handed out, frame for frame, value
 * for value, and allocates nothing in its own code while sprites hold. The
 * allocation test runs in a predictable V8 of its own
 * (testSupport/predictableV8.mjs).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createSatelliteViewSprites } from './viewSprites.js';
import { createSatelliteViewSprites as createReference } from '../../testSupport/viewSpritesReference.mjs';
import { satelliteViewScene } from '../../testSupport/satelliteViewScene.mjs';
import { predictableTests } from '../../testSupport/predictableV8.mjs';
import {
  heapNumberSampleSize,
  sampleAllocations,
} from '../../testSupport/allocationSampler.mjs';

/**
 * Run the reference scan and this one over the same scene, side by side,
 * and compare everything each hands out with `Object.is`.
 */
function compareScans(frames, options) {
  const before = satelliteViewScene(createReference, { ...options, log: true });
  const after = satelliteViewScene(createSatelliteViewSprites, {
    ...options,
    log: true,
  });
  before.attach();
  after.attach();
  let compared = 0;
  let upserts = 0;
  for (let f = 0; f < frames; f++) {
    before.step(f);
    after.step(f);
    const want = before.take();
    const got = after.take();
    for (let i = 0; i < Math.max(want.length, got.length); i++) {
      if (Object.is(want[i], got[i])) continue;
      assert.fail(
        `frame ${f}, value ${i}: ${String(got[i])} where the reference has ${String(want[i])}\n` +
          `reference: ${want
            .slice(Math.max(0, i - 8), i + 4)
            .map(String)
            .join(' | ')}\n` +
          `scan:      ${got
            .slice(Math.max(0, i - 8), i + 4)
            .map(String)
            .join(' | ')}`,
      );
    }
    compared += want.length;
    for (const v of want) if (v === 'upsert') upserts++;
  }
  return { compared, upserts };
}

test('turning 1,500 km from the ISS, the scan hands out what it did before, value for value', () => {
  const { compared, upserts } = compareScans(300, {});
  // The scene writes sprites on most frames, not a handful.
  assert.ok(upserts > 200, `${upserts} upserts`);
  assert.ok(compared > 10_000, `${compared} values`);
});

test('tracking, a stale sample, a time jump, hidden classes and dots and a station model taking over: as before', () => {
  const { upserts } = compareScans(200, { events: true, stationModel: true });
  assert.ok(upserts > 100, `${upserts} upserts`);
});

const allocationTest = predictableTests(
  import.meta.url,
  'view sprite scan: the allocation tests pass in a predictable V8',
);

/**
 * What the scan's own code (viewSprites.js) allocates a frame, warm, over
 * the turning scene, numbers boxed left out (they are not objects; what a
 * boxed number and an object as small share is left out with them).
 */
async function scanObjectsAllocated(frames) {
  const scene = satelliteViewScene(createSatelliteViewSprites);
  scene.attach();
  let f = 0;
  // Warm, as a few seconds in a page.
  for (; f < 400; f++) scene.step(f);
  return sampleAllocations(
    () => {
      for (let k = 0; k < frames; k++) scene.step(f++);
    },
    {
      file: 'satellites/viewSprites.js',
      leaveOutSize: await heapNumberSampleSize(),
    },
  );
}

allocationTest(
  'turning over the catalog, the scan makes no object a frame but what the icon set is given',
  async () => {
    const frames = 400;
    const { found } = await scanObjectsAllocated(frames);
    // The icon set's items, for the sprites that moved enough to be
    // written again (here every frame: the satellites move metres a frame):
    // made new, as the set keeps what it is given.
    const items = found.filter((entry) => entry.startsWith('_spriteItem:'));
    const rest = found.filter((entry) => !entry.startsWith('_spriteItem:'));
    const sum = (list) =>
      list.reduce((total, entry) => total + Number(entry.split(' ')[1]), 0);
    assert.ok(items.length > 0, 'the scene writes sprites');
    // What is left is a sprite's record made as it enters, and what V8
    // makes once for code it has not run before: under a few objects in
    // the whole run, not one a frame.
    assert.ok(
      sum(rest) / frames < 64,
      `${(sum(rest) / frames).toFixed(0)} B a frame besides items: ${rest.join(', ')}`,
    );
  },
);
