// An application's card bodies and the line under each reply: with none
// registered, the cards draw exactly as before.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp, defineComponent, h, nextTick, reactive } from 'vue';
import { createPinia } from 'pinia';
import ChatResultCard from './ChatResultCard.vue';
import ChatPanel from './ChatPanel.vue';
import VoiceCard from './VoiceCard.vue';
import { useVoiceStore } from '../../stores/voice.js';
import { answerSlots, setAnswerSlots } from '../../answerSlots.js';
import { installAnswerHost } from '../../../app/answerHost.js';
import { presentResult } from '../../../voice/resultDisplay.js';
import {
  initialVoiceCardState,
  voiceCardView,
} from '../../../voice/voiceCardPresentation.js';

const CHAT_RESULT = {
  tool: 'x',
  title: 'T',
  chips: ['c'],
  lines: ['l'],
  notes: ['n'],
  referents: [{ n: 1, label: 'A' }],
};
// The markup both cards had before the slots, captured from the code then.
const CHAT_BASELINE =
  '<section class="gev-chat-result" data-tool="x"><div class="gev-chat-result-title">T</div> <div class="gev-chat-result-chips"><span class="ui-chip gev-voice-card-chip" data-tone="c">c</span></div> <ul class="gev-chat-result-lines"><li>l</li></ul> <div class="gev-result-rows"><!--v-if--> <ol class="gev-result-rows-list" aria-label="Referenced items"><li class="gev-result-row" value="1"><span class="gev-result-row-static"><span class="gev-result-row-n" aria-hidden="true">1</span><span class="gev-result-row-label"><bdi>A</bdi></span></span></li></ol></div> <details class="gev-chat-result-notes"><summary>NOTES &amp; SOURCES</summary> <ul class="gev-chat-result-lines"><li>n</li></ul></details></section>';
const VOICE_RESULT_BASELINE =
  '<div id="gev-voice-card-result" class="gev-voice-card-result"><div id="gev-voice-card-result-title" class="gev-voice-card-result-title">T</div> <div id="gev-voice-card-chips" class="gev-voice-card-chips"><span class="ui-chip gev-voice-card-chip" data-tone="c">c</span></div> <ul id="gev-voice-card-lines" class="gev-voice-card-lines"><li>l</li></ul> <div class="gev-result-rows"><!--v-if--> <ol id="gev-voice-card-referents" class="gev-result-rows-list" aria-label="Referenced items"><li class="gev-result-row" value="1"><span class="gev-result-row-static"><span class="gev-result-row-n" aria-hidden="true">1</span><span class="gev-result-row-label"><bdi>A</bdi></span></span></li></ol></div> <details id="gev-voice-card-notes" class="gev-voice-card-notes"><summary>NOTES &amp; SOURCES</summary> <ul id="gev-voice-card-note-list" class="gev-voice-card-lines"><li>n</li></ul></details></div>';

// A chat log and a whole voice card with no application. Keep the direction
// attributes on transcript text. Empty slots must add no nodes or whitespace.
const CHAT_MESSAGES_BASELINE =
  '<div class="gev-chat-message" data-role="user"><small>YOU</small><span dir="auto">q</span> <!--v-if--></div><div class="gev-chat-message" data-role="assistant"><small>GEV</small><span dir="auto">one</span> <!--v-if--></div><div class="gev-chat-message" data-role="assistant"><small>GEV</small><!--v-if--> <div class="gev-chat-results"><section class="gev-chat-result" data-tool="x"><div class="gev-chat-result-title">T</div> <div class="gev-chat-result-chips" hidden=""></div> <ul class="gev-chat-result-lines"><li>l</li></ul> <div class="gev-result-rows" hidden=""><!--v-if--> <ol class="gev-result-rows-list" aria-label="Referenced items" hidden=""></ol></div> <details class="gev-chat-result-notes" hidden=""><summary>NOTES &amp; SOURCES</summary> <ul class="gev-chat-result-lines"></ul></details></section></div></div>';
