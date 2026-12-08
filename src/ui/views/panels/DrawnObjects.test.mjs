// src/ui/views/panels/DrawnObjects.test.mjs — Inspect's list of drawn
// shapes: rows that open each shape's card, kind chips, Show all, and a
// Remove all that asks first.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, h, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { presentDrawMarks } from '../../../annotations/drawMarks.js';
import { useDisplayStore } from '../../stores/display.js';
import { useEntityCardStore } from '../../stores/entityCard.js';
import { DRAW_MARK_DETAILS_EVENT } from '../../contextEvents.js';
import { contextSearchOpen, contextSearchText } from '../../contextSearch.js';
import DrawnObjects from './DrawnObjects.vue';

const pin = (id, lon, extra = {}) => ({
  id,
  type: 'pin',
  manual: true,
  name: null,
  anchor: { lon, lat: 0 },
  color: 'amber',
  ...extra,
});
const AREA = {
  id: 'a1',
  type: 'area',
  manual: true,
  name: 'Yard',
  ring: [
    [0, 0],
    [0.01, 0],
    [0.01, 0.01],
  ],
  color: 'red',
};

function mount(t) {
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
          (...args) =>
            calls.push([name, ...args]),
      },
    ),
  );
  useEntityCardStore(pinia).setView({ center: { lat: 0, lon: 0 } });
  const app = createApp({ render: () => h(DrawnObjects) });
  app.use(pinia).mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  return { display, calls };
}
async function show(display, marks) {
  display.publishDraw({ active: false, marks: presentDrawMarks(marks) });
  await nextTick();
}
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const listed = () => $$('.drawn-objects__row').map((row) => row.dataset.markId);

test('nothing drawn, no list', async (t) => {
  const { display } = mount(t);
  await show(display, []);
  assert.equal($('.drawn-objects'), null);
});

test('drawn shapes are listed nearest first, with distance, and a row opens the shape’s card', async (t) => {
  const { display } = mount(t);
  await show(display, [pin('p2', 0.02), AREA, pin('p1', 0.001)]);
  assert.equal($('.drawn-objects .view-context__block-head strong').textContent, '3');
  assert.deepEqual(listed(), ['p1', 'a1', 'p2']);
  assert.equal($('[data-mark-id="p1"] .drawn-objects__meta').textContent, '111 m');
  assert.equal($('[data-mark-id="a1"] .drawn-objects__name').textContent, 'Yard');
  const asked = [];
  const listen = (event) => asked.push(event.detail.id);
  document.addEventListener(DRAW_MARK_DETAILS_EVENT, listen);
  t.after(() => document.removeEventListener(DRAW_MARK_DETAILS_EVENT, listen));
  $('[data-mark-id="a1"]').click();
  assert.deepEqual(asked, ['a1']);
});

test('kind chips show once there are two kinds and filter the rows', async (t) => {
  const { display } = mount(t);
  await show(display, [pin('p1', 0.001)]);
  assert.equal($('.drawn-objects__kinds'), null, 'one kind: no chips');
  await show(display, [pin('p1', 0.001), AREA]);
  const chips = $$('.drawn-objects__kinds [data-chip-id]');
  assert.deepEqual(
    chips.map((chip) => chip.textContent.trim()),
    ['Areas 1', 'Points 1'],
  );
  chips[0].click();
  await nextTick();
  assert.deepEqual(listed(), ['p1'], 'areas hidden');
  assert.equal($('.drawn-objects .view-context__block-head strong').textContent, '2', 'the count stays whole');
});

