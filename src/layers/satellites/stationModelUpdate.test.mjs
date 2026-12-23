/**
 * The ISS's model part's per-frame update over the orbit catalog fixture,
 * the eye circling the station (testSupport/stationModelScene.mjs): it hands
 * out exactly what the update as it was before (kept in
 * testSupport/stationModelReference.mjs) handed out, frame for frame, value
 * for value, and allocates nothing in its own code while the model is
 * drawn. The allocation test runs in a predictable V8 of its own
 * (testSupport/predictableV8.mjs).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStationModel } from './stationModel.js';
import { createStationModel as createReference } from '../../testSupport/stationModelReference.mjs';
import { stationModelScene } from '../../testSupport/stationModelScene.mjs';
import { ISS_DOCKED_IDS } from '../../testSupport/orbitCatalogFixture.mjs';
import { predictableTests } from '../../testSupport/predictableV8.mjs';
import {
  heapNumberSampleSize,
  sampleAllocations,
} from '../../testSupport/allocationSampler.mjs';

test('approaching, tracked, handed off, hidden, rebuilt, out of range and off and on: the update hands out what it did before', () => {
  // Rescanned for docked objects every frame, so the two scan alike
  // whatever the wall clock does.
  const options = { log: true, events: true, companionScanMs: 0 };
  const before = stationModelScene(createReference, options);
  const after = stationModelScene(createStationModel, options);
  let compared = 0;
  let posed = 0;
  let mounts = 0;
  try {
    for (let f = 0; f < 230; f++) {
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
            `update:    ${got
              .slice(Math.max(0, i - 8), i + 4)
              .map(String)
              .join(' | ')}`,
        );
      }
      compared += want.length;
      for (let i = 0; i < want.length; i++) {
        if (want[i] === 'joints') posed++;
        if (want[i] === 'mount' && want[i + 1] === false) mounts++;
      }
    }
  } finally {
    before.destroy();
    after.destroy();
  }
  // The model is posed on most frames, and the Cockpit mounts are compared.
  assert.ok(posed > 150, `${posed} frames posed`);
  assert.ok(mounts > 40, `${mounts} mounts`);
  assert.ok(compared > 10_000, `${compared} values`);
});

const allocationTest = predictableTests(
  import.meta.url,
  'station model update: the allocation tests pass in a predictable V8',
);

allocationTest(
  'posing the model a frame makes no object in its own code, far and near, tracked or not',
  async () => {
    // Docked objects rescanned only when forced: the once-a-second rescan
    // is not a frame's.
    const scene = stationModelScene(createStationModel, {
      companionScanMs: Number.POSITIVE_INFINITY,
    });
    let f = 0;
    const run = (frames, rangeM, trackedNorad) => {
      scene.view.rangeM = rangeM;
      scene.view.trackedNorad = trackedNorad;
      for (let k = 0; k < frames; k++) scene.step(f++);
    };
    try {
      // Warm, as half a minute in a page, through every case sampled: the
      // code is optimized for good before the sample.
      for (let round = 0; round < 6; round++) {
        run(150, 1_500_000, null);
        run(150, 30_000, ISS_DOCKED_IDS[0]);
      }
      assert.ok(scene.model._visualPosition(), 'the model is drawn');
      const frames = 400;
      const { found } = await sampleAllocations(
        () => {
          run(frames / 2, 1_500_000, null);
          run(frames / 2, 30_000, ISS_DOCKED_IDS[0]);
        },
        {
          file: 'satellites/stationModel.js',
          leaveOutSize: await heapNumberSampleSize(),
        },
      );
      const bytes = found.reduce(
        (total, entry) => total + Number(entry.split(' ')[1]),
        0,
      );
      // What is left is what V8 makes now and then for the code (as it
      // goes on optimizing it): a few small objects in the whole run, not
      // one a frame. The update as it was made some 700 B a frame here.
      assert.ok(
        bytes / frames < 64,
        `${(bytes / frames).toFixed(0)} B a frame: ${found.join(', ')}`,
      );
    } finally {
      scene.destroy();
    }
  },
);