const VOICE_CARD_BASELINE =
  '<section id="gev-voice-card" class="gev-voice-card ui-scroll" data-busy="false" aria-label="Voice assistant"><div class="gev-voice-card-header"><span class="gev-voice-card-kicker">VOICE</span> <span id="gev-voice-card-phase" class="gev-voice-card-phase"></span> <button type="button" class="ui-button ui-focus ui-button--icon ui-button--accent ui-close-button gev-voice-card-dismiss" aria-label="Dismiss voice card" id="gev-voice-card-dismiss"><span class="ui-icon material-symbols-outlined" style="font-size: 16px;" aria-hidden="true">close</span></button></div> <p id="gev-voice-card-user" class="gev-voice-card-caption" data-role="user" hidden=""><span id="gev-voice-card-user-who" class="gev-voice-card-who">YOU</span><span id="gev-voice-card-user-text" class="gev-voice-card-text" dir="auto">…</span></p> <p id="gev-voice-card-pointer" class="gev-voice-card-pointer" hidden=""><span id="gev-voice-card-pointer-kind" class="gev-voice-card-who">THIS</span><span class="gev-voice-card-sr">: </span><span id="gev-voice-card-pointer-text" class="gev-voice-card-pointer-label"><bdi></bdi></span></p> <p id="gev-voice-card-assistant" class="gev-voice-card-caption" data-role="assistant" hidden=""><span class="gev-voice-card-who">GEV</span><span id="gev-voice-card-assistant-text" class="gev-voice-card-text" dir="auto"></span></p> <ol id="gev-voice-card-plan" class="gev-voice-card-plan" aria-label="Plan" hidden=""></ol> <div id="gev-voice-card-result" class="gev-voice-card-result"><div id="gev-voice-card-result-title" class="gev-voice-card-result-title">T</div> <div id="gev-voice-card-chips" class="gev-voice-card-chips" hidden=""></div> <ul id="gev-voice-card-lines" class="gev-voice-card-lines"><li>l</li></ul> <div class="gev-result-rows" hidden=""><!--v-if--> <ol id="gev-voice-card-referents" class="gev-result-rows-list" aria-label="Referenced items" hidden=""></ol></div> <details id="gev-voice-card-notes" class="gev-voice-card-notes" hidden=""><summary>NOTES &amp; SOURCES</summary> <ul id="gev-voice-card-note-list" class="gev-voice-card-lines"></ul></details></div> <div id="gev-voice-card-live" class="gev-voice-card-sr" aria-live="polite" aria-atomic="true"></div></section>';

function mount(t, component, props, pinia = createPinia()) {
  const el = document.body.appendChild(document.createElement('div'));
  const app = createApp({ render: () => h(component, props) });
  app.use(pinia).mount(el);
  t.after(() => {
    app.unmount();
    el.remove();
  });
  return el;
}
const clear = (t) => {
  setAnswerSlots(null);
  t.after(() => setAnswerSlots(null));
};
const Body = defineComponent({
  props: { card: Object, surface: String },
  setup: (p) => () =>
    h('p', { class: 'body', 'data-surface': p.surface }, `body:${p.card.title}`),
});
const Footer = defineComponent({
  props: { results: Array, surface: String },
  setup: (p) => () =>
    h(
      'p',
      { class: 'footer', 'data-surface': p.surface },
      p.results.map((r) => r.callId).join(','),
    ),
});
const voiceView = (result, turnResults = []) => ({
  ...voiceCardView({
    ...initialVoiceCardState(),
    visible: true,
    result,
    turnResults,
  }),
});
const VOICE_RESULT = {
  display: { title: 'T', chips: [{ label: 'c' }], lines: ['l'], notes: ['n'] },
  referents: [{ n: 1, label: 'A' }],
};

test('no slots: a chat card renders title, chips, lines, rows and notes as today', (t) => {
  clear(t);
  const el = mount(t, ChatResultCard, { result: CHAT_RESULT });
  assert.equal(el.innerHTML, CHAT_BASELINE);
});

test('no slots: the voice result renders as today, with no footer', (t) => {
  clear(t);
  const el = mount(t, VoiceCard, {
    card: voiceView(VOICE_RESULT, [{ seq: 1, callId: 'a' }]),
  });
  const result = el.querySelector('#gev-voice-card-result');
  assert.equal(result.outerHTML, VOICE_RESULT_BASELINE);
  assert.equal(el.querySelector('.footer'), null);
});

test('no slots: chat messages serialize exactly as before', (t) => {
  clear(t);
  const pinia = createPinia();
  useVoiceStore(pinia).publishChat([
    { id: 1, role: 'user', text: 'q' },
    { id: 2, role: 'assistant', text: 'one', toolResults: [] },
    {
      id: 3,
      role: 'assistant',
      text: '',
      results: [
        { tool: 'x', callId: 'c', title: 'T', chips: [], lines: ['l'], notes: [], referents: [] },
      ],
      toolResults: [],
    },
  ]);
  const chat = { open: true, empty: false, attachments: [], layers: [], suggestions: [], recent: [], miniReply: '', status: '', rows: 1, draft: '' };
  const el = mount(t, ChatPanel, { view: { chat, voicePanel: {}, placement: {}, panel: false } }, pinia);
  const html = el.querySelector('#gev-chat-messages').innerHTML;
  assert.equal(html.slice(html.indexOf('<div class="gev-chat-message"')), CHAT_MESSAGES_BASELINE);
});

