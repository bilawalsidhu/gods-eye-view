// The area page's host section: called again only when what it gets
// changes, each time on an element of its own.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, h, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { useAreasStore } from '../../stores/areas.js';
import { useDisplayStore } from '../../stores/display.js';
import AreaPage from './AreaPage.vue';

const settle = async () => {
  for (let i = 0; i < 3; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    await nextTick();
  }
};
const SQUARE = { type: 'Polygon', coordinates: [[[4, 51], [4.1, 51], [4.1, 51.1], [4, 51.1], [4, 51]]] };
const MOVED = { type: 'Polygon', coordinates: [[[5, 51], [5.1, 51], [5.1, 51.1], [5, 51.1], [5, 51]]] };
const PORT = { id: 'import:i1:0', index: 0, kind: 'polygon', geometry: SQUARE, source: { importId: 'i1', name: 'ports.geojson' }, properties: { name: 'Port' } };
const FILE = { id: 'i1', name: 'ports.geojson', color: '#39d0ff', visible: true, count: 1, features: [PORT] };
const SEAM = { id: 'anno-1', kind: 'area', title: 'Seam', name: 'Seam', color: 'amber', hidden: false, summary: { areaM2: 5000, centre: { lat: 0, lon: 180 } }, labels: { toggle: 'Hide' }, actions: [], geometry: null, crossesDateLine: true };
const BOX = { ...SEAM, id: 'anno-2', title: 'Box', name: 'Box', summary: { areaM2: 5000, centre: { lat: 51, lon: 4 } }, geometry: SQUARE, crossesDateLine: false };

function mount(t, areaId, section) {
  document.body.replaceChildren();
  const pinia = createPinia();
  const display = useDisplayStore(pinia);
  display.connect(new Proxy({}, { get: () => () => {} }));
  display.publishDraw({ active: false, marks: [SEAM, BOX] });
  display.publishGeoImport({ rows: [], hint: '', files: [FILE] });
  const areas = useAreasStore(pinia);
  areas.setPageSection(section);
  areas.openArea(areaId);
  const app = createApp({ render: () => h(AreaPage, { areaId }) });
  app.use(pinia).mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  return { display, areas };
}
const recorder = () => {
  const calls = [];
  const section = (context) => {
    calls.push(context);
    context.element.append(document.createElement('input'));
  };
  return { calls, section };
};

test('a Draw publish that leaves the drawn area as it was keeps its section', async (t) => {
  const { calls, section } = recorder();
  const { display } = mount(t, 'drawn:anno-2', section);
  await settle();
  assert.equal(calls.length, 1);
  const input = document.querySelector('[data-area-page-section] input');
  input.value = 'draft';
  display.publishDraw({ active: true, marks: [SEAM, BOX] }); // Draw turned on, nothing else
  await settle();
  assert.equal(calls.length, 1, 'not called again');
  assert.equal(calls[0].signal.aborted, false, 'its signal stays live');
  assert.equal(document.querySelector('[data-area-page-section] input')?.value, 'draft', 'what the person typed stays');
  // An outline change still calls it again, once.
  display.publishDraw({ active: true, marks: [SEAM, { ...BOX, geometry: MOVED }] });
  await settle();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].signal.aborted, true);
  assert.deepEqual(calls[1].area.geometry, MOVED);
});

test("an imported area's section survives a Draw publish and its file's Hide", async (t) => {
  const { calls, section } = recorder();
  const { display } = mount(t, 'import:i1:0', section);
  await settle();
  display.publishDraw({ active: true, marks: [SEAM, BOX] });
  await settle();
  display.publishGeoImport({ rows: [], hint: '', files: [{ ...FILE, visible: false }] });
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal.aborted, false);
});

test('renaming a drawn shape across the date line gives the section its new title', async (t) => {
  const { calls, section } = recorder();
  const { display } = mount(t, 'drawn:anno-1', section);
  await settle();
  display.publishDraw({ active: false, marks: [{ ...SEAM, title: 'Renamed', name: 'Renamed' }, BOX] });
  await settle();
  assert.equal(calls.at(-1).area.title, 'Renamed');
  assert.equal(calls.at(-1).area.geometry, null);
});

test('a section that uses a shadow root is drawn again on its next call', async (t) => {
  let n = 0;
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args.map(String).join(' ')));
  const { display } = mount(t, 'drawn:anno-2', ({ element }) => {
    n += 1;
    element.attachShadow({ mode: 'open' }).innerHTML = `<button>call ${n}</button>`;
  });
  await settle();
  display.publishDraw({ active: false, marks: [SEAM, { ...BOX, geometry: MOVED }] }); // a real outline change
  await settle();
  assert.equal(n, 2);
  assert.equal(
    warnings.filter((line) => line.includes('[areas] page section failed')).length,
    0,
    'the second call gets an element without the first call\'s shadow root',
  );
});

test('an attribute one call sets does not carry into the next', async (t) => {
  const { areas } = mount(t, 'drawn:anno-2', ({ element }) => {
    element.hidden = true;
  });
  await settle();
  let received = null;
  areas.setPageSection(({ element }) => {
    received = element;
    element.append(document.createElement('button'));
  });
  await settle();
  assert.ok(received, 'the new section was called');
  assert.ok(received.closest('[hidden]') === null, "the new section's element is not hidden");
});
