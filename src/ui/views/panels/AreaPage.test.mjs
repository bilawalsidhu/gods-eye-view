// src/ui/views/panels/AreaPage.test.mjs — one area's page in Context ▸
// Areas: back to the list, Run a workflow on an imported feature, Copy as
// GeoJSON (and why not, across the date line), and the runs made on it.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, defineComponent, h, nextTick } from 'vue';
import { createPinia, getActivePinia } from 'pinia';
import { useEntityCardStore } from '../../stores/entityCard.js';
import { usePinnedStore } from '../../stores/pinned.js';
import { composeCatalog, defineTool } from '../../../tools/catalog.js';
import { createWorkflowRegistry } from '../../../workflows/registry.js';
import { createRuns } from '../../../workflows/runs.js';
import { importedScopeOf } from '../../areaList.js';
import { useAreasStore } from '../../stores/areas.js';
import { useDisplayStore } from '../../stores/display.js';
import { useRunsStore } from '../../stores/runs.js';
import { presentDrawMarks } from '../../../annotations/drawMarks.js';
import { drawMark, freehandStroke } from '../../../testSupport/drawnMarks.mjs';
import { reachPolygons } from '../../../data/reachArea.js';
import { reachTitle } from '../../reachText.js';
import { setLocale } from '../../../i18n/index.js';
import AreaPage from './AreaPage.vue';

const settle = async () => {
  for (let i = 0; i < 3; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    await nextTick();
  }
};
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

const SQUARE = {
  type: 'Polygon',
  coordinates: [
    [
      [4, 51],
      [4.1, 51],
      [4.1, 51.1],
      [4, 51.1],
      [4, 51],
    ],
  ],
};
const PORT = {
  id: 'import:i1:0',
  index: 0,
  kind: 'polygon',
  geometry: SQUARE,
  source: { importId: 'i1', name: 'ports.geojson' },
  properties: { name: 'Port' },
};
const FILE = {
  id: 'i1',
  name: 'ports.geojson',
  color: '#39d0ff',
  visible: true,
  count: 2,
  features: [
    PORT,
    { ...PORT, id: 'import:i1:1', index: 1, properties: { name: 'Dock' } },
  ],
};
const MARK = {
  id: 'anno-1',
  kind: 'area',
  title: 'Seam',
  name: 'Seam',
  color: 'amber',
  hidden: false,
  summary: { areaM2: 5000, centre: { lat: 0, lon: 180 } },
  labels: {},
  actions: [],
  geometry: null,
  crossesDateLine: true,
};

// A drawn shape away from the date line; its run place carries its outline.
const BOX = { ...MARK, id: 'anno-2', title: 'Box', name: 'Box', summary: { areaM2: 5000, centre: { lat: 51, lon: 4 } }, geometry: SQUARE, crossesDateLine: false };
const BOX_PLACE = {
  key: 'drawn:anno-2',
  label: 'Box',
  markId: 'anno-2',
  scope: {
    kind: 'aoi',
    geometry: 'polygon',
    positions: SQUARE.coordinates[0].slice(0, -1).map(([lon, lat]) => ({ lat, lon })),
    name: 'Box',
    markId: 'anno-2',
    outline: SQUARE,
  },
};

function mount(t, areaId, { scopes = () => [], marks = [MARK, BOX], connect = true, before = null, files = [FILE] } = {}) {
  document.body.replaceChildren();
  const registry = createWorkflowRegistry();
  const things = defineTool({
    name: 'find_things',
    title: 'Find things',
    description: 'Finds things.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: true },
    run: async () => ({ summary: 'Found 3 things', data: { evidence: [] } }),
  });
  registry.register({
    workflowId: 'things',
    tool: 'find_things',
    title: 'Things',
    group: 'detect',
    appliesTo: { scopes: ['aoi'], geometry: ['polygon'] },
  });
  registry.register({
    workflowId: 'along_a_line',
    tool: 'find_things',
    title: 'Along a line',
    group: 'detect',
    appliesTo: { scopes: ['aoi'], geometry: ['line'] },
  });
  const runs = createRuns({
    registry,
    catalog: composeCatalog({ tools: [things] }),
    artifacts: { set() {}, show: () => 0, hide() {}, shown: () => false, clear() {} },
  });
  const pinia = createPinia();
  const display = useDisplayStore(pinia);
  const calls = [];
  display.connect(
    new Proxy(
      {},
      {
        get:
          (_, name) =>
          (...args) =>
            calls.push([name, ...args]),
      },
    ),
  );
  display.publishDraw({ active: false, marks });
  display.publishGeoImport({ rows: [], hint: '', files });
  const store = useRunsStore(pinia);
  // The drawn shape across the date line has no run place.
  // A host without workflows (no catalog) connects no runs at all.
  if (connect) store.connect({ runs, registry, scopes });
  const areas = useAreasStore(pinia);
  before?.(areas);
  areas.openArea(areaId);
  const app = createApp({ render: () => h(AreaPage, { areaId }) });
  app
    .use(pinia)
    .mount(document.body.appendChild(document.createElement('div')));
  let mounted = true;
  const unmount = () => {
    if (mounted) app.unmount();
    mounted = false;
  };
  t.after(() => {
    store.connect(null);
    unmount();
  });
  return { store, areas, calls, unmount, display };
}

