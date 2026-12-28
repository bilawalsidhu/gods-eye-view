/**
 * A rendering with no object per dot hands out ONE reused point
 * (testSupport/reusedPoint.mjs): `_pointPosition`'s view is re-aimed on
 * every call and NaN after any other. The view sprites and the station
 * model, run over their scenes against such a rendering, hand out exactly
 * what the parts as they were before (kept in testSupport) hand out against
 * one with an object per dot, frame for frame, value for value. The Cockpit's
 * companions and the labels' docked scan are checked in
 * cockpitSubject.test.mjs.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createSatelliteViewSprites } from './viewSprites.js';
import { createStationModel } from './stationModel.js';
import { createSatelliteViewSprites as createSpritesReference } from '../../testSupport/viewSpritesReference.mjs';
import { createStationModel as createModelReference } from '../../testSupport/stationModelReference.mjs';
import { satelliteViewScene } from '../../testSupport/satelliteViewScene.mjs';
import { stationModelScene } from '../../testSupport/stationModelScene.mjs';
import { reuseOnePoint } from '../../testSupport/reusedPoint.mjs';
import { vec } from '../../geo/vector.js';
import { pointInto } from './pointInto.js';

/**
 * Step `before` and `after` over `frames` frames and compare what each hands
 * out with `Object.is`.
 * @returns {string[]} Every value compared, from the reference.
 */
function compareRuns(before, after, frames) {
  const seen = [];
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
          `got:       ${got
            .slice(Math.max(0, i - 8), i + 4)
            .map(String)
            .join(' | ')}`,
      );
    }
    for (const v of want) seen.push(v);
  }
  return seen;
}

for (const reusePoint of ['xyz', 'view']) {
  test(`view sprites against one reused point (${reusePoint}): as before, value for value`, () => {
    const options = { log: true, events: true, stationModel: true };
    const before = satelliteViewScene(createSpritesReference, options);
    const after = satelliteViewScene(createSatelliteViewSprites, {
      ...options,
      reusePoint,
    });
    before.attach();
    after.attach();
    const seen = compareRuns(before, after, 200);
    const upserts = seen.filter((v) => v === 'upsert').length;
    assert.ok(upserts > 100, `${upserts} upserts`);
  });

  test(`the station model against one reused point (${reusePoint}): as before, value for value`, () => {
    const options = { log: true, events: true, companionScanMs: 0 };
    const before = stationModelScene(createModelReference, options);
    const after = stationModelScene(createStationModel, {
      ...options,
      reusePoint,
    });
    try {
      const seen = compareRuns(before, after, 230);
      assert.ok(seen.includes('joints'), 'the model was posed');
      assert.ok(seen.includes('range'), 'docked dots were handed over');
    } finally {
      before.destroy();
      after.destroy();
    }
  });
}

test('the reused point is poisoned: a view kept past another call reads NaN or another dot', () => {
  const dots = new Map([
    [1, vec(1, 2, 3)],
    [2, vec(4, 5, 6)],
  ]);
  const rendering = reuseOnePoint({
    _pointPosition: (id) => dots.get(id) ?? null,
    _pointAlpha: () => 1,
  });
  const kept = rendering._pointPosition(1);
  assert.deepEqual([kept.x, kept.y, kept.z], [1, 2, 3]);
  rendering._pointPosition(2);
  assert.deepEqual([kept.x, kept.y, kept.z], [4, 5, 6]);
  rendering._pointAlpha(2);
  assert.ok(Number.isNaN(kept.x) && Number.isNaN(kept.z));
  rendering._pointPosition(1);
  const out = vec();
  assert.equal(rendering._pointPositionInto(2, out), true);
  assert.deepEqual([out.x, out.y, out.z], [4, 5, 6]);
  assert.ok(Number.isNaN(kept.y));
  out.x = 7;
  assert.equal(rendering._pointPositionInto(3, out), false);
  assert.equal(out.x, 7, 'untouched without a dot');
  assert.equal(rendering._pointPosition(3), null);
});

test('pointInto reads _pointPositionInto, or _pointPosition copied where a rendering has none', () => {
  const dots = new Map([[1, vec(1, 2, 3)]]);
  const out = vec(9, 9, 9);
  const plain = { _pointPosition: (id) => dots.get(id) ?? null };
  assert.equal(pointInto(plain, 2, out), false);
  assert.deepEqual([out.x, out.y, out.z], [9, 9, 9]);
  assert.equal(pointInto(plain, 1, out), true);
  assert.deepEqual([out.x, out.y, out.z], [1, 2, 3]);
  const reused = reuseOnePoint({
    _pointPosition: (id) => dots.get(id) ?? null,
  });
  const fresh = vec();
  assert.equal(pointInto(reused, 1, fresh), true);
  assert.deepEqual([fresh.x, fresh.y, fresh.z], [1, 2, 3]);
});
