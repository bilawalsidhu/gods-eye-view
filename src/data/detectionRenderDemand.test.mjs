

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  DETECTION_ENABLE_FADE_MS,
  DETECTION_PAINT_SKIP_THRESHOLD_MS,
  SCANLINE_PERIOD_PX,
  SCANLINE_STEP_MS,
  countAnimatingRenderEntries,
  detectionNeedsFollowUpFrame,
  detectionPaintSkipDecision,
  renderEntryIsAnimating,
  scanlineOffsetPx,
} from './detectionRenderDemand.js';

test('a follow-up frame is owed only while work spans frames', () => {
  const base = { active: true, enabledAtMs: 1_000, fadeMs: DETECTION_ENABLE_FADE_MS };

  assert.equal(detectionNeedsFollowUpFrame({ ...base, nowMs: 1_000 }), true);
  assert.equal(detectionNeedsFollowUpFrame({ ...base, nowMs: 1_000 + DETECTION_ENABLE_FADE_MS - 1 }), true);
  assert.equal(detectionNeedsFollowUpFrame({ ...base, nowMs: 1_000 + DETECTION_ENABLE_FADE_MS }), false,
    'the chain must terminate exactly when the fade lands');
  assert.equal(detectionNeedsFollowUpFrame({ ...base, nowMs: 9_999_999 }), false);

  assert.equal(detectionNeedsFollowUpFrame({ ...base, nowMs: 9_999_999, animatingLabelCount: 3 }), true);
  assert.equal(detectionNeedsFollowUpFrame({ ...base, nowMs: 9_999_999, animatingLabelCount: 0 }), false);

  assert.equal(detectionNeedsFollowUpFrame({ ...base, nowMs: 9_999_999, solvePending: true }), true);
  assert.equal(detectionNeedsFollowUpFrame({ ...base, nowMs: 9_999_999, solvePending: false }), false);
});

test('nothing is owed while detection is off or suspended — that is the whole point', () => {
  for (const extra of [{}, { animatingLabelCount: 5 }, { solvePending: true }]) {
    assert.equal(
      detectionNeedsFollowUpFrame({ active: false, nowMs: 1_000, enabledAtMs: 1_000, ...extra }),
      false,
      'an inactive overlay must never keep the scene awake',
    );
  }
});

test('a broken or backward clock terminates demand instead of extending it', () => {

  for (const nowMs of [undefined, null, NaN, Infinity]) {
    assert.equal(detectionNeedsFollowUpFrame({ active: true, nowMs, enabledAtMs: 0 }), false);
  }
  for (const enabledAtMs of [undefined, null, NaN, Infinity]) {
    assert.equal(detectionNeedsFollowUpFrame({ active: true, nowMs: 1_000, enabledAtMs }), false);
  }
  assert.equal(detectionNeedsFollowUpFrame(), false, 'no argument at all is still not an animation');

  assert.equal(
    detectionNeedsFollowUpFrame({ active: true, nowMs: 500, enabledAtMs: 1_000 }),
    false,
    'a backward clock must fail toward idle',
  );
  assert.equal(
    detectionNeedsFollowUpFrame({ active: true, nowMs: -5_000, enabledAtMs: 1_000 }),
    false,
  );
});

test('a label fading IN is animating, not just one fading out', () => {

  assert.equal(renderEntryIsAnimating({ selected: true, temporalAlpha: 0.01 }), true,
    'a label that has just been selected is still climbing');
  assert.equal(renderEntryIsAnimating({ selected: true, temporalAlpha: 0.5 }), true);
  assert.equal(renderEntryIsAnimating({ selected: true, temporalAlpha: 1 }), false,
    'a settled label is done — otherwise every visible label would demand frames forever');

  assert.equal(renderEntryIsAnimating({ selected: false, temporalAlpha: 1 }), true);
  assert.equal(renderEntryIsAnimating({ selected: false, temporalAlpha: 0.2 }), true);

  assert.equal(renderEntryIsAnimating(null), false);
  assert.equal(renderEntryIsAnimating(undefined), false);

  assert.equal(countAnimatingRenderEntries([]), 0);
  assert.equal(countAnimatingRenderEntries([
    { selected: true, temporalAlpha: 1 },
    { selected: true, temporalAlpha: 0.4 },
    { selected: false, temporalAlpha: 0.7 },
    { selected: true, temporalAlpha: 1 },
  ]), 2);

  const settled = Array.from({ length: 40 }, () => ({ selected: true, temporalAlpha: 1 }));
  assert.equal(countAnimatingRenderEntries(settled), 0);
});

