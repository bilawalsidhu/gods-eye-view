#!/usr/bin/env node
/**
 * Check that a side rail and its name card start and end on the same row of
 * screen pixels at every browser zoom.
 * Run: node --test --test-reporter=spec scripts/qa-rail-name-card.mjs
 * The real rail component and stylesheet, in installed Chrome; no dev server.
 *
 * The scale is a launch flag: Puppeteer's deviceScaleFactor emulation rounds
 * borders differently from a zoomed window and does not show the mismatch.
 */
import '../build/registerVue.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, test } from 'node:test';
import puppeteer from 'puppeteer';
import sharp from 'sharp';
import { h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { chromeExecutablePath } from './qa-chrome.mjs';

const { default: UiRail } = await import('../src/ui/kit/UiRail.vue');

/** 100% to 150% zoom on an ordinary screen, then 90% to 150% on a 2x one. */
const SCALES = [1, 1.1, 1.25, 1.5, 1.8, 2, 2.2, 2.5, 3];
const SIDES = ['left', 'right'];
/** Each rail is drawn at this many tops, a fraction of a pixel apart. */
const POSITIONS = 40;
const COLUMNS = 8;
const CELL = { width: 230, height: 66 };
const VIEW = {
  width: COLUMNS * CELL.width + 20,
  height: Math.ceil((SIDES.length * POSITIONS) / COLUMNS) * CELL.height + 20,
};
/** The card's outer edge starts this far from the rail's, and is this wide. */
const CARD_GAP = 5;
const CARD_WIDTH = 172;

const root = new URL('../', import.meta.url);
const entry = await readFile(new URL('style.css', root), 'utf8');
const stylesheet = (
  await Promise.all(
    [...entry.matchAll(/@import '(\.[^']+)'/g)].map(([, file]) =>
      readFile(new URL(file, root), 'utf8'),
    ),
  )
).join('\n');

const cells = (
  await Promise.all(
    SIDES.map(async (side) => {
      const items = [{ id: 'panel', icon: 'layers', label: 'Context' }];
      const rail = await renderToString(
        h(UiRail, { side, label: side, collapsible: true, items }),
      );
      return Array.from({ length: POSITIONS }, (_, step) => ({
        step,
        html: `<div class="gev-panel-rail gev-panel-rail--${side}">${rail}</div>`,
      }));
    }),
  )
)
  .flat()
  .map(({ step, html }, index) => {
    const left = 10 + (index % COLUMNS) * CELL.width;
    const top = 10 + Math.floor(index / COLUMNS) * CELL.height;
    return `<div class="cell" style="left: ${left}px; top: ${top}px;
      --panel-rail-offset: ${step / POSITIONS}px">${html}</div>`;
  });

/** A flat page without shadows, so a box starts where the colour changes. */
const page = (dir) => `<!doctype html><html dir="${dir}"><head><style>
  ${stylesheet}
  html, body { background: #fff !important; }
  *, *::before, *::after {
    box-shadow: none !important;
    transition: none !important;
  }
  /* The icon font is not loaded; its fallback text would spill out. */
  .ui-icon { visibility: hidden; }
  .cell {
    position: absolute;
    width: 220px;
    height: 60px;
    --panel-rail-clearance: 0px;
  }
</style></head><body>${cells.join('')}</body></html>`;

/** The first and last painted pixels on the line through `at`, near `from`..`to`. */
function paintedSpan({ data, info }, axis, at, from, to) {
  const painted = (along) => {
    const [x, y] = axis === 'x' ? [along, at] : [at, along];
    return data[(y * info.width + x) * info.channels] < 250;
  };
  let first = from;
  while (first < to && !painted(first)) first++;
  let last = to;
  while (last > first && !painted(last)) last--;
  return { first, last };
}

describe('side rail and name card', { concurrency: 2 }, () => {
  for (const scale of SCALES) {
    const percent = Math.round(scale * 100);
    // The limit closes a stalled Chrome instead of leaving it behind.
    test(
      `start and end on the same rows at ${percent}%`,
      { timeout: 60_000 },
      async (t) => {
        const browser = await puppeteer.launch({
          headless: true,
          executablePath: chromeExecutablePath(),
          defaultViewport: null,
          args: [
            `--force-device-scale-factor=${scale}`,
            `--window-size=${VIEW.width},${VIEW.height + 200}`,
            '--hide-scrollbars',
          ],
        });
        t.after(() => browser.close());
        const tab = await browser.newPage();
        for (const dir of ['ltr', 'rtl']) {
          await tab.setContent(page(dir));
          const { ratio, rails } = await tab.evaluate(() => ({
            ratio: devicePixelRatio,
            rails: [...document.querySelectorAll('.gev-panel-rail')].map(
              (host) => {
                const cell = host.parentElement.getBoundingClientRect();
                const rail = host
                  .querySelector('.ui-rail')
                  .getBoundingClientRect();
                return {
                  side: host.classList[1],
                  cellMiddle: (cell.left + cell.right) / 2,
                  left: rail.left,
                  right: rail.right,
                  top: rail.top,
                  bottom: rail.bottom,
                };
              },
            ),
          }));
          assert.ok(Math.abs(ratio - scale) < 0.001, `Chrome runs at ${ratio}`);
          assert.equal(rails.length, SIDES.length * POSITIONS);
          const shot = await sharp(await tab.screenshot())
            .raw()
            .toBuffer({ resolveWithObject: true });
          const px = (value) => Math.round(value * scale);
          const mismatches = [];
          for (const rail of rails) {
            // The card opens toward the middle of the screen.
            const opensRight = rail.left < rail.cellMiddle;
            const cardLeft = opensRight
              ? rail.right + CARD_GAP
              : rail.left - CARD_GAP - CARD_WIDTH;
            const rows = (x) =>
              paintedSpan(
                shot,
                'y',
                px(x),
                px(rail.top - 4),
                px(rail.bottom + 4),
              );
            const railRows = rows((rail.left + rail.right) / 2);
            const cardRows = rows(cardLeft + CARD_WIDTH / 2);
            for (const { first, last } of [railRows, cardRows])
              assert.ok(last - first > 30 * scale, 'both boxes are drawn');
            if (
              railRows.first !== cardRows.first ||
              railRows.last !== cardRows.last
            )
              mismatches.push({
                side: rail.side,
                top: rail.top,
                railRows,
                cardRows,
              });
            if (scale === 1)
              assert.deepEqual(
                paintedSpan(
                  shot,
                  'x',
                  px((rail.top + rail.bottom) / 2),
                  px(cardLeft) - 3,
                  px(cardLeft + CARD_WIDTH) + 2,
                ),
                { first: px(cardLeft), last: px(cardLeft + CARD_WIDTH) - 1 },
                `${dir} ${rail.side}: the card keeps its place and width`,
              );
          }
          const count = (side) =>
            mismatches.filter((entry) => entry.side.endsWith(side)).length;
          assert.equal(
            mismatches.length,
            0,
            `${dir}: ${count('left')} left and ${count('right')} right of ${POSITIONS} each differ, first ${JSON.stringify(mismatches[0])}`,
          );
        }
      },
    );
  }
});
