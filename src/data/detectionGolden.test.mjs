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
import { fileURLToPath } from 'node:url';
import {
  CORE_ROOT,
  RENDERERS,
  SCENES,
  FULL_FRAMES_KEPT,
  charAdvance,
  checkCoverage,
  compareRuns,
  groupExcused,
  presenceDifference,
  compareWithGolden,
  encode,
  frameHash,
  goldenOf,
  selectionOf,
} from '../testSupport/detectionGolden.mjs';
import {
  GOLDEN_DIR,
  assertDistinctCodePaths,
  canonicalCodePath,
  loadVariant,
  mutantTree,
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
        // where the query port has it, `isOccluded` where it has nothing
        // else, or the horizon in numbers the sweep of the sources' rows
        // tests against (a scene whose rows it leaves out takes no other).
        const h = (run) => run.horizonCalls;
        assert.ok(h(cesium).isOccludedAt + h(cesium).horizonNumbers > 0);
        assert.equal(h(isOccluded).isOccludedAt, 0);
        assert.ok(h(isOccluded).isOccluded + h(isOccluded).horizonNumbers > 0);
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
  // The draw is told apart by frame, not contact: it must match on every
  // frame no contact's shift excuses (here, with no settling, frame 3).
  const drawn = structuredClone(b);
  drawn[3].draw[0] = 'detection.save()';
  assert.equal(compareRuns(a, drawn, { lag: 1, settle: 0 })?.frame, 3);
  assert.equal(compareRuns(a, drawn, { lag: 1 }), null);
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

test('a relative tree is resolved where it is typed, and one checkout is not compared with itself', async (t) => {
  assert.equal(canonicalCodePath('tree:.', '/a/b'), 'tree:/a/b');
  assert.equal(canonicalCodePath('tree:../c', '/a/b'), 'tree:/a/c');
  assert.equal(canonicalCodePath('variant.mjs', '/a/b'), '/a/b/variant.mjs');
  assert.equal(canonicalCodePath('main', '/a/b'), 'main');
  // `tree:.` typed in this checkout is `main` again: refused.
  const here = await loadVariant('tree:.', CORE_ROOT);
  assert.throws(
    () => assertDistinctCodePaths({}, here),
    /Both code paths run .*detection\.js/,
  );
  // A relative tree typed in another directory is that directory's tree,
  // in the child too: run from beside a changed tree, its change shows.
  const mutant = mutantTree([
    [
      'return obj.skipLabel === true && obj.tracked !== false;',
      'return obj.skipLabel === true;',
    ],
    [
      'if (skipLabel === true && obj.tracked !== false) flags |= FLAG_TRACKED;',
      'if (skipLabel === true) flags |= FLAG_TRACKED;',
      'data/detectionSource.js',
    ],
  ]);
  t.after(() => mutant.dispose());
  assert.doesNotThrow(() => assertDistinctCodePaths({}, { root: mutant.root }));
  const cwd = process.cwd();
  process.chdir(path.dirname(mutant.root));
  let run;
  try {
    run = await runInChild({
      scene: 'trackedOffscreen',
      renderer: RENDERERS.cesium,
      variant: `tree:./${path.basename(mutant.root)}`,
    });
  } finally {
    process.chdir(cwd);
  }
  assert.notEqual(
    compareWithGolden(readGolden('trackedOffscreen'), run.frames),
    null,
  );
});

test('with a lag, each selection event is matched once and nothing else is excused', async () => {
  const { frames: a } = await runInChild({
    scene: 'moving',
    renderer: RENDERERS.cesium,
  });
  assert.equal(compareRuns(a, structuredClone(a), { lag: 1 }), null);
  const key = a[1].boxes[0].key;
  // A box gone for one frame: its exit and return match nothing.
  const lost = structuredClone(a);
  lost[1].boxes = lost[1].boxes.filter((b) => b.key !== key);
  const d = compareRuns(a, lost, { lag: 1 });
  assert.equal(d?.frame, 1);
  assert.deepEqual(d.parts, ['selection']);
  // A frame drawn with nothing, where every decision is the same.
  const blank = structuredClone(a);
  blank[1].draw = [];
  assert.equal(compareRuns(a, blank, { lag: 1 })?.frame, 1);
  // A hundred render requests.
  const asking = structuredClone(a);
  asking[1].requests.renders += 100;
  assert.equal(compareRuns(a, asking, { lag: 1 })?.frame, 1);
  // All three at once, as the review tried.
  const all = structuredClone(lost);
  all[1].draw = [];
  all[1].requests.renders += 100;
  assert.equal(compareRuns(a, all, { lag: 1 })?.frame, 1);
  // A box a frame late is excused, for that contact only.
  const late = structuredClone(a);
  late[0].boxes = late[0].boxes.filter((b) => b.key !== key);
  assert.notEqual(compareRuns(a, late), null);
  assert.equal(compareRuns(a, late, { lag: 1 }), null);
  const other = late[3].boxes.find((b) => b.key !== key);
  other.admission = other.admission === 1 ? 0.5 : 1;
  const o = compareRuns(a, late, { lag: 1 });
  assert.equal(o?.frame, 3);
  assert.deepEqual(o.parts, ['boxes']);
});

test('with a lag, one event cannot answer two', () => {
  const box = (key) => ({ key, selected: true, at: [0, 0, 0] });
  const frame = (f, keys) => ({
    frame: f,
    draw: [],
    boxes: keys.map(box),
    labels: [],
    protected: [],
    tracking: {},
    releases: { byReason: {}, evictions: [] },
    overlay: {},
    queries: {},
    diagnostics: {},
    requests: {},
  });
  // Expected: k from frame 2 on. Actual: k at 1, gone at 2, back at 3.
  const a = [0, 1, 2, 3, 4].map((f) => frame(f, f >= 2 ? ['k'] : []));
  const b = [0, 1, 2, 3, 4].map((f) =>
    frame(f, f === 1 || f >= 3 ? ['k'] : []),
  );
  const d = compareRuns(a, b, { lag: 1 });
  assert.equal(d?.frame, 2);
  assert.match(d.text, /exit box k|enter box k/);
});

test('with a lag the comparison stays strict: events k frames apart at most, every diagnostic but those a shifted box changes, the collection count included, a path’s subpaths in any order but nothing else reordered', () => {
  const box = (key) => ({ key, selected: true, at: [0, 0, 0] });
  const frame = (f, keys, solved) => ({
    frame: f,
    draw: ['detection.save()'],
    boxes: keys.map(box),
    labels: [],
    protected: [],
    tracking: {},
    releases: { byReason: {}, evictions: [] },
    overlay: {},
    queries: {},
    diagnostics: {
      didSolve: solved,
      boxCount: keys.length,
      observationCount: 7,
    },
    requests: {},
  });
  const solves = (f) => f % 3 === 0;
  const runOf = (from) =>
    Array.from({ length: 12 }, (_, f) =>
      frame(f, f >= from ? ['k'] : [], solves(f)),
    );
  const a = runOf(1);
  // A frame late: in reach. Two frames late, even at a solve: not (a
  // contact dropped for two frames is not a delay).
  assert.equal(compareRuns(a, runOf(2), { lag: 1 }), null);
  assert.match(compareRuns(a, runOf(3), { lag: 1 })?.text, /enter box k/);
  // A box count on a frame its box's shift excuses: excused; elsewhere not.
  const counted = runOf(2);
  counted[1].diagnostics.boxCount = 9;
  assert.equal(compareRuns(a, counted, { lag: 1, settle: 0 }), null);
  counted[10].diagnostics.boxCount = 9;
  assert.deepEqual(compareRuns(a, counted, { lag: 1, settle: 0 })?.parts, [
    'diagnostics',
  ]);
  // An extra solve: caught, on a shifted frame too.
  const solvedMore = runOf(2);
  solvedMore[1].diagnostics.didSolve = true;
  assert.deepEqual(compareRuns(a, solvedMore, { lag: 1 })?.parts, [
    'diagnostics',
  ]);
  // The rows a collection took: compared, with a lag too.
  const taken = structuredClone(a);
  taken[11].diagnostics.observationCount = 0;
  assert.notEqual(compareRuns(a, taken, { lag: 1 }), null);
  // A stroked path's subpaths in another order draw the same; text and
  // another subpath do not.
  const pathOf = (...subpaths) =>
    `overlay.stroke(path[${subpaths.join(' ')}])`;
  const one = 'moveTo(1,1) lineTo(1,2)';
  const two = 'moveTo(5,5) lineTo(5,6)';
  const drawnA = structuredClone(a);
  drawnA[10].draw = [pathOf(one, two), 'overlay.fillText(ab moveTo(1) moveTo(2),0,0)'];
  const swapped = structuredClone(a);
  swapped[10].draw = [pathOf(two, one), 'overlay.fillText(ab moveTo(1) moveTo(2),0,0)'];
  assert.equal(compareRuns(drawnA, swapped, { lag: 1 }), null);
  assert.deepEqual(compareRuns(drawnA, swapped)?.parts, ['draw']);
  const other = structuredClone(a);
  other[10].draw = [pathOf(one, 'moveTo(5,5) lineTo(5,7)'), drawnA[10].draw[1]];
  assert.deepEqual(compareRuns(drawnA, other, { lag: 1 })?.parts, ['draw']);
  const text = structuredClone(drawnA);
  text[10].draw[1] = 'overlay.fillText(ab moveTo(2) moveTo(1),0,0)';
  assert.deepEqual(compareRuns(drawnA, text, { lag: 1 })?.parts, ['draw']);
});

test('presence: every glyph on the same frames, boxes and labels on the same frames (or within a lag), no record no pass', () => {
  const run = (glyphs, boxes) => ({
    frames: glyphs.map(() => ({ labels: [] })),
    presence: glyphs.map((g, f) => ({ glyphs: g, boxes: boxes[f], rects: {} })),
  });
  const g = Array.from({ length: 8 }, () => ['a:1', 'a:2']);
  const b = Array.from({ length: 8 }, () => ['a:1']);
  const expected = run(g, b);
  assert.equal(presenceDifference(expected, run(g, b)), null);
  // A glyph lost for a frame.
  const lost = structuredClone(g);
  lost[2] = ['a:1'];
  assert.match(presenceDifference(expected, run(lost, b))?.text, /glyph a:2 not drawn/);
  // A box gone for two frames, then back; and gone for good from frame 3.
  const flicker = structuredClone(b);
  flicker[1] = [];
  flicker[2] = [];
  assert.match(presenceDifference(expected, run(g, flicker))?.text, /box a:1/);
  const gone = b.map((x, f) => (f >= 3 ? [] : x));
  assert.match(presenceDifference(expected, run(g, gone), { lag: 1 })?.text, /box a:1/);
  // A box flashing in where the expected run has none.
  const flash = structuredClone(b);
  flash[4] = ['a:1', 'a:9'];
  assert.match(presenceDifference(expected, run(g, flash), { lag: 1 })?.text, /box a:9/);
  // A box a frame late, with a lag of 1: the same; without: not.
  const late = b.map((x, f) => (f === 0 ? [] : x));
  assert.equal(presenceDifference(expected, run(g, late), { lag: 1 }), null);
  assert.notEqual(presenceDifference(expected, run(g, late)), null);
  // No record, or other frames: a difference, never a pass.
  assert.notEqual(presenceDifference(expected, { frames: expected.frames }), null);
  assert.notEqual(presenceDifference(expected, run(g.slice(1), b.slice(1))), null);
});

test('a shifted contact excuses what it drew, never another draw', () => {
  const box = (key) => ({ key, selected: true, at: [0, 0, 0] });
  const frame = (f, keys, draw) => ({
    frame: f,
    draw,
    boxes: keys.map(box),
    labels: [],
    protected: [],
    tracking: {},
    releases: { byReason: {}, evictions: [] },
    overlay: {},
    queries: {},
    diagnostics: { didSolve: false },
    requests: {},
  });
  const mine = 'moveTo(100,100) lineTo(100,95)';
  const other = 'moveTo(500,500) lineTo(500,495)';
  const drawOf = (withMine, withOther) => [
    'overlay.strokeStyle=#fff',
    `overlay.stroke(path[${[withMine && mine, withOther && other].filter(Boolean).join(' ')}])`,
  ];
  // Box k from frame 2 in the expected run, frame 3 in the actual: k's own
  // subpath at (100, 100) is excused on the frames between.
  const a = Array.from({ length: 6 }, (_, f) =>
    frame(f, f >= 2 ? ['k'] : [], drawOf(f >= 2, true)),
  );
  const b = Array.from({ length: 6 }, (_, f) =>
    frame(f, f >= 3 ? ['k'] : [], drawOf(f >= 3, true)),
  );
  const rects = (from) =>
    Array.from({ length: 6 }, (_, f) => ({
      glyphs: [],
      boxes: f >= from ? ['k'] : [],
      rects: f >= from ? { k: [100, 100, 6, 6] } : {},
    }));
  const presence = { expected: rects(2), actual: rects(3) };
  assert.equal(compareRuns(a, b, { lag: 1, presence }), null);
  // Another contact's draw gone on that frame: caught.
  const without = structuredClone(b);
  without[2].draw = drawOf(false, false);
  assert.deepEqual(compareRuns(a, without, { lag: 1, presence })?.parts, ['draw']);
});

test('a stale detection pass is caught: the layers keep their view by pass', async (t) => {
  const mutant = mutantTree([['_detectionPass += 1;', '_detectionPass = 1;']]);
  t.after(() => mutant.dispose());
  const { frames } = await runInChild({
    scene: 'descentFade',
    renderer: RENDERERS.cesium,
    variant: `tree:${mutant.root}`,
  });
  assert.notEqual(compareWithGolden(readGolden('descentFade'), frames), null);
});

test('which contacts are tracked is caught: flights say tracked as the real layer does', async (t) => {
  // The rule as detection reads it of an object, and as it packs one.
  for (const [replace, packed] of [
    [
      'return obj.skipLabel === true;',
      'if (skipLabel === true) flags |= FLAG_TRACKED;',
    ],
    [
      'return obj.skipLabel === true && obj.tracked === false;',
      'if (skipLabel === true && obj.tracked === false) flags |= FLAG_TRACKED;',
    ],
  ]) {
    const mutant = mutantTree([
      ['return obj.skipLabel === true && obj.tracked !== false;', replace],
      [
        'if (skipLabel === true && obj.tracked !== false) flags |= FLAG_TRACKED;',
        packed,
        'data/detectionSource.js',
      ],
    ]);
    t.after(() => mutant.dispose());
    const { frames } = await runInChild({
      scene: 'trackedOffscreen',
      renderer: RENDERERS.cesium,
      variant: `tree:${mutant.root}`,
    });
    assert.notEqual(
      compareWithGolden(readGolden('trackedOffscreen'), frames),
      null,
      replace,
    );
  }
});

test('emergencyLane draws its emergency brackets over the other flights', async () => {
  const { DETECTION_THEME_MAP } =
    await import('../overlays/worldOverlayTokens.js');
  const { tiers } = DETECTION_THEME_MAP._default;
  const { frames } = await runInChild({
    scene: 'emergencyLane',
    renderer: RENDERERS.cesium,
  });
  let checked = 0;
  for (const { frame, draw } of frames) {
    // The bracket strokes of the frame, by colour, in order.
    const colours = [];
    let style = '';
    for (const line of draw) {
      const set = /^overlay\.strokeStyle=(.*)$/.exec(line);
      if (set) style = set[1];
      else if (line.startsWith('overlay.stroke(path[')) colours.push(style);
    }
    const first = colours.indexOf(tiers.emergency);
    if (first < 0) continue;
    checked++;
    // After the first emergency bracket, no other flight's: only emergency
    // brackets, their dark casing, and satellites, drawn in the orbital
    // lane over the flights' lane.
    const after = colours
      .slice(first)
      .filter(
        (c) => c !== tiers.emergency && c !== '#05080C' && c !== tiers.space,
      );
    assert.deepEqual(after, [], `frame ${frame}`);
    assert.ok(
      colours.slice(0, first).includes(tiers.civil),
      `frame ${frame}: other flights are drawn first`,
    );
  }
  assert.equal(
    checked,
    frames.length,
    'every frame draws an emergency bracket',
  );
});

const PORT_SCENES = [
  'portTraffic',
  'portRegional',
  'portSpotlight',
  'portLimb',
  'portVessels',
  'portSatellites',
  'portCap',
];

test('the scenes whose layers give detection sources are the same frames as the same layers handing objects', async (t) => {
  const variant = fileURLToPath(
    new URL('../testSupport/detectionGoldenObjects.mjs', import.meta.url),
  );
  await t.test('scenes', { concurrency: 3 }, async (s) => {
    for (const scene of PORT_SCENES)
      s.test(scene, async () => {
        const { frames, coverage } = await runInChild({
          scene,
          renderer: RENDERERS.cesium,
          variant,
        });
        // Objects only: no source was read.
        assert.ok(coverage.every((c) => c.sourced === 0));
        assert.equal(compareWithGolden(readGolden(scene), frames), null);
      });
  });
});

test('sources sent through a transport that copies them as postMessage does, at once, are the same frames', async (t) => {
  const variant = fileURLToPath(
    new URL('../testSupport/detectionGoldenLoopback.mjs', import.meta.url),
  );
  const lag = process.env.DETECTION_GOLDEN_LAG;
  process.env.DETECTION_GOLDEN_LAG = '0';
  t.after(() => {
    if (lag === undefined) delete process.env.DETECTION_GOLDEN_LAG;
    else process.env.DETECTION_GOLDEN_LAG = lag;
  });
  for (const scene of PORT_SCENES) {
    const { frames } = await runInChild({
      scene,
      renderer: RENDERERS.cesium,
      variant,
    });
    assert.equal(compareWithGolden(readGolden(scene), frames), null, scene);
  }
});

/** Run `fn` with the worker variant's environment set, then put it back. */
async function withWorkerEnv(env, fn) {
  const before = {};
  for (const key of Object.keys(env)) {
    before[key] = process.env[key];
    process.env[key] = env[key];
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(before))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  }
}

