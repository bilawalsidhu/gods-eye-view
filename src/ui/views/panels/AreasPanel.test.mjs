// src/ui/views/panels/AreasPanel.test.mjs — Context ▸ Areas' list: New area
// and Import as icon buttons, the groups of drawn shapes and imported
// features, a big file folded and paged, and the empty state.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, h, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { useAreasStore } from '../../stores/areas.js';
import { useDisplayStore } from '../../stores/display.js';
import AreasPanel from './AreasPanel.vue';

const settle = async () => {
  for (let i = 0; i < 3; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    await nextTick();
  }
};

function mount(t, { returns = {} } = {}) {
  document.body.replaceChildren();
  const pinia = createPinia();
  const display = useDisplayStore(pinia);
  const calls = [];
  display.connect(
    new Proxy(
      {},
      {
        get:
          (_, name) =>
          (...args) => {
            calls.push([name, ...args]);
            return returns[name];
          },
      },
    ),
  );
  const app = createApp({ render: () => h(AreasPanel) });
  app
    .use(pinia)
    .mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  return { display, calls, areas: useAreasStore(pinia) };
}
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const mark = (id, title = id) => ({
  id,
  kind: 'area',
  title,
  color: 'amber',
  hidden: false,
  summary: { areaM2: 2000, centre: { lat: 1, lon: 2 } },
  // As Draw publishes a row (drawMarks.js presentDrawMarks).
  name: title,
  labels: {},
  actions: [],
});
const feature = (importId, index) => ({
  id: `import:${importId}:${index}`,
  index,
  kind: 'point',
  geometry: { type: 'Point', coordinates: [index / 100, 0] },
  source: { importId, name: 'ports.geojson' },
  properties: { name: `Port ${index}` },
});
const importFile = (id, n) => ({
  id,
  name: `${id}.geojson`,
  color: '#39d0ff',
  visible: true,
  count: n,
  features: Array.from({ length: n }, (_, i) => feature(id, i)),
});

test('+ draws a rectangle and opens it', async (t) => {
  const { display, calls, areas } = mount(t, {
    returns: { drawOnce: Promise.resolve('anno-7') },
  });
  display.publishDraw({ active: false, marks: [] });
  await settle();
  $('[data-areas-action="new"]').click();
  await settle();
  assert.deepEqual(
    calls.find(([name]) => name === 'drawOnce'),
    ['drawOnce', { shape: 'rect', openCard: false }],
  );
  assert.equal(areas.openId, 'drawn:anno-7');
});

test('upload imports the picked files', async (t) => {
  const { display, calls } = mount(t);
  display.publishGeoImport({ rows: [], hint: '', files: [] });
  await settle();
  const input = $('[data-areas-picker]');
  assert.equal(input.type, 'file');
  assert.equal(input.multiple, true);
  assert.equal(input.accept, '.geojson,.json,.kml,.kmz,.gpx');
  let picked = 0;
  input.click = () => (picked += 1);
  $('[data-areas-action="import"]').click();
  assert.equal(picked, 1);
  const file = new File(['{}'], 'a.geojson');
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new Event('change'));
  assert.deepEqual(
    calls.find(([name]) => name === 'importGeoFiles'),
    ['importGeoFiles', [file]],
  );
});

test('both buttons are icon-only with names', async (t) => {
  const { display } = mount(t);
  display.publishDraw({ active: false, marks: [] });
  await settle();
  const add = $('[data-areas-action="new"]');
  const upload = $('[data-areas-action="import"]');
  assert.equal(add.getAttribute('aria-label'), 'New area');
  assert.equal(upload.getAttribute('aria-label'), 'Import a file');
  // Only the icon inside, hidden from screen readers.
  const words = (button) =>
    [...button.childNodes]
      .filter((node) => !node.classList?.contains('ui-icon'))
      .map((node) => node.textContent)
      .join('')
      .trim();
  assert.equal(words(add), '');
  assert.equal(words(upload), '');
  assert.equal(add.querySelector('.ui-icon').textContent, 'add');
  assert.equal(upload.querySelector('.ui-icon').textContent, 'upload');
});

test('the empty state', async (t) => {
  const { display } = mount(t);
  display.publishDraw({ active: false, marks: [] });
  await settle();
  assert.equal(
    $('[data-areas-empty]').textContent.trim(),
    'Draw an area or import a file',
  );
  assert.ok($('[data-areas-action="new"]'));
  assert.ok($('[data-areas-action="import"]'));
  assert.equal($$('[data-area-group]').length, 0);
});

test('groups show drawn shapes, then files; a row opens its area', async (t) => {
  const { display, areas } = mount(t);
  display.publishDraw({ active: false, marks: [mark('anno-1', 'Yard')] });
  display.publishGeoImport({
    rows: [],
    hint: '',
    files: [importFile('import-1', 3)],
  });
  await settle();
  assert.deepEqual(
    $$('[data-area-group]').map((g) => g.dataset.areaGroup),
    ['drawn', 'import-1'],
  );
  assert.equal(
    $('[data-areas-summary]').textContent.trim(),
    '1 drawn · 1 file (3)',
  );
  $('[data-area-id="drawn:anno-1"]').click();
  assert.equal(areas.openId, 'drawn:anno-1');
});

