import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { installVueDom } from '../../testSupport/vueDom.mjs';

let mount;
let UiKbd;
let uninstall;
before(async () => {
  uninstall = installVueDom();
  ({ mount } = await import('@vue/test-utils'));
  UiKbd = (await import('./UiKbd.vue')).default;
});
after(() => uninstall());

test('a key box is a kbd with the kit’s class and the key it is given', () => {
  const wrapper = mount(UiKbd, { slots: { default: 'Esc' } });
  const key = wrapper.get('kbd');
  assert.deepEqual(key.classes(), ['ui-kbd']);
  assert.equal(key.text(), 'Esc');
  wrapper.unmount();
});

test('attributes and a placing class pass through to the kbd', () => {
  const wrapper = mount(UiKbd, {
    attrs: { class: 'omnibar-kbd', 'aria-hidden': 'true', translate: 'no' },
    slots: { default: '⌘K' },
  });
  const key = wrapper.get('kbd');
  assert.deepEqual(key.classes(), ['ui-kbd', 'omnibar-kbd']);
  assert.equal(key.attributes('aria-hidden'), 'true');
  assert.equal(key.attributes('translate'), 'no');
  wrapper.unmount();
});
