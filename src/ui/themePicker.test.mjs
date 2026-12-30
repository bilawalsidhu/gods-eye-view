// The color theme picker in the corner row, over happy-dom: what it lists,
// what a choice does, and one open list at a time.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { PAGE_THEMES, PAGE_THEME_NAMES, setPageTheme } from './pageTheme.js';
import { useLocaleStore } from './stores/locale.js';
import { useThemePickerStore } from './stores/themePicker.js';
import ProviderSettingsView from './views/ProviderSettingsView.vue';

const $ = (selector) => document.querySelector(selector);
const settle = async () => {
  await nextTick();
  await nextTick();
};

async function corner(t, theme = '') {
  setPageTheme(theme);
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(ProviderSettingsView).use(pinia);
  app.mount(host);
  t.after(() => {
    app.unmount();
    setPageTheme('');
  });
  return { locale: useLocaleStore(pinia), theme: useThemePickerStore(pinia) };
}

const rows = () =>
  [...document.querySelectorAll('#theme-picker [role="option"]')].map((row) => [
    row.textContent.trim(),
    row.getAttribute('aria-selected') === 'true',
  ]);

test('the picker shows only where the application offers it', async (t) => {
  const stores = await corner(t);
  assert.equal($('#theme-picker') === null, true);
  stores.theme.shown = true;
  await nextTick();
  assert.equal($('#theme-picker') === null, false);
});

test('it lists the page own look and every theme, the one in use marked', async (t) => {
  const stores = await corner(t, 'ember');
  stores.theme.shown = true;
  await nextTick();
  assert.equal(
    $('#theme-picker button').getAttribute('aria-label'),
    'Color theme: Ember',
  );
  $('#theme-picker button').click();
  await settle();
  assert.deepEqual(rows(), [
    ['Classic', false],
    ...PAGE_THEMES.map((name) => [PAGE_THEME_NAMES[name], name === 'ember']),
  ]);
});

test('a choice changes the page, marks the row and gives the button the focus back', async (t) => {
  const stores = await corner(t);
  stores.theme.shown = true;
  await nextTick();
  const root = document.documentElement;
  const choose = async (code) => {
    $('#theme-picker button').click();
    await settle();
    $(`#theme-picker [data-option="${code}"]`).click();
    await settle();
  };
  await choose('orchid');
  assert.equal(root.dataset.theme, 'orchid');
  assert.equal($('#theme-picker-popup').hidden, true);
  assert.equal(document.activeElement === $('#theme-picker button'), true);
  assert.deepEqual(
    rows().filter(([, selected]) => selected),
    [['Orchid', true]],
  );
  assert.equal(
    $('#theme-picker button').getAttribute('aria-label'),
    'Color theme: Orchid',
  );
  await choose('classic');
  assert.equal(root.dataset.theme, undefined);
});

test('opening one corner picker closes the other', async (t) => {
  const stores = await corner(t);
  stores.theme.shown = true;
  stores.locale.publishPicker({ current: 'en', onSelect() {} });
  await nextTick();
  // As a real press: the pointer goes down, then the click follows.
  const press = async (selector) => {
    $(selector).dispatchEvent(new Event('pointerdown', { bubbles: true }));
    $(selector).click();
    await settle();
  };
  await press('#theme-picker button');
  assert.equal($('#corner-actions').dataset.pickerOpen, 'theme');
  await press('#locale-picker button');
  assert.equal($('#theme-picker-popup').hidden, true);
  assert.equal($('#locale-picker-popup').hidden, false);
  assert.equal($('#corner-actions').dataset.pickerOpen, 'locale');
});

test('a theme the application sets itself is the one marked', async (t) => {
  const stores = await corner(t);
  stores.theme.shown = true;
  await nextTick();
  setPageTheme('slate');
  // The page's attribute is watched; its news comes in a later task.
  await new Promise((resolve) => setTimeout(resolve));
  await settle();
  assert.equal(
    $('#theme-picker button').getAttribute('aria-label'),
    'Color theme: Slate',
  );
  assert.deepEqual(
    rows().filter(([, selected]) => selected),
    [['Slate', true]],
  );
});

test('an open list closes when its options change under it', async (t) => {
  const stores = await corner(t);
  stores.theme.shown = true;
  await nextTick();
  $('#theme-picker button').click();
  await settle();
  assert.equal($('#corner-actions').dataset.pickerOpen, 'theme');
  setPageTheme('slate');
  await new Promise((resolve) => setTimeout(resolve));
  await settle();
  assert.equal($('#theme-picker-popup').hidden, true);
  assert.equal($('#corner-actions').dataset.pickerOpen, undefined);
});

test('Enter on the button of an open list chooses nothing', async (t) => {
  const stores = await corner(t);
  stores.theme.shown = true;
  await nextTick();
  $('#theme-picker button').click();
  await settle();
  const press = (selector, key) => {
    const event = new KeyboardEvent('keydown', {
      key,
      bubbles: true,
      cancelable: true,
    });
    $(selector).dispatchEvent(event);
    return event.defaultPrevented;
  };
  press('#theme-picker [role="listbox"]', 'ArrowDown');
  $('#theme-picker button').focus();
  // Left to the button, whose own click closes the list.
  assert.equal(press('#theme-picker button', 'Enter'), false);
  await settle();
  assert.equal(document.documentElement.dataset.theme, undefined);
});
