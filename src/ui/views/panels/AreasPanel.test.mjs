// src/ui/views/panels/AreasPanel.test.mjs — Context ▸ Areas' list: New area
// and Import as icon buttons, the groups of drawn shapes and imported
// features, a big file folded and paged, and the empty state.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, h, nextTick, ref } from 'vue';
import { createPinia } from 'pinia';
import { setLocale } from '../../../i18n/index.js';
import { reachTitle, reachView } from '../../reachText.js';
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
  // Each test starts with no groups of its own saved.
  globalThis.localStorage?.removeItem('gev.areaGroups');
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
  const visible = ref(true);
  const app = createApp({ render: () => h(AreasPanel) });
  app
    .provide('contextVisible', visible)
    .use(pinia)
    .mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  return { visible, display, calls, areas: useAreasStore(pinia) };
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

test('+ draws the shape picked in Draw settings and opens it', async (t) => {
  const { display, calls, areas } = mount(t, {
    returns: { drawOnce: Promise.resolve('anno-7') },
  });
  display.publishDraw({ active: false, marks: [] });
  await settle();
  $('[data-areas-action="new"]').click();
  await settle();
  assert.deepEqual(
    calls.find(([name]) => name === 'drawOnce'),
    ['drawOnce', { openCard: false }],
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
  // A Shapefile comes zipped or as its parts picked together.
  assert.equal(
    input.accept,
    '.geojson,.json,.kml,.kmz,.gpx,.zip,.shp,.shx,.dbf,.prj,.cpg',
  );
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

for (const locale of ['ar', 'he', 'en'])
  test(`a flight-time area's place keeps its own order in the list in ${locale}`, async (t) => {
    t.after(() => setLocale('en'));
    const flight = { place: '-85, 20', minutes: 45, by: 'helicopter' };
    setLocale(locale === 'he' ? 'ar' : 'he');
    const older = reachTitle(flight);
    setLocale(locale);
    const { display } = mount(t);
    const name = reachTitle(flight);
    const renamed = `${flight.place} · West`;
    const reach = reachView(flight);
    display.publishDraw({
      active: false,
      marks: [
        { ...mark('a1', name), reach },
        { ...mark('a2', renamed), reach },
        // Named before the language was switched.
        { ...mark('a3', older), reach },
      ],
    });
    await settle();
    const row = (id) => $(`[data-area-id="drawn:${id}"] .areas-row__name`);
    // The rest is not isolated: the row takes its direction from its words.
    const place = locale === 'en' ? flight.place : `\u2068${flight.place}\u2069`;
    assert.equal(row('a1').textContent, name.replace(flight.place, place));
    assert.equal(row('a1').title, name);
    assert.equal(row('a2').textContent, renamed);
    assert.equal(row('a3').textContent, older.replace(flight.place, place));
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

test('the trash icon opens tickboxes: tick some, the trash asks once and removes them; Select all ticks every one, Deselect all none', async (t) => {
  const { visible, display, calls } = mount(t);
  display.publishDraw({ active: false, marks: [mark('a1'), mark('p1'), mark('p2')] });
  display.publishGeoImport({ rows: [], hint: '', files: [importFile('i1', 3), importFile('i2', 2)] });
  await settle();
  assert.equal($('[data-area-tick]'), null, 'no tickboxes until Remove');
  // Remove is a trash icon, named for screen readers and tips.
  assert.equal($('[data-areas-action="remove"]').getAttribute('aria-label'), 'Remove');
  assert.equal($('[data-areas-action="remove"]').textContent.trim(), 'delete');
  $('[data-areas-action="remove"]').click();
  await settle();
  const bar = () => $('[data-areas-selecting]');
  assert.match(bar().textContent, /0 selected/);
  assert.deepEqual(
    $$('[data-areas-selecting] .ui-button--action').map((b) => b.getAttribute('aria-label') || b.textContent.trim()),
    ['Select all', 'Remove', 'Cancel'],
  );
  assert.equal($('[data-areas-remove]').textContent.trim(), 'delete', 'the trash icon');
  assert.equal($('[data-areas-remove]').disabled, true, 'nothing to remove yet');
  // A drawn shape ticks on its own; an imported file ticks whole.
  const tick = async (selector) => {
    const box = $(selector);
    box.checked = !box.checked;
    box.dispatchEvent(new Event('change'));
    await settle();
  };
  assert.equal($$('[data-area-group="drawn"] [data-area-tick]').length, 3);
  assert.equal($$('[data-area-group="i1"] .areas-row [data-area-tick]').length, 0, 'a file’s features tick with their file');
  await tick('[data-area-tick="drawn:p1"]');
  await tick('[data-area-tick-file="i2"]');
  assert.match(bar().textContent, /2 selected/);
  $('[data-areas-remove]').click();
  await settle();
  assert.equal($('[data-areas-ask]').textContent.trim(), 'Remove 2 selected?');
  assert.ok(document.activeElement === $('[data-areas-keep]'));
  const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  $('[data-areas-confirm-remove]').dispatchEvent(esc);
  assert.ok(esc.defaultPrevented);
  await nextTick();
  assert.ok(document.activeElement === $('[data-areas-remove]'));
  $('[data-areas-remove]').click();
  await nextTick();
  visible.value = false;
  await nextTick();
  visible.value = true;
  await nextTick();
  assert.ok(!$('[data-areas-keep]'), 'the question stays closed after leaving Context');
  assert.equal($('[data-areas-remove]').disabled, false);
  $('[data-areas-remove]').click();
  await nextTick();
  $('[data-areas-keep]').click();
  await nextTick();
  assert.ok(document.activeElement === $('[data-areas-remove]'));
  await settle();
  assert.deepEqual(calls, [], 'Cancel keeps them');
  $('[data-areas-remove]').click();
  await settle();
  $('[data-areas-confirm-remove]').click();
  await settle();
  assert.deepEqual(calls, [
    ['removeDrawMark', 'p1'],
    ['removeGeoImport', 'i2'],
  ]);
  assert.equal(bar(), null, 'removing ends Remove mode');
  // Select all ticks every shape and every file; it then reads Deselect all.
  calls.length = 0;
  $('[data-areas-action="remove"]').click();
  await settle();
  $('[data-areas-select-all]').click();
  await settle();
  assert.match(bar().textContent, /5 selected/);
  assert.equal($('[data-areas-select-all]').textContent.trim(), 'Deselect all');
  $('[data-areas-select-all]').click();
  await settle();
  assert.match(bar().textContent, /0 selected/);
  assert.equal($('[data-areas-select-all]').textContent.trim(), 'Select all');
  $('[data-areas-select-all]').click();
  await settle();
  $('[data-areas-remove]').click();
  await settle();
  assert.equal($('[data-areas-ask]').textContent.trim(), 'Remove 5 selected?');
  $('[data-areas-confirm-remove]').click();
  await settle();
  assert.deepEqual(calls.map(([name, id]) => `${name} ${id}`).sort(), [
    'removeDrawMark a1',
    'removeDrawMark p1',
    'removeDrawMark p2',
    'removeGeoImport i1',
    'removeGeoImport i2',
  ]);
});

test('in Remove mode a row click ticks it, as in Runs, and opens nothing', async (t) => {
  const { display, areas } = mount(t);
  display.publishDraw({ active: false, marks: [mark('a1'), mark('p1')] });
  display.publishGeoImport({ rows: [], hint: '', files: [importFile('i1', 3)] });
  await settle();
  $('[data-areas-action="remove"]').click();
  await settle();
  $('.areas-row[data-area-id="drawn:a1"]').click();
  await settle();
  $('[data-area-group="i1"] .areas-row').click();
  await settle();
  assert.equal(areas.openId, null);
  assert.equal($('[data-area-tick="drawn:a1"]').checked, true);
  assert.equal($('[data-area-tick-file="i1"]').checked, true, 'a feature ticks its file');
  assert.match($('[data-areas-selecting]').textContent, /2 selected/);
  $('.areas-row[data-area-id="drawn:a1"]').click();
  await settle();
  assert.match($('[data-areas-selecting]').textContent, /1 selected/, 'a second click unticks');
});

test('while searching, Select all ticks only the shapes that match, and no file', async (t) => {
  const { display, calls, areas } = mount(t);
  display.publishDraw({ active: false, marks: [mark('a1', 'Harbour'), mark('p1', 'Field')] });
  display.publishGeoImport({ rows: [], hint: '', files: [importFile('i1', 3)] });
  await settle();
  areas.query = 'harb';
  await settle();
  $('[data-areas-action="remove"]').click();
  await settle();
  $('[data-areas-select-all]').click();
  await settle();
  $('[data-areas-remove]').click();
  await settle();
  $('[data-areas-confirm-remove]').click();
  await settle();
  assert.deepEqual(calls, [['removeDrawMark', 'a1']]);
});

test('Cancel leaves Remove mode with nothing removed; a shape that goes leaves the count', async (t) => {
  const { display, calls } = mount(t);
  display.publishDraw({ active: false, marks: [mark('a1'), mark('p1')] });
  await settle();
  $('[data-areas-action="remove"]').click();
  await settle();
  const box = $('[data-area-tick="drawn:a1"]');
  box.checked = true;
  box.dispatchEvent(new Event('change'));
  await settle();
  display.publishDraw({ active: false, marks: [mark('p1')] });
  await settle();
  assert.match($('[data-areas-selecting]').textContent, /0 selected/);
  $('[data-areas-done]').click();
  await settle();
  assert.equal($('[data-areas-selecting]'), null);
  assert.deepEqual(calls, []);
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
  // The sort is a kit small dropdown (form-field.css, dark surface).
  const sort = $('.areas-panel__sort');
  assert.ok(sort.classList.contains('ui-select'));
  assert.ok(sort.classList.contains('ui-select--small'));
});

test('Areas and Setup text keep Context’s scale: 9px mono labels, 9.5px controls, one glyph size', async () => {
  // Context's measured type scale (the Context panel and the UI kit): section
  // labels 9px mono capitals, actions 9.5px mono capitals, list names
  // 0.68rem, figures 0.6rem mono, glyphs in 30px buttons 1.05rem, search
  // text as Context's own search field.
  const { readFileSync } = await import('node:fs');
  const read = (name) => readFileSync(new URL(`../../styles/${name}`, import.meta.url), 'utf8');
  const cards = read('entity-card.css');
  const layers = read('layers.css');
  const rule = (css, selector) => {
    // Prettier may break a long selector over lines.
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
    css = css.replace(/\(\s+/g, '(').replace(/,\s+(?=[^{]*\))/g, ', ').replace(/\s+\)/g, ')');
    return css.match(new RegExp(`(^|\\n)${escaped} \\{[^}]*\\}`))?.[0] ?? '';
  };
  const label = /font-family: var\(--font-mono\);[^}]*font-size: 9px;[^}]*text-transform: uppercase;/;
  assert.match(rule(cards, '.areas-panel__summary'), label);
  assert.match(read('form-field.css'), /\.ui-select--small \{/);
  assert.match(read('search-field.css'), /\.ui-search-field__input \{/);
  assert.match(rule(cards, '.areas-group__fold'), /font-size: 0\.68rem;/);
  assert.match(rule(cards, '.areas-group__count'), /font-family: var\(--font-mono\);[^}]*font-size: 0\.6rem;/);
  assert.match(rule(cards, '.areas-row'), /font-size: 0\.68rem;/);
  assert.match(rule(cards, ':is(.areas-panel__icon-button, .workflow-runs__icon-button, .area-page__icon-button, .areas-group__action, .areas-group__fold) .material-symbols-outlined'), /font-size: 1\.05rem;/);
  assert.match(rule(layers, '.run-setup__field > span'), label);
  assert.match(rule(layers, '.run-setup :is(.data-toggle-segmented-label, .data-toggle-slider-head)'), label);
  assert.match(rule(layers, '.run-setup .data-toggle-controls .data-toggle-segment'), /font-size: 9\.5px;/);
  assert.match(rule(layers, '.run-setup .data-toggle-slider-ticks'), /font-size: 9px;/);
  // The trash icon stays a square beside Select all and Cancel, which share the rest.
  assert.match(rule(cards, ':is(.areas-panel__selecting, .areas-panel__confirm) > .ui-button--action:not(.areas-panel__icon-button)'), /flex: 1 1 0;/);
  assert.match(rule(cards, ':is(.workflow-runs__selecting, .workflow-runs__confirm) > .ui-button--action:not(.workflow-runs__icon-button)'), /flex: 1 1 0;/);
});

test('picking an area for Setup: a row goes back to that Setup on the area, Cancel goes back unchanged', async (t) => {
  const { display, areas } = mount(t);
  display.publishDraw({ active: false, marks: [mark('anno-1', 'Area 1'), mark('anno-2', 'Area 2')] });
  const { useRunsStore } = await import('../../stores/runs.js');
  const runs = useRunsStore();
  const opened = [];
  runs.openSetup = (workflowId, options) => opened.push([workflowId, options]);
  areas.startPick({ workflowId: 'recent-imagery', label: 'Recent imagery' });
  await settle();
  assert.match($('[data-areas-picking]').textContent, /Pick an area for Recent imagery/);
  $('[data-area-id="drawn:anno-2"]').click();
  await settle();
  assert.deepEqual(opened, [['recent-imagery', { markId: 'anno-2' }]]);
  assert.equal(areas.picking, null, 'picking ends');
  assert.equal(areas.openId, null, "the area's page does not open");

  areas.startPick({ workflowId: 'passes', editRunId: 'run-4', label: 'Imaging passes' });
  await settle();
  $('[data-areas-pick-cancel]').click();
  await settle();
  assert.deepEqual(opened[1], ['passes', { editRunId: 'run-4' }]);
  assert.equal(areas.picking, null);
});

test('Cancel of a pick goes back to the Setup still open, keeping its Buffer and place', async (t) => {
  const { display, areas } = mount(t);
  display.publishDraw({ active: false, marks: [mark('anno-1', 'Area 1'), mark('anno-2', 'Area 2')] });
  const { useRunsStore } = await import('../../stores/runs.js');
  const runs = useRunsStore();
  const calls = [];
  runs.openSetup = (workflowId, options) => calls.push(['openSetup', workflowId, options]);
  runs.reveal = (runId) => calls.push(['reveal', runId]);
  runs.setupWorkflowId = 'passes';
  areas.startPick({ workflowId: 'passes', editRunId: null, label: 'Imaging passes' });
  await settle();
  $('[data-areas-pick-cancel]').click();
  await settle();
  assert.deepEqual(calls, [['reveal', null]], 'Setup comes back as it was, not opened afresh');
});

test('New group makes a group named as you type; a row’s ⋮ moves it in and back out', async (t) => {
  const { display, areas } = mount(t);
  display.publishDraw({ active: false, marks: [mark('anno-1', 'Downtown'), mark('anno-2', 'Capitol')] });
  await settle();
  const before = $('[data-areas-action="group"]');
  assert.equal(before.getAttribute('aria-label'), 'New group');
  assert.equal(before.querySelector('.ui-icon').textContent.trim(), 'category');
  before.click();
  await settle();
  const input = $('[data-area-group-name]');
  assert.ok(input, 'the new group asks for its name');
  assert.equal(input.value, 'Group 1');
  assert.equal(document.activeElement, input);
  input.value = 'Port survey';
  input.dispatchEvent(new Event('input'));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
  await settle();
  assert.equal($('[data-area-group-name]'), null);
  const id = areas.folders[0].id;
  assert.deepEqual(areas.folders, [{ id, name: 'Port survey' }]);
  assert.deepEqual(
    $$('[data-area-group]').map((g) => g.dataset.areaGroup),
    [`folder:${id}`, 'drawn'],
  );
  assert.match($(`[data-area-group="folder:${id}"]`).textContent, /Move areas here/);
  assert.equal($('[data-area-group="drawn"] .areas-group__title').textContent.trim(), 'Not in a group');
  assert.equal($('[data-areas-summary]').textContent.trim(), '1 group · 2 areas');

  $('[data-area-row-more="drawn:anno-1"]').click();
  await settle();
  $(`[data-area-move-to="${id}"]`).click();
  await settle();
  assert.deepEqual(areas.members, { 'drawn:anno-1': id });
  assert.deepEqual(
    $$(`[data-area-group="folder:${id}"] [data-area-id]`).map((b) => b.dataset.areaId),
    ['drawn:anno-1'],
  );
  $('[data-area-row-more="drawn:anno-1"]').click();
  await settle();
  $('[data-area-move-out]').click();
  await settle();
  assert.deepEqual(areas.members, {});
});

test('Escape keeps the new group’s first name', async (t) => {
  const { display, areas } = mount(t);
  display.publishDraw({ active: false, marks: [mark('anno-1')] });
  await settle();
  $('[data-areas-action="group"]').click();
  await settle();
  $('[data-area-group-name]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  await settle();
  assert.equal($('[data-area-group-name]'), null);
  assert.equal(areas.folders[0].name, 'Group 1');
});

test('Group: kind in the sort menu folds the list into Areas, Lines and Points', async (t) => {
  const { display, areas } = mount(t);
  display.publishDraw({ active: false, marks: [mark('anno-1', 'Yard')] });
  display.publishGeoImport({ rows: [], hint: '', files: [importFile('import-1', 2)] });
  await settle();
  const sort = $('.areas-panel__sort');
  assert.deepEqual(
    [...sort.options].map((o) => [o.value, o.textContent]),
    [
      ['used', 'Last used'],
      ['name', 'Name'],
      ['size', 'Size'],
      ['kind', 'Group: kind'],
    ],
  );
  sort.value = 'kind';
  sort.dispatchEvent(new Event('change'));
  await settle();
  assert.equal(areas.sort, 'kind');
  assert.deepEqual(
    $$('[data-area-group]').map((g) => [g.dataset.areaGroup, g.querySelector('.areas-group__title').textContent.trim()]),
    [
      ['kind:area', 'Areas'],
      ['kind:point', 'Points'],
    ],
  );
  assert.equal($('[data-areas-summary]').textContent.trim(), '1 drawn · 1 file (2)');
});

test('a kind group’s eye hides its drawn shapes and the files of its features', async (t) => {
  const { display, calls, areas } = mount(t);
  areas.sort = 'kind';
  display.publishDraw({ active: false, marks: [mark('anno-1')] });
  display.publishGeoImport({ rows: [], hint: '', files: [importFile('import-1', 2)] });
  await settle();
  calls.length = 0;
  $('[data-area-group="kind:point"] [data-area-visibility]').click();
  assert.deepEqual(calls, [['toggleGeoImport', 'import-1']]);
  calls.length = 0;
  $('[data-area-group="kind:area"] [data-area-visibility]').click();
  assert.deepEqual(calls, [['toggleDrawMark', 'anno-1']]);
});

test('in Remove mode a drawn shape in your group ticks itself, a feature its file', async (t) => {
  const { display, calls, areas } = mount(t);
  const id = areas.createFolder('Mixed');
  areas.moveToFolder('drawn:anno-1', id);
  areas.moveToFolder('import:import-1:0', id);
  display.publishDraw({ active: false, marks: [mark('anno-1')] });
  display.publishGeoImport({ rows: [], hint: '', files: [importFile('import-1', 2)] });
  await settle();
  $('[data-areas-action="remove"]').click();
  await settle();
  assert.ok($(`[data-area-group="folder:${id}"] [data-area-tick="drawn:anno-1"]`));
  $('[data-area-id="import:import-1:0"]').click();
  await settle();
  assert.equal($('[data-area-tick-file="import-1"]').checked, true);
  $('[data-areas-remove]').click();
  await settle();
  $('[data-areas-confirm-remove]').click();
  assert.deepEqual(calls.filter(([n]) => n.startsWith('remove')), [['removeGeoImport', 'import-1']]);
});

test('a row’s ⋮ is 44px wide for a finger, over the list’s narrow width', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../../styles/entity-card.css', import.meta.url), 'utf8').replace(/\s+/g, ' ');
  const narrow = css.indexOf('.view-context__block-rows .areas-rows__item > .areas-group__action {');
  assert.ok(narrow >= 0, 'the list’s narrow rule (specificity 0,3,0)');
  // Coarse pointers: the same selector, later in the file, so it wins.
  const coarse = [...css.matchAll(/@media \(pointer: coarse\) \{ ((?:[^{}]*\{[^}]*\} )*)\}/g)]
    .filter((m) => m.index > narrow)
    .map((m) => m[1])
    .join(' ');
  assert.match(coarse, /\.view-context__block-rows \.areas-rows__item > \.areas-group__action \{[^}]*width: 44px;/);
  // The mobile shell: higher specificity still.
  assert.match(css, /body\.mobile-shell \.view-context__block-rows \.areas-rows__item > \.areas-group__action \{[^}]*width: 44px;/);
});

test('a shape that is gone leaves your group', async (t) => {
  const { display, areas } = mount(t);
  display.publishDraw({ active: false, marks: [mark('anno-1'), mark('anno-2')] });
  await settle();
  const id = areas.createFolder('Ops');
  areas.moveToFolder('drawn:anno-1', id);
  areas.moveToFolder('drawn:anno-2', id);
  display.publishDraw({ active: false, marks: [mark('anno-2')] });
  await settle();
  assert.deepEqual(areas.members, { 'drawn:anno-2': id });
});

test('a file with no listed features keeps its group and ⋮, beside the empty text', async (t) => {
  const { display, calls, areas } = mount(t);
  const overlay = { id: 'ov', name: 'overlay.kmz', color: '#39d0ff', visible: true, count: 0, features: [] };
  display.publishGeoImport({ rows: [], hint: '', files: [overlay] });
  await settle();
  assert.ok($('[data-areas-empty]'), 'nothing to list');
  assert.ok($('[data-area-group="ov"]'), 'the file still shows');
  $('[data-area-group="ov"] [data-area-visibility]').click();
  $('[data-area-group="ov"] [data-area-more]').click();
  await settle();
  $('[data-area-menu="zoom"]').click();
  await settle();
  $('[data-area-group="ov"] [data-area-more]').click();
  await settle();
  $('[data-area-menu="remove"]').click();
  assert.deepEqual(calls, [
    ['toggleGeoImport', 'ov'],
    ['flyToGeoImport', 'ov'],
    ['removeGeoImport', 'ov'],
  ]);
  // Grouped by kind, too, and with Draw on.
  areas.sort = 'kind';
  display.publishDraw({ active: true, marks: [] });
  await settle();
  assert.ok($('[data-area-group="ov"] [data-area-more]'));
});

test('grouped by kind, a feature ticks its whole file: every row of it shows ticked and the question names the file', async (t) => {
  const { display, calls, areas } = mount(t);
  display.publishGeoImport({
    rows: [],
    hint: '',
    files: [
      {
        id: 'mixed',
        name: 'mixed.geojson',
        color: '#39d0ff',
        visible: true,
        count: 2,
        features: [
          { id: 'import:mixed:0', index: 0, kind: 'point', geometry: { type: 'Point', coordinates: [1, 1] }, properties: { name: 'Gate' } },
          { id: 'import:mixed:1', index: 1, kind: 'polygon', geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] }, properties: { name: 'Yard' } },
        ],
      },
    ],
  });
  areas.sort = 'kind';
  await settle();
  $('[data-areas-action="remove"]').click();
  await settle();
  $('[data-area-id="import:mixed:0"]').click();
  await settle();
  const ticks = () => $$('[data-area-tick-row-file="mixed"]');
  assert.equal(ticks().length, 2, 'Gate and Yard both carry the file’s tick');
  assert.ok(ticks().every((box) => box.checked));
  assert.equal(ticks()[0].getAttribute('aria-label'), 'Select mixed.geojson');
  $('[data-areas-remove]').click();
  await settle();
  assert.deepEqual(
    $$('[data-areas-ask-file]').map((line) => line.textContent.trim()),
    ['All of mixed.geojson: 2 features'],
  );
  // Unticking one row unticks the file.
  $('[data-areas-keep]').click();
  await settle();
  const yard = ticks()[1];
  yard.checked = false;
  yard.dispatchEvent(new Event('change'));
  await settle();
  assert.ok(ticks().every((box) => !box.checked));
  assert.deepEqual(calls, []);
});

test('a group of your own: its ⋮ renames it or removes it', async (t) => {
  const { display, areas } = mount(t);
  display.publishDraw({ active: false, marks: [mark('anno-1')] });
  await settle();
  const id = areas.createFolder('Gruop 1');
  areas.moveToFolder('drawn:anno-1', id);
  await settle();
  const more = () => $(`[data-area-group="folder:${id}"] [data-area-more]`);
  assert.equal(more().getAttribute('aria-label'), 'More for Gruop 1');
  more().click();
  await settle();
  assert.deepEqual(
    $$(`[data-area-group="folder:${id}"] [data-area-menu]`).map((b) => b.dataset.areaMenu),
    ['rename', 'remove-group'],
  );
  assert.match($('[data-area-menu="rename"]').textContent, /Rename$/);
  assert.match($('[data-area-menu="remove-group"]').textContent, /Remove group$/);
  $('[data-area-menu="rename"]').click();
  await settle();
  const input = $('[data-area-group-name]');
  assert.equal(input.value, 'Gruop 1');
  assert.equal(document.activeElement, input);
  input.value = 'Group 1';
  input.dispatchEvent(new Event('input'));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
  await settle();
  assert.deepEqual(areas.folders, [{ id, name: 'Group 1' }]);
  more().click();
  await settle();
  $('[data-area-menu="remove-group"]').click();
  await settle();
  assert.deepEqual(areas.folders, []);
  assert.deepEqual(areas.members, {});
  assert.equal($(`[data-area-group="folder:${id}"]`), null);
  assert.ok($('[data-area-group="drawn"] [data-area-id="drawn:anno-1"]'), 'its area goes back to Drawn');
});

test('Select all reads and acts on what the search shows, by which are ticked', async (t) => {
  const { display, areas } = mount(t);
  display.publishDraw({ active: false, marks: [mark('a1', 'Alpha'), mark('b1', 'Beta')] });
  await settle();
  $('[data-areas-action="remove"]').click();
  await settle();
  const box = $('[data-area-tick="drawn:a1"]');
  box.checked = true;
  box.dispatchEvent(new Event('change'));
  await settle();
  areas.query = 'Beta';
  await settle();
  assert.equal($('[data-areas-select-all]').textContent.trim(), 'Select all', 'Beta is not ticked');
  $('[data-areas-select-all]').click();
  await settle();
  assert.equal($('[data-area-tick="drawn:b1"]').checked, true);
  assert.equal($('[data-areas-select-all]').textContent.trim(), 'Deselect all');
  $('[data-areas-select-all]').click();
  await settle();
  assert.equal($('[data-area-tick="drawn:b1"]').checked, false);
  assert.equal($('[data-areas-select-all]').textContent.trim(), 'Select all');
});

test('the new group’s name field keeps Escape and Enter to itself, and waits for a composition', async (t) => {
  const { display, areas } = mount(t);
  display.publishDraw({ active: false, marks: [mark('anno-1')] });
  await settle();
  const seen = [];
  const listen = (event) => seen.push(event.key);
  document.body.addEventListener('keydown', listen);
  t.after(() => document.body.removeEventListener('keydown', listen));
  $('[data-areas-action="group"]').click();
  await settle();
  const input = $('[data-area-group-name]');
  assert.ok(input.hasAttribute('data-owns-escape'));
  input.value = '港';
  input.dispatchEvent(new Event('input'));
  const composing = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true });
  input.dispatchEvent(composing);
  await settle();
  assert.ok($('[data-area-group-name]'), 'still naming while the composition runs');
  const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  input.dispatchEvent(escape);
  await settle();
  assert.equal(escape.defaultPrevented, true);
  assert.equal($('[data-area-group-name]'), null);
  assert.equal(areas.folders[0].name, 'Group 1');
  $('[data-areas-action="group"]').click();
  await settle();
  const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  $('[data-area-group-name]').dispatchEvent(enter);
  await settle();
  assert.equal(enter.defaultPrevented, true);
  assert.deepEqual(seen, ['Enter'], 'only the composing Enter reached the page');
});

