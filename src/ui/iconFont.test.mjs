import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { watchIconFont } from './iconFont.js';

/** A page's root element, as far as watchIconFont uses it. */
function page(fonts, attributes = ['data-icons-pending']) {
  const set = new Set(attributes);
  return {
    set,
    doc: {
      fonts,
      documentElement: {
        removeAttribute: (name) => set.delete(name),
        toggleAttribute: (name, on) => (on ? set.add(name) : set.delete(name)),
      },
    },
  };
}

test('a loaded icon font lifts the pending state', async () => {
  const asked = [];
  const { doc, set } = page({
    load: async (...args) => (asked.push(args), [{ family: 'icons' }]),
  });
  assert.equal(await watchIconFont(doc), true);
  assert.deepEqual([...set], []);
  // It asks for the icon face with a glyph the app always loads.
  assert.deepEqual(asked, [['20px "Material Symbols Outlined"', 'close']]);
});

test('a page whose font stylesheet never arrived is marked missing', async () => {
  const { doc, set } = page({ load: async () => [] });
  assert.equal(await watchIconFont(doc), false);
  assert.deepEqual([...set], ['data-icons-missing']);
});

test('a font file that fails to load is marked missing', async () => {
  for (const load of [
    async () => Promise.reject(new Error('NetworkError')),
    () => {
      throw new SyntaxError('bad font');
    },
  ]) {
    const { doc, set } = page({ load });
    assert.equal(await watchIconFont(doc), false);
    assert.deepEqual([...set], ['data-icons-missing']);
  }
});

test('the icons stay hidden until the font answers', async () => {
  let answer;
  const { doc, set } = page({
    load: () => new Promise((resolve) => (answer = resolve)),
  });
  const watching = watchIconFont(doc);
  await Promise.resolve();
  assert.deepEqual([...set], ['data-icons-pending']);
  answer([{}]);
  await watching;
  assert.deepEqual([...set], []);
});

test('a browser that cannot say shows its icons', async () => {
  const { doc, set } = page(undefined);
  assert.equal(await watchIconFont(doc), true);
  assert.deepEqual([...set], []);
  assert.equal(await watchIconFont({}), false);
});

test('the page starts pending, and its style never shows an icon’s name', () => {
  const html = readFileSync(
    new URL('../../index.html', import.meta.url),
    'utf8',
  );
  assert.match(html, /<html[^>]*\sdata-icons-pending[\s>]/);
  const css = readFileSync(
    new URL('./styles/kit.css', import.meta.url),
    'utf8',
  ).replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = css.match(
    /html:is\(\[data-icons-pending\], \[data-icons-missing\]\)\s+:is\(((?:[^()]|\([^()]*\))*)\)\s*\{([^}]*)\}/,
  );
  assert.ok(rule, 'one rule covers both states');
  // A drawn icon (drawnIcons.js) needs no font, so it stays.
  assert.match(rule[1], /\.material-symbols-outlined:not\(\.ui-icon--drawn\)/);
  for (const declaration of [
    /width:\s*1em;/,
    /overflow:\s*hidden\s*!important;/,
    /white-space:\s*nowrap\s*!important;/,
    /color:\s*transparent\s*!important;/,
  ])
    assert.match(rule[2], declaration);
});