test('five rows to a page, paged as a Nearby card; a page emptied by removals shows the last one', async (t) => {
  const { display } = mount(t);
  const seven = Array.from({ length: 7 }, (_, i) => pin(`p${i}`, 0.001 * (i + 1)));
  await show(display, seven.slice(0, 5));
  assert.equal($('.drawn-objects [data-list-range]'), null, 'five fit one page');
  await show(display, seven);
  assert.deepEqual(listed(), ['p0', 'p1', 'p2', 'p3', 'p4']);
  assert.equal($('.drawn-objects [data-list-range]').textContent, '1–5 of 7');
  assert.equal($('.drawn-objects [data-list-previous]').getAttribute('aria-disabled'), 'true');
  $('.drawn-objects [data-list-next]').click();
  await nextTick();
  assert.deepEqual(listed(), ['p5', 'p6']);
  assert.equal($('.drawn-objects [data-list-range]').textContent, '6–7 of 7');
  assert.equal($('.drawn-objects [data-list-next]').getAttribute('aria-disabled'), 'true');
  await show(display, seven.slice(0, 6));
  assert.deepEqual(listed(), ['p5']);
  await show(display, seven.slice(0, 4));
  assert.deepEqual(listed(), ['p0', 'p1', 'p2', 'p3']);
  assert.equal($('.drawn-objects [data-list-range]'), null);
});

test('Remove all asks first, then removes every drawn shape; Cancel keeps them', async (t) => {
  const { display, calls } = mount(t);
  await show(display, [AREA, pin('p1', 0.001)]);
  $('[data-drawn-clear]').click();
  await nextTick();
  assert.equal($('.drawn-objects__ask').textContent, 'Remove all drawn shapes?');
  $('[data-drawn-cancel]').click();
  await nextTick();
  assert.deepEqual(calls, []);
  $('[data-drawn-clear]').click();
  await nextTick();
  $('[data-drawn-remove-all]').click();
  assert.deepEqual(calls, [
    ['removeDrawMark', 'a1'],
    ['removeDrawMark', 'p1'],
  ]);
  await nextTick();
  $('[data-drawn-clear]').click();
  await nextTick();
  await show(display, [AREA, pin('p1', 0.001), pin('p2', 0.002)]);
  await nextTick();
  assert.equal($('[data-drawn-remove-all]'), null, 'a new shape asks again');
});

test('Context’s search narrows the rows by name and hides the list when none match', async (t) => {
  const { display } = mount(t);
  t.after(() => {
    contextSearchText.value = '';
    contextSearchOpen.value = false;
  });
  await show(display, [AREA, pin('p1', 0.001)]);
  contextSearchOpen.value = true;
  contextSearchText.value = 'yar';
  await nextTick();
  assert.deepEqual(listed(), ['a1']);
  contextSearchText.value = 'nothing';
  await nextTick();
  assert.equal($('.drawn-objects'), null);
});

test('while Draw is on the block holds its shape, colour and hint, before any shape is drawn', async (t) => {
  const { display, calls } = mount(t);
  display.publishDraw({
    active: true,
    shape: 'line',
    color: 'amber',
    hint: 'Click to add points.',
    marks: [],
  });
  await nextTick();
  assert.ok($('.drawn-objects #draw-mode-row'), 'the settings show with nothing drawn yet');
  assert.equal($('.drawn-objects .view-context__block-head strong'), null, 'no count before a shape');
  assert.equal($('[data-drawn-clear]'), null, 'nothing to remove yet');
  const segment = (shape) => $(`#draw-mode-row [data-shape="${shape}"]`);
  assert.equal(segment('line').getAttribute('aria-checked'), 'true');
  assert.equal(segment('area').getAttribute('aria-label'), 'Area');
  assert.equal($('#draw-colors [data-color="amber"]').getAttribute('aria-checked'), 'true');
  assert.equal($('#draw-hint').textContent, 'Click to add points.');
  segment('pin').click();
  $('#draw-colors [data-color="red"]').click();
  assert.deepEqual(calls, [
    ['setDrawShape', 'pin'],
    ['setDrawColor', 'red'],
  ]);

  await show(display, [pin('p1', 0.001)]);
  assert.equal($('#draw-mode-row'), null, 'Draw off: the settings go, the shapes stay');
  assert.deepEqual(listed(), ['p1']);
  await show(display, []);
  assert.equal($('.drawn-objects'), null);
});