test('a skipped paint always hands its frame forward — skip and re-request are one decision', () => {

  const heavy = DETECTION_PAINT_SKIP_THRESHOLD_MS + 13;

  const skipped = detectionPaintSkipDecision({ layoutChanged: false, lastPaintMs: heavy, frameCount: 1 });
  assert.deepEqual(skipped, { skip: true, requestFollowUp: true },
    'a skip must carry its own follow-up request');

  for (const input of [
    { layoutChanged: true, lastPaintMs: heavy, frameCount: 1 },
    { layoutChanged: false, lastPaintMs: heavy, frameCount: 2 },
    { layoutChanged: false, lastPaintMs: 1, frameCount: 1 },
    { layoutChanged: false, lastPaintMs: DETECTION_PAINT_SKIP_THRESHOLD_MS, frameCount: 1 },
  ]) {
    assert.deepEqual(detectionPaintSkipDecision(input), { skip: false, requestFollowUp: false },
      `expected a paint for ${JSON.stringify(input)}`);
  }

  for (const layoutChanged of [true, false]) {
    for (const lastPaintMs of [0, 1, 22, 23, 35, 500, NaN]) {
      for (const frameCount of [0, 1, 2, 3, 41, 100]) {
        const d = detectionPaintSkipDecision({ layoutChanged, lastPaintMs, frameCount });
        assert.equal(d.requestFollowUp, d.skip,
          `skip/re-request diverged at ${JSON.stringify({ layoutChanged, lastPaintMs, frameCount })}`);
      }
    }
  }

  const first = detectionPaintSkipDecision({ layoutChanged: false, lastPaintMs: heavy, frameCount: 7 });
  const second = detectionPaintSkipDecision({ layoutChanged: false, lastPaintMs: heavy, frameCount: 8 });
  assert.equal(first.skip, true);
  assert.equal(second.skip, false, 'the very next frame paints — a skip costs one frame, not the work');

  assert.deepEqual(detectionPaintSkipDecision(), { skip: false, requestFollowUp: false },
    'no input is not a reason to drop a frame');
});

test('the scanline scrolls off the clock, at an exact 60 fps cadence', () => {

  assert.equal(SCANLINE_STEP_MS, 1000 / 60);
  assert.equal(SCANLINE_PERIOD_PX, 4);
  assert.equal(scanlineOffsetPx(0), 0);
  assert.equal(scanlineOffsetPx(SCANLINE_STEP_MS), 2);
  assert.equal(scanlineOffsetPx(SCANLINE_STEP_MS * 2), 0);
  assert.equal(scanlineOffsetPx(SCANLINE_STEP_MS * 3), 2);

  const walk = Array.from({ length: 12 }, (_, i) => scanlineOffsetPx(SCANLINE_STEP_MS * i + 0.001));
  for (let i = 1; i < walk.length; i++) {
    assert.notEqual(walk[i], walk[i - 1], `frame ${i} repeated the previous offset`);
  }

  for (const t of [1, 1_000, 1_700_000_000_000, 1_700_000_000_016]) {
    const offset = scanlineOffsetPx(t);
    assert.ok(offset >= 0 && offset < SCANLINE_PERIOD_PX, `offset ${offset} outside the period at t=${t}`);
  }

  const stepStart = SCANLINE_STEP_MS * 100;
  assert.equal(scanlineOffsetPx(stepStart), scanlineOffsetPx(stepStart + SCANLINE_STEP_MS - 1));
  assert.equal(scanlineOffsetPx(Number.NaN), 0, 'a broken clock paints a stable pattern, not a wandering one');
});

test('paint and demand share one timestamp, so the terminal frame is painted', async () => {

  const { acquireAlpha } = await import('./detectionDraw.js');
  const enabledAtMs = 10_000;
  for (const age of [0, 1, 100, 219, 219.9, DETECTION_ENABLE_FADE_MS, DETECTION_ENABLE_FADE_MS + 1]) {
    const nowMs = enabledAtMs + age;
    const alpha = acquireAlpha(enabledAtMs, nowMs, DETECTION_ENABLE_FADE_MS);
    const owed = detectionNeedsFollowUpFrame({
      active: true, nowMs, enabledAtMs, fadeMs: DETECTION_ENABLE_FADE_MS,
    });
    if (alpha < 1) {
      assert.equal(owed, true, `age ${age}: painted alpha ${alpha} but no successor frame was owed`);
    } else {
      assert.equal(owed, false, `age ${age}: alpha has settled, demand must end on this frame`);
    }
  }
});

