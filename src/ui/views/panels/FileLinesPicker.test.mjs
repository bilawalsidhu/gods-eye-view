// src/ui/views/panels/FileLinesPicker.test.mjs — Choose lines for this file:
// the keys and focus of its list of ticks, and how long field names and
// long chosen values fit the Context panel's width.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp, defineComponent, h, nextTick, ref } from 'vue';
import FileLinesPicker from './FileLinesPicker.vue';

const settle = async () => {
  for (let i = 0; i < 3; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    await nextTick();
  }
};
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const escape = () =>
  new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });

// A panel that folds on Escape, as Context does, with the opener and its
// picker inside it.
function mount(t, { names = ['NAME', 'KIND', 'DEPTH'] } = {}) {
  document.body.replaceChildren();
  const folds = [];
  const open = ref(false);
  const chosen = ref([]);
  const Host = defineComponent({
    setup: () => () =>
      h('div', { class: 'panel', onKeydown: (event) => event.key === 'Escape' && folds.push(event) }, [
        h('button', { 'data-opener': '', 'aria-controls': 'lines-1', onClick: () => (open.value = !open.value) }, 'Choose'),
        open.value
          ? h(FileLinesPicker, {
              id: 'lines-1',
              names,
              label: 'Choose lines',
              modelValue: chosen.value,
              'onUpdate:modelValue': (value) => (chosen.value = value),
              onClose: () => (open.value = false),
            })
          : null,
      ]),
  });
  const el = document.createElement('div');
  document.body.append(el);
  const app = createApp(Host);
  app.mount(el);
  t.after(() => app.unmount());
  return { folds, open };
}

async function openPicker() {
  const opener = $('[data-opener]');
  opener.focus();
  opener.click();
  await settle();
  return opener;
}

test('opening it moves the focus to its first tick', async (t) => {
  mount(t);
  await openPicker();
  assert.ok($('[data-lines-picker]'));
  assert.ok(document.activeElement === $('[data-line-field="NAME"]'), 'the first tick has the focus');
});

test('Escape in it closes it without folding the panel, and the focus goes back to its opener', async (t) => {
  const { folds } = mount(t);
  const opener = await openPicker();
  const tick = $('[data-line-field="KIND"]');
  tick.focus();
  const event = escape();
  tick.dispatchEvent(event);
  await settle();
  assert.ok(!$('[data-lines-picker]'), 'it closes');
  assert.equal(folds.length, 0, 'the panel never sees the key');
  assert.equal(event.defaultPrevented, true);
  assert.ok(document.activeElement === opener, 'the opener has the focus');
});

test('Escape on its opener closes it without folding the panel', async (t) => {
  const { folds } = mount(t);
  const opener = await openPicker();
  opener.focus();
  opener.dispatchEvent(escape());
  await settle();
  assert.ok(!$('[data-lines-picker]'), 'it closes');
  assert.equal(folds.length, 0, 'the panel never sees the key');
  assert.ok(document.activeElement === opener, 'the opener has the focus');
  // Closed, the key is the panel's again.
  opener.dispatchEvent(escape());
  assert.equal(folds.length, 1);
});

test('Done hands the focus back to its opener', async (t) => {
  mount(t);
  const opener = await openPicker();
  // A press on Done focuses it first, as a browser does.
  $('[data-lines-picker-done]').focus();
  $('[data-lines-picker-done]').click();
  await settle();
  assert.ok(!$('[data-lines-picker]'), 'it closes');
  assert.ok(document.activeElement === opener, 'the opener has the focus');
});

test('each tick carries its field’s full name, for when it is cut short', async (t) => {
  const name = 'a_rather_long_property_name_from_a_geojson_file_v2';
  mount(t, { names: ['NAME', name] });
  await openPicker();
  assert.deepEqual(
    $$('[data-lines-picker] .run-setup__pick').map((tick) => tick.getAttribute('title')),
    ['NAME', name],
  );
});

const sheet = (name) => readFileSync(new URL(`../../styles/${name}`, import.meta.url), 'utf8');
function mountStyles() {
  document.head.replaceChildren();
  for (const name of ['entity-card.css', 'layers.css', 'checkbox.css']) {
    const style = document.createElement('style');
    style.textContent = sheet(name);
    document.head.append(style);
  }
  document.body.replaceChildren();
}
const element = (tag, className, parent) => {
  const el = document.createElement(tag);
  el.className = className;
  parent?.append(el);
  return el;
};

test('the list of ticks stays within the panel, a long field name cut short', (t) => {
  t.after(() => document.head.replaceChildren());
  mountStyles();
  const picker = element('div', 'area-lines-picker', document.body);
  const list = element('div', 'run-setup__picks-list area-lines-picker__list', picker);
  const tick = element('label', 'ui-checkbox run-setup__pick', list);
  const text = element('span', '', tick);
  assert.equal(getComputedStyle(list).maxWidth, '100%');
  assert.match(getComputedStyle(text).minWidth, /^0(px)?$/);
  assert.equal(getComputedStyle(text).overflow, 'hidden');
  assert.equal(getComputedStyle(text).textOverflow, 'ellipsis');
});

test('a chosen line under an area’s name wraps a long unbroken value', (t) => {
  t.after(() => document.head.replaceChildren());
  mountStyles();
  const page = element('div', 'area-page', document.body);
  const lines = element('div', 'area-page__lines', page);
  assert.match(getComputedStyle(lines).minWidth, /^0(px)?$/);
  // Each line inherits it.
  assert.equal(getComputedStyle(lines).overflowWrap, 'anywhere');
});
