// src/ui/localePickerView.test.mjs — the language picker renders the
// model in localePicker.js and wires the listbox pattern, over happy-dom.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, h, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { useLocaleStore } from './stores/locale.js';
import ProviderSettingsView from './views/ProviderSettingsView.vue';
import LocalePicker from './views/panels/LocalePicker.vue';

const NAMES = {
  en: 'English',
  de: 'Deutsch',
  es: 'Español',
  fr: 'Français',
  'zh-CN': '简体中文',
};

function fixture(t, { searchThreshold = 8 } = {}) {
  document.body.replaceChildren();
  const outside = document.body.appendChild(document.createElement('button'));
  const host = document.body.appendChild(document.createElement('div'));
  const chosen = [];
  // Whether the list was closed on screen when each choice arrived.
  const closedAtChoice = [];
  let picker = null;
  const app = createApp({
    render: () =>
      h(LocalePicker, {
        ref: (instance) => {
          picker = instance;
        },
        current: 'en',
        locales: Object.keys(NAMES),
        nativeNames: NAMES,
        searchThreshold,
        onSelect: (locale) => {
          chosen.push(locale);
          closedAtChoice.push(
            document.getElementById('locale-picker-popup').hidden,
          );
        },
      }),
  });
  app.mount(host);
  let mounted = true;
  const unmount = () => {
    if (mounted) app.unmount();
    mounted = false;
  };
  t.after(unmount);
  const $ = (selector) => document.querySelector(selector);
  const key = (target, init) =>
    target.dispatchEvent(
      new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        ...init,
      }),
    );
  const settle = async () => {
    await nextTick();
    await nextTick();
  };
  return {
    $,
    outside,
    chosen,
    closedAtChoice,
    key,
    settle,
    unmount,
    picker: () => picker,
  };
}

const optionCodes = () =>
  [...document.querySelectorAll('.corner-picker-option')].map(
    (option) => option.dataset.option,
  );

test('closed, the button names the active language and the list is hidden', (t) => {
  const { $ } = fixture(t);
  const button = $('.corner-picker-button');
  assert.equal(button.getAttribute('aria-label'), 'Language: English');
  assert.equal(button.getAttribute('aria-expanded'), 'false');
  assert.equal(button.getAttribute('aria-controls'), 'locale-picker-popup');
  assert.equal($('.locale-picker-code').textContent, 'EN');
  assert.equal($('#locale-picker-popup').hidden, true);
  assert.equal($('#locale-picker').classList.contains('is-open'), false);
  // The current language first, then the rest by their own names.
  assert.deepEqual(optionCodes(), ['en', 'de', 'es', 'fr', 'zh-CN']);
  assert.equal($('[data-option="en"]').getAttribute('aria-selected'), 'true');
  assert.ok($('[data-option="en"] .corner-picker-check'));
  assert.equal($('[data-option="de"] .corner-picker-check'), null);
  const chinese = $('[data-option="zh-CN"] .locale-picker-option-code');
  assert.equal(chinese.textContent, 'Chinese (Simplified)');
  assert.equal(chinese.lang, 'en');
  assert.equal($('[data-option="de"] .locale-picker-option-code').lang, '');
  assert.equal($('.corner-picker-search'), null);
});

test('opening focuses the list on the current language; keys move and choose', async (t) => {
  const { $, chosen, key, settle } = fixture(t);
  const button = $('.corner-picker-button');
  button.click();
  await settle();
  const list = $('#locale-picker-listbox');
  assert.equal($('#locale-picker-popup').hidden, false);
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.equal($('#locale-picker').classList.contains('is-open'), true);
  assert.equal(document.activeElement?.id, 'locale-picker-listbox');
  assert.equal(
    list.getAttribute('aria-activedescendant'),
    'locale-picker-option-en',
  );
  key(list, { key: 'ArrowDown' });
  await settle();
  assert.equal(
    list.getAttribute('aria-activedescendant'),
    'locale-picker-option-de',
  );
  assert.equal($('[data-option="de"]').classList.contains('is-active'), true);
  assert.equal($('[data-option="en"]').classList.contains('is-active'), false);
  key(list, { key: 'Enter' });
  await settle();
  assert.deepEqual(chosen, ['de']);
  assert.equal($('#locale-picker-popup').hidden, true);
  assert.equal(document.activeElement === button, true);
});

