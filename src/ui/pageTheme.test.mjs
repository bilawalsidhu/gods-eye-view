import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { PAGE_THEMES } from './pageTheme.js';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');

/** The module as a page at this address loads it, with what it kept before. */
async function pageAt(search, kept = {}) {
  const names = ['document', 'location', 'history', 'localStorage'];
  const page = { href: `https://gev.test/${search}#at` };
  const before = names.map((name) =>
    Object.getOwnPropertyDescriptor(globalThis, name),
  );
  const dataset = {};
  const values = {
    document: { documentElement: { dataset } },
    location: { search, href: `https://gev.test/${search}#at` },
    history: {
      state: null,
      replaceState: (_state, _title, href) => (page.href = href),
    },
    localStorage: {
      getItem: (key) => kept[key] ?? null,
      setItem: (key, value) => (kept[key] = value),
      removeItem: (key) => delete kept[key],
    },
  };
  for (const name of names)
    Object.defineProperty(globalThis, name, {
      value: values[name],
      configurable: true,
      writable: true,
    });
  const restore = () =>
    names.forEach((name, i) =>
      before[i]
        ? Object.defineProperty(globalThis, name, before[i])
        : delete globalThis[name],
    );
  pages += 1;
  const module = await import(`./pageTheme.js?${pages}`);
  return { ...module, dataset, kept, page, restore };
}
let pages = 0;

test('a link sets the page theme, and only one there is', async (t) => {
  for (const [search, theme] of [
    ['?theme=ember', 'ember'],
    ['', undefined],
    ['?theme=', undefined],
    ['?theme=nothing', undefined],
  ]) {
    const page = await pageAt(search);
    t.after(page.restore);
    assert.equal(page.dataset.theme, theme, search);
    assert.deepEqual(page.kept, {}, 'a link is for this visit');
    page.restore();
  }
});

test('a choice shows at once and is kept for the next visit', async (t) => {
  const page = await pageAt('');
  t.after(page.restore);
  assert.equal(page.setPageTheme('slate'), 'slate');
  assert.equal(page.dataset.theme, 'slate');
  assert.equal(page.getPageTheme(), 'slate');
  page.restore();

  const next = await pageAt('', page.kept);
  t.after(next.restore);
  assert.equal(next.dataset.theme, 'slate');
  next.setPageTheme('');
  assert.equal(next.dataset.theme, undefined);
  assert.deepEqual(next.kept, {});
  next.restore();
});

test('a link wins over the kept theme, until a choice drops it', async (t) => {
  const { page, ...tab } = await pageAt('?theme=ember&lang=de', {
    'gev:theme:v1': 'orchid',
  });
  t.after(tab.restore);
  assert.equal(tab.dataset.theme, 'ember');
  assert.equal(tab.kept['gev:theme:v1'], 'orchid');
  tab.setPageTheme('slate');
  assert.equal(tab.kept['gev:theme:v1'], 'slate');
  assert.equal(page.href, 'https://gev.test/?lang=de#at');
  tab.restore();
});

test('the theme is set before the globe reads its look', () => {
  const [first] = read('../main.js').match(/^import .*$/m);
  assert.equal(first, "import './ui/pageTheme.js';");
});

test('every theme has its colors, its globe cards and its corners', () => {
  const themes = (file) =>
    [
      ...read(`./styles/${file}.css`).matchAll(
        /^:root\[data-theme='(\w+)'\]/gm,
      ),
    ].map(([, name]) => name);
  const names = themes('tokens');
  assert.deepEqual([...names].sort(), [...PAGE_THEMES].sort());
  assert.deepEqual(themes('map-cards'), names);
  assert.deepEqual(themes('foundation'), names);
});

test('a theme can change every corner of 5px or more', () => {
  const folder = new URL('./', import.meta.url);
  const fixed = readdirSync(folder, { recursive: true })
    .filter((file) => /\.(css|vue)$/.test(file))
    .flatMap((file) =>
      [
        ...readFileSync(new URL(file, folder), 'utf8').matchAll(
          /(?<!\w)(?:border(?:-[a-z]+)*-radius|--[\w-]*radius[\w-]*)\s*:([^;{}]+)/g,
        ),
      ]
        .filter(
          ([, value]) =>
            !file.endsWith('map-cards.css') &&
            [
              ...value
                .replace(/calc\([^*]+\* var\(--corner-scale\)\)/g, '')
                .matchAll(/(\d*\.?\d+)(px|r?em)/g),
            ].some(([, size, unit]) => {
              const px = unit === 'px' ? Number(size) : size * 16;
              return px >= 5 && px < 99;
            }),
        )
        .map(([rule]) => `${file}: ${rule.replace(/\s+/g, ' ')}`),
    );
  assert.deepEqual(fixed, []);
});
