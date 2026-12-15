/**
 * Goldens of the detection overlay (`src/testSupport/detectionGolden.mjs`):
 * every scene, on every renderer's horizon test, reproduces its golden frame
 * for frame, each run in a process of its own, and reaches the coverage it
 * is there for. On a deliberate change of what detection draws, rewrite
 * them with `node src/testSupport/detectionGoldenRun.mjs --update`, and say
 * why in the change.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  RENDERERS,
  SCENES,
  FULL_FRAMES_KEPT,
  charAdvance,
  checkCoverage,
  compareRuns,
  compareWithGolden,
  encode,
  frameHash,
  goldenOf,
  selectionOf,
} from '../testSupport/detectionGolden.mjs';
import {
  GOLDEN_DIR,
  loadVariant,
  readGolden,
  runInChild,
} from '../testSupport/detectionGoldenRun.mjs';

test('every scene has a golden, and every golden a scene', () => {
  assert.deepEqual(
    readdirSync(GOLDEN_DIR)
      .map((file) => file.replace(/\.json$/, ''))
      .sort(),
    Object.keys(SCENES).sort(),
  );
});

test('each scene reproduces its golden on every renderer', async (t) => {
  await t.test('scenes', { concurrency: 4 }, async (s) => {
    for (const scene of Object.keys(SCENES)) {
      s.test(scene, async () => {
        const golden = readGolden(scene);
        const [cesium, isOccluded] = await Promise.all([
          runInChild({ scene, renderer: RENDERERS.cesium }),
          runInChild({ scene, renderer: RENDERERS.isOccluded }),
        ]);
        assert.equal(cesium.frames.length, SCENES[scene].frames);
        const hint = `run \`node src/testSupport/detectionGoldenRun.mjs --check --scene ${scene}\` for the difference field by field`;
        const cesiumDiff = compareWithGolden(golden, cesium.frames);
        assert.equal(cesiumDiff, null, `${cesiumDiff?.text}; ${hint}`);
        const isOccludedDiff = compareWithGolden(golden, isOccluded.frames);
        assert.equal(isOccludedDiff, null, `${isOccludedDiff?.text}; ${hint}`);
        // Each run took its renderer's horizon test: Cesium's numeric one
        // where the query port has it, `isOccluded` where it has nothing else.
        assert.ok(cesium.horizonCalls.isOccludedAt > 0);
        assert.equal(isOccluded.horizonCalls.isOccludedAt, 0);
        assert.ok(isOccluded.horizonCalls.isOccluded > 0);
        // And it still exercises what the scene is there for.
        assert.deepEqual(checkCoverage(scene, cesium.coverage), []);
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
    boxes: [
      { key: 'flights:a', selected: true, admission: 1, at: [1, 2, 3] },
      { key: 'flights:b', selected: true, admission: 1, at: [4, 5, 6] },
    ],
    labels: [[{ key: 'flights:a', corner: 'ne', rank: 0, admitted: true }]],
    protected: [],
    tracking: { 'tracked:': false },
    releases: { byReason: {}, evictions: [] },
    overlay: {},
    queries: { 'flights {"maxCount":"$Infinity"}': 1 },
    diagnostics: { boxCount: 2, calloutRects: [] },
    requests: { renders: 0, governor: [], loop: [], timersFired: 0 },
  });
  const a = [0, 1, 2, 3, 4, 5].map(frame);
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
  assert.match(
    d.text,
    /> detection\.moveTo\(2,2\)\n {2}> detection\.moveTo\(2,3\)/,
  );
});

test('compareRuns tells a label before the draw, and a run cut short', () => {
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

test('with a lag, selection may move by up to k frames, positions may not', () => {
  // The second run admits box b a frame late and keeps it a frame longer;
  // its draw differs on those frames only.
  const [a, b] = twoRuns();
  for (const run of [a, b]) {
    run[0].boxes = run[0].boxes.slice(0, 1);
    run[5].boxes = run[5].boxes.slice(0, 1);
  }
  b[1].boxes = b[1].boxes.slice(0, 1);
  b[1].draw[1] = 'detection.moveTo(9,9)';
  b[5].boxes = structuredClone(a[4].boxes);
  b[5].draw[1] = 'detection.moveTo(9,9)';
  assert.notEqual(compareRuns(a, b), null);
  assert.equal(compareRuns(a, b, { lag: 1 }), null);
  // Two frames late is past a lag of 1.
  const late = structuredClone(b);
  late[2].boxes = late[2].boxes.slice(0, 1);
  const d = compareRuns(a, late, { lag: 1 });
  assert.equal(d.frame, 1);
  assert.deepEqual(d.parts, ['selection']);
  // A position must match on every frame where both runs have the box.
  const moved = structuredClone(b);
  moved[3].boxes[1].at = [4, 5, 7];
  const p = compareRuns(a, moved, { lag: 1 });
  assert.equal(p.frame, 3);
  assert.equal(p.parts[0], 'positions');
  assert.equal(p.path, 'boxes flights:b.at');
  // On a frame where the selections are the same, the draw must match.
  const drawn = structuredClone(b);
  drawn[3].draw[0] = 'detection.save()';
  assert.equal(compareRuns(a, drawn, { lag: 1 }).frame, 3);
  // The protected path and tracking must match on every frame.
  const tracked = structuredClone(b);
  tracked[1].tracking['tracked:'] = { sx: 1 };
  assert.deepEqual(compareRuns(a, tracked, { lag: 1 }).parts, ['tracking']);
});

test('a golden keeps hashes past its first frame and names the parts that changed', () => {
  const [a, b] = twoRuns();
  const golden = goldenOf(a);
  assert.equal(golden.first.length, FULL_FRAMES_KEPT);
  assert.deepEqual(golden.hashes, a.map(frameHash));
  assert.equal(compareWithGolden(golden, b), null);
  b[3].boxes[0].admission = 0.5;
  const d = compareWithGolden(golden, b);
  assert.equal(d.frame, 3);
  assert.equal(d.byHash, true);
  assert.deepEqual(d.parts, ['boxes']);
  // On the first frame, kept whole, the difference is field by field.
  const [, c] = twoRuns();
  c[0].diagnostics.boxCount = 3;
  assert.equal(compareWithGolden(golden, c).path, 'diagnostics.boxCount');
  assert.equal(compareWithGolden(golden, b.slice(0, 4)).frame, 4);
});

test('selectionOf lists box membership, label corners and releases', () => {
  const [a] = twoRuns();
  a[0].releases.evictions.push({
    key: 'flights:c',
    reason: 'budget',
    stage: 'selection',
  });
  assert.deepEqual([...selectionOf(a[0])].sort(), [
    'box flights:a',
    'box flights:b',
    'label flights:a ne true',
    'release flights:c budget selection',
  ]);
});

test('encode keeps NaN, null, undefined and the infinities apart', () => {
  assert.deepEqual(
    encode({ b: NaN, a: null, c: undefined, d: Infinity, e: -Infinity }),
    { a: null, b: '$NaN', c: '$undefined', d: '$Infinity', e: '$-Infinity' },
  );
  assert.deepEqual(encode([0.1234567, -0, 1e-9]), [0.123457, 0, 0]);
});

test('a character measures by its font: size, weight and family', () => {
  const base = charAdvance('11px monospace');
  assert.notEqual(charAdvance('12px monospace'), base);
  assert.notEqual(charAdvance('600 11px monospace'), base);
  assert.notEqual(charAdvance('11px sans-serif'), base);
  assert.equal(charAdvance('11px monospace'), base);
});

test('a code path must be main, a tree, or a module with a known hook', async (t) => {
  assert.deepEqual(await loadVariant('main'), {});
  assert.deepEqual(await loadVariant('tree:/some/checkout'), {
    root: '/some/checkout',
  });
  await assert.rejects(loadVariant(undefined), /code path is required/);
  const dir = mkdtempSync(path.join(tmpdir(), 'detection-golden-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name, text) => {
    const file = path.join(dir, name);
    writeFileSync(file, text);
    return file;
  };
  await assert.rejects(
    loadVariant(write('none.mjs', 'export default {};\n')),
    /exports none of/,
  );
  await assert.rejects(
    loadVariant(write('typo.mjs', 'export default { afterFrme() {} };\n')),
    /unrecognised variant keys afterFrme/,
  );
  await assert.rejects(
    loadVariant(write('bad.mjs', 'export default { afterFrame: 1 };\n')),
    /afterFrame is not a function/,
  );
  const ok = await loadVariant(
    write('ok.mjs', 'export default { async afterFrame() {} };\n'),
  );
  assert.equal(typeof ok.afterFrame, 'function');
});