test("an imported feature's Run a workflow here opens Setup on it", async (t) => {
  const { store } = mount(t, 'import:i1:0');
  await settle();
  const opened = [];
  store.$onAction(({ name, args }) => {
    if (name === 'openSetup') opened.push(args);
  });
  const lead = $('[data-area-run-menu]');
  assert.equal(lead.getAttribute('aria-expanded'), 'false');
  assert.equal($$('[data-area-workflow]').length, 0, 'the menu opens on a press');
  lead.click();
  await settle();
  assert.equal(lead.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(
    $$('[data-area-workflow]').map((b) => b.dataset.areaWorkflow),
    ['things'],
    'only the workflows that run on a polygon',
  );
  $('[data-area-workflow="things"]').click();
  await settle();
  assert.equal(opened.length, 1);
  const [workflowId, { place }] = opened[0];
  assert.equal(workflowId, 'things');
  assert.equal(place.label, 'Port');
  assert.equal(place.scope.kind, 'aoi');
  assert.equal(place.scope.areaId, 'import:i1:0');
  assert.deepEqual(place.scope.outline, SQUARE);
  assert.match(place.detail, /km²$/);
  assert.equal($$('[data-area-workflow]').length, 0, 'a pick closes the menu');
});

test("a drawn area's Run a workflow here opens Setup on the shape", async (t) => {
  const { store } = mount(t, 'drawn:anno-2', { scopes: () => [BOX_PLACE] });
  await settle();
  const opened = [];
  store.$onAction(({ name, args }) => {
    if (name === 'openSetup') opened.push(args);
  });
  $('[data-area-run-menu]').click();
  await settle();
  $('[data-area-workflow="things"]').click();
  assert.deepEqual(opened, [['things', { markId: 'anno-2' }]]);
});

test('with no workflow to run, there is no Run a workflow here', async (t) => {
  mount(t, 'drawn:anno-2', { connect: false });
  await settle();
  assert.equal($('[data-area-run-menu]') === null, true);
});

test('Zoom and Copy are icons on Run a workflow here’s row, under Hide and Remove', async (t) => {
  mount(t, 'drawn:anno-2', { scopes: () => [BOX_PLACE] });
  await settle();
  const row = $('[data-area-run-row]');
  assert.ok(row, 'one row for Run a workflow here and the icons');
  assert.deepEqual(
    [...row.children].map((el) => (el.matches('[data-area-run-menu]') ? 'run' : el.dataset.areaAction)),
    ['run', 'zoom', 'copy'],
  );
  const zoom = $('[data-area-action="zoom"]');
  const copy = $('[data-area-action="copy"]');
  assert.equal(zoom.getAttribute('aria-label'), 'Fly to');
  assert.equal(copy.getAttribute('aria-label'), 'Copy as GeoJSON');
  for (const button of [zoom, copy]) {
    assert.ok(button.classList.contains(button.dataset.areaAction === 'hide' ? 'ui-toggle' : 'area-page__icon-button'), 'the name row’s icon look');
    assert.equal(button.textContent.trim(), button === zoom ? 'my_location' : 'content_copy', 'icon only');
  }
  assert.equal($('[data-area-actions]'), null, 'no row of its own');
  // Lined up under the name row's last two icons: same size, same gap, both at the end.
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../../styles/entity-card.css', import.meta.url), 'utf8');
  assert.match(css, /\.area-page__run-row \{[^}]*display: flex;[^}]*gap: 6px;/);
});

test('with no workflow to run, Zoom and Copy keep their place at the row’s end', async (t) => {
  mount(t, 'drawn:anno-2', { connect: false });
  await settle();
  assert.deepEqual(
    [...$('[data-area-run-row]').children].map((el) => el.dataset.areaAction),
    ['zoom', 'copy'],
  );
});

test("a drawn shape's name has its colour before it and Open on Inspect, Rename, visibility and Remove after it", async (t) => {
  const { calls } = mount(t, 'drawn:anno-2', { scopes: () => [BOX_PLACE] });
  await settle();
  const head = $('[data-area-title-row]');
  assert.ok(head, 'one row for the name');
  assert.ok(head.querySelector('[data-control="swatch"]'), 'the colour, before the name');
  assert.equal(head.querySelector('[data-area-title]').textContent, 'Box');
  const buttons = [...head.querySelectorAll('[data-area-action]')];
  assert.deepEqual(
    buttons.map((b) => [b.dataset.areaAction, b.getAttribute('aria-label'), b.textContent.trim()]),
    [
      ['inspect', 'Open on Inspect', 'info'],
      ['rename', 'Rename', 'edit'],
      ['hide', 'Show Box', 'ON'],
      ['remove', 'Remove', 'delete'],
    ],
    'icons and a named visibility toggle',
  );
  for (const button of buttons) assert.ok(button.classList.contains(button.dataset.areaAction === 'hide' ? 'ui-toggle' : 'area-page__icon-button'));
  $('[data-area-title-row] [data-area-action="hide"]').click();
  assert.deepEqual(calls.at(-1), ['toggleDrawMark', 'anno-2']);
  $('[data-area-title-row] [data-area-action="remove"]').click();
  assert.deepEqual(calls.at(-1), ['removeDrawMark', 'anno-2']);
});

test('Rename: the name becomes a field; Enter keeps the new name, Esc leaves it as it was', async (t) => {
  const { calls } = mount(t, 'drawn:anno-2', { scopes: () => [BOX_PLACE] });
  await settle();
  $('[data-area-action="rename"]').click();
  await settle();
  let field = $('[data-area-rename]');
  assert.ok(field, 'a field in place of the name');
  assert.equal(field.value, 'Box');
  assert.equal(document.activeElement, field);
  assert.equal(Boolean($('[data-area-title]')), false);
  field.value = 'Port';
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await settle();
  assert.deepEqual(calls.at(-1), ['renameDrawMark', 'anno-2', 'Port']);
  assert.equal(Boolean($('[data-area-rename]')), false, 'the name shows again');
  const before = calls.length;
  $('[data-area-action="rename"]').click();
  await settle();
  field = $('[data-area-rename]');
  field.value = 'Other';
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await settle();
  assert.equal(calls.length, before, 'nothing renamed');
  assert.equal($('[data-area-title]').textContent, 'Box');
});

test("a hidden drawn area's visibility toggle reads OFF, and it still copies", async (t) => {
  mount(t, 'drawn:anno-2', { marks: [MARK, { ...BOX, hidden: true }] });
  await settle();
  const hide = $('[data-area-action="hide"]');
  assert.equal(hide.getAttribute('aria-label'), 'Show Box');
  assert.equal(hide.textContent.trim(), 'OFF');
  assert.equal($('[data-area-action="copy"]').disabled, false);
  assert.equal($('[data-area-copy-note]') === null, true);
});

test("an imported feature's Hide hides its file, from the row; its name has no icons", async (t) => {
  const { calls } = mount(t, 'import:i1:0');
  await settle();
  assert.deepEqual(
    [...$('[data-area-run-row]').querySelectorAll('[data-area-action]')].map((b) => b.dataset.areaAction),
    ['zoom', 'hide', 'copy'],
  );
  assert.equal($$('[data-area-title-row] [data-area-action]').length, 0);
  $('[data-area-action="hide"]').click();
  assert.deepEqual(calls.at(-1), ['toggleGeoImport', 'i1']);
});

test("a drawn area's page has one name, one colour, one Hide and one Remove", async (t) => {
  mount(t, 'drawn:anno-2', { scopes: () => [BOX_PLACE] });
  await settle();
  assert.equal($$('[data-control="name"], [data-area-rename]').length, 0, 'no name field until Rename');
  assert.equal($$('[data-control="swatch"]').length, 1);
  assert.equal($$('[data-control="toggle"], [data-area-action="hide"]').length, 1, 'one Hide');
  assert.equal($$('[data-control="remove"], [data-area-action="remove"]').length, 1, 'one Remove');
  assert.equal(Boolean($('.drawn-shape-controls')), false, 'no empty block when the app adds no actions of its own');
  // The workflow list under the controls gave way to the lead menu.
  assert.equal($('.drawn-shape-workflows__run') === null, true);
});

