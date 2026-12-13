// src/ui/views/panels/DrawnShapeControls.test.mjs — a drawn shape's own
// controls on its card: colour, name, Hide on map or Show on map, and
// Remove, answered by the draw tool through the display store as Draw's
// rows are.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, h, nextTick } from 'vue';
import { createPinia } from 'pinia';
import {
  drawMarkActions,
  presentDrawMarks,
} from '../../../annotations/drawMarks.js';
import { useDisplayStore } from '../../stores/display.js';
import DrawnShapeControls from './DrawnShapeControls.vue';

const AREA = {
  id: 'a1',
  type: 'area',
  manual: true,
  name: null,
  ring: [
    [30, 50],
    [30.02, 50],
    [30.02, 50.01],
  ],
  color: 'primary',
  hidden: false,
};

function mount(t, markId = 'a1') {
  document.body.replaceChildren();
  const pinia = createPinia();
  const store = useDisplayStore(pinia);
  const calls = [];
  store.connect(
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
  // Escape that gets past the controls would close the card.
  const escapes = [];
  const host = document.body.appendChild(document.createElement('div'));
  host.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') escapes.push(event.key);
  });
  const app = createApp({ render: () => h(DrawnShapeControls, { markId }) });
  app.use(pinia).mount(host);
  t.after(() => app.unmount());
  return { store, calls, escapes };
}

async function show(store, marks) {
  store.publishDraw({
    active: false,
    shape: 'area',
    color: 'primary',
    hint: '',
    marks: presentDrawMarks(marks),
  });
  await nextTick();
}
const control = (name) =>
  document.querySelector(`.drawn-shape-controls [data-control="${name}"]`);
const key = (el, keyName) => {
  const event = new KeyboardEvent('keydown', {
    key: keyName,
    bubbles: true,
    cancelable: true,
  });
  el.dispatchEvent(event);
  return event;
};

test('a shape’s card offers its colour, its name, Hide on map and Remove, in clear words', async (t) => {
  const { store, calls } = mount(t);
  await show(store, [AREA]);
  assert.equal(control('name').placeholder, 'Area');
  assert.equal(control('swatch').getAttribute('aria-label'), 'Change the colour of Area');
  assert.equal(control('toggle').textContent.trim().endsWith('Hide on map'), true);
  assert.equal(control('remove').textContent.trim().endsWith('Remove'), true);
  control('toggle').click();
  control('remove').click();
  assert.deepEqual(calls, [
    ['toggleDrawMark', 'a1'],
    ['removeDrawMark', 'a1'],
  ]);
  await show(store, [{ ...AREA, hidden: true }]);
  assert.equal(control('toggle').textContent.trim().endsWith('Show on map'), true);
  assert.ok(
    document
      .querySelector('.drawn-shape-controls')
      .classList.contains('drawn-shape-controls--hidden'),
  );
});

test('a shape the board no longer has shows no controls', async (t) => {
  const { store } = mount(t, 'gone');
  await show(store, [AREA]);
  assert.equal(document.querySelector('.drawn-shape-controls'), null);
});

test('the swatch opens the colours; a colour recolours, and Escape closes them without closing the card', async (t) => {
  const { store, calls, escapes } = mount(t);
  await show(store, [AREA]);
  assert.ok(control('swatch').classList.contains('color-bubble__circle'), 'one round circle');
  control('swatch').click();
  await nextTick();
  assert.equal(control('swatch').getAttribute('aria-expanded'), 'true');
  const bubble = document.getElementById('drawn-shape-colors-a1');
  assert.ok(bubble.classList.contains('color-bubble__colors--start'), 'a bubble from the circle, not a row');
  control('color-red').click();
  await nextTick();
  await nextTick();
  assert.deepEqual(calls, [['recolorDrawMark', 'a1', 'red']]);
  assert.equal(document.getElementById('drawn-shape-colors-a1'), null, 'choosing closes the picker');
  assert.equal(document.activeElement, control('swatch'));
  control('swatch').click();
  await nextTick();
  const event = key(control('color-primary'), 'Escape');
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(escapes, [], 'the card never hears it');
  await nextTick();
  await nextTick();
  assert.equal(document.getElementById('drawn-shape-colors-a1'), null);
  assert.equal(document.activeElement, control('swatch'));
});

