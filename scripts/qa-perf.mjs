#!/usr/bin/env node

import puppeteer from 'puppeteer';

const argv = process.argv;
const url = argv.includes('--url') ? argv[argv.indexOf('--url') + 1] : 'http://localhost:4173';

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass });
  const tag = pass ? 'PASS' : 'FAIL';
  console.log(`  [${tag}] ${name}${detail ? ` — ${JSON.stringify(detail)}` : ''}`);
}

const browser = await puppeteer.launch({
  headless: 'new',
  protocolTimeout: 300_000,
  args: [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--window-size=1440,900',

    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
  ],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 860 });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !!window.__godsEyeView?.viewer, { timeout: 90_000 });

  await new Promise((r) => setTimeout(r, 15_000));

  await page.evaluate(async () => {
    const gev = window.__godsEyeView;
    const v = gev.viewer;
    v.camera.cancelFlight();
    const ell = v.scene.globe.ellipsoid;
    v.camera.setView({
      destination: ell.cartographicToCartesian({
        longitude: -97.74 * Math.PI / 180, latitude: 30.27 * Math.PI / 180, height: 60_000,
      }),
      orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
    });
    for (const [id, entry] of gev.dataManager.layers) {
      if (entry.enabled) { try { await gev.dataManager.setEnabled(id, false, { origin: 'user' }); } catch {                               } }
    }
  });

  await new Promise((r) => setTimeout(r, 12_000));

  const countFrames = (windowMs) => page.evaluate((ms) => new Promise((resolve) => {
    const scene = window.__godsEyeView.viewer.scene;
    let renders = 0; let rafs = 0;
    const remove = scene.postRender.addEventListener(() => { renders += 1; });
    const t0 = performance.now();
    const tick = () => {
      rafs += 1;
      if (performance.now() - t0 < ms) requestAnimationFrame(tick);
      else { remove(); resolve({ renders, rafs }); }
    };
    requestAnimationFrame(tick);
  }), windowMs);

  const diag = () => page.evaluate(() => window.__godsEyeView.getRenderGovernorDiagnostics?.()
    || window.__gevRenderGovernor?.getDiagnostics?.() || null);

  const HUD_SUMMARY_INTERVAL_MS = 15_000;

  const QUIET_RUN_WINDOWS = Math.ceil(HUD_SUMMARY_INTERVAL_MS / 1_000) + 1;

  const settleUntilQuiet = async (maxMs = 120_000, requiredConsecutive = QUIET_RUN_WINDOWS) => {
    const deadline = Date.now() + maxMs;
    let windows = 0;
    let consecutive = 0;
    let busiest = 0;
    let restarts = 0;
    while (Date.now() < deadline) {
      windows += 1;
      const { renders } = await countFrames(1_000);
      busiest = Math.max(busiest, renders);
      if (renders === 0) consecutive += 1;
      else { if (consecutive > 0) restarts += 1; consecutive = 0; }
      if (consecutive >= requiredConsecutive) {
        return { quiet: true, windows, busiest, restarts, ranFor: consecutive, needRun: requiredConsecutive };
      }
    }

    return { quiet: false, windows, busiest, restarts, ranFor: consecutive, needRun: requiredConsecutive };
  };

  const idleSettle = await settleUntilQuiet();
  const idle = await countFrames(5_000);
  const d1 = await diag();

  check('the parked scene holds a settled quiet run before the idle window is counted', idleSettle.quiet, idleSettle);
  check('governor reports idle mode with zero layers', d1?.mode === 'idle', d1);
  check('idle parked scene stops rendering (≤4 fires / 5s)', idle.renders <= 4, idle);

  const detectionDefault = await page.evaluate(
    () => window.__godsEyeView.styleManager.getDetectionState?.() || null,
  );
  check(
    'precondition: detection is ON at its first-run default (Dense @ 75)',
    detectionDefault?.detectionMode === 'DENSE' && detectionDefault?.densityPct === 75,
    detectionDefault,
  );
  check(
    'detection ON takes NO continuous-render hold',
    d1?.mode === 'idle' && !d1.holds.includes('detection'),
    d1,
  );

  await page.evaluate(() => { window.__godsEyeView.styleManager._setDetectionMode('OFF'); });
  await new Promise((r) => setTimeout(r, 1_500));
  const idleDetectOff = await countFrames(5_000);
  check('idle baseline with detection OFF (≤4 fires / 5s)', idleDetectOff.renders <= 4, idleDetectOff);

  await page.evaluate(() => { window.__godsEyeView.styleManager._setDetectionMode('DENSE'); });
  await new Promise((r) => setTimeout(r, 1_500));
  const idleDetectOn = await countFrames(5_000);
  const dDetect = await diag();
  check('idle parked scene with detection ON (≤4 fires / 5s)', idleDetectOn.renders <= 4, idleDetectOn);
  check(
    'detection ON costs no more idle frames than detection OFF',
    idleDetectOn.renders <= idleDetectOff.renders + 2,
    { on: idleDetectOn.renders, off: idleDetectOff.renders },
  );
  check(
    'governor still idle with detection ON',
    dDetect?.mode === 'idle' && !dDetect.holds.includes('detection'),
    dDetect,
  );

  const detectMove = await Promise.all([
    countFrames(2_500),
    page.evaluate(() => new Promise((resolve) => {
      const v = window.__godsEyeView.viewer;
      let steps = 0;
      const id = setInterval(() => {
        v.camera.moveForward(50);
        steps += 1;
        if (steps >= 20) { clearInterval(id); resolve(true); }
      }, 60);
    })),
  ]).then(([frames]) => frames);
  check(
    'detection ON still repaints promptly on camera motion (≥10 / 2.5s)',
    detectMove.renders >= 10,
    detectMove,
  );

  const detectPainted = await page.evaluate(() => new Promise((resolve) => {
    const gev = window.__godsEyeView;
    const before = gev.styleManager.getDetectionDiagnostics?.()?.frameCount ?? null;
    let paints = 0;

    let last = gev.styleManager.getDetectionDiagnostics?.();
    const remove = gev.viewer.scene.postRender.addEventListener(() => {
      const now = gev.styleManager.getDetectionDiagnostics?.();
      if (now && now !== last) { paints += 1; last = now; }
    });
    let steps = 0;
    const id = setInterval(() => {
      gev.viewer.camera.moveForward(50);
      steps += 1;
      if (steps >= 20) {
        clearInterval(id);
        setTimeout(() => {
          remove();
          resolve({ paints, before, after: gev.styleManager.getDetectionDiagnostics?.()?.frameCount ?? null });
        }, 400);
      }
    }, 60);
  }));
  check(
    'detection is still PAINTING, not merely quiet (≥5 painted frames on motion)',
    detectPainted.paints >= 5,
    detectPainted,
  );
  await new Promise((r) => setTimeout(r, 3_000));

  const afterMutation = await Promise.all([
    countFrames(2_500),
    page.evaluate(() => new Promise((resolve) => setTimeout(() => {

      const slider = document.getElementById('sharpen-intensity-slider');
      if (!slider) { resolve({ ok: false }); return; }
      slider.value = String(Math.min(100, Number(slider.value) + 7));
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      resolve({ ok: true });
    }, 500))),
  ]).then(([frames]) => frames);
  check('real slider mutation while idle renders ≥1 and ≤10 frames', afterMutation.renders >= 1 && afterMutation.renders <= 10, afterMutation);

  await page.evaluate(() => { window.__godsEyeView.styleManager.setStyle('retro'); });
  await new Promise((r) => setTimeout(r, 900));
  const dAnim = await diag();
  check('animated style takes the style-anim hold (continuous)', dAnim?.mode === 'continuous' && dAnim.holds.includes('style-anim'), dAnim);
  const animFrames = await countFrames(2_000);
  check('animated style keeps frames flowing (≥50% rAF)', animFrames.renders >= animFrames.rafs * 0.5, animFrames);

  await page.evaluate(() => { window.__godsEyeView.styleManager.setStyle('normal'); });
  await new Promise((r) => setTimeout(r, 1_500));
  const dAnimOff = await diag();
  const detectionStillOn = await page.evaluate(
    () => window.__godsEyeView.styleManager.getDetectionState?.()?.detectionMode || null,
  );
  check(
    'style-anim hold releases and the scene goes idle with detection still ON',
    dAnimOff?.mode === 'idle'
      && !dAnimOff.holds.includes('style-anim')
      && !dAnimOff.holds.includes('detection')
      && detectionStillOn !== 'OFF',
    { diag: dAnimOff, detection: detectionStillOn },
  );

  await page.evaluate(async () => {
    await window.__godsEyeView.dataManager.setEnabled('satellites', true, { origin: 'user' });
  });
  const dSat = await diag();
  check('satellites enable registers its holder', dSat?.holds.includes('satellites'), dSat);
  await page.evaluate(async () => {
    await window.__godsEyeView.dataManager.setEnabled('satellites', false, { origin: 'user' });
  });
  await new Promise((r) => setTimeout(r, 2_000));
  const dSatOff = await diag();
  check('satellites disable releases its holder', !dSatOff?.holds.includes('satellites'), dSatOff);

  const duringMove = await Promise.all([
    countFrames(2_500),
    page.evaluate(() => new Promise((resolve) => {
      const v = window.__godsEyeView.viewer;
      let steps = 0;
      const id = setInterval(() => {
        v.camera.moveForward(50);
        steps += 1;
        if (steps >= 20) { clearInterval(id); resolve(true); }
      }, 60);
    })),
  ]).then(([frames]) => frames);
  check('camera movement while idle produces renders (≥10 / 2.5s)', duringMove.renders >= 10, duringMove);
  await new Promise((r) => setTimeout(r, 3_000));

  await page.evaluate(async () => {
    await window.__godsEyeView.dataManager.setEnabled('flights', true, { origin: 'user' });
  });
  await new Promise((r) => setTimeout(r, 5_000));
  const active = await countFrames(5_000);
  const d4 = await diag();
  check('governor reports continuous mode with flights on', d4?.mode === 'continuous', d4);
  check('flights-on cadence ≈ rAF cadence (≥70%)', active.renders >= active.rafs * 0.7, active);
  check('flights-on renders ≥5× idle renders', active.renders >= Math.max(1, idle.renders) * 5, { active: active.renders, idle: idle.renders });

  await page.evaluate(async () => {
    await window.__godsEyeView.dataManager.setEnabled('flights', false, { origin: 'user' });
  });

  const teardownSettle = await settleUntilQuiet();
  const idleAgain = await countFrames(5_000);
  const d5 = await diag();
  check('the scene holds a settled quiet run again before the second idle window', teardownSettle.quiet, teardownSettle);
  check('governor returns to idle after disable', d5?.mode === 'idle', d5);
  check('scene stops rendering again (≤4 fires / 5s)', idleAgain.renders <= 4, idleAgain);
} finally {
  await browser.close();
}

const passed = results.filter((r) => r.pass).length;
console.log(`\nqa-perf: ${passed}/${results.length} passed`);
console.log(`RESULT: ${passed} passed, ${results.length - passed} failed, 0 skipped`);
process.exit(passed === results.length ? 0 : 1);
