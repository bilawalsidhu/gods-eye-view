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