test("a drawn area's line names it a polygon; its colour is beside the name", async (t) => {
  mount(t, 'drawn:anno-2');
  await settle();
  assert.match($('[data-area-subtitle]').textContent.trim(), /^Drawn · polygon · /);
  assert.equal(Boolean($('[data-area-subtitle] [data-area-color]')), false, 'no second colour dot');
});

test("a drawn area's line says how it was drawn: rectangle, freehand or polygon", async (t) => {
  for (const [drawnAs, word] of [
    ['rect', 'rectangle'],
    ['free', 'freehand'],
    ['area', 'polygon'],
  ]) {
    mount(t, 'drawn:anno-2', { marks: [MARK, { ...BOX, drawnAs }] });
    await settle();
    assert.match($('[data-area-subtitle]').textContent.trim(), new RegExp(`^Drawn · ${word} · `), drawnAs);
  }
});

test('the head names the file and where the feature stands in it', async (t) => {
  mount(t, 'import:i1:1');
  await settle();
  assert.equal($('[data-area-title]').textContent.trim(), 'Dock');
  assert.match(
    $('[data-area-subtitle]').textContent.trim(),
    /^ports\.geojson · feature 2 of 2 · polygon · \d/,
  );
});

test('Copy writes the GeoJSON Feature', async (t) => {
  mount(t, 'import:i1:0');
  await settle();
  const written = [];
  const clipboard = { writeText: async (text) => written.push(text) };
  Object.defineProperty(globalThis.navigator, 'clipboard', {
    value: clipboard,
    configurable: true,
  });
  t.after(() => delete globalThis.navigator.clipboard);
  $('[data-area-action="copy"]').click();
  await settle();
  assert.deepEqual(JSON.parse(written[0]), {
    type: 'Feature',
    properties: { name: 'Port' },
    geometry: SQUARE,
  });
  assert.equal($('[data-area-copied]').textContent.trim(), 'Copied');
});

test('Copy explains a date-line shape', async (t) => {
  mount(t, 'drawn:anno-1');
  await settle();
  const copy = $('[data-area-action="copy"]');
  assert.equal(copy.disabled, true);
  assert.equal(
    $('[data-area-copy-note]').textContent.trim(),
    'This shape crosses the date line',
  );
});

test("Runs here lists the area's runs and opens one", async (t) => {
  const { store } = mount(t, 'import:i1:0');
  const { run } = store.start({
    workflowId: 'things',
    scope: importedScopeOf(PORT),
  });
  store.start({
    workflowId: 'things',
    scope: importedScopeOf(FILE.features[1]),
  });
  await settle();
  assert.equal(
    $('[data-area-runs-head]').textContent.trim(),
    'Runs here · 1',
  );
  const rows = $$('[data-area-run]');
  assert.deepEqual(
    rows.map((r) => r.dataset.areaRun),
    [run.runId],
  );
  const opened = [];
  store.$onAction(({ name, args }) => {
    if (name === 'openRun') opened.push(args[0]);
  });
  rows[0].click();
  assert.deepEqual(opened, [run.runId]);
});

test('a run in Runs here is a framed card: its workflow icon, name, Live while live, its result, and an arrow', async (t) => {
  const { store } = mount(t, 'import:i1:0');
  const { run } = store.start({ workflowId: 'things', scope: importedScopeOf(PORT) });
  await settle();
  const card = $(`[data-area-run="${run.runId}"]`);
  assert.equal(card.classList.contains('area-page__run-card'), true);
  assert.equal(card.querySelector('.area-page__run-icon').textContent.trim(), 'play_circle', 'a workflow without an icon of its own');
  assert.match(card.querySelector('.area-page__run-name').textContent, /Things/);
  assert.equal(card.querySelector('.area-page__run-result').textContent.trim().length > 0, true);
  assert.equal(card.querySelector('.area-page__run-arrow').textContent.trim(), 'chevron_right');
  assert.equal(Boolean(card.querySelector('[data-area-run-live]')), false, 'not live');
  store.runs = store.runs.map((entry) => (entry.runId === run.runId ? { ...entry, liveOn: true } : entry));
  await settle();
  assert.equal($(`[data-area-run="${run.runId}"] [data-area-run-live]`).textContent.trim(), 'Live');
});

test("Back returns to the list, and 'Fly to' flies to the feature, in the Context card's words", async (t) => {
  const { areas, calls } = mount(t, 'import:i1:0');
  await settle();
  const fly = $('[data-area-action="zoom"]');
  assert.equal(fly.getAttribute('aria-label'), 'Fly to');
  $('[data-area-action="zoom"]').click();
  assert.deepEqual(calls.at(-1), ['flyToGeoImportFeature', 'i1', 0]);
  $('[data-area-back]').click();
  assert.equal(areas.openId, null);
  assert.equal(areas.shown, true);
});

test("'All areas' is a plain link in capitals, as Runs' 'All runs', with the kit's chevron", async (t) => {
  mount(t, 'import:i1:0');
  await settle();
  const back = $('[data-area-back]');
  assert.equal(back.classList.contains('context-list-card__back'), false, 'no outlined button');
  assert.equal(back.classList.contains('area-page__back'), true);
  assert.equal(back.querySelector('.material-symbols-outlined')?.textContent.trim(), 'chevron_left');
  assert.equal(back.textContent.includes('‹'), false);
  assert.match(back.textContent, /All areas/);
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../../styles/entity-card.css', import.meta.url), 'utf8');
  const rule = css.match(/(^|\n):is\(\.run-detail__back, \.area-page__back\) \{[^}]*\}/)?.[0] ?? '';
  assert.match(rule, /border: 0;/);
  assert.match(rule, /background: none;/);
  assert.match(rule, /text-transform: uppercase;/);
});

test("an area's page counts what each layer has inside it now, in place of a button to Inspect", async (t) => {
  mount(t, 'drawn:anno-2');
  const cards = useEntityCardStore(getActivePinia());
  const asked = [];
  cards.countInside = (geometry) => {
    asked.push(geometry);
    return {
      on: 4,
      rows: [
        { layerId: 'vessels', name: 'Vessels', count: 14 },
        { layerId: 'cameras', name: 'Cameras', count: 2 },
      ],
    };
  };
  await settle();
  assert.equal(Boolean($('[data-area-action="inside"]')), false, 'no button to Inspect');
  assert.deepEqual(asked.at(-1), SQUARE, 'counted inside its own outline');
  assert.match($('[data-area-inside] [data-area-inside-head]').textContent, /What.s inside now/);
  assert.equal($('[data-area-inside] [data-area-inside-on]').textContent.trim(), '4 layers on');
  const rows = $$('[data-area-inside-layer]').map((row) => [
    row.dataset.areaInsideLayer,
    row.querySelector('.area-inside__name').textContent.trim(),
    row.querySelector('.area-inside__count').textContent.trim(),
    row.querySelector('.area-inside__fill').style.width,
  ]);
  assert.deepEqual(rows, [
    ['vessels', 'Vessels', '14', '100%'],
    ['cameras', 'Cameras', '2', `${(2 / 14) * 100}%`],
  ]);
});