const SWEEP_WORKER_VARIANT = fileURLToPath(
  new URL('../testSupport/detectionGoldenSweepWorker.mjs', import.meta.url),
);

test('through a worker, groups count off-screen rows from its samples an answer late while the camera moves, and give the very frames of today once it rests', async () => {
  const scene = 'portGroupsRest';
  const rest = SCENES[scene].groupRestFrame;
  const main = await runInChild({ scene, renderer: RENDERERS.cesium });
  const worker = await withWorkerEnv({ DETECTION_GOLDEN_LAG: '0' }, () =>
    runInChild({
      scene,
      renderer: RENDERERS.cesium,
      variant: SWEEP_WORKER_VARIANT,
    }),
  );
  const used = worker.presence.filter((p) => p.groupSamples > 0).length;
  assert.ok(used > 30, `${used} frames counted the worker's samples`);
  // Each an answer to the paint before (the newest answer, at once).
  for (const [f, p] of worker.presence.entries())
    if (p.groupSamples > 0) assert.equal(p.groupSampleAge, 1, `frame ${f}`);
  // At rest the samples are the very ones the page works out: every part
  // of every frame the same, with nothing excused.
  const d = compareRuns(main.frames.slice(rest + 1), worker.frames.slice(rest + 1));
  assert.equal(d, null, d?.text);
  assert.ok(worker.presence.slice(rest + 1).every((p) => p.groupSamples > 0));
  // While it moves, only the badges differ.
  const all = compareRuns(main.frames, worker.frames, {
    presence: { expected: main.presence, actual: worker.presence },
  });
  assert.equal(all, null, all?.text);
  assert.ok(
    compareRuns(main.frames.slice(0, rest), worker.frames.slice(0, rest)) !==
      null,
    'the badges differ while the camera moves (the check is not idle)',
  );
  const presence = presenceDifference(main, worker);
  assert.equal(presence, null, presence?.text);
});

