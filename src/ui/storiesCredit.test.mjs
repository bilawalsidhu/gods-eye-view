import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  cornerControls,
  creditPlacement,
  entryPlacement,
  popPlacement,
} from '../stories/format.js';

const css = readFileSync(
  new URL('./styles/stories.css', import.meta.url),
  'utf8',
).replace(/\/\*[\s\S]*?\*\//g, '');

/**
 * Every declaration block in stories.css whose selector names the credit
 * line: the renderer's own display (`#cesium-credits`) or the application's
 * line (`#gev-credits`, src/ui/creditsView.js), with its selectors one each.
 */
function creditBlocks() {
  const blocks = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  for (let m; (m = re.exec(css));) {
    if (/#(cesium|gev)-credits/.test(m[1]))
      blocks.push({
        selector: m[1].trim(),
        selectors: m[1]
          .split(/,(?![^(]*\))/)
          .map((part) => part.replace(/\s+/g, ' ').trim()),
        body: m[2],
      });
  }
  return blocks;
}

test('Stories never hides GEV’s required credit line', () => {
  const blocks = creditBlocks();
  assert.ok(blocks.length > 0, 'Stories places the credit line');
  for (const { selector, body } of blocks) {
    assert.doesNotMatch(
      body,
      /\b(display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?![.\d]))/,
      selector,
    );
  }
  // The rule that hides GEV's chrome while Stories is open exempts the
  // credit, whichever display shows it, and the application's credit list.
  for (const id of ['cesium-credits', 'gev-credits', 'gev-credits-panel'])
    assert.match(
      css,
      new RegExp(`body\\.stories-mode\\s*>\\s*:not\\([^)]*\\[id='${id}'\\]`),
      id,
    );
});

test('a playing scene’s recording mode cannot move the credit under the timeline', () => {
  const placement = creditBlocks().find(
    ({ selectors, body }) =>
      ['cesium-credits', 'gev-credits'].every((id) =>
        selectors.includes(`body.stories-mode:not(#gs-a):not(#gs-b) #${id}`),
      ) && /bottom\s*:/.test(body),
  );
  assert.ok(placement, 'Stories pins the credit line, either display');
  // Two ids outrank body.recording-mode #cesium-credits and the phone shell's
  // !important rule (one id each), so the measured place holds while playing.
  assert.match(
    placement.body,
    /bottom:\s*var\(--gs-credit-bottom,\s*\d+px\)\s*!important/,
  );
  assert.match(
    placement.body,
    /left:\s*var\(--gs-credit-left,\s*\d+px\)\s*!important/,
  );
});

test('the measured place keeps the credit inside the map and on screen', () => {
  const rect = (left, top, right, bottom) => ({
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
  });
  // Story, desktop: the map ends 80 px above the window's bottom (timeline).
  assert.deepEqual(
    creditPlacement({ map: rect(0, 60, 1200, 720), width: 1200, height: 800 }),
    { bottom: 86, left: 24 },
  );
  // Explore, desktop: the feed covers the map's left, so the credit clears it.
  assert.deepEqual(
    creditPlacement({
      map: rect(0, 0, 1200, 800),
      feed: rect(0, 60, 420, 800),
      width: 1200,
      height: 800,
    }),
    { bottom: 6, left: 434 },
  );
  // Explore, phone: the feed is a sheet below the map, not beside it.
  assert.deepEqual(
    creditPlacement({
      map: rect(0, 0, 390, 360),
      feed: rect(0, 360, 390, 844),
      width: 390,
      height: 844,
    }),
    { bottom: 490, left: 10 },
  );
  // A map taller than the window never pushes the credit off screen.
  assert.equal(
    creditPlacement({ map: rect(0, 0, 800, 900), width: 800, height: 700 })
      .bottom,
    6,
  );
  // No map (Stories closing): GEV's own placement applies.
  assert.equal(creditPlacement({ map: null, width: 800, height: 700 }), null);
});

test('the corner controls are the readout and elements marked data-stories-corner', () => {
  const root = document.createElement('div');
  assert.deepEqual(cornerControls(root), [], 'nothing there yet');
  const readout = root.appendChild(document.createElement('div'));
  readout.id = 'style-indicator';
  const other = root.appendChild(document.createElement('div'));
  assert.deepEqual(
    cornerControls(root),
    [readout],
    'an unmarked element is not',
  );
  // A marked element added later counts on the next look.
  const marked = root.appendChild(document.createElement('button'));
  marked.setAttribute('data-stories-corner', '');
  assert.deepEqual(cornerControls(root), [readout, marked]);
  assert.ok(other);
});

test('the first-visit card sits beside the Stories button, left of the HUD clock', () => {
  const box = (left, top, width, height) => ({ left, top, width, height });
  // GEV at 1600px: the button at 1337..1446, the clock from 1303 under it.
  const entry = { top: 32, right: 154 };
  // The clock reaches further left than the button: the card clears it.
  assert.deepEqual(popPlacement(entry, 109, box(1303, 120, 261, 38), 1600), {
    top: 32,
    right: 309,
  });
  // No HUD (off, or not there yet): beside the button.
  for (const readout of [null, undefined, box(0, 0, 0, 0)])
    assert.deepEqual(popPlacement(entry, 109, readout, 1600), {
      top: 32,
      right: 275,
    });
  // Right to left the caller mirrors the boxes: a clock still at the top
  // right comes in on the other side, and does not push the card off.
  assert.deepEqual(popPlacement(entry, 109, box(36, 120, 261, 38), 1600), {
    top: 32,
    right: 275,
  });
  // A clock that starts right of the button's left edge changes nothing.
  assert.deepEqual(popPlacement(entry, 109, box(1400, 120, 160, 38), 1600), {
    top: 32,
    right: 275,
  });
});

test('the Stories button sits left of whatever is in the top-right corner', () => {
  const box = (left, top, width, height) => ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  });
  // GEV: the ACTIVE STYLE readout.
  assert.deepEqual(entryPlacement([box(1700, 24, 220, 60), undefined], 1960), {
    top: 24,
    right: 270,
  });
  // An element marked with data-stories-corner beside the readout; the
  // leftmost wins.
  assert.deepEqual(
    entryPlacement([box(1650, 24, 220, 60), box(1898, 22, 38, 38)], 1960),
    { top: 24, right: 320 },
  );
  // The readout hidden: that element alone.
  assert.deepEqual(
    entryPlacement([box(0, 0, 0, 0), box(1898, 22, 38, 38)], 1960),
    { top: 22, right: 72 },
  );
  // Nothing there yet.
  assert.deepEqual(entryPlacement([null, null], 1960), { top: 14, right: 14 });
  // GEV's phone layout: nothing in the corner; icon-only under the corner
  // actions column, aligned with its right edge.
  assert.deepEqual(
    entryPlacement([box(0, 0, 0, 0), null], 639, box(594, 60, 33, 70)),
    { top: 138, right: 12, compact: true },
  );
  // A visible readout still wins over the column.
  assert.deepEqual(
    entryPlacement([box(400, 24, 200, 40), null], 639, box(594, 60, 33, 70)),
    { top: 24, right: 249 },
  );
});

test('the Stories card moves inward past a drawer in its row, and hides when none is left', () => {
  const entry = { top: 24, right: 114 };
  const drawer = { left: 900, right: 1230, top: 20, bottom: 500 };
  Object.assign(drawer, { width: 330, height: 480 });
  const layout = { size: 300, height: 120, obstacles: [drawer] };
  assert.deepEqual(popPlacement(entry, 88, null, 1440, layout), {
    top: 24,
    right: 1440 - 900 + 8,
  });
  const below = { ...drawer, top: 400 };
  assert.deepEqual(
    popPlacement(entry, 88, null, 1440, { ...layout, obstacles: [below] }),
    { top: 24, right: 214 },
  );
  const wide = { ...drawer, left: 100, width: 1130 };
  assert.deepEqual(
    popPlacement(entry, 88, null, 1440, { ...layout, obstacles: [wide] }),
    { top: 24, right: 12, blocked: true },
  );
});
