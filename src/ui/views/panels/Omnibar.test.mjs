// src/ui/views/panels/Omnibar.test.mjs — the Omnibar mounted over happy-dom:
// a walk chosen from its rows starts under its own title.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import Omnibar from './Omnibar.vue';

const settle = async () => {
  for (let i = 0; i < 4; i++) await nextTick();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

test("a walk chosen in the Omnibar is titled with its topic, not 'Guide · Guide'", async (t) => {
  document.body.replaceChildren();
  const app = createApp(Omnibar).use(createPinia());
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => {
    document.querySelector('.gev-guide-close')?.click();
    app.unmount();
  });
  const input = document.getElementById('gev-omnibar-input');
  input.focus();
  input.value = 'how do i tilt the map';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  const row = document.querySelector('.omnibar-item--guide');
  assert.ok(row, 'a walk is offered');
  row.click();
  await settle();
  assert.equal(
    document.querySelector('.gev-guide-title')?.textContent,
    'Guide · Tilt / 3D view',
  );
});