test('groups count a worker\'s samples only from an answer at most two paints old: answers three paints late, or a worker stalled, give none, and every frame is today\'s but for the badges', async () => {
  const scene = 'portGroupsRest';
  const main = await runInChild({ scene, renderer: RENDERERS.cesium });
  for (const [env, from] of [
    [{ DETECTION_GOLDEN_LAG: '1' }, null],
    [{ DETECTION_GOLDEN_LAG: '2' }, null],
    [{ DETECTION_GOLDEN_LAG: '3' }, 0],
    [{ DETECTION_GOLDEN_LAG: '0', DETECTION_GOLDEN_WORKER: 'stall@8' }, 11],
  ]) {
    const worker = await withWorkerEnv(env, () =>
      runInChild({
        scene,
        renderer: RENDERERS.cesium,
        variant: SWEEP_WORKER_VARIANT,
      }),
    );
    const label = JSON.stringify(env);
    for (const [f, p] of worker.presence.entries())
      if (p.groupSamples > 0)
        assert.ok(p.groupSampleAge <= 2, `${label} frame ${f}: ${p.groupSampleAge}`);
    if (from !== null) {
      const late = worker.presence.slice(from);
      assert.ok(late.every((p) => p.groupSamples === 0), label);
      const d = compareRuns(main.frames.slice(from), worker.frames.slice(from));
      assert.equal(d, null, `${label}: ${d?.text}`);
    } else
      assert.ok(worker.presence.some((p) => p.groupSamples > 0), label);
    const all = compareRuns(main.frames, worker.frames, {
      presence: { expected: main.presence, actual: worker.presence },
    });
    assert.equal(all, null, `${label}: ${all?.text}`);
  }
});