test('a layer that holds only some of what is inside says so, in its row and its bars', async (t) => {
  mount(t, 'drawn:anno-2');
  const cards = useEntityCardStore(getActivePinia());
  cards.countInside = () => ({
    on: 2,
    rows: [
      { layerId: 'vessels', name: 'Vessels', count: 23, partial: true },
      { layerId: 'cameras', name: 'Cameras', count: 2 },
    ],
  });
  cards.detailInside = () => ({
    fields: [{ key: 'kind', title: 'Kind' }],
    field: 'kind',
    buckets: [{ key: 'cargo', label: 'Cargo', count: 20 }],
    bucket: 'cargo',
    items: [],
    records: [],
  });
  await settle();
  const counts = () => $$('.area-inside__count').map((node) => node.textContent.trim());
  assert.deepEqual(counts(), ['23+', '2']);
  $('[data-area-inside-layer="vessels"] [data-area-inside-open]').click();
  await settle();
  assert.deepEqual(counts(), ['23+', '20+', '2']);
});

test("a layer row opens in place: a switch, bars, then the picked bar's items, five at a time", async (t) => {
  mount(t, 'drawn:anno-2');
  const pinia = getActivePinia();
  const cards = useEntityCardStore(pinia);
  const asked = [];
  const items = Array.from({ length: 7 }, (_, index) => ({
    key: `flights:f${index}`,
    title: `F${index}`,
    detail: index ? '' : 'Emirates',
    value: `${index * 100} m`,
    trend: index ? null : 'down',
    trendLabel: index ? '' : 'Descending',
    identity: { layerId: 'flights', id: `f${index}` },
    record: { id: `f${index}` },
    pin: 0,
  }));
  cards.countInside = () => ({ on: 1, rows: [{ layerId: 'flights', name: 'Live Flights', count: 9 }] });
  const given = { fields: [] };
  useAreasStore(pinia).setLayerDetail((layerId) => (layerId === 'flights' ? given : null));
  cards.detailInside = (layerId, geometry, pick, detail) => {
    asked.push([layerId, pick]);
    assert.equal(detail, given, "the application's detail for the layer");
    const bucket = pick.bucket === 'low' ? 'low' : null;
    return {
      fields: [
        { key: 'class', title: 'Class' },
        { key: 'country', title: 'Country' },
        { key: 'height', title: 'Height' },
      ],
      field: pick.field ?? 'height',
      buckets: [
        { key: 'low', label: 'Under 3 km', count: 7 },
        { key: 'high', label: 'Over 9 km', count: 2 },
      ],
      bucket,
      items: bucket ? items : [],
    };
  };
  const selected = [];
  const tabs = [];
  cards.openInside = (identity, record, pin) => selected.push([identity.id, record?.id, pin]) > 0;
  usePinnedStore(pinia).show = (tab) => tabs.push(tab);
  await settle();
  const toggle = $('[data-area-inside-layer="flights"] [data-area-inside-open]');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal($('[data-area-inside-detail]'), null, 'closed at first');
  toggle.click();
  await settle();
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(
    $$('[data-area-inside-field]').map((option) => option.textContent.trim()),
    ['Class', 'Country', 'Height'],
  );
  assert.deepEqual(
    $$('[data-area-inside-bucket]').map((bar) => [
      bar.querySelector('.area-inside__name').textContent.trim(),
      bar.querySelector('.area-inside__count').textContent.trim(),
    ]),
    [
      ['Under 3 km', '7'],
      ['Over 9 km', '2'],
    ],
  );
  assert.equal($('[data-area-inside-item]'), null, 'no list before a bar is picked');
  $('[data-area-inside-bucket="low"]').click();
  await settle();
  assert.deepEqual(asked.at(-1), ['flights', { field: 'height', bucket: 'low' }]);
  assert.equal($('[data-area-inside-bucket="low"]').getAttribute('aria-pressed'), 'true');
  assert.equal($('[data-area-inside-list-head]').textContent.trim(), 'Under 3 km · 7');
  assert.equal($$('[data-area-inside-item]').length, 5);
  const first = $('[data-area-inside-item="flights:f0"]');
  assert.match(first.textContent, /F0\s*Emirates\s*0 m\s*↓/);
  assert.equal(first.querySelector('.area-inside__trend').getAttribute('aria-label'), 'Descending');
  assert.equal($('[data-area-inside-item="flights:f1"] .area-inside__trend'), null, 'no arrow without a trend');
  assert.equal($('[data-area-inside-more]').textContent.trim(), 'Show 2 more');
  $('[data-area-inside-more]').click();
  await settle();
  assert.equal($$('[data-area-inside-item]').length, 7);
  assert.equal($('[data-area-inside-more]'), null);
  first.click();
  assert.deepEqual(selected, [['f0', 'f0', 0]], 'opened through the layer-aware open, at the pin inside');
  assert.deepEqual(tabs, ['inspect']);
  $$('[data-area-inside-field]')[2].click();
  await settle();
  assert.deepEqual(asked.at(-1), ['flights', { field: 'height', bucket: 'low' }], 'the way already picked keeps its bar');
  assert.equal($$('[data-area-inside-item]').length, 7, 'and its pages');
  $$('[data-area-inside-field]')[1].click();
  await settle();
  assert.deepEqual(asked.at(-1), ['flights', { field: 'country', bucket: null }], 'a new way drops the picked bar');
  toggle.click();
  await settle();
  assert.equal($('[data-area-inside-detail]'), null, 'closes again');
});

