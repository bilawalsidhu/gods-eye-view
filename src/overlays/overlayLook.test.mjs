import '../testSupport/registerDom.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, test } from 'node:test';
import { setPageTheme } from '../ui/pageTheme.js';

const sheet = document.createElement('style');
sheet.textContent = readFileSync(
  new URL('../ui/styles/map-cards.css', import.meta.url),
  'utf8',
);
document.head.append(sheet);
const { WORLD_OVERLAY_STYLE, onOverlayLook } =
  await import('./worldOverlayTokens.js');

after(() => {
  setPageTheme('');
  sheet.remove();
});

/** The cards' next look, once the page's theme has reached them. */
const nextLook = () =>
  new Promise((resolve) => {
    const off = onOverlayLook(() => {
      off();
      resolve({ ...WORLD_OVERLAY_STYLE });
    });
  });

test('a choice of theme reaches the cards on the globe, and back', async () => {
  const own = { ...WORLD_OVERLAY_STYLE };
  let next = nextLook();
  setPageTheme('ember');
  const ember = await next;
  assert.notEqual(ember.accent, own.accent);
  assert.notEqual(ember.radius, own.radius);

  next = nextLook();
  setPageTheme('');
  assert.deepEqual(await next, own);
});