test('the group excuse takes out a badge on a frame that counted samples and nothing else', () => {
  const frame = (draw, groups) => ({
    frame: 0,
    draw,
    boxes: [],
    labels: [],
    protected: [],
    tracking: {},
    releases: { byReason: {}, evictions: [] },
    overlay: {},
    queries: {},
    diagnostics: { didSolve: false, bracketGroups: groups },
    requests: {},
  });
  const badge = (n, x) => [
    'overlay.fillStyle=#8cefff',
    `overlay.fillText(${n},${x},200)`,
  ];
  const glyph = (x) => [`overlay.stroke(path[moveTo(${x},400) lineTo(${x},395)])`];
  const presenceOf = (samples, x) => [
    { glyphs: [], boxes: [], rects: {}, badges: [x, 200, 12, 8], groupSamples: samples },
  ];
  const a = [frame([...badge(14, 100), ...glyph(500)], [{ count: 14 }])];
  const b = [frame([...badge(11, 104), ...glyph(500)], [{ count: 11 }])];
  const presence = (samples) => ({
    expected: presenceOf(0, 100),
    actual: presenceOf(samples, 104),
  });
  // The badge's count and place excused where the frame counted samples.
  assert.equal(compareRuns(a, b, { presence: presence(5) }), null);
  // Not where it did not.
  assert.notEqual(compareRuns(a, b, { presence: presence(0) }), null);
  // A glyph elsewhere is never excused.
  const moved = [frame([...badge(11, 104), ...glyph(520)], [{ count: 11 }])];
  assert.notEqual(compareRuns(a, moved, { presence: presence(5) }), null);
  // Another diagnostic is never excused.
  const other = structuredClone(b);
  other[0].diagnostics.boxCount = 3;
  assert.notEqual(compareRuns(a, other, { presence: presence(5) }), null);
  // The excuse leaves frames that counted none as they are.
  const [ea, eb] = groupExcused(a, b, { expected: presenceOf(0, 100), actual: presenceOf(0, 104) });
  assert.equal(ea, a);
  assert.equal(eb, b);
});