test("an application's action sits at the head of the listed items and gets them all", async (t) => {
  mount(t, 'drawn:anno-2');
  const pinia = getActivePinia();
  const cards = useEntityCardStore(pinia);
  const items = Array.from({ length: 7 }, (_, index) => ({
    key: `flights:f${index}`,
    title: `F${index}`,
    detail: '',
    value: '',
    trend: null,
    identity: { layerId: 'flights', id: `f${index}` },
    record: { id: `f${index}` },
  }));
  const ran = [];
  const given = { fields: [], action: { label: 'Export', icon: 'upload', run: (listed) => ran.push(listed) } };
  useAreasStore(pinia).setLayerDetail(() => given);
  cards.countInside = () => ({ on: 1, rows: [{ layerId: 'flights', name: 'Live Flights', count: 7 }] });
  cards.detailInside = (layerId, geometry, pick) => ({
    fields: [{ key: 'height', title: 'Height' }],
    field: 'height',
    buckets: [{ key: 'low', label: 'Under 3 km', count: 7 }],
    bucket: pick.bucket ?? null,
    items: pick.bucket ? items : [],
  });
  await settle();
  $('[data-area-inside-open]').click();
  await settle();
  assert.equal($('[data-area-inside-action]'), null, 'nothing listed yet');
  $('[data-area-inside-bucket="low"]').click();
  await settle();
  const button = $('[data-area-inside-action]');
  assert.match(button.textContent, /Export$/);
  assert.equal(button.querySelector('.ui-icon').textContent.trim(), 'upload');
  assert.equal($$('[data-area-inside-item]').length, 5);
  button.click();
  assert.equal(ran.length, 1);
  const [{ items: listed, geometry, ...rest }] = ran;
  assert.deepEqual(listed.map((item) => item.identity.id), items.map((item) => item.identity.id), 'also those behind Show more');
  assert.deepEqual(geometry, SQUARE);
  assert.deepEqual(rest, {
    layerId: 'flights',
    layerName: 'Live Flights',
    area: { id: 'drawn:anno-2', source: 'drawn', title: 'Box' },
    field: { key: 'height', title: 'Height' },
    bucket: { key: 'low', label: 'Under 3 km', count: 7 },
  });
  // A throw stays with the application: the page goes on.
  t.mock.method(console, 'warn', () => {});
  given.action.run = () => {
    throw new Error('no');
  };
  button.click();
  assert.equal(console.warn.mock.callCount(), 1);
});

test("an application's own component draws an opened layer row, with the records inside", async (t) => {
  mount(t, 'drawn:anno-2');
  const pinia = getActivePinia();
  const cards = useEntityCardStore(pinia);
  const seen = [];
  const Own = defineComponent({
    props: { records: Array, geometry: Object, area: Object, layerId: String },
    setup(props) {
      seen.push([props.layerId, props.records.length, props.geometry, props.area?.id, props.area?.title]);
      return () => h('p', { 'data-own-detail': '' }, `${props.records.length} reports`);
    },
  });
  useAreasStore(pinia).setLayerDetail(() => ({ component: Own }));
  cards.countInside = () => ({ on: 1, rows: [{ layerId: 'news', name: 'News', count: 2 }] });
  cards.detailInside = () => ({ fields: [], field: null, buckets: [], bucket: null, items: [], records: [{}, {}], total: 2 });
  await settle();
  $('[data-area-inside-open]').click();
  await settle();
  assert.equal($('[data-own-detail]').textContent, '2 reports');
  assert.deepEqual(seen.at(-1), ['news', 2, SQUARE, 'drawn:anno-2', 'Box']);
  assert.equal($('[data-area-inside-bucket]'), null, 'no bars of its own');
});

test('with no application detail, an opened row lists the items, with no switch', async (t) => {
  mount(t, 'drawn:anno-2');
  const cards = useEntityCardStore(getActivePinia());
  cards.countInside = () => ({ on: 1, rows: [{ layerId: 'cameras', name: 'Cameras', count: 1 }] });
  cards.detailInside = (layerId, geometry, pick, detail) => {
    assert.equal(detail, null);
    return {
      fields: [],
      field: null,
      buckets: [],
      bucket: null,
      items: [{ key: 'cameras:c', title: 'Bridge', detail: '', value: '', trend: null, trendLabel: '', dot: '', identity: { layerId: 'cameras', id: 'c' } }],
      records: [{}],
      total: 1,
    };
  };
  await settle();
  $('[data-area-inside-open]').click();
  await settle();
  assert.equal($('[data-area-inside-field]'), null);
  assert.equal($('[data-area-inside-list-head]'), null);
  assert.equal($('[data-area-inside-item="cameras:c"] .area-inside__thing-title').textContent.trim(), 'Bridge');
});

test("What's inside now says why it lists nothing: no layers on, or nothing inside", async (t) => {
  mount(t, 'import:i1:0');
  const cards = useEntityCardStore(getActivePinia());
  let answer = { on: 0, rows: [] };
  cards.countInside = () => {
    void cards.layerRevision;
    return answer;
  };
  await settle();
  assert.equal(Boolean($('[data-area-inside-on]')), false);
  assert.equal($('[data-area-inside-note]').textContent.trim(), 'Turn on a layer to count what is inside');
  answer = { on: 2, rows: [] };
  cards.layerRevision += 1;
  await settle();
  assert.equal($('[data-area-inside-note]').textContent.trim(), 'Nothing from the layers on is inside');
});

test("a line or a point has no What's inside now", async (t) => {
  const LINE = { ...BOX, id: 'anno-3', kind: 'line', geometry: { type: 'LineString', coordinates: [[4, 51], [4.1, 51]] } };
  mount(t, 'drawn:anno-3', { marks: [MARK, BOX, LINE] });
  useEntityCardStore(getActivePinia()).countInside = () => ({ on: 1, rows: [] });
  await settle();
  assert.equal(Boolean($('[data-area-inside]')), false);
});

test('an imported area is highlighted while its page shows', async (t) => {
  const { calls, unmount } = mount(t, 'import:i1:0');
  await settle();
  const highlights = () =>
    calls.filter(([name]) => name === 'highlightGeoImportFeature');
  assert.deepEqual(highlights(), [['highlightGeoImportFeature', 'i1', 0]]);
  unmount();
  assert.deepEqual(highlights().at(-1), ['highlightGeoImportFeature', null]);
});

test('Copy gives a drawn shape as a GeoJSON Feature, with no run places at all', async (t) => {
  // A host without workflows: no run places, and still a copy.
  mount(t, 'drawn:anno-2', { connect: false });
  await settle();
  const written = [];
  Object.defineProperty(globalThis.navigator, 'clipboard', {
    value: { writeText: async (text) => written.push(text) },
    configurable: true,
  });
  t.after(() => delete globalThis.navigator.clipboard);
  const copy = $('[data-area-action="copy"]');
  assert.equal(copy.disabled, false, 'a drawn shape copies');
  assert.equal($('[data-area-copy-note]'), null, 'and no note says it crosses the date line');
  copy.click();
  await settle();
  assert.deepEqual(JSON.parse(written[0]), {
    type: 'Feature',
    properties: { name: 'Box' },
    geometry: SQUARE,
  });
});

// Each kind of shape drawn in Colorado (lon -105) as the browser draws it;
// a host with no run places at all.
const COLORADO = [-105, 39.7];
const WEST = {
  pin: ['pin', [COLORADO]],
  line: ['line', [COLORADO, [-104.9, 39.75], [-104.8, 39.68]]],
  rectangle: ['rect', [COLORADO, [-104.9, 39.78]]],
  polygon: ['area', [COLORADO, [-104.9, 39.7], [-104.88, 39.79], [-105.02, 39.77]]],
  freehand: ['free', freehandStroke(COLORADO)],
};
for (const [kind, [shape, points]] of Object.entries(WEST))
  test(`a ${kind} drawn west of Greenwich copies, with no date-line note`, async (t) => {
    const [row] = presentDrawMarks([await drawMark(shape, points)]);
    mount(t, `drawn:${row.id}`, { marks: [row], connect: false });
    await settle();
    assert.equal($('[data-area-action="copy"]').disabled, false);
    assert.equal($('[data-area-copy-note]'), null);
  });

