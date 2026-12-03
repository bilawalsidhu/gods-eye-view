import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { installVueDom } from '../../testSupport/vueDom.mjs';

let mount;
let UiDialogHeader;
let uninstall;
before(async () => {
  uninstall = installVueDom();
  ({ mount } = await import('@vue/test-utils'));
  UiDialogHeader = (await import('./UiDialogHeader.vue')).default;
});
after(() => uninstall());

function mountHeader(options = {}) {
  return mount(UiDialogHeader, {
    attachTo: document.body,
    props: { titleId: 'library-title', closeLabel: 'Close library' },
    slots: { default: 'Library' },
    ...options,
  });
}

test('the header is the title, an h2 with the id, then the close button', () => {
  const wrapper = mountHeader();
  const header = wrapper.element;
  assert.equal(header.tagName, 'HEADER');
  assert.ok(header.classList.contains('ui-dialog-header'));
  const [title, close] = header.children;
  assert.equal(header.children.length, 2);
  assert.equal(title.tagName, 'H2');
  assert.equal(title.id, 'library-title');
  assert.equal(title.className, 'ui-dialog-title');
  assert.equal(title.textContent, 'Library');
  assert.equal(close.tagName, 'BUTTON');
  assert.equal(close.type, 'button');
  assert.equal(close.getAttribute('aria-label'), 'Close library');
  assert.equal(close.hasAttribute('title'), false, 'no tip');
  wrapper.unmount();
});

test('the close button is a UiCloseButton with the kit’s one look', () => {
  const wrapper = mountHeader();
  const close = wrapper.get('button');
  for (const name of [
    'ui-button',
    'ui-button--icon',
    'ui-close-button',
    'ui-dialog-close',
  ])
    assert.ok(close.classes().includes(name), name);
  assert.equal(close.attributes('glyph'), undefined, 'no stray attribute');
  assert.equal(close.get('span').text(), 'close', 'the Material symbol');
  wrapper.unmount();
});

test('a click on the close button emits close; the owner closes the dialog', async () => {
  const wrapper = mountHeader();
  await wrapper.get('button').trigger('click');
  assert.equal(wrapper.emitted('close').length, 1);
  wrapper.unmount();
});

test('the extra slot sits between the title and the close button', () => {
  const wrapper = mountHeader({
    slots: { default: 'Library', extra: '<ol class="dots"></ol>' },
  });
  assert.deepEqual(
    [...wrapper.element.children].map((child) => child.tagName),
    ['H2', 'OL', 'BUTTON'],
  );
  wrapper.unmount();
});

test('closeAttrs reach the close button; other attributes reach the header', () => {
  const wrapper = mountHeader({
    props: {
      titleId: 'library-title',
      closeLabel: 'Close library',
      closeAttrs: { 'data-library-close': '' },
    },
    attrs: { class: 'library-header', 'data-header': 'yes' },
  });
  const header = wrapper.element;
  assert.ok(header.classList.contains('library-header'));
  assert.ok(header.classList.contains('ui-dialog-header'));
  assert.equal(header.getAttribute('data-header'), 'yes');
  const close = wrapper.get('button').element;
  assert.equal(close.getAttribute('data-library-close'), '');
  assert.equal(close.hasAttribute('data-header'), false);
  wrapper.unmount();
});

test('closeElement is the close button, for an owner that focuses it', () => {
  const wrapper = mountHeader();
  assert.equal(wrapper.vm.closeElement, wrapper.get('button').element);
  wrapper.unmount();
});
