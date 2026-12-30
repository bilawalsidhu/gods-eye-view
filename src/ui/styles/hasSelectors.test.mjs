// A line of text changing anywhere must not have the whole page styled again
// (src/testSupport/hasSelectors.mjs says how a `:has()` rule does that).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { slowHasSelectors, stylesOf } from '../../testSupport/hasSelectors.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

test('a :has() rule names what its last part styles', () => {
  const files = [
    'style.css',
    ...fs
      .readdirSync(path.join(ROOT, 'src'), { recursive: true })
      .filter((name) => /\.(css|vue)$/.test(name))
      .map((name) => path.join('src', name)),
  ];
  const slow = files.flatMap((file) =>
    slowHasSelectors(
      stylesOf(file, fs.readFileSync(path.join(ROOT, file), 'utf8')),
    ).map((selector) => `${file}: ${selector}`),
  );
  assert.deepEqual(slow, []);
});

test('which last parts name something', () => {
  const slow = (selector) => slowHasSelectors(`${selector} {}`).length > 0;
  for (const selector of [
    '.row:has(:disabled) > :not(.switch)',
    '.row:has(.on) span',
    '.row:has(.on) > span:where(.name)',
    '.row:has(.on) ~ *',
    '#rail:has(.open) > :nth-child(2)',
    '.row:has(.on) > :is(.name, span)',
    ':global(body:has(.on) button)',
    ':is(.row:has(.on) > span, .other)',
    '.row:HAS(.on) > span',
  ])
    assert.ok(slow(selector), selector);
  for (const selector of [
    '.row:has(.on) > .name',
    '.row:has(.on) > span.name:nth-child(2)',
    '.row:has(.on) > :is(.name, #state)',
    '.row:has(.on) [data-panel-id]:not(.collapsed)',
    '.row:has(.on) canvas',
    '.row:has(.on) > :deep(.slider)',
    '.row:has(.on)',
    'button:not(:has(.icon))',
    '.row.on > :not(.switch)',
  ])
    assert.ok(!slow(selector), selector);
});

test('a nested rule counts with its parents', () => {
  assert.deepEqual(
    slowHasSelectors(`
      .row:has(.on) { color: red; & > span { color: red } > .name { color: red } }
      .row { &:has(.on) { top: 0; @media (width > 1px) { * { top: 1px } } } }
    `),
    ['.row:has(.on) { & > span', '.row { &:has(.on) { *'],
  );
  const list = Array.from({ length: 10 }, (_, i) => `.a${i} &`).join();
  assert.deepEqual(
    slowHasSelectors(`.x { ${`${list} { `.repeat(12)} color: red`),
    [],
  );
});

test('quoted, escaped and commented text is not a rule', () => {
  assert.deepEqual(
    slowHasSelectors(String.raw`
      .quote::before { content: "\""; }
      .row:has(.on) > span { color: red }
      .row:has(.on) > [title="{ ; }"] { content: '}'; }
      /* .row:has(.on) > b { } " */
      .row:has(.on) > :not([title="("]) { color: red }
    `),
    ['.row:has(.on) > span', '.row:has(.on) > :not([title=""])'],
  );
  assert.equal(
    stylesOf(
      'A.vue',
      "<script>\nconst a = '<style>b {}</style>';\n</script>\n<style scoped>\n.a {}\n</style>\n",
    ).trim(),
    '.a {}',
  );
});