test('a file with fields of its own offers Choose lines for this file in its ⋮', async (t) => {
  const { display, calls } = mount(t);
  const plain = importFile('import-1', 1);
  const withFields = {
    ...importFile('import-2', 2),
    lines: [],
  };
  withFields.features = withFields.features.map((f, i) => ({
    ...f,
    fields: [
      ['KIND', 'port'],
      ['DEPTH', 10 + i],
    ],
  }));
  display.publishGeoImport({ rows: [], hint: '', files: [plain, withFields] });
  await settle();
  $('[data-area-group="import-1"] [data-area-more]').click();
  await settle();
  assert.equal($('[data-area-group="import-1"] [data-area-menu="lines"]'), null);
  $('[data-area-group="import-2"] [data-area-more]').click();
  await settle();
  const item = $('[data-area-group="import-2"] [data-area-menu="lines"]');
  assert.match(item.textContent, /Choose lines for this file$/);
  item.click();
  await settle();
  assert.equal(
    $('[data-area-group="import-2"] [data-area-menu="lines"]'),
    null,
    'the menu gives way',
  );
  const boxes = $$('[data-area-group="import-2"] [data-line-field]');
  assert.deepEqual(
    boxes.map((box) => box.dataset.lineField),
    ['KIND', 'DEPTH'],
  );
  boxes[1].checked = true;
  boxes[1].dispatchEvent(new Event('change', { bubbles: true }));
  assert.deepEqual(calls.at(-1), ['setGeoImportLines', 'import-2', ['DEPTH']]);
});

