import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { installVueDom } from '../../testSupport/vueDom.mjs';
import { setLocale } from '../../i18n/index.js';

let mount;
let UiToggle;
let uninstall;
before(async () => {
  uninstall = installVueDom();
  ({ mount } = await import('@vue/test-utils'));
  UiToggle = (await import('./UiToggle.vue')).default;
});
after(() => uninstall());

test('a toggle is a compact kit button that reads OFF or ON', async () => {
  const wrapper = mount(UiToggle, { props: { label: 'Stations' } });
  const button = wrapper.get('button');
  assert.equal(button.attributes('type'), 'button');
  for (const name of ['ui-toggle', 'ui-button', 'ui-button--compact'])
    assert.ok(button.classes().includes(name), name);
  // The name says what it switches; the state is aria-pressed and the text.
  assert.equal(button.attributes('aria-label'), 'Stations');
  assert.equal(button.attributes('title'), undefined);
  assert.equal(button.attributes('aria-pressed'), 'false');
  assert.equal(button.text(), 'OFF');
  await wrapper.setProps({ pressed: true });
  assert.equal(button.attributes('aria-pressed'), 'true');
  assert.equal(button.text(), 'ON');
  assert.ok(button.classes().includes('ui-button--pressed'));
  wrapper.unmount();
});

test('the words are translated', async (t) => {
  t.after(() => setLocale('en'));
  setLocale('de');
  const off = mount(UiToggle);
  const on = mount(UiToggle, { props: { pressed: true } });
  assert.equal(off.text(), 'AUS');
  assert.equal(on.text(), 'EIN');
  off.unmount();
  on.unmount();
});

test('a click asks for the other state and shows it once the owner passes it', async () => {
  const wrapper = mount(UiToggle, { props: { pressed: true } });
  const button = wrapper.get('button');
  await button.trigger('click');
  assert.equal(wrapper.emitted('click').length, 1);
  assert.deepEqual(wrapper.emitted('change'), [[false]]);
  // Not yet applied: the toggle still shows the owner's state.
  assert.equal(button.text(), 'ON');
  await wrapper.setProps({ pressed: false });
  assert.equal(button.text(), 'OFF');
  await button.trigger('click');
  assert.deepEqual(wrapper.emitted('change').at(-1), [true]);
  wrapper.unmount();
});

test('a toggle keeps its one size', () => {
  const wrapper = mount(UiToggle, { attrs: { size: 'large' } });
  assert.ok(wrapper.classes().includes('ui-button--compact'));
  wrapper.unmount();
});

test('a disabled toggle is a disabled button and asks for nothing', async () => {
  const wrapper = mount(UiToggle, { props: { disabled: true } });
  const button = wrapper.get('button');
  assert.equal(button.attributes('disabled'), '');
  button.element.click();
  await wrapper.vm.$nextTick();
  assert.equal(wrapper.emitted('click'), undefined);
  assert.equal(wrapper.emitted('change'), undefined);
  wrapper.unmount();
});

test('an aria-disabled toggle keeps focus and asks for nothing', async () => {
  const wrapper = mount(UiToggle, {
    props: { pressed: true },
    attrs: { 'aria-disabled': 'true' },
    attachTo: document.body,
  });
  const button = wrapper.get('button');
  // Not the native attribute: the toggle stays in the tab order.
  assert.equal(button.attributes('disabled'), undefined);
  button.element.focus();
  assert.equal(document.activeElement, button.element);
  await button.trigger('click');
  assert.equal(wrapper.emitted('click'), undefined);
  assert.equal(wrapper.emitted('change'), undefined);
  // Pressable again once its owner clears the state.
  await wrapper.setProps({ 'aria-disabled': 'false' });
  await button.trigger('click');
  assert.equal(wrapper.emitted('click').length, 1);
  assert.deepEqual(wrapper.emitted('change'), [[false]]);
  wrapper.unmount();
});

test('attributes, classes and a pressed class pass through to the button', () => {
  const wrapper = mount(UiToggle, {
    props: { pressed: true, pressedClass: 'active' },
    attrs: {
      id: 'hud-toggle',
      class: 'data-toggle-btn',
      title: 'Tip',
      'aria-label': 'Flights: STALE',
      'aria-busy': 'true',
      'aria-disabled': 'true',
      'data-feed-state': 'stale',
    },
  });
  const button = wrapper.get('button');
  for (const name of ['ui-toggle', 'data-toggle-btn', 'active'])
    assert.ok(button.classes().includes(name), name);
  assert.equal(button.attributes('id'), 'hud-toggle');
  assert.equal(button.attributes('title'), 'Tip');
  assert.equal(button.attributes('aria-label'), 'Flights: STALE');
  assert.equal(button.attributes('aria-busy'), 'true');
  assert.equal(button.attributes('aria-disabled'), 'true');
  assert.equal(button.attributes('data-feed-state'), 'stale');
  // Health is said beside the toggle, never in it.
  assert.equal(button.text(), 'ON');
  wrapper.unmount();
});
