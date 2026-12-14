import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { installVueDom } from '../../../testSupport/vueDom.mjs';

let mount;
let createPinia;
let ExploreScreen;
let uninstall;
before(async () => {
  uninstall = installVueDom();
  ({ mount } = await import('@vue/test-utils'));
  ({ createPinia } = await import('pinia'));
  ExploreScreen = (await import('./ExploreScreen.vue')).default;
});
after(() => uninstall());

/** Give the topic row a layout: what fits, what there is and where it is. */
function lay(row, { client, scroll, left }) {
  for (const [name, value] of Object.entries({
    clientWidth: client,
    scrollWidth: scroll,
    scrollLeft: left,
  }))
    Object.defineProperty(row, name, { value, configurable: true });
}

test('the topic row fades at its end only while more chips are out of view', async () => {
  const wrapper = mount(ExploreScreen, {
    global: { plugins: [createPinia()] },
    attachTo: document.body,
  });
  const row = wrapper.get('#exChips');
  const scrolled = async (layout) => {
    lay(row.element, layout);
    await row.trigger('scroll');
  };
  // Everything fits: nothing to fade.
  await scrolled({ client: 300, scroll: 300, left: 0 });
  assert.equal(row.classes().includes('is-clipped'), false);
  // More chips to the end of the row.
  await scrolled({ client: 300, scroll: 520, left: 0 });
  assert.equal(row.classes().includes('is-clipped'), true);
  await scrolled({ client: 300, scroll: 520, left: 120 });
  assert.equal(row.classes().includes('is-clipped'), true);
  // At the end, the last chip and its focus ring show whole.
  await scrolled({ client: 300, scroll: 520, left: 220 });
  assert.equal(row.classes().includes('is-clipped'), false);
  await scrolled({ client: 300, scroll: 520, left: -220 });
  assert.equal(row.classes().includes('is-clipped'), false);
  wrapper.unmount();
});