test('a run update while renaming keeps the typed name', async (t) => {
  const { store } = mount(t, 'drawn:anno-2', { scopes: () => [BOX_PLACE] });
  await settle();
  $('[data-area-action="rename"]').click();
  await settle();
  const field = $('[data-area-rename]');
  assert.ok(document.activeElement === field);
  field.value = 'North yard';
  field.dispatchEvent(new Event('input', { bubbles: true }));
  // A run on this area starts (its card appears) while the field has focus.
  store.start({ workflowId: 'things', scope: BOX_PLACE.scope });
  await settle();
  assert.ok($('[data-area-run]'), 'the run card rendered');
  assert.ok($('[data-area-rename]') === field, 'same field');
  assert.equal(field.value, 'North yard', 'typed text kept');
});

test('leaving the name field for another control keeps focus there; Enter and Esc return it to Rename', async (t) => {
  const { calls } = mount(t, 'drawn:anno-2', { scopes: () => [BOX_PLACE] });
  await settle();
  const rename = () => $('[data-area-action="rename"]');
  rename().click();
  await settle();
  let field = $('[data-area-rename]');
  field.value = 'North yard';
  field.dispatchEvent(new Event('input', { bubbles: true }));
  const zoom = $('[data-area-action="zoom"]');
  zoom.focus();
  field.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: zoom }));
  await settle();
  assert.deepEqual(calls.at(-1), ['renameDrawMark', 'anno-2', 'North yard'], 'leaving keeps the name');
  assert.ok(document.activeElement === zoom, 'focus stays where it went');
  rename().click();
  await settle();
  field = $('[data-area-rename]');
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await settle();
  assert.ok(document.activeElement === rename(), 'Enter returns to Rename');
  rename().click();
  await settle();
  field = $('[data-area-rename]');
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await settle();
  assert.ok(document.activeElement === rename(), 'Esc returns to Rename');
});

test("a drawn area's Open on Inspect selects its place card and shows Inspect", async (t) => {
  mount(t, 'drawn:anno-2');
  await settle();
  const pinia = getActivePinia();
  const selected = [];
  const tabs = [];
  // Doubles: a real card would start the place's lookups.
  useEntityCardStore(pinia).select = (identity, options) => selected.push([identity.id, options?.explicit]) > 0;
  usePinnedStore(pinia).show = (tab) => tabs.push(tab);
  const open = $('[data-area-title-row] [data-area-action="inspect"]');
  assert.equal(open.getAttribute('aria-label'), 'Open on Inspect');
  open.click();
  assert.deepEqual(selected, [['drawn:anno-2', true]]);
  assert.deepEqual(tabs, ['inspect']);
});

test('an imported area has no Open on Inspect', async (t) => {
  mount(t, 'import:i1:0');
  await settle();
  assert.equal($('[data-area-action="inspect"]'), null);
});

test("What's inside now reads again every few seconds while its page shows", async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { unmount } = mount(t, 'import:i1:0');
  const cards = useEntityCardStore(getActivePinia());
  let count = 1;
  let reads = 0;
  cards.countInside = () => {
    reads += 1;
    return { on: 1, rows: [{ layerId: 'local-adsb', name: 'Local ADS-B', count }], waiting: [] };
  };
  await settle();
  assert.equal($('.area-inside__count').textContent.trim(), '1');
  count = 2;
  t.mock.timers.tick(5000);
  await settle();
  assert.equal($('.area-inside__count').textContent.trim(), '2', 'an aircraft that crossed in is counted');
  unmount();
  const after = reads;
  t.mock.timers.tick(15000);
  await settle();
  assert.equal(reads, after, 'no reads once the page is gone');
});

test("What's inside now says a layer is still loading or unavailable, not that nothing is inside", async (t) => {
  mount(t, 'import:i1:0');
  const cards = useEntityCardStore(getActivePinia());
  let answer = {
    on: 3,
    rows: [{ layerId: 'vessels', name: 'Vessels', count: 4 }],
    waiting: [
      { layerId: 'flights', name: 'Flights', state: 'loading' },
      { layerId: 'quakes', name: 'Earthquakes', state: 'unavailable' },
    ],
  };
  cards.countInside = () => {
    void cards.layerRevision;
    return answer;
  };
  await settle();
  const rows = $$('[data-area-inside-layer]').map((row) => [
    row.dataset.areaInsideLayer,
    row.querySelector('.area-inside__name').textContent.trim(),
    row.querySelector('.area-inside__count').textContent.trim(),
  ]);
  assert.deepEqual(rows, [
    ['vessels', 'Vessels', '4'],
    ['flights', 'Flights', 'Loading'],
    ['quakes', 'Earthquakes', 'Unavailable'],
  ]);
  assert.equal($('[data-area-inside-note]'), null, 'no note that nothing is inside');
  answer = { on: 1, rows: [], waiting: [{ layerId: 'flights', name: 'Flights', state: 'loading' }] };
  cards.layerRevision += 1;
  await settle();
  assert.equal($('[data-area-inside-note]'), null);
  assert.equal($('[data-area-inside-layer="flights"] .area-inside__count').textContent.trim(), 'Loading');
});

test("a host's section sits after Run a workflow here, with the area, until the page goes", async (t) => {
  const calls = [];
  // The host's section is set before the page mounts, as the application does.
  const section = (context) => {
    calls.push(context);
    context.element.textContent = 'Watch this area';
  };
  const { unmount } = mount(t, 'drawn:anno-2', {
    scopes: () => [BOX_PLACE],
    before: (store) => store.setPageSection(section),
  });
  await settle();
  const host = $('[data-area-page-section]');
  assert.ok(host, 'the host element is drawn');
  assert.equal(host.textContent, 'Watch this area');
  assert.equal(calls.length, 1);
  const [{ element, area, signal }] = calls;
  assert.ok(element.parentElement === host, 'it draws into its own element inside the host');
  assert.deepEqual(area, {
    id: 'drawn:anno-2',
    source: 'drawn',
    title: 'Box',
    geometry: SQUARE,
  });
  assert.equal(signal.aborted, false);
  const inside = $('[data-area-inside]');
  assert.ok(
    host.compareDocumentPosition(inside) & Node.DOCUMENT_POSITION_FOLLOWING,
    "it comes before What's inside now",
  );
  const runRow = $('.area-page__run-row');
  assert.ok(
    runRow.compareDocumentPosition(host) & Node.DOCUMENT_POSITION_FOLLOWING,
    'it comes after Run a workflow here',
  );
  unmount();
  assert.equal(signal.aborted, true, 'the page going stops the section');
});