test('detection holds nothing, and asks for its own frames instead', async () => {
  const source = await readFile(new URL('./detection.js', import.meta.url), 'utf8');

  assert.doesNotMatch(source, /holdContinuousRender/,
    'detection must never take a continuous-render hold — that is the regression');
  assert.doesNotMatch(source, /releaseContinuousRender/,
    'and with no hold there is nothing to release');

  assert.match(source, /governorRequestRender\('detection-visibility'\)/,
    'mode/suspend transitions request their own repaint');
  assert.match(source, /if \(detectionNeedsFollowUpFrame\(\{[\s\S]*?\}\)\) \{\s*\n\s*governorRequestRender\('detection-animation'\);/,
    'the follow-up frame is gated on the policy, never unconditional');

  const paintLane = /function _paintDetectionLane\([\s\S]*?\n\}/.exec(source)?.[0];
  assert.ok(paintLane, 'detection.js still has a paint lane');
  assert.doesNotMatch(paintLane, /nowMs: Date\.now\(\)/,
    'demand must not re-sample the clock — that is the dropped terminal frame');
  assert.match(paintLane, /nowMs: Number\.isFinite\(frame\.timestamp\) \? frame\.timestamp : _nowMs\(\)/);
  assert.match(paintLane, /animatingLabelCount: result\.animatingCount/,
    'demand counts fades in both directions');

  assert.match(source, /const animatingCount = countAnimatingRenderEntries\(renderEntries\);/,
    'the demand count comes from the both-directions counter, not the fade-out tail');
  assert.match(source, /const fadingCount = countFadingRenderEntries\(renderEntries\);/,
    'and the published fade-out diagnostic keeps its own, unchanged meaning');
  assert.match(paintLane, /solvePending: result\.solvePending === true/,
    'and an unrun solve keeps the chain alive');

  const emptyExit = /\/\/ Drop the replay buffer with it[\s\S]*?return \{ didSolve: false[^\n]*\n/.exec(source)?.[0];
  assert.ok(emptyExit, 'the zero-objects exit is still identifiable');
  assert.match(emptyExit, /_labelSolveDirty = false;/,
    'the zero-objects exit settles the solve instead of carrying it forward');
  assert.match(emptyExit, /solvePending: false/,
    'and reports no outstanding solve — nothing detectable means nothing to place');

  const drawOverlay = /function _drawOverlay\([\s\S]*?\n\}/.exec(source)?.[0];
  assert.ok(drawOverlay, 'detection.js still has a draw pass');
  assert.doesNotMatch(drawOverlay, /Date\.now\(\)/,
    'the draw pass must run on the frame timestamp, not a wall clock');
  assert.match(drawOverlay, /const now = Number\.isFinite\(frame\.timestamp\) \? frame\.timestamp : _nowMs\(\);/);
  assert.match(source, /_enableTime = _nowMs\(\);/,
    'the enable stamp shares the monotonic clock the fade is measured against');

  const shouldPaint = /function _shouldPaintDetectionLane\([\s\S]*?\n\}/.exec(source)?.[0];
  assert.ok(shouldPaint, 'the relief valve is still there');
  assert.match(shouldPaint, /detectionPaintSkipDecision\(\{/,
    'the valve asks the shared policy instead of inlining its own threshold');
  assert.doesNotMatch(shouldPaint, /_lastPaintMs > 22/,
    'the old inline threshold must be gone, not shadowing the policy');
  assert.match(shouldPaint, /if \(decision\.requestFollowUp\) governorRequestRender\('detection-paint-skipped'\)/,
    'skipping a paint must hand the request forward, not swallow it');

  const scanlines = /function _drawScanlines\([\s\S]*?\n\}/.exec(source)?.[0];
  assert.ok(scanlines, 'detection.js still draws scanlines');
  assert.doesNotMatch(scanlines, /_frameCount/,
    'the scroll offset must come from the clock, not from a frame counter');
  assert.match(scanlines, /scanlineOffsetPx\(nowMs\)/,
    'and from the shared policy so the two cannot drift');
});

test('a layer whose detectable set changed dirties the solve', async () => {

  const detection = await readFile(new URL('./detection.js', import.meta.url), 'utf8');
  assert.match(detection, /export function markDetectionSourcesChanged\(/,
    'detection exposes the source-change hook');
  const hook = /export function markDetectionSourcesChanged\([\s\S]*?\n\}/.exec(detection)[0];
  assert.match(hook, /_labelSolveDirty = true;/, 'and it really dirties the solve');
  assert.doesNotMatch(hook, /governorRequestRender/,
    'the caller already requests the frame — asking twice would double every tick');
  assert.match(hook, /if \(_mode === MODE_OFF\) return;/,
    'and it stays inert while detection is off');

  const manager = await readFile(new URL('./manager.js', import.meta.url), 'utf8');
  assert.match(manager, /import \{ markDetectionSourcesChanged \} from '\.\/detection\.js';/);

  assert.match(manager, /governorRequestRender\(`layer-tick:\$\{layerId\}`\);[\s\S]{0,700}?markDetectionSourcesChanged\(`layer-tick:\$\{layerId\}`\);/,
    'a poll tick marks the solve dirty alongside its render request');
  assert.match(manager, /governorRequestRender\('layer-visibility'\);[\s\S]{0,400}?markDetectionSourcesChanged\('layer-visibility'\);/,
    'so does a layer appearing or disappearing');
});

test('the render-governor gate covers the parked case, with teeth on the painter', async () => {

  const gate = await readFile(new URL('../../scripts/qa-perf.mjs', import.meta.url), 'utf8');
  assert.match(gate, /detection ON takes NO continuous-render hold/);
  assert.match(gate, /idle parked scene with detection ON \(≤4 fires \/ 5s\)/);
  assert.match(gate, /detection ON costs no more idle frames than detection OFF/);
  assert.match(gate, /detection ON still repaints promptly on camera motion/,
    'quiet must not be allowed to mean stale');
  assert.match(gate, /detection is still PAINTING, not merely quiet/,
    'and the activity check must reach the painter, not just the scene');

  assert.match(gate, /const settleUntilQuiet = async \(/,
    'the idle windows wait for quiet rather than sleeping a fixed time');
  assert.match(gate, /const HUD_SUMMARY_INTERVAL_MS = 15_000;/,
    'the quiet run is derived from the app cadence it has to outlast');
  assert.match(gate, /QUIET_RUN_WINDOWS = Math\.ceil\(HUD_SUMMARY_INTERVAL_MS \/ 1_000\) \+ 1/,
    'one full summary refresh period, plus a second of margin');
  assert.match(gate, /requiredConsecutive = QUIET_RUN_WINDOWS/,
    'and the settle actually requires that run, rather than a shorter constant');
  assert.match(gate, /else \{ if \(consecutive > 0\) restarts \+= 1; consecutive = 0; \}/,
    'any activity restarts the run, so it cannot straddle the deferred burst');
  assert.match(gate, /check\('the parked scene holds a settled quiet run before the idle window is counted', idleSettle\.quiet/,
    'quiet that never arrives is asserted as a failure, not skipped past');
  assert.match(gate, /check\('the scene holds a settled quiet run again before the second idle window', teardownSettle\.quiet/);
  assert.match(gate, /idle parked scene stops rendering \(≤4 fires \/ 5s\)/,
    'the threshold inside the settled window stays untouched');
});

test('aircraft brackets stay prompt because the aircraft layers hold the render loop', async () => {
  for (const file of ['./flights.js', './militaryFlights.js']) {
    const source = await readFile(new URL(file, import.meta.url), 'utf8');
    const enable = /\n  enable\([\s\S]*?\n  \},/.exec(source)?.[0];
    assert.ok(enable, `${file}: enable() is still identifiable`);
    assert.match(
      enable,
      /holdContinuousRender\('(flights|military)'\)/,
      `${file}: enabling the layer must hold continuous render — detection no longer ` +
      'holds one, so this is what keeps its AIR brackets repainting on a parked scene',
    );
    assert.match(
      source,
      /releaseContinuousRender\('(flights|military)'\)/,
      `${file}: and the hold must be released, or the governor can never idle`,
    );
  }
});
