// src/ui/views/panels/GeoImport.test.mjs — TOOLS ▸ Import is the button only:
// it opens the picker and sends a pick through the display store; the files
// are listed in Context ▸ Areas, and here only the hint line shows.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { GEO_FILE_ACCEPT } from '../../../data/geoFileImport.js';
import { useDisplayStore } from '../../stores/display.js';
import GeoImport from './GeoImport.vue';

function mount(t) {
  document.body.replaceChildren();
  const pinia = createPinia();
  const store = useDisplayStore(pinia);
  const calls = [];
  const record =
    (name) =>
    (...args) =>
      calls.push([name, ...args]);
  store.connect({
    importGeoFiles: record('importGeoFiles'),
    toggleGeoImport: record('toggleGeoImport'),
    flyToGeoImport: record('flyToGeoImport'),
    removeGeoImport: record('removeGeoImport'),
  });
  const app = createApp(GeoImport).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  return { store, calls };
}
const $ = (id) => document.getElementById(id);
const row = (id) => ({
  id,
  name: `${id}.geojson`,
  ownStyles: false,
  color: '#39d0ff',
  title: id,
  actions: ['toggle', 'fly', 'remove'].map((action) => ({
    icon: action,
    label: `${action} ${id}`,
    action,
    pressed: action === 'toggle' ? 'true' : undefined,
  })),
});
async function show(store, ids, hint = '') {
  store.publishGeoImport({ rows: ids.map(row), hint });
  await nextTick();
}
test('the Import button opens the picker, and a pick goes to the file import', async (t) => {
  const { store, calls } = mount(t);
  const picker = $('geo-import-input');
  assert.equal(picker.getAttribute('accept'), GEO_FILE_ACCEPT);
  let opened = 0;
  picker.click = () => (opened += 1);
  $('geo-import-button').click();
  assert.equal(opened, 0, 'not before the file import presents itself');
  await show(store, []);
  $('geo-import-button').click();
  assert.equal(opened, 1);
  let cleared = false;
  Object.defineProperty(picker, 'value', {
    configurable: true,
    get: () => '',
    set: (value) => (cleared = value === ''),
  });
  const files = [new File(['{}'], 'a.geojson'), new File(['{}'], 'b.kml')];
  Object.defineProperty(picker, 'files', { value: files, configurable: true });
  picker.dispatchEvent(new Event('change'));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'importGeoFiles');
  assert.deepEqual(
    calls[0][1].map((file) => file.name),
    ['a.geojson', 'b.kml'],
  );
  assert.ok(cleared, 'the selection clears, so the same file can be picked again');
  Object.defineProperty(picker, 'files', { value: [], configurable: true });
  picker.dispatchEvent(new Event('change'));
  assert.equal(calls.length, 1, 'an empty pick sends nothing');
});

test('the left lists no files: after an import only the hint line shows', async (t) => {
  const { store } = mount(t);
  await show(store, ['a', 'b'], 'Added 2 files.');
  assert.equal(Boolean($('geo-import-list')), false, 'no file list on the left');
  assert.equal(document.querySelectorAll('[data-import-id]').length, 0);
  assert.equal($('geo-import-hint').textContent, 'Added 2 files.');
  assert.deepEqual(
    [...$('geo-import-group').children].map((el) => el.id),
    ['geo-import-button', 'geo-import-input', 'geo-import-hint'],
  );
});

const COUNTIES = {
  name: 'cb_2023_us_county_500k.zip',
  over: 'positions',
  shapes: 3235,
  points: 1_033_837,
  limit: 250_000,
  first: 522,
  simplify: { tolerance: 263.4, distance: 270, positions: 249_990 },
};
const card = () => document.querySelector('[data-geo-import-over]');
const choices = () =>
  [...card().querySelectorAll('[data-geo-import-fit]')].map((button) => [
    button.dataset.geoImportFit,
    button.textContent.trim(),
  ]);

test('a file over the limit shows its counts and three ways on', async (t) => {
  const { store } = mount(t);
  const calls = [];
  store.connect({ fitGeoImport: (choice) => calls.push(choice) });
  store.publishGeoImport({ rows: [], hint: '', overLimit: COUNTIES });
  await nextTick();
  assert.ok(card(), 'the card shows under Import');
  assert.equal(
    card().querySelector('[data-geo-import-over-title]').textContent.trim(),
    'OVER THE LIMIT',
  );
  assert.equal(
    card().querySelector('[data-geo-import-over-text]').textContent.trim(),
    'cb_2023_us_county_500k.zip has 3,235 shapes with 1,033,837 points. Up to 250,000 points can be shown.',
  );
  assert.deepEqual(choices(), [
    ['simplify', 'Simplify to fit · all 3,235 shapes, about 270 m less detail'],
    ['first', 'Load the first 522 shapes'],
    ['cancel', 'Cancel'],
  ]);
  assert.ok(
    card()
      .querySelector('[data-geo-import-fit="simplify"]')
      .classList.contains('ui-button--primary'),
    'Simplify is the main action',
  );
  for (const choice of ['simplify', 'first', 'cancel'])
    card().querySelector(`[data-geo-import-fit="${choice}"]`).click();
  assert.deepEqual(calls, ['simplify', 'first', 'cancel']);
  store.publishGeoImport({ rows: [], hint: '', overLimit: null });
  await nextTick();
  assert.equal(card(), null);
});

test('over the shape limit, the card offers only the first shapes and Cancel', async (t) => {
  const { store } = mount(t);
  store.publishGeoImport({
    rows: [],
    hint: '',
    overLimit: {
      name: 'stops.geojson',
      over: 'shapes',
      shapes: 31_000,
      points: 31_000,
      limit: 20_000,
      first: 20_000,
      simplify: null,
    },
  });
  await nextTick();
  assert.equal(
    card().querySelector('[data-geo-import-over-text]').textContent.trim(),
    'stops.geojson has 31,000 shapes. Up to 20,000 shapes can be shown.',
  );
  assert.deepEqual(choices(), [
    ['first', 'Load the first 20,000 shapes'],
    ['cancel', 'Cancel'],
  ]);
});

test('the card is announced, takes focus on its first choice, and gives focus back to Import', async (t) => {
  const { store } = mount(t);
  store.publishGeoImport({ rows: [], hint: 'Reading counties.zip…', overLimit: null });
  await nextTick();
  store.publishGeoImport({ rows: [], hint: '', overLimit: COUNTIES });
  await nextTick();
  const sentence =
    'cb_2023_us_county_500k.zip has 3,235 shapes with 1,033,837 points. Up to 250,000 points can be shown.';
  assert.equal($('geo-import-hint').getAttribute('aria-live'), 'polite');
  assert.equal($('geo-import-hint').textContent.trim(), sentence, 'the live line says it');
  assert.equal(card().getAttribute('aria-describedby'), 'geo-import-hint');
  assert.equal(
    document.activeElement,
    card().querySelector('[data-geo-import-fit="simplify"]'),
  );
  // A choice takes the card away: focus goes back to Import.
  document.activeElement.blur();
  store.publishGeoImport({ rows: [], hint: '', overLimit: null });
  await nextTick();
  assert.equal(document.activeElement, $('geo-import-button'));
  assert.equal($('geo-import-hint').textContent, '');
});
