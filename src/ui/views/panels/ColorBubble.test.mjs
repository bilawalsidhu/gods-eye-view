// src/ui/views/panels/ColorBubble.test.mjs — one round colour circle; a
// click pops Draw's five colours over what is beneath, as a reaction picker
// does. A colour picked, Escape or a press elsewhere closes it.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp, h, nextTick, ref } from 'vue';
import ColorBubble from './ColorBubble.vue';
import { initDrawTool } from '../../../annotations/drawTool.js';
import { fakeInput } from '../../../input/testDoubles.mjs';
import { bindFakeDraw } from '../../../testSupport/fakeDrawPort.mjs';

function mount(t, props = {}) {
  const host = document.createElement('div');
  document.body.append(host);
  const color = ref('primary');
  const picked = [];
  const app = createApp({
    render: () =>
      h(ColorBubble, {
        id: 'test-colors',
        label: 'Colour of the next shape',
        class: 'own-circle',
        'data-own': '',
        modelValue: color.value,
        'onUpdate:modelValue': (value) => {
          color.value = value;
          picked.push(value);
        },
        ...props,
      }),
  });
  app.mount(host);
  t.after(() => {
    app.unmount();
    host.parentNode?.removeChild(host);
  });
  return { host, color, picked };
}
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

test('the circle shows the colour and opens the five colours in a bubble; one picked closes it', async (t) => {
  const { color } = mount(t);
  const circle = $('.color-bubble__circle');
  assert.ok(circle.classList.contains('own-circle'), 'class and data go to the circle');
  assert.equal(circle.hasAttribute('data-own'), true);
  assert.equal(circle.getAttribute('aria-label'), 'Colour of the next shape');
  assert.equal(circle.dataset.color, 'primary');
  assert.match(circle.getAttribute('style'), /background/);
  assert.equal(circle.getAttribute('aria-expanded'), 'false');
  assert.equal($('#test-colors'), null);
  circle.click();
  await nextTick();
  assert.equal(circle.getAttribute('aria-expanded'), 'true');
  assert.equal(circle.getAttribute('aria-controls'), 'test-colors');
  assert.deepEqual(
    $$('#test-colors [role="radio"]').map((el) => el.dataset.color),
    ['primary', 'amber', 'cyan', 'green', 'red'],
  );
  assert.equal(document.activeElement?.dataset.color, 'primary', 'the ticked colour takes focus');
  $('#test-colors [data-color="cyan"]').click();
  await nextTick();
  await nextTick();
  assert.equal(color.value, 'cyan');
  assert.equal($('#test-colors'), null, 'the bubble closes');
  assert.equal($('.color-bubble__circle').dataset.color, 'cyan', 'the circle takes the colour');
  assert.equal(document.activeElement, $('.color-bubble__circle'), 'focus goes back to the circle');
});

test('Escape closes the bubble, picks nothing and goes no further', async (t) => {
  const { picked } = mount(t);
  let reached = false;
  const outer = (event) => {
    if (event.key === 'Escape') reached = true;
  };
  document.addEventListener('keydown', outer);
  t.after(() => document.removeEventListener('keydown', outer));
  $('.color-bubble__circle').click();
  await nextTick();
  $('#test-colors [data-color="primary"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await nextTick();
  assert.equal($('#test-colors'), null);
  assert.deepEqual(picked, []);
  assert.equal(reached, false, 'Context does not also close');
});

test('Escape in the open bubble while drawing closes the bubble and keeps the unfinished shape', async (t) => {
  // The real draw tool, listening on this document, with a viewer double.
  const toggle = document.body.appendChild(document.createElement('button'));
  toggle.id = 'draw-toggle';
  const canvas = document.createElement('canvas');
  const viewer = {
    scene: { canvas, requestRender() {} },
    screenSpaceEventHandler: { getInputAction() {}, setInputAction() {}, removeInputAction() {} },
  };
  const input = fakeInput(viewer);
  const { unbind } = bindFakeDraw(viewer, { canvas });
  let actions = null;
  const tool = initDrawTool({
    viewer,
    annotations: {
      list: () => [],
      onChange: () => () => {},
      annotate: async () => ({ drawn: 0, ids: [], results: [] }),
      clear() {},
    },
    publish() {},
    connect: (next) => ((actions = next), () => (actions = null)),
  });
  t.after(() => {
    tool.destroy?.();
    input.destroy();
    unbind();
    toggle.remove();
  });
  mount(t);
  actions.toggleDraw();
  tool.addVertex(-97.75, 30.26);
  tool.addVertex(-97.74, 30.26);
  $('.color-bubble__circle').click();
  await nextTick();
  $('#test-colors [data-color="primary"]').dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
  );
  await nextTick();
  assert.equal(Boolean($('#test-colors')), false, 'the bubble closes');
  assert.equal(tool.session?.vertices.length, 2, 'the unfinished shape stays');
  assert.equal(tool.active, true, 'and Draw stays on');
  document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(tool.session?.vertices.length ?? 0, 0, 'Escape elsewhere still cancels the shape');
});

test('a press anywhere else closes the bubble and picks nothing', async (t) => {
  const { picked } = mount(t);
  $('.color-bubble__circle').click();
  await nextTick();
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  await nextTick();
  assert.equal($('#test-colors'), null);
  assert.deepEqual(picked, []);
});

test('the bubble sits centred over the circle unless told to start or end with it', async (t) => {
  mount(t, { align: 'start' });
  $('.color-bubble__circle').click();
  await nextTick();
  assert.ok($('#test-colors').classList.contains('color-bubble__colors--start'));
});

test('the bubble is a rounded pill with a point towards the circle, floating over what is beneath', () => {
  const css = readFileSync(new URL('../../styles/controls.css', import.meta.url), 'utf8');
  const rule = (selector) => css.match(new RegExp(`(^|\\n)${selector.replace(/[.[\]'()*:-]/g, '\\$&')} \\{[^}]*\\}`))?.[0] ?? '';
  assert.match(rule('.color-bubble'), /position: relative;/);
  const bubble = rule('.color-bubble__colors');
  assert.match(bubble, /position: absolute;/);
  assert.match(bubble, /border-radius: 999px;/);
  assert.match(rule('.color-bubble__colors::after'), /rotate\(45deg\)/);
  assert.match(rule('.color-bubble__circle'), /border-radius: 50%;/);
});

test('the start and end bubbles follow the reading direction, and their point mirrors in right-to-left', () => {
  const css = readFileSync(new URL('../../styles/controls.css', import.meta.url), 'utf8');
  const rule = (selector) => css.match(new RegExp(`(^|\\n)${selector.replace(/[.[\]'()*:-]/g, '\\$&')} \\{[^}]*\\}`))?.[0] ?? '';
  const start = rule('.color-bubble__colors--start');
  const end = rule('.color-bubble__colors--end');
  assert.match(start, /inset-inline-start: -13px;/);
  assert.match(end, /inset-inline-end: -13px;/);
  for (const variant of [start, end]) assert.doesNotMatch(variant, /(^|\s)(left|right): -13px;/, 'no physical side');
  assert.match(rule("[dir='rtl'] .color-bubble__colors--start"), /--tail: calc\(100% - 24px\);/);
  assert.match(rule("[dir='rtl'] .color-bubble__colors--end"), /--tail: 24px;/);
});