test('a 5,000-feature file renders one page of rows', async (t) => {
  const { display } = mount(t);
  display.publishGeoImport({
    rows: [],
    hint: '',
    files: [importFile('import-1', 5000)],
  });
  await settle();
  const group = '[data-area-group="import-1"]';
  assert.equal($$(`${group} [data-area-id]`).length, 0, 'it opens folded');
  $(`${group} [data-area-fold]`).click();
  await settle();
  assert.equal($$(`${group} [data-area-id]`).length, 10);
  assert.equal(
    $(`${group} [data-list-range]`).textContent.trim(),
    '1–10 of 5,000',
  );
  $(`${group} [data-list-next]`).click();
  await settle();
  assert.equal(
    $(`${group} [data-area-id]`).dataset.areaId,
    'import:import-1:10',
  );
});

test('a file group hides, zooms to and takes off its file', async (t) => {
  const { display, calls } = mount(t);
  display.publishGeoImport({
    rows: [],
    hint: '',
    files: [importFile('import-1', 2)],
  });
  await settle();
  const group = '[data-area-group="import-1"]';
  $(`${group} [data-area-visibility]`).click();
  $(`${group} [data-area-more]`).click();
  await settle();
  $(`${group} [data-area-menu="zoom"]`).click();
  $(`${group} [data-area-more]`).click();
  await settle();
  $(`${group} [data-area-menu="remove"]`).click();
  assert.deepEqual(calls, [
    ['toggleGeoImport', 'import-1'],
    ['flyToGeoImport', 'import-1'],
    ['removeGeoImport', 'import-1'],
  ]);
});

test('an open area shows its page; when it goes, the list comes back', async (t) => {
  const { display, areas } = mount(t);
  display.publishDraw({ active: false, marks: [mark('anno-1', 'Yard')] });
  await settle();
  $('[data-area-id="drawn:anno-1"]').click();
  await settle();
  assert.equal($('[data-area-page]').dataset.areaPage, 'drawn:anno-1');
  assert.equal($('[data-areas-action="new"]'), null, 'the list makes way');
  display.publishDraw({ active: false, marks: [] });
  await settle();
  assert.equal(areas.openId, null);
  assert.equal($('[data-area-page]'), null);
  assert.ok($('[data-areas-empty]'));
});

test('Remove all asks first, then removes every drawn shape; Cancel keeps them', async (t) => {
  const { display, calls } = mount(t);
  const show = async (marks) => {
    display.publishDraw({ active: false, marks });
    await settle();
  };
  await show([mark('a1'), mark('p1')]);
  const drawn = '[data-area-group="drawn"]';
  $(`${drawn} [data-area-more]`).click();
  await settle();
  $(`${drawn} [data-area-menu="remove-all"]`).click();
  await settle();
  assert.equal($('[data-drawn-ask]').textContent.trim(), 'Remove all drawn shapes?');
  $('[data-drawn-cancel]').click();
  await settle();
  assert.deepEqual(calls, []);
  $(`${drawn} [data-area-more]`).click();
  await settle();
  $(`${drawn} [data-area-menu="remove-all"]`).click();
  await settle();
  $('[data-drawn-remove-all]').click();
  assert.deepEqual(calls, [
    ['removeDrawMark', 'a1'],
    ['removeDrawMark', 'p1'],
  ]);
  $(`${drawn} [data-area-more]`).click();
  await settle();
  $(`${drawn} [data-area-menu="remove-all"]`).click();
  await settle();
  await show([mark('a1'), mark('p1'), mark('p2')]);
  assert.equal($('[data-drawn-remove-all]'), null, 'a new shape asks again');
});

test('every Areas button has a look of its own, not the browser’s grey', async (t) => {
  // The kit's ghost button carries no style (UiButton.vue): Areas' own
  // classes must reset the browser's, or the button shows as a grey block.
  mount(t);
  await settle();
  for (const action of ['new', 'import'])
    assert.ok(
      $(`[data-areas-action="${action}"]`).classList.contains('ui-button--action'),
      `${action} wears the action surface`,
    );
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../../styles/entity-card.css', import.meta.url), 'utf8');
  const reset = css.match(/([^{}]*)\{[^}]*background: none;[^}]*border: 0;[^}]*\}/g)?.join('\n') ?? '';
  for (const name of ['areas-group__fold', 'areas-group__action', 'areas-row', 'area-page__run'])
    assert.match(reset, new RegExp(`\\.${name}\\b`), `.${name} is reset`);
});

test('a group’s head is one row: its arrow turns as it opens, with no glyph the font lacks', async (t) => {
  const { display } = mount(t);
  display.publishGeoImport({ rows: [], hint: '', files: [importFile('i1', 3)] });
  await settle();
  const fold = $('[data-area-group="i1"] [data-area-fold]');
  const glyph = () => fold.querySelector('.ui-icon').textContent.trim();
  assert.equal(glyph(), 'chevron_right');
  fold.click();
  await settle();
  assert.equal(fold.getAttribute('aria-expanded'), 'false');
  fold.click();
  await settle();
  assert.equal(glyph(), 'chevron_right', 'open turns the same arrow (CSS), not expand_more');
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../../styles/entity-card.css', import.meta.url), 'utf8');
  const rule = (selector) => css.match(new RegExp(`(^|\n)${selector.replace(/[.[\]'()]/g, '\$&')} \{[^}]*\}`))?.[0] ?? '';
  assert.match(rule('.areas-group__fold'), /display: flex;/);
  assert.match(rule('.areas-group__fold'), /align-items: center;/);
  assert.match(css, /\.areas-group__fold\[aria-expanded='true'\] > \.ui-icon:first-child \{[^}]*rotate/);
  // The sort is a select: dark like Setup's Runs on, not the browser's white.
  assert.match(rule('.areas-panel__sort'), /background: rgba\(255, 255, 255, 0\.04\);/);
});
