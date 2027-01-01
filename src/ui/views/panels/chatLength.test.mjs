// The message box near its limit: the browser cuts a longer paste there, so the box says how much
// it holds.
import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, h, nextTick, reactive } from 'vue';
import { createPinia } from 'pinia';
import ChatPanel from './ChatPanel.vue';

test('the message box counts what it holds near its limit, and says when it is full', async (t) => {
  const chat = reactive({
    suggestions: [],
    attachments: [],
    layers: [],
    recent: [],
    miniReply: '',
    status: '',
    rows: 1,
    open: true,
    draft: '',
    draftRevision: 0,
  });
  const el = document.body.appendChild(document.createElement('div'));
  const app = createApp({
    render: () =>
      h(ChatPanel, {
        view: { chat, voicePanel: {}, placement: {}, panel: false },
      }),
  });
  app.use(createPinia()).mount(el);
  t.after(() => {
    app.unmount();
    el.remove();
  });
  const box = el.querySelector('#gev-chat-input');
  const count = () => el.querySelector('#gev-chat-length');
  const type = async (length) => {
    box.value = 'x'.repeat(length);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
  };
  assert.equal(box.getAttribute('maxlength'), '4000');
  await type(3599);
  assert.equal(count(), null, 'nothing to say of an ordinary message');
  await type(3600);
  assert.equal(count().textContent, '3,600 / 4,000');
  assert.equal(count().dataset.full, 'false');
  await type(4000);
  assert.equal(count().textContent, '4,000 / 4,000');
  assert.equal(count().dataset.full, 'true');
  // Sent: the box is emptied by its owner, not typed empty.
  chat.draftRevision += 1;
  await nextTick();
  assert.equal(count(), null);
});