test('no slots: the whole voice card serializes exactly as before', (t) => {
  clear(t);
  const card = voiceCardView({
    ...initialVoiceCardState(),
    visible: true,
    result: { display: { title: 'T', lines: ['l'], notes: [] }, referents: [] },
  });
  assert.equal(mount(t, VoiceCard, { card }).innerHTML, VOICE_CARD_BASELINE);
});

test('a registered body replaces title/chips/lines/notes but keeps the numbered rows', (t) => {
  clear(t);
  setAnswerSlots({ cardBodies: { k: Body } });
  const el = mount(t, ChatResultCard, { result: { ...CHAT_RESULT, kind: 'k' } });
  assert.equal(el.querySelector('.body').textContent, 'body:T');
  assert.equal(el.querySelector('.body').dataset.surface, 'chat');
  assert.equal(el.querySelector('.gev-chat-result-title'), null);
  assert.equal(el.querySelector('.gev-chat-result-chips'), null);
  assert.equal(el.querySelector('.gev-chat-result-notes'), null);
  assert.equal(el.querySelector('.gev-result-row-label').textContent, 'A');
});

test('a kind nobody registered keeps Core markup', (t) => {
  clear(t);
  setAnswerSlots({ cardBodies: { k: Body } });
  const el = mount(t, ChatResultCard, { result: { ...CHAT_RESULT, kind: 'other' } });
  assert.equal(el.innerHTML, CHAT_BASELINE);
});

test('the footer gets each reply its own toolResults; none without a footer', (t) => {
  clear(t);
  const pinia = createPinia();
  const store = useVoiceStore(pinia);
  const chat = {
    open: true,
    empty: false,
    attachments: [],
    layers: [],
    suggestions: [], recent: [],
    miniReply: '',
    status: '',
    rows: 1,
    draft: '',
  };
  store.publishChat([
    { id: 1, role: 'user', text: 'q' },
    { id: 2, role: 'assistant', text: 'one', toolResults: [{ seq: 1, callId: 'a' }] },
    { id: 3, role: 'assistant', text: 'two', toolResults: [{ seq: 2, callId: 'b' }, { seq: 3, callId: 'c' }] },
    { id: 4, role: 'assistant', text: 'three' },
  ]);
  const view = { chat, voicePanel: {}, placement: {}, panel: false };
  const el = mount(t, ChatPanel, { view }, pinia);
  assert.equal(el.querySelectorAll('.footer').length, 0, 'none without a footer');
  setAnswerSlots({ replyFooter: Footer });
  return Promise.resolve().then(() => new Promise((r) => setImmediate(r))).then(() => {
    const footers = [...el.querySelectorAll('.footer')];
    assert.deepEqual(footers.map((f) => f.textContent), ['a', 'b,c', '']);
    assert.ok(footers.every((f) => f.dataset.surface === 'chat'));
    // The class reaches the footer's root, so the chat styles can place it.
    assert.ok(footers.every((f) => f.classList.contains('gev-chat-reply-footer')));
    assert.equal(
      footers[0].closest('.gev-chat-message').querySelector('small + span').textContent,
      'one',
    );
  });
});

test('a reply footer sits in the reply column, not the avatar column', async (t) => {
  clear(t);
  const style = document.head.appendChild(document.createElement('style'));
  style.textContent = readFileSync(new URL('../../styles/ai-chat.css', import.meta.url), 'utf8');
  t.after(() => style.remove());
  setAnswerSlots({ replyFooter: Footer });
  const pinia = createPinia();
  useVoiceStore(pinia).publishChat([
    { id: 1, role: 'assistant', text: 'one', toolResults: [] },
    {
      id: 2,
      role: 'assistant',
      text: '',
      results: [{ tool: 'x', callId: 'c', title: 'T', chips: [], lines: [], notes: [], referents: [] }],
      toolResults: [],
    },
  ]);
  const chat = { open: true, empty: false, attachments: [], layers: [], suggestions: [], recent: [], miniReply: '', status: '', rows: 1, draft: '' };
  const el = mount(t, ChatPanel, { view: { chat, voicePanel: {}, placement: {}, panel: false } }, pinia);
  const footers = [...el.querySelectorAll('.footer')];
  assert.equal(footers.length, 2);
  for (const footer of footers) {
    const column = getComputedStyle(footer).gridColumn;
    assert.equal(column, getComputedStyle(footer.previousElementSibling).gridColumn);
    assert.equal(column, '2');
    assert.equal(getComputedStyle(footer).minWidth, '0');
  }
});