test('without a host section the page has no place for one', async (t) => {
  mount(t, 'drawn:anno-2', { scopes: () => [BOX_PLACE] });
  await settle();
  assert.equal($('[data-area-page-section]'), null);
});

// A country from a Shapefile: twenty fields of its own, numbers among them.
const TANZANIA_FIELDS = [
  ['NAME', 'Tanzania'],
  ['FORMAL_EN', 'United Republic of Tanzania'],
  ['TYPE', 'Sovereign country'],
  ['CONTINENT', 'Africa'],
  ['SUBREGION', 'Eastern Africa'],
  ['POP_EST', 58005463],
  ['POP_YEAR', 2019],
  ['GDP_MD', 63177],
  ['ECONOMY', '7. Least developed region'],
  ['INCOME_GRP', '5. Low income'],
  ['ISO_A3', 'TZA'],
  ['WIKIDATAID', 'Q924'],
  ['LABEL_X', 34.959183],
  ...Array.from({ length: 7 }, (_, i) => [`EXTRA_${i}`, `x${i}`]),
];
const COUNTRIES_SOURCE = { importId: 'c1', name: 'ne_110m_admin_0_countries.zip' };
const countries = (lines = []) => ({
  id: 'c1',
  name: 'ne_110m_admin_0_countries.zip',
  color: '#39d0ff',
  visible: true,
  count: 2,
  lines,
  features: [
    {
      ...PORT,
      id: 'import:c1:0',
      source: COUNTRIES_SOURCE,
      properties: { name: 'Fiji' },
      fields: [
        ['NAME', 'Fiji'],
        ['ONLY_FIJI', 'yes'],
      ],
    },
    {
      ...PORT,
      id: 'import:c1:1',
      index: 1,
      source: COUNTRIES_SOURCE,
      properties: { name: 'Tanzania' },
      fields: TANZANIA_FIELDS,
    },
  ],
});
const follows = (a, b) =>
  Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

test('an imported area without fields of its own shows no file details and no lines', async (t) => {
  mount(t, 'import:i1:0');
  await settle();
  assert.equal($('[data-area-fields]'), null);
  assert.equal($('[data-area-lines]'), null);
  assert.equal($('[data-area-lines-choose]'), null);
});

test("the file's own fields fold at the foot of the area's block: the first 12, then all", async (t) => {
  mount(t, 'import:c1:1', { files: [countries()] });
  await settle();
  const section = $('[data-area-fields]');
  const toggle = $('[data-area-fields-toggle]');
  assert.equal(
    toggle.querySelector('.drawn-shape-workflows__head').textContent,
    'Details from the file · 20',
  );
  assert.equal(toggle.getAttribute('aria-expanded'), 'false', 'closed at first');
  assert.equal($$('[data-area-field]').length, 0);
  assert.ok(follows($('.area-page__lead'), section), 'under Run a workflow here');
  assert.ok(follows(section, $('[data-area-inside]')), "above What's inside now");
  toggle.click();
  await settle();
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  const rows = () =>
    $$('[data-area-field]').map((row) => [
      row.querySelector('dt').textContent,
      row.querySelector('dd').textContent,
    ]);
  assert.equal(rows().length, 12);
  assert.deepEqual(rows()[0], ['NAME', 'Tanzania']);
  assert.deepEqual(rows()[5], ['POP_EST', '58,005,463'], 'numbers in local numerals');
  assert.deepEqual(rows()[6], ['POP_YEAR', '2019'], 'a year is not grouped');
  const all = $('[data-area-fields-all]');
  assert.equal(all.textContent.replace('chevron_right', '').trim(), 'Show all 20');
  all.click();
  await settle();
  assert.equal(rows().length, 20);
  assert.deepEqual(rows()[12], ['LABEL_X', '34.959183'], 'decimals kept');
  assert.equal($('[data-area-fields-all]'), null);
});

test("a file over the field budget says how many of the area's fields it kept", async (t) => {
  const all = Array.from({ length: 168 }, (_, i) => [`F${i}`, `v${i}`]);
  const file = countries();
  file.features[1] = { ...file.features[1], fields: all.slice(0, 50), fieldCount: 168 };
  mount(t, 'import:c1:1', { files: [file] });
  await settle();
  const toggle = $('[data-area-fields-toggle]');
  assert.equal(
    toggle.querySelector('.drawn-shape-workflows__head').textContent,
    'Details from the file · first 50 of 168',
  );
  toggle.click();
  await settle();
  assert.equal(
    $('[data-area-fields-all]').textContent.replace('chevron_right', '').trim(),
    'Show all 50',
    'all the kept ones',
  );
});

test('the lines chosen for its file show under the title, value by value', async (t) => {
  mount(t, 'import:c1:1', {
    files: [countries(['CONTINENT', 'POP_EST', 'NOT_HERE'])],
  });
  await settle();
  const lines = $$('[data-area-line]').map((line) => {
    const name = line.querySelector('[data-area-line-name]').textContent;
    return [name, line.textContent.replace(name, '').trim()];
  });
  assert.deepEqual(lines, [
    ['CONTINENT', 'Africa'],
    ['POP_EST', '58,005,463'],
  ]);
  const block = $('[data-area-lines]');
  assert.ok(follows($('[data-area-subtitle]'), block), 'under the title');
  assert.ok(follows(block, $('.area-page__lead')), 'above Run a workflow here');
  assert.match(
    $('[data-area-lines-choose]').textContent,
    /Choose lines for this file/,
  );
});