test('Context leaves Escape to the name field and an open picker, and closes the card otherwise', async (t) => {
  const { store } = mount(t);
  await show(store, [AREA]);
  const owner = (el) => el.closest('[data-owns-escape]');
  assert.ok(owner(control('name')), 'Escape in the name puts the name back');
  assert.equal(owner(control('swatch')), null);
  control('swatch').click();
  await nextTick();
  assert.ok(owner(control('color-primary')), 'Escape in the picker closes it');
});

test('a name is saved once on Enter; the same name is sent again after a rename elsewhere', async (t) => {
  const { store, calls, escapes } = mount(t);
  await show(store, [AREA]);
  const name = control('name');
  name.focus();
  name.value = ' Yard ';
  key(name, 'Enter');
  name.blur();
  assert.deepEqual(calls, [['renameDrawMark', 'a1', 'Yard']]);
  // Draw's row renamed it meanwhile, and the tool published that name.
  await show(store, [{ ...AREA, name: 'Lot' }]);
  name.focus();
  name.value = 'Yard';
  name.blur();
  assert.deepEqual(calls.at(-1), ['renameDrawMark', 'a1', 'Yard']);
  name.focus();
  name.value = 'Draft';
  const event = key(name, 'Escape');
  assert.equal(event.defaultPrevented, true);
  assert.equal(name.value, 'Lot', 'the saved name comes back');
  assert.deepEqual(escapes, [], 'Escape stays in the field');
});

// An application's own actions on a shape (Hosted counts vessels or aircraft
// in an area) are on its card, now that TOOLS lists no shapes.
test('an application’s actions on a shape are on its card, with what the last one said', async (t) => {
  const tag = {
    id: 'tag',
    icon: 'sell',
    label: (name) => `Tag ${name}`,
    shapes: ['area'],
    run: () => {},
  };
  const { store, calls } = mount(t);
  const publish = async (notes) => {
    store.publishDraw({
      active: false,
      shape: 'area',
      color: 'primary',
      hint: '',
      marks: presentDrawMarks([AREA], drawMarkActions([tag]), notes),
    });
    await nextTick();
  };
  await publish(new Map());
  const button = control('action-tag');
  assert.equal(button.textContent.trim(), 'sellTag Area');
  button.click();
  assert.deepEqual(calls, [['runDrawMarkAction', 'a1', 'tag']]);
  const note = () => document.querySelector('.drawn-shape-controls__note');
  assert.equal(note().getAttribute('role'), 'status');
  assert.equal(note().textContent, '');
  await publish(new Map([['a1', { busy: true, text: '' }]]));
  assert.equal(control('action-tag').getAttribute('aria-disabled'), 'true');
  assert.equal(note().textContent, '…');
  await publish(new Map([['a1', { busy: false, text: 'Tagged' }]]));
  assert.equal(control('action-tag').getAttribute('aria-disabled'), 'false');
  assert.equal(note().textContent, 'Tagged');

  await show(store, [AREA]);
  assert.equal(control('action-tag'), null, 'no actions, no buttons');
  assert.equal(note(), null, 'and no note');
});

test('a cleared name shows the numbered name the board gives it, and is sent once', async (t) => {
  const { store } = mount(t);
  const renames = [];
  const publish = (name) =>
    store.publishDraw({ active: false, shape: 'area', color: 'primary', hint: '', marks: presentDrawMarks([{ ...AREA, name }]) });
  // The board names a cleared shape at once, as the draw tool publishes it.
  store.connect(
    new Proxy(
      {},
      {
        get: (_, method) =>
          method === 'renameDrawMark'
            ? (id, name) => {
                renames.push([id, name]);
                publish(name || 'Area 1');
              }
            : () => {},
      },
    ),
  );
  await show(store, [{ ...AREA, name: 'Yard' }]);
  const name = control('name');
  name.focus();
  name.value = '  ';
  key(name, 'Enter');
  assert.equal(name.value, 'Area 1', 'the field shows the name the board gave it');
  name.blur();
  await nextTick();
  assert.deepEqual(renames, [['a1', '']], 'Enter and the blur after it send it once');
  assert.equal(control('name').value, 'Area 1');
});
