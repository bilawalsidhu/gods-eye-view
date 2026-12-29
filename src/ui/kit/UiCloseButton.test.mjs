import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { installVueDom } from '../../testSupport/vueDom.mjs';

let mount;
let UiCloseButton;
let uninstall;
before(async () => {
  uninstall = installVueDom();
  ({ mount } = await import('@vue/test-utils'));
  UiCloseButton = (await import('./UiCloseButton.vue')).default;
});
after(() => uninstall());

function mountClose(props = {}, attrs = {}) {
  return mount(UiCloseButton, {
    attachTo: document.body,
    props: { label: 'Close card', ...props },
    attrs,
  });
}

test('a close button is a button named by its label, with no tip of its own', () => {
  const wrapper = mountClose();
  const button = wrapper.get('button');
  assert.equal(button.attributes('type'), 'button');
  assert.equal(button.attributes('aria-label'), 'Close card');
  assert.equal(button.attributes('title'), undefined);
  assert.ok(button.classes().includes('ui-close-button'));
  wrapper.unmount();
});

test('it is the small glyph button with the close symbol at 16px', () => {
  const wrapper = mountClose();
  const button = wrapper.get('button');
  for (const name of ['ui-button', 'ui-button--icon', 'ui-close-button'])
    assert.ok(button.classes().includes(name), name);
  assert.equal(
    button.element.innerHTML,
    '<span class="ui-icon material-symbols-outlined" style="font-size: 16px;" aria-hidden="true">close</span>',
  );
  wrapper.unmount();
});

test('the retired glyph and bare props change nothing and reach no attribute', () => {
  const plain = mountClose().get('button').element.outerHTML;
  for (const props of [{ glyph: 'icon' }, { glyph: 'times' }, { bare: true }]) {
    const wrapper = mountClose(props);
    assert.equal(wrapper.get('button').element.outerHTML, plain);
    wrapper.unmount();
  }
});

test('attributes and classes pass through to the button', () => {
  const wrapper = mountClose(
    {},
    {
      id: 'gev-chat-close',
      class: 'data-toggle-chip',
      title: 'Clear reading',
      'data-action-id': 'clear',
      'aria-hidden': 'true',
      disabled: true,
      hidden: true,
    },
  );
  const button = wrapper.get('button');
  assert.equal(button.attributes('id'), 'gev-chat-close');
  assert.ok(button.classes().includes('data-toggle-chip'));
  assert.ok(button.classes().includes('ui-close-button'));
  assert.equal(button.attributes('title'), 'Clear reading');
  assert.equal(button.attributes('data-action-id'), 'clear');
  assert.equal(button.attributes('aria-hidden'), 'true');
  assert.equal(button.element.disabled, true);
  assert.equal(button.element.hidden, true);
  wrapper.unmount();
});

test('a click is emitted with its event', async () => {
  const wrapper = mountClose();
  await wrapper.get('button').trigger('click');
  const clicks = wrapper.emitted('click');
  assert.equal(clicks.length, 1);
  assert.ok(clicks[0][0] instanceof Event);
  wrapper.unmount();
});

test('a disabled close button emits no click', async () => {
  const wrapper = mountClose({}, { disabled: true });
  await wrapper.get('button').trigger('click');
  assert.equal(wrapper.emitted('click'), undefined);
  wrapper.unmount();
});