test('Choose lines for this file picks up to three of the file’s fields', async (t) => {
  const { calls, display } = mount(t, 'import:c1:1', {
    files: [countries(['CONTINENT', 'INCOME_GRP'])],
  });
  await settle();
  assert.equal($('[data-lines-picker]'), null);
  const choose = $('[data-area-lines-choose]');
  choose.click();
  await settle();
  assert.equal(choose.getAttribute('aria-expanded'), 'true');
  const boxes = () => $$('[data-line-field]');
  // Every field any of the file's areas has, in the order first seen.
  assert.deepEqual(
    boxes()
      .slice(0, 3)
      .map((box) => box.dataset.lineField),
    ['NAME', 'ONLY_FIJI', 'FORMAL_EN'],
  );
  assert.equal(boxes().length, 21);
  assert.deepEqual(
    boxes()
      .filter((box) => box.checked)
      .map((box) => box.dataset.lineField),
    ['CONTINENT', 'INCOME_GRP'],
  );
  const pick = (name) => {
    const box = $(`[data-line-field="${name}"]`);
    box.checked = !box.checked;
    box.dispatchEvent(new Event('change', { bubbles: true }));
  };
  pick('POP_EST');
  assert.deepEqual(calls.at(-1), [
    'setGeoImportLines',
    'c1',
    ['CONTINENT', 'INCOME_GRP', 'POP_EST'],
  ]);
  pick('CONTINENT');
  assert.deepEqual(calls.at(-1), ['setGeoImportLines', 'c1', ['INCOME_GRP']]);
  display.publishGeoImport({
    rows: [],
    hint: '',
    files: [countries(['CONTINENT', 'INCOME_GRP', 'POP_EST'])],
  });
  await settle();
  assert.ok($('[data-lines-picker]'), 'it stays open while ticking');
  const chosen = ['CONTINENT', 'INCOME_GRP', 'POP_EST'];
  assert.deepEqual(
    boxes()
      .filter((box) => !box.disabled)
      .map((box) => box.dataset.lineField)
      .sort(),
    chosen.sort(),
    'three are the most: only the chosen ones can still change',
  );
  $('[data-lines-picker-done]').click();
  await settle();
  assert.equal($('[data-lines-picker]'), null);
  choose.click();
  await settle();
  $('[data-lines-picker]').dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  );
  await settle();
  assert.equal($('[data-lines-picker]'), null, 'Escape closes it');
});

for (const locale of ['ar', 'he', 'en'])
  test(`an area's name keeps its own order in ${locale}`, async (t) => {
    t.after(() => setLocale('en'));
    setLocale(locale);
    const name = '30 St Mary Axe';
    mount(t, 'drawn:anno-2', { marks: [{ ...BOX, title: name, name }] });
    await settle();
    assert.equal($('[data-area-title]').textContent, locale === 'en' ? name : `\u2068${name}\u2069`);
    $('[data-area-action="rename"]').click();
    await settle();
    assert.equal($('[data-area-rename]').value, name, 'the name to edit stays plain');
  });

for (const locale of ['ar', 'he', 'en'])
  test(`the line under an area's name keeps the file's name and the size in order in ${locale}`, async (t) => {
    t.after(() => setLocale('en'));
    setLocale(locale);
    const pieces = () => $('[data-area-subtitle]').textContent.trim().split(' · ');
    const whole = (text) => (locale === 'en' ? text : `\u2068${text}\u2069`);
    mount(t, 'drawn:anno-2');
    await settle();
    assert.equal(pieces().at(-1), whole('5000 m²'));
    mount(t, 'import:i1:1', { files: [{ ...FILE, name: '30 zones.geojson' }] });
    await settle();
    assert.equal(pieces()[0], whole('30 zones.geojson'));
    assert.match(pieces().at(-1), locale === 'en' ? /^\d/ : /^\u2068\d.+\u2069$/);
  });

test("a flight-time area's page says its time and aircraft, and offers a switch only when it was assumed", async (t) => {
  const reach = { place: 'Arusha', lat: -3.37, lon: 36.69, minutes: 60, by: 'jetliner', roundTrip: false, assumed: true };
  const row = (of) =>
    presentDrawMarks([
      { id: 'anno-9', type: 'area', manual: true, synthesized: true, color: 'amber', anchor: { lat: of.lat, lon: of.lon }, origin: 'area', name: reachTitle(of), reach: of, polygons: reachPolygons(of), ring: reachPolygons(of)[0][0] },
    ])[0];
  const { calls, display } = mount(t, 'drawn:anno-9', { marks: [row(reach)] });
  await settle();
  assert.equal($('[data-area-title]').textContent.trim(), 'Arusha');
  assert.equal($('[data-area-reach-time]').textContent, '1 h');
  assert.match($('[data-area-reach-aircraft]').textContent, /^Jetliner · 850\skm\/h · assumed$/);
  assert.match($('[data-area-reach-note]').textContent, /^Estimate: no wind/);
  assert.match(document.body.textContent, /850\skm around/);
  assert.equal($$('[data-area-reach-by]').length, 3);
  $('[data-area-reach-by="helicopter"]').click();
  await settle();
  assert.deepEqual(calls.filter(([name]) => name === 'setDrawMarkReach'), [['setDrawMarkReach', 'anno-9', 'helicopter']]);
  display.publishDraw({ active: false, marks: [row({ ...reach, by: 'helicopter' })] });
  await settle();
  assert.equal($('[data-area-reach-aircraft]').textContent, 'Helicopter · 240\u00a0km/h', 'one picked on the switch is no guess');
  assert.equal($$('[data-area-reach-by]').length, 3, 'and can be switched again');
  display.publishDraw({ active: false, marks: [row({ ...reach, assumed: false })] });
  await settle();
  assert.equal($$('[data-area-reach-by]').length, 0, 'a named aircraft is not questioned');
  assert.equal($('[data-area-reach-aircraft]').textContent, 'Jetliner · 850\u00a0km/h');
});

for (const locale of ['ar', 'he', 'en'])
  test(`a flight-time area's page is headed by the whole name when it is not the automatic one in ${locale}`, async (t) => {
    t.after(() => setLocale('en'));
    const place = '37.78, -122.44';
    const reach = { place, lat: 37.78, lon: -122.44, minutes: 90, by: 'jetliner', roundTrip: true, assumed: true };
    setLocale(locale === 'he' ? 'ar' : 'he');
    const older = reachTitle(reach);
    setLocale(locale);
    const name = reachTitle(reach);
    const page = (name) => ({
      marks: presentDrawMarks([{ id: 'anno-9', type: 'area', manual: true, color: 'amber', name, reach, polygons: reachPolygons(reach) }]),
    });
    const whole = (text) => (locale === 'en' ? text : `\u2068${text}\u2069`);
    const { display } = mount(t, 'drawn:anno-9', page(name));
    await settle();
    assert.equal($('[data-area-title]').textContent, whole(place));
    // Words the person added, a name the engine cut, one made in another language.
    for (const kept of [`${name} (West)`, name.slice(0, -5), older]) {
      display.publishDraw({ active: false, ...page(kept) });
      await settle();
      assert.equal($('[data-area-title]').textContent, whole(kept.replace(place, whole(place))));
    }
  });

test("a short flight's radius is in the page's language, to a tenth of a kilometre", async (t) => {
  t.after(() => setLocale('en'));
  setLocale('ru');
  const reach = { place: 'Arusha', lat: -3.37, lon: 36.69, minutes: 1, by: 'light_aircraft', roundTrip: false, assumed: false };
  mount(t, 'drawn:anno-9', {
    marks: presentDrawMarks([{ id: 'anno-9', type: 'area', manual: true, color: 'amber', name: reachTitle(reach), reach, polygons: reachPolygons(reach) }]),
  });
  await settle();
  assert.match($('[data-area-subtitle]').textContent, /3,7\sкм/);
});