test('closing the lines picker hands the focus back to the file’s ⋮', async (t) => {
  const { display } = mount(t);
  const file = { ...importFile('import-1', 1), lines: [] };
  file.features = file.features.map((f) => ({ ...f, fields: [['KIND', 'port']] }));
  display.publishGeoImport({ rows: [], hint: '', files: [file] });
  await settle();
  const more = $('[data-area-group="import-1"] [data-area-more]');
  more.click();
  await settle();
  $('[data-area-group="import-1"] [data-area-menu="lines"]').click();
  await settle();
  $('[data-area-group="import-1"] [data-lines-picker-done]').click();
  await settle();
  assert.equal($('[data-area-group="import-1"] [data-lines-picker]'), null);
  assert.ok(document.activeElement === more, 'the focus is back on the ⋮');
});

test('a simplified file is marked on its group', async (t) => {
  const { display } = mount(t);
  display.publishGeoImport({
    rows: [],
    hint: '',
    files: [{ ...importFile('import-1', 2), simplified: 270 }],
  });
  await settle();
  assert.equal(
    $('[data-area-group="import-1"] [data-area-group-note]').textContent.trim(),
    'simplified ~270 m',
  );
});

test('a converted file’s group says what it was converted from', async (t) => {
  const { display } = mount(t);
  display.publishGeoImport({
    rows: [],
    hint: '',
    files: [
      { ...importFile('import-1', 2), convertedFrom: 'British National Grid' },
      importFile('import-2', 1),
    ],
  });
  await settle();
  assert.deepEqual(
    $$('[data-area-group-converted]').map((note) => note.textContent.trim()),
    ['Converted from British National Grid'],
  );
  assert.ok(
    $('[data-area-group="import-1"] .areas-group__head + [data-area-group-converted]'),
  );
});

