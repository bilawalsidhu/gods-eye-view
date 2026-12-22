#!/usr/bin/env node
/** Phone place card: its line, figures and lists span the card's width (keyless dev server; it imports /src modules). */
import puppeteer from 'puppeteer';

const base = process.env.QA_BASE_URL || 'http://127.0.0.1:5173';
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

const check = (name, passed, detail) => {
  checks++;
  console.log(`[${passed ? 'PASS' : 'FAIL'}] ${name}`);
  if (!passed) {
    failures++;
    console.log(JSON.stringify(detail));
  }
};
try {
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
  await page.goto(`${base}/?welcome=0`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () =>
      window.__godsEyeView?.styleManager?._cctvControls &&
      document.getElementById('loading-screen')?.classList.contains('hidden'),
    { timeout: 60000 },
  );
  await page.waitForFunction(() =>
    document.body.classList.contains('mobile-shell'),
  );
  // Phones show Context in the Context tab's sheet.
  await page.evaluate(() => {
    if (document.body.dataset.mobileSheet !== 'context')
      document
        .querySelector('#mobile-tab-bar [data-mobile-sheet="context"]')
        ?.click();
  });
  // A place card needs no live feed.
  await page.evaluate(async () => {
    const { useEntityCardStore } = await import('/src/ui/stores/entityCard.js');
    const { placeIdentity } = await import('/src/ui/placeCard.js');
    useEntityCardStore().select(
      placeIdentity({ name: 'Phone place QA', lat: 30.2672, lon: -97.7431 }),
      { fly: false, follow: false },
    );
  });
  await page.waitForFunction(
    () =>
      document
        .querySelector('#entity-card .place-line')
        ?.getBoundingClientRect().width > 0,
    { timeout: 15000 },
  );
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  const parts = await page.evaluate(() => {
    const card = document.getElementById('entity-card');
    const style = getComputedStyle(card);
    const box = card.getBoundingClientRect();
    const left =
      box.left +
      parseFloat(style.borderLeftWidth) +
      parseFloat(style.paddingLeft);
    const right =
      box.right -
      parseFloat(style.borderRightWidth) -
      parseFloat(style.paddingRight);
    return ['.place-line', '.place-details__tiles', '.nearby-lists'].flatMap(
      (selector) => {
        const el = card.querySelector(selector);
        if (!el) return [];
        const rect = el.getBoundingClientRect();
        return [
          {
            selector,
            left: rect.left,
            right: rect.right,
            cardLeft: left,
            cardRight: right,
          },
        ];
      },
    );
  });
  check(
    'the place line and figures are on the phone card',
    ['.place-line', '.place-details__tiles'].every((selector) =>
      parts.some((part) => part.selector === selector),
    ),
    parts,
  );
  for (const part of parts)
    check(
      `${part.selector} spans the phone card's width`,
      Math.abs(part.left - part.cardLeft) <= 2 &&
        Math.abs(part.right - part.cardRight) <= 2,
      part,
    );
  check('no uncaught browser errors', errors.length === 0, errors);
} finally {
  await browser.close();
}
console.log(`${checks} checks; ${failures} failures`);
process.exitCode = failures ? 1 : 0;
