import test from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../i18n/index.js';
import { bindChatPreferences } from './chatPreferences.js';
import { createTestVoiceUi } from '../testSupport/voiceUi.mjs';

// A draft field with a caret, as the chat input exposes it to the owner.
function chatInput(t) {
  const field = { value: '', selectionStart: 0, selectionEnd: 0 };
  const prefs = bindChatPreferences({
    ui: createTestVoiceUi(),
    getDraft: () => field.value,
    setDraft: (text, { caret = text.length } = {}) => {
      field.value = text;
      field.selectionStart = field.selectionEnd = caret;
    },
  });
  t.after(() => prefs.destroy());
  const press = (key, init = {}) => {
    const event = {
      key,
      target: field,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...init,
    };
    return { used: prefs.keydown(event), event };
  };
  const type = (text, caret = text.length) => {
    field.value = text;
    field.selectionStart = field.selectionEnd = caret;
  };
  return { field, prefs, press, type };
}

test('Up and Down step through sent messages and restore the unsent draft', (t) => {
  const { field, prefs, press, type } = chatInput(t);
  for (const text of ['Fly to Tokyo', 'Show live flights', 'Show earthquakes'])
    prefs.remember(text);
  type('Reset', 0);
  for (const expected of [
    'Show earthquakes',
    'Show live flights',
    'Fly to Tokyo',
    'Fly to Tokyo',
  ]) {
    const { used, event } = press('ArrowUp');
    assert.equal(used, true);
    assert.equal(event.defaultPrevented, true);
    assert.equal(field.value, expected);
    assert.equal(field.selectionStart, 0);
  }
  for (const expected of ['Show live flights', 'Show earthquakes']) {
    assert.equal(press('ArrowDown').used, true);
    assert.equal(field.value, expected);
  }
  // Past the newest message, Down puts back what was being typed.
  assert.equal(press('ArrowDown').used, true);
  assert.equal(field.value, 'Reset');
  assert.equal(field.selectionStart, 'Reset'.length);
  // With no recalled message, Down stays native.
  type('Reset', 0);
  assert.equal(press('ArrowDown').used, false);
});

test('arrow keys stay native away from the start, with modifiers or a selection', (t) => {
  const { field, prefs, press, type } = chatInput(t);
  assert.equal(press('ArrowUp').used, false, 'nothing sent yet');
  prefs.remember('Fly to Tokyo');
  type('Show', 2);
  assert.equal(press('ArrowUp').used, false, 'caret inside the text');
  type('Show', 0);
  for (const init of [
    { shiftKey: true },
    { altKey: true },
    { ctrlKey: true },
    { metaKey: true },
    { isComposing: true },
  ])
    assert.equal(press('ArrowUp', init).used, false, JSON.stringify(init));
  field.selectionEnd = 2;
  assert.equal(press('ArrowUp').used, false, 'text selected');
  assert.equal(field.value, 'Show');
});

test('editing a recalled message ends recall, and sending resets it', (t) => {
  const { field, prefs, press, type } = chatInput(t);
  prefs.remember('Fly to Tokyo');
  prefs.remember('Show live flights');
  press('ArrowUp');
  assert.equal(field.value, 'Show live flights');
  // An edit makes the text a new draft; Down no longer recalls.
  type('Show live flights now', 0);
  prefs.render();
  assert.equal(press('ArrowDown').used, false);
  prefs.remember('Show live flights now');
  type('', 0);
  press('ArrowUp');
  assert.equal(field.value, 'Show live flights now');
});

test('autocomplete ignores Arabic short vowels and shadda', (t) => {
  setLocale('ar');
  t.after(() => setLocale('en'));
  const ui = createTestVoiceUi();
  let draft = '';
  const prefs = bindChatPreferences({ ui, getDraft: () => draft });
  prefs.setQuick(true);
  t.after(() => prefs.destroy());
  const suggested = (text) => {
    draft = text;
    prefs.render();
    return ui.state.chat.suggestions.flatMap((group) => group.items);
  };
  // The quick command is written "تتبّع", with a shadda.
  assert.deepEqual(suggested('تتبع'), ['اعرض تتبّع الرحلات المباشر']);
  prefs.remember('انتقل إلى طوكيو');
  assert.deepEqual(suggested('طُوكيو'), ['انتقل إلى طوكيو']);
});

test('quick commands start off and past questions are published for the Recent list', (t) => {
  const ui = createTestVoiceUi();
  const prefs = bindChatPreferences({ ui, getDraft: () => '' });
  t.after(() => prefs.destroy());
  assert.equal(ui.state.chat.quickChecked, false);
  assert.deepEqual(ui.state.chat.suggestions, []);
  prefs.remember('Fly to Tokyo');
  prefs.remember('Show live flights');
  assert.deepEqual(ui.state.chat.recent, ['Show live flights', 'Fly to Tokyo']);
  assert.deepEqual(ui.state.chat.suggestions, [], 'not repeated by the input');
  prefs.setQuick(true);
  assert.equal(ui.state.chat.suggestions[0].items.length, 3);
});

test('picking a past question keeps the unsent draft for Down', (t) => {
  const { field, prefs, press, type } = chatInput(t);
  prefs.remember('Fly to Tokyo');
  type('A long question I am still writing', 5);
  prefs.recall('Fly to Tokyo');
  assert.equal(field.value, 'Fly to Tokyo');
  assert.equal(field.selectionStart, 12, 'typing goes on after it');
  assert.equal(press('ArrowDown').used, true);
  assert.equal(field.value, 'A long question I am still writing');
  // Inside the text, Down stays the text's own.
  prefs.recall('Fly to Tokyo');
  type('Fly to Tokyo', 5);
  assert.equal(press('ArrowDown').used, false);
});