test('the voice card draws the body and the footer with surface voice', (t) => {
  clear(t);
  setAnswerSlots({ cardBodies: { k: Body }, replyFooter: Footer });
  const el = mount(t, VoiceCard, {
    card: voiceView({ ...VOICE_RESULT, kind: 'k' }, [{ seq: 1, callId: 'a' }, { seq: 2, callId: 'b' }]),
  });
  const body = el.querySelector('#gev-voice-card-result .body');
  assert.equal(body.textContent, 'body:T');
  assert.equal(body.dataset.surface, 'voice');
  assert.equal(el.querySelector('#gev-voice-card-result-title'), null);
  assert.equal(el.querySelector('.gev-result-row-label').textContent, 'A');
  const footer = el.querySelector('.footer');
  assert.equal(footer.textContent, 'a,b');
  assert.equal(footer.dataset.surface, 'voice');
});

test('installAnswerHost sets presenter and slots; destroy clears both', (t) => {
  clear(t);
  const OSM = {
    ok: true,
    count: 3,
    kind: 'hospitals',
    area: 'Berlin',
    complete: true,
    referents: [{ n: 1, label: 'A' }],
    display: { merged: 'A, B, C', caveat: 'Partial; check', source: 'OpenStreetMap' },
  };
  const before = presentResult('osm_query', OSM);
  const host = installAnswerHost({
    presentResult: () => ({ display: { title: 'P' }, kind: 'k' }),
    cardBodies: { k: Body },
    replyFooter: Footer,
  });
  assert.equal(answerSlots.replyFooter, Footer);
  assert.equal(answerSlots.cardBodies.k, Body);
  assert.equal(presentResult('osm_query', OSM).kind, 'k');
  host.destroy();
  assert.equal(answerSlots.replyFooter, null);
  assert.deepEqual(answerSlots.cardBodies, {});
  assert.deepEqual(presentResult('osm_query', OSM), before);
});

test('installAnswerHost with nothing changes nothing', (t) => {
  clear(t);
  const host = installAnswerHost();
  assert.equal(answerSlots.replyFooter, null);
  assert.deepEqual(answerSlots.cardBodies, {});
  host.destroy();
});

test("the attachments' note counts what the draft carries, and goes with the last of it", async (t) => {
  clear(t);
  const Note = defineComponent({
    props: { count: Number },
    setup: (p) => () => h('p', { class: 'note' }, `${p.count} attached`),
  });
  const chat = reactive({
    open: true,
    empty: true,
    attachments: [
      { key: 'a', name: 'Yard', icon: 'crop_square' },
      { key: 'b', name: 'notes.txt' },
    ],
    draftReferenceName: '',
    layers: [],
    suggestions: [], recent: [],
    miniReply: '',
    status: '',
    rows: 1,
    draft: '',
  });
  const el = mount(t, ChatPanel, { view: { chat, voicePanel: {}, placement: {}, panel: false } });
  const box = el.querySelector('#gev-chat-attachments');
  assert.equal(box.querySelector('.note'), null, 'none without a slot');
  const chips = [...box.querySelectorAll('button')];
  const icons = (chip) =>
    [...chip.querySelectorAll('.ui-icon')].map((icon) => icon.textContent);
  assert.deepEqual(icons(chips[0]), ['crop_square', 'close']);
  assert.equal(chips[0].getAttribute('aria-label'), 'Remove attachment: Yard');
  assert.deepEqual(icons(chips[1]), ['close'], 'a file has no icon of its own');
  assert.equal(chips[1].textContent, 'notes.txt close');
  const host = installAnswerHost({ attachmentsNote: Note });
  await nextTick();
  const note = box.querySelector('.note');
  assert.equal(note.textContent, '2 attached');
  assert.ok(note.classList.contains('gev-chat-attachments-note'));
  assert.ok(box.firstElementChild.classList.contains('note'), 'over the chips');
  chat.attachments = chat.attachments.slice(1);
  chat.draftReferenceName = 'Spot';
  await nextTick();
  assert.equal(box.querySelector('.note').textContent, '2 attached', 'a map reference counts');
  chat.attachments = [];
  chat.draftReferenceName = '';
  await nextTick();
  assert.equal(box.querySelector('.note'), null);
  host.destroy();
  assert.equal(answerSlots.attachmentsNote, null);
});
