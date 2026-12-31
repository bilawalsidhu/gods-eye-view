// The color themes in the Visual panel, over happy-dom: what the row lists,
// what a choice does, and that the bottom-right corner has no second picker.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { PAGE_THEMES, PAGE_THEME_NAMES, setPageTheme } from './pageTheme.js';
import { useThemePickerStore } from './stores/themePicker.js';
import ProviderSettingsView from './views/ProviderSettingsView.vue';
import VisualPresets from './views/panels/VisualPresets.vue';

const $ = (selector) => document.querySelector(selector);

async function mount(t, view, theme = '') {
  setPageTheme(theme);
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  useThemePickerStore(pinia).shown = true;
  const app = createApp(view).use(pinia);
  app.mount(host);
  t.after(() => {
    app.unmount();
    setPageTheme('');
  });
  await nextTick();
}

const tile = (id) => $(`#theme-picker [data-theme-option="${id}"]`);
const tiles = () =>
  [...document.querySelectorAll('#theme-picker button')].map((button) => [
    button.textContent.trim(),
    button.getAttribute('aria-pressed') === 'true',
  ]);
const pressed = () => tiles().filter(([, on]) => on);

test('the row lists the page own look and every theme, the one in use pressed', async (t) => {
  await mount(t, VisualPresets, 'ember');
  assert.equal($('#theme-picker').getAttribute('aria-label'), 'Color theme');
  assert.deepEqual(tiles(), [
    ['Classic', false],
    ...PAGE_THEMES.map((name) => [PAGE_THEME_NAMES[name], name === 'ember']),
  ]);
});

test('a choice changes the page, is kept, and Classic brings the own look back', async (t) => {
  await mount(t, VisualPresets);
  const root = document.documentElement;
  assert.deepEqual(pressed(), [['Classic', true]]);
  tile('orchid').click();
  await nextTick();
  assert.equal(root.dataset.theme, 'orchid');
  assert.equal(localStorage.getItem('gev:theme:v1'), 'orchid');
  assert.deepEqual(pressed(), [['Orchid', true]]);
  tile('classic').click();
  await nextTick();
  assert.equal(root.dataset.theme, undefined);
  assert.equal(localStorage.getItem('gev:theme:v1'), null);
  assert.deepEqual(pressed(), [['Classic', true]]);
});

test('a theme set elsewhere is the one pressed', async (t) => {
  await mount(t, VisualPresets);
  setPageTheme('slate');
  // The page's attribute is watched; its news comes in a later task.
  await new Promise((resolve) => setTimeout(resolve));
  await nextTick();
  assert.deepEqual(pressed(), [['Slate', true]]);
});

test('the bottom-right corner offers no color theme', async (t) => {
  await mount(t, ProviderSettingsView);
  assert.equal($('#corner-actions') === null, false);
  assert.equal($('#corner-actions #theme-picker'), null);
  assert.doesNotMatch($('#corner-actions').textContent, /palette/);
});
