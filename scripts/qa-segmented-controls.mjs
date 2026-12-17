#!/usr/bin/env node
/** Run against a dev server or built preview with QA_BASE_URL (default :4179). */
import fs from 'node:fs';
import puppeteer from 'puppeteer';

const browser = await puppeteer.launch({
  executablePath:
    process.env.PUPPETEER_EXECUTABLE_PATH || (await puppeteer.executablePath()),
  headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader'],
});
const page = await browser.newPage();
const errors = [];
const failures = [];
page.on('pageerror', (error) => errors.push(error.message));
const check = (name, passed, detail = '') => {
  console.log(
    `[${passed ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`,
  );
  if (!passed) failures.push(name);
};
const base = process.env.QA_BASE_URL || 'http://localhost:4179';
const shots = process.env.QA_SHOTS_DIR || 'qa-shots/segmented-controls';
fs.mkdirSync(shots, { recursive: true });

try {
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(`${base}/?welcome=0`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => window.__godsEyeView?.styleManager?._applicationShortcuts,
    { timeout: 60000 },
  );
  await page.waitForFunction(
    () =>
      document.getElementById('loading-screen')?.classList.contains('hidden'),
    { timeout: 60000 },
  );
  await page.evaluate(() =>
    window.__godsEyeView.styleManager.setPanelCollapsed('pp-toggles', false, {
      persist: false,
      syncShare: false,
    }),
  );

  const surface = await page.evaluate(() => {
    // Colour swatches are one-of-many too, but chips, not segments: they are
    // checked on their own below. Street Level's panorama filter joins the
    // page only with its layer on, as a Data Layers row control.
    const groups = [
      ...document.querySelectorAll('[role="radiogroup"]:not(.draw-colors)'),
    ];
    const buttons = groups.flatMap((group) => [
      ...group.querySelectorAll('[role="radio"]'),
    ]);
    return {
      groups: groups.length,
      buttons: buttons.length,
      shared:
        groups.every((g) => g.classList.contains('gev-segmented')) &&
        buttons.every((b) => {
          const style = getComputedStyle(b);
          return (
            b.classList.contains('gev-segment') &&
            style.fontSize === '9px' &&
            style.minHeight === '24px' &&
            style.borderRadius === '0px'
          );
        }),
    };
  });
  check(
    'all five one-of-many groups use the shared surface',
    surface.groups === 5 && surface.buttons === 12 && surface.shared,
    JSON.stringify(surface),
  );

  // Draw's colours pop out of its colour circle, shown while Draw is on.
  await page.evaluate(() => {
    const panel = document.getElementById('utilities-panel');
    if (panel?.classList.contains('collapsed'))
      document
        .querySelector(
          '.panel-collapse-btn[data-collapse-target="utilities-panel"]',
        )
        ?.click();
  });
  await page.waitForSelector('#draw-toggle', { visible: true });
  await page.click('#draw-toggle');
  const drawCircle = '[data-control="draw-color"]';
  await page.waitForSelector(drawCircle, { visible: true, timeout: 10000 });
  await page.click(drawCircle);
  await page.waitForSelector('#draw-colors [role="radio"]', {
    visible: true,
    timeout: 5000,
  });
  const swatches = await page.evaluate(() => {
    const group = document.getElementById('draw-colors');
    const chips = [...(group?.querySelectorAll('[role="radio"]') || [])];
    return {
      count: chips.length,
      round: chips.every(
        (chip) => getComputedStyle(chip).borderRadius === '50%',
      ),
      colours: new Set(
        chips.map((chip) => getComputedStyle(chip).backgroundColor),
      ).size,
      checked: chips.filter(
        (chip) => chip.getAttribute('aria-checked') === 'true',
      ).length,
    };
  });
  check(
    "Draw's colour swatches are five round chips, one checked",
    swatches.count === 5 &&
      swatches.round &&
      swatches.colours === 5 &&
      swatches.checked === 1,
    JSON.stringify(swatches),
  );
  await page.click('#draw-colors [data-color="cyan"]');
  check(
    "choosing a colour closes Draw's colour circle, and the circle takes it",
    await page
      .waitForFunction(
        (circle) =>
          !document.getElementById('draw-colors') &&
          document.querySelector(circle)?.dataset.color === 'cyan',
        { timeout: 5000 },
        drawCircle,
      )
      .then(
        () => true,
        () => false,
      ),
  );
  // Draw off again, as the checks below expect.
  await page.click('#draw-toggle');

  await page.evaluate(() =>
    document.getElementById('models3d-mode-all').click(),
  );
  check(
    'model selection reaches both aircraft layers',
    await page.evaluate(() => {
      const dm = window.__godsEyeView.dataManager;
      return (
        ['flights', 'military'].every(
          (id) => dm.layers.get(id).module.getParams().models3dMode === 'all',
        ) &&
        document
          .getElementById('models3d-mode-all')
          .getAttribute('aria-checked') === 'true'
      );
    }),
  );
  await page.waitForSelector('#models3d-mode-all', { visible: true });
  await page.focus('#models3d-mode-all');
  await page.waitForSelector('#models3d-mode-all:focus');
  await page.keyboard.press('ArrowLeft');
  check(
    'Display retains its click-only arrow policy',
    await page.evaluate(
      () =>
        document
          .getElementById('models3d-mode-all')
          .getAttribute('aria-checked') === 'true',
    ),
  );
  await page.focus('#models3d-mode-proximity');
  await page.waitForSelector('#models3d-mode-proximity:focus');
  await page.keyboard.press('Space');
  await page.waitForSelector('#models3d-mode-proximity[aria-checked="true"]');
  check(
    'native Space selects model coverage',
    await page.evaluate(
      () =>
        document
          .getElementById('models3d-mode-proximity')
          .getAttribute('aria-checked') === 'true',
    ),
  );
  await page.evaluate(() =>
    document.getElementById('detection-allocation-weighted').click(),
  );
  check(
    'allocation selection still updates application tuning',
    await page.evaluate(
      () =>
        window.__godsEyeView.styleManager._detectionAllocationPreference ===
          'WEIGHTED' &&
        document
          .getElementById('detection-allocation-weighted')
          .getAttribute('aria-checked') === 'true',
    ),
  );

  await page.evaluate(() => {
    window.__godsEyeView.styleManager.setPanelCollapsed(
      'utilities-panel',
      false,
      {
        persist: false,
        syncShare: false,
      },
    );
    document.querySelector('[data-shape="pin"]').click();
  });
  check(
    'drawing shape still uses its existing feature action',
    await page.evaluate(
      () =>
        window.__gevDrawTool?.shape === 'pin' &&
        document
          .querySelector('[data-shape="pin"]')
          .getAttribute('aria-checked') === 'true',
    ),
  );

  // The panorama filter is a Street Level Data Layers row control, offered
  // while the layer is on.
  const slOption = (value) =>
    `#data-toggles [data-layer-id="street-level"] [data-chip-id="sl-pano-${value}"]`;
  await page.evaluate(async () => {
    const { dataManager, styleManager } = window.__godsEyeView;
    await dataManager.setEnabled('street-level', true, { origin: 'user' });
    styleManager.setPanelCollapsed('data-panel', false, {
      persist: false,
      syncShare: false,
    });
  });
  await page.waitForSelector(`${slOption('flat')}:not([disabled])`, {
    timeout: 20000,
  });
  await page.evaluate(
    (selector) => document.querySelector(selector).click(),
    slOption('flat'),
  );
  await page.waitForSelector(`${slOption('flat')}[aria-checked="true"]`);
  check(
    'panorama choice reaches the Street Level layer',
    await page.evaluate(
      () =>
        window.__godsEyeView.dataManager.layers
          .get('street-level')
          .module.getParams().pano === 'flat',
    ),
  );
  await page.focus(slOption('flat'));
  await page.keyboard.press('ArrowRight');
  await page.waitForSelector(
    `${slOption('all')}[aria-checked="true"][tabindex="0"]`,
  );
  check(
    'Street Level arrows wrap the selection and move keyboard focus',
    await page.evaluate(
      (selector) =>
        window.__godsEyeView.dataManager.layers
          .get('street-level')
          .module.getParams().pano === 'all' &&
        document.activeElement === document.querySelector(selector),
      slOption('all'),
    ),
  );
  await page.evaluate(() =>
    document.querySelector('[data-sl-render="fill"]').click(),
  );
  check(
    'fit/fill keeps its stored render preference',
    await page.evaluate(
      () =>
        localStorage.getItem('gev:street-level:render-mode') === 'fill' &&
        document
          .querySelector('[data-sl-render="fill"]')
          .getAttribute('aria-checked') === 'true',
    ),
  );

  await page.evaluate(() =>
    document.querySelector('.ri-mode-btn[data-mode="ab"]').click(),
  );
  check(
    'imagery mode reaches its controlled layer state',
    await page.evaluate(
      () =>
        window.__godsEyeView.dataManager.layers
          .get('recent-imagery')
          .module.getSnapshot().mode === 'ab',
    ),
  );
  await page.evaluate(() =>
    document.getElementById('ri-mode').dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowRight',
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  check(
    'imagery arrows wrap from the current selected value',
    await page.evaluate(
      () =>
        window.__godsEyeView.dataManager.layers
          .get('recent-imagery')
          .module.getSnapshot().mode === 'image' &&
        document
          .querySelector('.ri-mode-btn[data-mode="image"]')
          .getAttribute('aria-checked') === 'true',
    ),
  );

  await page.evaluate(() => {
    const manager = window.__godsEyeView.styleManager;
    manager._setDetectionAllocation('ELASTIC', {
      syncShare: false,
      persist: false,
    });
    document
      .getElementById('models3d-mode-proximity')
      .scrollIntoView({ block: 'center' });
  });
  await page.screenshot({ path: `${shots}/desktop.png` });
  await page.setViewport({ width: 620, height: 900 });
  await page.evaluate(() =>
    document
      .getElementById('models3d-mode-proximity')
      .scrollIntoView({ block: 'center' }),
  );
  await page.screenshot({ path: `${shots}/narrow.png` });
  check(
    'narrow selectors stay within their panel',
    await page.evaluate(() =>
      [...document.querySelectorAll('.pp-mode-seg')]
        .filter((g) => g.getClientRects().length)
        .every((group) => group.scrollWidth <= group.clientWidth + 1),
    ),
  );
  await page.evaluate(async () => {
    const { dataManager, styleManager } = window.__godsEyeView;
    await dataManager.setEnabled('recent-imagery', true);
    styleManager.setPanelCollapsed('global-context-panel', false, {
      persist: false,
      syncShare: false,
    });
  });
  // Recent Imagery's controls are its list tab in Context, opened at
  // desktop width before the narrow passes.
  await page.setViewport({ width: 1440, height: 900 });
  await page.waitForFunction(
    () => !document.body.classList.contains('mobile-shell'),
  );
  await page.waitForSelector('#context-tab-lists', { visible: true });
  await page.click('#context-tab-lists');
  // With other lists on, Imagery has a sub-tab of its own.
  await page.evaluate(() =>
    document.getElementById('context-list-tab-recent-imagery')?.click(),
  );
  for (const [width, mobile] of [
    [1440, false],
    [620, true],
    [390, true],
  ]) {
    await page.setViewport({ width, height: 900 });
    await page.waitForFunction(
      (mobile) => document.body.classList.contains('mobile-shell') === mobile,
      {},
      mobile,
    );
    if (mobile) {
      const contextOpen = await page.evaluate(
        () => document.body.dataset.mobileSheet === 'context',
      );
      if (!contextOpen)
        await page.click('#mobile-tab-bar [data-mobile-sheet="context"]');
    }
    await page.waitForSelector('#ri-mode', { visible: true });
    await page.focus('.ri-mode-btn[aria-checked="true"]');
    const modeLayout = await page.evaluate(() => {
      const group = document.getElementById('ri-mode');
      const bounds = group.getBoundingClientRect();
      const style = getComputedStyle(group);
      const top = bounds.top + parseFloat(style.borderTopWidth);
      const bottom = bounds.bottom - parseFloat(style.borderBottomWidth);
      const buttons = [...group.querySelectorAll('[role="radio"]')];
      return {
        visible: bounds.width > 0 && bounds.height > 0,
        contained: buttons.every((button) => {
          const rect = button.getBoundingClientRect();
          return rect.top >= top - 0.5 && rect.bottom <= bottom + 0.5;
        }),
        groupHeight: bounds.height,
        buttonHeights: buttons.map(
          (button) => button.getBoundingClientRect().height,
        ),
      };
    });
    check(
      `imagery mode buttons and focus outline fit their row at ${width}px`,
      modeLayout.visible && modeLayout.contained,
      JSON.stringify(modeLayout),
    );
  }
  check('no uncaught browser errors', errors.length === 0, errors.join(' | '));
} catch (error) {
  console.error('Browser errors:', errors);
  await page.screenshot({ path: `${shots}/failure.png` }).catch(() => {});
  throw error;
} finally {
  await browser.close();
}
console.log(`RESULT: ${failures.length} failures`);
process.exitCode = failures.length ? 1 : 0;
