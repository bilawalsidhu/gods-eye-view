import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');

async function themeOf(search) {
  const before = {
    document: globalThis.document,
    location: globalThis.location,
  };
  const documentElement = { dataset: {} };
  globalThis.document = { documentElement };
  globalThis.location = { search };
  try {
    await import(`./pageTheme.js?${encodeURIComponent(search)}`);
  } finally {
    Object.assign(globalThis, before);
  }
  return documentElement.dataset.theme;
}

test('a link sets the page theme, and only by a plain name', async () => {
  assert.equal(await themeOf('?theme=ember'), 'ember');
  assert.equal(await themeOf(''), undefined);
  assert.equal(await themeOf('?theme='), undefined);
  assert.equal(await themeOf("?theme=x'] {}"), undefined);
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
  assert.ok(names.length > 0);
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