test('a row the layer hands whatever the horizon is not left out past it: caught (portLimb)', async (t) => {
  // In the page's walk and in its walk through the index.
  const mutant = mutantTree([
    [
      '(source.flags[slot] & (FLAG_TRACKED | FLAG_UNCULLED)) === 0 &&',
      '(source.flags[slot] & FLAG_TRACKED) === 0 &&',
    ],
    [
      '(flags[slot] & (FLAG_TRACKED | FLAG_UNCULLED)) === 0 &&',
      '(flags[slot] & FLAG_TRACKED) === 0 &&',
    ],
  ]);
  t.after(() => mutant.dispose());
  const { frames } = await runInChild({
    scene: 'portLimb',
    renderer: RENDERERS.cesium,
    variant: `tree:${mutant.root}`,
  });
  assert.notEqual(compareWithGolden(readGolden('portLimb'), frames), null);
});

test('a source taking its first rows to the cap is caught taking a stride (portCap)', async (t) => {
  const mutant = mutantTree([
    [
      'cap === n || source.params[PARAM_TAKE_FIRST] === 1',
      'cap === n',
    ],
  ]);
  t.after(() => mutant.dispose());
  const { frames } = await runInChild({
    scene: 'portCap',
    renderer: RENDERERS.cesium,
    variant: `tree:${mutant.root}`,
  });
  assert.notEqual(compareWithGolden(readGolden('portCap'), frames), null);
});
