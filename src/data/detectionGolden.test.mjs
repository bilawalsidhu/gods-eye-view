/**
 * Goldens of the detection overlay (`src/testSupport/detectionGolden.mjs`):
 * every scene, on every renderer's horizon test, reproduces its golden frame
 * for frame, each run in a process of its own. On a deliberate change of
 * what detection draws, rewrite them with
 * `node src/testSupport/detectionGoldenRun.mjs --update`, and say why in the
 * change.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FULL_FRAMES,
  RENDERERS,
  SCENES,
  compareRuns,
  compareWithGolden,
  frameHash,
  goldenOf,
} from '../testSupport/detectionGolden.mjs';
import { readGoldens, runInChild } from '../testSupport/detectionGoldenRun.mjs';

const goldens = readGoldens();

test('every scene has a golden, and every golden a scene', () => {
  assert.deepEqual(
    Object.keys(goldens.scenes).sort(),
    Object.keys(SCENES).sort(),
  );
});

test('each scene reproduces its golden on every renderer', async (t) => {
  await t.test('scenes', { concurrency: 4 }, async (s) => {
    for (const scene of Object.keys(SCENES)) {
      s.test(scene, async () => {
        const golden = goldens.scenes[scene];
        const [cesium, isOccluded] = await Promise.all([
          runInChild({ scene, renderer: RENDERERS.cesium }),
          runInChild({ scene, renderer: RENDERERS.isOccluded }),
        ]);
        assert.equal(cesium.frames.length, SCENES[scene].frames);
        const cesiumDiff = compareWithGolden(golden, cesium.frames);
        assert.equal(cesiumDiff, null, cesiumDiff?.text);
        const isOccludedDiff = compareWithGolden(golden, isOccluded.frames);
        assert.equal(isOccludedDiff, null, isOccludedDiff?.text);
        // Each run took its renderer's horizon test: Cesium's numeric one
        // where the query port has it, `isOccluded` where it has nothing else.
        assert.ok(cesium.horizonCalls.isOccludedAt > 0);
        assert.equal(isOccluded.horizonCalls.isOccludedAt, 0);
        assert.ok(isOccluded.horizonCalls.isOccluded > 0);
      });
    }
  });
});

/** Two short runs' frames, the second a copy to change. */
function twoRuns() {
  const frame = (f) => ({
    frame: f,
    draw: [
      'detection.beginPath()',
      `detection.moveTo(${f},2)`,
      'detection.stroke()',
    ],
    boxes: [{ key: 'flights:a', selected: true, admission: 1 }],
    labels: [[{ key: 'flights:a', corner: 'ne', rank: 0, admitted: true }]],
    releases: { byReason: {}, evictions: [] },
    diagnostics: { boxCount: 1 },
    requests: { renders: 0, timersFired: 0, modeChanges: [] },
  });
  const a = [0, 1, 2, 3].map(frame);
  return [a, structuredClone(a)];
}

test('compareRuns names the first frame two runs differ at, and the call', () => {
  const [a, b] = twoRuns();
  assert.equal(compareRuns(a, b), null);
  b[2].draw[1] = 'detection.moveTo(2,3)';
  b[3].labels[0][0].corner = 'sw';
  const d = compareRuns(a, b);
  assert.equal(d.frame, 2);
  assert.deepEqual(d.parts, ['draw']);
  assert.equal(d.path, 'draw[1]');
  assert.match(d.text, /frame 2/);
  assert.match(
    d.text,
    /> detection\.moveTo\(2,2\)\n {2}> detection\.moveTo\(2,3\)/,
  );
});

test('compareRuns reports a field of a label before the draw, and a run cut short', () => {
  const [a, b] = twoRuns();
  b[1].labels[0][0].corner = 'sw';
  b[1].draw[1] = 'detection.moveTo(1,3)';
  const d = compareRuns(a, b);
  assert.equal(d.frame, 1);
  assert.deepEqual(d.parts, ['draw', 'labels']);
  assert.equal(d.path, 'labels[0][0].corner');
  assert.equal(d.expected, 'ne');
  assert.equal(d.actual, 'sw');
  const [c, e] = twoRuns();
  assert.equal(compareRuns(c, e.slice(0, 3)).frame, 3);
});

test('a golden keeps hashes past its first frames and names the parts that changed', () => {
  const [a, b] = twoRuns();
  const golden = goldenOf(a);
  assert.equal(golden.first.length, FULL_FRAMES);
  assert.deepEqual(golden.hashes, a.map(frameHash));
  assert.equal(compareWithGolden(golden, b), null);
  b[3].boxes[0].admission = 0.5;
  const d = compareWithGolden(golden, b);
  assert.equal(d.frame, 3);
  assert.deepEqual(d.parts, ['boxes']);
  // Within the frames kept whole, the difference is field by field.
  const [, c] = twoRuns();
  c[0].diagnostics.boxCount = 2;
  assert.equal(compareWithGolden(golden, c).path, 'diagnostics.boxCount');
});