test('choosing the active language closes and leaves it to the shell; Escape and outside presses close', async (t) => {
  const { $, chosen, key, outside, settle } = fixture(t);
  const button = $('.corner-picker-button');
  button.click();
  await settle();
  $('[data-option="en"]').click();
  await settle();
  // The shell keeps it, or, while another language loads, goes back to it.
  assert.deepEqual(chosen, ['en']);
  assert.equal($('#locale-picker-popup').hidden, true);

  button.click();
  await settle();
  key(document.body, { key: 'Escape' });
  await settle();
  assert.equal($('#locale-picker-popup').hidden, true);
  assert.equal(document.activeElement === button, true);

  button.click();
  await settle();
  outside.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  await settle();
  assert.equal($('#locale-picker-popup').hidden, true);
});

test('while open, keys typed in the list stay out of the page shortcuts', async (t) => {
  const { $, key, settle } = fixture(t);
  let reached = 0;
  const shortcut = () => reached++;
  document.addEventListener('keydown', shortcut);
  t.after(() => document.removeEventListener('keydown', shortcut));
  $('.corner-picker-button').click();
  await settle();
  key($('#locale-picker-listbox'), { key: 'f' });
  await settle();
  assert.equal(reached, 0);
  assert.equal(
    $('#locale-picker-listbox').getAttribute('aria-activedescendant'),
    'locale-picker-option-fr',
  );
  $('.corner-picker-button').click();
  await settle();
  key(document.body, { key: 'f' });
  assert.equal(reached, 1);
});

test('above the threshold a search field filters the list and owns the active option', async (t) => {
  const { $, chosen, key, settle } = fixture(t, { searchThreshold: 3 });
  $('.corner-picker-button').click();
  await settle();
  const search = $('.corner-picker-search');
  assert.equal(document.activeElement === search, true);
  assert.equal(
    search.getAttribute('aria-activedescendant'),
    'locale-picker-option-en',
  );
  assert.equal(
    $('#locale-picker-listbox').hasAttribute('aria-activedescendant'),
    false,
  );
  search.value = 'espa';
  search.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  assert.deepEqual(optionCodes(), ['es']);
  assert.equal($('.corner-picker-empty').hidden, true);
  search.value = 'zzz';
  search.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  assert.deepEqual(optionCodes(), []);
  assert.equal($('.corner-picker-empty').hidden, false);
  assert.equal(search.hasAttribute('aria-activedescendant'), false);
  search.value = 'fran';
  search.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  key(search, { key: 'Enter' });
  await settle();
  assert.deepEqual(chosen, ['fr']);
  // Reopening starts from an empty search with every language.
  $('.corner-picker-button').click();
  await settle();
  assert.equal($('.corner-picker-search').value, '');
  assert.equal(optionCodes().length, 5);
});

test('focus leaving the picker closes it', async (t) => {
  const { $, outside, picker, settle } = fixture(t);
  $('.corner-picker-button').click();
  await settle();
  $('#locale-picker').dispatchEvent(
    new FocusEvent('focusout', { bubbles: true, relatedTarget: outside }),
  );
  await settle();
  assert.equal($('#locale-picker-popup').hidden, true);
  assert.equal(picker().isOpen(), false);
});

test('a choice arrives after the list is closed on screen', async (t) => {
  const { $, chosen, closedAtChoice, settle } = fixture(t);
  $('.corner-picker-button').click();
  await settle();
  $('[data-option="fr"]').click();
  await settle();
  assert.deepEqual(chosen, ['fr']);
  assert.deepEqual(closedAtChoice, [true]);
});

test('every opening scrolls the active option into view', async (t) => {
  const { $, settle } = fixture(t);
  const scrolled = [];
  const original = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = function () {
    scrolled.push(this.dataset.option);
  };
  t.after(() => {
    HTMLElement.prototype.scrollIntoView = original;
  });
  const button = $('.corner-picker-button');
  button.click();
  await settle();
  button.click();
  await settle();
  button.click();
  await settle();
  assert.deepEqual(scrolled, ['en', 'en']);
});