const pictureFile = (id, { points = [], ...row } = {}) => ({
  id,
  name: `${id}.jpg`,
  visible: true,
  features: [],
  picture: { drawing: { points: () => points } },
  row: { note: 'Not placed yet', warning: null, thumbnail: null, ...row },
});

test('a picture the application places has a row of its own, and its page is the application’s', async (t) => {
  const { display, calls, areas } = mount(t);
  const Page = {
    props: ['file'],
    emits: ['toggle', 'fly', 'remove'],
    render() {
      return h(
        'p',
        { id: 'host', onClick: () => ['toggle', 'fly', 'remove'].forEach((name) => this.$emit(name)) },
        this.file.name,
      );
    },
  };
  areas.setPicturePage(Page);
  display.publishGeoImport({
    rows: [],
    hint: '',
    takesPictures: true,
    files: [
      pictureFile('import-1'),
      pictureFile('import-2', { points: [[1, 2, 0]], warning: 'Weak' }),
    ],
  });
  await settle();
  assert.match($('[data-areas-picker]').accept, /\.png,\.jpg,\.jpeg,\.webp$/);
  assert.equal($('[data-areas-empty]'), null);
  assert.match($('[data-areas-summary]').textContent, /2 pictures/);
  const rows = $$('[data-area-pictures] > li');
  assert.match(rows[0].textContent, /Not placed yet/);
  assert.equal(rows[0].querySelector('[data-area-visibility]'), null);
  assert.equal(rows[0].querySelector('.areas-row__warning'), null);
  assert.equal(
    rows[1].querySelector('.areas-row__warning').getAttribute('aria-label'),
    'Weak',
  );
  rows[1].querySelector('[data-area-visibility]').click();
  assert.deepEqual(calls.at(-1), ['toggleGeoImport', 'import-2']);
  rows[0].querySelector('[data-area-picture]').click();
  await settle();
  assert.equal($('#host').textContent, 'import-1.jpg');
  $('#host').click();
  assert.deepEqual(calls.slice(-3), [
    ['toggleGeoImport', 'import-1'],
    ['flyToGeoImport', 'import-1'],
    ['removeGeoImport', 'import-1'],
  ]);
  // Removed while its page is open: the list is back.
  display.publishGeoImport({ rows: [], hint: '', files: [] });
  await settle();
  assert.equal(areas.openId, null);
  assert.ok($('[data-areas-empty]'));
});

test('a picture is not offered while Setup picks an area', async (t) => {
  const { display, areas } = mount(t);
  display.publishDraw({ active: false, marks: [mark('anno-1', 'Area 1')] });
  display.publishGeoImport({ rows: [], hint: '', files: [pictureFile('import-1')] });
  await settle();
  assert.ok($('[data-area-pictures]'));
  areas.startPick({ workflowId: 'passes', label: 'Imaging passes' });
  await settle();
  assert.ok($('[data-area-id="drawn:anno-1"]'));
  assert.equal($$('[data-area-pictures]').length, 0);
});

test('Remove mode ticks a picture and removes it with the files', async (t) => {
  const { display, calls } = mount(t);
  display.publishGeoImport({ rows: [], hint: '', files: [pictureFile('import-1')] });
  await settle();
  $('[data-areas-action="remove"]').click();
  await settle();
  $('[data-area-picture]').click();
  await settle();
  $('[data-areas-remove]').click();
  await settle();
  assert.equal($('[data-areas-ask-file]').textContent, 'import-1.jpg');
  $('[data-areas-confirm-remove]').click();
  assert.deepEqual(calls.at(-1), ['removeGeoImport', 'import-1']);
});
