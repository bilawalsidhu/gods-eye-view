#!/usr/bin/env node
/** Badge acceptance on dev/preview. Camera state is a disposable controller fixture. */
import fs from 'node:fs';
import puppeteer from 'puppeteer';

const browser = await puppeteer.launch({
  headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader'],
});
const page = await browser.newPage();
page.setDefaultNavigationTimeout(60000);
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
let checks = 0;
let failures = 0;
// Known Wind readings: the short one shows, the title carries the full one.
const WIND_FULL =
  'QA wind 12.0 km/h from north-northwest, gusting to 31.0 km/h';
const WIND_SHORT = 'QA 12 km/h NNW, gusts 31 km/h';

const check = (name, passed, detail) => {
  checks++;
  console.log(`[${passed ? 'PASS' : 'FAIL'}] ${name}`);
  if (!passed) {
    failures++;
    console.log(JSON.stringify(detail));
  }
};
const out = 'qa-shots/status-badges';
fs.mkdirSync(out, { recursive: true });
try {
  for (const lang of ['en', 'ru']) {
    await page.setViewport({ width: 1440, height: 900 });
    await page.goto(
      `${process.env.QA_BASE_URL || 'http://127.0.0.1:4189'}/?welcome=0&lang=${lang}`,
      { waitUntil: 'domcontentloaded' },
    );
    await page.waitForFunction(
      () =>
        window.__godsEyeView?.styleManager?._cctvControls &&
        document.getElementById('loading-screen')?.classList.contains('hidden'),
      { timeout: 60000 },
    );
    // Inspect shows the Wind row. The camera tools' CAL chip waits in its hidden home.
    await page.evaluate(
      async ([full, short]) => {
        const {
          viewer,
          dataManager,
          styleManager: manager,
        } = window.__godsEyeView;
        const radians = Math.PI / 180;
        viewer.camera.setView({
          destination: viewer.scene.ellipsoid.cartographicToCartesian({
            longitude: -97.7 * radians,
            latitude: 30.3 * radians,
            height: 100_000,
          }),
          orientation: { heading: 0, pitch: -90 * radians, roll: 0 },
        });
        await dataManager.setEnabled('wind', true);
        const wind = dataManager.layers.get('wind').module;
        wind.getValueAt = () => ({ value: full, short, detail: '' });
        manager.setPanelCollapsed('global-context-panel', false, {
          persist: false,
          syncShare: false,
        });
        const owner = manager._cctvControls;
        owner._cctvUnsubscribe?.();
        owner._cctvUnsubscribe = null;
        owner.actions = { ...owner.actions, isEnabled: () => true };
        owner._renderCctvState({
          enabled: true,
          activeCameraId: 'badge-fixture',
          cameras: [{ id: 'badge-fixture', city: 'QA', name: 'Badge fixture' }],
          activeCamera: {
            id: 'badge-fixture',
            city: 'QA',
            headingDeg: 30,
            pitchDeg: -10,
            fovDeg: 45,
            rangeM: 120,
            mountHeightM: 8,
            sourceKind: 'snapshot',
            sourceStatus: 'degraded',
            calBadge: 'curated',
            calDirty: false,
          },
        });
      },
      [WIND_FULL, WIND_SHORT],
    );
    // Nudge the camera so Inspect reads the wind again, then wait for it.
    await page.evaluate(() => {
      const { viewer } = window.__godsEyeView;
      const radians = Math.PI / 180;
      viewer.camera.setView({
        destination: viewer.scene.ellipsoid.cartographicToCartesian({
          longitude: -97.7 * radians,
          latitude: 30.3 * radians,
          height: 100_001,
        }),
        orientation: { heading: 0, pitch: -90 * radians, roll: 0 },
      });
    });
    await page.waitForFunction(
      (short) =>
        document
          .querySelector(
            '.view-context__weather-layers [data-layer="wind"] .view-context__weather-layer-value',
          )
          ?.textContent.trim() === short,
      { timeout: 15000 },
      WIND_SHORT,
    );
    const windStatus =
      '.view-context__weather-layers [data-layer="wind"] .view-context__dot';
    await page.waitForSelector(windStatus, { visible: true });
    const inventory = await page.evaluate((selector) => {
      const quality = document.getElementById('cctv-quality-chip');
      const status = document.querySelector(selector);
      return {
        weather:
          status?.getAttribute('role') === 'img' &&
          Boolean(status.getAttribute('aria-label')),
        silent: [quality, status].every(
          (node) =>
            node &&
            !node.hasAttribute('aria-live') &&
            !node.hasAttribute('tabindex'),
        ),
      };
    }, windStatus);
    check(
      `${lang}: Inspect exposes the Wind status`,
      inventory.weather,
      inventory,
    );
    check(
      `${lang}: status indicators remain read-only`,
      inventory.silent,
      inventory,
    );
    for (const [calBadge, dirty, color] of [
      ['raw-prior', false, 'rgba(225, 236, 242, 0.85)'],
      ['curated', false, 'rgb(255, 230, 162)'],
      ['calibrated', false, 'rgb(173, 255, 191)'],
      ['curated', true, 'rgb(255, 208, 138)'],
    ]) {
      const result = await page.evaluate(
        async ({ calBadge, dirty }) => {
          const owner = window.__godsEyeView.styleManager._cctvControls;
          owner._renderCctvState({
            ...owner._cctvState,
            activeCamera: {
              ...owner._cctvState.activeCamera,
              calBadge,
              calDirty: dirty,
            },
          });
          // The tools render the chip on Vue's next flush.
          await new Promise((resolve) => requestAnimationFrame(resolve));
          const badge = document.getElementById('cctv-quality-chip');
          return {
            state: badge.dataset.calBadge,
            color: getComputedStyle(badge).color,
          };
        },
        { calBadge, dirty },
      );
      check(
        `${lang}: ${dirty ? 'edited' : calBadge} keeps its provenance color`,
        result.state === (dirty ? 'edited' : calBadge) &&
          result.color === color,
        result,
      );
    }
    for (const theme of ['tactical', 'minimal']) {
      await page.evaluate(
        (theme) => window.__godsEyeView.styleManager._setHudVariant(theme),
        theme,
      );
      for (const width of [1440, 620, 390]) {
        await page.setViewport({ width, height: 900 });
        await new Promise((resolve) => setTimeout(resolve, 500));
        // Phones show Context in the Context tab's sheet.
        await page.evaluate(() => {
          if (
            document.body.classList.contains('mobile-shell') &&
            document.body.dataset.mobileSheet !== 'context'
          )
            document
              .querySelector('#mobile-tab-bar [data-mobile-sheet="context"]')
              ?.click();
        });
        await page
          .waitForFunction(
            () =>
              document
                .querySelector('.view-context__weather-layers li')
                ?.getBoundingClientRect().width > 0,
            { timeout: 3000 },
          )
          .catch(() => {});
        await page.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        );
        const layout = await page.evaluate(
          (full) =>
            [
              ...document.querySelectorAll(
                '.view-context__weather-layers :is(.view-context__weather-layer-name, .view-context__weather-layer-value)',
              ),
            ].map((node) => {
              const rect = node.getBoundingClientRect();
              const row = node.closest('li').getBoundingClientRect();
              const panel = node
                .closest('#global-context-panel')
                .getBoundingClientRect();
              const clipped = node.scrollWidth > node.clientWidth + 1;
              return {
                text: node.textContent,
                title: node.getAttribute('title') || '',
                wind:
                  node.classList.contains(
                    'view-context__weather-layer-value',
                  ) && Boolean(node.closest('[data-layer="wind"]')),
                clipped,
                width: rect.width,
                height: rect.height,
                scroll: node.scrollWidth,
                client: node.clientWidth,
                left: rect.left,
                right: rect.right,
                panelLeft: panel.left,
                panelRight: panel.right,
                fits:
                  rect.width > 0 &&
                  rect.height > 0 &&
                  Boolean(node.textContent.trim()) &&
                  rect.left >= panel.left - 1 &&
                  rect.right <= panel.right + 1 &&
                  rect.left >= row.left - 1 &&
                  rect.right <= row.right + 1 &&
                  // A name fits whole; a value may be shortened only when its
                  // title carries the full value.
                  (!clipped ||
                    (node.classList.contains(
                      'view-context__weather-layer-value',
                    ) &&
                      node.getAttribute('title') === full)),
              };
            }),
          WIND_FULL,
        );
        check(
          `${lang}/${theme}: Weather row names fit whole and values fit or carry their full text in Inspect at ${width}px`,
          layout.length >= 2 && layout.every((node) => node.fits),
          layout,
        );
        if (width === 390) {
          const wind = layout.find((node) => node.wind);
          check(
            `${lang}/${theme}: the wind value shows the short reading at ${width}px and its title is the full reading`,
            wind?.text.trim() === WIND_SHORT && wind.title === WIND_FULL,
            wind,
          );
          // The short reading fits; a longer value must still be cut inside its row.
          const long = await page.evaluate(() => {
            const node = document.querySelector(
              '[data-layer="wind"] .view-context__weather-layer-value',
            );
            if (!node) return null;
            const before = node.textContent;
            node.textContent = `${before} · ${before} · ${before}`;
            const rect = node.getBoundingClientRect();
            const row = node.closest('li').getBoundingClientRect();
            const result = {
              clipped: node.scrollWidth > node.clientWidth + 1,
              inside: rect.left >= row.left - 1 && rect.right <= row.right + 1,
            };
            node.textContent = before;
            return result;
          });
          check(
            `${lang}/${theme}: a long wind value is cut at ${width}px inside its row`,
            Boolean(long?.clipped && long.inside),
            long,
          );
        }
        if (width === 390)
          await page.screenshot({
            path: `${out}/${lang}-${theme}-weather-${width}.png`,
          });
      }
    }
    const disposed = await page.evaluate(async () => {
      const owner = window.__godsEyeView.styleManager._cctvControls;
      const badge = document.getElementById('cctv-quality-chip');
      const late = {
        ...owner._cctvState,
        activeCamera: {
          ...owner._cctvState.activeCamera,
          calBadge: 'calibrated',
          calDirty: false,
        },
      };
      owner.destroy();
      owner._renderCctvState(late);
      await new Promise((resolve) => requestAnimationFrame(resolve));
      return (
        document.getElementById('cctv-quality-chip')?.dataset.calBadge ===
        'edited'
      );
    });
    check(`${lang}: disposal prevents late state painting`, disposed);
  }
  check('no uncaught browser errors', errors.length === 0, errors);
} finally {
  await browser.close();
}
console.log(`${checks} checks; ${failures} failures`);
process.exitCode = failures ? 1 : 0;