test('closing or unmounting an open picker releases its page listeners', async (t) => {
  const { $, settle, unmount } = fixture(t);
  const added = [];
  const removed = [];
  const spy = (target, list) => {
    const add = target.addEventListener;
    const remove = target.removeEventListener;
    target.addEventListener = function (type, fn, capture) {
      added.push(type);
      return add.call(this, type, fn, capture);
    };
    target.removeEventListener = function (type, fn, capture) {
      list.push(type);
      return remove.call(this, type, fn, capture);
    };
    t.after(() => {
      target.addEventListener = add;
      target.removeEventListener = remove;
    });
  };
  spy(globalThis, removed);
  spy(document, removed);
  $('.corner-picker-button').click();
  await settle();
  assert.deepEqual(added.sort(), ['keydown', 'pointerdown']);
  $('.corner-picker-button').click();
  await settle();
  assert.deepEqual(removed.sort(), ['keydown', 'pointerdown']);
  removed.length = 0;
  $('.corner-picker-button').click();
  await settle();
  unmount();
  assert.deepEqual(removed.sort(), ['keydown', 'pointerdown']);
});

test('arrow keys on the button open the list; the Space that chose an option does not click it', async (t) => {
  const { $, chosen, key, settle } = fixture(t);
  const button = $('.corner-picker-button');
  key(button, { key: 'ArrowDown' });
  await settle();
  assert.equal($('#locale-picker-popup').hidden, false);
  const list = $('#locale-picker-listbox');
  key(list, { key: 'ArrowDown' });
  key(list, { key: ' ' });
  await settle();
  assert.deepEqual(chosen, ['de']);
  assert.equal(document.activeElement === button, true);
  const keyup = new KeyboardEvent('keyup', {
    key: ' ',
    bubbles: true,
    cancelable: true,
  });
  button.dispatchEvent(keyup);
  assert.equal(keyup.defaultPrevented, true);
  const nextKeyup = new KeyboardEvent('keyup', {
    key: ' ',
    bubbles: true,
    cancelable: true,
  });
  button.dispatchEvent(nextKeyup);
  assert.equal(nextKeyup.defaultPrevented, false);
});

test('Enter on the button of an open list chooses nothing', async (t) => {
  const { $, chosen, key, settle } = fixture(t);
  const button = $('.corner-picker-button');
  button.click();
  await settle();
  key($('#locale-picker-listbox'), { key: 'ArrowDown' });
  button.focus();
  // Left to the button, whose own click closes the list.
  assert.equal(key(button, { key: 'Enter' }), true);
  await settle();
  assert.deepEqual(chosen, []);
});

test('pointing at an option makes it the active one', async (t) => {
  const { $, settle } = fixture(t);
  $('.corner-picker-button').click();
  await settle();
  $('[data-option="es"] .corner-picker-name').dispatchEvent(
    new PointerEvent('pointermove', { bubbles: true }),
  );
  await settle();
  assert.equal(
    $('#locale-picker-listbox').getAttribute('aria-activedescendant'),
    'locale-picker-option-es',
  );
});

test('the provider settings corner shows the picker only while the shell publishes one', async (t) => {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(ProviderSettingsView).use(pinia);
  app.mount(host);
  t.after(() => app.unmount());
  const store = useLocaleStore(pinia);
  assert.equal(document.getElementById('locale-picker') === null, true);
  store.publishPicker({ current: 'de', onSelect() {} });
  await nextTick();
  const corner = document.getElementById('corner-actions');
  const button = corner.querySelector('.corner-picker-button');
  const code = corner.querySelector('.locale-picker-code');
  assert.equal(code?.textContent, 'DE');
  assert.equal(corner.hasAttribute('data-picker-open'), false);

  button.click();
  await nextTick();
  assert.equal(corner.hasAttribute('data-picker-open'), true);
  button.click();
  await nextTick();
  assert.equal(corner.hasAttribute('data-picker-open'), false);

  button.click();
  await nextTick();
  store.publishPicker(null);
  await nextTick();
  assert.equal(document.getElementById('locale-picker') === null, true);
  assert.equal(corner.hasAttribute('data-picker-open'), false);
});
